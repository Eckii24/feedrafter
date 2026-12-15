import { desc, eq, sql } from 'drizzle-orm';
import type { Database } from '../../../kernel/db/client.js';
import { processingRuns, workerHeartbeats } from '../../../kernel/db/schema/index.js';
import { WORKER_NAME } from '../../../kernel/queue/worker-heartbeat.js';

const actions = ['prepare', 'category', 'tags', 'scores', 'summary', 'format'];
const actionList = sql.raw(actions.map(action => `'${action}'`).join(', '));
const active = ['running', 'queued', 'retry_wait', 'waiting_dependency', 'paused_budget', 'paused_auth', 'needs_input'];
const activeList = sql.raw(active.map(state => `'${state}'`).join(', '));

/**
 * Read model for the activity endpoint: worker liveness, latest import run, task counts and
 * the task list. Karakeep tasks are excluded; they have their own endpoint.
 */
export async function readActivity(db: Database) {
  const [heartbeat] = await db.select({
    seenAt: workerHeartbeats.seenAt, processing: workerHeartbeats.processing,
    fresh: sql<boolean>`${workerHeartbeats.seenAt} > now() - interval '30 seconds'`,
  }).from(workerHeartbeats).where(eq(workerHeartbeats.worker, WORKER_NAME));
  const [run] = await db.select().from(processingRuns).orderBy(desc(processingRuns.startedAt), desc(processingRuns.id)).limit(1);
  // One sub-select per count so each one matches a partial index (active states) or updated_at (recent failures).
  const counts = (await db.execute<{ running: number; queued: number; waiting: number; paused: number; failed_recent: number }>(sql`
    select
      (select count(*)::int from processing_tasks where action in (${actionList}) and state = 'running') as running,
      (select count(*)::int from processing_tasks where action in (${actionList}) and state = 'queued') as queued,
      (select count(*)::int from processing_tasks where action in (${actionList}) and state in ('retry_wait', 'waiting_dependency')) as waiting,
      (select count(*)::int from processing_tasks where action in (${actionList}) and state in ('paused_budget', 'paused_auth', 'needs_input')) as paused,
      (select count(*)::int from processing_tasks where action in (${actionList}) and state = 'failed' and updated_at > now() - interval '24 hours') as failed_recent`)).rows[0]!;
  const items = await db.execute<{ id: string; article_id: string; article_title: string | null; action: string; score_name: string | null; state: string; error_code: string | null; started_at: Date | string | null; updated_at: Date | string }>(sql`
    select t.id, t.article_id, a.title as article_title, t.action, s.name as score_name, t.state, t.error_code, t.started_at, t.updated_at
    from processing_tasks t
    join articles a on a.id = t.article_id
    left join score_definitions s on s.id = t.score_target_id and t.action = 'scores'
    where t.action in (${actionList})
      and t.state in (${activeList})
    order by case when t.state = 'running' then 0 else 1 end, t.updated_at desc, t.id desc
    limit 50`);
  // Failures of the last 24 hours, newest first, in a list of their own so active work cannot crowd them out.
  const failures = await db.execute<{ id: string; article_id: string; article_title: string | null; action: string; score_name: string | null; state: string; error_code: string | null; started_at: Date | string | null; updated_at: Date | string }>(sql`
    select t.id, t.article_id, a.title as article_title, t.action, s.name as score_name, t.state, t.error_code, t.started_at, t.updated_at
    from processing_tasks t
    join articles a on a.id = t.article_id
    left join score_definitions s on s.id = t.score_target_id and t.action = 'scores'
    where t.action in (${actionList}) and t.state = 'failed' and t.updated_at > now() - interval '24 hours'
    order by t.updated_at desc, t.id desc
    limit 200`);
  const item = (row: typeof items.rows[number]) => ({
    taskId: row.id, articleId: row.article_id, articleTitle: row.article_title, action: row.action, scoreName: row.score_name,
    state: row.state, errorCode: row.error_code, startedAt: row.started_at ? new Date(row.started_at).toISOString() : null, updatedAt: new Date(row.updated_at).toISOString(),
  });
  return {
    worker: heartbeat
      ? { state: heartbeat.fresh ? 'online' as const : 'offline' as const, lastSeenAt: heartbeat.seenAt.toISOString(), processing: heartbeat.processing }
      : { state: 'unknown' as const, lastSeenAt: null, processing: null },
    run: run ?? null,
    counts: { running: counts.running, queued: counts.queued, waiting: counts.waiting, paused: counts.paused, failedRecent: counts.failed_recent },
    // Raw SQL returns timestamps as text through the driver; normalize to UTC ISO strings.
    items: items.rows.map(item),
    failures: failures.rows.map(item),
  };
}
