import type pg from 'pg';

export type ProcessingState = 'enabled' | 'disabled' | 'refused';
export const WORKER_NAME = 'worker';
/** A beat that does not answer in time means the lock session cannot be proven alive. */
const BEAT_TIMEOUT_MS = 10_000;

/**
 * Writes this worker's liveness row over the advisory-lock connection itself, so a successful
 * beat proves that the lock session is alive. A failed or timed-out beat calls `onLost` once;
 * the caller must then stop, because the lock may already be held by someone else. Only the
 * process holding the worker lock calls this, so the row has a single writer. The web process
 * reads it; `online` means seen within 30 s.
 */
export async function startWorkerHeartbeat(lock: Pick<pg.PoolClient, 'query'>, processing: ProcessingState, onLost: () => void, intervalMs = 10_000): Promise<{ close(): void }> {
  await lock.query(`insert into worker_heartbeats (worker, started_at, seen_at, processing) values ($1, now(), now(), $2)
    on conflict (worker) do update set started_at = now(), seen_at = now(), processing = excluded.processing`, [WORKER_NAME, processing]);
  let stopped = false;
  const timer = setInterval(() => { void beat(); }, intervalMs);
  timer.unref();
  async function beat() {
    let deadline: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        lock.query('update worker_heartbeats set seen_at = now() where worker = $1', [WORKER_NAME]),
        new Promise<never>((_, reject) => { deadline = setTimeout(() => reject(new Error('Worker heartbeat timed out')), BEAT_TIMEOUT_MS); }),
      ]);
    } catch {
      if (stopped) return;
      stopped = true;
      clearInterval(timer);
      console.error('Worker heartbeat failed; worker lock connection lost');
      onLost();
    } finally { clearTimeout(deadline); }
  }
  return { close() { stopped = true; clearInterval(timer); } };
}
