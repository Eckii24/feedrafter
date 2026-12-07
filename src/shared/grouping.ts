// Grouping of the reader list: shared by the API (group counts, list restriction) and the reader UI.

export type GroupBy = 'category' | 'source' | 'tag' | 'score';
export const groupByValues: readonly GroupBy[] = ['category', 'source', 'tag', 'score'];

/** Score bands, highest first. The same thresholds colour the score badges and dots in the list. */
export type ScoreBand = 'high' | 'mid' | 'low' | 'none';
export const scoreBands: readonly ScoreBand[] = ['high', 'mid', 'low', 'none'];
export const scoreBandMin = { high: 70, mid: 40 } as const;
export function scoreBand(value: number | null | undefined): ScoreBand {
  if (value == null) return 'none';
  return value >= scoreBandMin.high ? 'high' : value >= scoreBandMin.mid ? 'mid' : 'low';
}

const uuidPattern = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}';
/**
 * One group as a list restriction: `category:<id>`, `source:<id>`, `tag:<id>` (or `…:none` for articles without one)
 * and `score:<scoreId>:<band>`. The API pattern and the parser below accept exactly these.
 */
export const groupKeyPattern = `^((category|source|tag):(${uuidPattern}|none)|score:${uuidPattern}:(high|mid|low|none))$`;

export type GroupKey =
  | { by: 'category' | 'source' | 'tag'; id: string | null }
  | { by: 'score'; scoreId: string; band: ScoreBand };

export function parseGroupKey(key: string): GroupKey | null {
  if (!new RegExp(groupKeyPattern).test(key)) return null;
  const [by, a, b] = key.split(':') as [GroupBy, string, string | undefined];
  if (by === 'score') return { by, scoreId: a.toLowerCase(), band: b as ScoreBand };
  return { by, id: a === 'none' ? null : a.toLowerCase() };
}
