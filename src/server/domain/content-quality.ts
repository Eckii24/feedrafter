/**
 * Quality verdicts for published article text. `uncertain` and `unassessed`
 * text was actually found and is processed downstream, but is never presented
 * as verified complete. `unusable` text is never published.
 */
export const processableContentQualities = ['usable', 'uncertain', 'unassessed'] as const;
export type ContentQuality = typeof processableContentQualities[number];
export function isProcessableContentQuality(quality: unknown): quality is ContentQuality {
  return typeof quality === 'string' && (processableContentQualities as readonly string[]).includes(quality);
}
/** SQL literal list for raw queries. */
export const processableContentQualitySql = processableContentQualities.map(value => `'${value}'`).join(', ');
