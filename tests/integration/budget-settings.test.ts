import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { migrateDatabase } from '../../src/server/kernel/db/migrate.js';
import { PostgresUsageAdmissionStore } from '../../src/server/kernel/ai/usage-admission-store.js';
import { UsageStore } from '../../src/server/modules/system/infra/usage-store.js';
import { UsageService, type AttemptResult } from '../../src/server/kernel/ai/usage-service.js';
import { ceilingsByBucket, type LocalCeilings } from '../../src/server/kernel/config/config.js';
import type { ReservationIntent, TerminalUsage } from '../../src/server/kernel/ai/usage.js';
import { buildHttpApp, type HttpDependencies } from '../../src/server/http/app.js';
import { registerBudgetRoutes, type BucketCeilings } from '../../src/server/modules/system/http/budgets.js';
import { createUsageDatabase } from '../helpers/usage-database.js';
import { schemaController } from '../../src/server/kernel/http/validation.js';

let db: Awaited<ReturnType<typeof createUsageDatabase>>;
const noCeilings: LocalCeilings = { classifierConcurrency: null, automaticDaily: null, automaticConcurrency: null };
const clock = { now: () => new Date('2026-03-10T12:00:00Z') };
const intent = (bucket: ReservationIntent['bucket']): ReservationIntent => ({ bucket, role: bucket === 'classifier' ? 'quality' : 'summary', provider: 'budget-test', model: 'model' });
const scope = (bucket: ReservationIntent['bucket']) => ({ bucket, signal: new AbortController().signal });
const done: TerminalUsage & { status: 'succeeded' } = { status: 'succeeded', inputTokens: null, outputTokens: null, costUsd: null, tokensSource: 'unknown', costSource: 'unknown', outcomeCode: null };

/** A bare route instance with the production Ajv options, a fixed UTC clock and real PostgreSQL. */
async function routes(ceilings?: BucketCeilings): Promise<FastifyInstance> {
  const app = Fastify({ logger: false, ajv: { customOptions: { removeAdditional: false } }, schemaController });
  // The application's error handler: the 400 response schema expects `{ error: { code, message, requestId } }`.
  app.setErrorHandler((error, request, reply) => {
    const status = (error as { validation?: unknown }).validation ? 400 : 500;
    void reply.code(status).send({ error: { code: status === 400 ? 'INVALID_REQUEST' : 'INTERNAL_ERROR', message: 'x', requestId: request.id } });
  });
  registerBudgetRoutes(app, { usage: new UsageStore(db.db), ...(ceilings ? { ceilings } : {}), now: clock.now });
  await app.ready();
  return app;
}
const json = { 'content-type': 'application/json' };
const patch = (app: FastifyInstance, bucket: string, payload: unknown) => app.inject({ method: 'PATCH', url: `/api/v1/settings/budgets/${bucket}`, headers: json, payload: JSON.stringify(payload) });

beforeAll(async () => { db = await createUsageDatabase(); await migrateDatabase(db.pool); }, 30000);
afterAll(async () => { await db?.dispose(); }, 30000);
beforeEach(async () => {
  await db.pool.query("delete from usage_ledger; delete from request_counters; update budget_settings set daily_requests=250, concurrency=1 where bucket='automatic'; update budget_settings set daily_requests=50, concurrency=1 where bucket='interactive'; update budget_settings set daily_requests=null, concurrency=2 where bucket='classifier'; update budget_settings set daily_requests=null, concurrency=null where bucket='transcription'; update budget_settings set extra_requests=0, extra_day_utc=null, extra_granted_at=null");
});

describe('budget settings API', () => {
  it('lists every bucket with saved limits, editability, server ceiling and effective limits', async () => {
    const app = await routes({ automatic: { daily: 100, concurrency: null }, classifier: { daily: null, concurrency: 1 } });
    try {
      const response = await app.inject({ url: '/api/v1/settings/budgets' });
      expect(response.statusCode).toBe(200);
      expect(response.headers['cache-control']).toBe('no-store');
      expect(response.json().items).toEqual([
        { bucket: 'automatic', dailyRequests: 250, concurrency: 1, dailyEditable: true, concurrencyEditable: true, inUse: true, serverCeiling: { daily: 100, concurrency: null }, effective: { dailyRequests: 100, concurrency: 1 }, todayExtra: 0 },
        { bucket: 'interactive', dailyRequests: 50, concurrency: 1, dailyEditable: true, concurrencyEditable: true, inUse: true, serverCeiling: null, effective: { dailyRequests: 50, concurrency: 1 }, todayExtra: 0 },
        { bucket: 'classifier', dailyRequests: null, concurrency: 2, dailyEditable: false, concurrencyEditable: true, inUse: true, serverCeiling: { daily: null, concurrency: 1 }, effective: { dailyRequests: null, concurrency: 1 }, todayExtra: 0 },
        { bucket: 'transcription', dailyRequests: null, concurrency: null, dailyEditable: false, concurrencyEditable: false, inUse: false, serverCeiling: null, effective: { dailyRequests: null, concurrency: null }, todayExtra: 0 },
      ]);
    } finally { await app.close(); }
  });

  it('reports no ceiling when the environment sets none, and treats an all-null ceiling as none', async () => {
    const app = await routes(ceilingsByBucket(noCeilings));
    try {
      const items = (await app.inject({ url: '/api/v1/settings/budgets' })).json().items as { bucket: string; serverCeiling: unknown }[];
      expect(items.map(item => item.serverCeiling)).toEqual([null, null, null, null]);
    } finally { await app.close(); }
  });

  it('saves a partial change per bucket and returns the described bucket', async () => {
    const app = await routes();
    try {
      let response = await patch(app, 'automatic', { dailyRequests: 25 });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({ bucket: 'automatic', dailyRequests: 25, concurrency: 1, effective: { dailyRequests: 25, concurrency: 1 } });
      response = await patch(app, 'automatic', { concurrency: 3 });
      expect(response.json()).toMatchObject({ dailyRequests: 25, concurrency: 3 });
      response = await patch(app, 'automatic', { dailyRequests: null });
      expect(response.json()).toMatchObject({ dailyRequests: null, concurrency: 3, effective: { dailyRequests: null, concurrency: 3 } });
      response = await patch(app, 'interactive', { dailyRequests: 7, concurrency: 8 });
      expect(response.json()).toMatchObject({ bucket: 'interactive', dailyRequests: 7, concurrency: 8 });
      expect((await db.pool.query("select daily_requests, concurrency from budget_settings where bucket in ('automatic','interactive') order by bucket")).rows).toEqual([{ daily_requests: null, concurrency: 3 }, { daily_requests: 7, concurrency: 8 }]);
    } finally { await app.close(); }
  });

  it('rejects a daily limit below 1, a concurrency outside 1..8, non-numbers and unknown fields without changing anything', async () => {
    const app = await routes();
    try {
      const bad: unknown[] = [
        { dailyRequests: 0 }, { dailyRequests: -1 }, { dailyRequests: 1.5 }, { dailyRequests: 2147483648 }, { dailyRequests: '5' }, { dailyRequests: '' }, { dailyRequests: true },
        { concurrency: 0 }, { concurrency: 9 }, { concurrency: 1.5 }, { concurrency: '2' }, { concurrency: null }, { concurrency: '' },
        {}, { other: 1 }, { dailyRequests: 5, other: 1 }, [], 'x', null,
      ];
      for (const payload of bad) {
        const response = await patch(app, 'automatic', payload);
        expect(response.statusCode, JSON.stringify(payload)).toBe(400);
        expect(response.json().error.code).toBe('INVALID_REQUEST');
      }
      expect((await patch(app, 'nonsense', { concurrency: 2 })).statusCode).toBe(400);
      expect((await db.pool.query("select daily_requests, concurrency from budget_settings where bucket='automatic'")).rows).toEqual([{ daily_requests: 250, concurrency: 1 }]);
    } finally { await app.close(); }
  });

  it('accepts the boundaries 1 and 8', async () => {
    const app = await routes();
    try {
      expect((await patch(app, 'interactive', { dailyRequests: 1, concurrency: 1 })).statusCode).toBe(200);
      expect((await patch(app, 'interactive', { dailyRequests: 2147483647, concurrency: 8 })).json()).toMatchObject({ dailyRequests: 2147483647, concurrency: 8 });
    } finally { await app.close(); }
  });

  it('gives the classifier no daily limit (it may only clear one) and leaves the unused transcription bucket alone', async () => {
    const app = await routes();
    try {
      expect((await patch(app, 'classifier', { dailyRequests: 100 })).statusCode).toBe(400);
      expect((await patch(app, 'classifier', { concurrency: 4 })).json()).toMatchObject({ bucket: 'classifier', dailyRequests: null, concurrency: 4 });
      // A limit left over from an older setup can be removed.
      await db.pool.query("update budget_settings set daily_requests=500 where bucket='classifier'");
      expect((await app.inject({ url: '/api/v1/settings/budgets' })).json().items[2]).toMatchObject({ dailyRequests: 500, dailyEditable: false, effective: { dailyRequests: 500 } });
      expect((await patch(app, 'classifier', { dailyRequests: null })).json()).toMatchObject({ dailyRequests: null, effective: { dailyRequests: null } });
      for (const payload of [{ dailyRequests: 5 }, { concurrency: 2 }, { dailyRequests: null }]) expect((await patch(app, 'transcription', payload)).statusCode).toBe(400);
      expect((await db.pool.query("select daily_requests, concurrency from budget_settings where bucket='transcription'")).rows).toEqual([{ daily_requests: null, concurrency: null }]);
    } finally { await app.close(); }
  });

  it('is served by the application with its origin guards, appears in the OpenAPI document and keeps the content-type rule', async () => {
    const app = await buildHttpApp({ db: db.db, pool: db.pool, origin: 'http://localhost:3000', trustedProxies: [], serverCeilings: { automatic: { daily: 40, concurrency: 2 } } } as unknown as HttpDependencies);
    const headers = { host: 'localhost:3000', origin: 'http://localhost:3000', 'sec-fetch-site': 'same-origin' };
    try {
      const got = await app.inject({ url: '/api/v1/settings/budgets', headers });
      expect(got.json().items[0]).toMatchObject({ bucket: 'automatic', serverCeiling: { daily: 40, concurrency: 2 }, effective: { dailyRequests: 40, concurrency: 1 } });
      const saved = await app.inject({ method: 'PATCH', url: '/api/v1/settings/budgets/automatic', headers: { ...headers, ...json }, payload: JSON.stringify({ concurrency: 4 }) });
      expect(saved.json()).toMatchObject({ concurrency: 4, effective: { dailyRequests: 40, concurrency: 2 } });
      expect((await app.inject({ method: 'PATCH', url: '/api/v1/settings/budgets/automatic', headers: { ...headers, 'content-type': 'text/plain' }, payload: '{"concurrency":4}' })).statusCode).toBe(400);
      expect((await app.inject({ url: '/api/v1/usage?days=3', headers })).statusCode).toBe(200);
      const paths = (await app.inject({ url: '/api/v1/openapi.json', headers })).json().paths;
      expect(Object.keys(paths)).toEqual(expect.arrayContaining(['/api/v1/settings/budgets', '/api/v1/settings/budgets/{bucket}', '/api/v1/usage']));
    } finally { await app.close(); }
  });
});

describe('usage API', () => {
  const seed = (rows: [string, string, number][]) => Promise.all(rows.map(([day, bucket, requests]) => db.pool.query('insert into request_counters(day_utc,bucket,requests) values ($1,$2,$3)', [day, bucket, requests])));

  it('returns today and the previous days per bucket, newest first, zero-filled, against the effective limit', async () => {
    await seed([['2026-03-10', 'automatic', 6], ['2026-03-09', 'automatic', 11], ['2026-03-04', 'automatic', 2], ['2026-03-03', 'automatic', 99], ['2026-03-10', 'classifier', 40]]);
    const app = await routes({ automatic: { daily: 5, concurrency: null } });
    try {
      const response = await app.inject({ url: '/api/v1/usage?days=7' });
      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body.today).toBe('2026-03-10');
      expect(body.days).toEqual(['2026-03-10', '2026-03-09', '2026-03-08', '2026-03-07', '2026-03-06', '2026-03-05', '2026-03-04']);
      expect(body.items.map((item: { bucket: string }) => item.bucket)).toEqual(['automatic', 'interactive', 'classifier']);
      const automatic = body.items[0];
      expect(automatic.dailyLimit).toBe(5);
      expect(automatic.days.map((day: { requests: number }) => day.requests)).toEqual([6, 11, 0, 0, 0, 0, 2]);
      expect(automatic.days[0]).toEqual({ dayUtc: '2026-03-10', requests: 6 });
      expect(body.items[1]).toMatchObject({ dailyLimit: 50, days: expect.arrayContaining([{ dayUtc: '2026-03-10', requests: 0 }]) });
      expect(body.items[2]).toMatchObject({ dailyLimit: null });
      expect(body.items[2].days[0]).toEqual({ dayUtc: '2026-03-10', requests: 40 });
    } finally { await app.close(); }
  });

  it('defaults to 7 days, bounds the range to 1..31 and crosses month and year boundaries on the UTC day', async () => {
    const app = await routes();
    try {
      expect((await app.inject({ url: '/api/v1/usage' })).json().days).toHaveLength(7);
      expect((await app.inject({ url: '/api/v1/usage?days=1' })).json().days).toEqual(['2026-03-10']);
      expect((await app.inject({ url: '/api/v1/usage?days=31' })).json().days).toHaveLength(31);
      for (const days of ['0', '32', '-1', '2.5', 'abc', '']) expect((await app.inject({ url: `/api/v1/usage?days=${days}` })).statusCode, days).toBe(400);
      expect((await app.inject({ url: '/api/v1/usage?days=7&other=1' })).statusCode).toBe(400);
    } finally { await app.close(); }
  });

  it('shows the unused transcription bucket only when something was counted in it', async () => {
    const app = await routes();
    try {
      expect((await app.inject({ url: '/api/v1/usage' })).json().items.map((item: { bucket: string }) => item.bucket)).not.toContain('transcription');
      await seed([['2026-03-08', 'transcription', 3]]);
      expect((await app.inject({ url: '/api/v1/usage' })).json().items.map((item: { bucket: string }) => item.bucket)).toContain('transcription');
    } finally { await app.close(); }
  });
});

describe('admission follows the saved limits', () => {
  const attempt = (service: UsageService, bucket: ReservationIntent['bucket'], hold?: Promise<void>): Promise<AttemptResult<string>> =>
    service.executeAttempt(intent(bucket), scope(bucket), async () => { if (hold) await hold; return { kind: 'success', value: 'ok', terminal: done }; });
  const admitted = (result: AttemptResult<string>) => result.kind === 'completed';

  it('applies a limit saved through the API to the next request without restarting anything', async () => {
    const service = new UsageService(new PostgresUsageAdmissionStore(db.pool, clock, db.pool, ceilingsByBucket(noCeilings)));
    const app = await routes();
    try {
      await patch(app, 'automatic', { dailyRequests: 1 });
      expect(admitted(await attempt(service, 'automatic'))).toBe(true);
      expect(await attempt(service, 'automatic')).toEqual({ kind: 'paused_budget', reason: 'daily_limit' });
      await patch(app, 'automatic', { dailyRequests: 3 });
      expect(admitted(await attempt(service, 'automatic'))).toBe(true);
      expect(admitted(await attempt(service, 'automatic'))).toBe(true);
      expect(await attempt(service, 'automatic')).toEqual({ kind: 'paused_budget', reason: 'daily_limit' });
      await patch(app, 'automatic', { dailyRequests: null });
      for (let i = 0; i < 4; i++) expect(admitted(await attempt(service, 'automatic'))).toBe(true);
      await patch(app, 'automatic', { dailyRequests: 2 });
      expect(await attempt(service, 'automatic')).toEqual({ kind: 'paused_budget', reason: 'daily_limit' });
    } finally { await app.close(); }
  });

  it('applies a concurrency saved through the API to requests in flight', async () => {
    const service = new UsageService(new PostgresUsageAdmissionStore(db.pool, clock, db.pool, ceilingsByBucket(noCeilings)));
    const app = await routes();
    let release!: () => void;
    const hold = new Promise<void>(resolve => { release = resolve; });
    try {
      await patch(app, 'automatic', { dailyRequests: null, concurrency: 1 });
      const first = attempt(service, 'automatic', hold);
      await expect.poll(async () => (await db.pool.query("select count(*)::int as n from usage_ledger where status='reserved'")).rows[0].n).toBe(1);
      expect(await attempt(service, 'automatic')).toEqual({ kind: 'paused_budget', reason: 'concurrency_limit' });
      await patch(app, 'automatic', { concurrency: 3 });
      const second = attempt(service, 'automatic', hold);
      const third = attempt(service, 'automatic', hold);
      await expect.poll(async () => (await db.pool.query("select count(*)::int as n from usage_ledger where status='reserved'")).rows[0].n).toBe(3);
      expect(await attempt(service, 'automatic')).toEqual({ kind: 'paused_budget', reason: 'concurrency_limit' });
      release();
      expect((await Promise.all([first, second, third])).every(admitted)).toBe(true);
    } finally { release(); await app.close(); }
  });
});

describe('more requests for today only', () => {
  const grant = (app: FastifyInstance, bucket: string, requests: unknown) => app.inject({ method: 'POST', url: `/api/v1/settings/budgets/${bucket}/today-extra`, headers: json, payload: JSON.stringify({ requests }) });

  it('adds to today\'s limit, accumulates within the day, ignores it on other days and keeps the saved limit', async () => {
    const app = await routes();
    try {
      await db.pool.query("update budget_settings set daily_requests=2 where bucket='interactive'; update budget_settings set extra_requests=0, extra_day_utc=null, extra_granted_at=null");
      const first = await grant(app, 'interactive', 25);
      expect(first.statusCode).toBe(200);
      expect(first.json()).toMatchObject({ bucket: 'interactive', dailyRequests: 2, todayExtra: 25, effective: { dailyRequests: 27 } });
      expect((await grant(app, 'interactive', 25)).json()).toMatchObject({ todayExtra: 50, effective: { dailyRequests: 52 } });
      // The usage table shows the raised limit for today.
      expect((await app.inject({ url: '/api/v1/usage?days=1' })).json().items.find((item: { bucket: string }) => item.bucket === 'interactive')).toMatchObject({ dailyLimit: 52 });
      // Admission: the extra counts today only.
      await db.pool.query("insert into request_counters(day_utc, bucket, requests) values ('2026-03-10', 'interactive', 2)");
      const invoke = async () => ({ kind: 'success' as const, value: 1, terminal: done });
      const today = new UsageService(new PostgresUsageAdmissionStore(db.pool, clock));
      expect(await today.executeAttempt(intent('interactive'), scope('interactive'), invoke)).toMatchObject({ kind: 'completed' });
      await db.pool.query("update budget_settings set extra_day_utc='2026-03-09' where bucket='interactive'");
      expect(await today.executeAttempt(intent('interactive'), scope('interactive'), invoke)).toEqual({ kind: 'paused_budget', reason: 'daily_limit' });
      expect((await app.inject({ url: '/api/v1/settings/budgets' })).json().items.find((item: { bucket: string }) => item.bucket === 'interactive')).toMatchObject({ todayExtra: 0, effective: { dailyRequests: 2 } });
      // A stale extra is replaced, not added to.
      expect((await grant(app, 'interactive', 10)).json()).toMatchObject({ todayExtra: 10 });
    } finally { await app.close(); }
  });

  it('refuses buckets without a daily limit and invalid amounts; the server ceiling still holds', async () => {
    const app = await routes({ automatic: { daily: 100, concurrency: null } });
    try {
      await db.pool.query("update budget_settings set extra_requests=0, extra_day_utc=null where bucket='automatic'");
      for (const [bucket, requests] of [['classifier', 25], ['interactive', 0], ['interactive', 1001], ['interactive', '25'], ['nope', 25]] as const) {
        expect((await grant(app, bucket, requests)).statusCode, `${bucket} ${requests}`).toBe(400);
      }
      await db.pool.query("update budget_settings set daily_requests=90 where bucket='automatic'");
      expect((await grant(app, 'automatic', 25)).json()).toMatchObject({ todayExtra: 25, effective: { dailyRequests: 100 } });
    } finally { await app.close(); }
  });
});
