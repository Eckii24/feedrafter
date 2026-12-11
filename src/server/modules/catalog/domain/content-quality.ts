/**
 * Quality verdicts for published article text. `uncertain` and `unassessed`
 * text was actually found and is processed downstream, but is never presented
 * as verified complete. `metadata` is no article text at all, only title,
 * source and any feed teaser: enough for category, tags and scores, never
 * summarized. `unusable` text is never published.
 */
export const processableContentQualities = ['usable', 'uncertain', 'unassessed', 'metadata'] as const;
export type ContentQuality = typeof processableContentQualities[number];
export function isProcessableContentQuality(quality: unknown): quality is ContentQuality {
  return typeof quality === 'string' && (processableContentQualities as readonly string[]).includes(quality);
}
/** SQL literal list for raw queries. */
export const processableContentQualitySql = processableContentQualities.map(value => `'${value}'`).join(', ');
/** Summaries need actual article text; metadata-only content is not summarized. */
export const summarizableContentQualities = processableContentQualities.filter(quality => quality !== 'metadata');
export function isSummarizableContentQuality(quality: unknown): boolean {
  return summarizableContentQualities.some(value => value === quality);
}
