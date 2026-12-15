import { describe, expect, it } from 'vitest';
import { compositeValue } from '../../src/shared/scores.js';
import { compositeBreakdown } from '../../src/web/features/reader/composite-breakdown.js';
import { normalizeDeviceLayout, defaultListLayout, isScoreItem } from '../../src/shared/list-layout.js';

describe('total (Gesamtwert)', () => {
  it('is the weighted mean; lower-is-better counts 100 − value; weight 0 and missing values are left out', () => {
    expect(compositeValue([{ value: 80, weight: 2, lowerIsBetter: false }, { value: 45, weight: 1, lowerIsBetter: false }, { value: 67, weight: 1, lowerIsBetter: false }, { value: 28, weight: 1, lowerIsBetter: true }])).toBeCloseTo(344 / 5);
    expect(compositeValue([{ value: 90, weight: 0, lowerIsBetter: false }, { value: 40, weight: 1, lowerIsBetter: false }, { value: null, weight: 3, lowerIsBetter: false }])).toBe(40);
    expect(compositeValue([{ value: null, weight: 1, lowerIsBetter: false }])).toBeNull();
    expect(compositeValue([{ value: 10, weight: 0, lowerIsBetter: false }])).toBeNull();
  });
  it('explains its parts and skips the total itself', () => {
    const definitions = [{ id: 't', name: 'Gesamtwert', kind: 'composite' as const }, { id: 'a', name: 'Relevanz', weight: 2 }, { id: 'h', name: 'Hype', lowerIsBetter: true }, { id: 'f', name: 'Facts' }];
    const scores = [{ scoreTargetId: 'a', value: 80, stale: false, latestTask: null }, { scoreTargetId: 'h', value: 30, stale: false, latestTask: null }, { scoreTargetId: 't', value: 99, stale: false, latestTask: null }];
    const result = compositeBreakdown(definitions, scores);
    expect(result?.value).toBeCloseTo((160 + 70) / 3);
    expect(result?.lines).toEqual(['Relevanz: 80 × 2', 'Hype: 30 → 70 (niedriger ist besser) × 1', 'Facts: fehlt']);
  });
});

describe('single score items in the row layout', () => {
  it('are kept next to "scores" when they name a score id; malformed ones are dropped', () => {
    const id = '10000000-0000-4000-8000-000000000004';
    const device = normalizeDeviceLayout({ lines: [['source', `score:${id}`, 'score:nope'], ['title', 'scores'], []], left: [], right: [], menu: [] }, defaultListLayout.desktop);
    expect(device.lines[0]).toEqual(['source', `score:${id}`]);
    expect(isScoreItem(`score:${id}`)).toBe(true);
    expect(isScoreItem('score:x')).toBe(false);
  });
});
