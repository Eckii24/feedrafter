export type Choice = 'inherit' | 'allow' | 'deny';
export type Section = 'defaults' | 'weight' | 'permission';
/** Unsaved edits per source; a field is present only when the user changed it. */
type Ref = { id: string; label: string; archivedAt: string | null };
export type Draft = { categoryId?: string; tags?: Ref[]; offset?: string; permission?: Choice };
export type SavedSource = { defaultCategory: Ref | null; defaultTags: Ref[]; manualOffset: number };

/** Fallback override as the select shows it: null inherits, true allows, false denies. */
export const choiceOf = (override: boolean | null): Choice => override === null ? 'inherit' : override ? 'allow' : 'deny';
export const overrideOf = (choice: Choice): boolean | null => choice === 'inherit' ? null : choice === 'allow';

/** Manual offset from input text; null unless the text is a finite number. */
export function parseOffset(text: string): number | null {
  if (!text.trim()) return null;
  const value = Number(text);
  return Number.isFinite(value) ? value : null;
}

const sameIds = (a: Ref[], b: Ref[]) => a.length === b.length && a.every((item, index) => item.id === b[index]?.id);

/** Sections whose draft differs from the saved value; unchanged sections are not sent. */
export function changedSections(saved: SavedSource, override: boolean | null, draft: Draft): Section[] {
  const sections: Section[] = [];
  if ((draft.categoryId !== undefined && draft.categoryId !== (saved.defaultCategory?.id ?? '')) || (draft.tags !== undefined && !sameIds(draft.tags, saved.defaultTags))) sections.push('defaults');
  if (draft.offset !== undefined && draft.offset !== String(saved.manualOffset)) sections.push('weight');
  if (draft.permission !== undefined && draft.permission !== choiceOf(override)) sections.push('permission');
  return sections;
}

/** Drops only the drafts that were saved; failed sections keep the user's selection. */
export function clearSaved(drafts: Record<string, Draft>, id: string, saved: Section[]): Record<string, Draft> {
  const draft: Draft = { ...drafts[id] };
  if (saved.includes('defaults')) { delete draft.categoryId; delete draft.tags; }
  if (saved.includes('weight')) delete draft.offset;
  if (saved.includes('permission')) delete draft.permission;
  const next = { ...drafts };
  if (Object.keys(draft).length) next[id] = draft; else delete next[id];
  return next;
}

/** Unsaved edits per category or tag; a field is present only when the user changed it. */
export type CatalogDraft = { label?: string; offset?: string };
export type CatalogPart = 'label' | 'offset';

/** Parts whose draft differs from the saved entry; categories have no offset (`manualOffset` undefined). */
export function changedParts(saved: { label: string; manualOffset?: number }, draft: CatalogDraft): CatalogPart[] {
  const parts: CatalogPart[] = [];
  if (draft.label !== undefined && draft.label !== saved.label) parts.push('label');
  if (saved.manualOffset !== undefined && draft.offset !== undefined && draft.offset !== String(saved.manualOffset)) parts.push('offset');
  return parts;
}

/** Drops the drafts of saved parts (all of them when `saved` lists both), keeping failed ones. */
export function clearParts(drafts: Record<string, CatalogDraft>, id: string, saved: CatalogPart[]): Record<string, CatalogDraft> {
  const draft: CatalogDraft = { ...drafts[id] };
  if (saved.includes('label')) delete draft.label;
  if (saved.includes('offset')) delete draft.offset;
  const next = { ...drafts };
  if (Object.keys(draft).length) next[id] = draft; else delete next[id];
  return next;
}

export type ReaderRead = 'unread' | 'all' | 'read' | 'favorites';
export type ReaderDefaults = { read: ReaderRead; sort: 'date' | 'title' | 'score'; scoreId: string | null; direction: 'desc' | 'asc' };

/** Value of the sort select: `date`, `title` or `score:<id>`. A score sort without a score reads as date. */
export const sortKeyOf = (value: Pick<ReaderDefaults, 'sort' | 'scoreId'>): string =>
  value.sort === 'score' ? (value.scoreId ? `score:${value.scoreId}` : 'date') : value.sort;

/** Request body for PUT /settings/reader from the form's select values. */
export function readerBody(read: ReaderRead, sortKey: string, direction: ReaderDefaults['direction']): ReaderDefaults {
  if (sortKey.startsWith('score:')) return { read, sort: 'score', scoreId: sortKey.slice('score:'.length), direction };
  return { read, sort: sortKey === 'title' ? 'title' : 'date', scoreId: null, direction };
}

/** Copy of `record` without `key`. */
export function without<T>(record: Record<string, T>, key: string): Record<string, T> {
  const next = { ...record };
  delete next[key];
  return next;
}
