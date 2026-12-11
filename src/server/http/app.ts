import Fastify from 'fastify';
import type { BucketCeilings } from '../modules/system/index.js';
import type { SummaryRequests } from '../modules/summaries/index.js';
import type { SourceIcons } from '../modules/feeds/index.js';
import type { Database } from '../kernel/db/client.js';
import type { ImportJobs } from '../modules/feeds/index.js';
import type { KarakeepJobs } from '../modules/reading-list/index.js';
import type { ScoreAdmission } from '../modules/enrichment/index.js';
import { latestMigrationVersion } from '../kernel/db/migrate.js';
import type { ArticleJobs, ReclassifyScope } from '../modules/enrichment/index.js';
import type { ExplicitEnqueueResult } from '../modules/content/index.js';
import type pg from 'pg';
import { createEventHub, registerErrorHandler, registerSecurityHooks, registerStatic, registerSwagger } from '../kernel/http/plumbing.js';
import { registerCatalogRoutes } from '../modules/catalog/index.js';
import { registerContentRoutes } from '../modules/content/index.js';
import { registerEnrichmentRoutes } from '../modules/enrichment/index.js';
import { registerFeedRoutes } from '../modules/feeds/index.js';
import { registerMailRoutes } from '../modules/mail/index.js';
import { registerPreferenceRoutes } from '../modules/preferences/index.js';
import { registerReaderRoutes } from '../modules/reader/index.js';
import { registerReadingListRoutes } from '../modules/reading-list/index.js';
import { registerSummaryRoutes } from '../modules/summaries/index.js';
import { registerSystemRoutes } from '../modules/system/index.js';

export interface HttpDependencies { db: Database; pool: pg.Pool; origin: string; /** Further exact browser origins accepted besides `origin`. */ extraOrigins?: string[]; trustedProxies: string[]; /** Emergency ceilings from the server environment, shown read-only next to the saved budgets. */ serverCeilings?: BucketCeilings; /** False when the worker runs no local processing, so no model role is used; absent means true. */ localProcessingEnabled?: boolean; imports?: { jobs: ImportJobs; contextId: string }; karakeep?: KarakeepJobs; scoreAdmission?: ScoreAdmission; retryScore?: ScoreAdmission['retryFailed']; retryPipeline?: (articleId: string, failedTaskId: string) => ReturnType<ArticleJobs['retryFailedPipeline']>; reclassify?: (articleId: string, scope?: ReclassifyScope) => ReturnType<ArticleJobs['reclassify']>; processArticles?: (ids: readonly string[]) => Promise<ExplicitEnqueueResult[]>; retryPreparation?: (attempts: readonly { articleId: string; failedTaskId: string }[]) => Promise<ExplicitEnqueueResult[]>; summaries?: Pick<SummaryRequests, 'request'>; icons?: Pick<SourceIcons, 'get'> }
export async function buildHttpApp(deps: HttpDependencies) {
  // Readiness expects the newest migration shipped with this build (drizzle/ next to dist/ in the image).
  const migrationVersion = latestMigrationVersion();
  const app = Fastify({ logger: false, bodyLimit: 16384, trustProxy: deps.trustedProxies.length ? deps.trustedProxies : false, ajv: { customOptions: { removeAdditional: false } } });
  await registerSwagger(app);
  const events = createEventHub(app, deps);
  // Hooks, error and not-found handling before any route.
  registerSecurityHooks(app, deps);
  registerErrorHandler(app);
  await registerStatic(app);
  // Route groups by future feature module; their order among each other does not matter.
  registerCatalogRoutes(app, deps, events);
  registerSystemRoutes(app, deps, events, migrationVersion);
  registerReaderRoutes(app, deps, events);
  registerEnrichmentRoutes(app, deps);
  registerSummaryRoutes(app, deps);
  registerFeedRoutes(app, deps, events);
  registerContentRoutes(app, deps, events);
  registerReadingListRoutes(app, deps, events);
  registerPreferenceRoutes(app, deps, events);
  registerMailRoutes(app, deps, events);
  return app;
}
