import { setTimeout as delay } from 'node:timers/promises';
import { PgBoss } from 'pg-boss';
import { createDatabase } from './kernel/db/client.js';
import { ArticleJobs, type ReclassifyScope } from './adapters/postgres/article-jobs.js';
import { enqueueExplicitArticles, enqueueFailedPreparationRetry } from './adapters/postgres/explicit-article-processing.js';
import { ImportJobs } from './adapters/postgres/import-jobs.js';
import { ImportStore } from './adapters/postgres/import-store.js';
import { KarakeepJobs } from './adapters/postgres/karakeep-jobs.js';
import { ScoreAdmission } from './adapters/postgres/score-admission.js';
import { SourceIcons } from './adapters/postgres/source-icon-store.js';
import { SummaryRequests } from './adapters/postgres/summary-jobs.js';
import { buildHttpApp, type HttpDependencies } from './http/app.js';
import { ceilingsByBucket, type ServeConfig } from './kernel/config/config.js';
import { summaryModelEnabled } from './local-processing.js';

const RETRY_MS = 3000;
type QueueDependencies = Pick<HttpDependencies, 'imports' | 'karakeep' | 'scoreAdmission' | 'retryScore' | 'retryPipeline' | 'reclassify' | 'processArticles' | 'retryPreparation' | 'summaries'>;

/** One attach attempt: starts the queue and builds its handlers, or stops whatever it started. */
async function attachQueue(config: ServeConfig, database: ReturnType<typeof createDatabase>): Promise<{ boss: PgBoss; dependencies: QueueDependencies }> {
  const boss = new PgBoss({ connectionString: config.databaseUrl, migrate: false, createSchema: false, supervise: false, schedule: false });
  boss.on('error', () => { console.error('Job queue error'); });
  try {
    await boss.start();
    const processing = config.localProcessingEnabled ? {
      processArticles: (ids: readonly string[]) => enqueueExplicitArticles({ db: database.db }, ids),
      retryPreparation: (attempts: readonly { articleId: string; failedTaskId: string }[]) => enqueueFailedPreparationRetry({ db: database.db }, attempts),
      retryPipeline: (articleId: string, failedTaskId: string) => new ArticleJobs(database.db, boss).retryFailedPipeline(articleId, failedTaskId, new Date()),
      reclassify: (articleId: string, scope?: ReclassifyScope) => new ArticleJobs(database.db, boss).reclassify(articleId, new Date(), scope),
      retryScore: (articleId: string, failedTaskId: string) => new ScoreAdmission(database.db, boss).retryFailed(articleId, failedTaskId),
      scoreAdmission: new ScoreAdmission(database.db, boss),
      ...((await summaryModelEnabled(database.pool)) ? { summaries: new SummaryRequests(database.db) } : {}),
    } : {};
    let imports;
    if (config.fresh) {
      const context = await new ImportStore(database.db).ensureContext(config.fresh.baseUrl, config.fresh.email);
      imports = { jobs: new ImportJobs(database.db, boss), contextId: context.id };
    }
    return { boss, dependencies: { ...processing, ...(imports ? { imports } : {}), ...(config.karakeepEnabled ? { karakeep: new KarakeepJobs(database.db, boss) } : {}) } };
  } catch (error) {
    await boss.stop().catch(() => {});
    throw error;
  }
}

/** Logs only the error code (never the message or connection details). */
const reason = (error: unknown) => { const code = (error as { code?: unknown } | null)?.code; return typeof code === 'string' ? code : 'error'; };

/**
 * Web process: HTTP, SSE and enqueue-only job submission. It registers no queue worker,
 * schedules nothing, and holds no provider, FreshRSS or Karakeep secret.
 * Maintenance and scheduling stay with the worker, so this instance runs neither.
 *
 * The app is returned before the queue is attached, so it listens against an unmigrated database.
 * Queue-dependent handlers are read per request from `deps`; they answer 503 until `attached` is filled in.
 */
export async function buildApplication(config: ServeConfig) {
  const database = createDatabase(config.databaseUrl);
  // Icons need only the FreshRSS root URL (no secret); without FreshRSS the icon route answers 404.
  const deps: HttpDependencies = { db: database.db, pool: database.pool, origin: config.origin, ...(config.extraOrigins?.length ? { extraOrigins: config.extraOrigins } : {}), trustedProxies: config.trustedProxies, localProcessingEnabled: config.localProcessingEnabled, ...(config.localCeilings ? { serverCeilings: ceilingsByBucket(config.localCeilings) } : {}), ...(config.fresh ? { icons: new SourceIcons(database.pool, config.fresh.baseUrl) } : {}) };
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
    async close() {
      closing = true;
      stopRetry.abort();
      await attached;
      try { await app.close(); }
      finally { try { await boss?.stop({ timeout: 30000 }); } finally { await database.close(); } }
    },
  };
}
