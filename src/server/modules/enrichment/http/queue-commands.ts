import type { PgBoss } from 'pg-boss';
import type { Database } from '../../../kernel/db/client.js';
import type { ContentRouteDependencies } from '../../content/index.js';
import { ArticleJobs } from '../infra/article-jobs.js';
import { enqueueExplicitArticles, enqueueFailedPreparationRetry } from '../infra/explicit-article-processing.js';
import { ScoreAdmission } from '../infra/score-admission.js';
import type { EnrichmentRouteDependencies } from './routes.js';

/** Web-side submission only; the worker owns execution. */
export function createEnrichmentCommands(db: Database, boss: PgBoss):
  Required<Omit<EnrichmentRouteDependencies, 'pool'> & Omit<ContentRouteDependencies, 'pool'>> {
  return {
    processArticles: ids => enqueueExplicitArticles({ db }, ids),
    retryPreparation: attempts => enqueueFailedPreparationRetry({ db }, attempts),
    retryPipeline: (articleId, failedTaskId) => new ArticleJobs(db, boss).retryFailedPipeline(articleId, failedTaskId, new Date()),
    reclassify: (articleId, scope) => new ArticleJobs(db, boss).reclassify(articleId, new Date(), scope),
    retryScore: (articleId, failedTaskId) => new ScoreAdmission(db, boss).retryFailed(articleId, failedTaskId),
    scoreAdmission: new ScoreAdmission(db, boss),
  };
}
