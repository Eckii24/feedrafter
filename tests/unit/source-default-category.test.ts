import { expect, it, vi } from 'vitest';
import { categorize } from '../../src/server/application/categorize.js';
import type { AiPort } from '../../src/server/ports/ai.js';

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
    currentCategoryId: fallback, sourceDefault: { categoryId: sourceCategory, tagIds: [tag] }, classifier: model, signal, ...overrides,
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
