import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import * as processing from '../../src/server/modules/enrichment/infra/explicit-article-processing.js';
import { ImportStore } from '../../src/server/modules/feeds/infra/import-store.js';
import { PostgresUsageAdmissionStore } from '../../src/server/kernel/ai/usage-admission-store.js';
import { createArticleQualityClassifier } from '../../src/server/modules/content/application/classify-article-quality.js';
import { UsageService } from '../../src/server/kernel/ai/usage-service.js';
import { articleProcessingFixture } from '../helpers/article-processing-fixture.js';

type Deps = Parameters<typeof processing.runNextExplicitPreparation>[0];
const drain = async (deps: Deps) => { while (await processing.runNextExplicitPreparation(deps)) { /* serial */ } };
const taskStates = (pool: { query: (sql: string, values: unknown[]) => Promise<{ rows: Record<string, unknown>[] }> }, articleId: string) =>
  pool.query("select id, action, generation, state, error_code, result from processing_tasks where article_id=$1 and action='prepare' order by generation", [articleId]).then(result => result.rows);

it('explicitly retries a terminal failure once, retaining its history and admitting the new generation', async () => {
  const f = await articleProcessingFixture();
  try {
    const store = new ImportStore(f.database.db);
    const context = await store.ensureContext('retry-test', 'synthetic');
    const [article] = await store.importPageWithIdentities(context.id, [{ id: randomUUID(), title: null, url: 'https://example.com/article', author: null, publishedAt: null, feedId: null, feedTitle: null }], new Date());
    if (!article) throw new Error('Import failed');
    const body = Buffer.from(`<html><body><article><p>${'Synthetic useful report. '.repeat(100)}</p></article></body></html>`);
    let calls = 0;
    const deps = { db: f.database.db, boss: f.boss, web: { async get() { return { status: 200, finalUrl: 'https://example.com/article', headers: { 'content-type': 'text/html' }, body }; } }, classifier: { async classify() { calls++; return { usable: true, probability: 1 }; } } };
    const failed = { ...deps, classifier: { async classify() { return { usable: false, probability: 0 }; } } };
    expect((await processing.enqueueExplicitArticles({ db: f.database.db }, [article.id])).map(row => row.kind)).toEqual(['queued']);
    await drain(failed);
    const [before] = await taskStates(f.database.pool, article.id);
    if (!before) throw new Error('Expected a preparation task');
    expect(before).toMatchObject({ state: 'failed' });
    const attempts = [{ articleId: article.id, failedTaskId: before.id as string }];
    const results = await Promise.all([processing.enqueueFailedPreparationRetry({ db: f.database.db }, attempts), processing.enqueueFailedPreparationRetry({ db: f.database.db }, attempts)]);
    expect(results.flat().map(row => row.kind).sort()).toEqual(['already_started', 'queued']);
    await drain(deps);
    expect(calls).toBe(1);
    const history = await taskStates(f.database.pool, article.id);
    expect(history).toHaveLength(2);
    expect(history[0]).toEqual(before);
    expect(history[1]).toMatchObject({ generation: 2, state: 'succeeded', result: { explicitPreparationRetry: { version: 1, previousTaskId: before.id } } });
  } finally { await f.close(); }
}, 60000);

it('refuses stale authorizations, active work, content revisions and downstream tasks', async () => {
  const f = await articleProcessingFixture();
  try {
    const store = new ImportStore(f.database.db);
    const context = await store.ensureContext('retry-blocks', 'synthetic');
    const body = Buffer.from(`<html><body><article><p>${'Synthetic report details. '.repeat(100)}</p></article></body></html>`);
    let calls = 0;
    const deps = { db: f.database.db, boss: f.boss, web: { async get() { calls++; return { status: 200, finalUrl: 'https://example.com/article', headers: { 'content-type': 'text/html' }, body }; } }, classifier: { async classify() { return { usable: false, probability: 0 }; } } };
    const createFailed = async () => {
      const [article] = await store.importPageWithIdentities(context.id, [{ id: randomUUID(), title: null, url: 'https://example.com/article', author: null, publishedAt: null, feedId: null, feedTitle: null }], new Date());
      if (!article) throw new Error('Import failed');
      await processing.enqueueExplicitArticles({ db: f.database.db }, [article.id]);
      await drain(deps);
      const [failed] = await taskStates(f.database.pool, article.id);
      if (!failed || failed.state !== 'failed') throw new Error('Expected failure');
      return { articleId: article.id, failedTaskId: failed.id as string };
    };
    const retry = (attempts: { articleId: string; failedTaskId: string }[]) => processing.enqueueFailedPreparationRetry({ db: f.database.db }, attempts);
    const stale = await createFailed();
    expect((await retry([stale])).map(row => row.kind)).toEqual(['queued']);
    await drain(deps);
    const before = calls;
    expect((await retry([stale]))[0]?.kind).toBe('already_started');
    await drain(deps);
    expect(calls).toBe(before);

    const active = await createFailed();
    await f.database.pool.query("insert into processing_tasks (article_id, action, generation, state, created_at, updated_at) values ($1, 'prepare', 2, 'running', now(), now())", [active.articleId]);
    const downstream = await createFailed();
    await f.database.pool.query("insert into processing_tasks (article_id, action, generation, state, created_at, updated_at) values ($1, 'category', 1, 'failed', now(), now())", [downstream.articleId]);
    const revised = await createFailed();
    await f.database.pool.query('update articles set content_revision=1 where id=$1', [revised.articleId]);
    const rejected = await retry([active, downstream, revised]);
    expect(rejected.map(row => row.kind)).toEqual(['already_started', 'already_started', 'already_started']);
  } finally { await f.close(); }
}, 60000);

it('keeps previous usage, enforces the classifier cap on retry and keeps found text unassessed', async () => {
  const f = await articleProcessingFixture();
  try {
    const store = new ImportStore(f.database.db);
    const context = await store.ensureContext('retry-cap', 'synthetic');
    const [article] = await store.importPageWithIdentities(context.id, [{ id: randomUUID(), title: null, url: 'https://example.com/article', author: null, publishedAt: null, feedId: null, feedTitle: null }], new Date());
    if (!article) throw new Error('Import failed');
    const body = Buffer.from(`<html><body><article><p>${'Synthetic report details. '.repeat(100)}</p></article></body></html>`);
    const usage = new UsageService(new PostgresUsageAdmissionStore(f.database.pool, { now: () => new Date() }, f.database.pool, { classifier: { daily: 1, concurrency: 1 } }));
    let sent = 0;
    const classifier = createArticleQualityClassifier({ async classify(request, scope) {
      return usage.executeAttempt({ ...request.model, role: request.role, bucket: scope.bucket, ...(scope.taskId ? { taskId: scope.taskId } : {}) }, scope, async (_signal, permit) => {
        permit.consume(); sent++;
        return { kind: 'success', value: { answers: { usable: { type: 'bool', probability: 0 } }, usage: null }, terminal: { status: 'succeeded', inputTokens: null, outputTokens: null, costUsd: null, tokensSource: 'unknown', costSource: 'unknown', outcomeCode: null } };
      });
    } }, { kind: 'unverified', model: { provider: 'fake', model: 'fake' }, limits: { contextTokens: 10000, outputTokens: 100, framingTokens: 100, maxRequestBytes: 9000 } });
    const deps = { db: f.database.db, boss: f.boss, web: { async get() { return { status: 200, finalUrl: 'https://example.com/article', headers: { 'content-type': 'text/html' }, body }; } }, classifier };
    await processing.enqueueExplicitArticles({ db: f.database.db }, [article.id]);
    await drain(deps);
    const [initial] = await taskStates(f.database.pool, article.id);
    if (!initial || initial.state !== 'failed') throw new Error('Expected failure');
    const ledger = (await f.database.pool.query('select * from usage_ledger where task_id=$1', [initial.id])).rows;
    expect(ledger).toHaveLength(1);
    // The cap blocks a second provider call; the found text is still kept, marked as not assessed.
    expect((await processing.enqueueFailedPreparationRetry({ db: f.database.db }, [{ articleId: article.id, failedTaskId: initial.id as string }])).map(row => row.kind)).toEqual(['queued']);
    await drain(deps);
    expect(sent).toBe(1);
    expect((await taskStates(f.database.pool, article.id))[1]).toMatchObject({ generation: 2, state: 'succeeded' });
    expect((await f.database.pool.query('select quality from article_contents where article_id=$1', [article.id])).rows).toEqual([{ quality: 'unassessed' }]);
    expect((await f.database.pool.query('select * from usage_ledger where task_id=$1', [initial.id])).rows).toEqual(ledger);
    expect((await f.database.pool.query('select count(*)::int n from usage_ledger')).rows[0].n).toBe(1);
  } finally { await f.close(); }
}, 60000);
