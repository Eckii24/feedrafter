import { scoreLevel, type ScoreLevel, type ScoreThresholds } from '../shared/grouping';

/**
 * The five colour levels of a score value, red (0) to green (4), as Tailwind classes. A score with inverted colours
 * (less is better) turns level k into colour 4 − k. Both themes mirror these scales (style.css).
 */
const badges = ['bg-red-50 text-red-800 ring-red-200', 'bg-orange-50 text-orange-800 ring-orange-200', 'bg-amber-50 text-amber-900 ring-amber-200', 'bg-lime-50 text-lime-900 ring-lime-200', 'bg-emerald-50 text-emerald-800 ring-emerald-200'] as const;
const dots = ['bg-red-500', 'bg-orange-400', 'bg-amber-400', 'bg-lime-500', 'bg-emerald-500'] as const;
export const colorNames = ['Rot', 'Orange', 'Gelb', 'Hellgrün', 'Grün'] as const;

export function colorOf(level: ScoreLevel, invert = false): ScoreLevel { return (invert ? 4 - level : level) as ScoreLevel; }
export const badgeTone = (value: number, thresholds: ScoreThresholds, invert = false) => badges[colorOf(scoreLevel(value, thresholds), invert)];
export const dotTone = (value: number, thresholds: ScoreThresholds, invert = false) => dots[colorOf(scoreLevel(value, thresholds), invert)];
export const levelDot = (level: ScoreLevel, invert = false) => dots[colorOf(level, invert)];

/** "ab 80", "60 bis unter 80", …, "unter 20" for the levels 4..0. */
export function levelRange(level: ScoreLevel, thresholds: ScoreThresholds): string {
  const fmt = (value: number) => value.toLocaleString('de-DE', { maximumFractionDigits: 2 });
  if (level === 0) return `unter ${fmt(thresholds[0])}`;
  if (level === 4) return `ab ${fmt(thresholds[3])}`;
  return `${fmt(thresholds[level - 1]!)} bis unter ${fmt(thresholds[level]!)}`;
}
