import { usageBuckets, type UsageBucket } from './settings.js';

/** Highest concurrency the settings accept: more parallel requests than this only trips provider rate limits. */
export const maxBucketConcurrency = 8;
/** Largest daily request count the database column holds. */
export const maxDailyRequests = 2147483647;

/** What the settings may change per usage bucket, and whether anything runs through the bucket at all. */
export type BucketPolicy = {
  /** false: the bucket has no daily limit by product decision (JEV classifier) or nothing to limit. */
  dailyEditable: boolean;
  concurrencyEditable: boolean;
  /** false: no code path admits requests in this bucket yet, so a limit would have no effect. */
  inUse: boolean;
};

export const bucketPolicies: Record<UsageBucket, BucketPolicy> = {
  automatic: { dailyEditable: true, concurrencyEditable: true, inUse: true },
  interactive: { dailyEditable: true, concurrencyEditable: true, inUse: true },
  classifier: { dailyEditable: false, concurrencyEditable: true, inUse: true },
  transcription: { dailyEditable: false, concurrencyEditable: false, inUse: false },
};

/** Partial update of one bucket: only the keys present change. */
export type BudgetPatch = { dailyRequests?: number | null; concurrency?: number };

const wholeNumber = (value: unknown, min: number, max: number): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max;

/**
 * Validates an edit of one bucket: daily limit is null (unlimited) or at least 1, concurrency is 1..8.
 * The classifier accepts only `dailyRequests: null`, which clears a limit left over from an older setup.
 * Throws RangeError with a short reason.
 */
export function validateBudgetPatch(bucket: UsageBucket, patch: BudgetPatch): BudgetPatch {
  if (!(usageBuckets as readonly string[]).includes(bucket)) throw new RangeError('Unknown bucket');
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new RangeError('Invalid budget');
  const keys = Object.keys(patch);
  if (!keys.length || keys.some(key => key !== 'dailyRequests' && key !== 'concurrency')) throw new RangeError('Invalid budget');
  const policy = bucketPolicies[bucket];
  if (!policy.inUse) throw new RangeError('Bucket is not in use');
  if ('dailyRequests' in patch) {
    const daily = patch.dailyRequests;
    if (daily !== null && !wholeNumber(daily, 1, maxDailyRequests)) throw new RangeError('Daily limit must be at least 1, or null for unlimited');
    if (daily !== null && !policy.dailyEditable) throw new RangeError('This bucket has no daily limit');
  }
  if ('concurrency' in patch) {
    if (!wholeNumber(patch.concurrency, 1, maxBucketConcurrency)) throw new RangeError(`Concurrency must be 1 to ${maxBucketConcurrency}`);
    if (!policy.concurrencyEditable) throw new RangeError('This bucket has no concurrency setting');
  }
  return patch;
}
