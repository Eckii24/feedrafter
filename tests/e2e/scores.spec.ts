import { test, expect, type Page } from '@playwright/test';
import { mockSettingsApi } from '../helpers/settings-api';
import { answerConfirm } from '../helpers/confirm';

const openScores = async (page: Page) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Einstellungen', exact: true }).click();
  await page.getByRole('tab', { name: 'Bewertungen & Zusammenfassung' }).click();
  // Scores are a compact list; a row opens its values read-only.
  await page.getByRole('button', { name: /^Signal/ }).click();
};
/** "Bearbeiten" of the open score: its dialog. */
const openEditor = async (page: Page) => {
  await page.getByRole('group', { name: 'Bewertung: Signal', exact: true }).getByRole('button', { name: 'Bearbeiten', exact: true }).click();
  return page.getByRole('dialog', { name: 'Bewertung bearbeiten: Signal' });
};

test('edits context flags and soft-deletes a score definition', async ({ page }) => {
  const id = '10000000-0000-4000-8000-000000000001';
  let score = { id, name: 'Signal', description: 'Signal description', prompt: 'Assess signal', active: true, includeTitle: true, includeContent: true, includeCategory: true, includeTagWeights: false, includeSourceWeight: false, autoSummaryMinScore: null as number | null, deletedAt: null as string | null };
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
  const values = page.getByRole('group', { name: 'Bewertung: Signal', exact: true });
  await expect(values).toContainText('Assess signal');
  await expect(values).toContainText('Titel, Inhalt, Kategorie');
  const editor = await openEditor(page);
  await editor.getByRole('checkbox', { name: 'Inhalt einbeziehen', exact: true }).uncheck();
  await editor.getByRole('checkbox', { name: 'Schlagwort-Präferenzen einbeziehen', exact: true }).check();
  await editor.getByRole('checkbox', { name: 'Quellen-Präferenz einbeziehen', exact: true }).check();
  const categoryWeight = editor.getByRole('checkbox', { name: 'Kategorie-Präferenz einbeziehen', exact: true });
  await expect(categoryWeight).not.toBeChecked();
  await categoryWeight.check();
  await editor.getByRole('button', { name: 'Bewertung speichern' }).focus();
  await page.keyboard.press('Enter');
  // A failure keeps the dialog open with the input and names the error there.
  await expect(editor.getByRole('alert')).toHaveText('PATCH failed');
  await expect(editor.getByRole('button', { name: 'Bewertung speichern' })).toBeFocused();
  await expect(editor.getByRole('checkbox', { name: 'Schlagwort-Präferenzen einbeziehen', exact: true })).toBeChecked();
  await page.keyboard.press('Enter');
  await expect(page.getByText('Bewertung gespeichert.')).toBeVisible();
  await expect(editor).toHaveCount(0);
  await expect(values.getByRole('button', { name: 'Bearbeiten', exact: true })).toBeFocused();
  await expect(values).toContainText('Titel, Kategorie, Schlagwort-Präferenzen, Quellen-Präferenz, Kategorie-Präferenz');
  expect(score).toMatchObject({ includeContent: false, includeTagWeights: true, includeSourceWeight: true, includeCategoryWeight: true });
  const again = await openEditor(page);
  await expect(again.getByRole('checkbox', { name: 'Inhalt einbeziehen', exact: true })).not.toBeChecked();
  await again.getByRole('button', { name: 'Bewertung löschen' }).focus();
  await page.keyboard.press('Enter');
  // The confirmation starts on "Abbrechen"; Tab reaches the confirming button.
  await expect(page.getByRole('alertdialog').getByRole('button', { name: 'Abbrechen' })).toBeFocused();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await expect(again.getByRole('alert')).toHaveText('DELETE failed');
  await expect(again.getByRole('button', { name: 'Bewertung löschen' })).toBeFocused();
  await page.keyboard.press('Enter');
  await answerConfirm(page, 'Löschen');
  await expect(page.getByText('Signal (gelöscht)')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Bewertung hinzufügen' })).toBeFocused();
  await expect(page.getByRole('group', { name: 'Bewertung: Signal', exact: true })).toHaveCount(0);
  expect(writes).toEqual(['PATCH', 'DELETE']);
});

test('lists category prompts compactly; the form appears on demand and offers only free, active categories', async ({ page, context }) => {
  const id = '10000000-0000-4000-8000-000000000001';
  const science = '20000000-0000-4000-8000-000000000001';
  const tech = '20000000-0000-4000-8000-000000000003';
  const old = '20000000-0000-4000-8000-000000000002';
  const prompts = new Map<string, string>([[science, `Science ${'long '.repeat(40)}end`], [old, 'Old prompt']]);
  const writes: { method: string; category: string; body: unknown }[] = [];
  let failNext = false;
  await mockSettingsApi(page, async (route, path, method) => {
    if (path === '/api/v1/scores') { await route.fulfill({ json: { items: [{ id, name: 'Signal', description: 'Description', prompt: 'Global', active: true, includeTitle: true, includeContent: true, includeCategory: true, includeTagWeights: false, includeSourceWeight: false, autoSummaryMinScore: null, deletedAt: null }] } }); return true; }
    if (path === '/api/v1/categories') { await route.fulfill({ json: { items: [{ id: science, label: 'Science', archivedAt: null }, { id: tech, label: 'Technik', archivedAt: null }, { id: '00000000-0000-4000-8000-000000000001', label: 'Fallback', archivedAt: null }, { id: old, label: 'Old', archivedAt: '2026-01-01' }] } }); return true; }
    if (path === `/api/v1/scores/${id}/category-prompts`) { await route.fulfill({ json: { items: [...prompts].map(([categoryId, prompt]) => ({ scoreId: id, categoryId, prompt })) } }); return true; }
    const match = new RegExp(`^/api/v1/scores/${id}/category-prompts/([^/]+)$`).exec(path);
    if (match && (method === 'PUT' || method === 'DELETE')) {
      const category = match[1]!;
      writes.push({ method, category, body: route.request().postDataJSON() });
      if (failNext) { failNext = false; await route.fulfill({ status: 500, json: { error: { message: 'Speichern kaputt' } } }); return true; }
      if (method === 'PUT') { prompts.set(category, route.request().postDataJSON().prompt); await route.fulfill({ json: { scoreId: id, categoryId: category, prompt: prompts.get(category) } }); return true; }
      prompts.delete(category); await route.fulfill({ json: { removed: true } }); return true;
    }
    return false;
  });
  await openScores(page);
  const scoreCard = page.getByRole('group', { name: 'Bewertung: Signal', exact: true });
  await expect(scoreCard).toContainText('Global');
  const list = scoreCard.getByRole('group', { name: 'Kategorie-Prompts für Signal', exact: true });
  await expect(list).toContainText('ersetzt den Standard-Prompt dieser Bewertung');
  // Compact rows: label and a shortened preview; nothing to type until asked for.
  const row = (name: string) => list.getByRole('listitem').filter({ hasText: name });
  await expect(row('Science')).toContainText(/ScienceScience (long ){10,}lo…/);
  await expect(row('Science')).not.toContainText('end');
  await expect(list.getByRole('textbox')).toHaveCount(0);
  await expect(list.getByRole('combobox')).toHaveCount(0);
  const add = list.getByRole('button', { name: 'Kategorie-Prompt hinzufügen', exact: true });
  await expect(add).toBeVisible();
  // A stored prompt of an archived category stays visible but cannot be changed.
  await expect(row('Old')).toContainText('Archiviert');
  await expect(row('Old').getByRole('button')).toHaveCount(0);
  // Adding: only active, non-fallback categories without a prompt.
  await add.click();
  const form = scoreCard.getByRole('group', { name: 'Neuer Kategorie-Prompt für Signal', exact: true });
  const select = form.getByLabel('Kategorie', { exact: true });
  await expect(select).toBeFocused();
  await expect(select.getByRole('option')).toHaveText(['Kategorie wählen', 'Technik']);
  await expect(add).toBeDisabled();
  await form.getByRole('button', { name: 'Abbrechen' }).click();
  await expect(form).toHaveCount(0);
  await expect(add).toBeFocused();
  expect(writes).toEqual([]);
  await add.click();
  await select.selectOption(tech);
  await form.getByRole('textbox', { name: 'Kategorie-Prompt', exact: true }).fill('Tech prompt');
  failNext = true;
  await form.getByRole('button', { name: 'Speichern', exact: true }).click();
  await expect(form.getByRole('alert')).toHaveText('Speichern kaputt');
  await expect(form.getByRole('textbox', { name: 'Kategorie-Prompt', exact: true })).toHaveValue('Tech prompt');
  await expect(form.getByRole('button', { name: 'Speichern', exact: true })).toBeFocused();
  await form.getByRole('button', { name: 'Speichern', exact: true }).click();
  await expect(list.getByRole('status')).toHaveText('Kategorie-Prompt gespeichert.');
  await expect(form).toHaveCount(0);
  await expect(row('Technik')).toContainText('Tech prompt');
  await expect(list.getByRole('alert')).toHaveCount(0);
  expect(writes.at(-1)).toEqual({ method: 'PUT', category: tech, body: { prompt: 'Tech prompt' } });
  // Every category with an active prompt is taken: the add button stays but is disabled, focus lands on the new row.
  await expect(add).toBeDisabled();
  await expect(list.getByRole('button', { name: 'Bearbeiten: Technik', exact: true })).toBeFocused();
  // Editing: same form, category fixed, prompt prefilled.
  await list.getByRole('button', { name: 'Bearbeiten: Science', exact: true }).click();
  const edit = scoreCard.getByRole('group', { name: 'Kategorie-Prompt für Signal bearbeiten', exact: true });
  await expect(edit.getByLabel('Kategorie', { exact: true })).toBeDisabled();
  await expect(edit.getByLabel('Kategorie', { exact: true })).toHaveValue(science);
  const text = edit.getByRole('textbox', { name: 'Kategorie-Prompt', exact: true });
  await expect(text).toBeFocused();
  await expect(text).toHaveValue(prompts.get(science)!);
  await expect(list.getByRole('button', { name: 'Entfernen: Science', exact: true })).toBeDisabled();
  await edit.getByRole('button', { name: 'Abbrechen' }).click();
  await expect(list.getByRole('button', { name: 'Bearbeiten: Science', exact: true })).toBeFocused();
  await list.getByRole('button', { name: 'Bearbeiten: Science', exact: true }).click();
  await text.fill('Science neu');
  await edit.getByRole('button', { name: 'Speichern', exact: true }).click();
  await expect(list.getByRole('status')).toHaveText('Kategorie-Prompt gespeichert.');
  await expect(row('Science')).toContainText('Science neu');
  await expect(list.getByRole('button', { name: 'Bearbeiten: Science', exact: true })).toBeFocused();
  expect(writes.at(-1)).toEqual({ method: 'PUT', category: science, body: { prompt: 'Science neu' } });
  // Removing returns the category to the add form.
  await list.getByRole('button', { name: 'Entfernen: Science', exact: true }).click();
  await expect(list.getByRole('status')).toHaveText('Kategorie-Prompt entfernt.');
  await expect(row('Science')).toHaveCount(0);
  await expect(add).toBeFocused();
  expect(writes.at(-1)).toEqual({ method: 'DELETE', category: science, body: {} });
  await add.click();
  await expect(select.getByRole('option')).toHaveText(['Kategorie wählen', 'Science']);
  await form.getByRole('button', { name: 'Abbrechen' }).click();
  // Offline nothing can be changed.
  await context.setOffline(true);
  await expect(add).toBeDisabled();
  await expect(list.getByRole('button', { name: 'Bearbeiten: Technik', exact: true })).toBeDisabled();
  await expect(list.getByRole('button', { name: 'Entfernen: Technik', exact: true })).toBeDisabled();
  await context.setOffline(false);
});

test('configures the automatic summary threshold of a score definition', async ({ page }) => {
  const id = '10000000-0000-4000-8000-000000000001';
  let score = { id, name: 'Signal', description: 'Description', prompt: 'Global', active: true, includeTitle: true, includeContent: true, includeCategory: true, includeTagWeights: false, includeSourceWeight: false, autoSummaryMinScore: null as number | null, deletedAt: null };
  const created: unknown[] = [];
  const patches: unknown[] = [];
  await mockSettingsApi(page, async (route, path, method) => {
    if (path === '/api/v1/scores' && method === 'GET') { await route.fulfill({ json: { items: [score] } }); return true; }
    if (path === '/api/v1/scores' && method === 'POST') { created.push(route.request().postDataJSON()); await route.fulfill({ status: 201, json: { ...score, id: '10000000-0000-4000-8000-000000000002' } }); return true; }
    if (path === `/api/v1/scores/${id}` && method === 'PATCH') { patches.push(route.request().postDataJSON()); score = { ...score, ...route.request().postDataJSON() }; await route.fulfill({ json: score }); return true; }
    if (path === `/api/v1/scores/${id}/category-prompts`) { await route.fulfill({ json: { items: [] } }); return true; }
    return false;
  });
  await openScores(page);
  await expect(page.getByRole('group', { name: 'Bewertung: Signal', exact: true })).toContainText('Automatisch zusammenfassenAus');
  const editor = await openEditor(page);
  const auto = editor.getByRole('checkbox', { name: 'Automatisch zusammenfassen', exact: true });
  const threshold = editor.getByRole('spinbutton', { name: 'ab Score', exact: true });
  await expect(auto).not.toBeChecked();
  await expect(threshold).toHaveCount(0);
  await editor.getByRole('button', { name: 'Info: Automatisch zusammenfassen' }).click();
  await expect(editor.getByText(/Zusammenfassung angefordert, sofern der Artikel noch keine hat/)).toBeVisible();
  await expect(editor.getByText(/nicht nachträglich zusammengefasst/)).toBeVisible();
  await auto.check();
  await expect(threshold).toHaveValue('80');
  // Out of range values are refused by the form before any request.
  await threshold.fill('101');
  await editor.getByRole('button', { name: 'Bewertung speichern' }).click();
  await expect(threshold).toHaveJSProperty('validity.rangeOverflow', true);
  expect(patches).toEqual([]);
  await threshold.fill('65.5');
  await editor.getByRole('button', { name: 'Bewertung speichern' }).click();
  await expect(page.getByText('Bewertung gespeichert.')).toBeVisible();
  expect(patches).toEqual([expect.objectContaining({ autoSummaryMinScore: 65.5 })]);
  await expect(page.getByRole('group', { name: 'Bewertung: Signal', exact: true })).toContainText('ab 65.5');
  const saved = await openEditor(page);
  await expect(saved.getByRole('checkbox', { name: 'Automatisch zusammenfassen', exact: true })).toBeChecked();
  await expect(saved.getByRole('spinbutton', { name: 'ab Score', exact: true })).toHaveValue('65.5');
  await saved.getByRole('checkbox', { name: 'Automatisch zusammenfassen', exact: true }).uncheck();
  await expect(saved.getByRole('spinbutton', { name: 'ab Score' })).toHaveCount(0);
  await saved.getByRole('button', { name: 'Bewertung speichern' }).click();
  await expect.poll(() => patches.length).toBe(2);
  expect(patches[1]).toEqual(expect.objectContaining({ autoSummaryMinScore: null }));
  // A new definition is created in a dialog, starts without automatic summaries and sends the threshold with it.
  await page.getByRole('button', { name: 'Bewertung hinzufügen' }).click();
  const fresh = page.getByRole('dialog', { name: 'Neue Bewertung' });
  await fresh.getByLabel('Name', { exact: true }).fill('Neu');
  await fresh.getByLabel('Beschreibung', { exact: true }).fill('Beschreibung');
  await fresh.getByRole('textbox', { name: 'Standard-Prompt', exact: true }).fill('Prompt');
  await fresh.getByRole('checkbox', { name: 'Automatisch zusammenfassen', exact: true }).check();
  await fresh.getByRole('button', { name: 'Bewertung anlegen' }).click();
  await expect.poll(() => created.length).toBe(1);
  expect(created[0]).toEqual(expect.objectContaining({ name: 'Neu', autoSummaryMinScore: 80 }));
  await expect(fresh).toHaveCount(0);
});

test('moves scores up and down; the stored order is the display order', async ({ page }) => {
  const score = (n: number, name: string) => ({ id: `10000000-0000-4000-8000-00000000000${n}`, name, description: `${name} description`, prompt: 'p', active: true, includeTitle: true, includeContent: true, includeCategory: true, includeTagWeights: false, includeSourceWeight: false, includeCategoryWeight: false, autoSummaryMinScore: null, lowerIsBetter: false, weight: 1, deletedAt: null });
  let items = [score(1, 'Signal'), score(2, 'Fakten'), score(3, 'Relevanz')];
  const orders: string[][] = [];
  await mockSettingsApi(page, async (route, path, method) => {
    if (path === '/api/v1/scores' && method === 'GET') { await route.fulfill({ json: { items } }); return true; }
    if (path === '/api/v1/scores/order' && method === 'PUT') {
      const { ids } = route.request().postDataJSON() as { ids: string[] };
      orders.push(ids); items = ids.map(id => items.find(item => item.id === id)!);
      await route.fulfill({ json: { items } }); return true;
    }
    return false;
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'Einstellungen', exact: true }).click();
  await page.getByRole('tab', { name: 'Bewertungen & Zusammenfassung' }).click();
  const list = page.getByRole('list', { name: 'Bewertungen', exact: true });
  await expect(list.getByRole('button', { name: 'Nach oben: Signal' })).toBeDisabled();
  await expect(list.getByRole('button', { name: 'Nach unten: Relevanz' })).toBeDisabled();
  await list.getByRole('button', { name: 'Nach oben: Relevanz' }).click();
  await expect(page.getByText('Reihenfolge gespeichert.')).toBeVisible();
  const id = (n: number) => `10000000-0000-4000-8000-00000000000${n}`;
  expect(orders).toEqual([[id(1), id(3), id(2)]]);
  expect(items.map(item => item.name)).toEqual(['Signal', 'Relevanz', 'Fakten']);
  await expect(list.getByRole('button', { name: 'Nach oben: Relevanz' })).toBeFocused();
  await list.getByRole('button', { name: 'Nach oben: Relevanz' }).click();
  // At the top the up arrow is disabled; the focus moves to the down arrow.
  await expect(list.getByRole('button', { name: 'Nach unten: Relevanz' })).toBeFocused();
  expect(items.map(item => item.name)).toEqual(['Relevanz', 'Signal', 'Fakten']);
  await expect(list.getByRole('listitem')).toHaveText([/^Relevanz/, /^Signal/, /^Fakten/]);
});

test('the total is its own card: computed, weights and direction of every score in one table, saved together', async ({ page }) => {
  const id = (n: number) => `10000000-0000-4000-8000-00000000000${n}`;
  const score = (n: number, name: string, extra: object = {}) => ({ id: id(n), kind: 'model', name, description: `${name} description`, prompt: 'p', active: true, includeTitle: true, includeContent: true, includeCategory: true, includeTagWeights: false, includeSourceWeight: false, includeCategoryWeight: false, autoSummaryMinScore: null, lowerIsBetter: false, weight: 1, deletedAt: null, ...extra });
  let items = [score(9, 'Gesamtwert', { kind: 'composite', autoSummaryMinScore: 80, weight: 0 }), score(1, 'Relevanz'), score(2, 'Hype', { lowerIsBetter: true })];
  const patches: [string, unknown][] = [];
  const orders: string[][] = [];
  await mockSettingsApi(page, async (route, path, method) => {
    if (path === '/api/v1/scores' && method === 'GET') { await route.fulfill({ json: { items } }); return true; }
    const match = /^\/api\/v1\/scores\/([0-9a-f-]+)$/.exec(path);
    if (match && method === 'PATCH') {
      const body = route.request().postDataJSON() as object;
      patches.push([match[1]!, body]);
      items = items.map(item => item.id === match[1] ? { ...item, ...body } : item);
      await route.fulfill({ json: items.find(item => item.id === match[1]) }); return true;
    }
    if (path === '/api/v1/scores/order' && method === 'PUT') {
      const { ids } = route.request().postDataJSON() as { ids: string[] };
      orders.push(ids); items = ids.map(i => items.find(item => item.id === i)!);
      await route.fulfill({ json: { items } }); return true;
    }
    return false;
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'Einstellungen', exact: true }).click();
  await page.getByRole('tab', { name: 'Bewertungen & Zusammenfassung' }).click();
  const card = page.getByRole('region', { name: /Gesamtwert/ });
  await expect(card).toContainText('Berechnet – keine KI-Anfrage');
  // The model list no longer contains the total.
  await expect(page.getByRole('list', { name: 'Bewertungen', exact: true }).getByRole('listitem')).toHaveText([/^Relevanz/, /^Hype/]);
  await expect(card.getByRole('checkbox', { name: 'Niedriger ist besser: Hype' })).toBeChecked();
  await expect(card.getByRole('row', { name: /Relevanz/ })).toContainText('50 %');
  await card.getByRole('spinbutton', { name: 'Gewicht: Relevanz' }).fill('3');
  await expect(card.getByRole('row', { name: /Relevanz/ })).toContainText('75 %');
  await card.getByRole('spinbutton', { name: 'Automatisch zusammenfassen ab' }).fill('');
  await card.getByRole('button', { name: 'Gesamtwert speichern' }).click();
  await expect(page.getByText('Gesamtwert gespeichert; alle Gesamtwerte sind neu berechnet.')).toBeVisible();
  expect(patches).toEqual([[id(1), { weight: 3, lowerIsBetter: false }], [id(9), { autoSummaryMinScore: null, active: true }]]);
  // Reordering the model scores keeps the total in front.
  await page.getByRole('button', { name: 'Nach oben: Hype' }).click();
  await expect.poll(() => orders).toEqual([[id(9), id(2), id(1)]]);
});
