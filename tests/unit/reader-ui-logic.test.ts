import { describe, expect, it } from 'vitest';
import { activitySummary } from '../../src/web/features/activity/activity.js';
import { defaultFilters, describeFilters, filterApplied, filtersFromSearch, filtersToSearch, normalizeFilters, sameFilters, toggleFilters } from '../../src/web/features/reader/filters.js';
import { bandRange, parseGroupKey, scoreBand, validThresholds } from '../../src/shared/grouping.js';
import { dateTimeText, dayLabel, durationText, relativeTime, shortDateText, timeCostText } from '../../src/web/lib/format.js';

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
    expect(dateTimeText(null)).toBe('');
    expect(dateTimeText('x')).toBe('');
    expect(durationText('2026-12-05T10:00:00Z', '2026-12-05T10:00:12Z')).toBe('12 s');
    expect(durationText('2026-12-05T10:00:00Z', '2026-12-05T10:03:20Z')).toBe('3 min');
    expect(durationText('2026-12-05T10:00:00Z', '2026-12-05T12:05:00Z')).toBe('2 h 5 min');
    expect(durationText('2026-12-05T10:00:00Z', '2026-12-05T09:00:00Z')).toBe('');
    expect(durationText(null, '2026-12-05T09:00:00Z')).toBe('');
    expect(timeCostText('video', 245)).toBe('4:05');
    expect(shortDateText('2026-12-04T08:00:00Z', new Date('2026-12-18T12:00:00Z'))).toBe('4.12.');
    expect(shortDateText('2025-12-04T08:00:00Z', new Date('2026-12-18T12:00:00Z'))).toBe('4.12.2025');
    expect(shortDateText(null)).toBe('Datum unbekannt');
    expect(timeCostText('video', 3723)).toBe('1:02:03');
    expect(timeCostText('article', 30)).toBe('< 1 min');
    expect(timeCostText('article', 361)).toBe('6 min');
    expect(timeCostText('article', null)).toBe('');
    expect(timeCostText('video', undefined)).toBe('');
    const local = new Date(2026, 11, 16, 9, 0);
    expect(dayLabel('2026-12-16', local)).toBe('Heute');
    expect(dayLabel('2026-12-15', local)).toBe('Gestern');
    expect(dayLabel('2026-12-14', local)).toMatch(/14\. Dez\. 2026/);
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
    const { pullDistance, pullThreshold } = await import('../../src/web/features/reader/pull.js');
    expect(pullDistance(-30)).toBe(0);
    expect(pullDistance(100)).toBe(50);
    expect(pullDistance(100)).toBeLessThan(pullThreshold);
    expect(pullDistance(160)).toBeGreaterThanOrEqual(pullThreshold);
    expect(pullDistance(1000)).toBe(110);
  });
});

describe('grouping', () => {
  const score = '00000000-0000-4000-8000-000000000101';
  it('normalizes the grouping of stored filters; a score grouping needs its score', () => {
    expect(normalizeFilters({}).group).toBe('');
    expect(normalizeFilters({ group: 'tag', groupScoreId: score })).toMatchObject({ group: 'tag', groupScoreId: '' });
    expect(normalizeFilters({ group: 'score', groupScoreId: score })).toMatchObject({ group: 'score', groupScoreId: score });
    expect(normalizeFilters({ group: 'score' })).toMatchObject({ group: '', groupScoreId: '' });
    expect(normalizeFilters({ group: 'kind' }).group).toBe('');
    expect(sameFilters(defaultFilters, { ...defaultFilters, group: 'category' })).toBe(false);
  });

  it('names the grouping in the view summary', () => {
    expect(describeFilters({ ...defaultFilters, group: 'category' }, () => undefined)).toBe('Ungelesen · Datum absteigend · gruppiert nach Kategorie');
    expect(describeFilters({ ...defaultFilters, group: 'score', groupScoreId: score }, () => 'Signal')).toContain('gruppiert nach Bewertung Signal');
  });

  it('parses group keys and bands scores in steps of ten', () => {
    expect(parseGroupKey(`tag:${score}`)).toEqual({ by: 'tag', id: score });
    expect(parseGroupKey('source:none')).toEqual({ by: 'source', id: null });
    expect(parseGroupKey(`score:${score}:3`)).toEqual({ by: 'score', scoreId: score, band: '3' });
    expect(parseGroupKey(`score:${score}:9`)).toEqual({ by: 'score', scoreId: score, band: '9' });
    expect(parseGroupKey('day:2026-12-16')).toEqual({ by: 'day', day: '2026-12-16' });
    for (const bad of ['tag:x', 'score:none', `score:${score}`, `kind:${score}`, `category:${score}:4`, `score:${score}:10`, `score:${score}:high`, 'day:2026-02-30', 'day:2026-13-01', 'day:26-12-16', 'day:none']) expect(parseGroupKey(bad), bad).toBeNull();
    expect([null, 0, 9.9, 10, 39.5, 59.9, 60, 89.99, 90, 100].map(value => scoreBand(value))).toEqual(['none', '0', '0', '1', '3', '5', '6', '8', '9', '9']);
    expect(bandRange('0')).toEqual([0, 10]);
    expect(bandRange('4')).toEqual([40, 50]);
    expect(bandRange('9')).toEqual([90, null]);
    for (const bad of [[20, 40, 60], [0, 40, 60, 80], [20, 20, 60, 80], [20, 40, 60, 101], [20, 40, 60, Number.NaN], 'x']) expect(validThresholds(bad), String(bad)).toBeNull();
    expect(validThresholds([10, 30, 50, 100])).toEqual([10, 30, 50, 100]);
  });
});

describe('filters in the URL', () => {
  const id = '00000000-0000-4000-8000-000000000101';
  it('writes only what differs from the defaults and reads it back', () => {
    expect(filtersToSearch(defaultFilters)).toBe('');
    const filters = { ...defaultFilters, read: 'all' as const, sources: [id], tags: [id, id.replace('101', '102')], sort: 'score' as const, scoreId: id, group: 'category' as const };
    const search = filtersToSearch(filters);
    expect(search).toBe(`read=all&source=${id}&tag=${id}%2C${id.replace('101', '102')}&sort=score&scoreId=${id}&group=category`);
    expect(filtersFromSearch(`?${search}`)).toEqual(filters);
  });
  it('ignores unrelated parameters and repairs invalid values', () => {
    expect(filtersFromSearch('?utm=1')).toBeNull();
    expect(filtersFromSearch('?read=later&sort=score')).toEqual({ ...defaultFilters });
    expect(filtersFromSearch('?category=')).toEqual(defaultFilters);
  });
});
