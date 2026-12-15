import { describe, expect, it, vi } from 'vitest';
import { faithfulFormatting, formatArticle, splitForFormatting, type FormatInput } from '../../src/server/modules/summaries/application/format-article.js';
import type { AiPort } from '../../src/server/kernel/ai/ai.js';
import type { VerifiedModel } from '../../src/server/kernel/ai/request-model.js';

const generator: VerifiedModel = { model: { provider: 'fixture', model: 'fixture' }, limits: { contextTokens: 200_000, outputTokens: 100, framingTokens: 10 }, countTokens: value => Buffer.byteLength(value) };
const input = (content: string, extra: Partial<FormatInput> = {}): FormatInput => ({ taskId: 'task', title: 'Titel', content, transcript: false, generator, bucket: 'interactive', signal: new AbortController().signal, ...extra });
const sentence = (n: number) => `Satz Nummer ${n} beschreibt etwas Wichtiges über Datenbanken und Rechenzentren.`;

describe('splitting for formatting', () => {
  it('keeps short text whole and splits long text at paragraph boundaries without losing words', () => {
    expect(splitForFormatting('  kurz  ')).toEqual(['kurz']);
    const paragraphs = Array.from({ length: 40 }, (_, i) => sentence(i)).join('\n\n');
    const parts = splitForFormatting(paragraphs, 1000);
    expect(parts.length).toBeGreaterThan(2);
    expect(parts.every(part => part.length <= 1000)).toBe(true);
    expect(parts.every(part => part.endsWith('.'))).toBe(true);
    expect(parts.join(' ').replace(/\s+/g, ' ')).toBe(paragraphs.replace(/\s+/g, ' '));
  });

  it('falls back to sentence and word boundaries for a transcript without line breaks', () => {
    const transcript = Array.from({ length: 60 }, (_, i) => sentence(i)).join(' ');
    const parts = splitForFormatting(transcript, 900);
    expect(parts.every(part => part.length <= 900 && part.endsWith('.'))).toBe(true);
    expect(parts.join(' ')).toBe(transcript);
  });
});

describe('faithfulness check', () => {
  const text = Array.from({ length: 10 }, (_, i) => sentence(i)).join(' ');
  it('accepts formatting that keeps the words', () => {
    expect(faithfulFormatting(text, `## Abschnitt\n\n${text.replace(/\. /g, '.\n\n')}`)).toBe(true);
  });
  it('rejects a summary, invented content and heavy cuts', () => {
    expect(faithfulFormatting(text, 'Zusammenfassung: Datenbanken sind wichtig.')).toBe(false);
    expect(faithfulFormatting(text, `${text} ${'Erfundener zusätzlicher Absatz mit vielen neuen Begriffen wie Quantenkühlschrank Marsmission. '.repeat(3)}`)).toBe(false);
    expect(faithfulFormatting(text, text.slice(0, text.length / 2))).toBe(false);
  });
  it('allows transcripts to lose filler words', () => {
    const spoken = Array.from({ length: 10 }, (_, i) => `ähm ${sentence(i)} also halt`).join(' ');
    expect(faithfulFormatting(spoken, text, true)).toBe(true);
    expect(faithfulFormatting(spoken, text, false)).toBe(false);
  });
  it('applies the thresholds from the settings', () => {
    const distinct = Array.from({ length: 100 }, (_, i) => `wort${i}`);
    const cut = distinct.slice(0, 87).join(' ');
    expect(faithfulFormatting(distinct.join(' '), cut)).toBe(false);
    expect(faithfulFormatting(distinct.join(' '), cut, false, { kept: 0.85, keptTranscript: 0.8, added: 0.08 })).toBe(true);
    const extra = `${distinct.join(' ')} neu1 neu2`;
    expect(faithfulFormatting(distinct.join(' '), extra)).toBe(true);
    expect(faithfulFormatting(distinct.join(' '), extra, false, { kept: 0.9, keptTranscript: 0.8, added: 0 })).toBe(false);
  });
});

describe('formatting generation', () => {
  it('formats each part in order with the formatting role and joins them', async () => {
    const content = Array.from({ length: 1200 }, (_, i) => sentence(i)).join('\n\n');
    const generate = vi.fn<AiPort['generate']>(async request => ({ kind: 'completed', value: { text: `## Teil\n\n${(JSON.parse(request.user) as { text: string }).text}`, usage: null } }));
    const result = await formatArticle(input(content), { generate });
    expect(generate.mock.calls.length).toBeGreaterThan(1);
    expect(generate.mock.calls.every(([request, options]) => request.role === 'formatting' && options.bucket === 'interactive' && options.taskId === 'task')).toBe(true);
    expect(generate.mock.calls[0]![0].system).toContain(`Teil 1 von ${generate.mock.calls.length}`);
    expect(generate.mock.calls[0]![0].system).toContain('Behalte jeden inhaltlichen Satz');
    expect(JSON.parse(generate.mock.calls[0]![0].user)).toMatchObject({ title: 'Titel' });
    expect(JSON.parse(generate.mock.calls[1]![0].user)).not.toHaveProperty('title');
    expect(result).toMatchObject({ kind: 'completed', value: { model: 'fixture/fixture' } });
    if (result.kind === 'completed') expect(result.value.text.match(/## Teil/g)).toHaveLength(generate.mock.calls.length);
  });

  it('uses the instructions from the settings and keeps the fixed framing', async () => {
    const generate = vi.fn<AiPort['generate']>(async request => ({ kind: 'completed', value: { text: (JSON.parse(request.user) as { text: string }).text, usage: null } }));
    await formatArticle({ ...input(sentence(1)), prompt: 'Eigene Anweisung.' }, { generate });
    expect(generate.mock.calls[0]![0].system).toMatch(/^Eigene Anweisung\.\nDer Text kommt als JSON-Objekt/);
    expect(generate.mock.calls[0]![0].system).toMatch(/Antworte nur mit dem formatierten Text\.$/);
  });

  it('keeps nothing when a part is unfaithful or unsafe, and passes provider outcomes through', async () => {
    const content = Array.from({ length: 10 }, (_, i) => sentence(i)).join(' ');
    expect(await formatArticle(input(content), { generate: async () => ({ kind: 'completed', value: { text: 'Kurz zusammengefasst.', usage: null } }) })).toEqual({ kind: 'unfaithful_output' });
    expect(await formatArticle(input(content), { generate: async () => ({ kind: 'completed', value: { text: `<script>x()</script>${content}`, usage: null } }) })).toEqual({ kind: 'invalid_output' });
    expect(await formatArticle(input(content), { generate: async () => ({ kind: 'paused_budget', reason: 'daily' }) as never })).toEqual({ kind: 'paused_budget', reason: 'daily' });
    expect(await formatArticle(input(content, { transcript: true }), { generate: async request => {
      expect(request.system).toContain('Transkript');
      return { kind: 'completed', value: { text: content, usage: null } };
    } })).toMatchObject({ kind: 'completed' });
  });
});
