import { randomUUID } from 'node:crypto';
import { PgBoss } from 'pg-boss';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createUsageDatabase } from '../helpers/usage-database.js';
import { migrateDatabase } from '../../src/server/kernel/db/migrate.js';
import { provisionArticleQueues } from '../../src/server/modules/enrichment/infra/article-worker.js';
import { provisionScoreQueue } from '../../src/server/modules/enrichment/infra/score-admission.js';
import { assertInferenceQueuesProvisioned, recoverInterruptedInference, resumeDelayMs, retireOrphanedSteps, sweepInference } from '../../src/server/modules/enrichment/infra/inference-recovery.js';

let db: Awaited<ReturnType<typeof createUsageDatabase>>;
let boss: PgBoss;
let context: string;
beforeAll(async () => {
  db = await createUsageDatabase();
  await migrateDatabase(db.pool);
  boss = new PgBoss({ connectionString: db.pool.options.connectionString! }); boss.on('error', () => {});
  await boss.start();
  context = (await db.pool.query("insert into import_contexts(instance,account) values ('recovery','account') returning id")).rows[0].id;
}, 30000);
afterAll(async () => { await boss?.stop().catch(() => {}); if (db) await db.dispose(); });

async function task(values: { action: string; state: string; errorCode?: string | null; updatedAgoSeconds?: number; attempts?: number; scoreTargetId?: string | null }) {
  const article = (await db.pool.query("insert into articles(context_id,freshrss_id,imported_at) values ($1,$2,now()) returning id", [context, randomUUID()])).rows[0].id;
  const target = values.action === 'scores' ? (values.scoreTargetId ?? '10000000-0000-4000-8000-000000000001') : null;
  return (await db.pool.query(`insert into processing_tasks(article_id,action,score_target_id,generation,state,error_code,attempt_count,execution_token,started_at,created_at,updated_at)
    values ($1,$2,$3,1,$4,$5,$6,$7,now() - interval '1 hour',now() - interval '1 hour',now() - make_interval(secs => $8)) returning id`,
  [article, values.action, target, values.state, values.errorCode ?? null, values.attempts ?? 1, values.state === 'running' ? randomUUID() : null, values.updatedAgoSeconds ?? 0])).rows[0].id as string;
}
const state = async (id: string) => (await db.pool.query('select state,error_code,job_id from processing_tasks where id=$1', [id])).rows[0];
const liveJobs = async (id: string) => Number((await db.pool.query("select count(*) n from pgboss.job where data->>'taskId'=$1 and state in ('created','retry','active')", [id])).rows[0].n);

describe('inference recovery', () => {
  it('computes a bounded backoff and waits for the next UTC day on a daily limit', () => {
    const now = new Date('2026-12-05T10:00:00Z');
    expect(resumeDelayMs('concurrency_limit', 1, now)).toBe(30_000);
    expect(resumeDelayMs('concurrency_limit', 3, now)).toBe(120_000);
    expect(resumeDelayMs('concurrency_limit', 50, now)).toBe(15 * 60_000);
    expect(resumeDelayMs('provider_rate_limited', 1, now)).toBe(60_000);
    expect(resumeDelayMs('daily_limit', 1, now)).toBe(Date.parse('2026-12-06T00:01:00Z') - now.getTime());
  });

  it('refuses startup only for missing queues, not for pending jobs', async () => {
    await expect(assertInferenceQueuesProvisioned(db.pool)).rejects.toThrow(/not provisioned/);
    await provisionArticleQueues(boss); await provisionScoreQueue(boss);
    await boss.send('category', { taskId: randomUUID() }, { startAfter: 3600 });
    await expect(assertInferenceQueuesProvisioned(db.pool)).resolves.toBeUndefined();
  });

  it('resumes waiting work after backoff, re-enqueues missing jobs and never touches failed, auth or uncertain work', async () => {
    const due = await task({ action: 'scores', state: 'paused_budget', errorCode: 'concurrency_limit', updatedAgoSeconds: 60 });
    const early = await task({ action: 'scores', state: 'paused_budget', errorCode: 'concurrency_limit', updatedAgoSeconds: 5 });
    const rate = await task({ action: 'category', state: 'paused_budget', errorCode: 'provider_rate_limited', updatedAgoSeconds: 120 });
    const orphan = await task({ action: 'tags', state: 'queued' });
    const auth = await task({ action: 'tags', state: 'paused_auth', errorCode: 'auth_required', updatedAgoSeconds: 3600 });
    const failed = await task({ action: 'scores', state: 'failed', errorCode: 'dispatch_uncertain', updatedAgoSeconds: 3600 });
    const result = await sweepInference(db.db, boss);
    expect(result.resumed).toBe(2);
    for (const id of [due, rate, orphan]) {
      expect((await state(id)).state).toMatch(/^(retry_wait|queued)$/);
      expect(await liveJobs(id)).toBe(1);
      expect((await state(id)).job_id).toBeTruthy();
    }
    expect(await state(early)).toMatchObject({ state: 'paused_budget', error_code: 'concurrency_limit' });
    expect(await state(auth)).toMatchObject({ state: 'paused_auth' });
    expect(await state(failed)).toMatchObject({ state: 'failed', error_code: 'dispatch_uncertain' });
    for (const id of [early, auth, failed]) expect(await liveJobs(id)).toBe(0);
    // Idempotent: a second sweep adds no duplicate jobs.
    await sweepInference(db.db, boss);
    for (const id of [due, rate, orphan]) expect(await liveJobs(id)).toBe(1);
  });

  it('wakes steps paused by the daily limit once more requests were granted for today, not before', async () => {
    const before = await task({ action: 'tags', state: 'paused_budget', errorCode: 'daily_limit', updatedAgoSeconds: 120 });
    const after = await task({ action: 'scores', state: 'paused_budget', errorCode: 'daily_limit', updatedAgoSeconds: 5 });
    await sweepInference(db.db, boss);
    expect((await state(before)).state).toBe('paused_budget');
    await db.pool.query("update budget_settings set extra_granted_at = now() - interval '60 seconds' where bucket = 'automatic'");
    try {
      await sweepInference(db.db, boss);
      expect((await state(before)).state).not.toBe('paused_budget');
      expect((await state(after)).state).toBe('paused_budget');
    } finally { await db.pool.query("update budget_settings set extra_granted_at = null"); }
  });

  it('retires waiting steps behind a prerequisite that can never hand off, keeps retryable chains', async () => {
    const chain = async (state: string, errorCode: string | null) => {
      const category = await task({ action: 'category', state, errorCode });
      const { article_id: article } = (await db.pool.query('select article_id from processing_tasks where id=$1', [category])).rows[0];
      const insert = async (action: string, prerequisite: string, target: string | null) => (await db.pool.query(`insert into processing_tasks(article_id,action,score_target_id,generation,state,prerequisite_id,created_at,updated_at)
        values ($1,$2,$3,1,'waiting_dependency',$4,now(),now()) returning id`, [article, action, target, prerequisite])).rows[0].id as string;
      const tags = await insert('tags', category, null);
      const score = await insert('scores', tags, '10000000-0000-4000-8000-000000000001');
      return { tags, score };
    };
    const superseded = await chain('superseded', 'stale_basis');
    const uncertain = await chain('failed', 'dispatch_uncertain');
    const blocked = await chain('needs_input', 'context_too_large');
    const retryable = await chain('failed', 'provider_failure');
    expect(await retireOrphanedSteps(db.db)).toBe(6);
    for (const { tags, score } of [superseded, uncertain, blocked]) for (const id of [tags, score]) expect(await state(id)).toMatchObject({ state: 'superseded', error_code: 'prerequisite_ended' });
    for (const id of [retryable.tags, retryable.score]) expect((await state(id)).state).toBe('waiting_dependency');
    expect(await retireOrphanedSteps(db.db)).toBe(0);
  });

  it('requeues only interrupted work that never reserved provider usage', async () => {
    const untouched = await task({ action: 'category', state: 'running' });
    const dispatched = await task({ action: 'scores', state: 'running' });
    await db.pool.query("insert into usage_ledger(bucket,role,provider,model,occurred_at,status,task_id,outcome_code,settled_at) values ('classifier','scores','typesafe','jev-latest',now(),'uncertain',$1,'owner_lost',now())", [dispatched]);
    const recovered = await recoverInterruptedInference(db.db);
    expect(recovered.requeued).toBeGreaterThanOrEqual(1);
    expect(recovered.interrupted).toBeGreaterThanOrEqual(1);
    expect(await state(untouched)).toMatchObject({ state: 'retry_wait', error_code: 'interrupted_before_dispatch' });
    expect(await state(dispatched)).toMatchObject({ state: 'failed', error_code: 'interrupted' });
  });
});
