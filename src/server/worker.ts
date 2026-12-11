import { PgBoss } from 'pg-boss';
import type pg from 'pg';
import { FreshRssClient } from './adapters/freshrss/client.js';
import { KarakeepClient } from './adapters/karakeep/client.js';
import { createDatabase } from './kernel/db/client.js';
import { ImportStore } from './adapters/postgres/import-store.js';
import { startImportWorkers } from './adapters/postgres/import-runner.js';
import { recoverKarakeep, startKarakeepWorker } from './adapters/postgres/karakeep-jobs.js';
import { startTagCleanup } from './adapters/postgres/tag-cleanup.js';
import { startWorkerHeartbeat, type ProcessingState } from './kernel/queue/worker-heartbeat.js';
import type { AppConfig } from './kernel/config/config.js';
import { startLocalProcessing, type LocalOverrides } from './local-processing.js';

/** Exclusive worker ownership: claims, inference recovery and the heartbeat assume a single writer. */
export const WORKER_LOCK: number[] = [18420, 3];
/**
 * Worker pool bound. Connections in use at once: 1 lock session, one per inference loop that holds a
 * usage owner while a provider call runs (about 6), and short queries from imports, Karakeep, the sweeper
 * and explicit/summary loops. 20 leaves headroom; the heartbeat uses the lock session and no pool slot.
 * pg-boss keeps its own pool (default 10).
 */
export const WORKER_POOL_MAX = 20;

export type WorkerHandle = {
  /** Resolves if the lock connection is lost; the lock is then no longer held and the worker must stop. */
  lost: Promise<void>;
  close(): Promise<void>;
};

/**
 * The only process that claims or executes work: imports, Karakeep, local inference,
 * explicit preparation, summaries. It refuses to start while another worker holds the lock.
 */
export async function startWorker(config: AppConfig, overrides?: LocalOverrides): Promise<WorkerHandle> {
  const database = createDatabase(config.databaseUrl, WORKER_POOL_MAX);
  let lock: pg.PoolClient | undefined;
  let boss: PgBoss | undefined;
  let local: { close(): Promise<void> } | undefined;
  let heartbeat: { close(): void } | undefined;
  let karakeepRecovery: NodeJS.Timeout | undefined;
  let tagCleanup: ReturnType<typeof startTagCleanup> | undefined;
  let markLost!: () => void;
  const lost = new Promise<void>(resolve => { markLost = resolve; });
  const unlock = async () => {
    if (!lock) return;
    try { await lock.query('select pg_advisory_unlock($1, $2)', WORKER_LOCK); lock.release(); }
    catch { lock.release(true); }
    lock = undefined;
  };
  try {
    lock = await database.pool.connect();
    const acquired = await lock.query<{ locked: boolean }>('select pg_try_advisory_lock($1, $2) as locked', WORKER_LOCK);
    if (!acquired.rows[0]?.locked) { console.error('Worker already running: refusing to start a second worker'); throw new Error('Worker already running'); }
    lock.on('error', () => { console.error('Worker lock connection lost'); markLost(); });
    boss = new PgBoss({ connectionString: config.databaseUrl, migrate: false, createSchema: false });
    boss.on('error', () => { console.error('Job queue error'); });
    await boss.start();
    const queue = boss;
    let processing: ProcessingState = config.localProcessing ? 'refused' : 'disabled';
    if (config.localProcessing) {
      try {
        local = await startLocalProcessing({ db: database.db, pool: database.pool, boss: queue, config: config.localProcessing, ...(overrides ? { overrides } : {}) });
        processing = 'enabled';
      } catch { console.error('Local processing disabled for this run; imports and Karakeep keep running. Fix the cause above and restart.'); }
    }
    heartbeat = await startWorkerHeartbeat(lock, processing, () => markLost());
    if (config.karakeep) {
      await startKarakeepWorker(database.db, queue, new KarakeepClient(config.karakeep));
      karakeepRecovery = setInterval(() => { void recoverKarakeep(database.db, queue).catch(() => { console.error('Karakeep recovery failed'); }); }, 60_000);
      karakeepRecovery.unref();
    }
    if (config.fresh) {
      const fresh = new FreshRssClient(config.fresh);
      const context = await new ImportStore(database.db).ensureContext(config.fresh.baseUrl, config.fresh.email);
      await startImportWorkers(database.pool, database.db, queue, async id => {
        if (id !== context.id) throw new Error('Unknown import context');
        return fresh;
      }, [context.id], Boolean(local));
    }
    tagCleanup = startTagCleanup(database.pool);
    return {
      lost,
      async close() {
        try {
          if (karakeepRecovery) clearInterval(karakeepRecovery);
          await tagCleanup?.close();
          await local?.close();
        } finally {
          try { await boss?.stop({ timeout: 30000 }); }
          finally {
            heartbeat?.close();
            try { await unlock(); } finally { await database.close(); }
          }
        }
      },
    };
  } catch (error) {
    if (karakeepRecovery) clearInterval(karakeepRecovery);
    heartbeat?.close();
    await tagCleanup?.close();
    await local?.close().catch(() => {});
    if (boss) await boss.stop().catch(() => {});
    await unlock();
    await database.close();
    throw error;
  }
}
