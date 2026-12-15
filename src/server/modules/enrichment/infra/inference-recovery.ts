import { and, eq, sql } from 'drizzle-orm';
import { fromDrizzle, type PgBoss } from 'pg-boss';
import type pg from 'pg';
import type { Database } from '../../../kernel/db/client.js';
import { ArticleJobs } from './article-jobs.js';
import { SCORE_QUEUE } from './score-admission.js';
import { processingTasks } from '../../../kernel/db/schema/index.js';

/** Inference actions and the pg-boss queue that executes each. */
export const inferenceQueues = { category: 'category', tags: 'tags', scores: SCORE_QUEUE } as const;
type InferenceAction = keyof typeof inferenceQueues;
const actions = Object.keys(inferenceQueues) as InferenceAction[];

/** Pause reasons that resolve by waiting; everything else needs a person. */
export const resumablePauseReasons = ['concurrency_limit', 'daily_limit', 'provider_rate_limited'] as const;

const MINUTE = 60_000;
/**
 * Delay before a paused task is retried. Bounded exponential backoff keeps a
 * persistent limit from turning into a fast retry loop; a daily limit waits for
 * the next UTC day.
 */
export function resumeDelayMs(reason: string, attempts: number, now: Date): number {
  const step = Math.max(0, Math.min(attempts - 1, 5));
  if (reason === 'daily_limit') {
    const next = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 0, 1);
    return next - now.getTime();
  }
  if (reason === 'provider_rate_limited') return Math.min(MINUTE * 2 ** step, 15 * MINUTE);
  return Math.min(30_000 * 2 ** step, 15 * MINUTE);
}

/** Startup check only: queues must exist. Pending jobs are fine; claims are fenced by task state. */
export async function assertInferenceQueuesProvisioned(pool: pg.Pool): Promise<void> {
  const queues = Object.values(inferenceQueues);
  const result = await pool.query<{ provisioned: number }>('select count(*)::int as provisioned from pgboss.queue where name=any($1::text[])', [queues]);
  if (result.rows[0]?.provisioned !== queues.length) throw new Error('Local inference queues are not provisioned');
}

/**
 * Call once at startup, before workers start, under exclusive database ownership.
 * A task left running by a stopped process is requeued only when it provably never
 * reserved provider usage; otherwise dispatch may have happened, so it fails as
 * `interrupted` and needs an explicit retry (which may cost again).
 */
export async function recoverInterruptedInference(db: Database): Promise<{ requeued: number; interrupted: number }> {
  return db.transaction(async tx => {
    const requeued = await tx.execute(sql`update processing_tasks t set state='retry_wait', execution_token=null, error_code='interrupted_before_dispatch', updated_at=now()
      where t.action in ('category','tags','scores') and t.state='running'
      and not exists(select 1 from usage_ledger l where l.task_id = t.id::text and (t.started_at is null or l.occurred_at >= t.started_at))
      returning t.id`);
    const interrupted = await tx.execute(sql`update processing_tasks t set state='failed', error_code='interrupted', updated_at=now(), ended_at=now()
      where t.action in ('category','tags','scores') and t.state='running' returning t.id`);
    return { requeued: requeued.rows.length, interrupted: interrupted.rows.length };
  });
}

type SweepResult = { resumed: number; enqueued: number; released: number; retired: number };

/**
 * Periodic, idempotent sweep:
 * 1. paused tasks whose limit resolves by waiting become `retry_wait` after backoff;
 * 2. `queued`/`retry_wait` tasks without a live job get one (crash-safe enqueue);
 * 3. scores waiting on a terminally failed tags step are released (AC6);
 * 4. tags/scores waiting on a prerequisite that can never hand off (superseded, uncertain dispatch,
 *    needs input) are retired as `prerequisite_ended`. Waiting steps behind a retryable failure
 *    stay so the explicit pipeline retry can take them over.
 * It never touches failed, uncertain or auth-paused work itself.
 */
export async function sweepInference(db: Database, boss: PgBoss, now = new Date()): Promise<SweepResult> {
  const result: SweepResult = { resumed: 0, enqueued: 0, released: 0, retired: 0 };
  const paused = await db.select({ id: processingTasks.id, errorCode: processingTasks.errorCode, attemptCount: processingTasks.attemptCount, updatedAt: processingTasks.updatedAt })
    .from(processingTasks).where(and(eq(processingTasks.state, 'paused_budget'), sql`${processingTasks.action} in ('category','tags','scores')`,
      sql`${processingTasks.errorCode} in ('concurrency_limit','daily_limit','provider_rate_limited')`)).limit(200);
  // Requests granted for today ("+N für heute") wake steps paused by the daily limit before the grant; a step of another
  // bucket only meets its own limit again and pauses anew (an admission check, no provider call).
  const granted = (await db.execute<{ at: Date | string | null }>(sql`select max(extra_granted_at) as at from budget_settings`)).rows[0]?.at;
  const grantedAt = granted ? new Date(granted) : null;
  for (const task of paused) {
    const woken = task.errorCode === 'daily_limit' && grantedAt !== null && task.updatedAt < grantedAt;
    if (!woken && now.getTime() - task.updatedAt.getTime() < resumeDelayMs(task.errorCode ?? '', task.attemptCount, task.updatedAt)) continue;
    const rows = await db.update(processingTasks).set({ state: 'retry_wait', executionToken: null, updatedAt: now })
      .where(and(eq(processingTasks.id, task.id), eq(processingTasks.state, 'paused_budget'))).returning({ id: processingTasks.id });
    result.resumed += rows.length;
  }
  for (const action of actions) {
    const queue = inferenceQueues[action];
    const orphaned = await db.execute<{ id: string }>(sql`select t.id from processing_tasks t where t.action=${action} and t.state in ('queued','retry_wait')
      and not exists(select 1 from pgboss.job j where j.name=${queue} and j.data->>'taskId' = t.id::text and j.state in ('created','retry','active'))
      order by t.updated_at, t.id limit 200`);
    for (const { id } of orphaned.rows) {
      const sent = await db.transaction(async tx => {
        const [task] = await tx.select({ state: processingTasks.state }).from(processingTasks).where(eq(processingTasks.id, id)).for('update');
        if (!task || !['queued', 'retry_wait'].includes(task.state)) return false;
        const live = await tx.execute(sql`select 1 from pgboss.job where name=${queue} and data->>'taskId' = ${id} and state in ('created','retry','active') limit 1`);
        if (live.rows.length) return false;
        const jobId = await boss.send(queue, { taskId: id }, { db: fromDrizzle(tx, sql), retryLimit: 0 });
        if (!jobId) throw new Error('Inference job was not enqueued');
        await tx.update(processingTasks).set({ jobId }).where(eq(processingTasks.id, id));
        return true;
      });
      if (sent) result.enqueued++;
    }
  }
  const blocked = await db.execute<{ id: string }>(sql`select distinct tag.id from processing_tasks tag join processing_tasks s on s.prerequisite_id = tag.id
    where tag.action='tags' and tag.state in ('failed','needs_input','paused_auth') and s.action='scores' and s.state='waiting_dependency' limit 100`);
  const jobs = new ArticleJobs(db, boss);
  for (const { id } of blocked.rows) result.released += await jobs.releaseScoresAfterTagFailure(id, now);
  result.retired = await retireOrphanedSteps(db, now);
  return result;
}

/**
 * Terminal prerequisite states never change, so retiring is race-free: activation requires the
 * prerequisite to publish, which a superseded/failed/needs_input task no longer does. A retryable
 * failure (category/tags `failed`, not `dispatch_uncertain`) keeps its waiting chain for the retry.
 * Repeats so a retired tags step also retires its scores in the same sweep.
 */
export async function retireOrphanedSteps(db: Database, now = new Date()): Promise<number> {
  let total = 0;
  for (let round = 0; round < 3; round++) {
    const rows = await db.execute(sql`update processing_tasks s set state='superseded', error_code='prerequisite_ended', updated_at=${now}, ended_at=${now}
      from processing_tasks p
      where s.prerequisite_id = p.id and s.action in ('tags','scores') and s.state = 'waiting_dependency' and s.job_id is null
        and (p.state = 'superseded' or (p.state in ('failed','needs_input')
          and not (p.state = 'failed' and p.action in ('category','tags') and p.error_code is distinct from 'dispatch_uncertain')))
      returning s.id`);
    total += rows.rows.length;
    if (!rows.rows.length) break;
  }
  return total;
}

/** Runs the sweep every interval until closed. Failures are logged without content. */
export function startInferenceSweeper(db: Database, boss: PgBoss, intervalMs = 15_000): { close(): Promise<void> } {
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  let active: Promise<void> | undefined;
  const tick = () => {
    if (stopped) return;
    active = sweepInference(db, boss).then(() => {}, () => { console.error('Inference sweep failed; inspect persisted tasks'); })
      .finally(() => { if (!stopped) { timer = setTimeout(tick, intervalMs); timer.unref(); } });
  };
  tick();
  return { async close() { stopped = true; if (timer) clearTimeout(timer); await active; } };
}
