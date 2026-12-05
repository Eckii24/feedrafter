import type pg from 'pg';

export type ProcessingState = 'enabled' | 'disabled' | 'refused';
export const WORKER_NAME = 'worker';

/**
 * Writes this worker's liveness row. Only the process holding the worker lock calls this,
 * so the row has a single writer. The web process reads it; `online` means seen within 30 s.
 */
export async function startWorkerHeartbeat(pool: pg.Pool, processing: ProcessingState, intervalMs = 10_000): Promise<{ close(): void }> {
  await pool.query(`insert into worker_heartbeats (worker, started_at, seen_at, processing) values ($1, now(), now(), $2)
    on conflict (worker) do update set started_at = now(), seen_at = now(), processing = excluded.processing`, [WORKER_NAME, processing]);
  const beat = () => pool.query('update worker_heartbeats set seen_at = now() where worker = $1', [WORKER_NAME]).catch(() => { console.error('Worker heartbeat failed'); });
  const timer = setInterval(() => { void beat(); }, intervalMs);
  timer.unref();
  return { close() { clearInterval(timer); } };
}
