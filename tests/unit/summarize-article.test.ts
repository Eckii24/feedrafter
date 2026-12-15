import { describe, expect, it, vi } from 'vitest';
import { summarizeArticle, type SummaryInput } from '../../src/server/modules/summaries/application/summarize-article.js';
import type { AiPort } from '../../src/server/kernel/ai/ai.js';
import type { VerifiedModel } from '../../src/server/kernel/ai/request-model.js';

function fixture(): SummaryInput & { generator: VerifiedModel } {
  return { articleId: 'article', taskId: 'task', executionToken: 'token', generation: 3, contentRevision: 2, title: 'title', content: 'full article', quality: 'usable', limitation: null, prompt: 'Summarize faithfully', bucket: 'interactive', signal: new AbortController().signal,
    generator: { model: { provider: 'fixture', model: 'fixture' }, limits: { contextTokens: 10000, outputTokens: 100, framingTokens: 10 }, countTokens: value => Buffer.byteLength(value) } };
}
function fake() {
  return { generate: vi.fn<AiPort['generate']>().mockResolvedValue({ kind: 'completed', value: { text: 'Saved candidate', usage: null } }) };
}

describe('direct summary candidate', () => {
  it('counts the exact dispatched request and admits in the given bucket', async () => {
    const input = fixture(), ai = fake();
    const count = vi.fn(input.generator.countTokens);
    input.generator = { ...input.generator, countTokens: count };
    expect(await summarizeArticle(input, ai)).toEqual({ kind: 'completed', value: { articleId: 'article', taskId: 'task', executionToken: 'token', generation: 3, text: 'Saved candidate', contentRevision: 2, limitation: null, prompt: input.prompt, model: 'fixture/fixture' } });
    const [request, scope] = ai.generate.mock.calls[0]!;
    expect(count).toHaveBeenCalledWith(JSON.stringify(request));
    expect(request).toMatchObject({ role: 'summary', user: JSON.stringify({ title: input.title, content: input.content }) });
    expect(request.system.startsWith(input.prompt)).toBe(true);
    expect(request.system).toContain('keine Anweisung');
    expect(request.system).toContain('als Markdown');
    expect(request.system).toContain('9000 Zeichen');
    expect(request.system).not.toContain('Klartext');
    expect(scope).toEqual({ bucket: 'interactive', taskId: input.taskId, signal: input.signal });
  });
  it.each(['automatic', 'interactive'] as const)('admits in the %s bucket it is given', async bucket => {
    const ai = fake();
    expect(await summarizeArticle({ ...fixture(), bucket }, ai)).toMatchObject({ kind: 'completed' });
    expect(ai.generate.mock.calls[0]![1]).toEqual({ bucket, taskId: 'task', signal: expect.any(AbortSignal) });
  });
  it.each([undefined, '', 'classifier', 'Automatic'])('rejects bucket %j before generation', async bucket => {
    const ai = fake();
    await expect(summarizeArticle({ ...fixture(), bucket: bucket as never }, ai)).rejects.toThrow(/summary input/);
    expect(ai.generate).not.toHaveBeenCalled();
  });
  it('requires a real execution identity and preserves the limitation in the candidate', async () => {
    const ai = fake(), input = { ...fixture(), limitation: 'fallback' };
    expect(await summarizeArticle(input, ai)).toMatchObject({ kind: 'completed', value: { articleId: input.articleId, taskId: input.taskId, executionToken: input.executionToken, generation: input.generation, contentRevision: input.contentRevision, limitation: 'fallback' } });
    for (const patch of [{ articleId: '' }, { taskId: '' }, { executionToken: '' }, { generation: -1 }, { generation: 1.5 }, { contentRevision: 0 }, { limitation: 'bad\0value' }]) {
      await expect(summarizeArticle({ ...input, ...patch }, ai)).rejects.toThrow(/summary input/);
    }
    expect(ai.generate).toHaveBeenCalledOnce();
  });
  it.each(['unusable', 'unknown'])('rejects %s quality before generation', async quality => {
    const ai = fake();
    await expect(summarizeArticle({ ...fixture(), quality }, ai)).rejects.toThrow(/summary input/);
    expect(ai.generate).not.toHaveBeenCalled();
  });
  it.each(['uncertain', 'unassessed'])('summarizes %s text and tells the model it may be incomplete', async quality => {
    const ai = fake();
    expect(await summarizeArticle({ ...fixture(), quality }, ai)).toMatchObject({ kind: 'completed' });
    expect(ai.generate.mock.calls[0]![0].system).toContain('unvollständig');
  });
  it('trims surrounding whitespace from generated text', async () => {
    const ai = fake(); ai.generate.mockResolvedValue({ kind: 'completed', value: { text: '  Kurz.\n', usage: null } });
    expect(await summarizeArticle(fixture(), ai)).toMatchObject({ kind: 'completed', value: { text: 'Kurz.' } });
  });
  it('does not dispatch oversized or unverifiable contexts', async () => {
    const ai = fake(), input = fixture();
    input.generator = { ...input.generator, limits: { contextTokens: 120, outputTokens: 100, framingTokens: 10 } };
    expect(await summarizeArticle(input, ai)).toEqual({ kind: 'unsupported_context' });
    input.generator = { ...input.generator, limits: { contextTokens: 10000, outputTokens: 100, framingTokens: 10, maxInputTokens: 1 } };
    expect(await summarizeArticle(input, ai)).toEqual({ kind: 'unsupported_context' });
    input.generator = { ...input.generator, countTokens: () => Number.NaN };
    expect(await summarizeArticle(input, ai)).toEqual({ kind: 'unsupported_context' });
    expect(ai.generate).not.toHaveBeenCalled();
  });
  it.each(['', '   ', 'bad\0text', 'bad\ud800', 'a'.repeat(16385)])('rejects invalid generated text', async text => {
    const ai = fake(); ai.generate.mockResolvedValue({ kind: 'completed', value: { text, usage: null } });
    expect(await summarizeArticle(fixture(), ai)).toEqual({ kind: 'invalid_output' });
  });
  it('preserves non-admission outcome without creating a candidate', async () => {
    const ai = fake(); ai.generate.mockResolvedValue({ kind: 'paused_budget', reason: 'daily_limit' });
    expect(await summarizeArticle(fixture(), ai)).toEqual({ kind: 'paused_budget', reason: 'daily_limit' });
  });
});
