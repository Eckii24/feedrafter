import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { migrateDatabase } from '../../src/server/kernel/db/migrate.js';
import { PostgresUsageAdmissionStore } from '../../src/server/kernel/ai/usage-admission-store.js';
import { UsageService, type AttemptResult } from '../../src/server/kernel/ai/usage-service.js';
import { ceilingsByBucket, type LocalCeilings } from '../../src/server/kernel/config/config.js';
import type { ReservationIntent, TerminalUsage } from '../../src/server/kernel/ai/usage.js';
import { createUsageDatabase } from '../helpers/usage-database.js';

let db: Awaited<ReturnType<typeof createUsageDatabase>>;
const noCeilings: LocalCeilings = { classifierConcurrency: null, automaticDaily: null, automaticConcurrency: null };
const clock = { now: () => new Date('2026-03-10T12:00:00Z') };
const intent = (bucket: ReservationIntent['bucket']): ReservationIntent => ({ bucket, role: bucket === 'classifier' ? 'quality' : 'summary', provider: 'ceiling-test', model: 'model' });
const scope = (bucket: ReservationIntent['bucket']) => ({ bucket, signal: new AbortController().signal });
const done: TerminalUsage & { status: 'succeeded' } = { status: 'succeeded', inputTokens: null, outputTokens: null, costUsd: null, tokensSource: 'unknown', costSource: 'unknown', outcomeCode: null };
const store = (ceilings: LocalCeilings) => new UsageService(new PostgresUsageAdmissionStore(db.pool, clock, db.pool, ceilingsByBucket(ceilings)));
const attempt = (service: UsageService, bucket: ReservationIntent['bucket'], hold?: Promise<void>): Promise<AttemptResult<string>> =>
  service.executeAttempt(intent(bucket), scope(bucket), async () => { if (hold) await hold; return { kind: 'success', value: 'ok', terminal: done }; });
const admitted = (result: AttemptResult<string>) => result.kind === 'completed';
const dailyLimit = { kind: 'paused_budget', reason: 'daily_limit' } as const;
const reserved = async () => (await db.pool.query("select count(*)::int as n from usage_ledger where status='reserved'")).rows[0].n as number;

beforeAll(async () => { db = await createUsageDatabase(); await migrateDatabase(db.pool); }, 30000);
afterAll(async () => { await db?.dispose(); }, 30000);
beforeEach(async () => {
  await db.pool.query("delete from usage_ledger; delete from request_counters; update budget_settings set daily_requests=250, concurrency=1 where bucket='automatic'; update budget_settings set daily_requests=50, concurrency=1 where bucket='interactive'; update budget_settings set daily_requests=null, concurrency=2 where bucket='classifier'");
});

describe('optional server ceilings in admission', () => {
  it('adds no server ceiling when the environment sets none: the saved limit alone decides, and unlimited is unlimited', async () => {
    const service = store(noCeilings);
    await db.pool.query("update budget_settings set daily_requests=null, concurrency=null where bucket='automatic'");
    for (let i = 0; i < 6; i++) expect(admitted(await attempt(service, 'automatic'))).toBe(true);
    let release!: () => void;
    const hold = new Promise<void>(resolve => { release = resolve; });
    const parallel = [attempt(service, 'automatic', hold), attempt(service, 'automatic', hold), attempt(service, 'automatic', hold)];
    await expect.poll(reserved).toBe(3);
    release();
    expect((await Promise.all(parallel)).every(admitted)).toBe(true);
    // The classifier never has a daily limit, with or without a ceiling.
    for (let i = 0; i < 4; i++) expect(admitted(await attempt(service, 'classifier'))).toBe(true);
  });

  it('still enforces a saved limit when no ceiling is set', async () => {
    const service = store(noCeilings);
    await db.pool.query("update budget_settings set daily_requests=2 where bucket='automatic'");
    expect(admitted(await attempt(service, 'automatic'))).toBe(true);
    expect(admitted(await attempt(service, 'automatic'))).toBe(true);
    expect(await attempt(service, 'automatic')).toEqual(dailyLimit);
  });

  it('keeps an environment ceiling as an emergency limit: the stricter of ceiling and saved limit applies', async () => {
    const service = store({ classifierConcurrency: null, automaticDaily: 2, automaticConcurrency: null });
    // Saved limit unlimited: the ceiling bites.
    await db.pool.query("update budget_settings set daily_requests=null, concurrency=null where bucket='automatic'");
    expect(admitted(await attempt(service, 'automatic'))).toBe(true);
    expect(admitted(await attempt(service, 'automatic'))).toBe(true);
    expect(await attempt(service, 'automatic')).toEqual(dailyLimit);
    // Saved limit above the ceiling: the ceiling still bites. A lower saved limit wins.
    await db.pool.query("update budget_settings set daily_requests=1000 where bucket='automatic'");
    expect(await attempt(service, 'automatic')).toEqual(dailyLimit);
    await db.pool.query("delete from request_counters; update budget_settings set daily_requests=1 where bucket='automatic'");
    expect(admitted(await attempt(service, 'automatic'))).toBe(true);
    expect(await attempt(service, 'automatic')).toEqual(dailyLimit);
    // Other buckets are untouched by the automatic ceiling.
    expect(admitted(await attempt(service, 'interactive'))).toBe(true);
  });

  it('caps concurrency with the classifier ceiling although the saved limit is higher', async () => {
    const service = store({ classifierConcurrency: 1, automaticDaily: null, automaticConcurrency: null });
    await db.pool.query("update budget_settings set concurrency=5 where bucket='classifier'");
    let release!: () => void;
    const hold = new Promise<void>(resolve => { release = resolve; });
    const first = attempt(service, 'classifier', hold);
    try {
      await expect.poll(reserved).toBe(1);
      expect(await attempt(service, 'classifier')).toEqual({ kind: 'paused_budget', reason: 'concurrency_limit' });
    } finally { release(); }
    expect(admitted(await first)).toBe(true);
  });

  it('reads the saved limits on every request: a change takes effect for the next one without recreating the store', async () => {
    const service = store(noCeilings);
    await db.pool.query("update budget_settings set daily_requests=1 where bucket='automatic'");
    expect(admitted(await attempt(service, 'automatic'))).toBe(true);
    expect(await attempt(service, 'automatic')).toEqual(dailyLimit);
    await db.pool.query("update budget_settings set daily_requests=3 where bucket='automatic'");
    expect(admitted(await attempt(service, 'automatic'))).toBe(true);
    expect(admitted(await attempt(service, 'automatic'))).toBe(true);
    expect(await attempt(service, 'automatic')).toEqual(dailyLimit);
    await db.pool.query("update budget_settings set daily_requests=null where bucket='automatic'");
    for (let i = 0; i < 4; i++) expect(admitted(await attempt(service, 'automatic'))).toBe(true);
  });
});
