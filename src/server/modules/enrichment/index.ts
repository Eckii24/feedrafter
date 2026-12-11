// Public API of the enrichment module: other modules import it only through this file (tests/unit/architecture.test.ts).
export { registerEnrichmentRoutes } from './http/routes.js';
export { ArticleJobs } from './infra/article-jobs.js';
export type { ReclassifyScope } from './infra/article-jobs.js';
export { provisionArticleQueues } from './infra/article-worker.js';
export { enqueueExplicitArticles, enqueueFailedPreparationRetry } from './infra/explicit-article-processing.js';
export { ScoreAdmission, provisionScoreQueue } from './infra/score-admission.js';
export { startLocalProcessing, summaryModelEnabled } from './worker.js';
export type { LocalOverrides } from './worker.js';
