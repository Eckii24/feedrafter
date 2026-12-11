import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { ContextStore } from '../../src/server/modules/enrichment/infra/context-store.js';
import { migrateDatabase } from '../../src/server/kernel/db/migrate.js';
import { processContextChunks, type ScoreContextTask } from '../../src/server/modules/enrichment/application/process-context-chunks.js';
import { runDirectScoreTask } from '../../src/server/modules/enrichment/application/run-direct-score-task.js';
import type { AiPort } from '../../src/server/kernel/ai/ai.js';
import { UsageAttemptError } from '../../src/server/kernel/ai/usage-service.js';
import { createUsageDatabase } from '../helpers/usage-database.js';

const countTokens = (text: string) => Buffer.byteLength(text);
const classifier = { model: { provider: 'fixture', model: 'classify' }, limits: { contextTokens: 600, outputTokens: 20, framingTokens: 10 }, countTokens };
const generator = { model: { provider: 'fixture', model: 'generate' }, limits: { contextTokens: 750, outputTokens: 20, framingTokens: 10 }, countTokens };

async function seed(db: Awaited<ReturnType<typeof createUsageDatabase>>): Promise<ScoreContextTask> {
  const context = (await db.pool.query("insert into import_contexts(instance,account) values ('recovery','account') returning id")).rows[0].id as string;
  const article = (await db.pool.query("insert into articles(context_id,freshrss_id,imported_at,content_revision,assignment_revision) values ($1,'article',now(),1,2) returning id", [context])).rows[0].id as string;
  const content = Array.from({ length: 180 }, (_, i) => `abc ${i} `).join(''), token = randomUUID(), score = randomUUID();
  await db.pool.query("insert into article_contents(article_id,revision,text,quality,captured_at) values ($1,1,$2,'usable',now())", [article, content]);
  const id = (await db.pool.query("insert into processing_tasks(article_id,action,score_target_id,generation,execution_token,state,created_at,updated_at) values ($1,'scores',$2,1,$3,'running',now(),now()) returning id", [article, score, token])).rows[0].id as string;
  return { owner: { taskId: id, executionToken: token, assignmentRevision: 2, catalogEpoch: 0 }, scoreId: score, prompt: 'relevance?', article: { id: article, contentRevision: 1, title: 'title', content, category: 'excluded', tagWeights: [], sourceWeight: null, categoryWeight: null }, fields: { includeTitle: true, includeContent: true, includeCategory: false, includeTagWeights: false, includeSourceWeight: false, includeCategoryWeight: false }, generation: 1, classifier, generator, signal: new AbortController().signal };
}
function fake() {
  return { classify: vi.fn<AiPort['classify']>(), generate: vi.fn<AiPort['generate']>(), createRestrictedSession: vi.fn<AiPort['createRestrictedSession']>() };
}


describe('score routing and recovery', () => {
  it('fences direct scoring before checking an old plan or dispatching', async () => {
    const db = await createUsageDatabase();
    try {
      await migrateDatabase(db.pool);
      const task = await seed(db), store = new ContextStore(db.db), ai = fake();
      const direct = { ...task, classifier: { ...classifier, limits: { ...classifier.limits, contextTokens: 100000 } } };
      ai.classify.mockResolvedValue({ kind: 'paused_auth' });
      for (const stale of [
        { ...direct, owner: { ...direct.owner, executionToken: randomUUID() } },
        { ...direct, owner: { ...direct.owner, assignmentRevision: 3 } },
        { ...direct, scoreId: randomUUID() },
        { ...direct, article: { ...direct.article, content: direct.article.content + 'x' } },
        { ...direct, generation: 2 },
      ]) {
        await expect(processContextChunks(stale, ai, store)).rejects.toThrow(/stale/);
        expect(ai.classify).not.toHaveBeenCalled();
      }
      expect(await processContextChunks(direct, ai, store)).toEqual({ kind: 'paused_auth' });
      expect(ai.classify).toHaveBeenCalledOnce();
      await db.pool.query('insert into context_plans(id,task_id,article_id,content_revision,assignment_revision,generation,task_kind) values ($1,$2,$3,1,2,1,$4)', ['a'.repeat(64), task.owner.taskId, task.article.id, 'scores']);
      ai.classify.mockClear();
      await expect(processContextChunks({ ...direct, owner: { ...direct.owner, executionToken: randomUUID() } }, ai, store)).rejects.toThrow(/stale/);
      expect(ai.classify).not.toHaveBeenCalled();
      const tasks = { updateOwnedTask: vi.fn().mockResolvedValue({}) }, scores = { publishCandidate: vi.fn() };
      expect(await runDirectScoreTask(direct, { ai, context: store, tasks, scores })).toEqual({ kind: 'needs_input' });
      expect(tasks.updateOwnedTask).toHaveBeenCalledWith(task.owner.taskId, task.owner.executionToken, expect.objectContaining({ state: 'needs_input', errorCode: 'incompatible_context_plan' }));
      expect(ai.classify).not.toHaveBeenCalled(); expect(ai.generate).not.toHaveBeenCalled(); expect(scores.publishCandidate).not.toHaveBeenCalled();
      expect((await db.pool.query('select count(*)::int n from context_plans')).rows[0].n).toBe(1);
    } finally { await db.dispose(); }
  }, 30000);


  it('rates oversized content with one direct generator call, without truncation or touching an old plan', async () => {
    const db = await createUsageDatabase();
    try {
      await migrateDatabase(db.pool);
      const task = await seed(db), store = new ContextStore(db.db), ai = fake();
      const oldId = 'a'.repeat(64), state = { version: 1, completedChunkIds: ['old-chunk'], reductionLevels: [] };
      await db.pool.query('insert into context_plans(id,task_id,article_id,content_revision,assignment_revision,generation,task_kind) values ($1,$2,$3,1,2,1,$4)', [oldId, task.owner.taskId, task.article.id, 'scores']);
      await db.pool.query('insert into context_checkpoints(plan_id,state,updated_at) values ($1,$2,now())', [oldId, JSON.stringify(state)]);
      const large = { ...task, generator: { ...generator, limits: { ...generator.limits, contextTokens: 100000 } } };
      ai.generate.mockResolvedValue({ kind: 'completed', value: { text: '{"level":3}', usage: null } });
      const result = await processContextChunks(large, ai, store);
      expect(result).toMatchObject({ kind: 'completed', value: { value: 75, basis: { condensed: false, limited: false, model: 'fixture/generate' }, coverage: { complete: true, length: task.article.content.length } } });
      expect(ai.classify).not.toHaveBeenCalled();
      expect(ai.generate).toHaveBeenCalledOnce();
      const [request, scope] = ai.generate.mock.calls[0]!;
      expect(request.role).toBe('context_reduction');
      expect(JSON.parse(request.user).content).toBe(task.article.content);
      expect(request.system).toContain('relevance?');
      expect(scope).toMatchObject({ bucket: 'automatic', taskId: task.owner.taskId });
      expect((await db.pool.query('select plan_id,state from context_checkpoints')).rows).toEqual([{ plan_id: oldId, state }]);
    } finally { await db.dispose(); }
  }, 30000);

  it('routes a provider context refusal from the classifier to the generator once', async () => {
    const db = await createUsageDatabase();
    try {
      await migrateDatabase(db.pool);
      const task = await seed(db), store = new ContextStore(db.db), ai = fake();
      const direct = { ...task, classifier: { ...classifier, limits: { ...classifier.limits, contextTokens: 100000 } }, generator: { ...generator, limits: { ...generator.limits, contextTokens: 100000 } } };
      ai.classify.mockRejectedValue(new UsageAttemptError(randomUUID(), 'context_limit'));
      ai.generate.mockResolvedValue({ kind: 'completed', value: { text: '{"level":1}', usage: null } });
      expect(await processContextChunks(direct, ai, store)).toMatchObject({ kind: 'completed', value: { value: 25, basis: { model: 'fixture/generate' } } });
      expect(ai.classify).toHaveBeenCalledOnce(); expect(ai.generate).toHaveBeenCalledOnce();
    } finally { await db.dispose(); }
  }, 30000);

  it.each([
    ['provider refusal', 'refusal'], ['local estimate', 'estimate'],
  ])('keeps the text and needs input when the generator cannot take it either (%s)', async (_label, mode) => {
    const db = await createUsageDatabase();
    try {
      await migrateDatabase(db.pool);
      const task = await seed(db), store = new ContextStore(db.db), ai = fake();
      const input = mode === 'estimate' ? task : { ...task, generator: { ...generator, limits: { ...generator.limits, contextTokens: 100000 } } };
      ai.generate.mockRejectedValue(new UsageAttemptError(randomUUID(), 'context_limit'));
      const tasks = { updateOwnedTask: vi.fn().mockResolvedValue({}) }, scores = { publishCandidate: vi.fn() };
      expect(await runDirectScoreTask(input, { ai, context: store, tasks, scores })).toEqual({ kind: 'needs_input' });
      expect(tasks.updateOwnedTask).toHaveBeenCalledWith(task.owner.taskId, task.owner.executionToken, expect.objectContaining({ state: 'needs_input', errorCode: 'context_too_large' }));
      expect(ai.generate).toHaveBeenCalledTimes(mode === 'estimate' ? 0 : 1);
      expect(scores.publishCandidate).not.toHaveBeenCalled();
      expect((await db.pool.query('select text from article_contents')).rows[0].text).toBe(task.article.content);
    } finally { await db.dispose(); }
  }, 30000);

  it.each(['{"level":5}', '{"level":2,"why":"x"}', 'level 2', '```json\n{"level":2}\n```', '{"level":2.5}'])('fails closed on an invalid generator answer %j', async text => {
    const db = await createUsageDatabase();
    try {
      await migrateDatabase(db.pool);
      const task = await seed(db), store = new ContextStore(db.db), ai = fake();
      const large = { ...task, generator: { ...generator, limits: { ...generator.limits, contextTokens: 100000 } } };
      ai.generate.mockResolvedValue({ kind: 'completed', value: { text, usage: null } });
      const tasks = { updateOwnedTask: vi.fn().mockResolvedValue({}) }, scores = { publishCandidate: vi.fn() };
      expect(await runDirectScoreTask(large, { ai, context: store, tasks, scores })).toEqual({ kind: 'failed' });
      expect(tasks.updateOwnedTask).toHaveBeenCalledWith(task.owner.taskId, task.owner.executionToken, expect.objectContaining({ state: 'failed', errorCode: 'invalid_score_answer' }));
      expect(ai.generate).toHaveBeenCalledOnce(); expect(scores.publishCandidate).not.toHaveBeenCalled();
    } finally { await db.dispose(); }
  }, 30000);

  it('waits instead of failing when the provider rate-limits', async () => {
    const db = await createUsageDatabase();
    try {
      await migrateDatabase(db.pool);
      const task = await seed(db), store = new ContextStore(db.db), ai = fake();
      const direct = { ...task, classifier: { ...classifier, limits: { ...classifier.limits, contextTokens: 100000 } } };
      ai.classify.mockRejectedValue(new UsageAttemptError(randomUUID(), 'rate_limited'));
      const tasks = { updateOwnedTask: vi.fn().mockResolvedValue({}) }, scores = { publishCandidate: vi.fn() };
      expect(await runDirectScoreTask(direct, { ai, context: store, tasks, scores })).toEqual({ kind: 'paused_budget' });
      expect(tasks.updateOwnedTask).toHaveBeenCalledWith(task.owner.taskId, task.owner.executionToken, expect.objectContaining({ state: 'paused_budget', errorCode: 'provider_rate_limited' }));
      expect(ai.generate).not.toHaveBeenCalled();
    } finally { await db.dispose(); }
  }, 30000);
});
