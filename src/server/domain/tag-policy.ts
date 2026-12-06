export const AUTOMATIC_TAG_CATALOG_LIMIT = 100;
export const NEW_TAGS_PER_ARTICLE = 3;
export const TAG_CLEANUP_TARGET = 80;

/** Manual tags may exceed the cap; that does not make existing tags unavailable to the model. */
export function automaticTagSlots(activeTags: number): number {
  return Math.max(0, Math.min(NEW_TAGS_PER_ARTICLE, AUTOMATIC_TAG_CATALOG_LIMIT - activeTags));
}
