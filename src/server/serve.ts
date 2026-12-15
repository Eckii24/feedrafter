import { setTimeout as delay } from 'node:timers/promises';
import { PgBoss } from 'pg-boss';
import { createDatabase } from './kernel/db/client.js';
import { createEnrichmentCommands } from './modules/enrichment/index.js';
import { ImportJobs, ImportStore, SourceIcons } from './modules/feeds/index.js';
import { KarakeepJobs } from './modules/reading-list/index.js';
import { readStoredIntegrations, serveWithStoredIntegrations, watchIntegrations } from './kernel/config/integrations.js';
import { summaryModelEnabled, SummaryRequests } from './modules/summaries/index.js';
import { buildHttpApp, type HttpDependencies } from './http/app.js';
import { ceilingsByBucket, type ServeConfig } from './kernel/config/config.js';

const RETRY_MS = 3000;
type QueueDependencies = Pick<HttpDependencies, 'imports' | 'karakeep' | 'scoreAdmission' | 'retryScore' | 'retryPipeline' | 'reclassify' | 'processArticles' | 'retryPreparation' | 'summaries' | 'prepareBookmark'>;

/** One attach attempt: starts the queue and builds its handlers, or stops whatever it started. */
async function attachQueue(config: ServeConfig, database: ReturnType<typeof createDatabase>): Promise<{ boss: PgBoss; dependencies: QueueDependencies }> {
  const boss = new PgBoss({ connectionString: config.databaseUrl, migrate: false, createSchema: false, supervise: false, schedule: false });
  boss.on('error', () => { console.error('Job queue error'); });
  try {
    await boss.start();
    const processing = config.localProcessingEnabled ? {
      ...createEnrichmentCommands(database.db, boss),
      ...((await summaryModelEnabled(database.pool)) ? { summaries: new SummaryRequests(database.db) } : {}),
    } : {};
    let imports;
    if (config.fresh) {
      const context = await new ImportStore(database.db).ensureContext(config.fresh.baseUrl, config.fresh.email);
      imports = { jobs: new ImportJobs(database.db, boss), contextId: context.id };
    }
    return { boss, dependencies: { ...processing, ...(imports ? { imports } : {}), ...(config.karakeepEnabled ? { karakeep: new KarakeepJobs(boss) } : {}) } };
  } catch (error) {
    await boss.stop().catch(() => {});
    throw error;
  }
}

/** Logs only the error code (never the message or connection details). */
const reason = (error: unknown) => { const code = (error as { code?: unknown } | null)?.code; return typeof code === 'string' ? code : 'error'; };

/**
 * Web process: HTTP, SSE and enqueue-only job submission. It registers no queue worker,
 * schedules nothing, and never reads a provider, FreshRSS or Karakeep secret (it only writes integration secrets saved
 * in the settings, which the worker reads).
 * Maintenance and scheduling stay with the worker, so this instance runs neither.
 *
 * The app is returned before the queue is attached, so it listens against an unmigrated database.
 * Queue-dependent handlers are read per request from `deps`; they answer 503 until `attached` is filled in.
 */
export async function buildApplication(environment: ServeConfig) {
  const database = createDatabase(environment.databaseUrl);
  // Integration endpoints saved in the settings win over the environment; secrets are not read here.
  const stored = await readStoredIntegrations(database.pool, false).catch(() => null);
  const config = serveWithStoredIntegrations(environment, stored);
  let requestRestart!: () => void;
  const restart = new Promise<void>(resolve => { requestRestart = resolve; });
  const watcher = watchIntegrations(database.pool, stored?.revision ?? 0, () => { console.error('Integration settings changed; restarting'); requestRestart(); });
  // Icons need only the FreshRSS root URL (no secret); without FreshRSS the icon route answers 404.
  const deps: HttpDependencies = { db: database.db, pool: database.pool, origin: config.origin,
    integrations: { environment: { fresh: environment.fresh ?? null, karakeepEnabled: environment.karakeepEnabled, karakeepBaseUrl: environment.karakeepBaseUrl ?? null }, active: { fresh: config.fresh ?? null, karakeepEnabled: config.karakeepEnabled } }, integrationRevision: stored?.revision ?? 0, ...(config.extraOrigins?.length ? { extraOrigins: config.extraOrigins } : {}), trustedProxies: config.trustedProxies, localProcessingEnabled: config.localProcessingEnabled, ...(config.localCeilings ? { serverCeilings: ceilingsByBucket(config.localCeilings) } : {}), icons: new SourceIcons(database.pool, config.fresh?.baseUrl ?? null) };
  const app = await buildHttpApp(deps).catch(async (error: unknown) => { await database.close(); throw error; });
  let boss: PgBoss | undefined;
  let closing = false;
  const stopRetry = new AbortController();
  // Settles when the queue is attached or the application closes; never rejects.
  const attached = (async () => {
    let failing = false;
    while (!closing) {
      try {
        const next = await attachQueue(config, database);
        if (closing) { await next.boss.stop().catch(() => {}); return; }
        boss = next.boss;
        Object.assign(deps, next.dependencies);
        if (failing) console.error('Queue dependencies attached');
        return;
      } catch (error) {
        if (closing) return;
        if (!failing) { failing = true; console.error(`Queue dependencies unavailable (${reason(error)}); retrying every ${RETRY_MS / 1000}s`); }
        await delay(RETRY_MS, undefined, { signal: stopRetry.signal }).catch(() => {});
      }
    }
  })();
  return {
    app,
    attached,
    /** Settles when saved integration access changed; the process should then stop so it restarts with it. */
    restart,
    async close() {
      closing = true;
      watcher.close();
      stopRetry.abort();
      await attached;
      try { await app.close(); }
      finally { try { await boss?.stop({ timeout: 30000 }); } finally { await database.close(); } }
    },
  };
}
