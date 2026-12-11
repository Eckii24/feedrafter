import { describe, expect, it } from 'vitest';
import { DEFAULT_TAG_POLICY, tagPolicyProblem } from '../../src/shared/tag-policy.js';
import { catalogFill, policyDirty, readPolicyDraft, shownValue } from '../../src/web/features/settings/tag-policy-form.js';

const saved = DEFAULT_TAG_POLICY;

describe('tag policy form', () => {
  it('shows the saved value until the user types', () => {
    expect(shownValue(saved, {}, 'catalogLimit')).toBe('100');
    expect(shownValue(saved, { catalogLimit: '' }, 'catalogLimit')).toBe('');
    expect(shownValue(saved, { cleanupTarget: '70' }, 'cleanupTarget')).toBe('70');
  });

  it('is dirty only when a typed value differs from the saved one', () => {
    expect(policyDirty(saved, {})).toBe(false);
    expect(policyDirty(saved, { catalogLimit: '100', newTagsPerArticle: ' 3 ' })).toBe(false);
    expect(policyDirty(saved, { newTagsPerArticle: '4' })).toBe(true);
    expect(policyDirty(saved, { cleanupTarget: '' })).toBe(true);
  });

  it('merges the draft over the saved policy and agrees with the shared rules', () => {
    expect(readPolicyDraft(saved, {})).toEqual({ ok: true, policy: saved });
    const read = readPolicyDraft(saved, { catalogLimit: ' 150 ', cleanupTarget: '120' });
    expect(read).toEqual({ ok: true, policy: { catalogLimit: 150, newTagsPerArticle: 3, cleanupTarget: 120 } });
    for (const draft of [{ catalogLimit: '10', cleanupTarget: '9' }, { catalogLimit: '1000', cleanupTarget: '999', newTagsPerArticle: '10' }, { newTagsPerArticle: '0' }]) {
      const result = readPolicyDraft(saved, draft);
      expect(result.ok).toBe(true);
      if (result.ok) expect(tagPolicyProblem(result.policy)).toBeNull();
    }
  });

  it.each([
    ['limit below 10', { catalogLimit: '9' }, 'catalogLimit', /von 10 bis 1000/],
    ['limit above 1000', { catalogLimit: '1001' }, 'catalogLimit', /von 10 bis 1000/],
    ['empty limit', { catalogLimit: '' }, 'catalogLimit', /Obergrenze/],
    ['decimal limit', { catalogLimit: '100.5' }, 'catalogLimit', /Obergrenze/],
    ['exponent', { catalogLimit: '1e2' }, 'catalogLimit', /Obergrenze/],
    ['negative per article', { newTagsPerArticle: '-1' }, 'newTagsPerArticle', /von 0 bis 10/],
    ['11 per article', { newTagsPerArticle: '11' }, 'newTagsPerArticle', /von 0 bis 10/],
    ['target 0', { cleanupTarget: '0' }, 'cleanupTarget', /von 1 bis 99/],
    ['target equal to the limit', { cleanupTarget: '100' }, 'cleanupTarget', /unter der Obergrenze von 100/],
    ['limit lowered to the saved target', { catalogLimit: '80' }, 'cleanupTarget', /von 1 bis 79/],
  ] as const)('rejects %s and names the field', (_name, draft, field, message) => {
    const read = readPolicyDraft(saved, draft);
    expect(read).toMatchObject({ ok: false, field });
    if (!read.ok) expect(read.message).toMatch(message);
  });

  it('reports the first problem in field order', () => {
    expect(readPolicyDraft(saved, { catalogLimit: '5', newTagsPerArticle: '50' })).toMatchObject({ ok: false, field: 'catalogLimit' });
  });

  it('describes the catalogue fill against the saved policy', () => {
    expect(catalogFill(2, saved)).toBe('Bis zur Obergrenze sind noch 98 Plätze frei für automatisch angelegte Schlagwörter.');
    expect(catalogFill(99, saved)).toContain('ist noch 1 Platz frei');
    expect(catalogFill(100, saved)).toContain('Die Obergrenze von 100 ist erreicht');
    expect(catalogFill(140, saved)).toContain('Die Obergrenze von 100 ist erreicht');
    expect(catalogFill(5, { ...saved, newTagsPerArticle: 0 })).toContain('keine neuen Schlagwörter an (0 pro Artikel)');
  });
});
