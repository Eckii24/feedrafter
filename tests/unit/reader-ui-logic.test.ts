import { describe, expect, it } from 'vitest';
import { activitySummary } from '../../src/web/activity.js';
import { defaultFilters, filterApplied, normalizeFilters, sameFilters, toggleFilters } from '../../src/web/filters.js';
import { relativeTime } from '../../src/web/format.js';

const idle = { worker: { state: 'online' as const }, counts: { running: 0, queued: 0, waiting: 0, paused: 0 } };

describe('activitySummary', () => {
  it('lets browser offline and worker state win over counts', () => {
    expect(activitySummary({ ...idle, counts: { ...idle.counts, running: 2 } }, false, false, 'open')).toEqual({ tone: 'error', label: 'Offline' });
    expect(activitySummary({ ...idle, worker: { state: 'offline' } }, false, true, 'open')).toEqual({ tone: 'error', label: 'Worker offline' });
    expect(activitySummary({ ...idle, worker: { state: 'unknown' } }, false, true, 'open').tone).toBe('warn');
  });
  it('counts running and waiting work, and flags paused work as needing attention', () => {
    expect(activitySummary({ ...idle, counts: { running: 2, queued: 10, waiting: 2, paused: 0 } }, false, true, 'open')).toEqual({ tone: 'ok', label: '2 aktiv · 12 wartend' });
    expect(activitySummary({ ...idle, counts: { running: 0, queued: 0, waiting: 0, paused: 1 } }, false, true, 'open')).toEqual({ tone: 'warn', label: '1 pausiert' });
  });
  it('reads Leerlauf when nothing is active and marks missing live updates', () => {
    expect(activitySummary(idle, false, true, 'open')).toEqual({ tone: 'idle', label: 'Leerlauf' });
    expect(activitySummary(idle, false, true, 'closed').label).toBe('Leerlauf · ohne Live-Updates');
    expect(activitySummary(null, true, true, 'open').label).toBe('Status nicht verfügbar');
  });
});

describe('relativeTime', () => {
  const now = Date.parse('2026-12-05T10:05:00Z');
  it('is empty for missing or invalid timestamps and "gerade eben" within 45 seconds', () => {
    expect(relativeTime(null, now)).toBe('');
    expect(relativeTime('not a date', now)).toBe('');
    expect(relativeTime('2026-12-05T10:04:30Z', now)).toBe('gerade eben');
  });
  it('picks the largest fitting unit', () => {
    expect(relativeTime('2026-12-05T10:00:00Z', now)).toBe('vor 5 Minuten');
    expect(relativeTime('2026-12-05T08:05:00Z', now)).toBe('vor 2 Stunden');
  });
});

describe('toggleFilters', () => {
  it('applies a filter that is not set and clears one that is already applied', () => {
    expect(toggleFilters({ ...defaultFilters, summary: 'without' }, { summary: 'with' })).toEqual({ summary: 'with' });
    expect(toggleFilters({ ...defaultFilters, summary: 'with' }, { summary: 'with' })).toEqual({ summary: '' });
  });
  it('adds an ID to a list filter, keeps the others, and removes it again', () => {
    expect(toggleFilters(defaultFilters, { categories: ['c1'] })).toEqual({ categories: ['c1'] });
    expect(toggleFilters({ ...defaultFilters, categories: ['c1'] }, { categories: ['c2'] })).toEqual({ categories: ['c1', 'c2'] });
    expect(toggleFilters({ ...defaultFilters, categories: ['c1', 'c2'] }, { categories: ['c1'] })).toEqual({ categories: ['c2'] });
    expect(filterApplied({ ...defaultFilters, tags: ['t1', 't2'] }, { tags: ['t2'] })).toBe(true);
    expect(filterApplied({ ...defaultFilters, tags: ['t1'] }, { tags: ['t2'] })).toBe(false);
  });
});

describe('saved view filters', () => {
  it('compares list filters regardless of order', () => {
    expect(sameFilters({ ...defaultFilters, tags: ['a', 'b'] }, { ...defaultFilters, tags: ['b', 'a'] })).toBe(true);
    expect(sameFilters({ ...defaultFilters, tags: ['a'] }, { ...defaultFilters, tags: ['a', 'b'] })).toBe(false);
    expect(sameFilters({ ...defaultFilters, read: 'all' }, defaultFilters)).toBe(false);
  });
  it('normalizes stored filters field by field', () => {
    expect(normalizeFilters(null)).toEqual(defaultFilters);
    expect(normalizeFilters({ read: 'favorites', tags: ['t', 't', 3], kind: 'podcast', sort: 'score', scoreId: '' })).toEqual({ ...defaultFilters, read: 'favorites', tags: ['t'] });
    expect(normalizeFilters({ sort: 'score', scoreId: 's1', direction: 'asc' })).toEqual({ ...defaultFilters, sort: 'score', scoreId: 's1', direction: 'asc' });
  });
});

describe('pull to refresh', () => {
  it('damps the finger movement, ignores upward drags and caps the distance', async () => {
    const { pullDistance, pullThreshold } = await import('../../src/web/pull.js');
    expect(pullDistance(-30)).toBe(0);
    expect(pullDistance(100)).toBe(50);
    expect(pullDistance(100)).toBeLessThan(pullThreshold);
    expect(pullDistance(160)).toBeGreaterThanOrEqual(pullThreshold);
    expect(pullDistance(1000)).toBe(110);
  });
});
