import { TAG_POLICY_BOUNDS, type TagPolicy } from '../../../shared/tag-policy.js';

export type PolicyField = keyof TagPolicy;
/** What the user typed, by field; a missing entry means the field still shows the saved value. */
export type PolicyDraft = Partial<Record<PolicyField, string>>;
export type PolicyRead = { ok: true; policy: TagPolicy } | { ok: false; field: PolicyField; message: string };

export const policyFields: PolicyField[] = ['catalogLimit', 'newTagsPerArticle', 'cleanupTarget'];

export const shownValue = (saved: TagPolicy, draft: PolicyDraft, field: PolicyField) => draft[field] ?? String(saved[field]);

/** True when at least one field differs from the saved value. */
export const policyDirty = (saved: TagPolicy, draft: PolicyDraft) => policyFields.some(field => draft[field] !== undefined && draft[field]!.trim() !== String(saved[field]));

const whole = (text: string) => /^\d{1,6}$/.test(text.trim()) ? Number(text.trim()) : null;

/**
 * Reads the three inputs as one policy and names the first problem in German. The server applies the
 * same rules and stays authoritative; this only spares the round trip.
 */
export function readPolicyDraft(saved: TagPolicy, draft: PolicyDraft): PolicyRead {
  const { catalogLimit: limit, newTagsPerArticle: perArticle } = TAG_POLICY_BOUNDS;
  const catalogLimit = whole(shownValue(saved, draft, 'catalogLimit'));
  if (catalogLimit === null || catalogLimit < limit.min || catalogLimit > limit.max) {
    return { ok: false, field: 'catalogLimit', message: `Obergrenze: Bitte eine ganze Zahl von ${limit.min} bis ${limit.max} eingeben.` };
  }
  const newTagsPerArticle = whole(shownValue(saved, draft, 'newTagsPerArticle'));
  if (newTagsPerArticle === null || newTagsPerArticle < perArticle.min || newTagsPerArticle > perArticle.max) {
    return { ok: false, field: 'newTagsPerArticle', message: `Neue Schlagwörter pro Artikel: Bitte eine ganze Zahl von ${perArticle.min} bis ${perArticle.max} eingeben.` };
  }
  const cleanupTarget = whole(shownValue(saved, draft, 'cleanupTarget'));
  if (cleanupTarget === null || cleanupTarget < 1 || cleanupTarget >= catalogLimit) {
    return { ok: false, field: 'cleanupTarget', message: `Bereinigungsziel: Bitte eine ganze Zahl von 1 bis ${catalogLimit - 1} eingeben. Es muss unter der Obergrenze von ${catalogLimit} liegen.` };
  }
  return { ok: true, policy: { catalogLimit, newTagsPerArticle, cleanupTarget } };
}

/** Sentences about the active tag count against a saved policy, for the section's summary line. */
export function catalogFill(activeTags: number, policy: TagPolicy): string {
  if (policy.newTagsPerArticle === 0) return 'Automatische Schlagwörter legen derzeit keine neuen Schlagwörter an (0 pro Artikel).';
  if (activeTags >= policy.catalogLimit) return `Die Obergrenze von ${policy.catalogLimit} ist erreicht: Automatisch werden keine neuen Schlagwörter angelegt, vorhandene werden weiter vergeben.`;
  const free = policy.catalogLimit - activeTags;
  return `Bis zur Obergrenze ${free === 1 ? 'ist noch 1 Platz' : `sind noch ${free} Plätze`} frei für automatisch angelegte Schlagwörter.`;
}
