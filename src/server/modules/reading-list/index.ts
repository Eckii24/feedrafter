// Public API of the reading-list module: other modules import it only through this file (tests/unit/architecture.test.ts).
export { registerReadingListRoutes } from './http/routes.js';
export type { ReadingListRouteDependencies } from './http/routes.js';
export { KarakeepJobs, provisionReadingListQueues } from './infra/karakeep-jobs.js';
export { registerReadingListWorker } from './worker.js';
