const relative = new Intl.RelativeTimeFormat('de-DE', { numeric: 'auto' });

/** Short German date for list rows; invalid or missing values read "Datum unbekannt". */
export function dateText(value: string | null): string {
  const time = value ? Date.parse(value) : Number.NaN;
  return Number.isNaN(time) ? 'Datum unbekannt' : new Date(time).toLocaleDateString('de-DE');
}

/** "vor 3 Minuten"; used for activity timestamps. */
export function relativeTime(value: string | null, now = Date.now()): string {
  const time = value ? Date.parse(value) : Number.NaN;
  if (Number.isNaN(time)) return '';
  const seconds = Math.round((time - now) / 1000);
  if (Math.abs(seconds) < 45) return 'gerade eben';
  const units: [Intl.RelativeTimeFormatUnit, number][] = [['day', 86400], ['hour', 3600], ['minute', 60]];
  const [unit, size] = units.find(([, size]) => Math.abs(seconds) >= size) ?? ['minute', 60];
  return relative.format(Math.round(seconds / size), unit);
}

const weightFormat = new Intl.NumberFormat('de-DE', { maximumFractionDigits: 1, signDisplay: 'exceptZero' });
const contributionFormat = new Intl.NumberFormat('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2, signDisplay: 'exceptZero' });
const minus = (text: string) => text.replace('-', '\u2212');

/** Total weight of a vote target as a small signed German decimal: "+1,8", "−0,5", "0". */
export const signedWeight = (value: number): string => minus(weightFormat.format(value));
/** Contribution of one vote to a weight, two decimals: "+0,50", "−0,25", "0,00". */
export const signedContribution = (value: number): string => minus(contributionFormat.format(value));
