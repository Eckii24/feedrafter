import type { ReadingListState } from '../../shared/reading-list';
export type KarakeepState = 'none' | 'pending' | 'saved' | 'uncertain';
export interface Article {
  id: string; sourceId: string | null; title: string | null; url: string | null;
  author: string | null; publishedAt: string | null; importedAt: string;
  kind: 'article' | 'video'; isRead: boolean; isFavorite: boolean; outboxState: 'none' | 'marked' | 'done'; scoreValue: number | null;
  /** A saved summary exists, including limited or outdated versions. */
  hasSummary: boolean;
  hasFeedback: boolean;
  /** Karakeep mirror request of the article; older servers omit it (treated as none). */
  karakeepState?: KarakeepState;
  origin?: 'freshrss' | 'manual';
  /** Bookmarked when this article was fetched. */
  readingListState?: ReadingListState;
  /** Seconds: a video's length or an article's estimated reading time; null when unknown, absent on older servers. */
  durationSeconds?: number | null;
  /** Present on list items only. */
  category?: { id: string; label: string } | null;
}
export type SummaryRequestState = { taskId: string; state: string; errorCode: string | null; updatedAt: string } | null;
export type SavedSummary = ({ status: 'missing' } | { status: 'current' | 'limited' | 'outdated'; text: string; contentRevision: number; limitation: string | null; completedAt: string; model?: string | null }) & { request?: SummaryRequestState };
export interface ScoreAdmission { taskId: string; scoreTargetId: string; generation: number; state: string }
export interface ScoreTask { id: string; articleId: string; action: 'scores'; scoreTargetId: string | null; generation: number; state: string; errorCode: string | null; endedAt: string | null }
/** One list page; `total` counts every matching article (absent from older mocks and the grouped lists). */
export interface Page { items: Article[]; nextCursor: string | null; total?: number }
export interface Run { id: string; status: string; phase: string; fetchedCount: number; confirmedCount: number; pendingCount: number; errorCode: string | null }
export interface ActivityItem {
  taskId: string; articleId: string; articleTitle: string | null;
  action: 'prepare' | 'category' | 'tags' | 'scores' | 'summary'; scoreName: string | null;
  state: string; errorCode: string | null; startedAt: string | null; updatedAt: string;
}
export interface Activity {
  worker: { state: 'online' | 'offline' | 'unknown'; lastSeenAt: string | null; processing: 'enabled' | 'disabled' | 'refused' | null };
  import: Run | null;
  counts: { running: number; queued: number; waiting: number; paused: number; failedRecent: number };
  items: ActivityItem[];
  /** Failures of the last 24 hours, newest first; older servers omit it. */
  failures?: ActivityItem[];
}
export class HttpError extends Error {
  constructor(message: string, readonly status: number, readonly body: unknown = null) { super(message); }
}
const timeoutMs = 15000;
/** Aborting `signal` cancels only this request; callers must ignore AbortError for superseded requests. */
export async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const timeout = AbortSignal.timeout(timeoutMs);
  const response = await fetch(url, { ...init, cache: 'no-store', signal: init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout });
  if (!response.ok) {
    const body = await response.json().catch(() => null) as { error?: { message?: string } } | null;
    throw new HttpError(body?.error?.message || `Anfrage fehlgeschlagen (${response.status})`, response.status, body);
  }
  return response.json() as Promise<T>;
}
/** JSON mutation init; the server requires a JSON content type on every mutation. */
export function mutation(method: 'POST' | 'PUT' | 'PATCH' | 'DELETE', body: unknown = {}, signal?: AbortSignal): RequestInit {
  return { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal };
}
export function isAbort(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError';
}
export { safeLink } from './safe-link';
