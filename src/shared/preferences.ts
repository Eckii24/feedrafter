/** Strengths of explicit votes and implicit reader signals in the personal preference (see docs/architecture.md). */
export type SignalWeights = {
  /** A vote on one source, category or tag. */ target: number;
  /** A thumbs-up/down on the whole article. */ article: number;
  summaryOpened: number;
  /** The raw text (article content) expanded in the reader. */ contentOpened: number;
  favorite: number;
  /** An active bookmark (reading list), from the time it was set. */ bookmark: number;
  /** Marked for the outbox (Weitergeben), also after pick-up. */
  outbox: number;
  /** Read without opening; never positive. */ skip: number;
};
export const DEFAULT_SIGNAL_WEIGHTS: Readonly<SignalWeights> = Object.freeze({ target: 5, article: 3, summaryOpened: 0.5, contentOpened: 0.5, favorite: 1, bookmark: 1.5, outbox: 1.5, skip: -1 });
export const SIGNAL_WEIGHT_KEYS = ['target', 'article', 'summaryOpened', 'contentOpened', 'favorite', 'bookmark', 'outbox', 'skip'] as const satisfies readonly (keyof SignalWeights)[];

/** Throws unless the value is a finite number within its allowed sign: votes > 0, positive signals ≥ 0, skip ≤ 0. */
export function validateSignalWeight(key: keyof SignalWeights, value: number): void {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new RangeError(`Invalid ${key} weight`);
  if ((key === 'target' || key === 'article') && !(value > 0)) throw new RangeError(`Invalid ${key} weight`);
  if (key === 'skip' ? value > 0 : value < 0) throw new RangeError(`Invalid ${key} weight`);
}
