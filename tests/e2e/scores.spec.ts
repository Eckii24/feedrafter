import { test, expect, type Page } from '@playwright/test';
import { mockSettingsApi } from '../helpers/settings-api';

const openScores = async (page: Page) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Einstellungen', exact: true }).click();
  await page.getByRole('tab', { name: 'Bewertungen' }).click();
};

test('edits context flags and soft-deletes a score definition', async ({ page }) => {
  const id = '10000000-0000-4000-8000-000000000001';
  let score = { id, name: 'Signal', description: 'Signal description', prompt: 'Assess signal', active: true, includeTitle: true, includeContent: true, includeCategory: true, includeTagWeights: false, includeSourceWeight: false, deletedAt: null as string | null };
  const writes: string[] = [];
  const failOnce = new Set(['PATCH', 'DELETE']);
  await mockSettingsApi(page, async (route, path, method) => {
    if (path === '/api/v1/scores' && method === 'GET') { await route.fulfill({ json: { items: [score] } }); return true; }
    if (path === `/api/v1/scores/${id}/category-prompts` && method === 'GET') { await route.fulfill({ json: { items: [] } }); return true; }
    if (path === `/api/v1/scores/${id}` && failOnce.delete(method)) { await route.fulfill({ status: 500, json: { error: { message: `${method} failed` } } }); return true; }
    if (path === `/api/v1/scores/${id}` && method === 'PATCH') { writes.push(method); score = { ...score, ...route.request().postDataJSON() }; await route.fulfill({ json: score }); return true; }
    if (path === `/api/v1/scores/${id}` && method === 'DELETE') { writes.push(method); score = { ...score, active: false, deletedAt: '2026-01-01T00:00:00.000Z' }; await route.fulfill({ json: score }); return true; }
    return false;
  });
  await openScores(page);
  const editor = page.getByRole('group', { name: 'Signal', exact: true });
  await editor.getByRole('checkbox', { name: 'Inhalt einbeziehen', exact: true }).uncheck();
  await editor.getByRole('checkbox', { name: 'Schlagwort-Gewichte einbeziehen', exact: true }).check();
  await editor.getByRole('checkbox', { name: 'Quellen-Gewicht einbeziehen', exact: true }).check();
  await editor.getByRole('button', { name: 'Bewertung speichern' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('alert')).toHaveText('PATCH failed');
  await expect(editor.getByRole('button', { name: 'Bewertung speichern' })).toBeFocused();
  await expect(editor.getByRole('checkbox', { name: 'Schlagwort-Gewichte einbeziehen', exact: true })).toBeChecked();
  await page.keyboard.press('Enter');
  await expect(page.getByText('Bewertung gespeichert.')).toBeVisible();
  await expect(page.getByRole('group', { name: 'Signal', exact: true }).getByRole('button', { name: 'Bewertung speichern' })).toBeFocused();
  await expect(page.getByRole('group', { name: 'Signal', exact: true }).getByRole('checkbox', { name: 'Inhalt einbeziehen', exact: true })).not.toBeChecked();
  await expect(page.getByRole('group', { name: 'Signal', exact: true }).getByRole('checkbox', { name: 'Schlagwort-Gewichte einbeziehen', exact: true })).toBeChecked();
  await expect(page.getByRole('group', { name: 'Signal', exact: true }).getByRole('checkbox', { name: 'Quellen-Gewicht einbeziehen', exact: true })).toBeChecked();
  await page.keyboard.press('Tab');
  await expect(editor.getByRole('button', { name: 'Bewertung löschen' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('alert')).toHaveText('DELETE failed');
  await expect(editor.getByRole('button', { name: 'Bewertung löschen' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByText('Signal (gelöscht)')).toBeVisible();
  await expect(page.getByRole('group', { name: 'Neue Bewertung', exact: true }).getByRole('button', { name: 'Bewertung anlegen' })).toBeFocused();
  await expect(page.getByRole('group', { name: 'Signal', exact: true })).toHaveCount(0);
  expect(writes).toEqual(['PATCH', 'DELETE']);
});

test('sets and removes an active category override without offering fallback', async ({ page }) => {
  const id = '10000000-0000-4000-8000-000000000001';
  const category = '20000000-0000-4000-8000-000000000001';
  let prompt = '';
  await mockSettingsApi(page, async (route, path, method) => {
    if (path === '/api/v1/scores') { await route.fulfill({ json: { items: [{ id, name: 'Signal', description: 'Description', prompt: 'Global', active: true, includeTitle: true, includeContent: true, includeCategory: true, includeTagWeights: false, includeSourceWeight: false, deletedAt: null }] } }); return true; }
    if (path === '/api/v1/categories') { await route.fulfill({ json: { items: [{ id: category, label: 'Science', archivedAt: null }, { id: '00000000-0000-4000-8000-000000000001', label: 'Fallback', archivedAt: null }, { id: '20000000-0000-4000-8000-000000000002', label: 'Old', archivedAt: '2026-01-01' }] } }); return true; }
    if (path === `/api/v1/scores/${id}/category-prompts`) { await route.fulfill({ json: { items: prompt ? [{ scoreId: id, categoryId: category, prompt }] : [] } }); return true; }
    if (path === `/api/v1/scores/${id}/category-prompts/${category}`) {
      if (method === 'PUT') { prompt = route.request().postDataJSON().prompt; await route.fulfill({ json: { scoreId: id, categoryId: category, prompt } }); return true; }
      if (method === 'DELETE') { prompt = ''; await route.fulfill({ json: { removed: true } }); return true; }
    }
    return false;
  });
  await openScores(page);
  const scoreCard = page.getByRole('region', { name: 'Bewertung: Signal', exact: true });
  await expect(scoreCard.getByRole('textbox', { name: 'Standard-Prompt', exact: true })).toHaveValue('Global');
  const editor = scoreCard.getByRole('group', { name: 'Kategorie-Prompts für Signal', exact: true });
  await expect(editor).toContainText('ersetzt den Standard-Prompt dieser Bewertung');
  await expect(editor.getByRole('option', { name: 'Old' })).toHaveCount(0);
  await expect(editor.getByRole('option', { name: 'Fallback' })).toHaveCount(0);
  await editor.getByLabel('Kategorie', { exact: true }).selectOption(category);
  await editor.getByRole('textbox', { name: 'Kategorie-Prompt', exact: true }).fill('Science prompt');
  await editor.getByRole('button', { name: 'Kategorie-Prompt speichern' }).click();
  await expect(editor.getByRole('status')).toHaveText('Kategorie-Prompt gespeichert.');
  expect(prompt).toBe('Science prompt');
  await expect(editor.getByRole('button', { name: 'Kategorie-Prompt speichern' })).toBeFocused();
  await page.reload();
  await page.getByRole('button', { name: 'Einstellungen', exact: true }).click();
  await page.getByRole('tab', { name: 'Bewertungen' }).click();
  await editor.getByLabel('Kategorie', { exact: true }).selectOption(category);
  await expect(editor.getByRole('textbox', { name: 'Kategorie-Prompt', exact: true })).toHaveValue('Science prompt');
  await editor.getByRole('button', { name: 'Kategorie-Prompt entfernen' }).click();
  await expect(editor.getByRole('status')).toHaveText('Kategorie-Prompt entfernt.');
  await expect(editor.getByRole('textbox', { name: 'Kategorie-Prompt', exact: true })).toHaveValue('');
  expect(prompt).toBe('');
});
