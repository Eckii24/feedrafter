import { accessSync, constants, lstatSync } from 'node:fs';
import type pg from 'pg';
import type { PgBoss } from 'pg-boss';
import type { ModelRoleSettings } from '../shared/settings.js';
import { createPiClassifier, createPiCodexGenerator } from './adapters/pi/runtime.js';
import { startArticleWorkers } from './adapters/postgres/article-worker.js';
import type { Database } from './adapters/postgres/client.js';
import { processExplicitArticles, retryFailedPreparation } from './adapters/postgres/explicit-article-processing.js';
import { recoverInterruptedSummaries, SummaryJobs } from './adapters/postgres/summary-jobs.js';
import { assertInferenceQueuesProvisioned, recoverInterruptedInference, startInferenceSweeper } from './adapters/postgres/inference-recovery.js';
import { startAutomaticImportProcessing } from './adapters/postgres/import-jobs.js';
import { ArticleJobs } from './adapters/postgres/article-jobs.js';
import { ScoreAdmission } from './adapters/postgres/score-admission.js';
import { startScoreWorker } from './adapters/postgres/score-worker.js';
import { PostgresUsageAdmissionStore } from './adapters/postgres/usage-admission-store.js';
import { createPublicWeb } from './adapters/web/request.js';
import { createArticleQualityClassifier } from './application/classify-article-quality.js';
import type { UnverifiedLocalModel } from './application/score-context-request.js';
import { UsageService } from './application/usage.js';
import type { AppConfig } from './config.js';
import { systemClock } from './domain/clock.js';
import type { AiPort } from './ports/ai.js';
import type { PublicWeb } from './ports/public-web.js';

const classifier = { provider: 'typesafe', model: 'jev-latest' };
const generator = { provider: 'openai-codex', model: 'gpt-6-luna' };
const roles: ModelRoleSettings[] = [
  ...(['quality', 'category', 'scores'] as const).map(role => ({ role, primary: classifier, fallback: null })),
  ...(['tags', 'context_reduction'] as const).map(role => ({ role, primary: generator, fallback: null })),
];
// Request sizing is an estimate, not a tokenizer: limits below are UTF-8 JSON bytes
// assuming at least ~3 bytes per token. The provider's own context refusal is the
// routing signal when the estimate is wrong (scores then use the long-text path).
// Pi registry: jev-latest 64k context (TypeSafe documents 32k per single question);
// openai-codex gpt-6-luna 272k context. Neither is verified against the live account.
const sized = (model: typeof classifier, maxRequestBytes: number, outputTokens: number): UnverifiedLocalModel =>
  ({ kind: 'unverified', model, limits: { contextTokens: maxRequestBytes + outputTokens + 4096, outputTokens, framingTokens: 4096, maxRequestBytes } });
/** Quality and category: kept below the per-question limit so the gate step rarely fails. */
const gatePolicy = sized(classifier, 64_000, 2048);
/** Scores: full text up to ~30k tokens; a provider refusal falls back to the long-text path. */
const scorePolicy = sized(classifier, 90_000, 2048);
/** Tags: one small generator call over sampled text. */
const tagPolicy = sized(generator, 20_000, 4096);
/** Summaries: complete stored text; output is bounded when stored, not by the provider. */
const summaryPolicy = sized(generator, 600_000, 12_288);
/** Long-text score fallback: complete text, never truncated. */
const longTextPolicy = sized(generator, 600_000, 12_288);

function assertPrivateAuth(): void {
  for (const [path, directory] of [['/data/pi-auth', true], ['/data/pi-auth/auth.json', false]] as const) {
    const stat = lstatSync(path);
    if ((directory ? !stat.isDirectory() : !stat.isFile()) || (stat.mode & 0o077) !== 0 || stat.uid !== process.getuid?.()) throw new Error('Pi auth directory and file must be private and owned by the app user');
    accessSync(path, constants.R_OK | constants.W_OK | (directory ? constants.X_OK : 0));
  }
}

type Overrides = { createAi: (usage: UsageService, mappings: readonly ModelRoleSettings[]) => Promise<AiPort>; web: PublicWeb };
/** Explicit local-only composition. Overrides exist for disposable-database tests. */
export async function startLocalProcessing(deps: { db: Database; pool: pg.Pool; boss: PgBoss; config: NonNullable<AppConfig['localProcessing']>; overrides?: Overrides }) {
  const { db, pool, boss, config, overrides } = deps;
  try { await assertInferenceQueuesProvisioned(pool); }
  catch (error) { console.error('Local processing refused: inference queues are not provisioned. See README prerequisites.'); throw error; }
  const stored = await pool.query<{ role: string; provider: string | null; model: string | null }>("select role, provider, model from model_roles where role = any($1::text[])", [roles.map(r => r.role)]);
  if (stored.rows.length !== roles.length || roles.some(r => !stored.rows.some(s => s.role === r.role && s.provider === r.primary?.provider && s.model === r.primary.model))) {
    console.error('Local processing refused: configure model roles as described in README.');
    throw new Error('Local model roles must be configured for jev-latest and gpt-6-luna');
  }
  const usage = new UsageService(new PostgresUsageAdmissionStore(pool, systemClock, pool, {
    classifier: { daily: null, concurrency: config.classifierConcurrency },
    automatic: { daily: config.automaticDaily, concurrency: config.automaticConcurrency },
  }));
  let ai: AiPort;
  // Summaries are explicit and optional: they use the configured generator unless the
  // database maps the summary role elsewhere (then summaries stay unavailable).
  const summaryRow = (await pool.query<{ provider: string | null; model: string | null }>("select provider, model from model_roles where role='summary'")).rows[0];
  const summaryEnabled = !summaryRow?.provider || (summaryRow.provider === generator.provider && summaryRow.model === generator.model);
  const runtimeRoles: ModelRoleSettings[] = summaryEnabled ? [...roles, { role: 'summary', primary: generator, fallback: null }] : roles;
  if (overrides) ai = await overrides.createAi(usage, runtimeRoles);
  else {
    try { assertPrivateAuth(); }
    catch (error) { console.error('Local processing refused: Pi auth directory/file must be private and writable. See README.'); throw error; }
    process.env.TYPESAFE_API_KEY = config.typesafeKey;
    const [c, g] = await Promise.all([createPiClassifier(usage, roles), createPiCodexGenerator(usage, runtimeRoles)]);
    ai = { ...c, ...g, async createRestrictedSession() { throw new Error('Sessions unavailable'); } };
  }
  // Exclusive ownership: nothing else runs these tasks, so a running task was left by a stopped process.
  const recovered = await recoverInterruptedInference(db);
  if (recovered.requeued || recovered.interrupted) console.error(`Local processing: requeued ${recovered.requeued} undispatched and marked ${recovered.interrupted} possibly dispatched task(s) as interrupted`);
  const quality = createArticleQualityClassifier(ai, gatePolicy);
  const articles = await startArticleWorkers({ db, pool, boss, ai, resolveCategoryModel: async () => gatePolicy, resolveTagModel: async () => tagPolicy });
  try {
    const scores = await startScoreWorker({ db, pool, boss, ai, resolveModels: async () => ({ classifier: scorePolicy, generator: longTextPolicy }) });
    try {
      const web = overrides?.web ?? createPublicWeb();
      const automatic = await startAutomaticImportProcessing({ db, pool, boss, web, classifier: quality });
      const sweeper = startInferenceSweeper(db, boss);
      const interruptedSummaries = await recoverInterruptedSummaries(db);
      if (interruptedSummaries) console.error(`Local processing: ${interruptedSummaries} interrupted summary request(s) need an explicit new request`);
      const summaries = summaryEnabled ? new SummaryJobs(db, ai, () => summaryPolicy) : undefined;
      return {
        ...(summaries ? { summaries } : {}),
        scoreAdmission: new ScoreAdmission(db, boss),
        retryPipeline: (articleId: string, failedTaskId: string) => new ArticleJobs(db, boss).retryFailedPipeline(articleId, failedTaskId, new Date()),
        retryScore: (articleId: string, failedTaskId: string) => new ScoreAdmission(db, boss).retryFailed(articleId, failedTaskId),
        processArticles: (ids: readonly string[]) => processExplicitArticles({ db, boss, web, classifier: quality }, ids),
        retryPreparation: (attempts: readonly { articleId: string; failedTaskId: string }[]) => retryFailedPreparation({ db, boss, web, classifier: quality }, attempts),
        async close() { try { await summaries?.close(); await sweeper.close(); await automatic.close(); } finally { try { await articles.close(); } finally { await scores.close(); } } },
      };
    } catch (error) { await scores.close(); throw error; }
  } catch (error) { await articles.close(); throw error; }
}
