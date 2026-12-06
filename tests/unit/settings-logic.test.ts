import { describe, expect, it } from 'vitest';
import { changedParts, changedSections, choiceOf, clearParts, clearSaved, overrideOf, parseOffset, readerBody, sortKeyOf, without } from '../../src/web/settings-logic.js';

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

describe('catalog settings logic', () => {
  const tag = { label: 'Alpha', manualOffset: 0 };

  it('reports only the parts whose draft differs; categories have no offset', () => {
    expect(changedParts(tag, {})).toEqual([]);
    expect(changedParts(tag, { label: 'Alpha', offset: '0' })).toEqual([]);
    expect(changedParts(tag, { label: 'Beta', offset: '1.5' })).toEqual(['label', 'offset']);
    expect(changedParts({ label: 'Technik' }, { label: 'Technik', offset: '3' })).toEqual([]);
    expect(changedParts({ label: 'Technik' }, { label: 'Technologie' })).toEqual(['label']);
  });

  it('clears only saved parts and drops an empty draft', () => {
    const drafts = { t: { label: 'Beta', offset: '2' } };
    expect(clearParts(drafts, 't', ['label'])).toEqual({ t: { offset: '2' } });
    expect(clearParts(drafts, 't', ['label', 'offset'])).toEqual({});
    expect(drafts).toEqual({ t: { label: 'Beta', offset: '2' } });
  });

  it('removes one key without touching the original', () => {
    const record = { a: 1, b: 2 };
    expect(without(record, 'a')).toEqual({ b: 2 });
    expect(record).toEqual({ a: 1, b: 2 });
  });
});

describe('reader defaults logic', () => {
  it('maps the stored sort to the select value and back to the request body', () => {
    expect(sortKeyOf({ sort: 'date', scoreId: null })).toBe('date');
    expect(sortKeyOf({ sort: 'score', scoreId: 's1' })).toBe('score:s1');
    expect(sortKeyOf({ sort: 'score', scoreId: null })).toBe('date');
    expect(readerBody('favorites', 'score:s1', 'asc')).toEqual({ read: 'favorites', sort: 'score', scoreId: 's1', direction: 'asc' });
    expect(readerBody('all', 'title', 'desc')).toEqual({ read: 'all', sort: 'title', scoreId: null, direction: 'desc' });
    expect(readerBody('unread', 'date', 'desc')).toEqual({ read: 'unread', sort: 'date', scoreId: null, direction: 'desc' });
  });
});
