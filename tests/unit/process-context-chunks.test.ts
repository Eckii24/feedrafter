import { describe, expect, it, vi } from 'vitest';
import { prepareContext } from '../../src/server/modules/enrichment/application/prepare-context.js';
import { processContextChunks, type ScoreContextTask } from '../../src/server/modules/enrichment/application/process-context-chunks.js';
import { UsageAttemptError } from '../../src/server/kernel/ai/usage-service.js';
import type { AiPort, ClassificationRequest } from '../../src/server/kernel/ai/ai.js';
import type { ScoreHandoff } from '../../src/server/modules/enrichment/infra/score-handoff.js';

const count = (s: string) => Buffer.byteLength(s, 'utf8');
const model = { model: { provider: 'fixture', model: 'test' }, limits: { contextTokens: 2000, outputTokens: 20, framingTokens: 10 }, countTokens: count };
const task = (): ScoreContextTask => ({ owner: { taskId: 'task', executionToken: 'token', assignmentRevision: 2, catalogEpoch: 7 }, scoreId: 'score-1', prompt: 'Score relevance', article: { id: 'article', contentRevision: 1, title: 'Title', content: 'secret content '.repeat(1000), category: 'secret category', tagWeights: [{ tag: 'secret tag', preference: 0.5, signals: 5 }], sourceWeight: { preference: 0.8, signals: 8 }, categoryWeight: null }, fields: { includeTitle: true, includeContent: false, includeCategory: false, includeTagWeights: false, includeSourceWeight: false, includeCategoryWeight: false }, generation: 3, classifier: model, generator: model, signal: new AbortController().signal });
const fake = (score = 1.5) => {
  const classify = vi.fn<AiPort['classify']>().mockResolvedValue({ kind: 'completed', value: { answers: { score: { type: 'score', score, confidence: 1, criteria: ['0', '25', '50', '75', '100'] } }, usage: null } });
  const generate = vi.fn<AiPort['generate']>();
  return { classify, generate, createRestrictedSession: vi.fn<AiPort['createRestrictedSession']>() };
};

describe('direct score candidate subset', () => {
  it.each([
    ['', 1], [' \n\t ', 1], ['available', 0],
  ])('requires selected content and a positive revision: %j revision %i', async (content, contentRevision) => {
    const base = task(), ai = fake(), countTokens = vi.fn(count);
    const store = { save: vi.fn(), resume: vi.fn(), claimRepair: vi.fn(), checkDirect: vi.fn() };
    const input = { ...base, article: { ...base.article, content, contentRevision }, fields: { ...base.fields, includeContent: true }, classifier: { ...model, countTokens } };
    expect(await processContextChunks(input, ai, store)).toEqual({ kind: 'needs_input', reason: 'missing_selected_content' });
    expect(countTokens).not.toHaveBeenCalled();
    expect(ai.classify).not.toHaveBeenCalled(); expect(ai.generate).not.toHaveBeenCalled(); expect(ai.createRestrictedSession).not.toHaveBeenCalled();
    expect(store.save).not.toHaveBeenCalled(); expect(store.resume).not.toHaveBeenCalled(); expect(store.claimRepair).not.toHaveBeenCalled();
  });
  it.each([{ id: '', contentRevision: 1 }, { id: 'article', contentRevision: -1 }, { id: 'article', contentRevision: 1.5 }])('rejects invalid identity before missing-content preflight: %o', async identity => {
    const base = task(), ai = fake();
    await expect(processContextChunks({ ...base, article: { ...base.article, ...identity, content: '' }, fields: { ...base.fields, includeContent: true } }, ai)).rejects.toThrow('invalid context identity');
    expect(ai.classify).not.toHaveBeenCalled(); expect(ai.generate).not.toHaveBeenCalled();
  });
  it('preserves selected source text and coverage offsets', async () => {
    const base = task(), ai = fake(), content = '  text 😀\n';
    const result = await processContextChunks({ ...base, article: { ...base.article, content }, fields: { ...base.fields, includeContent: true } }, ai);
    expect(result).toMatchObject({ kind: 'completed', value: { coverage: { length: content.length, intervals: [{ start: 0, end: content.length }] } } });
    expect(ai.classify.mock.calls[0]![0].state).toMatchObject({ content });
  });
  it('uses one exact classifier request and only selected fields for a title-only task', async () => {
    const input = task(), ai = fake();
    const result = await processContextChunks(input, ai);
    expect(result).toMatchObject({ kind: 'completed', value: { value: 37.5, basis: { scoreId: 'score-1', catalogEpoch: 7, condensed: false, limited: false }, coverage: { selected: false, length: 0, complete: true } } });
    expect(ai.generate).not.toHaveBeenCalled();
    expect(ai.classify).toHaveBeenCalledOnce();
    const [request, scope] = ai.classify.mock.calls[0]!;
    expect(request).toEqual({ model: model.model, role: 'scores', state: { title: 'Title' }, questions: { score: { type: 'score', instructions: 'Score relevance', criteria: ['0', '25', '50', '75', '100'] } } });
    expect(scope).toEqual({ bucket: 'classifier', taskId: 'task', signal: input.signal });
    expect(JSON.stringify(request)).not.toMatch(/secret|token|score-1/);
  });
  it.each([[0, 0], [1.5, 37.5], [4, 100]])('maps native %s to %s', async (index, value) => {
    expect(await processContextChunks(task(), fake(index))).toMatchObject({ kind: 'completed', value: { value } });
  });
  it.each([-1, 4.01, NaN, Infinity])('rejects invalid native index %s', async index => {
    await expect(processContextChunks(task(), fake(index))).rejects.toThrow(/native score/);
  });
  it('isolates score prompts and selected fields', async () => {
    const first = task(), second = { ...first, scoreId: 'other', prompt: 'Other question', fields: { ...first.fields, includeTitle: false, includeCategory: true } };
    const ai = fake();
    await processContextChunks(first, ai); await processContextChunks(second, ai);
    expect(ai.classify.mock.calls[1]![0]).toMatchObject({ state: { category: 'secret category' }, questions: { score: { instructions: 'Other question' } } });
    expect(JSON.stringify(ai.classify.mock.calls[1]![0])).not.toContain('Score relevance');
  });
  it('routes oversized classifier state to exactly one direct generator rating', async () => {
    const input = task(), ai = fake();
    ai.generate.mockResolvedValue({ kind: 'completed', value: { text: '{"level":4}', usage: null } });
    const result = await processContextChunks({ ...input, fields: { ...input.fields, includeContent: true }, generator: { ...model, limits: { ...model.limits, contextTokens: 100000 } } }, ai);
    expect(result).toMatchObject({ kind: 'completed', value: { value: 100, basis: { model: 'fixture/test', limited: false } } });
    expect(ai.classify).not.toHaveBeenCalled(); expect(ai.generate).toHaveBeenCalledOnce();
  });
  it('bounds local score requests at the exact UTF-8 byte limit', async () => {
    const input = task(), ai = fake();
    const local = { kind: 'unverified' as const, model: model.model, limits: { contextTokens: 2000, outputTokens: 20, framingTokens: 10, maxRequestBytes: 1000 } };
    const localInput = { ...input, article: { ...input.article, title: 'café 😀' }, classifier: local, generator: local };
    await processContextChunks(localInput, ai);
    const size = count(JSON.stringify(ai.classify.mock.calls[0]![0]));
    const exact = fake();
    await processContextChunks({ ...localInput, classifier: { ...local, limits: { ...local.limits, contextTokens: size + 30, maxRequestBytes: size } } }, exact);
    expect(exact.classify).toHaveBeenCalledOnce();
    const tooLarge = fake();
    expect(await processContextChunks({ ...localInput, classifier: { ...local, limits: { ...local.limits, maxRequestBytes: size - 1 } } }, tooLarge)).toEqual({ kind: 'unsupported_chunks' });
    expect(tooLarge.classify).not.toHaveBeenCalled();
    expect(tooLarge.generate).not.toHaveBeenCalled();
  });
  it('sizes the exact sent shape, including framing and output reserve', async () => {
    const input = task(), ai = fake();
    await processContextChunks(input, ai);
    const request: ClassificationRequest = ai.classify.mock.calls[0]![0];
    const size = count(JSON.stringify(request));
    const limits = { contextTokens: size + 30, outputTokens: 20, framingTokens: 10 };
    const exact = fake();
    await processContextChunks({ ...input, classifier: { ...model, limits } }, exact);
    expect(exact.classify).toHaveBeenCalledOnce();
    const smaller = fake();
    expect(await processContextChunks({ ...input, classifier: { ...model, limits: { ...limits, contextTokens: size + 29 } } }, smaller)).toEqual({ kind: 'unsupported_chunks' });
    expect(smaller.classify).not.toHaveBeenCalled();
  });
  it('uses the same order-sensitive request for preliminary sizing, planning and dispatch', async () => {
    const base = task(), ai = fake();
    const seen: string[] = [];
    const orderSensitive = (serialized: string) => {
      seen.push(serialized);
      return count(serialized) + (serialized.indexOf('"content"') < serialized.indexOf('"category"') ? 1 : 0);
    };
    const input = { ...base, article: { ...base.article, content: 'short content' }, fields: { includeTitle: true, includeContent: true, includeCategory: true, includeTagWeights: true, includeSourceWeight: true, includeCategoryWeight: false }, classifier: { ...model, limits: { ...model.limits, contextTokens: 10000 }, countTokens: orderSensitive } };
    expect(await processContextChunks(input, ai)).toMatchObject({ kind: 'completed' });
    expect(ai.classify).toHaveBeenCalledOnce();
    const request = ai.classify.mock.calls[0]![0];
    const serialized = JSON.stringify(request);
    const planner = prepareContext({ taskKind: 'scores', fields: input.fields, article: input.article, generation: input.generation, prompt: input.prompt, questions: [input.prompt], tools: '', limits: input.classifier.limits, tokenizer: envelope => orderSensitive(JSON.stringify({ ...request, state: JSON.parse(envelope).context })) });
    expect(planner.kind).toBe('direct');
    if (planner.kind !== 'direct') throw new Error('expected direct');
    expect(JSON.stringify({ ...request, state: planner.direct.request.context })).toBe(serialized);
    expect(planner.direct.inputTokens).toBe(orderSensitive(serialized));
    expect(seen[0]).toBe(serialized);
    expect(seen).toContain(serialized);
    const tooSmall = fake();
    const size = orderSensitive(serialized);
    tooSmall.generate.mockResolvedValue({ kind: 'completed', value: { text: '{"level":2}', usage: null } });
    expect(await processContextChunks({ ...input, classifier: { ...input.classifier, limits: { ...input.classifier.limits, contextTokens: size + 29 } } }, tooSmall)).toMatchObject({ kind: 'completed', value: { value: 50 } });
    expect(tooSmall.classify).not.toHaveBeenCalled();
    expect(tooSmall.generate).toHaveBeenCalledOnce();
  });
  it.each([{ kind: 'paused_budget' as const, reason: 'daily_limit' as const }, { kind: 'paused_auth' as const }, { kind: 'paused_configuration' as const }])('preserves $kind', async pause => {
    const ai = fake(); ai.classify.mockResolvedValueOnce(pause);
    expect(await processContextChunks(task(), ai)).toEqual(pause);
  });
  it('maps admitted auth errors without swallowing other attempt errors', async () => {
    const ai = fake(); ai.classify.mockRejectedValueOnce(new UsageAttemptError('id', 'auth'));
    expect(await processContextChunks(task(), ai)).toEqual({ kind: 'paused_auth' });
    ai.classify.mockRejectedValueOnce(new UsageAttemptError('id', 'provider'));
    await expect(processContextChunks(task(), ai)).rejects.toThrow('Usage attempt provider');
  });
  it('keeps the candidate basis stable when caller-owned data changes during classification', async () => {
    const input = task(), ai = fake();
    ai.classify.mockImplementationOnce(async () => {
      (input.owner as { assignmentRevision: number }).assignmentRevision = 99;
      (input.owner as { catalogEpoch: number }).catalogEpoch = 99;
      (input.article as { contentRevision: number }).contentRevision = 99;
      return { kind: 'completed', value: { answers: { score: { type: 'score', score: 4, confidence: 1, criteria: ['0', '25', '50', '75', '100'] } }, usage: null } };
    });
    expect(await processContextChunks(input, ai)).toMatchObject({ kind: 'completed', value: { basis: { assignmentRevision: 2, contentRevision: 1, catalogEpoch: 7 } } });
  });
  it('snapshots nested linked handoff before inference without leaking it into selected fields', async () => {
    const basis = { contentRevision: 1, assignmentRevision: 2, articleInputHash: 'a'.repeat(64) };
    const root = { version: 1 as const, rootTaskId: 'root', prepareTaskId: 'prepare', tagsTaskId: 'tags', requiredHandoff: null, requiredBasis: basis, targetCount: 1 };
    const tags = { version: 1 as const, rootTaskId: 'root', prepareTaskId: 'prepare', requiredHandoff: { taskId: 'root', generation: 1, action: 'category' as const }, requiredBasis: basis };
    const consumer = { version: 1 as const, rootTaskId: 'root', prepareTaskId: 'prepare', requiredHandoff: { taskId: 'tags', generation: 1, action: 'tags' as const }, requiredBasis: basis };
    const receipt = { version: 1 as const, taskId: 'tags', generation: 1, action: 'tags' as const, articleId: 'article', prerequisiteId: 'root', categoryId: 'category', basis, catalogEpoch: 1 };
    const handoff: ScoreHandoff = { root, tags, consumer, receipt, categoryReceipt: { ...receipt, action: 'category', taskId: 'root', prerequisiteId: 'prepare' }, preparationReceipt: { version: 1, action: 'prepare', taskId: 'prepare', articleId: 'article', generation: 1, contentRevision: 1 }, articleInputHash: basis.articleInputHash, contentText: 'secret' };
    const expected = structuredClone(handoff), input = task(), ai = fake(1.5);
    ai.classify.mockImplementationOnce(async () => { basis.assignmentRevision = 99; consumer.requiredHandoff.generation = 9; receipt.catalogEpoch = 99; return { kind: 'completed', value: { answers: { score: { type: 'score', score: 1.5, confidence: 1, criteria: [] } }, usage: null } }; });
    expect(await processContextChunks({ ...input, owner: { ...input.owner, handoff } }, ai)).toMatchObject({ kind: 'completed', value: { value: 37.5, basis: { handoff: expected } } });
    expect(ai.classify.mock.calls[0]![0].state).toEqual({ title: 'Title' });
  });
  it.each([-1, 1.5, NaN, 2147483648])('rejects invalid captured epoch %s before dispatch', async catalogEpoch => {
    const input = task(), ai = fake();
    await expect(processContextChunks({ ...input, owner: { ...input.owner, catalogEpoch } }, ai)).rejects.toThrow('invalid score task');
    expect(ai.classify).not.toHaveBeenCalled();
  });
  it('rejects unknown model limits before dispatch', async () => {
    const input = task(), ai = fake();
    await expect(processContextChunks({ ...input, classifier: { ...model, limits: { ...model.limits, contextTokens: 0 } } }, ai)).rejects.toThrow(/limits/);
    expect(ai.classify).not.toHaveBeenCalled();
  });
});
