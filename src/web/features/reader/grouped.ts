import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { HttpError, isAbort, request, type Article } from '../../lib/api';
import type { ListScoreResult } from './ArticleScores';
import { filterQuery, type Filters } from './filters';

/** One group of the grouped reader: its list restriction (`key`), the catalog ID or band, the label and the article count. */
export type Group = { key: string; id: string | null; label: string | null; count: number };
export type GroupEntry = { items: Article[]; nextCursor: string | null; loading: boolean; error: string };
type Page = { items: Article[]; nextCursor: string | null };

/** Articles per request inside a group ("Weitere laden" fetches the next ones). */
export const groupPageSize = 15;
/** A reload re-reads what was shown, up to the API's page limit, so open groups keep their length. */
const reloadLimit = 100;
const scoreBatch = 30;

const message = (e: unknown) => e instanceof Error ? e.message : 'Anfrage fehlgeschlagen';

/** The browser's time zone: day groups follow the reader's calendar. */
const timeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

function listQuery(filters: Filters, key: string, limit: number, cursor: string | null) {
  const query = filterQuery(filters);
  query.set('sort', filters.sort); query.set('direction', filters.direction); query.set('limit', String(limit)); query.set('group', key);
  if (key.startsWith('day:')) query.set('tz', timeZone());
  if (filters.sort === 'score') query.set('scoreId', filters.scoreId);
  if (cursor) query.set('cursor', cursor);
  return query;
}

/**
 * The grouped reader list. The groups and their counts cover the whole filtered result; each group lists its own
 * articles with `group=<key>`, loaded when the UI asks (`load`), page by page (`loadMore`). An article with several
 * tags is listed in each of its tag groups. A reload (filters, `reload`) swaps groups and the groups already loaded
 * in one step, so open groups keep their content and the scroll position stays put.
 */
export function useGroupedList(filters: Filters, online: boolean, reload: number, onRejected: () => void) {
  const active = filters.group !== '';
  const [groups, setGroups] = useState<Group[] | null>(null);
  const [truncated, setTruncated] = useState(false);
  const [entries, setEntries] = useState<Record<string, GroupEntry>>({});
  const [scores, setScores] = useState<Record<string, ListScoreResult[]>>({});
  const [scoresFailed, setScoresFailed] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [version, setVersion] = useState(0);
  const entriesRef = useRef(entries);
  entriesRef.current = entries;
  // Responses of an older filter or reload are dropped.
  const generation = useRef(0);
  const mode = useRef('');
  const rejected = useRef(onRejected);
  rejected.current = onRejected;

  const loadScores = useCallback(async (items: Article[], gen: number) => {
    const ids = [...new Set(items.map(item => item.id))];
    for (let i = 0; i < ids.length; i += scoreBatch) {
      try {
        const result = await request<{ items: { articleId: string; scores: ListScoreResult[] }[] }>(`/api/v1/article-scores?ids=${encodeURIComponent(ids.slice(i, i + scoreBatch).join(','))}`);
        if (gen !== generation.current) return;
        setScores(current => ({ ...current, ...Object.fromEntries(result.items.map(item => [item.articleId, item.scores])) }));
        setScoresFailed(false);
      } catch (e) { if (!isAbort(e) && gen === generation.current) setScoresFailed(true); }
    }
  }, []);

  useEffect(() => {
    if (!active || !online) return;
    const gen = ++generation.current;
    // Another grouping: the old groups would be labelled wrongly, so they go at once.
    const nextMode = `${filters.group}:${filters.groupScoreId}`;
    if (mode.current !== nextMode) { mode.current = nextMode; setGroups(null); setEntries({}); entriesRef.current = {}; }
    const controller = new AbortController();
    const groupQuery = filterQuery(filters);
    groupQuery.set('by', filters.group);
    if (filters.group === 'score') groupQuery.set('scoreId', filters.groupScoreId);
    if (filters.group === 'day') groupQuery.set('tz', timeZone());
    setLoading(true);
    (async () => {
      try {
        const result = await request<{ items: Group[]; truncated: boolean }>(`/api/v1/article-groups?${groupQuery}`, { signal: controller.signal });
        // Re-read the groups that were loaded and still exist, so they do not collapse while the new ones arrive.
        const keep = result.items.filter(group => entriesRef.current[group.key]?.items.length);
        const reloaded = await Promise.all(keep.map(async group => {
          const limit = Math.min(reloadLimit, Math.max(groupPageSize, entriesRef.current[group.key]!.items.length));
          try { return [group.key, await request<Page>(`/api/v1/articles?${listQuery(filters, group.key, limit, null)}`, { signal: controller.signal })] as const; }
          catch (e) { if (isAbort(e)) throw e; return null; }
        }));
        if (controller.signal.aborted) return;
        const next: Record<string, GroupEntry> = {};
        for (const item of reloaded) if (item) next[item[0]] = { items: item[1].items, nextCursor: item[1].nextCursor, loading: false, error: '' };
        setGroups(result.items); setTruncated(result.truncated); setEntries(next); setError(''); setVersion(n => n + 1);
        void loadScores(Object.values(next).flatMap(entry => entry.items), gen);
      } catch (e) {
        if (isAbort(e) || controller.signal.aborted) return;
        if (e instanceof HttpError && e.status === 400) rejected.current();
        setError(`Gruppen konnten nicht geladen werden: ${message(e)}`);
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    })();
    return () => controller.abort();
  }, [active, online, filters, reload, loadScores]);

  /** Loads the first page of a group (once) or, with `more`, its next page. */
  const load = useCallback((key: string, more = false) => {
    const entry = entriesRef.current[key];
    // A first page that failed can be asked for again.
    if (!online || entry?.loading || (more ? !entry?.nextCursor : !!entry && !(entry.error && !entry.items.length))) return;
    const gen = generation.current;
    setEntries(current => ({ ...current, [key]: { items: current[key]?.items ?? [], nextCursor: current[key]?.nextCursor ?? null, loading: true, error: '' } }));
    request<Page>(`/api/v1/articles?${listQuery(filters, key, groupPageSize, more ? entry!.nextCursor : null)}`)
      .then(result => {
        if (gen !== generation.current) return;
        setEntries(current => ({ ...current, [key]: { items: more ? [...(current[key]?.items ?? []), ...result.items] : result.items, nextCursor: result.nextCursor, loading: false, error: '' } }));
        void loadScores(result.items, gen);
      })
      .catch(e => {
        if (gen !== generation.current) return;
        setEntries(current => ({ ...current, [key]: { items: current[key]?.items ?? [], nextCursor: current[key]?.nextCursor ?? null, loading: false, error: message(e) } }));
      });
  }, [filters, online, loadScores]);

  /** Applies a change to every shown copy of the article (it can sit in several tag groups). */
  const patch = useCallback((id: string, change: Partial<Article>) => {
    setEntries(current => Object.fromEntries(Object.entries(current).map(([key, entry]) =>
      [key, entry.items.some(item => item.id === id) ? { ...entry, items: entry.items.map(item => item.id === id ? { ...item, ...change } : item) } : entry])));
  }, []);

  /** Every loaded article once, in group order: selection, "mark read" and live updates work on these. */
  const items = useMemo(() => {
    const seen = new Map<string, Article>();
    for (const group of groups ?? []) for (const item of entries[group.key]?.items ?? []) if (!seen.has(item.id)) seen.set(item.id, item);
    return [...seen.values()];
  }, [groups, entries]);

  return { active, groups: active ? groups : null, truncated, entries, scores, scoresFailed, loading, error, version, items, load, patch };
}
