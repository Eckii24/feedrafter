import { randomUUID } from 'node:crypto';
import { and, eq, inArray, sql } from 'drizzle-orm';
import type { PgBoss } from 'pg-boss';
import type pg from 'pg';
import { ContentStore, prepareArticle, QualityClassifierPause, type ArticleQualityClassifier } from '../../content/index.js';
import type { Database } from '../../../kernel/db/client.js';
import { processingTasks } from '../../../kernel/db/schema/index.js';
import type { PublicWeb } from '../../../kernel/net/public-web.js';
import { ArticleJobs } from './article-jobs.js';

// FreshRSS import and manual URL intake queue a prepare task (marker automaticImport).
// Both use this worker's normal preparation and inference admission.

/** Call only under exclusive ownership, after queue preflight and before starting the worker. */
export async function recoverInterruptedAutomaticImports(db: Database): Promise<number> {
  const rows = await db.execute(sql`update processing_tasks set state='failed', error_code='interrupted', updated_at=now(), ended_at=now()
    where action='prepare' and state='running' and (result = '{"automaticImport":{"version":1}}'::jsonb
      or result is null or result = '{}'::jsonb or result->'explicitPreparation'->>'version' = '1' or result->'explicitPreparationRetry'->>'version' = '1') returning id`);
  const missing = await db.execute(sql`update processing_tasks t set error_code='admission_interrupted', updated_at=now()
    where t.action='prepare' and t.state='succeeded' and t.error_code is null
    and (t.result->'automaticImport' = '{"version":1}'::jsonb or t.result ? 'preparationReceipt')
    and not exists(select 1 from processing_tasks c where c.article_id=t.article_id and c.action='category') returning id`);
  return rows.rows.length + missing.rows.length;
}

/** Retry only the transactional handoff from already published manual content, never preparation. */
export async function recoverManualPreparationHandoffs(db: Database, boss: PgBoss) {
  const prepared = await db.execute<{ id: string; article_id: string }>(sql`
    select p.id, p.article_id from processing_tasks p
    join articles a on a.id = p.article_id join import_contexts i on i.id = a.context_id
    where i.kind = 'manual' and p.action = 'prepare' and p.state = 'succeeded' and p.result ? 'preparationReceipt'
      and (p.error_code is null or p.error_code in ('publication_unknown', 'admission_unknown', 'admission_interrupted'))
      and not exists (select 1 from processing_tasks c where c.article_id = p.article_id and c.action = 'category')
  `);
  const jobs = new ArticleJobs(db, boss);
  for (const task of prepared.rows) {
    const admission = await jobs.admitFirstPreparedArticle(task.article_id, task.id, new Date());
    await db.update(processingTasks).set({ errorCode: admission.kind === 'admitted' ? null : 'admission_' + admission.kind, updatedAt: new Date() })
      .where(and(eq(processingTasks.id, task.id), eq(processingTasks.state, 'succeeded')));
  }
}

type AutomaticDependencies = { db: Database; pool: pg.Pool; boss: PgBoss; web: PublicWeb; classifier: ArticleQualityClassifier };

/** Caller must have completed the local inference queue preflight and own the database exclusively. */
export async function startAutomaticImportProcessing(deps: AutomaticDependencies): Promise<{ close(): Promise<void> }> {
  await recoverManualPreparationHandoffs(deps.db, deps.boss);
  const interruptedCount = await recoverInterruptedAutomaticImports(deps.db);
  if (interruptedCount) console.error(`Automatic processing: ${interruptedCount} interrupted task(s); inspect persisted tasks`);
  const controller = new AbortController();
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  let active: Promise<void> | undefined;
  const tick = () => {
    if (stopped) return;
    active = (async () => {
      try { while (!stopped && await processAutomaticImportsOnce(deps, controller.signal)) { /* drain serially */ } }
      catch { if (!stopped) console.error('Automatic import processing failed; inspect persisted tasks'); }
      finally { if (!stopped) { timer = setTimeout(tick, 5000); timer.unref(); } }
    })();
  };
  tick();
  return { async close() { stopped = true; if (timer) clearTimeout(timer); controller.abort(); await active; } };
}

export async function processAutomaticImportsOnce(deps: AutomaticDependencies, signal?: AbortSignal): Promise<boolean> {
  signal?.throwIfAborted();
  const token = randomUUID();
  const claimed = await deps.db.transaction(async tx => {
    // Serialize claim decisions across callers; a running automatic preparation
    // owns the single slot until it is durably settled or startup recovery runs.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended('feedrafter-automatic-prepare', 18420))`);
    const running = await tx.execute(sql`select id from processing_tasks where action='prepare' and state='running'
      and result = '{"automaticImport":{"version":1}}'::jsonb limit 1`);
    if (running.rows.length) return null;
    // Failed requests may already have reached the provider. Never retry them;
    // limit subsequent fresh probes to one per cooldown while the outage persists.
    // Content is kept when the quality provider fails (state succeeded), but the outage still counts.
    const recentFailure = await tx.execute(sql`select id from processing_tasks where action='prepare' and state in ('failed','succeeded')
      and error_code='quality_provider_failed' and result->'automaticImport' = '{"version":1}'::jsonb
      and updated_at > now() - interval '5 minutes' limit 1`);
    if (recentFailure.rows.length) return null;
    // A capacity pause gates the entire automatic backlog. Probe only one paused
    // item every five minutes, instead of fetching and failing the whole burst.
    const paused = await tx.execute<{ id: string; due: boolean }>(sql`select id, updated_at <= now() - interval '5 minutes' as due
      from processing_tasks where action='prepare' and state in ('paused_budget','paused_auth','needs_input')
      and result = '{"automaticImport":{"version":1}}'::jsonb order by updated_at, id limit 1`);
    if (paused.rows[0] && !paused.rows[0].due) return null;
    const pausedId = paused.rows[0]?.id ?? null;
    const result = await tx.execute<{ id: string; article_id: string; url: string | null; kind: string; content_revision: number }>(sql`
      select t.id, a.id as article_id, a.url, a.kind, a.content_revision from processing_tasks t
      join articles a on a.id=t.article_id where t.action='prepare'
      and ((${pausedId}::uuid is null and t.state='queued') or (t.id=${pausedId}::uuid and t.state in ('paused_budget','paused_auth','needs_input')))
      and t.result = '{"automaticImport":{"version":1}}'::jsonb
      -- A manual article waits until its page title and source are set: both are part of every later step's input.
      and not exists (select 1 from import_contexts mc where mc.id = a.context_id and mc.kind = 'manual' and not exists (select 1 from manual_page_metadata pm where pm.article_id = a.id))
      order by t.created_at, t.id limit 1 for update of a, t skip locked`);
    const row = result.rows[0];
    if (!row) return null;
    if (!['article', 'video'].includes(row.kind) || !row.url) {
      await tx.update(processingTasks).set({ state: 'failed', errorCode: 'processing_ineligible', updatedAt: new Date(), endedAt: new Date() }).where(eq(processingTasks.id, row.id));
      return { ...row, conflict: true };
    }
    const conflicting = await tx.execute(sql`select id from processing_tasks where article_id=${row.article_id} and id<>${row.id}
      and action in ('prepare','category','tags','scores') limit 1`);
    if (row.content_revision !== 0 || conflicting.rows.length) {
      await tx.update(processingTasks).set({ state: 'failed', errorCode: 'processing_conflict', updatedAt: new Date(), endedAt: new Date() }).where(eq(processingTasks.id, row.id));
      return { ...row, conflict: true };
    }
    const [claimed] = await tx.update(processingTasks).set({ state: 'running', executionToken: token, attemptCount: sql`${processingTasks.attemptCount} + 1`, errorCode: null, startedAt: new Date(), updatedAt: new Date() })
      .where(and(eq(processingTasks.id, row.id), inArray(processingTasks.state, ['queued', 'paused_budget', 'paused_auth', 'needs_input']))).returning({ id: processingTasks.id });
    return claimed ? { ...row, url: row.url } : null;
  });
  if (!claimed) return false;
  if ('conflict' in claimed) return true;
  let prepared: Awaited<ReturnType<typeof prepareArticle>>;
  try {
    const content = new ContentStore(deps.db);
    prepared = await prepareArticle({ web: deps.web, classifier: deps.classifier, content, feed: content }, {
      context: { articleId: claimed.article_id, taskId: claimed.id, action: 'prepare', generation: 1, executionToken: token, expectedContentRevision: claimed.content_revision },
      originalUrl: claimed.url, allowPreDispatchPause: true, ...(signal ? { signal } : {}),
    });
  } catch (error) {
    if (!(error instanceof QualityClassifierPause)) {
      // Publication may have committed. Fence by execution token and never re-run
      // the model; preserve a committed success while flagging missing handoff.
      await deps.db.update(processingTasks).set({
        state: sql`case when ${processingTasks.state} = 'running' then 'failed' else ${processingTasks.state} end`,
        errorCode: 'publication_unknown', updatedAt: new Date(), endedAt: new Date(),
      }).where(and(eq(processingTasks.id, claimed.id), eq(processingTasks.executionToken, token), inArray(processingTasks.state, ['running', 'succeeded'])));
      throw error;
    }
    await deps.db.update(processingTasks).set({ state: error.kind === 'paused_configuration' ? 'needs_input' : error.kind,
      errorCode: error.reason, executionToken: null, updatedAt: new Date() })
      .where(and(eq(processingTasks.id, claimed.id), eq(processingTasks.state, 'running'), eq(processingTasks.executionToken, token)));
    return false;
  }
  if (prepared.status === 'stale') {
    const at = new Date();
    await deps.db.update(processingTasks).set({ state: 'superseded', errorCode: 'stale_basis', updatedAt: at, endedAt: at })
      .where(and(eq(processingTasks.id, claimed.id), eq(processingTasks.articleId, claimed.article_id), eq(processingTasks.action, 'prepare'), eq(processingTasks.state, 'running'), eq(processingTasks.executionToken, token)));
  }
  if (prepared.status === 'succeeded') {
    try {
      const admission = await new ArticleJobs(deps.db, deps.boss).admitFirstPreparedArticle(claimed.article_id, claimed.id, new Date());
      const errorCode = admission.kind !== 'admitted' ? 'admission_' + admission.kind : prepared.qualityProviderFailed ? 'quality_provider_failed' : null;
      if (errorCode) await deps.db.update(processingTasks).set({ errorCode, updatedAt: new Date() })
        .where(and(eq(processingTasks.id, claimed.id), eq(processingTasks.state, 'succeeded'), eq(processingTasks.executionToken, token)));
    } catch (error) {
      // The task/queue transaction may have committed despite an ambiguous error; do not retry it.
      await deps.db.update(processingTasks).set({ errorCode: 'admission_unknown', updatedAt: new Date() })
        .where(and(eq(processingTasks.id, claimed.id), eq(processingTasks.state, 'succeeded'), eq(processingTasks.executionToken, token)));
      throw error;
    }
  }
  return true;
}
