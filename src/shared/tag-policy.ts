/** Defaults of the configurable tag policy (`app_settings.tag_*`); the stored values win. */
export const AUTOMATIC_TAG_CATALOG_LIMIT = 100;
export const NEW_TAGS_PER_ARTICLE = 3;
export const TAG_CLEANUP_TARGET = 80;

export type TagPolicy = { catalogLimit: number; newTagsPerArticle: number; cleanupTarget: number };
export const DEFAULT_TAG_POLICY: TagPolicy = { catalogLimit: AUTOMATIC_TAG_CATALOG_LIMIT, newTagsPerArticle: NEW_TAGS_PER_ARTICLE, cleanupTarget: TAG_CLEANUP_TARGET };
/** Inclusive bounds; the same ranges are enforced by check constraints in the database. */
export const TAG_POLICY_BOUNDS = { catalogLimit: { min: 10, max: 1000 }, newTagsPerArticle: { min: 0, max: 10 } } as const;

/** Returns a problem description for an invalid policy (English; the UI words its own messages), else null. */
export function tagPolicyProblem(policy: TagPolicy): string | null {
  const { catalogLimit, newTagsPerArticle, cleanupTarget } = policy;
  const { catalogLimit: limit, newTagsPerArticle: perArticle } = TAG_POLICY_BOUNDS;
  if (![catalogLimit, newTagsPerArticle, cleanupTarget].every(Number.isInteger)) return 'Tag policy values must be integers';
  if (catalogLimit < limit.min || catalogLimit > limit.max) return `catalogLimit must be between ${limit.min} and ${limit.max}`;
  if (newTagsPerArticle < perArticle.min || newTagsPerArticle > perArticle.max) return `newTagsPerArticle must be between ${perArticle.min} and ${perArticle.max}`;
  if (cleanupTarget < 1 || cleanupTarget >= catalogLimit) return 'cleanupTarget must be at least 1 and below catalogLimit';
  return null;
}

/** Manual tags may exceed the cap; that does not make existing tags unavailable to the model. */
export function automaticTagSlots(activeTags: number, policy: Pick<TagPolicy, 'catalogLimit' | 'newTagsPerArticle'> = DEFAULT_TAG_POLICY): number {
  return Math.max(0, Math.min(policy.newTagsPerArticle, policy.catalogLimit - activeTags));
}
