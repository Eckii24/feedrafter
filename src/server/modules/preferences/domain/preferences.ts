import { DEFAULT_SIGNAL_WEIGHTS, type SignalWeights } from '../../../../shared/preferences.js';

export type VoteValue = -1 | 0 | 1;
export interface Vote { value: VoteValue; votedAt: Date }

export const DEFAULT_PREFERENCE_HALF_LIFE_DAYS = 90;
/** Pseudo-exposures that pull a target's rate towards the user's average (Bayesian smoothing). */
export const PREFERENCE_SMOOTHING = 5;
/** Deviations closer to the average than this are rounding noise of the sums and count as exactly average. */
export const DEVIATION_EPSILON = 1e-9;

export function validateManualOffset(value: number): void {
  if (!Number.isFinite(value)) throw new RangeError('Invalid manual offset');
}

export function validateHalfLifeDays(value: number): void {
  if (!Number.isFinite(value) || value <= 0) throw new RangeError('Invalid half-life');
}

/**
 * Reference model of the personal preference. The SQL in adapters/postgres/preference-sql.ts implements the same
 * rules for all targets at once; tests keep both in agreement. Everything derives from the current article state,
 * there is no event log: a later action replaces an earlier skip, unmarking read removes it.
 */
export interface ArticleState {
  /** The target is assigned to the article; false for a detached target that only carries an own vote. */
  attached: boolean;
  /** This article's vote on exactly this target. */
  targetVote: Vote | null;
  articleVote: Vote | null;
  summaryOpenedAt: Date | null; contentOpenedAt: Date | null; favoritedAt: Date | null; bookmarkedAt: Date | null; outboxAt: Date | null;
  isRead: boolean; readAt: Date | null; openedAt: Date | null; importedAt: Date;
}
/** 1 own vote · 2 article vote · 3 strongest positive signal · 4 skip · 5 none. */
export type Stage = 1 | 2 | 3 | 4 | 5;
export interface Contribution { stage: Stage; value: number; at: Date | null; exposed: boolean; exposureAt: Date | null }

/** The first applicable stage decides the article's contribution to one target and the time it decays from. */
export function articleContribution(state: ArticleState, weights: SignalWeights = DEFAULT_SIGNAL_WEIGHTS): Contribution {
  const signal = (stage: Stage, value: number, at: Date): Contribution => ({ stage, value, at, exposed: true, exposureAt: at });
  if (state.targetVote) return signal(1, state.targetVote.value * weights.target, state.targetVote.votedAt);
  const none = (): Contribution => ({ stage: 5, value: 0, at: null, exposed: state.attached && state.isRead, exposureAt: state.attached && state.isRead ? state.readAt ?? state.importedAt : null });
  if (!state.attached) return none();
  if (state.articleVote) return signal(2, state.articleVote.value * weights.article, state.articleVote.votedAt);
  const positive = ([[weights.summaryOpened, state.summaryOpenedAt], [weights.contentOpened, state.contentOpenedAt], [weights.favorite, state.favoritedAt], [weights.bookmark, state.bookmarkedAt], [weights.outbox, state.outboxAt]] as const)
    .filter((entry): entry is readonly [number, Date] => entry[1] !== null)
    .sort((a, b) => b[0] - a[0] || b[1].getTime() - a[1].getTime())[0];
  if (positive) return signal(3, positive[0], positive[1]);
  if (state.readAt && !state.openedAt) return signal(4, weights.skip, state.readAt);
  return none();
}

/** 2^(−age/halfLife); timestamps after asOf count as age 0. */
export function decay(asOf: Date, at: Date, halfLifeDays: number): number {
  const days = Math.max(0, asOf.getTime() - at.getTime()) / 86_400_000;
  return days / halfLifeDays >= 1075 ? 0 : 2 ** (-days / halfLifeDays);
}

export interface TargetPreference { preference: number; signals: number; deviation: number | null }

/**
 * Preferences of all targets of one type. `entries` lists every (article, target) pair; offsets count as that many
 * extra own +1 votes. The deviation of the smoothed rate from the type's average is ranked separately among
 * positive and negative deviations, giving −1..+1.
 */
export function computePreferences(entries: readonly { target: string; state: ArticleState }[], offsets: ReadonlyMap<string, number>, asOf: Date, halfLifeDays = DEFAULT_PREFERENCE_HALF_LIFE_DAYS, weights: SignalWeights = DEFAULT_SIGNAL_WEIGHTS): Map<string, TargetPreference> {
  const totals = new Map<string, { n: number; e: number; signals: number }>();
  const total = (target: string) => totals.get(target) ?? totals.set(target, { n: 0, e: 0, signals: 0 }).get(target)!;
  let baseN = 0, baseE = 0;
  for (const { target, state } of entries) {
    const c = articleContribution(state, weights);
    const t = total(target);
    if (!c.exposed) continue;
    const d = decay(asOf, c.exposureAt!, halfLifeDays);
    t.n += c.value * d; t.e += d; if (c.stage < 5) t.signals++;
    baseN += c.value * d; baseE += d;
  }
  for (const [target, offset] of offsets) { const t = total(target); t.n += offset * weights.target; t.e += Math.abs(offset); }
  const base = baseE > 0 ? baseN / baseE : 0;
  const deviations = new Map<string, number>();
  for (const [target, t] of totals) {
    if (!(t.e > 0)) continue;
    const d = (t.n + PREFERENCE_SMOOTHING * base) / (t.e + PREFERENCE_SMOOTHING) - base;
    deviations.set(target, Math.abs(d) < DEVIATION_EPSILON ? 0 : d);
  }
  const positive = [...deviations.values()].filter(d => d > 0), negative = [...deviations.values()].filter(d => d < 0);
  const result = new Map<string, TargetPreference>();
  for (const [target, t] of totals) {
    const d = deviations.get(target) ?? null;
    const preference = d === null || d === 0 ? 0 : d > 0 ? positive.filter(x => x <= d).length / positive.length : -negative.filter(x => x >= d).length / negative.length;
    result.set(target, { preference, signals: t.signals, deviation: d });
  }
  return result;
}
