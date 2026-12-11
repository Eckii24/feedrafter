import { expect, it, vi } from 'vitest';
import { categorize } from '../../src/server/modules/enrichment/application/categorize.js';
import type { AiPort } from '../../src/server/kernel/ai/ai.js';

const fallback = '00000000-0000-4000-8000-000000000001';
const sourceCategory = '00000000-0000-4000-8000-0000000000aa';
const tag = '00000000-0000-4000-8000-0000000000bb';
const model = { kind: 'unverified' as const, model: { provider: 'local', model: 'm' }, limits: { contextTokens: 32000, outputTokens: 4096, framingTokens: 1024, maxRequestBytes: 20000 } };

function harness(overrides: Record<string, unknown> = {}, publish: unknown = { assignmentRevision: 1, receipt: {} }) {
  const signal = new AbortController().signal;
  const ai = { classify: vi.fn<AiPort['classify']>().mockResolvedValue({ kind: 'paused_auth' }), generate: vi.fn<AiPort['generate']>(), createRestrictedSession: vi.fn<AiPort['createRestrictedSession']>() };
  const publishCategoryCandidate = vi.fn().mockResolvedValue(publish);
  const updateOwnedTask = vi.fn().mockResolvedValue({});
  const input = {
    basis: { taskId: 'task', executionToken: 'token', articleId: 'a', generation: 1, prerequisiteId: null, contentRevision: 1, contentText: 'body', assignmentRevision: 0, catalogEpoch: 1 },
    title: 'title', content: 'body', categories: [{ id: 'one', label: 'One' }, { id: fallback, label: 'Fallback' }],
    currentCategoryId: fallback, forced: false, sourceDefault: { categoryId: sourceCategory, tagIds: [tag] }, classifier: model, signal, ...overrides,
  };
  const run = () => categorize('task', 'token', { ai, inputs: { loadResult: async () => ({ kind: 'loaded', input }) } as never, catalog: { publishCategoryCandidate } as never, tasks: { updateOwnedTask } as never, model, signal });
  return { ai, publishCategoryCandidate, updateOwnedTask, run };
}

it('publishes the source default without calling the classifier and tags the origin', async () => {
  const f = harness();
  expect(await f.run()).toEqual({ kind: 'published' });
  expect(f.ai.classify).not.toHaveBeenCalled();
  expect(f.publishCategoryCandidate).toHaveBeenCalledWith(expect.objectContaining({ categoryId: sourceCategory, categoryOrigin: 'source_default', defaultTagIds: [tag] }), expect.any(Date));
});

it('keeps an assigned category over the source default and the classifier', async () => {
  const f = harness({ currentCategoryId: 'one' });
  expect(await f.run()).toEqual({ kind: 'published' });
  expect(f.ai.classify).not.toHaveBeenCalled();
  expect(f.publishCategoryCandidate).toHaveBeenCalledWith(expect.objectContaining({ categoryId: 'one', categoryOrigin: 'existing_assignment', defaultTagIds: [tag] }), expect.any(Date));
});

it('asks the classifier only without a source default and records the classifier origin', async () => {
  const f = harness({ sourceDefault: { categoryId: null, tagIds: [] } });
  f.ai.classify.mockResolvedValue({ kind: 'completed', value: { answers: { category: { type: 'choice', choice: 'one', confidence: 1, probabilities: { one: 1, [fallback]: 0 } } }, usage: null } } as never);
  expect(await f.run()).toEqual({ kind: 'published' });
  expect(f.ai.classify).toHaveBeenCalledOnce();
  expect(f.publishCategoryCandidate).toHaveBeenCalledWith(expect.objectContaining({ categoryId: 'one', categoryOrigin: 'classifier', defaultTagIds: [] }), expect.any(Date));
});

it('reports a superseded default when the publication fence rejects the basis', async () => {
  const f = harness({}, null);
  expect(await f.run()).toEqual({ kind: 'superseded' });
  expect(f.ai.classify).not.toHaveBeenCalled();
  expect(f.updateOwnedTask).toHaveBeenCalledWith('task', 'token', expect.objectContaining({ state: 'superseded', errorCode: 'stale_basis' }));
});

it('asks again on an explicit recalculation, but keeps the assigned category when the answer is unsure', async () => {
  const sure = harness({ currentCategoryId: 'one', forced: true, sourceDefault: { categoryId: null, tagIds: [] }, categories: [{ id: 'one', label: 'One' }, { id: 'two', label: 'Two' }, { id: fallback, label: 'Fallback' }] });
  sure.ai.classify.mockResolvedValue({ kind: 'completed', value: { answers: { category: { type: 'choice', choice: 'two', confidence: 1, probabilities: { one: 0, two: 1, [fallback]: 0 } } }, usage: null } } as never);
  expect(await sure.run()).toEqual({ kind: 'published' });
  expect(sure.publishCategoryCandidate).toHaveBeenCalledWith(expect.objectContaining({ categoryId: 'two', categoryOrigin: 'classifier' }), expect.any(Date));
  const unsure = harness({ currentCategoryId: 'one', forced: true, sourceDefault: { categoryId: null, tagIds: [] } });
  unsure.ai.classify.mockResolvedValue({ kind: 'completed', value: { answers: { category: { type: 'choice', choice: 'one', confidence: 0.2, probabilities: { one: 0.4, [fallback]: 0.6 } } }, usage: null } } as never);
  expect(await unsure.run()).toEqual({ kind: 'published' });
  expect(unsure.publishCategoryCandidate).toHaveBeenCalledWith(expect.objectContaining({ categoryId: 'one', categoryOrigin: 'existing_assignment' }), expect.any(Date));
});
