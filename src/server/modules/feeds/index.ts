// Public API of the feeds module: other modules import it only through this file (tests/unit/architecture.test.ts).
export { registerFeedRoutes } from './http/routes.js';
export type { FeedRouteDependencies } from './http/routes.js';
export { ImportJobs } from './infra/import-jobs.js';
export { provisionImportQueues as provisionFeedQueues } from './infra/import-runner.js';
export { ImportStore } from './infra/import-store.js';
export { SourceIcons } from './infra/source-icon-store.js';
export { registerFeedWorker } from './worker.js';
export { startManualSourceWorker } from './infra/manual-sources.js';
