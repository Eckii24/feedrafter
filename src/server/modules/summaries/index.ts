// Public API of the summaries module: other modules import it only through this file (tests/unit/architecture.test.ts).
export { registerSummaryRoutes } from './http/routes.js';
export { SummaryRequests } from './infra/summary-jobs.js';
