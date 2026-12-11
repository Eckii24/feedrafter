import { randomUUID } from 'node:crypto';
import type { PgBoss } from 'pg-boss';
import { expect, it } from 'vitest';
import { enqueueExplicitArticles, runNextExplicitPreparation } from '../../src/server/modules/enrichment/infra/explicit-article-processing.js';
import { startAutomaticImportProcessing } from '../../src/server/modules/enrichment/infra/automatic-import-processing.js';
import { ImportStore } from '../../src/server/modules/feeds/infra/import-store.js';
import { ScoreAdmission } from '../../src/server/modules/enrichment/infra/score-admission.js';
import { TaskStore } from '../../src/server/kernel/queue/task-store.js';
import { articleProcessingFixture } from '../helpers/article-processing-fixture.js';

it('enqueues explicit processing without fetching, lets the worker run it once, and never recovers or retries implicitly', async () => {
  const f = await articleProcessingFixture();
  try {
    const store = new ImportStore(f.database.db);
    const context = await store.ensureContext('explicit-test', 'synthetic');
    const create = async (title: string | null = 'Test', feedText: string | null = null) => {
      const [row] = await store.importPageWithIdentities(context.id, [{ id: randomUUID(), title, url: 'https://example.com/article', author: null, publishedAt: null, feedId: null, feedTitle: null, feedText }], new Date());
      if (!row) throw new Error('Import failed');
      return row.id;
    };
    const body = Buffer.from(`<html><body><article><h1>Report</h1><p>${'A synthetic report with useful factual details. '.repeat(50)}</p></article></body></html>`);
    let fetches = 0;
    const deps = { db: f.database.db, boss: f.boss, web: { async get() { fetches++; return { status: 200, finalUrl: 'https://example.com/article', headers: { 'content-type': 'text/html' }, body }; } }, classifier: { async classify() { return { usable: true, probability: 1 }; } } };
    const enqueue = (ids: string[]) => enqueueExplicitArticles({ db: f.database.db }, ids);
    const drain = async (dependencies = deps) => { while (await runNextExplicitPreparation(dependencies)) { /* serial, one claim at a time */ } };
    const article = await create();
    await expect(enqueue([article, article.toUpperCase()])).rejects.toThrow();
    await expect(enqueue(Array.from({ length: 21 }, randomUUID))).rejects.toThrow();
    await expect(enqueue([article, 'invalid'])).rejects.toThrow();
    expect(fetches).toBe(0);
    const results = await Promise.all([enqueue([article]), enqueue([article])]);
    expect(results.flat().map(result => result.kind).sort()).toEqual(['already_started', 'queued']);
    expect(fetches).toBe(0);
    await drain();
    expect(fetches).toBe(1);
    const rows = await f.database.pool.query('select action, state, error_code from processing_tasks where article_id=$1', [article]);
    expect(rows.rows.filter(row => row.action === 'prepare')).toEqual([{ action: 'prepare', state: 'succeeded', error_code: null }]);
    expect(rows.rows.filter(row => row.action === 'category')).toHaveLength(1);

    // Neither usable page, feed body nor title: the preparation fails and nothing follows.
    const failed = await create(null);
    expect((await enqueue([failed])).map(result => result.kind)).toEqual(['queued']);
    await drain({ ...deps, classifier: { async classify() { return { usable: false, probability: 0 }; } } });
    expect((await enqueue([failed]))[0]?.kind).toBe('already_started');
    expect((await f.database.pool.query('select action,state from processing_tasks where article_id=$1', [failed])).rows).toEqual([{ action: 'prepare', state: 'failed' }]);

    // A denied page falls back to the stored FreshRSS body, then to title metadata; both continue the chain.
    const denied = { ...deps, web: { async get() { return { status: 403, finalUrl: 'https://example.com/article', headers: { 'content-type': 'text/html' }, body }; } } };
    const fromFeed = await create('Feed', 'A feed body with useful factual details. '.repeat(20));
    const metadataOnly = await create('Only a title');
    await enqueue([fromFeed, metadataOnly]);
    await drain(denied);
    const published = await f.database.pool.query(`select a.id, c.quality, c.failure_code, c.text, exists(select 1 from processing_tasks t where t.article_id=a.id and t.action='category') as chained
      from articles a join article_contents c on c.article_id=a.id where a.id = any($1::uuid[]) order by a.title`, [[fromFeed, metadataOnly]]);
    expect(published.rows).toEqual([
      { id: fromFeed, quality: 'usable', failure_code: 'access_denied', text: expect.stringContaining('feed body'), chained: true },
      { id: metadataOnly, quality: 'metadata', failure_code: 'access_denied', text: 'Only a title', chained: true },
    ]);

    // Same outcome mapping as the automatic path: a text saved after a failed quality check is labelled, not silent.
    const providerDown = await create();
    await enqueue([providerDown]);
    await drain({ ...deps, classifier: { async classify() { throw new Error('provider unavailable'); } } });
    expect((await f.database.pool.query('select state, error_code from processing_tasks where article_id=$1 and action=\'prepare\'', [providerDown])).rows).toEqual([{ state: 'succeeded', error_code: 'quality_provider_failed' }]);

    // Admission that cannot enqueue its handoff settles the preparation with an explicit error code; it is not retried.
    const ambiguous = await create();
    await enqueue([ambiguous]);
    const brokenBoss = { send: async () => null } as unknown as PgBoss;
    await expect(drain({ ...deps, boss: brokenBoss })).rejects.toThrow('Category job was not enqueued');
    expect((await f.database.pool.query('select action,state,error_code from processing_tasks where article_id=$1', [ambiguous])).rows).toEqual([{ action: 'prepare', state: 'succeeded', error_code: 'admission_unknown' }]);
    expect((await enqueue([ambiguous]))[0]?.kind).toBe('already_started');

    // A newer generation created while the worker is fetching makes the publication stale.
    const stale = await create();
    await enqueue([stale]);
    let release!: () => void;
    let fetched!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const entered = new Promise<void>(resolve => { fetched = resolve; });
    const pending = drain({ ...deps, web: { async get() { fetched(); await gate; return { status: 200, finalUrl: 'https://example.com/article', headers: { 'content-type': 'text/html' }, body }; } } });
    await entered;
    const at = new Date();
    await new TaskStore(f.database.db).createTask({ articleId: stale, action: 'prepare', generation: 2, createdAt: at, updatedAt: at });
    release();
    await pending;
    expect((await f.database.pool.query('select state, error_code from processing_tasks where article_id=$1 and generation=1', [stale])).rows).toEqual([{ state: 'superseded', error_code: 'stale_basis' }]);
    expect((await f.database.pool.query("select count(*)::int as count from processing_tasks where article_id=$1 and action='category'", [stale])).rows[0].count).toBe(0);
    expect((await enqueue([stale]))[0]?.kind).toBe('already_started');

    // The caller's array is copied at call time; later mutation cannot change the batch.
    const first = await create();
    const second = await create();
    const injected = await create();
    const ids = [first.toUpperCase(), second.toUpperCase()];
    const batch = enqueue(ids);
    ids.splice(0, ids.length, injected, ...Array.from({ length: 21 }, randomUUID));
    expect((await batch).map(result => [result.articleId, result.kind])).toEqual([[first, 'queued'], [second, 'queued']]);
    expect((await f.database.pool.query('select id from processing_tasks where article_id=$1', [injected])).rows).toHaveLength(0);
    await drain();

    // A score reevaluation admitted during preparation must not be superseded by first-time processing.
    const raced = await create();
    await enqueue([raced]);
    let releaseRace!: () => void;
    let raceFetched!: () => void;
    const raceGate = new Promise<void>(resolve => { releaseRace = resolve; });
    const raceEntered = new Promise<void>(resolve => { raceFetched = resolve; });
    const processing = drain({ ...deps, web: { async get() {
      raceFetched(); await raceGate;
      return { status: 200, finalUrl: 'https://example.com/article', headers: { 'content-type': 'text/html' }, body };
    } } });
    await raceEntered;
    const reevaluation = await new ScoreAdmission(f.database.db, f.boss).admit(raced);
    expect(reevaluation.result).toBe('ok');
    if (reevaluation.result !== 'ok') throw new Error('Reevaluation admission failed');
    expect(reevaluation.tasks).toHaveLength(1);
    releaseRace();
    await processing;
    const raceTasks = await f.database.pool.query('select id, action, state, error_code from processing_tasks where article_id=$1 order by action', [raced]);
    expect(raceTasks.rows.map(row => [row.action, row.state])).toEqual([['prepare', 'succeeded'], ['scores', 'queued']]);
    // First-time admission yields to the reevaluation: the outcome is recorded, as on the automatic path.
    expect(raceTasks.rows[0]?.error_code).toBe('admission_already_started');
    expect(raceTasks.rows[1]?.id).toBe(reevaluation.tasks[0]!.id);

    expect((await enqueue([randomUUID()]))[0]?.kind).toBe('not_found');
    const controller = new AbortController(); controller.abort();
    await expect(runNextExplicitPreparation(deps, controller.signal)).rejects.toThrow();
  } finally { await f.close(); }
}, 60000);

it('fails an explicit preparation left running by a stopped worker as interrupted when the next worker starts', async () => {
  const f = await articleProcessingFixture();
  try {
    const context = await new ImportStore(f.database.db).ensureContext('explicit-recovery', 'synthetic');
    const [row] = await new ImportStore(f.database.db).importPageWithIdentities(context.id, [{ id: randomUUID(), title: 'Interrupted', url: 'https://example.com/interrupted', author: null, publishedAt: null, feedId: null, feedTitle: null }], new Date());
    const articleId = row!.id;
    // What a crashed worker leaves behind: claimed, with an execution token, no outcome.
    await f.database.pool.query(`insert into processing_tasks(article_id, action, generation, state, execution_token, attempt_count, result, created_at, updated_at, started_at)
      values ($1, 'prepare', 1, 'running', gen_random_uuid(), 1, '{"explicitPreparation":{"version":1}}', now(), now(), now())`, [articleId]);
    const noProvider = { async get() { throw new Error('recovery must not fetch'); }, };
    // Worker start runs recovery before any claim loop; with nothing else queued, no provider call happens.
    const worker = await startAutomaticImportProcessing({ db: f.database.db, pool: f.database.pool, boss: f.boss, web: noProvider as never, classifier: { async classify() { throw new Error('recovery must not classify'); } } });
    await worker.close();
    expect((await f.database.pool.query('select state, error_code, ended_at is not null as ended from processing_tasks where article_id=$1', [articleId])).rows)
      .toEqual([{ state: 'failed', error_code: 'interrupted', ended: true }]);
  } finally { await f.close(); }
}, 60000);
