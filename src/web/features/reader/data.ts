import { defaultListLayout, normalizeListLayout, type ListLayout } from '../../../shared/list-layout';
import { useEffect, useMemo, useRef, useState } from 'react';
import { HttpError, isAbort, request, type Page } from '../../lib/api';
import type { ListScoreResult } from './ArticleScores';
import { defaultScoreThresholds, validColors, validThresholds, type ScoreThresholds } from '../../../shared/grouping';
import { applyScoreColors } from './score-colors';
import { filterQuery, normalizeFilters, type Filters, type ReaderView } from './filters';
import type { TagRef } from '../../lib/TagPicker';

export { defaultFilters, filterApplied, sameFilters, toggleFilters, type Filters, type OnFilter, type ReaderView } from './filters';

export type Source = { id: string; title: string | null; iconUrl: string | null };
export type ScoreOption = { id: string; name: string; active: boolean; deletedAt: string | null; lowerIsBetter?: boolean; weight?: number;
  /** `composite`: the total (Gesamtwert), shown as Σ. */
  kind?: 'model' | 'composite' };
export const pageSize = 30;

/**
 * Saved reader views, loaded once per connection. `settled` is true once they arrived or failed (then `views` is empty);
 * the list waits for it so the first request already uses the start view.
 */
export function useReaderViews(online: boolean) {
  const [state, setState] = useState<{ settled: boolean; views: ReaderView[] }>({ settled: false, views: [] });
  const [version, setVersion] = useState(0);
  useEffect(() => {
    if (!online) return;
    const controller = new AbortController();
    // A hung request must not hold back the list for long.
    request<{ items: { id: string; name: string; filters: unknown; layout?: unknown }[] }>('/api/v1/reader-views', { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]) })
      .then(result => setState({ settled: true, views: result.items.map(item => ({ id: item.id, name: item.name, filters: normalizeFilters(item.filters), layout: item.layout ? normalizeListLayout(item.layout) : null })) }))
      .catch(e => { if (!isAbort(e) || !controller.signal.aborted) setState(current => ({ settled: true, views: current.views })); });
    return () => controller.abort();
  }, [online, version]);
  return { ...state, reload: () => setVersion(n => n + 1) };
}

/** The default row layout; the built-in one until it arrives or when it cannot be read. */
export function useListLayout(online: boolean, version: number): ListLayout {
  const [layout, setLayout] = useState<ListLayout>(defaultListLayout);
  useEffect(() => {
    if (!online) return;
    const controller = new AbortController();
    request<{ layout: unknown }>('/api/v1/settings/list-layout', { signal: controller.signal })
      .then(result => setLayout(normalizeListLayout(result.layout))).catch(() => undefined);
    return () => controller.abort();
  }, [online, version]);
  return layout;
}

/** Article count of each saved view, read again whenever `version` changes; a failed read keeps the last counts. */
export function useViewCounts(online: boolean, version: string): Record<string, number | null> {
  const [counts, setCounts] = useState<Record<string, number | null>>({});
  useEffect(() => {
    if (!online) return;
    const controller = new AbortController();
    request<{ items: { id: string; count: number | null }[] }>('/api/v1/reader-views/counts', { signal: controller.signal })
      .then(result => setCounts(Object.fromEntries(result.items.map(item => [item.id, item.count]))))
      .catch(() => undefined);
    return () => controller.abort();
  }, [online, version]);
  return counts;
}

export function message(error: unknown): string { return error instanceof Error ? error.message : 'Anfrage fehlgeschlagen'; }

/**
 * A successful page stays put across disconnects or view changes. New filters, paging and explicit reloads fetch again.
 * `onRejected` reports a 400 (expired cursor, or a score that is no longer active) so the caller can recover.
 */
/**
 * Where a page starts: after a cursor (the keyset of the previous page; marking articles read does not shift it) or at an
 * offset (a jump to the first or last page).
 */
export type PagePosition = { cursor: string } | { offset: number };

export function useArticleList(filters: Filters, position: PagePosition, online: boolean, reload: number, onRejected: (sort: Filters['sort'], hadCursor: boolean) => void) {
  const cursor = 'cursor' in position ? position.cursor : null;
  const offset = 'offset' in position ? position.offset : 0;
  const [page, setPage] = useState<Page | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [version, setVersion] = useState(0);
  const loaded = useRef<{ filters: Filters; cursor: string | null; offset: number; reload: number } | null>(null);
  const rejected = useRef(onRejected);
  rejected.current = onRejected;
  useEffect(() => {
    if (!online || (loaded.current?.filters === filters && loaded.current.cursor === cursor && loaded.current.offset === offset && loaded.current.reload === reload)) {
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    const query = filterQuery(filters);
    query.set('sort', filters.sort); query.set('direction', filters.direction); query.set('limit', String(pageSize));
    if (filters.sort === 'score') query.set('scoreId', filters.scoreId);
    if (cursor) query.set('cursor', cursor);
    else if (offset) query.set('offset', String(offset));
    setLoading(true);
    request<Page>(`/api/v1/articles?${query}`, { signal: controller.signal })
      .then(result => {
        if (controller.signal.aborted) return;
        loaded.current = { filters, cursor, offset, reload };
        setPage(result); setError(''); setVersion(n => n + 1);
      })
      .catch(e => {
        if (isAbort(e)) return;
        if (e instanceof HttpError && e.status === 400) rejected.current(filters.sort, cursor !== null || offset > 0);
        setError(message(e));
      })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [filters, cursor, offset, online, reload]);
  return { page, version, setPage, error, loading };
}

/** Scores belong to the loaded list snapshot. Do not fetch them again just because connectivity changed. */
export function useListScores(ids: string[], online: boolean, pageVersion: number) {
  const [scores, setScores] = useState<Record<string, ListScoreResult[]>>({});
  const [failed, setFailed] = useState(false);
  const key = ids.join(',');
  const loaded = useRef<number | null>(null);
  useEffect(() => {
    if (!online || !key || loaded.current === pageVersion) return;
    const controller = new AbortController();
    request<{ items: { articleId: string; scores: ListScoreResult[] }[] }>(`/api/v1/article-scores?ids=${encodeURIComponent(key)}`, { signal: controller.signal })
      .then(result => {
        if (controller.signal.aborted) return;
        loaded.current = pageVersion;
        setScores(Object.fromEntries(result.items.map(item => [item.articleId, item.scores]))); setFailed(false);
      })
      .catch(e => { if (!isAbort(e)) setFailed(true); });
    return () => controller.abort();
  }, [key, online, pageVersion]);
  return { scores, failed };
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

/**
 * The score colour bounds (settings); the defaults until they arrived or when they cannot be read. The chosen colours
 * are applied to the page on the way (CSS custom properties, see score-colors.ts).
 */
export function useScoreThresholds(online: boolean, reload: number): ScoreThresholds {
  const [thresholds, setThresholds] = useState<ScoreThresholds>(defaultScoreThresholds);
  useEffect(() => {
    if (!online) return;
    const controller = new AbortController();
    request<{ thresholds: number[]; colors?: string[] }>('/api/v1/settings/score-colors', { signal: controller.signal })
      .then(result => {
        const valid = validThresholds(result.thresholds); if (valid) setThresholds(valid);
        const colors = validColors(result.colors); if (colors) applyScoreColors(colors);
      })
      .catch(() => { /* keep the defaults */ });
    return () => controller.abort();
  }, [online, reload]);
  return thresholds;
}

/** Tags and categories for the filter selects; archived ones are included so a selected one keeps its label. */
export function useCatalogOptions(online: boolean, reload: number) {
  const [options, setOptions] = useState<{ tags: TagRef[]; categories: TagRef[] }>({ tags: [], categories: [] });
  useEffect(() => {
    if (!online) return;
    const controller = new AbortController();
    Promise.all([request<{ items: TagRef[] }>('/api/v1/tags', { signal: controller.signal }), request<{ items: TagRef[] }>('/api/v1/categories', { signal: controller.signal })])
      .then(([tags, categories]) => setOptions({ tags: tags.items, categories: categories.items }))
      .catch(() => { if (!controller.signal.aborted) setOptions({ tags: [], categories: [] }); });
    return () => controller.abort();
  }, [online, reload]);
  return options;
}
