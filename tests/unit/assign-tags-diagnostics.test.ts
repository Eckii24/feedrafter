import { expect, it, vi } from 'vitest';
import { assignTags } from '../../src/server/modules/enrichment/application/assign-tags.js';
import type { AiPort } from '../../src/server/kernel/ai/ai.js';

const taskId = '12345678-1234-1234-1234-123456789abc';
const model = { kind: 'unverified' as const, model: { provider: 'local', model: 'm' }, limits: { contextTokens: 32000, outputTokens: 4096, framingTokens: 1024, maxRequestBytes: 20000 } };
async function run(text: unknown, options: { taskId?: string; keysFit?: boolean; loggerThrows?: boolean } = {}) {
  const id = options.taskId ?? taskId;
  const basis = { taskId: id, executionToken: 'token', articleId: 'secret-article', generation: 1, prerequisiteId: null, contentRevision: 1, contentText: 'secret-content', assignmentRevision: 1, catalogEpoch: 1 };
  const generate = vi.fn().mockResolvedValue({ kind: 'completed', value: { text, usage: null } }) as AiPort['generate'];
  const updateOwnedTask = vi.fn().mockResolvedValue({});
  const publishTagCandidate = vi.fn().mockResolvedValue({});
  const log = vi.spyOn(console, 'error').mockImplementation(() => { if (options.loggerThrows) throw new Error('secret-logger-error'); });
  try {
    const result = await assignTags(id, 'token', { model, signal: new AbortController().signal, ai: { generate, classify: vi.fn(), createRestrictedSession: vi.fn() }, tasks: { updateOwnedTask }, inputs: { loadResult: async () => ({ kind: 'loaded', input: { basis, title: 'secret-title', category: 'secret-category', content: 'secret-content', generator: model, existingTags: [], newTagLimit: 3 } }) } as unknown as Parameters<typeof assignTags>[2]['inputs'], catalog: { publishTagCandidate, tagKeysFit: vi.fn().mockResolvedValue(options.keysFit ?? true) } });
    return { result, updateOwnedTask, publishTagCandidate, logs: log.mock.calls };
  } finally { log.mockRestore(); }
}

it('logs only a safe reason and task UUID for invalid JSON while preserving task failure', async () => {
  const { result, updateOwnedTask, publishTagCandidate, logs } = await run('secret-label is not JSON');
  expect(result).toEqual({ kind: 'failed' });
  expect(updateOwnedTask).toHaveBeenCalledWith(taskId, 'token', expect.objectContaining({ state: 'failed', errorCode: 'invalid_tag_answer' }));
  expect(publishTagCandidate).not.toHaveBeenCalled();
  expect(logs).toEqual([[JSON.stringify({ event: 'tag_answer_validation_failure', taskId, reason: 'invalid_json' })]]);
});


it.each([
  ['```json\n{"tags":["secret"]}\n```', 'fenced_json'],
  ['before ```json\n{"tags":[]}\n```', 'invalid_json'],
  ['[]', 'invalid_schema'],
  ['{"tags":[],"extra":"secret"}', 'invalid_schema'],
  ['{"tags":null}', 'invalid_schema'],
  [JSON.stringify({ tags: Array(11).fill('secret') }), 'too_many_tags'],
  ['{"tags":[1]}', 'invalid_label'],
  ['{"tags":[" "]}', 'invalid_label'],
  ['{"tags":["\\u0000"]}', 'invalid_label'],
  ['{"tags":["\\ud800"]}', 'invalid_label'],
  ['{"tags":["A","Ａ"]}', 'duplicate_labels'],
  [null, 'invalid_outcome'],
] as const)('rejects invalid output with reason %s / %s', async (text, reason) => {
  const { result, updateOwnedTask, publishTagCandidate, logs } = await run(text);
  expect(result).toEqual({ kind: 'failed' });
  expect(updateOwnedTask).toHaveBeenCalledWith(taskId, 'token', expect.objectContaining({ errorCode: 'invalid_tag_answer' }));
  expect(publishTagCandidate).not.toHaveBeenCalled();
  expect(logs).toEqual([[JSON.stringify({ event: 'tag_answer_validation_failure', taskId, reason })]]);
});

it('reports oversized normalized keys without logging their labels', async () => {
  const { result, logs, publishTagCandidate } = await run('{"tags":["secret"]}', { keysFit: false });
  expect(result).toEqual({ kind: 'failed' });
  expect(publishTagCandidate).not.toHaveBeenCalled();
  expect(logs).toEqual([[JSON.stringify({ event: 'tag_answer_validation_failure', taskId, reason: 'key_too_large' })]]);
});

it('redacts malformed task identifiers', async () => {
  const { logs } = await run('secret', { taskId: 'secret-task' });
  expect(logs).toEqual([[JSON.stringify({ event: 'tag_answer_validation_failure', taskId: null, reason: 'invalid_json' })]]);
});

it('settles failure even if logging throws', async () => {
  const { result, updateOwnedTask } = await run('secret', { loggerThrows: true });
  expect(result).toEqual({ kind: 'failed' });
  expect(updateOwnedTask).toHaveBeenCalledWith(taskId, 'token', expect.objectContaining({ errorCode: 'invalid_tag_answer' }));
});

it('publishes valid strict JSON without diagnostics', async () => {
  const { result, logs, publishTagCandidate } = await run('{"tags":["  Ｆｏｏ  bar  "]}');
  expect(result).toEqual({ kind: 'published' });
  expect(logs).toEqual([]);
  expect(publishTagCandidate).toHaveBeenCalledWith(expect.objectContaining({ labels: ['Foo bar'] }), expect.any(Date));
});

it('distinguishes unexpected parser failures without logging exceptions', async () => {
  const parse = JSON.parse;
  const spy = vi.spyOn(JSON, 'parse').mockImplementation((text, reviver) => {
    if (text === 'secret-parser-input') throw new Error('secret-parser-error');
    return parse(text, reviver);
  });
  try {
    const { result, logs } = await run('secret-parser-input');
    expect(result).toEqual({ kind: 'failed' });
    expect(logs).toEqual([[JSON.stringify({ event: 'tag_answer_validation_failure', taskId, reason: 'parser_failure' })]]);
  } finally { spy.mockRestore(); }
});
