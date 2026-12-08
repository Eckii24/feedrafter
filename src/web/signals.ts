import { mutation, request } from './api';

const reported = new Set<string>();

/**
 * Implicit feedback: the first expansion of an article or of its summary. Sent in the background at most once per
 * article and page load; the server keeps only the first time anyway. Offline or failed reports are dropped, never retried.
 */
export function reportOpened(articleId: string, what: 'opened' | 'summary-opened', online: boolean): void {
  const key = `${what}:${articleId}`;
  if (!online || reported.has(key)) return;
  reported.add(key);
  request(`/api/v1/articles/${encodeURIComponent(articleId)}/${what}`, mutation('POST', {})).catch(() => { /* best effort */ });
}
