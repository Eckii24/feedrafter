import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { servedModels } from '../../../../shared/model-settings.js';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import type { Database } from '../../../kernel/db/client.js';
import { appSettings, articleContents, articleFormattedContents, articles, articleSummaries, importContexts, processingTasks } from '../../../kernel/db/schema/index.js';
import { SummaryStore } from './summary-store.js';
import { summarizeArticle } from '../application/summarize-article.js';
import { UsageAbortError, UsageAttemptError } from '../../../kernel/ai/usage-service.js';
import type { RequestModel } from '../../../kernel/ai/request-model.js';
import type { AiPort } from '../../../kernel/ai/ai.js';
import { isSummarizableContentQuality, summarizableContentQualities } from '../../catalog/index.js';
import { defaultSummaryPrompt, validateSummaryPrompt } from '../../../../shared/summaries.js';
import { startPollLoop } from '../../../kernel/queue/poll-loop.js';

/** Summaries are optional: available unless the database maps the summary role elsewhere. */
export async function summaryModelEnabled(pool: pg.Pool): Promise<boolean> {
  const summaryRow = (await pool.query<{ provider: string | null; model: string | null }>("select provider, model from model_roles where role='summary'")).rows[0];
  const generator = servedModels.generator;
  return !summaryRow?.provider || (summaryRow.provider === generator.provider && summaryRow.model === generator.model);
}

const unfinished = ['queued', 'running'];
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Error codes after which the request may already have reached the provider. */
export const uncertainSummaryCodes = ['dispatch_uncertain', 'interrupted'];

export type SummaryRequestResult =
  | { kind: 'started' | 'already_running'; taskId: string }
  | { kind: 'not_found' }
  | { kind: 'content_missing' }
  | { kind: 'confirmation_required'; taskId: string }
  /** Only with `onlyIfNoSummary`: a saved summary exists, so nothing was queued. */
  | { kind: 'summary_exists' }
  | { kind: 'already_requested' };

/** Usage bucket a summary task runs in: `automatic` only when the request recorded that origin. */
const summaryBucket = (result: Record<string, unknown> | null): 'automatic' | 'interactive' => (result?.origin === 'automatic' ? 'automatic' : 'interactive');

/** Editable, durable base prompt for summary requests. */
export class SummarySettings {
  constructor(private readonly db: Database) {}
  async get(): Promise<{ prompt: string; defaultPrompt: string }> {
    await this.db.insert(appSettings).values({ id: 1 }).onConflictDoNothing();
    const [row] = await this.db.select({ prompt: appSettings.summaryPrompt }).from(appSettings).where(eq(appSettings.id, 1));
    return { prompt: row?.prompt ?? defaultSummaryPrompt, defaultPrompt: defaultSummaryPrompt };
  }
  async set(prompt: string): Promise<{ prompt: string; defaultPrompt: string }> {
    const value = validateSummaryPrompt(prompt);
    await this.db.insert(appSettings).values({ id: 1, summaryPrompt: value }).onConflictDoUpdate({ target: appSettings.id, set: { summaryPrompt: value } });
    return this.get();
  }
}

/**
 * Summary requests, one per article at a time. A person asks explicitly (AC8) and runs in the
 * `interactive` usage bucket; a score threshold may ask automatically (`automatic`), recorded as
 * `result.origin` on the task, and runs in the `automatic` bucket with its daily and concurrency caps.
 * FreshRSS import itself never requests one. Manual URL intake asks once after preparation. A request whose previous attempt may have reached the provider
 * needs `confirmRetry`, because repeating it can cost again. Records the request as `queued`;
 * the worker executes it.
 */
export class SummaryRequests {
  constructor(private readonly db: Database) {}

  async request(articleId: string, options: { confirmRetry?: boolean; onlyIfNoSummary?: boolean; automatic?: boolean } = {}, now = new Date()): Promise<SummaryRequestResult> {
    if (!uuid.test(articleId)) return { kind: 'not_found' };
    return this.db.transaction(async tx => {
      const [article] = await tx.select({ id: articles.id, revision: articles.contentRevision, origin: importContexts.kind })
        .from(articles).innerJoin(importContexts, eq(importContexts.id, articles.contextId)).where(eq(articles.id, articleId)).for('update', { of: articles });
      if (!article) return { kind: 'not_found' as const };
      const [content] = await tx.select({ revision: articleContents.revision, quality: articleContents.quality }).from(articleContents).where(eq(articleContents.articleId, article.id));
      if (!content || content.revision !== article.revision || !isSummarizableContentQuality(content.quality)) return { kind: 'content_missing' as const };
      // Checked under the article lock, so a summary that is being saved cannot slip in between check and insert.
      if (options.onlyIfNoSummary && (await tx.select({ id: articleSummaries.articleId }).from(articleSummaries).where(eq(articleSummaries.articleId, article.id))).length) return { kind: 'summary_exists' as const };
      const history = await tx.select().from(processingTasks).where(and(eq(processingTasks.articleId, article.id), eq(processingTasks.action, 'summary'))).orderBy(desc(processingTasks.generation));
      const active = history.find(task => unfinished.includes(task.state));
      if (active) {
        // A person asking for a summary the automatic path queued but the worker has not claimed takes it over: it then runs as interactive.
        if (!options.automatic && active.state === 'queued' && summaryBucket(active.result) === 'automatic')
          await tx.update(processingTasks).set({ result: null }).where(and(eq(processingTasks.id, active.id), eq(processingTasks.state, 'queued')));
        return { kind: 'already_running' as const, taskId: active.id };
      }
      const last = history[0];
      // The manual save is a one-time automatic request, even if a score threshold
      // races this worker or an earlier request failed. Explicit retries still work.
      if (options.automatic && article.origin === 'manual' && last) return { kind: 'already_requested' as const };
      if (last && last.state === 'failed' && uncertainSummaryCodes.includes(last.errorCode ?? '') && !options.confirmRetry) return { kind: 'confirmation_required' as const, taskId: last.id };
      const generation = (last?.generation ?? 0) + 1;
      const result = { ...(last && options.confirmRetry && uncertainSummaryCodes.includes(last.errorCode ?? '') ? { confirmedRetryOf: last.id } : {}), ...(options.automatic ? { origin: 'automatic' } : {}) };
      const [task] = await tx.insert(processingTasks).values({ articleId: article.id, action: 'summary', generation, state: 'queued', createdAt: now, updatedAt: now,
        ...(Object.keys(result).length ? { result } : {}) }).returning({ id: processingTasks.id });
      return { kind: 'started' as const, taskId: task!.id };
    });
  }
}

/** Worker side: executes queued summary requests. Only the worker holds a provider. */
export class SummaryJobs {
  private readonly controller = new AbortController();
  constructor(private readonly db: Database, private readonly ai: Pick<AiPort, 'generate'>, private readonly generator: () => RequestModel) {}

  /** Claim, generate once, publish with the task outcome. */
  async execute(taskId: string): Promise<string> {
    const token = randomUUID();
    const at = () => new Date();
    const [claimed] = await this.db.update(processingTasks).set({ state: 'running', executionToken: token, startedAt: at(), updatedAt: at(), attemptCount: sql`${processingTasks.attemptCount} + 1` })
      .where(and(eq(processingTasks.id, taskId), eq(processingTasks.action, 'summary'), eq(processingTasks.state, 'queued'))).returning();
    if (!claimed) return 'not_claimed';
    const settle = async (state: 'failed' | 'needs_input' | 'paused_auth' | 'paused_budget' | 'superseded', errorCode: string) => {
      // Pauses end a request too (the error code says why), automatic or not; a later request starts a new attempt.
      const final = state === 'paused_auth' || state === 'paused_budget' ? 'failed' : state;
      await this.db.update(processingTasks).set({ state: final, errorCode, updatedAt: at(), endedAt: at() })
        .where(and(eq(processingTasks.id, taskId), eq(processingTasks.executionToken, token), eq(processingTasks.state, 'running')));
      return errorCode;
    };
    const [article] = await this.db.select({ title: articles.title, revision: articles.contentRevision }).from(articles).where(eq(articles.id, claimed.articleId));
    const [content] = await this.db.select().from(articleContents).where(eq(articleContents.articleId, claimed.articleId));
    if (!article || !content || content.revision !== article.revision || !isSummarizableContentQuality(content.quality)) return settle('needs_input', 'content_missing');
    const { prompt } = await new SummarySettings(this.db).get();
    // The formatted text of the same revision is the better input; the raw text otherwise.
    const [formatted] = await this.db.select({ text: articleFormattedContents.text }).from(articleFormattedContents)
      .where(and(eq(articleFormattedContents.articleId, claimed.articleId), eq(articleFormattedContents.contentRevision, content.revision)));
    let outcome: Awaited<ReturnType<typeof summarizeArticle>>;
    try {
      outcome = await summarizeArticle({ articleId: claimed.articleId, taskId, executionToken: token, generation: claimed.generation, contentRevision: content.revision,
        title: article.title, content: formatted?.text ?? content.text, quality: content.quality, limitation: content.limitation, prompt, bucket: summaryBucket(claimed.result), generator: this.generator(), signal: this.controller.signal }, this.ai);
    } catch (error) {
      if (error instanceof UsageAbortError) return settle('failed', 'cancelled_before_dispatch');
      if (error instanceof UsageAttemptError) {
        if (error.kind === 'auth') return settle('paused_auth', 'auth_required');
        if (error.kind === 'rate_limited') return settle('failed', 'provider_rate_limited');
        if (error.kind === 'context_limit') return settle('needs_input', 'context_too_large');
        if (error.kind === 'provider') return settle('failed', 'provider_failure');
        if (error.kind === 'aborted') return settle('failed', 'cancelled_before_dispatch');
        return settle('failed', 'dispatch_uncertain');
      }
      return settle('failed', 'summary_failure');
    }
    switch (outcome.kind) {
      case 'completed': {
        let published: boolean;
        try { published = await new SummaryStore(this.db).publish(outcome.value, at()); }
        catch { return 'publication_unknown'; }
        return published ? 'succeeded' : settle('superseded', 'stale_basis');
      }
      case 'paused_budget': return settle('paused_budget', outcome.reason);
      case 'paused_auth': return settle('paused_auth', 'auth_required');
      case 'paused_configuration': return settle('needs_input', 'configuration_required');
      case 'unsupported_context': return settle('needs_input', 'context_too_large');
      case 'invalid_output': return settle('failed', 'invalid_summary_output');
      default: return settle('failed', 'summary_failure');
    }
  }

  /** Cancels in-flight generation; persisted state settles through the normal fenced paths. */
  cancel() { this.controller.abort(); }
}

/** Manual origin is the durable intent. Reconcile only after usable text and chain admission exist. */
export async function requestNextManualSummary(db: Database): Promise<void> {
  const [next] = await db.select({ id: articles.id }).from(articles)
    .innerJoin(importContexts, eq(importContexts.id, articles.contextId))
    .innerJoin(articleContents, and(eq(articleContents.articleId, articles.id), eq(articleContents.revision, articles.contentRevision)))
    .where(and(eq(importContexts.kind, 'manual'), inArray(articleContents.quality, summarizableContentQualities),
      sql`exists (select 1 from ${processingTasks} where article_id = ${articles.id} and action = 'category')`,
      sql`not exists (select 1 from ${processingTasks} where article_id = ${articles.id} and action = 'summary')`,
      sql`not exists (select 1 from ${articleSummaries} where article_id = ${articles.id})`,
      // A bookmarked article waits for its formatting (the formatting worker asks afterwards); a failed one uses the raw text.
      sql`(not exists (select 1 from reading_list_items r where r.article_id = ${articles.id} and r.archived_at is null)
        or exists (select 1 from ${articleFormattedContents} f where f.article_id = ${articles.id} and f.content_revision = ${articles.contentRevision})
        or exists (select 1 from ${processingTasks} t where t.article_id = ${articles.id} and t.action = 'format' and t.state in ('failed', 'needs_input', 'superseded')
          and (t.result->>'contentRevision')::int = ${articles.contentRevision}))`))
    .orderBy(articles.importedAt, articles.id).limit(1);
  if (next) await new SummaryRequests(db).request(next.id, { automatic: true, onlyIfNoSummary: true });
}

/** Serial worker loop: claims the oldest queued summary request and executes it. */
export function startSummaryWorker(db: Database, ai: Pick<AiPort, 'generate'>, generator: () => RequestModel): { close(): Promise<void> } {
  const jobs = new SummaryJobs(db, ai, generator);
  const loop = startPollLoop(async () => {
    await requestNextManualSummary(db);
    const [next] = await db.select({ id: processingTasks.id }).from(processingTasks)
      .where(and(eq(processingTasks.action, 'summary'), eq(processingTasks.state, 'queued'))).orderBy(processingTasks.createdAt, processingTasks.id).limit(1);
    return next ? (await jobs.execute(next.id)) !== 'not_claimed' : false;
  }, { intervalMs: 2000, failure: 'Summary execution failed unexpectedly; inspect persisted task state' });
  return { async close() { jobs.cancel(); await loop.close(); } };
}

/**
 * Worker startup, under worker ownership: a summary left running by a stopped process may have
 * been sent; never repeat it silently. Queued requests were never dispatched and stay queued.
 */
export async function recoverInterruptedSummaries(db: Database): Promise<number> {
  const at = new Date();
  const running = await db.update(processingTasks).set({ state: 'failed', errorCode: 'interrupted', updatedAt: at, endedAt: at })
    .where(and(eq(processingTasks.action, 'summary'), eq(processingTasks.state, 'running'))).returning({ id: processingTasks.id });
  return running.length;
}
