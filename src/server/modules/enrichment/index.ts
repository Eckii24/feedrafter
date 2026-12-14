// Public API of the enrichment module: other modules import it only through this file (tests/unit/architecture.test.ts).
export { registerEnrichmentRoutes } from './http/routes.js';
export type { EnrichmentRouteDependencies } from './http/routes.js';
export { createEnrichmentCommands } from './http/queue-commands.js';
export { provisionEnrichmentQueues, startLocalProcessing as registerEnrichmentWorker } from './worker.js';
export type { LocalOverrides } from './worker.js';
export { prepareBookmarkedArticle } from './infra/explicit-article-processing.js';
