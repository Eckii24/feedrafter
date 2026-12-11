import { describe, expect, it } from 'vitest';
import { bucketPolicies, maxBucketConcurrency, validateBudgetPatch } from '../../src/shared/budgets.js';
import { utcDays } from '../../src/server/modules/system/http/budgets.js';

describe('validateBudgetPatch', () => {
  it('accepts a daily limit of at least 1, null for unlimited, and concurrency 1 to 8', () => {
    expect(validateBudgetPatch('automatic', { dailyRequests: 1 })).toEqual({ dailyRequests: 1 });
    expect(validateBudgetPatch('automatic', { dailyRequests: null })).toEqual({ dailyRequests: null });
    expect(validateBudgetPatch('interactive', { dailyRequests: 2147483647, concurrency: maxBucketConcurrency })).toEqual({ dailyRequests: 2147483647, concurrency: 8 });
    expect(validateBudgetPatch('classifier', { concurrency: 1 })).toEqual({ concurrency: 1 });
  });

  it.each([
    [{ dailyRequests: 0 }], [{ dailyRequests: -3 }], [{ dailyRequests: 1.5 }], [{ dailyRequests: 2147483648 }], [{ dailyRequests: Number.NaN }], [{ dailyRequests: Infinity }],
    [{ dailyRequests: '5' }], [{ dailyRequests: undefined }],
    [{ concurrency: 0 }], [{ concurrency: 9 }], [{ concurrency: 2.5 }], [{ concurrency: null }], [{ concurrency: '2' }],
    [{}], [{ other: 1 }], [{ concurrency: 2, other: 1 }], [[]], [null], ['x'],
  ])('rejects %j', patch => {
    expect(() => validateBudgetPatch('automatic', patch as never)).toThrow(RangeError);
  });

  it('rejects an unknown bucket', () => {
    expect(() => validateBudgetPatch('nope' as never, { concurrency: 2 })).toThrow('Unknown bucket');
  });

  it('gives the classifier no daily limit but lets a leftover one be cleared', () => {
    expect(() => validateBudgetPatch('classifier', { dailyRequests: 100 })).toThrow('no daily limit');
    expect(validateBudgetPatch('classifier', { dailyRequests: null })).toEqual({ dailyRequests: null });
    expect(bucketPolicies.classifier).toEqual({ dailyEditable: false, concurrencyEditable: true, inUse: true });
  });

  it('rejects every edit of the bucket nothing runs through', () => {
    for (const patch of [{ dailyRequests: 5 }, { dailyRequests: null }, { concurrency: 2 }]) expect(() => validateBudgetPatch('transcription', patch)).toThrow('not in use');
  });
});

describe('utcDays', () => {
  it('lists the UTC days ending today, newest first, across month and year boundaries', () => {
    expect(utcDays(new Date('2026-01-02T23:59:59Z'), 4)).toEqual(['2026-01-02', '2026-01-01', '2025-12-31', '2025-12-30']);
    expect(utcDays(new Date('2026-03-01T00:00:00Z'), 2)).toEqual(['2026-03-01', '2026-02-28']);
    expect(utcDays(new Date('2024-03-01T05:00:00Z'), 2)).toEqual(['2024-03-01', '2024-02-29']);
    expect(utcDays(new Date('2026-05-10T12:00:00Z'), 1)).toEqual(['2026-05-10']);
  });

  it('counts the day in UTC regardless of the local time zone offset of the instant', () => {
    // 2026-03-10 23:30 at UTC-5 is already the 11th in UTC.
    expect(utcDays(new Date('2026-03-10T23:30:00-05:00'), 1)).toEqual(['2026-03-11']);
  });
});
