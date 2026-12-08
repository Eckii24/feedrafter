import { mkdirSync } from 'node:fs';
import { test, expect, type Locator, type Page } from '@playwright/test';
import { mockSettingsApi } from '../helpers/settings-api';

const sourceId = '50000000-0000-4000-8000-000000000001';
const ids = {
  tech: '30000000-0000-4000-8000-000000000001',
  old: '30000000-0000-4000-8000-000000000002',
  alpha: '40000000-0000-4000-8000-000000000001',
  beta: '40000000-0000-4000-8000-000000000002',
  archived: '40000000-0000-4000-8000-000000000003',
  created: '40000000-0000-4000-8000-000000000004',
};
type Ref = { id: string; label: string; archivedAt: string | null };

/** Stateful fake for the Quellen tab; writes are recorded so each test can assert the exact payloads. */
async function mockDefaults(page: Page, initial: { category?: Ref | null; tags?: Ref[]; offset?: number } = {}) {
  const categories: Ref[] = [{ id: ids.tech, label: 'Technik', archivedAt: null }, { id: ids.old, label: 'Alt', archivedAt: '2026-01-01T00:00:00.000Z' }];
  const tags: Ref[] = [{ id: ids.alpha, label: 'Alpha', archivedAt: null }, { id: ids.beta, label: 'Beta', archivedAt: null }, { id: ids.archived, label: 'Ruhend', archivedAt: '2026-01-01T00:00:00.000Z' }];
  const state = {
    category: initial.category ?? null,
    tags: initial.tags ?? [] as Ref[],
    offset: initial.offset ?? 0,
    putBodies: [] as unknown[],
    patchBodies: [] as unknown[],
    tagPosts: [] as unknown[],
    failPut: null as number | null,
    failPatch: false,
  };
  const source = () => ({ id: sourceId, title: 'News', articleCount: 4, unreadCount: 2, defaultCategory: state.category, defaultTags: state.tags, manualOffset: state.offset });
  await mockSettingsApi(page, async (route, path, method) => {
    if (path === '/api/v1/settings/sources') { await route.fulfill({ json: { items: [source()] } }); return true; }
    if (path === '/api/v1/settings/source-permissions') { await route.fulfill({ json: { sources: [{ id: sourceId, contextId: 'ctx-1', externalFeedId: 'feed-1', title: 'News', override: null }], hostRules: [] } }); return true; }
    if (path === '/api/v1/preferences/sources') { await route.fulfill({ json: { items: [{ id: sourceId, label: 'News', positive: 3, negative: 1, preference: -0.75, signals: 4, manualOffset: state.offset }], nextCursor: null, asOf: '2026-01-01T00:00:00.000Z', halfLifeDays: 90 } }); return true; }
    if (path === '/api/v1/categories') { await route.fulfill({ json: { items: categories } }); return true; }
    if (path === '/api/v1/tags' && method === 'GET') { await route.fulfill({ json: { items: tags } }); return true; }
    if (path === '/api/v1/tags' && method === 'POST') {
      const body = route.request().postDataJSON() as { label: string };
      state.tagPosts.push(body);
      const created = { id: ids.created, label: body.label, archivedAt: null };
      tags.push(created);
      await route.fulfill({ status: 201, json: created });
      return true;
    }
    if (path === `/api/v1/sources/${sourceId}/defaults` && method === 'PUT') {
      const body = route.request().postDataJSON() as { categoryId: string | null; tagIds: string[] };
      state.putBodies.push(body);
      if (state.failPut) { const status = state.failPut; state.failPut = null; await route.fulfill({ status, json: { error: { message: 'Invalid tags' } } }); return true; }
      state.category = body.categoryId ? categories.find(item => item.id === body.categoryId) ?? null : null;
      state.tags = body.tagIds.map(id => tags.find(item => item.id === id)!);
      await route.fulfill({ json: source() });
      return true;
    }
    if (path === `/api/v1/sources/${sourceId}/preference` && method === 'PATCH') {
      const body = route.request().postDataJSON() as { manualOffset: number };
      state.patchBodies.push(body);
      if (state.failPatch) { await route.fulfill({ status: 500, json: { error: { message: 'Offset failed' } } }); return true; }
      state.offset = body.manualOffset;
      await route.fulfill({ json: { id: sourceId, manualOffset: body.manualOffset } });
      return true;
    }
    return false;
  });
  return state;
}

const openSources = async (page: Page) => {
  await page.goto('/');
  const menu = page.getByRole('button', { name: 'Menü', exact: true });
  if (await menu.isVisible()) await menu.click();
  await page.getByRole('button', { name: 'Einstellungen', exact: true }).click();
  await page.getByRole('tab', { name: 'Quellen', exact: true }).click();
  return page.getByRole('region', { name: 'Quellen' });
};
/** One compact row per source; it opens the values read-only, "Bearbeiten" opens the dialog. */
const sourceRow = (section: Locator) => section.getByRole('button', { name: /^News/ });
const values = (section: Locator) => section.getByRole('group', { name: 'News', exact: true });
const openEditor = async (section: Locator) => {
  if (await values(section).count() === 0) await sourceRow(section).click();
  await values(section).getByRole('button', { name: 'Bearbeiten', exact: true }).click();
  const dialog = section.page().getByRole('dialog', { name: 'Quelle bearbeiten: News' });
  await expect(dialog.getByRole('button', { name: 'Speichern', exact: true })).toBeVisible();
  return dialog;
};

test('the row opens the values read-only; the dialog saves default category and tags', async ({ page }) => {
  const state = await mockDefaults(page, { tags: [{ id: ids.alpha, label: 'Alpha', archivedAt: null }] });
  const section = await openSources(page);
  await expect(sourceRow(section)).toContainText('Präferenz −0,75');
  await expect(sourceRow(section)).toHaveAttribute('aria-expanded', 'false');
  await sourceRow(section).click();
  await expect(values(section)).toContainText('KategorieKI entscheidet');
  await expect(values(section)).toContainText('Standard-SchlagwörterAlpha');
  await expect(values(section)).toContainText('Präferenz−0,75 · 4 Signale · Stimmen +3 / −1');
  let editor = await openEditor(section);
  const category = editor.getByLabel('Kategorie', { exact: true });
  const save = editor.getByRole('button', { name: 'Speichern', exact: true });
  await expect(category).toHaveValue('');
  await expect(save).toBeDisabled();
  await category.selectOption(ids.tech);
  await save.click();
  await expect(section.getByRole('status').filter({ hasText: 'News: gespeichert (Standardwerte).' })).toBeVisible();
  await expect(editor).toHaveCount(0);
  expect(state.putBodies).toEqual([{ categoryId: ids.tech, tagIds: [ids.alpha] }]);
  await expect(values(section)).toContainText('KategorieTechnik');
  editor = await openEditor(section);
  await expect(editor.getByLabel('Kategorie', { exact: true })).toHaveValue(ids.tech);
  await editor.getByRole('button', { name: 'Schlagwort Alpha entfernen' }).click();
  await expect(editor.getByRole('button', { name: 'Schlagwort Alpha entfernen' })).toHaveCount(0);
  const picker = editor.getByRole('textbox', { name: 'Schlagwort hinzufügen', exact: true });
  await picker.fill('bet');
  await editor.getByRole('button', { name: 'Beta', exact: true }).click();
  await expect(editor.getByRole('button', { name: 'Schlagwort Beta entfernen' })).toBeVisible();
  await picker.fill('Neu');
  await editor.getByRole('button', { name: '„Neu“ neu anlegen' }).click();
  await expect(editor.getByRole('button', { name: 'Schlagwort Neu entfernen' })).toBeVisible();
  expect(state.tagPosts).toEqual([{ label: 'Neu' }]);
  await editor.getByRole('button', { name: 'Speichern', exact: true }).click();
  await expect(section.getByRole('status').filter({ hasText: 'News: gespeichert (Standardwerte).' })).toBeVisible();
  expect(state.putBodies[1]).toEqual({ categoryId: ids.tech, tagIds: [ids.beta, ids.created] });
});

test('Enter and Hinzufügen add a default tag without submitting the dialog or losing other input', async ({ page }) => {
  const state = await mockDefaults(page);
  const section = await openSources(page);
  const editor = await openEditor(section);
  const weight = editor.getByLabel('Manueller Ausgleich', { exact: true });
  await weight.fill('1.5');
  const picker = editor.getByRole('textbox', { name: 'Schlagwort hinzufügen', exact: true });
  await picker.fill('Alp');
  await picker.press('Enter');
  await expect(editor.getByRole('button', { name: 'Schlagwort Alpha entfernen' })).toBeVisible();
  await expect(weight).toHaveValue('1.5');
  expect(new URL(page.url()).search).toBe('');
  await picker.fill('Bet');
  await editor.getByRole('button', { name: 'Hinzufügen', exact: true }).click();
  await expect(editor.getByRole('button', { name: 'Schlagwort Beta entfernen' })).toBeVisible();
  await expect(weight).toHaveValue('1.5');
  expect(new URL(page.url()).search).toBe('');
  expect(state.putBodies).toEqual([]);
});

test('failed sections keep the selection and report what was not saved', async ({ page }) => {
  const state = await mockDefaults(page);
  const section = await openSources(page);
  const editor = await openEditor(section);
  const category = editor.getByLabel('Kategorie', { exact: true });
  const weight = editor.getByLabel('Manueller Ausgleich', { exact: true });
  const save = editor.getByRole('button', { name: 'Speichern', exact: true });
  await category.selectOption(ids.tech);
  await editor.getByRole('textbox', { name: 'Schlagwort hinzufügen', exact: true }).fill('Alp');
  await editor.getByRole('button', { name: 'Alpha', exact: true }).click();
  await weight.fill('2.5');
  state.failPut = 400;
  state.failPatch = true;
  await save.click();
  await expect(editor.getByRole('alert')).toContainText('nicht gespeichert – Standardwerte: Ungültige Eingabe; Ausgleich: Offset failed');
  await expect(editor.getByRole('alert')).toContainText('Deine Auswahl bleibt erhalten.');
  expect(state.putBodies).toHaveLength(1);
  expect(state.patchBodies).toEqual([{ manualOffset: 2.5 }]);
  await expect(category).toHaveValue(ids.tech);
  await expect(editor.getByRole('button', { name: 'Schlagwort Alpha entfernen' })).toBeVisible();
  await expect(weight).toHaveValue('2.5');
  state.failPatch = false;
  await save.click();
  await expect(section.getByRole('status').filter({ hasText: 'News: gespeichert (Standardwerte, Ausgleich).' })).toBeVisible();
  expect(state.putBodies).toHaveLength(2);
  expect(state.patchBodies).toHaveLength(2);
  await expect(values(section)).toContainText('Ausgleich 2,5');
});

test('choosing KI entscheidet clears the default category; archived defaults stay visible and removable', async ({ page }) => {
  const state = await mockDefaults(page, { category: { id: ids.tech, label: 'Technik', archivedAt: null }, tags: [{ id: ids.archived, label: 'Ruhend', archivedAt: '2026-01-01T00:00:00.000Z' }] });
  const section = await openSources(page);
  await sourceRow(section).click();
  await expect(values(section)).toContainText('Ruhend (archiviert)');
  const editor = await openEditor(section);
  await editor.getByLabel('Kategorie', { exact: true }).selectOption('');
  await editor.getByRole('button', { name: 'Schlagwort Ruhend entfernen' }).click();
  await expect(editor.getByText('Keine Standard-Schlagwörter.')).toBeVisible();
  await editor.getByRole('button', { name: 'Speichern', exact: true }).click();
  await expect(section.getByRole('status').filter({ hasText: 'News: gespeichert (Standardwerte).' })).toBeVisible();
  expect(state.putBodies).toEqual([{ categoryId: null, tagIds: [] }]);
  await expect(values(section)).toContainText('KategorieKI entscheidet');
  await expect(values(section)).toContainText('Standard-SchlagwörterKeine');
});

test('Abbrechen discards the input; saving returns the focus to "Bearbeiten"', async ({ page }) => {
  const state = await mockDefaults(page);
  const section = await openSources(page);
  let editor = await openEditor(section);
  await editor.getByLabel('Manueller Ausgleich', { exact: true }).fill('4');
  await editor.getByRole('button', { name: 'Abbrechen', exact: true }).click();
  await expect(editor).toHaveCount(0);
  editor = await openEditor(section);
  const weight = editor.getByLabel('Manueller Ausgleich', { exact: true });
  await expect(weight).toHaveValue('0');
  expect(state.patchBodies).toEqual([]);
  await weight.fill('2.5');
  await editor.getByRole('button', { name: 'Speichern', exact: true }).click();
  await expect(section.getByRole('status').filter({ hasText: 'News: gespeichert (Ausgleich).' })).toBeVisible();
  await expect(editor).toHaveCount(0);
  expect(state.patchBodies).toEqual([{ manualOffset: 2.5 }]);
  await expect(values(section).getByRole('button', { name: 'Bearbeiten', exact: true })).toBeFocused();
});

test('"Artikel anzeigen" opens the reader filtered to the source, with the filter in the URL', async ({ page }) => {
  await mockDefaults(page);
  const section = await openSources(page);
  await sourceRow(section).click();
  await values(section).getByRole('button', { name: 'Artikel anzeigen', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Artikel', exact: true })).toBeVisible();
  await expect.poll(() => new URL(page.url()).searchParams.get('source')).toBe(sourceId);
  expect(new URL(page.url()).searchParams.get('read')).toBe('all');
  await expect(page.getByRole('list', { name: 'Aktive Filter' })).toContainText('Quelle:');
});

test('the list fits 320px and 390px; the list and an open editor are captured for review', async ({ page }) => {
  await mockDefaults(page, { category: { id: ids.tech, label: 'Technik', archivedAt: null }, tags: [{ id: ids.alpha, label: 'Alpha', archivedAt: null }, { id: ids.beta, label: 'Beta', archivedAt: null }] });
  mkdirSync('test-results/c2', { recursive: true });
  for (const width of [320, 390, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    const section = await openSources(page);
    await expect(sourceRow(section)).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    if (width !== 320) {
      await page.screenshot({ path: `test-results/c2/sources-${width}.png`, fullPage: true });
      await openEditor(section);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await page.screenshot({ path: `test-results/c2/sources-${width}-editor.png`, fullPage: true });
    }
    await page.goto('about:blank');
  }
});
