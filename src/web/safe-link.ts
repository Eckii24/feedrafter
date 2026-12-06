/** The URL as a safe `href` (http or https only), or null: `javascript:`, `data:`, relative and invalid values never become links. */
export function safeLink(value: string | null): string | null {
  if (!value) return null;
  try { const url = new URL(value); return ['http:', 'https:'].includes(url.protocol) ? url.href : null; } catch { return null; }
}
