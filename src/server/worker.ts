import { PgBoss } from 'pg-boss';
import type pg from 'pg';
import { registerFeedWorker, startManualSourceWorker } from './modules/feeds/index.js';
import { createPublicWeb } from './kernel/net/request.js';
import { openStoredIntegrations, publishIntegrationKey, readStoredIntegrations, watchIntegrations, workerWithStoredIntegrations } from './kernel/config/integrations.js';
import { loadOrCreateIntegrationKey } from './kernel/config/integration-crypto.js';
import { registerReadingListWorker } from './modules/reading-list/index.js';
import { createDatabase } from './kernel/db/client.js';
import { startTagCleanup } from './modules/catalog/index.js';
import { startWorkerHeartbeat, type ProcessingState } from './kernel/queue/worker-heartbeat.js';
import type { AppConfig } from './kernel/config/config.js';
import { prepareBookmarkedArticle, registerEnrichmentWorker, type LocalOverrides } from './modules/enrichment/index.js';
import { startOutboxWorker } from './modules/outbox/index.js';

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
  /** Resolves when the saved integration access changed; the worker should stop so it restarts with it. */
  restart: Promise<void>;
  close(): Promise<void>;
};

/**
 * The only process that claims or executes work: imports, Karakeep, local inference,
 * explicit preparation, summaries. It refuses to start while another worker holds the lock.
 */
export async function startWorker(environment: AppConfig, overrides?: LocalOverrides): Promise<WorkerHandle> {
  const database = createDatabase(environment.databaseUrl, WORKER_POOL_MAX);
  let config = environment;
  let integrations: { close(): void } | undefined;
  let lock: pg.PoolClient | undefined;
  let boss: PgBoss | undefined;
  let local: { close(): Promise<void> } | undefined;
  let manualSources: { close(): Promise<void> } | undefined;
  let outbox: { close(): Promise<void> } | undefined;
  let heartbeat: { close(): void } | undefined;
  let readingList: { close(): void } | undefined;
  let tagCleanup: ReturnType<typeof startTagCleanup> | undefined;
  let markLost!: () => void;
  const lost = new Promise<void>(resolve => { markLost = resolve; });
  let markRestart!: () => void;
  const restart = new Promise<void>(resolve => { markRestart = resolve; });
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
        local = await registerEnrichmentWorker({ db: database.db, pool: database.pool, boss: queue, config: config.localProcessing, ...(overrides ? { overrides } : {}) });
        processing = 'enabled';
        // Titles, sources and favicons of manually added articles; fetched like article pages, with the same public-web guard.
        manualSources = startManualSourceWorker(database.pool, overrides?.web ?? createPublicWeb());
        // Marked outbox articles get their text and summary, so the external pick-up has them.
        outbox = startOutboxWorker(database.db, database.pool, id => prepareBookmarkedArticle({ db: database.db }, id));
      } catch { console.error('Local processing disabled for this run; imports and Karakeep keep running. Fix the cause above and restart.'); }
    }
    // Integration access saved in the settings (with secrets) wins over the environment; a change restarts the worker.
    let integrationKey;
    if (environment.integrationKeyFile) {
      try { integrationKey = loadOrCreateIntegrationKey(environment.integrationKeyFile); await publishIntegrationKey(database.pool, integrationKey); }
      catch { console.error('Integration key unavailable: saved integration secrets are not used and new ones cannot be saved'); integrationKey = undefined; }
    }
    const stored = await readStoredIntegrations(database.pool, true);
    config = workerWithStoredIntegrations(environment, openStoredIntegrations(stored, integrationKey));
    integrations = watchIntegrations(database.pool, stored?.revision ?? 0, () => { console.error('Integration settings changed; restarting'); markRestart(); });
    heartbeat = await startWorkerHeartbeat(lock, processing, () => markLost());
    if (config.karakeep) readingList = await registerReadingListWorker(database.db, queue, config.karakeep);
    if (config.fresh) await registerFeedWorker({ db: database.db, pool: database.pool, boss: queue, config: config.fresh, automaticProcessing: Boolean(local) });
    tagCleanup = startTagCleanup(database.pool);
    return {
      lost,
      restart,
      async close() {
        try {
          integrations?.close();
          readingList?.close();
          await tagCleanup?.close();
          await manualSources?.close();
          await outbox?.close();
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
    integrations?.close();
    readingList?.close();
    heartbeat?.close();
    await tagCleanup?.close();
    await manualSources?.close().catch(() => {});
    await outbox?.close().catch(() => {});
    await local?.close().catch(() => {});
    if (boss) await boss.stop().catch(() => {});
    await unlock();
    await database.close();
    throw error;
  }
}
