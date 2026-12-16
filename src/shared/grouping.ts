// Grouping of the reader list: shared by the API (group counts, list restriction) and the reader UI.

export type GroupBy = 'category' | 'source' | 'tag' | 'score' | 'day';
export const groupByValues: readonly GroupBy[] = ['category', 'source', 'tag', 'score', 'day'];

/**
 * Score colour levels 0–4 (red → green) from four ascending lower bounds, stored in the settings: level 0 below the
 * first bound, level 4 from the last. A score with inverted colours maps level k to colour 4 − k.
 */
export type ScoreThresholds = readonly [number, number, number, number];
export const defaultScoreThresholds: ScoreThresholds = [20, 40, 60, 80];
export type ScoreLevel = 0 | 1 | 2 | 3 | 4;
export function scoreLevel(value: number, thresholds: ScoreThresholds): ScoreLevel {
  return thresholds.filter(bound => value >= bound).length as ScoreLevel;
}

/**
 * Bands of a grouping by score: steps of ten, `9` = 90–100 down to `0` = 0–9, highest first, then `none` (no value).
 */
export type ScoreBand = '9' | '8' | '7' | '6' | '5' | '4' | '3' | '2' | '1' | '0' | 'none';
export const scoreBands: readonly ScoreBand[] = ['9', '8', '7', '6', '5', '4', '3', '2', '1', '0', 'none'];
export function scoreBand(value: number | null | undefined): ScoreBand {
  return value == null ? 'none' : String(Math.min(9, Math.max(0, Math.floor(value / 10)))) as ScoreBand;
}
/** Value range of a band: `[min, max)`; the top band includes 100 (max null = open). */
export function bandRange(band: Exclude<ScoreBand, 'none'>): [number, number | null] {
  const step = Number(band);
  return [step * 10, step === 9 ? null : (step + 1) * 10];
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
 * One group as a list restriction: `category:<id>`, `source:<id>`, `tag:<id>` (or `…:none` for articles without one),
 * `score:<scoreId>:<band>` (band 0–9 or none) and `day:<YYYY-MM-DD>` (calendar day of the article date in the
 * request's time zone). The API pattern and the parser below accept exactly these.
 */
export const groupKeyPattern = `^((category|source|tag):(${uuidPattern}|none)|score:${uuidPattern}:([0-9]|none)|day:[0-9]{4}-[0-9]{2}-[0-9]{2})$`;

export type GroupKey =
  | { by: 'category' | 'source' | 'tag'; id: string | null }
  | { by: 'score'; scoreId: string; band: ScoreBand }
  | { by: 'day'; day: string };

/** IANA time zone names as the API accepts them (the server checks them against PostgreSQL's list). */
export const timeZonePattern = '^[A-Za-z][A-Za-z0-9_+-]*(/[A-Za-z0-9_+-]+){0,2}$';

export function parseGroupKey(key: string): GroupKey | null {
  if (!new RegExp(groupKeyPattern).test(key)) return null;
  const [by, a, b] = key.split(':') as [GroupBy, string, string | undefined];
  if (by === 'score') return { by, scoreId: a.toLowerCase(), band: b as ScoreBand };
  if (by === 'day') {
    // Real calendar days only (no 2026-02-30).
    const time = Date.parse(`${a}T00:00:00Z`);
    return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === a ? { by, day: a } : null;
  }
  return { by, id: a === 'none' ? null : a.toLowerCase() };
}
