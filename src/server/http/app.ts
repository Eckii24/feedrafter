import Fastify from 'fastify';
import { latestMigrationVersion } from '../kernel/db/migrate.js';
import { schemaController } from '../kernel/http/validation.js';
import { createEventHub, registerErrorHandler, registerSecurityHooks, registerStatic, registerSwagger } from '../kernel/http/plumbing.js';
import { registerCatalogRoutes } from '../modules/catalog/index.js';
import { registerContentRoutes, type ContentRouteDependencies } from '../modules/content/index.js';
import { registerEnrichmentRoutes, type EnrichmentRouteDependencies } from '../modules/enrichment/index.js';
import { registerFeedRoutes, type FeedRouteDependencies } from '../modules/feeds/index.js';
import { registerOutboxRoutes, type OutboxRouteDependencies } from '../modules/outbox/index.js';
import { registerPreferenceRoutes } from '../modules/preferences/index.js';
import { registerOperationCatalogRoute } from '../kernel/http/operations.js';
import type { ReadOperation } from '../kernel/operations.js';
import { createArticleOperations, registerReaderRoutes } from '../modules/reader/index.js';
import { registerReadingListRoutes, type ReadingListRouteDependencies } from '../modules/reading-list/index.js';
import { registerSummaryRoutes, type SummaryRouteDependencies } from '../modules/summaries/index.js';
import { registerSystemRoutes, type SystemRouteDependencies } from '../modules/system/index.js';

export interface HttpDependencies extends ContentRouteDependencies, EnrichmentRouteDependencies, FeedRouteDependencies,
  ReadingListRouteDependencies, SummaryRouteDependencies, SystemRouteDependencies, OutboxRouteDependencies {
  origin: string;
  /** Further exact browser origins accepted besides `origin`. */
  extraOrigins?: string[];
  trustedProxies: string[];
}

export async function buildHttpApp(deps: HttpDependencies) {
  // Readiness expects the newest migration shipped with this build (drizzle/ next to dist/ in the image).
  const migrationVersion = latestMigrationVersion();
  const app = Fastify({ logger: false, bodyLimit: 16384, trustProxy: deps.trustedProxies.length ? deps.trustedProxies : false, ajv: { customOptions: { removeAdditional: false } }, schemaController });
  await registerSwagger(app);
  const events = createEventHub(app, deps);
  // Hooks, error and not-found handling before any route.
  registerSecurityHooks(app, deps);
  registerErrorHandler(app);
  await registerStatic(app);
  // Pass the same dependencies to each module: queue commands can attach after routes are registered.
  // Modules that serve read operations return them for the catalog at /api/v1/operations.
  const operations: ReadOperation[] = [];
  operations.push(...registerCatalogRoutes(app, deps, events));
  registerSystemRoutes(app, deps, events, migrationVersion, () => !!deps.scoreAdmission && !deps.summaries);
  const articleOperations = createArticleOperations(deps.db);
  operations.push(...Object.values(articleOperations), ...registerReaderRoutes(app, deps, events, articleOperations));
  registerEnrichmentRoutes(app, deps);
  registerSummaryRoutes(app, deps);
  operations.push(...registerFeedRoutes(app, deps, events));
  registerContentRoutes(app, deps, events);
  registerReadingListRoutes(app, deps, events);
  operations.push(...registerPreferenceRoutes(app, deps, events));
  registerOutboxRoutes(app, deps, events);
  registerOperationCatalogRoute(app, operations);
  return app;
}
