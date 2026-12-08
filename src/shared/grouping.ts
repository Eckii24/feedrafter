// Grouping of the reader list: shared by the API (group counts, list restriction) and the reader UI.

export type GroupBy = 'category' | 'source' | 'tag' | 'score';
export const groupByValues: readonly GroupBy[] = ['category', 'source', 'tag', 'score'];

/**
 * Score colour levels 0–4 (red → green) from four ascending lower bounds, stored in the settings: level 0 below the
 * first bound, level 4 from the last. A score with inverted colours maps level k to colour 4 − k. The same levels are
 * the bands of a grouping by score, highest first, then `none` (no value).
 */
export type ScoreThresholds = readonly [number, number, number, number];
export const defaultScoreThresholds: ScoreThresholds = [20, 40, 60, 80];
export type ScoreLevel = 0 | 1 | 2 | 3 | 4;
export type ScoreBand = '4' | '3' | '2' | '1' | '0' | 'none';
export const scoreBands: readonly ScoreBand[] = ['4', '3', '2', '1', '0', 'none'];
export function scoreLevel(value: number, thresholds: ScoreThresholds): ScoreLevel {
  return thresholds.filter(bound => value >= bound).length as ScoreLevel;
}
export function scoreBand(value: number | null | undefined, thresholds: ScoreThresholds): ScoreBand {
  return value == null ? 'none' : String(scoreLevel(value, thresholds)) as ScoreBand;
}
/** Value range of a band: `[min, max)`; null bounds are open. */
export function bandRange(band: Exclude<ScoreBand, 'none'>, thresholds: ScoreThresholds): [number | null, number | null] {
  const level = Number(band);
  return [level === 0 ? null : thresholds[level - 1]!, level === 4 ? null : thresholds[level]!];
}
/** Four finite, strictly ascending bounds in (0, 100]; otherwise null. */
export function validThresholds(value: unknown): ScoreThresholds | null {
  if (!Array.isArray(value) || value.length !== 4 || !value.every(item => typeof item === 'number' && Number.isFinite(item))) return null;
  const [a, b, c, d] = value as number[];
  return a! > 0 && a! < b! && b! < c! && c! < d! && d! <= 100 ? [a!, b!, c!, d!] : null;
}

/** One colour per level 0–4 as `#rrggbb`, chosen in the settings. The defaults are red, orange, yellow, light green, green. */
export type ScoreColors = readonly [string, string, string, string, string];
export const defaultScoreColors: ScoreColors = ['#fb2c36', '#ff8904', '#ffba00', '#7ccf00', '#00bc7d'];
export const scoreColorPattern = '^#[0-9a-f]{6}$';
/** Five `#rrggbb` colours (any case, stored lower case); otherwise null. */
export function validColors(value: unknown): ScoreColors | null {
  if (!Array.isArray(value) || value.length !== 5 || !value.every(item => typeof item === 'string' && /^#[0-9a-fA-F]{6}$/.test(item))) return null;
  return value.map(item => (item as string).toLowerCase()) as unknown as ScoreColors;
}

const uuidPattern = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}';
/**
 * One group as a list restriction: `category:<id>`, `source:<id>`, `tag:<id>` (or `…:none` for articles without one)
 * and `score:<scoreId>:<band>` (band 0–4 or none). The API pattern and the parser below accept exactly these.
 */
export const groupKeyPattern = `^((category|source|tag):(${uuidPattern}|none)|score:${uuidPattern}:(0|1|2|3|4|none))$`;

export type GroupKey =
  | { by: 'category' | 'source' | 'tag'; id: string | null }
  | { by: 'score'; scoreId: string; band: ScoreBand };

export function parseGroupKey(key: string): GroupKey | null {
  if (!new RegExp(groupKeyPattern).test(key)) return null;
  const [by, a, b] = key.split(':') as [GroupBy, string, string | undefined];
  if (by === 'score') return { by, scoreId: a.toLowerCase(), band: b as ScoreBand };
  return { by, id: a === 'none' ? null : a.toLowerCase() };
}
