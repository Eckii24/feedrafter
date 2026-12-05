import { PgBoss } from 'pg-boss';
import { createDatabase } from './adapters/postgres/client.js';
import { ArticleJobs } from './adapters/postgres/article-jobs.js';
import { enqueueExplicitArticles, enqueueFailedPreparationRetry } from './adapters/postgres/explicit-article-processing.js';
import { ImportJobs } from './adapters/postgres/import-jobs.js';
import { ImportStore } from './adapters/postgres/import-store.js';
import { KarakeepJobs } from './adapters/postgres/karakeep-jobs.js';
import { ScoreAdmission } from './adapters/postgres/score-admission.js';
import { SummaryRequests } from './adapters/postgres/summary-jobs.js';
import { buildHttpApp } from './http/app.js';
import type { ServeConfig } from './config.js';
import { summaryModelEnabled } from './local-processing.js';

/**
 * Web process: HTTP, SSE and enqueue-only job submission. It registers no queue worker,
 * schedules nothing, and holds no provider, FreshRSS or Karakeep secret.
 * Maintenance and scheduling stay with the worker, so this instance runs neither.
 */
export async function buildApplication(config: ServeConfig) {
  const database = createDatabase(config.databaseUrl);
  let boss: PgBoss | undefined;
  try {
    boss = new PgBoss({ connectionString: config.databaseUrl, migrate: false, createSchema: false, supervise: false, schedule: false });
    boss.on('error', () => { console.error('Job queue error'); });
    await boss.start();
    const queue = boss;
    const processing = config.localProcessingEnabled ? {
      processArticles: (ids: readonly string[]) => enqueueExplicitArticles({ db: database.db }, ids),
      retryPreparation: (attempts: readonly { articleId: string; failedTaskId: string }[]) => enqueueFailedPreparationRetry({ db: database.db }, attempts),
      retryPipeline: (articleId: string, failedTaskId: string) => new ArticleJobs(database.db, queue).retryFailedPipeline(articleId, failedTaskId, new Date()),
      retryScore: (articleId: string, failedTaskId: string) => new ScoreAdmission(database.db, queue).retryFailed(articleId, failedTaskId),
      scoreAdmission: new ScoreAdmission(database.db, queue),
      ...((await summaryModelEnabled(database.pool)) ? { summaries: new SummaryRequests(database.db) } : {}),
    } : {};
    let imports;
    if (config.fresh) {
      const context = await new ImportStore(database.db).ensureContext(config.fresh.baseUrl, config.fresh.email);
      imports = { jobs: new ImportJobs(database.db, queue), contextId: context.id };
    }
    const app = await buildHttpApp({
      db: database.db, pool: database.pool, origin: config.origin, trustedProxies: config.trustedProxies, ...processing,
      ...(imports ? { imports } : {}),
      ...(config.karakeepEnabled ? { karakeep: new KarakeepJobs(database.db, queue) } : {}),
    });
    return { app, async close() { try { await app.close(); } finally { try { await queue.stop({ timeout: 30000 }); } finally { await database.close(); } } } };
  } catch (error) {
    if (boss) await boss.stop().catch(() => {});
    await database.close();
    throw error;
  }
}
