export type ScoreContext = { includeTitle: boolean; includeContent: boolean; includeCategory: boolean; includeTagWeights: boolean; includeSourceWeight: boolean; includeCategoryWeight: boolean };
/** `autoSummaryMinScore`: a new result at or above it requests a summary when the article has none; null disables that. */
export type ScoreDefinitionInput = ScoreContext & { name: string; description: string; prompt: string; active: boolean; autoSummaryMinScore: number | null;
  /** Lower is better: high values coloured red, and the total counts 100 − value. Optional, false when absent. */
  lowerIsBetter?: boolean;
  /** Share in the total, 0–5 (0 leaves it out). Optional, 1 when absent. */
  weight?: number };
/** `model`: rated by a model with the prompt; `composite`: the total (Gesamtwert), computed from the model scores. */
export type ScoreKind = 'model' | 'composite';
export type ScoreDefinition = ScoreDefinitionInput & { id: string; kind: ScoreKind; deletedAt: Date | null };
export const MAX_SCORE_WEIGHT = 5;

/** Total of model scores: weighted mean, lower-is-better ones as 100 − value; null without any weighted value. */
export function compositeValue(parts: readonly { value: number | null; weight: number; lowerIsBetter: boolean }[]): number | null {
  let sum = 0, weights = 0;
  for (const part of parts) {
    if (part.value === null || !(part.weight > 0)) continue;
    sum += part.weight * (part.lowerIsBetter ? 100 - part.value : part.value); weights += part.weight;
  }
  return weights > 0 ? Math.min(100, Math.max(0, sum / weights)) : null;
}
export type ArticleScore = { articleId: string; scoreId: string; value: number; calculatedAt: Date; contentRevision: number; assignmentRevision: number; condensed: boolean; limited: boolean };

export function validateScore(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 100) throw new RangeError("score must be a finite number between 0 and 100");
  return value;
}

export function validateScoreDefinition(input: ScoreDefinitionInput): ScoreDefinitionInput {
  if (!input || typeof input.name !== "string" || !input.name.trim() || typeof input.prompt !== "string" || !input.prompt.trim() || typeof input.description !== "string" || [input.active, input.includeTitle, input.includeContent, input.includeCategory, input.includeTagWeights, input.includeSourceWeight, input.includeCategoryWeight].some(value => typeof value !== "boolean")) throw new RangeError("invalid score definition");
  if (input.autoSummaryMinScore !== null) validateScore(input.autoSummaryMinScore);
  if (input.lowerIsBetter !== undefined && typeof input.lowerIsBetter !== 'boolean') throw new RangeError("invalid score definition");
  if (input.weight !== undefined && (typeof input.weight !== 'number' || !Number.isFinite(input.weight) || input.weight < 0 || input.weight > MAX_SCORE_WEIGHT)) throw new RangeError("invalid score definition");
  return input;
}

/** Five descriptive levels, index 0..4, mapped to 0/25/50/75/100. */
export type ScoreLevels = readonly [string, string, string, string, string];
export const defaultScoreLevels: ScoreLevels = ['0 – trifft nicht zu', '25 – trifft kaum zu', '50 – trifft teilweise zu', '75 – trifft überwiegend zu', '100 – trifft voll zu'];

export function validateScoreLevels(value: unknown): ScoreLevels | null {
  if (value === null || value === undefined) return null;
  if (!Array.isArray(value) || value.length !== 5 || value.some(item => typeof item !== 'string' || !item.trim() || item.length > 400)) throw new RangeError('score levels must be five non-empty texts of at most 400 characters');
  return value.map(item => item.trim()) as unknown as ScoreLevels;
}
