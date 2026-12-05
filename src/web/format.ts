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
