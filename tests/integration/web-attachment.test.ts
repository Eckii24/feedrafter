import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { PgBoss } from 'pg-boss';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { provisionArticleQueues } from '../../src/server/modules/enrichment/infra/article-worker.js';
import { provisionImportQueues } from '../../src/server/modules/feeds/infra/import-runner.js';
import { KARAKEEP_QUEUE } from '../../src/server/modules/reading-list/infra/karakeep-jobs.js';
import { migrateDatabase } from '../../src/server/kernel/db/migrate.js';
import { provisionScoreQueue } from '../../src/server/modules/enrichment/infra/score-admission.js';
import { buildApplication } from '../../src/server/serve.js';
import type { ServeConfig } from '../../src/server/kernel/config/config.js';
import { eventually } from '../helpers/article-processing-fixture.js';
import { createUsageDatabase } from '../helpers/usage-database.js';

let db: Awaited<ReturnType<typeof createUsageDatabase>>;
let url: string;
const headers = { host: 'localhost:3000' };
const config = (): ServeConfig => ({ databaseUrl: url, origin: 'http://localhost:3000', host: '127.0.0.1', port: 3000, trustedProxies: [], karakeepEnabled: true, localProcessingEnabled: true, fresh: { baseUrl: 'http://127.0.0.1:1/api/greader.php', email: 'fixture' } });
const bossConnections = async () => (await db.pool.query("select count(*)::int as n from pg_stat_activity where application_name = 'pgboss' and datname = current_database()")).rows[0].n as number;

// The same steps as the `migrate` command, against this disposable database.
async function migrate() {
  await migrateDatabase(db.pool);
  const boss = new PgBoss({ connectionString: url }); boss.on('error', () => {});
  await boss.start(); await provisionImportQueues(boss); await boss.createQueue(KARAKEEP_QUEUE); await provisionScoreQueue(boss); await provisionArticleQueues(boss); await boss.stop();
}

beforeAll(async () => {
  db = await createUsageDatabase();
  url = db.pool.options.connectionString!;
}, 90000);
afterAll(async () => { if (db) await db.dispose(); });

it('close() during the attach retry stops the loop promptly and leaves no queue connection', async () => {
  // Empty database: the first attempt fails, then the loop waits to retry. Nothing is migrated here.
  const start = vi.spyOn(PgBoss.prototype, 'start');
  try {
    const web = await buildApplication(config());
    await eventually(async () => start.mock.results.length > 0);
    await Promise.resolve(start.mock.results[0]!.value).catch(() => undefined);
    const attempts = start.mock.calls.length;
    const closing = Date.now();
    await web.close();
    expect(Date.now() - closing).toBeLessThan(2000);
    await delay(3500);
    expect(start.mock.calls.length).toBe(attempts);
    expect(await bossConnections()).toBe(0);
  } finally { start.mockRestore(); }
}, 60000);

it('starts against an empty database, then attaches after migrate without restart', async () => {
  const web = await buildApplication(config());
  const inject = (method: 'GET' | 'POST' | 'PATCH', path: string, payload?: object) => web.app.inject({ method, url: path, headers, ...(payload ? { payload } : {}) });
  try {
    expect((await inject('GET', '/api/v1/health/live')).statusCode).toBe(200);
    expect((await inject('GET', '/api/v1/health/ready')).statusCode).toBe(503);
    const runs = await inject('POST', '/api/v1/pipeline/runs', {});
    expect([runs.statusCode, runs.json().error.code]).toEqual([503, 'IMPORT_UNAVAILABLE']);
    const processing = await inject('POST', `/api/v1/articles/${randomUUID()}/processing`, {});
    expect([processing.statusCode, processing.json().error.code]).toEqual([503, 'PROCESSING_UNAVAILABLE']);
    const karakeep = await inject('POST', `/api/v1/articles/${randomUUID()}/karakeep`, {});
    expect([karakeep.statusCode, karakeep.json().error.code]).toEqual([503, 'KARAKEEP_UNAVAILABLE']);

    await migrate();
    expect((await inject('GET', '/api/v1/health/ready')).statusCode).toBe(200);
    await eventually(async () => (await inject('GET', '/api/v1/karakeep')).json().available === true);
    expect((await inject('POST', '/api/v1/pipeline/runs', {})).statusCode).toBe(202);

    const contextId = (await db.pool.query('select id from import_contexts limit 1')).rows[0].id as string;
    const articleId = (await db.pool.query("insert into articles(context_id,freshrss_id,title,imported_at) values ($1,$2,'Fixture',now()) returning id", [contextId, randomUUID()])).rows[0].id as string;
    const patched = await inject('PATCH', `/api/v1/articles/${articleId}`, { isRead: true });
    expect(patched.statusCode).toBe(200);
    expect(patched.json()).toMatchObject({ id: articleId, isRead: true });
  } finally { await web.close(); }
  expect(await bossConnections()).toBe(0);
}, 60000);
