import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import type { PgBoss } from 'pg-boss';
import { prepareArticle, type ArticleQualityClassifier } from '../../content/index.js';
import type { PublicWeb } from '../../../kernel/net/public-web.js';
import { ArticleJobs } from './article-jobs.js';
import type { Database } from '../../../kernel/db/client.js';
import { ContentStore } from '../../content/index.js';
import { articleContents, articles, processingTasks } from '../../../kernel/db/schema/index.js';
import { startPollLoop } from '../../../kernel/queue/poll-loop.js';
import type { ExplicitEnqueueResult } from '../../content/index.js';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_ARTICLES = 20;
const active = ['waiting_dependency', 'queued', 'running', 'retry_wait', 'paused_budget', 'paused_auth', 'needs_input'];

/**
 * Web side: records an explicit first-time preparation as a queued task and returns.
 * Nothing here fetches content or calls a provider; the worker claims the task.
 */
export async function enqueueExplicitArticles(deps: { db: Database }, articleIds: readonly string[]): Promise<ExplicitEnqueueResult[]> {
  if (!Array.isArray(articleIds)) throw new Error('Expected 1–20 distinct article IDs');
  const snapshot = [...articleIds];
  if (snapshot.length < 1 || snapshot.length > MAX_ARTICLES || snapshot.some(id => typeof id !== 'string' || !uuid.test(id))) {
    throw new Error('Expected 1–20 distinct article IDs');
  }
  const ids = snapshot.map(id => id.toLowerCase());
  if (new Set(ids).size !== ids.length) throw new Error('Expected 1–20 distinct article IDs');
  return enqueuePreparations(deps.db, ids);
}

/**
 * A new bookmark asks for the article's text first: an article without any preparation gets an explicit one; a waiting
 * automatic preparation (queued or paused by the automatic budget) is taken over as explicit, so it runs now.
 * Anything already running, done or failed stays as it is.
 */
export async function prepareBookmarkedArticle(deps: { db: Database }, articleId: string): Promise<void> {
  if (!uuid.test(articleId)) return;
  const [result] = await enqueuePreparations(deps.db, [articleId.toLowerCase()]);
  if (result?.kind !== 'already_started') return;
  const at = new Date();
  await deps.db.execute(sql`update processing_tasks t set result = ${JSON.stringify({ explicitPreparation: { version: 1 } })}::jsonb, state = 'queued', error_code = null, job_id = null, updated_at = ${at}
    where t.article_id = ${articleId} and t.action = 'prepare' and t.state in ('queued', 'paused_budget') and t.result ? 'automaticImport'
      and not exists (select 1 from article_contents c where c.article_id = t.article_id)
      and not exists (select 1 from processing_tasks x where x.article_id = t.article_id and x.id <> t.id)`);
}

/** User-authorized retry only. The worker starts a new provider call through normal usage admission. */
export async function enqueueFailedPreparationRetry(deps: { db: Database }, attempts: readonly { articleId: string; failedTaskId: string }[]): Promise<ExplicitEnqueueResult[]> {
  if (!Array.isArray(attempts) || attempts.length < 1 || attempts.length > MAX_ARTICLES ||
      attempts.some(item => !item || typeof item.articleId !== 'string' || !uuid.test(item.articleId) ||
        typeof item.failedTaskId !== 'string' || !uuid.test(item.failedTaskId))) throw new Error('Expected 1–20 distinct article IDs and failed task IDs');
  const snapshot = attempts.map(item => ({ articleId: item.articleId.toLowerCase(), failedTaskId: item.failedTaskId.toLowerCase() }));
  if (new Set(snapshot.map(item => item.articleId)).size !== snapshot.length) throw new Error('Expected 1–20 distinct article IDs and failed task IDs');
  return enqueuePreparations(deps.db, snapshot.map(item => item.articleId), new Map(snapshot.map(item => [item.articleId, item.failedTaskId])));
}

async function enqueuePreparations(db: Database, ids: readonly string[], retry?: ReadonlyMap<string, string>): Promise<ExplicitEnqueueResult[]> {
  const results: ExplicitEnqueueResult[] = [];
  for (const articleId of ids) {
    results.push(await db.transaction(async tx => {
      const [article] = await tx.select().from(articles).where(eq(articles.id, articleId)).for('update');
      if (!article) return { articleId, kind: 'not_found' as const };
      if (!['article', 'video'].includes(article.kind) || !article.url) return { articleId, kind: 'ineligible' as const };
      const history = await tx.select().from(processingTasks).where(eq(processingTasks.articleId, articleId)).orderBy(processingTasks.id).for('update');
      const [existingContent] = await tx.select({ articleId: articleContents.articleId }).from(articleContents).where(eq(articleContents.articleId, articleId)).for('share');
      if (article.contentRevision !== 0 || existingContent) return { articleId, kind: 'already_started' as const };
      let generation = 1;
      let result: Record<string, unknown>;
      if (retry) {
        const prior = history.filter(task => task.action === 'prepare').sort((a, b) => b.generation - a.generation);
        const last = prior[0];
        if (!last || last.id !== retry.get(articleId) || prior.some(task => task.state !== 'failed' || !task.endedAt || task.generation < 1) ||
            new Set(prior.map(task => task.generation)).size !== prior.length ||
            history.some(task => ['category', 'tags', 'scores'].includes(task.action) || active.includes(task.state))) return { articleId, kind: 'already_started' as const };
        if (last.generation >= 2147483647) throw new RangeError('Task generation overflow');
        generation = last.generation + 1;
        result = { explicitPreparationRetry: { version: 1, previousTaskId: last.id } };
      } else {
        if (history.some(task => ['prepare', 'category', 'tags', 'scores'].includes(task.action))) return { articleId, kind: 'already_started' as const };
        result = { explicitPreparation: { version: 1 } };
      }
      const at = new Date();
      const [task] = await tx.insert(processingTasks).values({ articleId, action: 'prepare', generation, state: 'queued', result, createdAt: at, updatedAt: at }).returning({ id: processingTasks.id });
      if (!task) throw new Error('Preparation task creation failed');
      return { articleId, kind: 'queued' as const, prepareTaskId: task.id };
    }, { isolationLevel: 'read committed' }));
  }
  return results;
}

type Worker = { db: Database; boss: PgBoss; web: PublicWeb; classifier: ArticleQualityClassifier };

/**
 * Worker side: claims one queued explicit preparation, re-checks eligibility at claim time,
 * runs it under its execution token and admits the category/tags/scores tasks on success.
 * Returns false when nothing was queued. A claim whose article changed meanwhile fails the task.
 */
export async function runNextExplicitPreparation(deps: Worker, signal?: AbortSignal): Promise<boolean> {
  signal?.throwIfAborted();
  const token = randomUUID();
  const claimed = await deps.db.transaction(async tx => {
    const found = await tx.execute<{ id: string; article_id: string; generation: number; url: string | null; kind: string; content_revision: number; has_content: boolean; conflict: boolean }>(sql`
      select t.id, t.article_id, t.generation, a.url, a.kind, a.content_revision,
        exists(select 1 from article_contents c where c.article_id = a.id) as has_content,
        exists(select 1 from processing_tasks x where x.article_id = a.id and x.id <> t.id
          and (x.action <> 'prepare' or x.state in ('waiting_dependency','queued','running','retry_wait','paused_budget','paused_auth','needs_input'))) as conflict
      from processing_tasks t join articles a on a.id = t.article_id
      where t.action = 'prepare' and t.state = 'queued'
        -- A manual article waits until its page title and source are set: both are part of every later step's input.
        and not exists (select 1 from import_contexts mc where mc.id = a.context_id and mc.kind = 'manual' and not exists (select 1 from manual_page_metadata pm where pm.article_id = a.id))
        and (t.result->'explicitPreparation'->>'version' = '1' or t.result->'explicitPreparationRetry'->>'version' = '1')
      order by t.created_at, t.id limit 1 for update of t skip locked`);
    const row = found.rows[0];
    if (!row) return null;
    const at = new Date();
    if (!['article', 'video'].includes(row.kind) || !row.url) {
      await tx.update(processingTasks).set({ state: 'failed', errorCode: 'processing_ineligible', updatedAt: at, endedAt: at }).where(eq(processingTasks.id, row.id));
      return { settled: true as const };
    }
    if (row.content_revision !== 0 || row.has_content || row.conflict) {
      await tx.update(processingTasks).set({ state: 'failed', errorCode: 'processing_conflict', updatedAt: at, endedAt: at }).where(eq(processingTasks.id, row.id));
      return { settled: true as const };
    }
    await tx.update(processingTasks).set({ state: 'running', executionToken: token, attemptCount: sql`${processingTasks.attemptCount} + 1`, startedAt: at, updatedAt: at })
      .where(sql`${processingTasks.id} = ${row.id} and ${processingTasks.state} = 'queued'`);
    return { settled: false as const, taskId: row.id, articleId: row.article_id, url: row.url, revision: row.content_revision, generation: row.generation };
  });
  if (!claimed || claimed.settled) return !!claimed;
  const { taskId, articleId, url, revision, generation } = claimed;
  let prepared: Awaited<ReturnType<typeof prepareArticle>>;
  try {
    const content = new ContentStore(deps.db);
    prepared = await prepareArticle({ web: deps.web, classifier: deps.classifier, content, feed: content }, {
      context: { articleId, taskId, action: 'prepare', generation, executionToken: token, expectedContentRevision: revision },
      originalUrl: url!, ...(signal ? { signal } : {}),
    });
  } catch (error) {
    // Publication may have committed. Fence by token and never re-run the provider call here.
    await deps.db.update(processingTasks).set({
      state: sql`case when ${processingTasks.state} = 'running' then 'failed' else ${processingTasks.state} end`,
      errorCode: 'publication_unknown', updatedAt: new Date(), endedAt: new Date(),
    }).where(sql`${processingTasks.id} = ${taskId} and ${processingTasks.executionToken} = ${token} and ${processingTasks.state} in ('running', 'succeeded')`);
    throw error;
  }
  if (prepared.status === 'stale') {
    const at = new Date();
    await deps.db.update(processingTasks).set({ state: 'superseded', errorCode: 'stale_basis', updatedAt: at, endedAt: at })
      .where(sql`${processingTasks.id} = ${taskId} and ${processingTasks.state} = 'running' and ${processingTasks.executionToken} = ${token}`);
  }
  if (prepared.status === 'succeeded') {
    try {
      // Same outcome mapping as the automatic path: a non-admitted outcome is visible on the task.
      const admission = await new ArticleJobs(deps.db, deps.boss).admitFirstPreparedArticle(articleId, taskId, new Date());
      const errorCode = admission.kind !== 'admitted' ? 'admission_' + admission.kind : prepared.qualityProviderFailed ? 'quality_provider_failed' : null;
      if (errorCode) await deps.db.update(processingTasks).set({ errorCode, updatedAt: new Date() })
        .where(sql`${processingTasks.id} = ${taskId} and ${processingTasks.state} = 'succeeded' and ${processingTasks.executionToken} = ${token}`);
    }
    catch (error) {
      // The admission transaction may have committed despite an ambiguous error; do not retry it.
      await deps.db.update(processingTasks).set({ errorCode: 'admission_unknown', updatedAt: new Date() })
        .where(sql`${processingTasks.id} = ${taskId} and ${processingTasks.state} = 'succeeded' and ${processingTasks.executionToken} = ${token}`);
      throw error;
    }
  }
  return true;
}

/** Serial worker loop for queued explicit preparations. */
export function startExplicitPreparationWorker(deps: Worker): { close(): Promise<void> } {
  return startPollLoop(signal => runNextExplicitPreparation(deps, signal), { intervalMs: 2000, failure: 'Explicit preparation failed unexpectedly; inspect persisted tasks' });
}
