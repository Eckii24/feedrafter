// Reader list filters: pure, so unit tests can import them without the web data layer.
import type { GroupBy } from '../../../shared/grouping.js';
import type { ListLayout } from '../../../shared/list-layout.js';

export type Filters = {
  read: 'unread' | 'read' | 'all' | 'favorites'; kind: '' | 'article' | 'video';
  /** Alternatives: an article matches when it has any of the listed sources, tags or categories. */
  sources: string[]; tags: string[]; categories: string[];
  summary: '' | 'with' | 'without'; feedback: '' | 'with' | 'without'; title: string;
  sort: 'date' | 'title' | 'score'; scoreId: string; direction: 'desc' | 'asc';
  /** Collapsible groups instead of one list; `groupScoreId` names the score whose value bands group (only for `score`). */
  group: '' | GroupBy; groupScoreId: string;
  /** Bookmarked (in the reading list) or not. */
  bookmark: '' | 'with' | 'without';
  /** Only articles whose value of score `minScoreId` is at least `minScore` (both set or neither). */
  minScoreId: string; minScore: number | null;
  /** Published within the last this many days. */
  since: '' | '1' | '7' | '30' | '365';
  /** Full-text search (title, summary, text); `title` is the older title-only search, kept for saved views. */
  q: string;
};
export const defaultFilters: Filters = { read: 'unread', kind: '', sources: [], tags: [], categories: [], summary: '', feedback: '', title: '', sort: 'date', scoreId: '', direction: 'desc', group: '', groupScoreId: '', bookmark: '', minScoreId: '', minScore: null, since: '', q: '' };

type ListKey = 'sources' | 'tags' | 'categories';
const listKeys: readonly ListKey[] = ['sources', 'tags', 'categories'];
const isList = (key: keyof Filters): key is ListKey => (listKeys as readonly string[]).includes(key);

/** A saved view: a name, the complete filter it applies and its own row layout (null: the default one). */
export type ReaderView = { id: string; name: string; filters: Filters; layout: ListLayout | null };

/** Toggle callback for list filters, e.g. from a chip: applies `next`, or clears those fields when it is already applied. */
export type OnFilter = (next: Partial<Filters>) => void;

/** True when every field of `next` is already in effect; list fields count as applied when they contain every given ID. */
export function filterApplied(current: Filters, next: Partial<Filters>): boolean {
  return (Object.keys(next) as (keyof Filters)[]).every(key => isList(key)
    ? (next[key] as string[]).every(id => current[key].includes(id))
    : current[key] === next[key]);
}

/**
 * The change a chip click makes. Applied already: scalar fields return to their default and list IDs are removed.
 * Otherwise: scalar fields take the given value and list IDs are added to the current selection.
 */
export function toggleFilters(current: Filters, next: Partial<Filters>): Partial<Filters> {
  const applied = filterApplied(current, next);
  const result: Partial<Filters> = {};
  for (const key of Object.keys(next) as (keyof Filters)[]) {
    if (isList(key)) {
      const ids = next[key] as string[];
      result[key] = applied ? current[key].filter(id => !ids.includes(id)) : [...current[key], ...ids.filter(id => !current[key].includes(id))];
    } else Object.assign(result, { [key]: applied ? defaultFilters[key] : next[key] });
  }
  return result;
}

/**
 * The list request for these filters, without sort, cursor and limit: the same restriction serves the list and the
 * group counts. Several IDs are alternatives; sorted, so the same selection always sends the same request.
 */
export function filterQuery(filters: Filters): URLSearchParams {
  // "Favoriten" shows every favorite, read or not.
  const query = new URLSearchParams({ read: filters.read === 'favorites' ? 'all' : filters.read });
  if (filters.read === 'favorites') query.set('favorite', 'true');
  if (filters.kind) query.set('kind', filters.kind);
  if (filters.sources.length) query.set('source', [...filters.sources].sort().join(','));
  if (filters.tags.length) query.set('tag', [...filters.tags].sort().join(','));
  if (filters.categories.length) query.set('category', [...filters.categories].sort().join(','));
  if (filters.summary) query.set('summary', String(filters.summary === 'with'));
  if (filters.feedback) query.set('feedback', String(filters.feedback === 'with'));
  if (filters.title) query.set('title', filters.title);
  if (filters.bookmark) query.set('readingList', String(filters.bookmark === 'with'));
  if (filters.minScoreId && filters.minScore !== null) { query.set('minScoreId', filters.minScoreId); query.set('minScore', String(filters.minScore)); }
  if (filters.since) query.set('since', filters.since);
  if (filters.q) query.set('q', filters.q);
  return query;
}

/** Same filter, ignoring the order of list IDs. */
export function sameFilters(a: Filters, b: Filters): boolean {
  return (Object.keys(defaultFilters) as (keyof Filters)[]).every(key => isList(key)
    ? a[key].length === b[key].length && a[key].every(id => b[key].includes(id))
    : a[key] === b[key]);
}

const oneOf = <T extends string>(value: unknown, allowed: readonly T[], fallback: T): T => allowed.includes(value as T) ? value as T : fallback;
const ids = (value: unknown): string[] => Array.isArray(value) ? [...new Set(value.filter((id): id is string => typeof id === 'string' && id.length > 0))] : [];

/** Both parts of the minimum-score condition, or neither; the value is a number from 0 to 100 (also from a URL string). */
function minimumScore(id: unknown, value: unknown): Pick<Filters, 'minScoreId' | 'minScore'> {
  const number = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN;
  return typeof id === 'string' && id && Number.isFinite(number) && number >= 0 && number <= 100 ? { minScoreId: id, minScore: number } : { minScoreId: '', minScore: null };
}

/** A complete filter from stored data; anything unexpected falls back to the default for that field. */
export function normalizeFilters(value: unknown): Filters {
  const raw = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  const sort = oneOf(raw.sort, ['date', 'title', 'score'] as const, 'date');
  const scoreId = typeof raw.scoreId === 'string' ? raw.scoreId : '';
  const scored = sort === 'score' && scoreId !== '';
  const group = oneOf(raw.group, ['', 'category', 'source', 'tag', 'score', 'day'] as const, '');
  const groupScoreId = typeof raw.groupScoreId === 'string' ? raw.groupScoreId : '';
  const groupScored = group === 'score' && groupScoreId !== '';
  return {
    read: oneOf(raw.read, ['unread', 'read', 'all', 'favorites'] as const, 'unread'),
    kind: oneOf(raw.kind, ['', 'article', 'video'] as const, ''),
    sources: ids(raw.sources), tags: ids(raw.tags), categories: ids(raw.categories),
    summary: oneOf(raw.summary, ['', 'with', 'without'] as const, ''),
    feedback: oneOf(raw.feedback, ['', 'with', 'without'] as const, ''),
    title: typeof raw.title === 'string' ? raw.title.slice(0, 200) : '',
    sort: scored ? 'score' : sort === 'score' ? 'date' : sort, scoreId: scored ? scoreId : '',
    direction: oneOf(raw.direction, ['desc', 'asc'] as const, 'desc'),
    group: groupScored ? 'score' : group === 'score' ? '' : group, groupScoreId: groupScored ? groupScoreId : '',
    bookmark: oneOf(raw.bookmark, ['', 'with', 'without'] as const, ''),
    ...minimumScore(raw.minScoreId, raw.minScore),
    since: oneOf(raw.since, ['', '1', '7', '30', '365'] as const, ''),
    q: typeof raw.q === 'string' ? raw.q.slice(0, 200) : '',
  };
}

/** Name of a grouping in labels, e.g. "gruppiert nach Kategorie". */
export const groupText: Record<Exclude<Filters['group'], ''>, string> = { category: 'Kategorie', source: 'Quelle', tag: 'Schlagwort', score: 'Bewertung', day: 'Tag' };

/** Time window of the `since` condition. */
export const sinceText: Record<Exclude<Filters['since'], ''>, string> = { '1': 'letzte 24 Stunden', '7': 'letzte 7 Tage', '30': 'letzte 30 Tage', '365': 'letztes Jahr' };

const describedRead: Record<Filters['read'], string> = { unread: 'Ungelesen', all: 'Alle', read: 'Gelesen', favorites: 'Favoriten' };
const count = (n: number, one: string, many: string) => n === 1 ? `1 ${one}` : `${n} ${many}`;

/** One line describing what a view filters, e.g. "Ungelesen · 2 Schlagwörter · Titel absteigend". */
export function describeFilters(filters: Filters, scoreName: (id: string) => string | undefined): string {
  const parts = [describedRead[filters.read]];
  if (filters.sources.length) parts.push(count(filters.sources.length, 'Quelle', 'Quellen'));
  if (filters.tags.length) parts.push(count(filters.tags.length, 'Schlagwort', 'Schlagwörter'));
  if (filters.categories.length) parts.push(count(filters.categories.length, 'Kategorie', 'Kategorien'));
  if (filters.kind) parts.push(filters.kind === 'video' ? 'Videos' : 'Artikel');
  if (filters.summary) parts.push(filters.summary === 'with' ? 'mit Zusammenfassung' : 'ohne Zusammenfassung');
  if (filters.feedback) parts.push(filters.feedback === 'with' ? 'mit Feedback' : 'ohne Feedback');
  if (filters.title) parts.push(`Titel enthält „${filters.title}“`);
  if (filters.q) parts.push(`Suche „${filters.q}“`);
  if (filters.bookmark) parts.push(filters.bookmark === 'with' ? 'mit Lesezeichen' : 'ohne Lesezeichen');
  if (filters.minScoreId && filters.minScore !== null) parts.push(`${scoreName(filters.minScoreId) ?? 'Bewertung (inaktiv)'} ≥ ${filters.minScore}`);
  if (filters.since) parts.push(sinceText[filters.since]);
  const sort = filters.sort === 'score' ? `Bewertung ${scoreName(filters.scoreId) ?? '(inaktiv)'}` : filters.sort === 'title' ? 'Titel' : 'Datum';
  parts.push(`${sort} ${filters.direction === 'asc' ? 'aufsteigend' : 'absteigend'}`);
  if (filters.group) parts.push(`gruppiert nach ${filters.group === 'score' ? `Bewertung ${scoreName(filters.groupScoreId) ?? '(inaktiv)'}` : groupText[filters.group]}`);
  return parts.join(' · ');
}

// Filters in the page URL, so a list can be bookmarked, reloaded or opened from the settings ("Artikel anzeigen").
const urlKeys = ['read', 'kind', 'source', 'tag', 'category', 'summary', 'feedback', 'title', 'sort', 'scoreId', 'direction', 'group', 'groupScoreId', 'bookmark', 'minScoreId', 'minScore', 'since', 'q'] as const;
const listParam = { source: 'sources', tag: 'tags', category: 'categories' } as const;

/** The non-default filter fields as URL parameters; ID lists comma-separated. Empty for the default filters. */
export function filtersToSearch(filters: Filters): string {
  const query = new URLSearchParams();
  for (const key of urlKeys) {
    if (key in listParam) {
      const ids = filters[listParam[key as keyof typeof listParam]];
      if (ids.length) query.set(key, ids.join(','));
    } else {
      const value = filters[key as Exclude<typeof key, keyof typeof listParam>];
      if (value !== defaultFilters[key as keyof Filters] && value !== null) query.set(key, String(value));
    }
  }
  return query.toString();
}

/** Filters named in a URL query, completed with the defaults; null when it names none. Unknown values fall back. */
export function filtersFromSearch(search: string): Filters | null {
  const query = new URLSearchParams(search);
  if (!urlKeys.some(key => query.has(key))) return null;
  const raw: Record<string, unknown> = {};
  for (const key of urlKeys) {
    const value = query.get(key);
    if (value === null) continue;
    if (key in listParam) raw[listParam[key as keyof typeof listParam]] = value.split(',').filter(Boolean).slice(0, 50);
    else raw[key] = value;
  }
  return normalizeFilters({ ...defaultFilters, ...raw });
}
