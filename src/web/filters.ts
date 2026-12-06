// Reader list filters: pure, so unit tests can import them without the web data layer.
export type Filters = { read: 'unread' | 'read' | 'all' | 'favorites'; kind: '' | 'article' | 'video'; source: string; tag: string; category: string; summary: '' | 'with' | 'without'; feedback: '' | 'with' | 'without'; title: string; sort: 'date' | 'title' | 'score'; scoreId: string; direction: 'desc' | 'asc' };
export const defaultFilters: Filters = { read: 'unread', kind: '', source: '', tag: '', category: '', summary: '', feedback: '', title: '', sort: 'date', scoreId: '', direction: 'desc' };

/** Toggle callback for list filters, e.g. from a chip: applies `next`, or clears those fields when it is already applied. */
export type OnFilter = (next: Partial<Filters>) => void;
export function toggleFilters(current: Filters, next: Partial<Filters>): Partial<Filters> {
  const keys = Object.keys(next) as (keyof Filters)[];
  return keys.every(key => current[key] === next[key]) ? Object.fromEntries(keys.map(key => [key, defaultFilters[key]])) : next;
}
