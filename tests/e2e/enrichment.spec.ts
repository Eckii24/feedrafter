import { expect, test } from '@playwright/test';
import { articleProcessingFixture, eventually } from '../helpers/article-processing-fixture.js';

test('real server and workers persist enrichment and score-only reevaluations', async ({ page }) => {
  test.setTimeout(120000);
  const f = await articleProcessingFixture();
  try {
    const get = async (path: string) => {
      const response = await fetch(`${f.origin}${path}`);
      expect(response.ok).toBe(true);
      return response.json();
    };
    expect(await get(`/api/v1/processing-tasks/${f.admitted.tagsTaskId}`)).toMatchObject({ action: 'tags', state: 'waiting_dependency', scoreTargetId: null });
    await f.startWorkers();
    const ids = [f.admitted.categoryTaskId, f.admitted.tagsTaskId, ...f.admitted.scoreTaskIds];
    await eventually(async () => (await Promise.all(ids.map(id => get(`/api/v1/processing-tasks/${id}`)))).every(task => task.state === 'succeeded'));
    const catalog = await get(`/api/v1/articles/${f.article}/catalog`);
    expect(catalog.tags.map((tag: { label: string }) => tag.label)).toContain('synthetic topic');
    expect(catalog.category.label).toBeTruthy();
    const scores = await get(`/api/v1/articles/${f.article}/scores`);
    const initial = scores.items.find((item: { scoreTargetId: string }) => item.scoreTargetId === f.target);
    expect(initial).toMatchObject({ value: 25, contentRevision: 1, assignmentRevision: catalog.assignmentRevision, stale: false });
    await page.goto(f.origin);
    await page.getByRole('button', { name: /Synthetic product article/ }).click();
    await page.getByRole('button', { name: 'Weitere Aktionen', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Kategorie & Schlagwörter bearbeiten' }).click();
    const editor = page.getByRole('region', { name: 'Kategorie und Schlagwörter' });
    await expect(editor.getByRole('combobox', { name: 'Kategorie' })).toHaveValue(catalog.category.id);
    await expect(editor).toContainText('synthetic topic');
    const row = page.locator(`li[data-article-id="${f.article}"]`);
    await expect(row.getByRole('button', { name: /Synthetic product article/ })).toContainText('25');
    await page.reload();
    await page.getByRole('button', { name: /Synthetic product article/ }).click();
    await page.getByRole('button', { name: 'Weitere Aktionen', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Kategorie & Schlagwörter bearbeiten' }).click();
    await expect(editor.getByRole('combobox', { name: 'Kategorie' })).toHaveValue(catalog.category.id);
    await expect(editor).toContainText('synthetic topic');
    expect(f.preparationFetches).toBe(1);
    const latest = async () => (await get(`/api/v1/articles/${f.article}/scores`)).items.find((item: { scoreTargetId: string }) => item.scoreTargetId === f.target);
    f.setScoreMode('changed');
    const admissionResponse = page.waitForResponse(response => response.url().endsWith('/reevaluations') && response.request().method() === 'POST');
    await page.getByRole('button', { name: 'Weitere Aktionen', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Bewertungen neu berechnen' }).click();
    const admission = await (await admissionResponse).json();
    expect(admission.tasks).toEqual([expect.objectContaining({ scoreTargetId: f.target, generation: initial.latestTask.generation + 1 })]);
    await expect(page.getByRole('status').filter({ hasText: 'Eine Bewertung wird neu berechnet.' })).toBeVisible();
    await expect.poll(async () => (await latest()).latestTask.state, { timeout: 30000 }).toBe('succeeded');
    expect(await latest()).toMatchObject({ value: 75 });
    // The row shows the new value once the list is read again.
    await page.reload();
    await expect(row.getByRole('button', { name: /Synthetic product article/ })).toContainText('75');
    await page.getByRole('button', { name: /Synthetic product article/ }).click();
    expect(await get(`/api/v1/articles/${f.article}/catalog`)).toEqual(catalog);
    expect(f.calls.filter(call => call === 'category')).toHaveLength(1);
    expect(f.calls.filter(call => call === 'tags')).toHaveLength(1);
    expect(f.preparationFetches).toBe(1);
    f.setScoreMode('failed');
    await page.getByRole('button', { name: 'Weitere Aktionen', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Bewertungen neu berechnen' }).click();
    await expect.poll(async () => (await latest()).latestTask.state, { timeout: 30000 }).toBe('failed');
    const final = await get(`/api/v1/articles/${f.article}/scores`);
    expect(final.items.find((item: { scoreTargetId: string }) => item.scoreTargetId === f.target)).toMatchObject({ value: 75, latestTask: { state: 'failed', errorCode: 'cancelled_before_dispatch' } });
    expect(await get(`/api/v1/articles/${f.article}/catalog`)).toEqual(catalog);
    expect(f.calls.filter(call => call === 'category')).toHaveLength(1);
    expect(f.calls.filter(call => call === 'tags')).toHaveLength(1);
    expect(f.preparationFetches).toBe(1);
  } finally { await f.close(); }
});
