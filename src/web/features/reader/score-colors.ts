import { defaultScoreColors, scoreLevel, type ScoreColors, type ScoreLevel, type ScoreThresholds } from '../../../shared/grouping';

/**
 * The five colour levels of a score value, 0 to 4 (red to green by default), as CSS classes. The colours themselves
 * are chosen in the settings and live in the custom properties `--score-0` … `--score-4` on the root element
 * (style.css holds the defaults, `applyScoreColors` the chosen ones). Badges mix the colour with the surface and the
 * text colour, so they stay readable in both themes. A score with inverted colours turns level k into colour 4 − k.
 */
const badges = ['score-badge score-level-0', 'score-badge score-level-1', 'score-badge score-level-2', 'score-badge score-level-3', 'score-badge score-level-4'] as const;
const dots = ['score-dot score-level-0', 'score-dot score-level-1', 'score-dot score-level-2', 'score-dot score-level-3', 'score-dot score-level-4'] as const;
/** Names of the default colours; the levels keep them as names when other colours are chosen. */
export const colorNames = ['Rot', 'Orange', 'Gelb', 'Hellgrün', 'Grün'] as const;

export function colorOf(level: ScoreLevel, invert = false): ScoreLevel { return (invert ? 4 - level : level) as ScoreLevel; }
export const badgeTone = (value: number, thresholds: ScoreThresholds, invert = false) => badges[colorOf(scoreLevel(value, thresholds), invert)];
export const dotTone = (value: number, thresholds: ScoreThresholds, invert = false) => dots[colorOf(scoreLevel(value, thresholds), invert)];
export const levelDot = (level: ScoreLevel, invert = false) => dots[colorOf(level, invert)];

/** Sets the chosen colours on the root element; every badge and dot follows at once. */
export function applyScoreColors(colors: ScoreColors = defaultScoreColors) {
  colors.forEach((color, level) => document.documentElement.style.setProperty(`--score-${level}`, color));
}

/** "ab 80", "60 bis unter 80", …, "unter 20" for the levels 4..0. */
export function levelRange(level: ScoreLevel, thresholds: ScoreThresholds): string {
  const fmt = (value: number) => value.toLocaleString('de-DE', { maximumFractionDigits: 2 });
  if (level === 0) return `unter ${fmt(thresholds[0])}`;
  if (level === 4) return `ab ${fmt(thresholds[3])}`;
  return `${fmt(thresholds[level - 1]!)} bis unter ${fmt(thresholds[level]!)}`;
}
