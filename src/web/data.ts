import { useEffect, useMemo, useRef, useState } from 'react';
import { HttpError, isAbort, request, type Activity, type Page } from './api';
import type { ListScoreResult } from './ArticleScores';

export type Filters = { read: 'unread' | 'read' | 'all'; kind: '' | 'article' | 'video'; source: string; title: string; sort: 'date' | 'title' | 'score'; scoreId: string; direction: 'desc' | 'asc' };
export type Source = { id: string; title: string | null };
export type ScoreOption = { id: string; name: string; active: boolean; deletedAt: string | null };
export const defaultFilters: Filters = { read: 'unread', kind: '', source: '', title: '', sort: 'date', scoreId: '', direction: 'desc' };
export const pageSize = 30;

export function message(error: unknown): string { return error instanceof Error ? error.message : 'Anfrage fehlgeschlagen'; }

/**
 * Each hook re-runs when its inputs change; superseded requests are aborted, not raced.
 * `onRejected` reports a 400 (expired cursor, or a score that is no longer active) so the caller can recover.
 */
export function useArticleList(filters: Filters, cursor: string | null, online: boolean, reload: number, onRejected: (sort: Filters['sort'], hadCursor: boolean) => void) {
  const [page, setPage] = useState<Page | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const rejected = useRef(onRejected);
  rejected.current = onRejected;
  useEffect(() => {
    if (!online) return;
    const controller = new AbortController();
    const query = new URLSearchParams({ read: filters.read, sort: filters.sort, direction: filters.direction, limit: String(pageSize) });
    if (filters.kind) query.set('kind', filters.kind);
    if (filters.source) query.set('source', filters.source);
    if (filters.title) query.set('title', filters.title);
    if (filters.sort === 'score') query.set('scoreId', filters.scoreId);
    if (cursor) query.set('cursor', cursor);
    setLoading(true);
    request<Page>(`/api/v1/articles?${query}`, { signal: controller.signal })
      .then(result => { setPage(result); setError(''); })
      .catch(e => {
        if (isAbort(e)) return;
        if (e instanceof HttpError && e.status === 400) rejected.current(filters.sort, cursor !== null);
        setError(message(e));
      })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [filters, cursor, online, reload]);
  return { page, setPage, error, setError, loading };
}

/** Scores for the visible page only, in one batch request. Previous values stay until the batch arrives. */
export function useListScores(ids: string[], online: boolean, reload: number) {
  const [scores, setScores] = useState<Record<string, ListScoreResult[]>>({});
  const [failed, setFailed] = useState(false);
  const key = ids.join(',');
  useEffect(() => {
    if (!online || !key) return;
    const controller = new AbortController();
    request<{ items: { articleId: string; scores: ListScoreResult[] }[] }>(`/api/v1/article-scores?ids=${encodeURIComponent(key)}`, { signal: controller.signal })
      .then(result => { setScores(Object.fromEntries(result.items.map(item => [item.articleId, item.scores]))); setFailed(false); })
      .catch(e => { if (!isAbort(e)) setFailed(true); });
    return () => controller.abort();
  }, [key, online, reload]);
  /** Merges fresh scores for these articles only; the rest of the page keeps its values. */
  const refresh = (changed: string[]) => {
    if (!online || changed.length === 0) return;
    request<{ items: { articleId: string; scores: ListScoreResult[] }[] }>(`/api/v1/article-scores?ids=${encodeURIComponent(changed.join(','))}`)
      .then(result => { setScores(current => ({ ...current, ...Object.fromEntries(result.items.map(item => [item.articleId, item.scores])) })); setFailed(false); })
      .catch(() => { setFailed(true); });
  };
  return { scores, failed, refresh };
}

/** Polls the worker state every 15 s and whenever `pulse` changes (live events). */
export function useActivity(online: boolean, pulse: number) {
  const [activity, setActivity] = useState<Activity | null>(null);
  const [failed, setFailed] = useState(false);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!online) return;
    const timer = window.setInterval(() => setTick(n => n + 1), 15000);
    return () => window.clearInterval(timer);
  }, [online]);
  useEffect(() => {
    if (!online) return;
    const controller = new AbortController();
    request<Activity>('/api/v1/activity', { signal: controller.signal })
      .then(value => { setActivity(value); setFailed(false); })
      .catch(e => { if (!isAbort(e)) setFailed(true); });
    return () => controller.abort();
  }, [online, pulse, tick]);
  return { activity, failed };
}

export function useSources(online: boolean, reload: number) {
  const [sources, setSources] = useState<Source[]>([]);
  useEffect(() => {
    if (!online) return;
    const controller = new AbortController();
    request<{ items: Source[] }>('/api/v1/sources', { signal: controller.signal })
      .then(result => setSources(result.items))
      .catch(() => { if (!controller.signal.aborted) setSources([]); });
    return () => controller.abort();
  }, [online, reload]);
  return sources;
}

export function useScoreOptions(online: boolean, reload: number) {
  const [items, setItems] = useState<ScoreOption[] | null>(null);
  useEffect(() => {
    if (!online) return;
    const controller = new AbortController();
    request<{ items: ScoreOption[] }>('/api/v1/scores', { signal: controller.signal })
      .then(result => setItems(result.items))
      .catch(() => { if (!controller.signal.aborted) setItems(null); });
    return () => controller.abort();
  }, [online, reload]);
  const active = useMemo(() => (items ?? []).filter(score => score.active && !score.deletedAt), [items]);
  return { active, loaded: items !== null };
}
