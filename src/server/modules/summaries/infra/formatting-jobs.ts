import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { and, eq, sql } from 'drizzle-orm';
import { servedModels } from '../../../../shared/model-settings.js';
import type { Database } from '../../../kernel/db/client.js';
import { appSettings, articleContents, articleFormattedContents, articles, processingTasks } from '../../../kernel/db/schema/index.js';
import { defaultFormattingPrompt, defaultFormattingThresholds, MAX_FORMATTING_PROMPT, validateFormattingThresholds, type FormattingSettings, type FormattingThresholds } from '../../../../shared/formatting.js';
import { UsageAbortError, UsageAttemptError } from '../../../kernel/ai/usage-service.js';
import type { RequestModel } from '../../../kernel/ai/request-model.js';
import type { AiPort } from '../../../kernel/ai/ai.js';
import { isSummarizableContentQuality, summarizableContentQualities } from '../../catalog/index.js';
import { startPollLoop } from '../../../kernel/queue/poll-loop.js';
import { formatArticle, MAX_FORMATTED_CHARS } from '../application/format-article.js';
import { summaryModelEnabled, type SummaryRequests } from './summary-jobs.js';

const action = 'format';
/** Failures that never reached the provider or were refused by it: asked again for the same revision after a pause (a used-up budget on the next UTC day). */
const retryableCodes = ['cancelled_before_dispatch', 'provider_rate_limited', 'auth_required'];
const RETRY_AFTER_MINUTES = 15;

/** Formatting runs on the generator: unset follows the summary role, any other pair disables it. */
export async function formattingModelEnabled(pool: pg.Pool): Promise<boolean> {
  const row = (await pool.query<{ provider: string | null; model: string | null }>("select provider, model from model_roles where role='formatting'")).rows[0];
  if (!row?.provider) return summaryModelEnabled(pool);
  return row.provider === servedModels.generator.provider && row.model === servedModels.generator.model;
}

/**
 * Durable intent: every actively bookmarked article with usable text at its current revision gets one formatting
 * request for that revision. Pull-based, so bookmarks from any path (row, bulk, manual URL, Karakeep takeover) and
 * new content revisions are covered. A request that failed before reaching the provider is asked again later.
 * Formatting is background work: it runs in the automatic budget, never in the interactive one of a person's requests.
 */
export async function requestNextFormatting(db: Database, now = new Date()): Promise<string | null> {
  return db.transaction(async tx => {
    // A used-up daily budget pauses the whole backlog until the next UTC day: one failed request, not one per article.
    // More requests granted for today ("+N für heute") lift the pause.
    const exhausted = await tx.execute(sql`select 1 from processing_tasks where action = ${action} and state = 'failed' and error_code = 'budget_exhausted'
      and ended_at >= date_trunc('day', ${now}::timestamptz at time zone 'UTC') at time zone 'UTC'
      and ended_at > coalesce((select extra_granted_at from budget_settings where bucket = 'automatic'), '-infinity'::timestamptz) limit 1`);
    if (exhausted.rows.length) return null;
    const found = await tx.execute<{ id: string; revision: number; generation: number }>(sql`
      select a.id, a.content_revision as revision,
        coalesce((select max(t.generation) from processing_tasks t where t.article_id = a.id and t.action = ${action}), 0) as generation
      from articles a
      join reading_list_items r on r.article_id = a.id and r.archived_at is null
      join article_contents c on c.article_id = a.id and c.revision = a.content_revision and c.quality in (${sql.join(summarizableContentQualities.map(q => sql`${q}`), sql`, `)})
      where not exists (select 1 from article_formatted_contents f where f.article_id = a.id and f.content_revision = a.content_revision)
        and not exists (select 1 from processing_tasks t where t.article_id = a.id and t.action = ${action}
          and (t.result->>'contentRevision')::int = a.content_revision
          and not (t.state = 'failed' and (
            (t.error_code in (${sql.join(retryableCodes.map(code => sql`${code}`), sql`, `)}) and t.ended_at < ${now}::timestamptz - make_interval(mins => ${RETRY_AFTER_MINUTES}))
            -- A used-up daily budget only returns with the next UTC day.
            or (t.error_code = 'budget_exhausted' and (t.ended_at < date_trunc('day', ${now}::timestamptz at time zone 'UTC') at time zone 'UTC'
              or t.ended_at < (select extra_granted_at from budget_settings where bucket = 'automatic'))))))
      order by r.added_at, a.id limit 1 for update of a skip locked`);
    const next = found.rows[0];
    if (!next) return null;
    const [task] = await tx.insert(processingTasks).values({ articleId: next.id, action, generation: Number(next.generation) + 1, state: 'queued',
      result: { contentRevision: next.revision }, createdAt: now, updatedAt: now }).returning({ id: processingTasks.id });
    return task!.id;
  });
}

/** Editable formatting instructions and faithfulness thresholds (Einstellungen → Bewertungen & Zusammenfassung). */
export class FormattingSettingsStore {
  constructor(private readonly db: Database) {}
  async get(): Promise<FormattingSettings & { defaultPrompt: string; defaults: FormattingThresholds; custom: boolean }> {
    const [row] = await this.db.select({ prompt: appSettings.formattingPrompt, kept: appSettings.formatKept, keptTranscript: appSettings.formatKeptTranscript, added: appSettings.formatAdded })
      .from(appSettings).where(eq(appSettings.id, 1));
    const thresholds = row ? { kept: row.kept, keptTranscript: row.keptTranscript, added: row.added } : defaultFormattingThresholds;
    return { prompt: row?.prompt ?? defaultFormattingPrompt, ...thresholds, defaultPrompt: defaultFormattingPrompt, defaults: defaultFormattingThresholds, custom: !!row?.prompt };
  }
  /** `prompt: null` returns to the built-in instructions. */
  async set(value: { prompt: string | null } & FormattingThresholds) {
    validateFormattingThresholds(value);
    const prompt = value.prompt === null || value.prompt.trim() === defaultFormattingPrompt.trim() ? null : value.prompt.trim();
    if (prompt !== null && (!prompt || prompt.length > MAX_FORMATTING_PROMPT)) throw new RangeError('Invalid formatting prompt');
    const row = { formattingPrompt: prompt, formatKept: value.kept, formatKeptTranscript: value.keptTranscript, formatAdded: value.added };
    await this.db.insert(appSettings).values({ id: 1, ...row }).onConflictDoUpdate({ target: appSettings.id, set: row });
    return this.get();
  }
}

/** Worker side: executes one queued formatting request and publishes it fenced against task ownership and revision. */
export class FormattingJobs {
  private readonly controller = new AbortController();
  constructor(private readonly db: Database, private readonly ai: Pick<AiPort, 'generate'>, private readonly generator: () => RequestModel, private readonly summaries?: Pick<SummaryRequests, 'request'>) {}

  async execute(taskId: string): Promise<string> {
    const token = randomUUID();
    const at = () => new Date();
    const [claimed] = await this.db.update(processingTasks).set({ state: 'running', executionToken: token, startedAt: at(), updatedAt: at(), attemptCount: sql`${processingTasks.attemptCount} + 1` })
      .where(and(eq(processingTasks.id, taskId), eq(processingTasks.action, action), eq(processingTasks.state, 'queued'))).returning();
    if (!claimed) return 'not_claimed';
    const settle = async (state: 'failed' | 'needs_input' | 'superseded', errorCode: string) => {
      await this.db.update(processingTasks).set({ state, errorCode, updatedAt: at(), endedAt: at() })
        .where(and(eq(processingTasks.id, taskId), eq(processingTasks.executionToken, token), eq(processingTasks.state, 'running')));
      return errorCode;
    };
    const revision = Number((claimed.result as { contentRevision?: unknown } | null)?.contentRevision);
    const [article] = await this.db.select({ title: articles.title, kind: articles.kind, revision: articles.contentRevision }).from(articles).where(eq(articles.id, claimed.articleId));
    const [content] = await this.db.select().from(articleContents).where(eq(articleContents.articleId, claimed.articleId));
    if (!article || !content || content.revision !== article.revision || content.revision !== revision || !isSummarizableContentQuality(content.quality)) return settle('superseded', 'stale_basis');
    const transcript = article.kind === 'video' || (content.text.length > 2000 && !/\n\s*\n/.test(content.text.slice(0, 20_000)));
    let outcome: Awaited<ReturnType<typeof formatArticle>>;
    try {
      const settings = await new FormattingSettingsStore(this.db).get();
      outcome = await formatArticle({ taskId, title: article.title, content: content.text, transcript, generator: this.generator(), bucket: 'automatic', signal: this.controller.signal,
        prompt: settings.prompt, thresholds: settings }, this.ai);
    } catch (error) {
      if (error instanceof UsageAbortError) return settle('failed', 'cancelled_before_dispatch');
      if (error instanceof UsageAttemptError) {
        if (error.kind === 'auth') return settle('failed', 'auth_required');
        if (error.kind === 'rate_limited') return settle('failed', 'provider_rate_limited');
        if (error.kind === 'context_limit') return settle('needs_input', 'context_too_large');
        if (error.kind === 'provider') return settle('failed', 'provider_failure');
        if (error.kind === 'aborted') return settle('failed', 'cancelled_before_dispatch');
        return settle('failed', 'dispatch_uncertain');
      }
      return settle('failed', 'format_failure');
    }
    switch (outcome.kind) {
      case 'completed': {
        let published: boolean;
        try { published = await this.publish(claimed.articleId, taskId, token, revision, outcome.value, at()); }
        catch { return 'publication_unknown'; }
        if (!published) return settle('superseded', 'stale_basis');
        // A summary made after formatting reads the formatted text; an existing one is kept.
        try { await this.summaries?.request(claimed.articleId, { automatic: true, onlyIfNoSummary: true }); } catch { /* best effort */ }
        return 'succeeded';
      }
      case 'paused_budget': return settle('failed', 'budget_exhausted');
      case 'paused_auth': return settle('failed', 'auth_required');
      case 'paused_configuration': return settle('needs_input', 'configuration_required');
      case 'unsupported_context': return settle('needs_input', 'context_too_large');
      case 'invalid_output': return settle('failed', 'invalid_format_output');
      case 'unfaithful_output': return settle('failed', 'unfaithful_format_output');
      default: return settle('failed', 'format_failure');
    }
  }

  private async publish(articleId: string, taskId: string, token: string, revision: number, value: { text: string; model: string }, at: Date): Promise<boolean> {
    if (!value.text.trim() || value.text.length > MAX_FORMATTED_CHARS) throw new RangeError('invalid formatted text');
    return this.db.transaction(async tx => {
      const [article] = await tx.select({ revision: articles.contentRevision }).from(articles).where(eq(articles.id, articleId)).for('update');
      if (!article || article.revision !== revision) return false;
      const [task] = await tx.select().from(processingTasks).where(eq(processingTasks.id, taskId)).for('update');
      if (!task || task.articleId !== articleId || task.action !== action || task.state !== 'running' || task.executionToken !== token) return false;
      const [content] = await tx.select({ revision: articleContents.revision }).from(articleContents).where(eq(articleContents.articleId, articleId));
      if (!content || content.revision !== revision) return false;
      const row = { text: value.text, contentRevision: revision, completedAt: at, model: value.model.length <= 200 ? value.model : null };
      await tx.insert(articleFormattedContents).values({ articleId, ...row }).onConflictDoUpdate({ target: articleFormattedContents.articleId, set: row });
      await tx.update(processingTasks).set({ state: 'succeeded', errorCode: null, updatedAt: at, endedAt: at }).where(eq(processingTasks.id, taskId));
      return true;
    });
  }

  cancel() { this.controller.abort(); }
}

/** Serial worker loop: asks for the next formatting, then claims the oldest queued one. */
export function startFormattingWorker(db: Database, ai: Pick<AiPort, 'generate'>, generator: () => RequestModel, summaries?: Pick<SummaryRequests, 'request'>): { close(): Promise<void> } {
  const jobs = new FormattingJobs(db, ai, generator, summaries);
  const loop = startPollLoop(async () => {
    await requestNextFormatting(db);
    const [next] = await db.select({ id: processingTasks.id }).from(processingTasks)
      .where(and(eq(processingTasks.action, action), eq(processingTasks.state, 'queued'))).orderBy(processingTasks.createdAt, processingTasks.id).limit(1);
    return next ? (await jobs.execute(next.id)) !== 'not_claimed' : false;
  }, { intervalMs: 2000, failure: 'Formatting failed unexpectedly; inspect persisted task state' });
  return { async close() { jobs.cancel(); await loop.close(); } };
}

/** Worker startup: a formatting left running may have been sent; it is not repeated for that revision. */
export async function recoverInterruptedFormatting(db: Database): Promise<number> {
  const at = new Date();
  const running = await db.update(processingTasks).set({ state: 'failed', errorCode: 'interrupted', updatedAt: at, endedAt: at })
    .where(and(eq(processingTasks.action, action), eq(processingTasks.state, 'running'))).returning({ id: processingTasks.id });
  return running.length;
}
