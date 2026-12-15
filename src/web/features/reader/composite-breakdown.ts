import { compositeValue } from '../../../shared/scores.js';
import { formatScore } from './formatScore.js';

export type ScoreDefinitionView = { id: string; name: string; lowerIsBetter?: boolean; weight?: number; kind?: 'model' | 'composite' };
export type ListScoreResult = { scoreTargetId: string; value: number | null; stale: boolean | null; latestTask: { state: string } | null;
  /** Total only: a weighted score is still being calculated. */
  provisional?: boolean };

/**
 * How the total of an article is made up, from the model scores in `all`: one line per weighted score with its value
 * (turned for lower-is-better ones) and weight, then the result. Null without a weighted value.
 */
export function compositeBreakdown(all: readonly ScoreDefinitionView[], scores: readonly ListScoreResult[]): { lines: string[]; value: number } | null {
  const parts = all.filter(definition => definition.kind !== 'composite' && (definition.weight ?? 1) > 0).map(definition => {
    const value = scores.find(item => item.scoreTargetId === definition.id)?.value ?? null;
    return { definition, value, weight: definition.weight ?? 1, lowerIsBetter: !!definition.lowerIsBetter };
  });
  const value = compositeValue(parts);
  if (value === null) return null;
  const weight = new Intl.NumberFormat('de-DE', { maximumFractionDigits: 1 });
  const lines = parts.map(({ definition, value: part, weight: w, lowerIsBetter }) => part === null
    ? `${definition.name}: fehlt`
    : `${definition.name}: ${formatScore(part)}${lowerIsBetter ? ` → ${formatScore(100 - part)} (niedriger ist besser)` : ''} × ${weight.format(w)}`);
  return { lines, value };
}
