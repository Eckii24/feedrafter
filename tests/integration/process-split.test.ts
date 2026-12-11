import { randomUUID } from 'node:crypto';
import { get, type IncomingMessage } from 'node:http';
import { PgBoss } from 'pg-boss';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { provisionArticleQueues } from '../../src/server/modules/enrichment/infra/article-worker.js';
import { ImportStore } from '../../src/server/modules/feeds/infra/import-store.js';
import { provisionImportQueues } from '../../src/server/modules/feeds/infra/import-runner.js';
import { migrateDatabase } from '../../src/server/kernel/db/migrate.js';
import { KARAKEEP_QUEUE } from '../../src/server/modules/reading-list/infra/karakeep-jobs.js';
import { provisionScoreQueue } from '../../src/server/modules/enrichment/infra/score-admission.js';
import { buildApplication } from '../../src/server/serve.js';
import { startWorker } from '../../src/server/worker.js';
import { eventually } from '../helpers/article-processing-fixture.js';
import { createUsageDatabase } from '../helpers/usage-database.js';

let db: Awaited<ReturnType<typeof createUsageDatabase>>;
let url: string;
let contextId: string;
const headers = { host: 'localhost:3000' };
const base = { databaseUrl: '', origin: 'http://localhost:3000', host: '127.0.0.1', port: 3000, trustedProxies: [] as string[] };

beforeAll(async () => {
  db = await createUsageDatabase();
  url = db.pool.options.connectionString!;
  base.databaseUrl = url;
  await migrateDatabase(db.pool);
  const boss = new PgBoss({ connectionString: url }); boss.on('error', () => {});
  await boss.start();
  await provisionImportQueues(boss); await boss.createQueue(KARAKEEP_QUEUE); await provisionScoreQueue(boss); await provisionArticleQueues(boss);
  await boss.stop();
  contextId = (await new ImportStore(db.db).ensureContext('process-split', 'synthetic')).id;
}, 90000);
afterAll(async () => { if (db) await db.dispose(); });

const serve = async (overrides: Partial<Parameters<typeof buildApplication>[0]> = {}) => { const web = await buildApplication({ databaseUrl: url, origin: base.origin, host: base.host, port: base.port, trustedProxies: [], karakeepEnabled: false, localProcessingEnabled: false, ...overrides }); await web.attached; return web; };

describe('web and worker split', () => {
  it('the web process registers no queue handler and no schedule, even with every integration enabled', async () => {
    const work = vi.spyOn(PgBoss.prototype, 'work');
    const schedule = vi.spyOn(PgBoss.prototype, 'schedule');
    const createQueue = vi.spyOn(PgBoss.prototype, 'createQueue');
    const web = await serve({ fresh: { baseUrl: 'http://127.0.0.1:1/api/greader.php', email: 'fixture' }, karakeepEnabled: true, localProcessingEnabled: true });
    try {
      expect(work).not.toHaveBeenCalled(); expect(schedule).not.toHaveBeenCalled(); expect(createQueue).not.toHaveBeenCalled();
      // Requests are only recorded: the import start creates a run and a queued job, and nothing runs.
      const response = await web.app.inject({ method: 'POST', url: '/api/v1/pipeline/runs', headers, payload: {} });
      expect(response.statusCode).toBe(202);
      expect((await db.pool.query("select count(*)::int as n from pgboss.job where name='import' and state='created'")).rows[0].n).toBe(1);
      expect((await db.pool.query('select count(*)::int as n from worker_heartbeats')).rows[0].n).toBe(0);
      expect((await web.app.inject({ url: '/api/v1/activity', headers })).json()).toMatchObject({ worker: { state: 'unknown', lastSeenAt: null, processing: null }, import: { status: 'queued' } });
    } finally { await web.close(); work.mockRestore(); schedule.mockRestore(); createQueue.mockRestore(); }
  }, 60000);

  it('the worker refuses a second concurrent instance and its heartbeat is shown as online', async () => {
    const first = await startWorker(base);
    try {
      await expect(startWorker(base)).rejects.toThrow('Worker already running');
      expect((await db.pool.query("select processing from worker_heartbeats where worker='worker'")).rows).toEqual([{ processing: 'disabled' }]);
      const web = await serve();
      try { expect((await web.app.inject({ url: '/api/v1/activity', headers })).json().worker).toMatchObject({ state: 'online', processing: 'disabled' }); }
      finally { await web.close(); }
    } finally { await first.close(); }
    const again = await startWorker(base);
    await again.close();
  }, 60000);

  it('reports worker state, the latest import run, task counts and the bounded task list', async () => {
    const score = (await db.pool.query('select id, name from score_definitions order by id limit 1')).rows[0] as { id: string; name: string };
    const article = async (title: string) => (await db.pool.query("insert into articles(context_id,freshrss_id,title,imported_at,content_revision) values ($1,$2,$3,now(),1) returning id", [contextId, randomUUID(), title])).rows[0].id as string;
    const task = (articleId: string, action: string, state: string, options: { generation?: number; scoreTargetId?: string; errorCode?: string; updatedAt?: string; startedAt?: boolean } = {}) =>
      db.pool.query(`insert into processing_tasks(article_id, action, generation, state, error_code, score_target_id, started_at, created_at, updated_at, ended_at)
        values ($1, $2, $3, $4, $5, $6, case when $7 then now() else null end, now(), coalesce($8::timestamptz, now()), case when $4 in ('failed','succeeded') then coalesce($8::timestamptz, now()) else null end)`,
      [articleId, action, options.generation ?? 1, state, options.errorCode ?? null, options.scoreTargetId ?? null, options.startedAt ?? false, options.updatedAt ?? null]);
    const alpha = await article('Alpha'); const beta = await article('Beta'); const gamma = await article('Gamma');
    const delta = await article('Delta'); const epsilon = await article('Epsilon'); const zeta = await article('Zeta'); const eta = await article('Eta');
    await task(alpha, 'category', 'running', { startedAt: true });
    await task(alpha, 'tags', 'queued', { updatedAt: new Date(Date.now() - 180_000).toISOString() });
    await task(beta, 'scores', 'queued', { scoreTargetId: score.id, updatedAt: new Date(Date.now() - 120_000).toISOString() });
    await task(gamma, 'summary', 'failed', { errorCode: 'provider_failure', updatedAt: new Date(Date.now() - 2 * 3_600_000).toISOString() });
    await task(delta, 'prepare', 'failed', { errorCode: 'old', updatedAt: new Date(Date.now() - 2 * 86_400_000).toISOString() });
    await task(epsilon, 'karakeep', 'queued');
    await task(zeta, 'tags', 'paused_budget', { errorCode: 'daily_limit', updatedAt: new Date(Date.now() - 60_000).toISOString() });
    await task(eta, 'category', 'retry_wait', { errorCode: 'provider_rate_limited', updatedAt: new Date(Date.now() - 30_000).toISOString() });
    const run = (await db.pool.query("insert into processing_runs(context_id,status,phase,fetched_count,confirmed_count,pending_count,started_at,ended_at) values ($1,'succeeded','complete',3,3,0,now(),now()) returning id", [contextId])).rows[0].id as string;
    await db.pool.query("insert into worker_heartbeats(worker,started_at,seen_at,processing) values ('worker',now(),now(),'refused') on conflict (worker) do update set seen_at=now(), processing='refused'");
    const web = await serve();
    try {
      const read = async () => (await web.app.inject({ url: '/api/v1/activity', headers })).json();
      const online = await read();
      expect(online.worker).toMatchObject({ state: 'online', processing: 'refused', lastSeenAt: expect.any(String) });
      // The latest run by start time is this one (newer than the run started by the previous test).
      expect(online.import).toMatchObject({ id: run, contextId, status: 'succeeded', phase: 'complete', fetchedCount: 3, confirmedCount: 3, pendingCount: 0, endedAt: expect.any(String), errorCode: null });
      expect(online.counts).toEqual({ running: 1, queued: 2, waiting: 1, paused: 1, failedRecent: 1 });
      // Running first, then active by recency, then failures of the last 24 hours; karakeep and older failures are absent.
      expect(online.items.map((item: { state: string }) => item.state)).toEqual(['running', 'retry_wait', 'paused_budget', 'queued', 'queued', 'failed']);
      expect(online.items[0]).toEqual({ taskId: expect.any(String), articleId: alpha, articleTitle: 'Alpha', action: 'category', scoreName: null, state: 'running', errorCode: null, startedAt: expect.any(String), updatedAt: expect.any(String) });
      expect(online.items.find((item: { action: string }) => item.action === 'scores')).toMatchObject({ articleId: beta, scoreName: score.name, state: 'queued' });
      expect(online.items.some((item: { articleId: string }) => [delta, epsilon].includes(item.articleId))).toBe(false);
      expect(online.items.at(-1)).toMatchObject({ articleId: gamma, action: 'summary', state: 'failed', errorCode: 'provider_failure' });
      expect(Object.keys(online.items[0]).sort()).toEqual(['action', 'articleId', 'articleTitle', 'errorCode', 'scoreName', 'startedAt', 'state', 'taskId', 'updatedAt']);
      await db.pool.query("update worker_heartbeats set seen_at = now() - interval '2 minutes' where worker='worker'");
      expect((await read()).worker).toMatchObject({ state: 'offline' });
    } finally { await web.close(); }
  }, 60000);

  it('coalesces worker progress into at most one activity.changed per tick, with at most 100 article IDs', async () => {
    const web = await serve();
    const server = web.app.server;
    await web.app.listen({ host: '127.0.0.1', port: 0 });
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected TCP listener');
    let stream: IncomingMessage | undefined;
    let text = '';
    try {
      stream = await new Promise<IncomingMessage>((resolve, reject) => get({ host: '127.0.0.1', port: address.port, path: '/api/v1/events', headers }, resolve).on('error', reject));
      stream.on('data', chunk => { text += chunk.toString(); });
      const messages = () => text.split('\n').filter(line => line.startsWith('data: ')).map(line => JSON.parse(line.slice(6)) as { type: string; articleIds?: string[] });
      // Let the first poll prime its snapshot before changing anything.
      await new Promise(resolve => setTimeout(resolve, 4500));
      const before = messages().length;
      await db.pool.query("insert into articles(context_id,freshrss_id,title,imported_at,content_revision) select $1, gen_random_uuid()::text, 'Bulk '||g, now(), 1 from generate_series(1, 120) g", [contextId]);
      await db.pool.query("insert into processing_tasks(article_id, action, generation, state, created_at, updated_at) select id, 'prepare', 1, 'queued', now(), now() from articles where title like 'Bulk %' and context_id=$1", [contextId]);
      await eventually(async () => messages().some(message => message.type === 'activity.changed' && (message.articleIds?.length ?? 0) > 0));
      await new Promise(resolve => setTimeout(resolve, 2500));
      const bulk = messages().slice(before).filter(message => message.type === 'activity.changed');
      expect(bulk).toHaveLength(1);
      expect(bulk[0]!.articleIds).toHaveLength(100);
      // An import-only change is still one message, without article IDs.
      await db.pool.query("insert into processing_runs(context_id,status,phase,started_at) values ($1,'succeeded','complete',now())", [contextId]);
      await eventually(async () => messages().some(message => message.type === 'activity.changed' && message.articleIds?.length === 0));
      expect(messages().filter(message => message.type === 'pipeline.changed' || message.type === 'task.changed')).toEqual([]);
    } finally { stream?.destroy(); await web.close(); }
  }, 60000);

  it('polls only while a client listens; the first client after idle starts from a fresh baseline', async () => {
    const articleId = (await db.pool.query("insert into articles(context_id,freshrss_id,title,imported_at,content_revision) values ($1,$2,'Idle',now(),1) returning id", [contextId, randomUUID()])).rows[0].id as string;
    await db.pool.query("insert into processing_tasks(article_id, action, generation, state, created_at, updated_at) values ($1,'prepare',1,'queued',now(),now())", [articleId]);
    const web = await serve();
    await web.app.listen({ host: '127.0.0.1', port: 0 });
    const address = web.app.server.address();
    if (!address || typeof address === 'string') throw new Error('Expected TCP listener');
    const open = () => new Promise<{ stream: IncomingMessage; messages: () => { type: string; articleIds?: string[] }[] }>((resolve, reject) => {
      get({ host: '127.0.0.1', port: address.port, path: '/api/v1/events', headers }, (stream) => {
        let text = '';
        stream.on('data', chunk => { text += chunk.toString(); });
        resolve({ stream, messages: () => text.split('\n').filter(line => line.startsWith('data: ')).map(line => JSON.parse(line.slice(6)) as { type: string; articleIds?: string[] }) });
      }).on('error', reject);
    });
    const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
    try {
      const first = await open();
      await wait(2500);
      first.stream.destroy();
      await wait(300);
      // Changed while nobody listens: no poll runs, and the next client must not be told about it.
      await db.pool.query("update processing_tasks set state='running', updated_at=now() where article_id=$1", [articleId]);
      const second = await open();
      await wait(2500);
      expect(second.messages().filter(message => message.type === 'activity.changed')).toEqual([]);
      await db.pool.query("update processing_tasks set state='succeeded', updated_at=now() where article_id=$1", [articleId]);
      await eventually(async () => second.messages().some(message => message.type === 'activity.changed' && message.articleIds?.includes(articleId)));
      second.stream.destroy();
    } finally { await web.close(); }
  }, 60000);

  it('a lost worker lock resolves the worker lifecycle and frees the lock for a successor', async () => {
    const worker = await startWorker(base);
    const holder = (await db.pool.query("select pid from pg_locks where locktype='advisory' and granted and classid=18420 and objid=3")).rows[0] as { pid: number } | undefined;
    expect(holder).toBeDefined();
    await db.pool.query('select pg_terminate_backend($1)', [holder!.pid]);
    await worker.lost;
    await worker.close();
    const successor = await startWorker(base);
    await successor.close();
  }, 60000);

});
