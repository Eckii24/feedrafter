import { idForm, readCategory } from './schemas.js';

type Request = (path: string, init: RequestInit, signal: AbortSignal) => Promise<string>;

/** Marks exactly the given IDs read via `edit-tag`; never a feed-wide mark-all-as-read. */
export async function sendExactReadAcknowledgement(
  request: Request, authorization: string, ids: readonly string[], signal: AbortSignal,
): Promise<void> {
  const form = idForm(ids);
  const headers = { Authorization: authorization };
  // FreshRSS answers with the token plus a trailing newline; only surrounding whitespace is tolerated.
  const token = (await request('/reader/api/0/token', { method: 'GET', headers }, signal)).trim();
  if (!token || token.length > 4096 || /\s/.test(token)) throw new Error('Invalid FreshRSS response');
  form.set('a', readCategory);
  form.set('T', token);
  const result = await request('/reader/api/0/edit-tag', { method: 'POST', headers, body: form }, signal);
  if (result.trim() !== 'OK') throw new Error('Invalid FreshRSS response');
}
