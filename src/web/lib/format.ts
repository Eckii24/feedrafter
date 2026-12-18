const relative = new Intl.RelativeTimeFormat('de-DE', { numeric: 'auto' });

/** Short German date for list rows; invalid or missing values read "Datum unbekannt". */
export function dateText(value: string | null): string {
  const time = value ? Date.parse(value) : Number.NaN;
  return Number.isNaN(time) ? 'Datum unbekannt' : new Date(time).toLocaleDateString('de-DE');
}
/** Like dateText, without the year when it is the current one ("4.12."): for narrow rows. */
export function shortDateText(value: string | null, now = new Date()): string {
  const time = value ? Date.parse(value) : Number.NaN;
  if (Number.isNaN(time)) return dateText(value);
  const date = new Date(time);
  return date.getFullYear() === now.getFullYear() ? `${date.getDate()}.${date.getMonth() + 1}.` : dateText(value);
}

const dateTimeFormat = new Intl.DateTimeFormat('de-DE', { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' });
/** "16.12.26, 14:03"; empty for invalid or missing values. */
export function dateTimeText(value: string | null | undefined): string {
  const time = value ? Date.parse(value) : Number.NaN;
  return Number.isNaN(time) ? '' : dateTimeFormat.format(time);
}
/** "12 s", "3 min", "2 h 5 min" between two timestamps; empty when one is missing or the order is wrong. */
export function durationText(from: string | null | undefined, to: string | null | undefined): string {
  const ms = from && to ? Date.parse(to) - Date.parse(from) : Number.NaN;
  if (!Number.isFinite(ms) || ms < 0) return '';
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.round(seconds / 60);
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h${minutes % 60 ? ` ${minutes % 60} min` : ''}`;
}

/** Time cost of a list row: a video's length as "4:05" / "1:02:03", an article's reading time as "6 min" ("< 1 min"). */
export function timeCostText(kind: 'article' | 'video', seconds: number | null | undefined): string {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0) return '';
  const whole = Math.round(seconds);
  if (kind === 'video') {
    const two = (n: number) => String(n).padStart(2, '0');
    const h = Math.floor(whole / 3600), m = Math.floor(whole / 60) % 60, s = whole % 60;
    return h ? `${h}:${two(m)}:${two(s)}` : `${m}:${two(s)}`;
  }
  return whole < 60 ? '< 1 min' : `${Math.round(whole / 60)} min`;
}

const dayFormat = new Intl.DateTimeFormat('de-DE', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
/** The local calendar day `offset` days from now, as YYYY-MM-DD. */
function localDay(offset: number, now: Date): string {
  const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset);
  return `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`;
}
/** Label of a day group (YYYY-MM-DD in local time): "Heute", "Gestern", else "Mo., 14. Dez. 2026". */
export function dayLabel(day: string, now = new Date()): string {
  if (day === localDay(0, now)) return 'Heute';
  if (day === localDay(-1, now)) return 'Gestern';
  const [y, m, d] = day.split('-').map(Number);
  return dayFormat.format(new Date(y!, m! - 1, d!));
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

const contributionFormat = new Intl.NumberFormat('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2, signDisplay: 'exceptZero' });
const minus = (text: string) => text.replace('-', '\u2212');

const preferenceFormat = new Intl.NumberFormat('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2, signDisplay: 'exceptZero' });
/** Personal preference (−1..+1) as a signed German decimal: "+0,75", "−1,00", "0,00". */
export const signedPreference = (value: number): string => minus(preferenceFormat.format(value));
/** Evidence behind a preference: "1 Signal", "4 Signale". */
export const signalCount = (count: number): string => count === 1 ? '1 Signal' : `${count} Signale`;
/** Contribution of one vote to a weight, two decimals: "+0,50", "−0,25", "0,00". */
export const signedContribution = (value: number): string => minus(contributionFormat.format(value));
