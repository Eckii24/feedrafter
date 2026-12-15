import { accessSync, constants, lstatSync } from 'node:fs';
import { startCompositeSweep } from './infra/composite-sweep.js';
import type pg from 'pg';
import type { PgBoss } from 'pg-boss';
import { servedModels } from '../../../shared/model-settings.js';
import type { ModelRoleSettings } from '../../../shared/settings.js';
import { createPiClassifier, createPiCodexGenerator } from '../../kernel/ai/pi/runtime.js';
import { provisionArticleQueues, startArticleWorkers } from './infra/article-worker.js';
import { provisionScoreQueue } from './infra/score-admission.js';
import type { Database } from '../../kernel/db/client.js';
import { startExplicitPreparationWorker } from './infra/explicit-article-processing.js';
import { formattingModelEnabled, recoverInterruptedFormatting, recoverInterruptedSummaries, startFormattingWorker, startSummaryWorker, summaryModelEnabled, SummaryRequests } from '../summaries/index.js';
import { assertInferenceQueuesProvisioned, recoverInterruptedInference, startInferenceSweeper } from './infra/inference-recovery.js';
import { startAutomaticImportProcessing } from './infra/automatic-import-processing.js';
import { startScoreWorker } from './infra/score-worker.js';
import { PostgresUsageAdmissionStore } from '../../kernel/ai/usage-admission-store.js';
import { createPublicWeb } from '../../kernel/net/request.js';
import { createArticleQualityClassifier } from '../content/index.js';
import type { UnverifiedLocalModel } from '../../kernel/ai/request-model.js';
import { UsageService } from '../../kernel/ai/usage-service.js';
import { ceilingsByBucket, type AppConfig } from '../../kernel/config/config.js';
import { systemClock } from '../../kernel/clock/clock.js';
import type { AiPort } from '../../kernel/ai/ai.js';
import type { PublicWeb } from '../../kernel/net/public-web.js';

// The pinned pairs live in shared/model-settings.ts, which also decides what the settings page may offer.
const classifier = { provider: servedModels.classifier.provider, model: servedModels.classifier.model };
const generator = { provider: servedModels.generator.provider, model: servedModels.generator.model };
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
/** Formatting: one part of at most 24,000 characters per call; the answer is about as long. */
const formattingPolicy = sized(generator, 120_000, 16_384);
/** Long-text score fallback: complete text, never truncated. */
const longTextPolicy = sized(generator, 600_000, 12_288);

function assertPrivateAuth(): void {
  for (const [path, directory] of [['/data/pi-auth', true], ['/data/pi-auth/auth.json', false]] as const) {
    const stat = lstatSync(path);
    if ((directory ? !stat.isDirectory() : !stat.isFile()) || (stat.mode & 0o077) !== 0 || stat.uid !== process.getuid?.()) throw new Error('Pi auth directory and file must be private and owned by the app user');
    accessSync(path, constants.R_OK | constants.W_OK | (directory ? constants.X_OK : 0));
  }
}

export async function provisionEnrichmentQueues(boss: PgBoss): Promise<void> {
  await provisionScoreQueue(boss);
  await provisionArticleQueues(boss);
}

export type LocalOverrides = { createAi: (usage: UsageService, mappings: readonly ModelRoleSettings[]) => Promise<AiPort>; web: PublicWeb };

/**
 * Worker-only composition: every provider call, explicit or automatic, runs here. The web
 * process only records requests. Overrides exist for disposable-database tests.
 */
export async function startLocalProcessing(deps: { db: Database; pool: pg.Pool; boss: PgBoss; config: NonNullable<AppConfig['localProcessing']>; overrides?: LocalOverrides }): Promise<{ close(): Promise<void> }> {
  const { db, pool, boss, config, overrides } = deps;
  try { await assertInferenceQueuesProvisioned(pool); }
  catch (error) { console.error('Local processing refused: inference queues are not provisioned. See README prerequisites.'); throw error; }
  const stored = await pool.query<{ role: string; provider: string | null; model: string | null }>("select role, provider, model from model_roles where role = any($1::text[])", [roles.map(r => r.role)]);
  if (stored.rows.length !== roles.length || roles.some(r => !stored.rows.some(s => s.role === r.role && s.provider === r.primary?.provider && s.model === r.primary.model))) {
    console.error('Local processing refused: configure model roles as described in README.');
    throw new Error('Local model roles must be configured for jev-latest and gpt-6-luna');
  }
  // Environment values are optional emergency ceilings; unset means only the budget saved in the settings UI applies.
  const usage = new UsageService(new PostgresUsageAdmissionStore(pool, systemClock, pool, ceilingsByBucket(config)));
  let ai: AiPort;
  const summaryEnabled = await summaryModelEnabled(pool);
  const formattingEnabled = await formattingModelEnabled(pool);
  const runtimeRoles: ModelRoleSettings[] = [...roles, ...(summaryEnabled ? [{ role: 'summary' as const, primary: generator, fallback: null }] : []),
    ...(formattingEnabled ? [{ role: 'formatting' as const, primary: generator, fallback: null }] : [])];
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
    const scores = await startScoreWorker({ db, pool, boss, ai, resolveModels: async () => ({ classifier: scorePolicy, generator: longTextPolicy }), ...(summaryEnabled ? { summaries: new SummaryRequests(db) } : {}) });
    try {
      const web = overrides?.web ?? createPublicWeb();
      const automatic = await startAutomaticImportProcessing({ db, pool, boss, web, classifier: quality });
      const sweeper = startInferenceSweeper(db, boss);
      const interruptedSummaries = await recoverInterruptedSummaries(db);
      if (interruptedSummaries) console.error(`Local processing: ${interruptedSummaries} interrupted summary request(s) need an explicit new request`);
      const interruptedFormatting = await recoverInterruptedFormatting(db);
      if (interruptedFormatting) console.error(`Local processing: ${interruptedFormatting} interrupted formatting request(s) are not repeated`);
      // Recovery above runs before any loop claims work; queued explicit requests are kept.
      const explicit = startExplicitPreparationWorker({ db, boss, web, classifier: quality });
      const summaries = summaryEnabled ? startSummaryWorker(db, ai, () => summaryPolicy) : undefined;
      const formatting = formattingEnabled ? startFormattingWorker(db, ai, () => formattingPolicy, summaryEnabled ? new SummaryRequests(db) : undefined) : undefined;
      const totals = startCompositeSweep(db, pool, summaryEnabled ? new SummaryRequests(db) : undefined);
      return {
        async close() {
          try { await totals.close(); await formatting?.close(); await summaries?.close(); await explicit.close(); await sweeper.close(); await automatic.close(); }
          finally { try { await articles.close(); } finally { await scores.close(); } }
        },
      };
    } catch (error) { await scores.close(); throw error; }
  } catch (error) { await articles.close(); throw error; }
}
