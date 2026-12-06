import { describe, expect, it } from 'vitest';
import { changedSections, choiceOf, clearSaved, overrideOf, parseOffset } from '../../src/web/settings-logic.js';

const saved = { defaultCategory: { id: 'c1', label: 'Tech', archivedAt: null }, defaultTags: [{ id: 't1', label: 'A', archivedAt: null }], manualOffset: 1.5 };

describe('source settings logic', () => {
  it('maps fallback overrides both ways', () => {
    expect([choiceOf(null), choiceOf(true), choiceOf(false)]).toEqual(['inherit', 'allow', 'deny']);
    expect([overrideOf('inherit'), overrideOf('allow'), overrideOf('deny')]).toEqual([null, true, false]);
  });

  it('parses offsets and rejects empty or non-finite input', () => {
    expect(parseOffset('-2.5')).toBe(-2.5);
    expect(parseOffset('  ')).toBeNull();
    expect(parseOffset('abc')).toBeNull();
    expect(parseOffset('Infinity')).toBeNull();
  });

  it('sends only sections whose draft differs from the saved value', () => {
    expect(changedSections(saved, null, {})).toEqual([]);
    expect(changedSections(saved, null, { categoryId: 'c1', tags: [saved.defaultTags[0]!], offset: '1.5' })).toEqual([]);
    expect(changedSections(saved, null, { categoryId: '' })).toEqual(['defaults']);
    expect(changedSections(saved, null, { tags: [] })).toEqual(['defaults']);
    expect(changedSections(saved, true, { permission: 'allow' })).toEqual([]);
    expect(changedSections(saved, null, { offset: '2', permission: 'deny' })).toEqual(['weight', 'permission']);
  });

  it('clears only saved drafts so failed sections keep the selection', () => {
    const drafts = { s: { categoryId: '', tags: [], offset: '3', permission: 'deny' as const } };
    expect(clearSaved(drafts, 's', ['weight'])).toEqual({ s: { categoryId: '', tags: [], permission: 'deny' } });
    expect(clearSaved(drafts, 's', ['defaults', 'weight', 'permission'])).toEqual({});
  });
});
