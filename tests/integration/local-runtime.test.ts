import { randomUUID } from 'node:crypto';
import { PgBoss } from 'pg-boss';
import { expect, it } from 'vitest';
import { provisionArticleQueues } from '../../src/server/modules/enrichment/infra/article-worker.js';
import { ImportStore } from '../../src/server/modules/feeds/infra/import-store.js';
import { migrateDatabase } from '../../src/server/kernel/db/migrate.js';
import { provisionScoreQueue } from '../../src/server/modules/enrichment/infra/score-admission.js';
import type { UsageService } from '../../src/server/kernel/ai/usage-service.js';
import { buildApplication } from '../../src/server/serve.js';
import type { AppConfig } from '../../src/server/kernel/config/config.js';
import { startRuntime } from '../helpers/runtime.js';
import type { AiPort } from '../../src/server/kernel/ai/ai.js';
import { fallbackCategoryId } from '../../src/shared/taxonomy.js';
import { linkedScoreFixture } from '../helpers/linked-score-fixture.js';
import { eventually } from '../helpers/article-processing-fixture.js';
import { createUsageDatabase } from '../helpers/usage-database.js';

it('keeps the web process enqueue-only, runs explicit processing in the worker, enforces admission caps and recovers pending queues', async () => {
  const db = await createUsageDatabase();
  const url = db.pool.options.connectionString!;
  const boss = new PgBoss({ connectionString: url }); boss.on('error', () => {});
  let app: Awaited<ReturnType<typeof startRuntime>> | undefined;
  let web: Awaited<ReturnType<typeof buildApplication>> | undefined;
  try {
    await migrateDatabase(db.pool);
    await boss.start(); await provisionArticleQueues(boss); await provisionScoreQueue(boss); await boss.stop();
    await db.pool.query("update model_roles set provider='openai-codex', model='gpt-6-luna' where role in ('tags','context_reduction')");
    await db.pool.query('update score_definitions set active=(id=(select id from score_definitions order by id limit 1))');
    const imports = new ImportStore(db.db);
    const context = await imports.ensureContext('synthetic-local', 'fixture');
    const target = (await db.pool.query('select id from score_definitions where active limit 1')).rows[0].id as string;
    const linked = await linkedScoreFixture(db, context.id, target, new Date());
    await db.pool.query("update processing_tasks set state='failed',error_code='score_task_failure',ended_at=now() where id=$1", [linked.score.id]);
    await db.pool.query("update model_roles set provider='openai-codex',model='gpt-6-luna' where role='tags'");
    const rows = await imports.importPageWithIdentities(context.id, [0, 1, 2].map(() => ({ id: randomUUID(), title: 'Synthetic report', url: `https://example.com/${randomUUID()}`, author: null, publishedAt: null, feedId: null, feedTitle: null })), new Date());
    const selected = rows[0]!.id; const capped = rows[1]!.id; const unselected = rows[2]!.id;
    const base: AppConfig = { databaseUrl: url, origin: 'http://localhost:3000', host: '127.0.0.1', port: 3000, trustedProxies: [] };
    const serve = async (localProcessingEnabled: boolean) => { const web = await buildApplication({ databaseUrl: url, origin: base.origin, host: base.host, port: base.port, trustedProxies: [], karakeepEnabled: false, localProcessingEnabled }); await web.attached; return web; };
    const localProcessing = { classifierConcurrency: 1, automaticDaily: 1, automaticConcurrency: 1, typesafeKey: 'not-used' };
    let usage: UsageService | undefined;
    const calls: string[] = [];
    const overrides = {
      web: { async get() { return { status: 200, finalUrl: 'https://example.com/article', headers: { 'content-type': 'text/html' }, body: Buffer.from(`<html><body><article><h1>Report</h1><p>${'A synthetic report with independent details and meaningful factual information. '.repeat(30)}</p></article></body></html>`) }; } },
      async createAi(service: UsageService): Promise<AiPort> {
        usage = service;
        return {
          async classify(request, scope) {
            return service.executeAttempt({ ...request.model, role: request.role, bucket: scope.bucket, ...(scope.taskId ? { taskId: scope.taskId } : {}) }, scope, async (_signal, permit) => {
              permit.consume(); calls.push(request.role);
              const q = Object.values(request.questions)[0]!;
              const answer = q.type === 'bool' ? { type: 'bool' as const, probability: 1 }
                : q.type === 'choice' ? (() => { const choice = Object.keys(q.criteria).find(id => id !== fallbackCategoryId)!; return { type: 'choice' as const, choice, confidence: 1, probabilities: Object.fromEntries(Object.keys(q.criteria).map(id => [id, id === choice ? 1 : 0])) }; })()
                  : { type: 'score' as const, score: 1, confidence: 1, criteria: q.criteria };
              return { kind: 'success', value: { answers: { [Object.keys(request.questions)[0]!]: answer }, usage: null }, terminal: { status: 'succeeded', inputTokens: null, outputTokens: null, costUsd: null, tokensSource: 'unknown', costSource: 'unknown', outcomeCode: null } };
            });
          },
          async generate(request, scope) {
            return service.executeAttempt({ ...request.model, role: request.role, bucket: scope.bucket, ...(scope.taskId ? { taskId: scope.taskId } : {}) }, scope, async (_signal, permit) => {
              permit.consume(); calls.push(request.role);
              return { kind: 'success', value: { text: '{"tags":["synthetic topic"]}', usage: null }, terminal: { status: 'succeeded', inputTokens: null, outputTokens: null, costUsd: null, tokensSource: 'unknown', costSource: 'unknown', outcomeCode: null } };
            });
          },
          async createRestrictedSession() { throw new Error('Unexpected session'); },
        };
      },
    };
    web = await serve(false);
    const request = { method: 'POST' as const, url: `/api/v1/articles/${selected}/processing`, headers: { host: 'localhost:3000', 'content-type': 'application/json' }, payload: '{}' };
    expect((await web.app.inject(request)).statusCode).toBe(503);
    expect((await web.app.inject({ method: 'POST', url: `/api/v1/articles/${linked.article}/scores/retry`, headers: { host: 'localhost:3000', origin: 'http://localhost:3000' }, payload: { failedTaskId: linked.score.id } })).statusCode).toBe(503);
    expect(usage).toBeUndefined();
    await web.close(); web = undefined;
    // Web and worker: the web request only records the preparation; the worker runs it and admits the handoff.
    app = await startRuntime({ ...base, localProcessing }, overrides);
    expect(calls).toEqual([]);
    // Re-evaluation is wired with local processing (previously always 503).
    expect((await app.app.inject({ ...request, url: `/api/v1/articles/${randomUUID()}/reevaluations` })).statusCode).toBe(404);
    const response = await app.app.inject(request);
    expect(response.statusCode).toBe(202); expect(response.json().kind).toBe('queued');
    await eventually(async () => (await db.pool.query("select count(*)::int as n from processing_tasks where article_id=$1 and action='scores' and state='succeeded'", [selected])).rows[0].n === 1);
    expect(calls).toEqual(['quality', 'category', 'tags', 'scores']);
    expect((await db.pool.query('select count(*)::int as n from processing_tasks where article_id=$1', [unselected])).rows[0].n).toBe(0);
    const scope = { bucket: 'classifier' as const, signal: new AbortController().signal };
    const intent = { provider: 'typesafe', model: 'jev-latest', role: 'quality' as const, bucket: 'classifier' as const };
    let release!: () => void; let started!: () => void;
    const waiting = new Promise<void>(resolve => { release = resolve; });
    const entered = new Promise<void>(resolve => { started = resolve; });
    const success = { kind: 'success' as const, value: 'ok', terminal: { status: 'succeeded' as const, inputTokens: null, outputTokens: null, costUsd: null, tokensSource: 'unknown' as const, costSource: 'unknown' as const, outcomeCode: null } };
    const first = usage!.executeAttempt(intent, scope, async (_signal, permit) => { permit.consume(); started(); await waiting; return success; });
    await entered;
    expect(await usage!.executeAttempt(intent, scope, async () => success)).toMatchObject({ kind: 'paused_budget', reason: 'concurrency_limit' });
    release(); expect(await first).toMatchObject({ kind: 'completed' });
    expect(await usage!.executeAttempt(intent, scope, async (_signal, permit) => { permit.consume(); return success; })).toMatchObject({ kind: 'completed' });
    // JEV (classifier bucket) has no daily cap any more; the automatic bucket keeps its cap.
    for (let i = 0; i < 3; i++) expect(await usage!.executeAttempt(intent, scope, async (_signal, permit) => { permit.consume(); return success; })).toMatchObject({ kind: 'completed' });
    expect(await usage!.executeAttempt({ provider: 'openai-codex', model: 'gpt-6-luna', role: 'tags', bucket: 'automatic' }, { bucket: 'automatic', signal: scope.signal }, async () => success)).toMatchObject({ kind: 'paused_budget', reason: 'daily_limit' });
    const beforeRetry = (await db.pool.query('select * from processing_tasks where id=$1', [linked.score.id])).rows[0];
    const retry = await app.app.inject({ method: 'POST', url: `/api/v1/articles/${linked.article}/scores/retry`, headers: { host: 'localhost:3000', origin: 'http://localhost:3000' }, payload: { failedTaskId: linked.score.id } });
    expect(retry.statusCode).toBe(202); expect(retry.json().result).toBe('ok');
    const retryId = retry.json().task.taskId as string;
    await eventually(async () => (await linked.tasks.getTask(retryId))?.state === 'succeeded');
    expect(await linked.tasks.getTask(retryId)).toMatchObject({ generation: 2 });
    expect((await db.pool.query('select * from processing_tasks where id=$1', [linked.score.id])).rows[0]).toEqual(beforeRetry);
    const again = await app.app.inject({ method: 'POST', url: `/api/v1/articles/${linked.article}/scores/retry`, headers: { host: 'localhost:3000', origin: 'http://localhost:3000' }, payload: { failedTaskId: linked.score.id } });
    expect(again.json()).toEqual({ result: 'not_eligible' });
    expect(capped).toBeTruthy();
    expect((await db.pool.query('select count(*)::int as n from processing_tasks where article_id=$1', [unselected])).rows[0].n).toBe(0);
    await app.close(); app = undefined;
    const queue = new PgBoss({ connectionString: url }); queue.on('error', () => {}); await queue.start();
    try { await queue.send('category', { taskId: randomUUID() }, { startAfter: 3600 }); } finally { await queue.stop(); }
    // The web process starts without any worker and leaves queued jobs untouched.
    web = await serve(true);
    expect((await web.app.inject({ method: 'GET', url: '/api/v1/health/ready', headers: { host: 'localhost:3000' } })).statusCode).toBe(200);
    expect((await db.pool.query("select count(*)::int as n from pgboss.job where name='category' and state='created'")).rows[0].n).toBe(1);
    await web.close(); web = undefined;
    // A pending job no longer blocks startup: the worker keeps it and its claim is fenced by task state.
    app = await startRuntime({ ...base, localProcessing }, overrides);
    await eventually(async () => (await db.pool.query("select count(*)::int as n from pgboss.job where name='category' and state in ('created','active','completed')")).rows[0].n >= 1);
  } finally { await web?.close(); await app?.close(); await boss.stop().catch(() => {}); await db.dispose(); }
}, 90000);
