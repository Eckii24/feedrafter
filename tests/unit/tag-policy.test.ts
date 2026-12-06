import { describe, expect, it } from 'vitest';
import { AUTOMATIC_TAG_CATALOG_LIMIT, DEFAULT_TAG_POLICY, NEW_TAGS_PER_ARTICLE, TAG_CLEANUP_TARGET, automaticTagSlots, tagPolicyProblem } from '../../src/shared/tag-policy.js';

describe('tag policy defaults', () => {
  it('keeps the previously fixed values', () => {
    expect([AUTOMATIC_TAG_CATALOG_LIMIT, NEW_TAGS_PER_ARTICLE, TAG_CLEANUP_TARGET]).toEqual([100, 3, 80]);
    expect(DEFAULT_TAG_POLICY).toEqual({ catalogLimit: 100, newTagsPerArticle: 3, cleanupTarget: 80 });
    expect(tagPolicyProblem(DEFAULT_TAG_POLICY)).toBeNull();
  });
});

describe('automaticTagSlots', () => {
  it('uses the defaults without a policy', () => {
    expect([0, 50, 97, 98, 99, 100, 150].map(count => automaticTagSlots(count))).toEqual([3, 3, 3, 2, 1, 0, 0]);
  });

  it('is capped by the per-article value and by the room left below the limit', () => {
    const policy = { catalogLimit: 20, newTagsPerArticle: 5 };
    expect([0, 10, 15, 17, 19, 20, 21, 500].map(count => automaticTagSlots(count, policy))).toEqual([5, 5, 5, 3, 1, 0, 0, 0]);
  });

  it('allows no new tags with a per-article value of 0', () => {
    expect(automaticTagSlots(0, { catalogLimit: 100, newTagsPerArticle: 0 })).toBe(0);
  });

  it('follows both bounds', () => {
    expect(automaticTagSlots(0, { catalogLimit: 10, newTagsPerArticle: 10 })).toBe(10);
    expect(automaticTagSlots(1, { catalogLimit: 10, newTagsPerArticle: 10 })).toBe(9);
    expect(automaticTagSlots(999, { catalogLimit: 1000, newTagsPerArticle: 10 })).toBe(1);
    expect(automaticTagSlots(1000, { catalogLimit: 1000, newTagsPerArticle: 10 })).toBe(0);
  });
});

describe('tagPolicyProblem', () => {
  const valid = { catalogLimit: 100, newTagsPerArticle: 3, cleanupTarget: 80 };
  it.each([
    [{ catalogLimit: 10, newTagsPerArticle: 0, cleanupTarget: 1 }],
    [{ catalogLimit: 1000, newTagsPerArticle: 10, cleanupTarget: 999 }],
    [{ catalogLimit: 11, newTagsPerArticle: 3, cleanupTarget: 10 }],
  ])('accepts boundary values %j', policy => expect(tagPolicyProblem(policy)).toBeNull());
  it.each([
    [{ catalogLimit: 9 }, /catalogLimit/], [{ catalogLimit: 1001 }, /catalogLimit/],
    [{ newTagsPerArticle: -1 }, /newTagsPerArticle/], [{ newTagsPerArticle: 11 }, /newTagsPerArticle/],
    [{ cleanupTarget: 0 }, /cleanupTarget/], [{ cleanupTarget: 100 }, /cleanupTarget/], [{ cleanupTarget: 150 }, /cleanupTarget/],
    [{ catalogLimit: 12.5 }, /integers/], [{ newTagsPerArticle: Number.NaN }, /integers/], [{ cleanupTarget: Number.POSITIVE_INFINITY }, /integers/],
  ])('rejects %j', (patch, message) => expect(tagPolicyProblem({ ...valid, ...patch })).toMatch(message));
});
