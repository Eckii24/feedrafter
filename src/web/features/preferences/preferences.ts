import { request } from '../../lib/api';

export type PreferenceKind = 'tags' | 'sources' | 'categories';
export type Preference = { id: string; label: string; archivedAt: string | null; manualOffset: number; preference: number; signals: number; positive: number; negative: number; articleCount: number };

/** Every entry of a preference list by id (all pages). The fallback category is not part of the list. */
export async function loadPreferences(kind: PreferenceKind): Promise<Record<string, Preference>> {
  const byId: Record<string, Preference> = {};
  let cursor: string | null = null;
  for (let page = 0; page < 100; page++) {
    const params = new URLSearchParams({ sort: 'name', direction: 'asc', limit: '100' });
    if (cursor) params.set('cursor', cursor);
    const result: { items: Preference[]; nextCursor: string | null } = await request(`/api/v1/preferences/${kind}?${params}`);
    for (const item of result.items) byId[item.id] = item;
    cursor = result.nextCursor;
    if (!cursor) break;
  }
  return byId;
}
