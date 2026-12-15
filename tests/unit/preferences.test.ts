import { describe, expect, it } from 'vitest';
import { articleContribution, computePreferences, decay, DEFAULT_PREFERENCE_HALF_LIFE_DAYS, PREFERENCE_SMOOTHING, validateHalfLifeDays, validateManualOffset, type ArticleState } from '../../src/server/modules/preferences/domain/preferences.js';
import { DEFAULT_SIGNAL_WEIGHTS, validateSignalWeight } from '../../src/shared/preferences.js';

const asOf = new Date('2026-07-01T00:00:00Z');
const ago = (days: number) => new Date(asOf.getTime() - days * 86_400_000);
const state = (extra: Partial<ArticleState> = {}): ArticleState => ({ attached: true, targetVote: null, articleVote: null, summaryOpenedAt: null, contentOpenedAt: null, favoritedAt: null, bookmarkedAt: null, outboxAt: null, isRead: false, readAt: null, openedAt: null, importedAt: ago(10), ...extra });
const w = DEFAULT_SIGNAL_WEIGHTS;

describe('article contribution', () => {
  it('takes the first applicable stage: own vote > article vote > positive signal > skip > none', () => {
    const all = state({ targetVote: { value: -1, votedAt: ago(1) }, articleVote: { value: 1, votedAt: ago(2) }, favoritedAt: ago(3), isRead: true, readAt: ago(4) });
    expect(articleContribution(all)).toMatchObject({ stage: 1, value: -w.target, at: ago(1) });
    expect(articleContribution({ ...all, targetVote: null })).toMatchObject({ stage: 2, value: w.article, at: ago(2) });
    expect(articleContribution({ ...all, targetVote: null, articleVote: null })).toMatchObject({ stage: 3, value: w.favorite, at: ago(3) });
    expect(articleContribution({ ...all, targetVote: null, articleVote: null, favoritedAt: null })).toMatchObject({ stage: 4, value: w.skip, at: ago(4) });
    expect(articleContribution(state())).toMatchObject({ stage: 5, value: 0, exposed: false });
  });

  it('lifts a skip when the article was opened or is unread again', () => {
    expect(articleContribution(state({ isRead: true, readAt: ago(1) })).stage).toBe(4);
    expect(articleContribution(state({ isRead: true, readAt: ago(1), openedAt: ago(2) }))).toMatchObject({ stage: 5, value: 0, exposed: true, exposureAt: ago(1) });
    expect(articleContribution(state({ isRead: false, readAt: null }))).toMatchObject({ stage: 5, exposed: false });
  });

  it('counts a neutral vote as seen and overriding lower stages', () => {
    expect(articleContribution(state({ targetVote: { value: 0, votedAt: ago(1) }, favoritedAt: ago(1) }))).toMatchObject({ stage: 1, value: 0, exposed: true });
    expect(articleContribution(state({ articleVote: { value: 0, votedAt: ago(1) }, isRead: true, readAt: ago(1) }))).toMatchObject({ stage: 2, value: 0, exposed: true });
  });

  it('uses the strongest positive signal, not the sum, and the most recent one on ties', () => {
    expect(articleContribution(state({ summaryOpenedAt: ago(1), favoritedAt: ago(2), bookmarkedAt: ago(3), outboxAt: ago(4) }))).toMatchObject({ stage: 3, value: 1.5, at: ago(3) });
    expect(articleContribution(state({ summaryOpenedAt: ago(1), favoritedAt: ago(2) }))).toMatchObject({ value: 1, at: ago(2) });
    // Raw text opened is its own signal with its own strength.
    expect(articleContribution(state({ contentOpenedAt: ago(2) }))).toMatchObject({ stage: 3, value: DEFAULT_SIGNAL_WEIGHTS.contentOpened, at: ago(2) });
    expect(articleContribution(state({ summaryOpenedAt: ago(1), contentOpenedAt: ago(2) }), { ...DEFAULT_SIGNAL_WEIGHTS, contentOpened: 0.8 })).toMatchObject({ value: 0.8, at: ago(2) });
  });

  it('applies only own votes to detached targets and exposes legacy read articles at their import time', () => {
    expect(articleContribution(state({ attached: false, articleVote: { value: 1, votedAt: ago(1) } }))).toMatchObject({ stage: 5, exposed: false });
    expect(articleContribution(state({ attached: false, targetVote: { value: 1, votedAt: ago(1) } })).stage).toBe(1);
    expect(articleContribution(state({ isRead: true }))).toMatchObject({ stage: 5, exposed: true, exposureAt: ago(10) });
  });

  it('decays by half-life, treats future timestamps as now and underflows to zero', () => {
    expect(decay(asOf, ago(90), 90)).toBeCloseTo(0.5);
    expect(decay(asOf, new Date(asOf.getTime() + 1000), 90)).toBe(1);
    expect(decay(asOf, ago(1e7), 1)).toBe(0);
  });
});

describe('preference ranking', () => {
  const read = (extra: Partial<ArticleState> = {}) => state({ isRead: true, readAt: ago(1), openedAt: ago(1), ...extra });

  it('smooths little evidence towards the average and ranks positive and negative deviations separately', () => {
    const entries = [
      // "many": 10 articles, 8 favourites; "few": one favourite; "neutral": read without signal; "skipped": skips only.
      ...Array.from({ length: 10 }, (_, i) => ({ target: 'many', state: read(i < 8 ? { favoritedAt: ago(1) } : {}) })),
      { target: 'few', state: read({ favoritedAt: ago(1) }) },
      ...Array.from({ length: 6 }, () => ({ target: 'neutral', state: read() })),
      ...Array.from({ length: 3 }, () => ({ target: 'skipped', state: state({ isRead: true, readAt: ago(1) }) })),
      { target: 'unseen', state: state() },
    ];
    const result = computePreferences(entries, new Map(), asOf);
    expect(result.get('many')).toMatchObject({ preference: 1, signals: 8 });
    expect(result.get('few')).toMatchObject({ preference: 0.5, signals: 1 });
    expect(result.get('skipped')).toMatchObject({ preference: -1, signals: 3 });
    expect(result.get('neutral')!.preference).toBeLessThan(0);
    expect(result.get('neutral')!.preference).toBeGreaterThan(-1);
    expect(result.get('unseen')).toEqual({ preference: 0, signals: 0, deviation: null });
    const base = (8 * w.favorite + 1 * w.favorite + 3 * w.skip) / 20;
    const few = result.get('few')!.deviation!;
    expect(few).toBeCloseTo((w.favorite + PREFERENCE_SMOOTHING * base) / (1 + PREFERENCE_SMOOTHING) - base);
  });

  it('treats a manual offset as that many own +1 votes and ranks targets without exposure', () => {
    const result = computePreferences([{ target: 'seen', state: read() }], new Map([['manual', 2], ['other', -1]]), asOf);
    expect(result.get('manual')!.preference).toBe(1);
    expect(result.get('other')!.preference).toBe(-1);
    expect(result.get('manual')!.signals).toBe(0);
  });

  it('is a pure function of state: a bulk of identical articles behaves like the same single articles', () => {
    const one = computePreferences([{ target: 'a', state: read({ favoritedAt: ago(1) }) }, { target: 'b', state: read() }], new Map(), asOf);
    const twice = computePreferences([{ target: 'a', state: read({ favoritedAt: ago(1) }) }, { target: 'b', state: read() }], new Map(), asOf);
    expect(twice).toEqual(one);
  });
});

describe('settings validation', () => {
  it('validates half-life, offsets and signal strengths', () => {
    expect(DEFAULT_PREFERENCE_HALF_LIFE_DAYS).toBe(90);
    for (const value of [Number.MIN_VALUE, 90, Number.MAX_VALUE]) expect(() => validateHalfLifeDays(value)).not.toThrow();
    for (const value of [0, -0, -1, NaN, Infinity, -Infinity]) expect(() => validateHalfLifeDays(value)).toThrow();
    for (const value of [-Number.MAX_VALUE, 0, Number.MAX_VALUE]) expect(() => validateManualOffset(value)).not.toThrow();
    for (const value of [NaN, Infinity, -Infinity]) expect(() => validateManualOffset(value)).toThrow();
    expect(() => validateSignalWeight('target', 0)).toThrow();
    expect(() => validateSignalWeight('article', 0.1)).not.toThrow();
    expect(() => validateSignalWeight('favorite', 0)).not.toThrow();
    expect(() => validateSignalWeight('outbox', -0.1)).toThrow();
    expect(() => validateSignalWeight('skip', 0)).not.toThrow();
    expect(() => validateSignalWeight('skip', 0.1)).toThrow();
    expect(() => validateSignalWeight('bookmark', Infinity)).toThrow();
  });
});
