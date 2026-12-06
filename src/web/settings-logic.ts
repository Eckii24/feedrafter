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
