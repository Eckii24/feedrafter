import { randomUUID } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PgBoss } from 'pg-boss';
import { expect, it, vi } from 'vitest';
import { ImportJobs, runImport } from '../../src/server/modules/feeds/infra/import-jobs.js';
import { provisionImportQueues, recoverImports } from '../../src/server/modules/feeds/infra/import-runner.js';
import { ImportStore } from '../../src/server/modules/feeds/infra/import-store.js';
import { KarakeepJobs, provisionReadingListQueues, runKarakeep } from '../../src/server/modules/reading-list/infra/karakeep-jobs.js';
import { createUsageDatabase } from '../helpers/usage-database.js';
import { migrateDatabase } from '../../src/server/kernel/db/migrate.js';
import { buildHttpApp } from '../../src/server/http/app.js';
import { buildApplication } from '../../src/server/serve.js';
import { startWorker } from '../../src/server/worker.js';
import { provisionEnrichmentQueues, type LocalOverrides } from '../../src/server/modules/enrichment/worker.js';
import { ContentStore } from '../../src/server/modules/content/infra/content-store.js';
import { requestNextManualSummary, SummaryRequests } from '../../src/server/modules/summaries/infra/summary-jobs.js';
import { fallbackCategoryId } from '../../src/shared/taxonomy.js';
import { eventually } from '../helpers/article-processing-fixture.js';

it('saves one manual article, membership and prepare intent even for concurrent equivalent URLs', async () => {
  const database = await createUsageDatabase();
  const folder = await mkdtemp(join(tmpdir(), 'manual-reading-list-old-'));
  const boss = new PgBoss({ connectionString: database.pool.options.connectionString! });
  boss.on('error', () => {});
  try {
    await mkdir(join(folder, 'meta'));
    const journal = JSON.parse(await readFile('drizzle/meta/_journal.json', 'utf8')) as { entries: { tag: string }[] };
    journal.entries = journal.entries.filter(entry => Number(entry.tag.slice(0, 4)) <= 28);
    expect(journal.entries.at(-1)?.tag).toBe('0028_reading_list');
    await writeFile(join(folder, 'meta/_journal.json'), JSON.stringify(journal));
    for (const entry of journal.entries) await copyFile(`drizzle/${entry.tag}.sql`, join(folder, `${entry.tag}.sql`));
    await migrateDatabase(database.pool, folder);
    const [oldContext] = (await database.pool.query("insert into import_contexts(instance, account) values ('local', 'reading-list') returning id")).rows;
    const [oldArticle] = (await database.pool.query("insert into articles(context_id,freshrss_id,title,imported_at,is_read) values ($1,'legacy','Existing reader article',now(),true) returning id", [oldContext.id])).rows;
    await migrateDatabase(database.pool);
    await migrateDatabase(database.pool);
    await boss.start();
    await provisionImportQueues(boss);
    const app = await buildHttpApp({ ...database, origin: 'http://localhost:3000', trustedProxies: [] });
    const headers = { host: 'localhost:3000' };
    try {
      const save = (url: unknown) => app.inject({ method: 'POST', url: '/api/v1/reading-list/urls', headers, payload: { url } });
      for (const invalid of ['http://127.1', 'https://@example.org/a', 'https:example.org', ['kein link'], { href: 'https://example.org/a' }]) {
        expect((await save(invalid)).statusCode).toBe(400);
      }
      const results = await Promise.all(['HTTPS://EXAMPLE.ORG:443/a#one', 'https://example.org/a#two', 'https://example.org/a'].map(save));
      expect(results.map(r => r.statusCode)).toEqual([200, 200, 200]);
      const items = results.map(r => r.json());
      const id = items[0].articleId;
      expect(items.every(item => item.articleId === id)).toBe(true);
      expect(items.filter(item => !item.reused)).toHaveLength(1);
      expect((await app.inject({ url: '/api/v1/articles', headers })).json()).toMatchObject({ total: 1, items: [{ id, origin: 'manual', url: 'https://example.org/a', hasSummary: false, readingListState: 'saved' }] });
      expect((await database.pool.query('select article_id, added_via from reading_list_items')).rows).toEqual([{ article_id: id, added_via: 'url' }]);
      expect((await database.pool.query('select action, state from processing_tasks')).rows).toEqual([{ action: 'prepare', state: 'queued' }]);
      expect((await app.inject({ url: `/api/v1/articles/${oldArticle.id}`, headers })).json()).toMatchObject({ origin: 'freshrss', freshrssId: 'legacy', isRead: true });
      expect((await app.inject({ url: '/api/v1/sources', headers })).json().items).toContainEqual(expect.objectContaining({ title: 'Manuell hinzugefügt' }));
      expect((await app.inject({ url: '/api/v1/activity', headers })).json()).toMatchObject({
        worker: { state: 'unknown' }, items: [expect.objectContaining({ articleId: id, action: 'prepare', state: 'queued' })],
      });
      const contexts = await database.pool.query('select id, kind from import_contexts order by kind');
      expect(contexts.rows).toEqual([{ id: oldContext.id, kind: 'freshrss' }, { id: expect.any(String), kind: 'manual' }]);
      const manualContext = contexts.rows[1].id as string;
      expect((await new ImportStore(database.db).ensureContext('local', 'reading-list')).id).toBe(oldContext.id);
      const jobs = new ImportJobs(database.db, boss);
      expect(await jobs.wakeDue(new Date(), [])).toBe(0);
      expect(await jobs.wakeDue(new Date('2126-01-01'), [manualContext])).toBe(0);
      expect(await jobs.wakeDue(new Date('2126-02-01'))).toBe(1);
      expect((await database.pool.query('select context_id from processing_runs')).rows).toEqual([{ context_id: oldContext.id }]);
      await expect(jobs.startImport(manualContext)).rejects.toThrow('Import context not found');
      await expect(new ImportStore(database.db).importPage(manualContext, [], new Date())).rejects.toThrow('FreshRSS import context not found');
      // Even if a stale/invalid run was recorded outside the API, neither recovery nor dispatch may touch it.
      const [badRun] = (await database.pool.query('insert into processing_runs(context_id, started_at) values ($1,now()) returning id', [manualContext])).rows;
      await recoverImports(database.db, boss);
      expect((await database.pool.query("select id from pgboss.job where name='import' and data->>'runId' = $1", [badRun.id])).rows).toEqual([]);
      const fresh = vi.fn(() => { throw new Error('Must never dispatch a manual context'); });
      await runImport(database.pool, badRun.id, fresh, { lastAttempt: true });
      expect(fresh).not.toHaveBeenCalled();
      expect((await database.pool.query('select * from freshrss_acknowledgements')).rows).toEqual([]);
    } finally { await app.close(); }
  } finally { await boss.stop().catch(() => {}); await rm(folder, { recursive: true, force: true }); await database.dispose(); }
}, 90000);

it('bookmarks a new manual article and queues its Karakeep mirror atomically without marking it read', async () => {
  const database = await createUsageDatabase();
  const boss = new PgBoss({ connectionString: database.pool.options.connectionString! });
  boss.on('error', () => {});
  try {
    await migrateDatabase(database.pool);
    await boss.start();
    const app = await buildHttpApp({ ...database, origin: 'http://localhost:3000', trustedProxies: [], karakeep: new KarakeepJobs(boss) });
    const headers = { host: 'localhost:3000' };
    const url = 'https://example.org/karakeep';
    const req = (method: 'GET' | 'PUT' | 'POST', url: string, payload?: object) => app.inject({ method, url, headers, ...(payload ? { payload } : {}) });
    const save = () => req('POST', '/api/v1/reading-list/urls', { url });
    try {
      expect((await req('POST', '/api/v1/reading-list/urls', { url, backend: 'native' })).statusCode).toBe(400);
      await req('PUT', '/api/v1/reading-list', { karakeepMirror: true });
      // The mirror cannot be queued without its queue; no partial intake should commit.
      expect((await save()).statusCode).toBe(500);
      expect((await database.pool.query("select * from import_contexts where kind='manual'")).rows).toEqual([]);
      expect((await database.pool.query('select * from articles')).rows).toEqual([]);
      expect((await database.pool.query('select * from reading_list_items')).rows).toEqual([]);
      await provisionReadingListQueues(boss);
      const results = await Promise.all([save(), save(), save()]);
      expect(results.map(r => r.statusCode)).toEqual([200, 200, 200]);
      const items = results.map(r => r.json());
      const { articleId, karakeepTaskId: taskId } = items[0];
      expect(typeof taskId).toBe('string');
      expect(items.every(item => item.articleId === articleId && item.karakeepTaskId === taskId)).toBe(true);
      expect(items.filter(item => !item.reused)).toHaveLength(1);
      expect((await req('GET', '/api/v1/articles')).json().items).toMatchObject([{ id: articleId, isRead: false, readingListState: 'saved', karakeepState: 'pending' }]);
      expect((await database.pool.query('select article_id, added_via from reading_list_items')).rows).toEqual([{ article_id: articleId, added_via: 'url' }]);
      expect((await database.pool.query("select data from pgboss.job where name='karakeep'")).rows).toEqual([{ data: { taskId } }]);
      const create = vi.fn(async () => ({ kind: 'created' as const, bookmark: { id: 'fake-bookmark', url } }));
      await runKarakeep(database.db, { create, checkUrl: vi.fn() }, taskId);
      expect(create).toHaveBeenCalledExactlyOnceWith(url, undefined);
      expect((await req('GET', `/api/v1/articles/${articleId}`)).json()).toMatchObject({ isRead: false, karakeepState: 'saved', readingListState: 'saved' });
      expect((await req('POST', `/api/v1/articles/${articleId}/reading-list`, {})).json()).toEqual({ reused: true, karakeepTaskId: taskId });
      expect((await database.pool.query('select action, state from processing_tasks order by action')).rows).toEqual([
        { action: 'karakeep', state: 'succeeded' }, { action: 'prepare', state: 'queued' },
      ]);
    } finally { await app.close(); }
  } finally { await boss.stop().catch(() => {}); await database.dispose(); }
}, 90000);

it('uses the offline worker and real usage admission for preparation, category, tags, scores and one automatic summary', async () => {
  const database = await createUsageDatabase();
  const databaseUrl = database.pool.options.connectionString!;
  const boss = new PgBoss({ connectionString: databaseUrl });
  boss.on('error', () => {});
  let worker: Awaited<ReturnType<typeof startWorker>> | undefined;
  let web: Awaited<ReturnType<typeof buildApplication>> | undefined;
  const { pool, db } = database;
  try {
    await migrateDatabase(pool);
    await boss.start(); await provisionEnrichmentQueues(boss); await boss.stop();
    await pool.query("update model_roles set provider='openai-codex',model='gpt-6-luna' where role in ('tags','context_reduction')");
    await pool.query("update model_roles set provider='incompatible',model='incompatible' where role='summary'");
    await pool.query('update score_definitions set active = (id = (select min(id::text)::uuid from score_definitions)), auto_summary_min_score = null');
    const config = { databaseUrl, origin: 'http://localhost:3000', host: '127.0.0.1', port: 3000, trustedProxies: [] };
    const headers = { host: 'localhost:3000' };
    const fetches: string[] = [];
    const content = 'An offline synthetic report with independent details and meaningful information. '.repeat(30);
    const terminal = { status: 'succeeded' as const, inputTokens: null, outputTokens: null, costUsd: null, tokensSource: 'unknown' as const, costSource: 'unknown' as const, outcomeCode: null };
    const overrides: LocalOverrides = {
      web: { async get(url) {
        fetches.push(url);
        return { status: 200, finalUrl: url, headers: { 'content-type': 'text/html' }, body: Buffer.from(`<html><body><article><h1>Offline report</h1><p>${content}</p></article></body></html>`) };
      } },
      async createAi(service) {
        return {
          async classify(request, scope) {
            return service.executeAttempt({ ...request.model, role: request.role, bucket: scope.bucket, taskId: scope.taskId! }, scope, async (_signal, permit) => {
              permit.consume();
              const [key, q] = Object.entries(request.questions)[0]!;
              const choice = q.type === 'choice' ? Object.keys(q.criteria).find(id => id !== fallbackCategoryId)! : '';
              const answer = q.type === 'bool' ? { type: 'bool' as const, probability: 1 }
                : q.type === 'choice' ? { type: 'choice' as const, choice, confidence: 1, probabilities: Object.fromEntries(Object.keys(q.criteria).map(id => [id, Number(id === choice)])) }
                : { type: 'score' as const, score: 2, confidence: 1, criteria: q.criteria };
              return { kind: 'success', value: { answers: { [key]: answer }, usage: null }, terminal };
            });
          },
          async generate(request, scope) {
            return service.executeAttempt({ ...request.model, role: request.role, bucket: scope.bucket, taskId: scope.taskId! }, scope, async (_signal, permit) => {
              permit.consume();
              // Formatting keeps the text (a manual URL is a bookmark); the summary then reads it.
              const text = request.role === 'summary' ? 'Summary of the offline report.' : request.role === 'formatting' ? (JSON.parse(request.user) as { text: string }).text : '{"tags":["synthetic topic"]}';
              return { kind: 'success', value: { text, usage: null }, terminal };
            });
          },
          async createRestrictedSession() { throw new Error('Unexpected session'); },
        };
      },
    };
    web = await buildApplication({ ...config, karakeepEnabled: false, localProcessingEnabled: true });
    await web.attached;
    const save = (url: string) => web!.app.inject({ method: 'POST', url: '/api/v1/reading-list/urls', headers, payload: { url } });
    const response = await save('https://example.org/offline');
    expect(response.statusCode).toBe(200);
    const id = response.json().articleId as string;
    const taskState = async (id: string, action: string) => (await pool.query('select state from processing_tasks where article_id=$1 and action=$2', [id, action])).rows[0]?.state;
    expect(await taskState(id, 'prepare')).toBe('queued');
    expect(fetches).toEqual([]);
    expect((await pool.query('select * from usage_ledger')).rows).toEqual([]);

    const start = () => startWorker({ ...config, localProcessing: { classifierConcurrency: 2, automaticDaily: 10, automaticConcurrency: 4, typesafeKey: 'not-used' } }, overrides);
    worker = await start();
    await eventually(async () => await taskState(id, 'scores') === 'succeeded');
    expect(await taskState(id, 'summary')).toBeUndefined();
    expect((await web.app.inject({ url: `/api/v1/articles/${id}/summary`, headers })).json()).toMatchObject({ status: 'missing' });
    await worker.close(); worker = undefined;

    // Simulate the durable checkpoint after publishing another article's preparation,
    // before category admission. Restart must hand off without fetching/classifying it again.
    const recoveredId = (await save('https://example.org/interrupted-handoff')).json().articleId as string;
    const token = randomUUID();
    const [prepare] = (await pool.query("update processing_tasks set state='running',execution_token=$1 where article_id=$2 and action='prepare' returning id", [token, recoveredId])).rows;
    await new ContentStore(db).publishTask({ taskId: prepare.id, articleId: recoveredId, action: 'prepare', expectedContentRevision: 0, generation: 1, executionToken: token },
      { kind: 'success', content: { text: content, quality: 'usable', capturedAt: new Date() }, at: new Date() });
    await pool.query("update model_roles set provider='openai-codex',model='gpt-6-luna' where role='summary'");
    worker = await start();
    await eventually(async () => await taskState(id, 'summary') === 'succeeded' && await taskState(recoveredId, 'summary') === 'succeeded' && await taskState(recoveredId, 'scores') === 'succeeded');
    // The page itself is fetched for its text once; the rest are the page-metadata lookups (title, site, favicon).
    expect(fetches.filter(url => url === 'https://example.org/offline')).toHaveLength(2);
    expect(fetches.every(url => url.startsWith('https://example.org/'))).toBe(true);
    expect((await save('https://example.org/offline#duplicate')).json()).toMatchObject({ articleId: id, reused: true });
    for (const article of [id, recoveredId]) {
      expect((await pool.query('select action, state from processing_tasks where article_id=$1 order by action', [article])).rows).toEqual(
        ['category', 'format', 'prepare', 'scores', 'summary', 'tags'].map(action => ({ action, state: 'succeeded' })));
      expect((await web.app.inject({ url: `/api/v1/articles/${article}/summary`, headers })).json()).toMatchObject({ status: article === id ? 'limited' : 'current', text: 'Summary of the offline report.' });
    }
    expect((await pool.query("select role, bucket from usage_ledger where task_id in (select id::text from processing_tasks where article_id=$1) order by role", [id])).rows).toEqual([
      { role: 'category', bucket: 'classifier' }, { role: 'formatting', bucket: 'automatic' }, { role: 'quality', bucket: 'classifier' }, { role: 'scores', bucket: 'classifier' },
      { role: 'summary', bucket: 'automatic' }, { role: 'tags', bucket: 'automatic' },
    ]);
    // Neither resaving nor the summary reconciler retries a possibly dispatched summary.
    await worker.close(); worker = undefined;
    await pool.query("delete from article_summaries where article_id=$1", [id]);
    await pool.query("update processing_tasks set state='running' where article_id=$1 and action='summary'", [id]);
    worker = await start();
    expect(await taskState(id, 'summary')).toBe('failed');
    await requestNextManualSummary(db);
    expect(await new SummaryRequests(db).request(id, { onlyIfNoSummary: true, automatic: true })).toEqual({ kind: 'already_requested' });
    expect((await pool.query("select state, error_code from processing_tasks where article_id=$1 and action='summary'", [id])).rows).toEqual([{ state: 'failed', error_code: 'interrupted' }]);
    expect((await web.app.inject({ url: `/api/v1/articles/${id}/summary`, headers })).json()).toMatchObject({ status: 'missing', request: { state: 'failed', errorCode: 'interrupted' } });
  } finally {
    await web?.close(); await worker?.close(); await boss.stop().catch(() => {}); await database.dispose();
  }
}, 90000);
