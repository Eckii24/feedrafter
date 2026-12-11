import type { ModelReference, ModelRole } from '../../../shared/settings.js';

export type ModelUsageBucket = 'automatic' | 'interactive' | 'classifier';
export type ReservationIntent = ModelReference & { bucket: ModelUsageBucket; role: ModelRole; taskId?: string; turnId?: string };
export type UsageReservation = { id: string; ownerToken: string; bucket: ModelUsageBucket; dayUtc: string };
export type AdmissionResult = { admitted: true; reservation: UsageReservation } | { admitted: false; reason: 'daily_limit' | 'concurrency_limit' };
export type TerminalUsage = {
  status: 'succeeded' | 'failed' | 'uncertain';
  inputTokens: number | null;
  outputTokens: number | null;
  costUsd: number | null;
  /** 'provider' means every non-null token count was independently reported by the provider. */
  tokensSource: 'provider' | 'unknown';
  costSource: 'provider' | 'unknown';
  outcomeCode: string | null;
};

/** Operator ceiling on one bucket from the server environment; null on a dimension means no ceiling there. */
export type BucketCeiling = { daily: number | null; concurrency: number | null };

/**
 * The limit admission enforces: the stricter of the database budget (what the settings UI edits)
 * and the optional environment ceiling. null on both sides means unlimited.
 */
export function effectiveLimit(budget: number | null, ceiling: number | null): number | null {
  if (ceiling === null) return budget;
  return budget === null ? ceiling : Math.min(budget, ceiling);
}
