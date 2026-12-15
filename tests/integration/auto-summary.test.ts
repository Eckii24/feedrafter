import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { createUsageDatabase } from '../helpers/usage-database.js';
import { linkedScoreFixture } from '../helpers/linked-score-fixture.js';
import { migrateDatabase } from '../../src/server/kernel/db/migrate.js';
import { CatalogStore } from '../../src/server/modules/catalog/infra/catalog-store.js';
import { ScoreStore } from '../../src/server/modules/enrichment/infra/score-store.js';
import { ScoreTaskInputStore } from '../../src/server/modules/enrichment/infra/score-task-input-store.js';
import { SummaryJobs, SummaryRequests } from '../../src/server/modules/summaries/infra/summary-jobs.js';
import { runStoredScoreTask } from '../../src/server/modules/enrichment/application/run-stored-score-task.js';
import type { AiPort } from '../../src/server/kernel/ai/ai.js';
import type { ScoreDefinitionInput } from '../../src/shared/scores.js';

let db: Awaited<ReturnType<typeof createUsageDatabase>>;
let context: string;
const at = new Date('2026-01-02T03:04:05Z');
const classifier = { model: { provider: 'fake', model: 'classifier' }, limits: { contextTokens: 10000, outputTokens: 100, framingTokens: 1 }, countTokens: () => 1 };
const summaryGenerator = { kind: 'unverified' as const, model: { provider: 'openai-codex', model: 'gpt-6-luna' }, limits: { contextTokens: 40000, outputTokens: 4096, framingTokens: 1024, maxRequestBytes: 30000 } };
const models = { classifier, generator: { ...classifier, model: { provider: 'fake', model: 'generator' } } };
const definition = (name: string, autoSummaryMinScore: number | null): ScoreDefinitionInput => ({ name, description: 'Description', prompt: 'Rate it', active: true, includeTitle: true, includeContent: true, includeCategory: false, includeTagWeights: false, includeSourceWeight: false, includeCategoryWeight: false, autoSummaryMinScore });

beforeAll(async () => {
  db = await createUsageDatabase();
  await migrateDatabase(db.pool);
  context = (await db.pool.query("insert into import_contexts(instance,account) values ('auto-summary','test') returning id")).rows[0].id;
  await db.pool.query("update model_roles set provider='fake', model=case role when 'scores' then 'classifier' else 'generator' end where role in ('scores','context_reduction')");
  // These cases are about the threshold of each score; the total (Gesamtwert) has its own test at the end.
  await db.pool.query("update score_definitions set auto_summary_min_score = null where kind = 'composite'");
}, 30000);
afterAll(async () => { if (db) await db.dispose(); });
beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => undefined); });
afterEach(() => { vi.restoreAllMocks(); });

const create = async (name: string, threshold: number | null) => (await new CatalogStore(db.db).createScoreDefinition(definition(name, threshold))).id;
const summaryTasks = async (article: string) => (await db.pool.query("select generation, state, error_code from processing_tasks where article_id=$1 and action='summary' order by generation", [article])).rows as { generation: number; state: string; error_code: string | null }[];
const summaryOrigins = async (article: string) => (await db.pool.query("select result from processing_tasks where article_id=$1 and action='summary' order by generation", [article])).rows.map(row => row.result as unknown);
const queuedSummary = async (article: string) => (await db.pool.query("select id from processing_tasks where article_id=$1 and action='summary' and state='queued'", [article])).rows[0]?.id as string;
/** Runs the worker side for one queued summary task with a fake provider; returns the scope the generation was admitted with. */
async function executeSummary(taskId: string, outcome: Awaited<ReturnType<AiPort['generate']>> = { kind: 'completed', value: { text: 'Summary text.', usage: null } }) {
  const generate = vi.fn<AiPort['generate']>().mockResolvedValue(outcome);
  const state = await new SummaryJobs(db.db, { generate }, () => summaryGenerator).execute(taskId);
  return { state, buckets: generate.mock.calls.map(([, scope]) => scope.bucket) };
}
const storedScore = async (article: string, score: string) => (await db.pool.query('select value from article_scores where article_id=$1 and score_id=$2', [article, score])).rows.map(row => row.value as number);

/** Runs one stored score task on a fresh article. A model level of n stores 25 * n. */
async function scored(scoreId: string, level: number, options: { scores?: Pick<ScoreStore, 'publishCandidate'>; before?: (article: string) => Promise<void> } = {}) {
  const f = await linkedScoreFixture(db, context, scoreId, at);
  await options.before?.(f.article);
  return { f, result: await run(f, level, options.scores) };
}
async function run(f: Awaited<ReturnType<typeof linkedScoreFixture>>, level: number, scores: Pick<ScoreStore, 'publishCandidate'> = new ScoreStore(db.db, new SummaryRequests(db.db))) {
  const classify = vi.fn<AiPort['classify']>().mockResolvedValue({ kind: 'completed', value: { answers: { score: { type: 'score', score: level, confidence: 1, criteria: [] } }, usage: null } });
  return runStoredScoreTask(f.score.id, { ai: { classify, generate: vi.fn(), createRestrictedSession: vi.fn() }, inputs: new ScoreTaskInputStore(db.pool), scores, tasks: f.tasks, models, signal: new AbortController().signal, now: () => at });
}

it('queues one summary when a result reaches the threshold, including exactly at it', async () => {
  const score = await create('At threshold', 75);
  const { f, result } = await scored(score, 3);
  expect(result).toEqual({ kind: 'published' });
  expect(await storedScore(f.article, score)).toEqual([75]);
  expect(await summaryTasks(f.article)).toEqual([{ generation: 1, state: 'queued', error_code: null }]);
  expect(await summaryOrigins(f.article)).toEqual([{ origin: 'automatic' }]);
  const above = await scored(await create('Above threshold', 60), 4);
  expect(await storedScore(above.f.article, above.f.score.scoreTargetId!)).toEqual([100]);
  expect(await summaryTasks(above.f.article)).toHaveLength(1);
});

it('queues nothing below the threshold, without a threshold, or where summaries cannot run', async () => {
  const below = await scored(await create('Below', 75), 2);
  expect(below.result).toEqual({ kind: 'published' });
  expect(await summaryTasks(below.f.article)).toEqual([]);
  const off = await scored(await create('Off', null), 4);
  expect(off.result).toEqual({ kind: 'published' });
  expect(await summaryTasks(off.f.article)).toEqual([]);
  // A worker without a summary worker passes no requester; the threshold is then ignored.
  const none = await scored(await create('No summaries', 0), 4, { scores: new ScoreStore(db.db) });
  expect(none.result).toEqual({ kind: 'published' });
  expect(await summaryTasks(none.f.article)).toEqual([]);
});

it('does not summarize an article that already has a saved summary', async () => {
  const { f, result } = await scored(await create('Has summary', 10), 4, {
    before: async article => { await db.pool.query("insert into article_summaries(article_id,text,content_revision,completed_at) values ($1,'Saved summary',1,now())", [article]); },
  });
  expect(result).toEqual({ kind: 'published' });
  expect(await summaryTasks(f.article)).toEqual([]);
  expect((await db.pool.query('select text from article_summaries where article_id=$1', [f.article])).rows).toEqual([{ text: 'Saved summary' }]);
});

it('adds no second summary task for a later result or for concurrent results of the same article', async () => {
  const first = await create('First', 50);
  const second = await create('Second', 50);
  const third = await create('Third', 50);
  const f = await linkedScoreFixture(db, context, first, at);
  // Additional score tasks for the same article, chained like the first one.
  const sibling = async (scoreId: string) => {
    const task = await f.tasks.createTask({ articleId: f.article, action: 'scores', generation: 1, scoreTargetId: scoreId, prerequisiteId: f.tag.id, createdAt: at, updatedAt: at });
    await db.pool.query('update processing_tasks set result=(select result from processing_tasks where id=$2) where id=$1', [task.id, f.score.id]);
    return { ...f, score: task };
  };
  const [a, b] = [await sibling(second), await sibling(third)];
  expect(await Promise.all([run(f, 3), run(a, 3), run(b, 3)])).toEqual([{ kind: 'published' }, { kind: 'published' }, { kind: 'published' }]);
  expect(await summaryTasks(f.article)).toEqual([{ generation: 1, state: 'queued', error_code: null }]);
  // A recalculation of the same score later finds the queued task and leaves it alone.
  const again = await f.tasks.createTask({ articleId: f.article, action: 'scores', generation: 2, scoreTargetId: first, prerequisiteId: f.tag.id, createdAt: at, updatedAt: at });
  await db.pool.query('update processing_tasks set result=(select result from processing_tasks where id=$2) where id=$1', [again.id, f.score.id]);
  expect(await run({ ...f, score: again }, 4)).toEqual({ kind: 'published' });
  expect(await storedScore(f.article, first)).toEqual([100]);
  expect(await summaryTasks(f.article)).toHaveLength(1);
});

it('never confirms a retry after an uncertain attempt, but requests again after an ordinary failure', async () => {
  const uncertain = await scored(await create('Uncertain', 10), 3, {
    before: async article => { await db.pool.query("insert into processing_tasks(article_id,action,generation,state,error_code,created_at,updated_at) values ($1,'summary',1,'failed','dispatch_uncertain',now(),now())", [article]); },
  });
  expect(uncertain.result).toEqual({ kind: 'published' });
  expect(await storedScore(uncertain.f.article, uncertain.f.score.scoreTargetId!)).toEqual([75]);
  expect(await summaryTasks(uncertain.f.article)).toEqual([{ generation: 1, state: 'failed', error_code: 'dispatch_uncertain' }]);
  const ordinary = await scored(await create('Ordinary', 10), 3, {
    before: async article => { await db.pool.query("insert into processing_tasks(article_id,action,generation,state,error_code,created_at,updated_at) values ($1,'summary',1,'failed','provider_failure',now(),now())", [article]); },
  });
  expect(await summaryTasks(ordinary.f.article)).toEqual([{ generation: 1, state: 'failed', error_code: 'provider_failure' }, { generation: 2, state: 'queued', error_code: null }]);
});

it('executes an automatic summary in the automatic bucket and a manual one in the interactive bucket', async () => {
  const auto = await scored(await create('Auto bucket', 10), 4);
  expect(await executeSummary(await queuedSummary(auto.f.article))).toEqual({ state: 'succeeded', buckets: ['automatic'] });
  expect((await db.pool.query('select text from article_summaries where article_id=$1', [auto.f.article])).rows).toEqual([{ text: 'Summary text.' }]);
  // Manual requests carry no origin and stay interactive, also for an article that scored above a threshold.
  const manual = await scored(await create('Manual bucket', null), 4);
  const requests = new SummaryRequests(db.db);
  const started = await requests.request(manual.f.article);
  expect(started).toMatchObject({ kind: 'started' });
  expect(await summaryOrigins(manual.f.article)).toEqual([null]);
  expect(await executeSummary(await queuedSummary(manual.f.article))).toEqual({ state: 'succeeded', buckets: ['interactive'] });
});

it('lets a budget-paused automatic summary be requested again, automatically or by a person, without confirmation', async () => {
  const requests = new SummaryRequests(db.db);
  const paused = await scored(await create('Paused', 10), 4);
  expect(await executeSummary(await queuedSummary(paused.f.article), { kind: 'paused_budget', reason: 'daily_limit' })).toEqual({ state: 'daily_limit', buckets: ['automatic'] });
  expect(await summaryTasks(paused.f.article)).toEqual([{ generation: 1, state: 'failed', error_code: 'daily_limit' }]);
  // A later automatic request queues a new attempt in the automatic bucket again.
  expect(await requests.request(paused.f.article, { onlyIfNoSummary: true, automatic: true })).toMatchObject({ kind: 'started' });
  expect(await summaryOrigins(paused.f.article)).toEqual([{ origin: 'automatic' }, { origin: 'automatic' }]);
  expect(await executeSummary(await queuedSummary(paused.f.article), { kind: 'paused_budget', reason: 'concurrency_limit' })).toMatchObject({ buckets: ['automatic'] });
  // A person asking afterwards needs no confirmation and runs interactive.
  expect(await requests.request(paused.f.article)).toMatchObject({ kind: 'started' });
  expect(await summaryOrigins(paused.f.article)).toEqual([{ origin: 'automatic' }, { origin: 'automatic' }, null]);
  expect(await executeSummary(await queuedSummary(paused.f.article))).toEqual({ state: 'succeeded', buckets: ['interactive'] });
});

it('turns a queued automatic summary into an interactive one when a person asks for it', async () => {
  const requests = new SummaryRequests(db.db);
  const queued = await scored(await create('Takeover', 10), 4);
  const taskId = await queuedSummary(queued.f.article);
  expect(await requests.request(queued.f.article)).toEqual({ kind: 'already_running', taskId });
  expect(await summaryOrigins(queued.f.article)).toEqual([null]);
  expect(await executeSummary(taskId)).toEqual({ state: 'succeeded', buckets: ['interactive'] });
  // An automatic request never changes an active request's origin.
  const other = await scored(await create('No takeover', 10), 4);
  expect(await requests.request(other.f.article, { onlyIfNoSummary: true, automatic: true })).toMatchObject({ kind: 'already_running' });
  expect(await summaryOrigins(other.f.article)).toEqual([{ origin: 'automatic' }]);
});

it('keeps the score when the summary request fails', async () => {
  const request = vi.fn().mockRejectedValue(new Error('database unavailable'));
  const { f, result } = await scored(await create('Request fails', 10), 4, { scores: new ScoreStore(db.db, { request }) });
  expect(result).toEqual({ kind: 'published' });
  expect(request).toHaveBeenCalledExactlyOnceWith(f.article, { onlyIfNoSummary: true, automatic: true });
  expect(await storedScore(f.article, f.score.scoreTargetId!)).toEqual([100]);
  expect((await db.pool.query('select state from processing_tasks where id=$1', [f.score.id])).rows).toEqual([{ state: 'succeeded' }]);
  expect(await summaryTasks(f.article)).toEqual([]);
});

it('triggers nothing for a deleted definition and does not backfill when a threshold is set or changed', async () => {
  const catalog = new CatalogStore(db.db);
  const deleted = await create('Deleted', 10);
  const gone = await linkedScoreFixture(db, context, deleted, at);
  await catalog.deleteScoreDefinition(deleted, at);
  expect((await run(gone, 4)).kind).not.toBe('published');
  expect(await storedScore(gone.article, deleted)).toEqual([]);
  expect(await summaryTasks(gone.article)).toEqual([]);
  // Existing scores stay as they are: setting or lowering a threshold queues no summary by itself.
  const late = await create('Late threshold', null);
  const old = await scored(late, 4);
  expect(old.result).toEqual({ kind: 'published' });
  await catalog.updateScoreDefinition(late, { autoSummaryMinScore: 50 });
  await catalog.updateScoreDefinition(late, { autoSummaryMinScore: 0 });
  expect(await summaryTasks(old.f.article)).toEqual([]);
  // A result calculated after the threshold was set does count.
  const fresh = await scored(late, 1);
  expect(await summaryTasks(fresh.f.article)).toEqual([{ generation: 1, state: 'queued', error_code: null }]);
});

it('a final total at its threshold asks for a summary when a score is saved; a provisional one does not', async () => {
  await db.pool.query("update score_definitions set auto_summary_min_score = 90 where kind = 'composite'");
  try {
    // The fresh article has only this score, so the total equals it.
    const high = await scored(await create('Total high', null), 4);
    expect(await summaryTasks(high.f.article)).toEqual([{ generation: 1, state: 'queued', error_code: null }]);
    expect(await summaryOrigins(high.f.article)).toEqual([{ origin: 'automatic' }]);
    const low = await scored(await create('Total low', null), 3);
    expect(await summaryTasks(low.f.article)).toEqual([]);
    // Another weighted score still running keeps the total provisional: no summary yet.
    const other = await create('Still running', null);
    const pending = await scored(await create('Total pending', null), 4, { before: async article => {
      await db.pool.query("insert into processing_tasks (article_id, action, score_target_id, generation, state, created_at, updated_at) values ($1, 'scores', $2, 1, 'queued', now(), now())", [article, other]);
    } });
    expect(pending.result).toEqual({ kind: 'published' });
    expect(await summaryTasks(pending.f.article)).toEqual([]);
  } finally { await db.pool.query("update score_definitions set auto_summary_min_score = null where kind = 'composite'"); }
});
