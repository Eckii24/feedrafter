import { randomUUID } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import { fromDrizzle, type PgBoss } from 'pg-boss';
import { validOriginalUrl } from './karakeep/schemas.js';
import type { KarakeepPort } from '../application/karakeep.js';
import type { ReadingList, SaveArticleResult } from '../application/reading-list.js';
import type { Database, DatabaseTransaction } from '../../../kernel/db/client.js';
import { articles, processingTasks } from '../../../kernel/db/schema/index.js';
import { readStateValues } from '../../reader/index.js';

export const KARAKEEP_QUEUE = 'karakeep';

export async function provisionReadingListQueues(boss: PgBoss): Promise<void> {
  await boss.createQueue(KARAKEEP_QUEUE);
}
const action = 'karakeep';

/**
 * No second create is authorized by a repeated request, including after uncertainty.
 * Saving to Karakeep moves the article to the read-later archive, so the request also marks it read locally
 * (FreshRSS is not acknowledged). `markedRead` reports whether that changed anything.
 */
export class KarakeepJobs implements ReadingList {
  readonly backend = 'karakeep';
  constructor(private readonly db: Database, private readonly boss: PgBoss) {}

  async saveArticle(id: string): Promise<SaveArticleResult> {
    const result = await this.start(id);
    return result.kind === 'task' ? { kind: 'queued', taskId: result.task.id, state: result.task.state, reused: result.reused, markedRead: result.markedRead } : result;
  }

  async start(articleId: string) {
    return this.db.transaction(tx => this.startInTransaction(tx, articleId));
  }

  /** URL intake must commit with the queue intent, and leaves the new reader article unread. */
  async startInTransaction(tx: DatabaseTransaction, articleId: string, markReadOnSave = true) {
    const [article] = await tx.select({ id: articles.id, url: articles.url, isRead: articles.isRead }).from(articles)
      .where(eq(articles.id, articleId)).for('update');
    if (!article) return { kind: 'not_found' as const };
    const markRead = async () => {
      if (!markReadOnSave || article.isRead) return false;
      await tx.update(articles).set(readStateValues(true)).where(eq(articles.id, articleId));
      return true;
    };
    const [existing] = await tx.select().from(processingTasks).where(and(
      eq(processingTasks.articleId, articleId), eq(processingTasks.action, action),
    )).orderBy(processingTasks.createdAt, processingTasks.id).limit(1);
    if (existing) return { kind: 'task' as const, task: existing, reused: true, markedRead: await markRead() };
    if (!article.url || article.url.length > 4000 || !validOriginalUrl(article.url)) return { kind: 'invalid_url' as const };
    const now = new Date();
    const [task] = await tx.insert(processingTasks).values({ articleId, action, state: 'queued', createdAt: now,
      updatedAt: now, result: { originalUrl: article.url } }).returning();
    const jobId = await this.boss.send(KARAKEEP_QUEUE, { taskId: task!.id }, {
      db: fromDrizzle(tx, sql), retryLimit: 0, expireInSeconds: 120, heartbeatSeconds: 30,
    });
    if (!jobId) throw new Error('Karakeep job was not enqueued');
    const [saved] = await tx.update(processingTasks).set({ jobId }).where(eq(processingTasks.id, task!.id)).returning();
    return { kind: 'task' as const, task: saved!, reused: false, markedRead: await markRead() };
  }
}

type AuthPause = { paused: boolean };

/** A running claim is a dispatch intent; only a definitive auth rejection permits resumption. */
export async function runKarakeep(db: Database, client: KarakeepPort, taskId: string, signal?: AbortSignal, auth: AuthPause = { paused: false }): Promise<void> {
  if (auth.paused) {
    await db.update(processingTasks).set({ state: 'paused_auth', errorCode: 'karakeep_auth', updatedAt: new Date() })
      .where(and(eq(processingTasks.id, taskId), eq(processingTasks.action, action), eq(processingTasks.state, 'queued')));
    return;
  }
  const token = randomUUID();
  const now = new Date();
  const [claimed] = await db.update(processingTasks).set({ state: 'running', executionToken: token,
    attemptCount: sql`${processingTasks.attemptCount} + 1`, startedAt: now, updatedAt: now })
    .where(and(eq(processingTasks.id, taskId), eq(processingTasks.action, action), eq(processingTasks.state, 'queued'))).returning();
  if (!claimed) return;
  const originalUrl = claimed.result?.originalUrl;
  let outcome: Awaited<ReturnType<KarakeepPort['create']>> = { kind: 'uncertain' };
  try {
    if (typeof originalUrl === 'string' && validOriginalUrl(originalUrl)) outcome = await client.create(originalUrl, signal);
  } catch { /* Once claimed, every failure is conservatively uncertain. */ }
  if (outcome.kind === 'auth_error') auth.paused = true;
  const succeeded = (outcome.kind === 'created' || outcome.kind === 'existing') && typeof originalUrl === 'string' && outcome.bookmark.url === originalUrl;
  await db.update(processingTasks).set({ state: outcome.kind === 'auth_error' ? 'paused_auth' : succeeded ? 'succeeded' : 'needs_input', executionToken: null,
    updatedAt: new Date(), endedAt: outcome.kind === 'auth_error' ? null : new Date(), errorCode: outcome.kind === 'auth_error' ? 'karakeep_auth' : succeeded ? null : 'karakeep_uncertain',
    result: succeeded && (outcome.kind === 'created' || outcome.kind === 'existing') ? { originalUrl, outcome: outcome.kind, bookmarkId: outcome.bookmark.id } : outcome.kind === 'auth_error' ? { originalUrl } : { originalUrl, outcome: 'uncertain' },
  }).where(and(eq(processingTasks.id, taskId), eq(processingTasks.action, action), eq(processingTasks.state, 'running'), eq(processingTasks.executionToken, token)));
}

/** Recover only jobs no longer live. Running intents may already have reached Karakeep. */
export async function recoverKarakeep(db: Database, boss: PgBoss): Promise<void> {
  await db.transaction(async tx => {
    const rows = await tx.execute<{ id: string; state: string; job_id: string | null }>(sql`
      select id, state, job_id from processing_tasks where action = ${action} and state in ('queued', 'running') for update`);
    for (const task of rows.rows) {
      const jobs = task.job_id ? await tx.execute<{ state: string }>(sql`select state from pgboss.job where id = ${task.job_id} and name = ${KARAKEEP_QUEUE}`) : { rows: [] };
      if (jobs.rows.some(job => ['created', 'retry', 'active'].includes(job.state))) continue;
      if (task.state === 'running') {
        await tx.execute(sql`update processing_tasks set state = 'needs_input', execution_token = null, error_code = 'karakeep_uncertain', updated_at = now(), ended_at = now(), result = coalesce(result, '{}'::jsonb) || '{"outcome":"uncertain"}'::jsonb where id = ${task.id}`);
      } else {
        const jobId = await boss.send(KARAKEEP_QUEUE, { taskId: task.id }, { db: fromDrizzle(tx, sql), retryLimit: 0, expireInSeconds: 120, heartbeatSeconds: 30 });
        if (!jobId) throw new Error('Karakeep recovery job was not enqueued');
        await tx.execute(sql`update processing_tasks set job_id = ${jobId}, updated_at = now() where id = ${task.id}`);
      }
    }
  });
}

/** Only startup may resume definitive auth failures or jobs never dispatched during a pause. */
async function resumePausedAuth(db: Database, boss: PgBoss): Promise<void> {
  await db.transaction(async tx => {
    const rows = await tx.execute<{ id: string }>(sql`select id from processing_tasks where action = ${action} and state = 'paused_auth' for update`);
    for (const task of rows.rows) {
      const jobId = await boss.send(KARAKEEP_QUEUE, { taskId: task.id }, { db: fromDrizzle(tx, sql), retryLimit: 0, expireInSeconds: 120, heartbeatSeconds: 30 });
      if (!jobId) throw new Error('Karakeep auth recovery job was not enqueued');
      await tx.execute(sql`update processing_tasks set state = 'queued', job_id = ${jobId}, error_code = null, updated_at = now() where id = ${task.id}`);
    }
  });
}

/** Worker only: registers the dispatcher and resumes auth pauses. The web process only enqueues via KarakeepJobs. */
export async function startKarakeepWorker(db: Database, boss: PgBoss, client: KarakeepPort): Promise<void> {
  await recoverKarakeep(db, boss);
  await resumePausedAuth(db, boss);
  const auth: AuthPause = { paused: false };
  // Serialize dispatches even if the queue worker is configured to overlap callbacks.
  let previous: Promise<void> = Promise.resolve();
  await boss.work<{ taskId: string }>(KARAKEEP_QUEUE, { heartbeatRefreshSeconds: 15 }, async ([job]) => {
    if (!job) return;
    const before = previous;
    let release!: () => void;
    previous = new Promise<void>(resolve => { release = resolve; });
    await before;
    try { await runKarakeep(db, client, job.data.taskId, job.signal, auth); } finally { release(); }
  });
}
