// Public API of the summaries module: other modules import it only through this file (tests/unit/architecture.test.ts).
export { registerSummaryRoutes } from './http/routes.js';
export type { SummaryRouteDependencies } from './http/routes.js';
export { SummaryRequests, recoverInterruptedSummaries, startSummaryWorker, summaryModelEnabled } from './infra/summary-jobs.js';
export { formattingModelEnabled, recoverInterruptedFormatting, startFormattingWorker } from './infra/formatting-jobs.js';
