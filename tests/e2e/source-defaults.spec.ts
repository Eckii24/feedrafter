import { mkdirSync } from 'node:fs';
import { test, expect, type Page } from '@playwright/test';
import { mockSettingsApi } from '../helpers/settings-api';

const WHO = 'News (feed-1, Kontext ctx-1)';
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
    if (path === '/api/v1/preferences/sources') { await route.fulfill({ json: { items: [{ id: sourceId, label: 'News', positive: 3, negative: 1, weight: 0.75, manualOffset: state.offset }], nextCursor: null, asOf: '2026-01-01T00:00:00.000Z', halfLifeDays: 90 } }); return true; }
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
  await page.getByRole('button', { name: 'Einstellungen', exact: true }).click();
  return page.getByRole('region', { name: 'Quellen' });
};

test('saves default category and default tags per source, add existing, create new and remove', async ({ page }) => {
  const state = await mockDefaults(page, { tags: [{ id: ids.alpha, label: 'Alpha', archivedAt: null }] });
  const section = await openSources(page);
  await expect(section.getByRole('heading', { name: 'News' })).toBeVisible();
  await expect(section.getByText('Stimmen +3 / −1, Gewicht 0.75')).toBeVisible();
  const category = section.getByLabel(`Kategorie für ${WHO}`, { exact: true });
  const save = section.getByRole('button', { name: `Speichern für ${WHO}`, exact: true });
  await expect(category).toHaveValue('');
  await expect(save).toBeDisabled();
  await category.selectOption(ids.tech);
  await expect(section.getByText('Ungespeicherte Änderungen')).toBeVisible();
  await save.click();
  await expect(section.getByRole('status').filter({ hasText: 'Gespeichert: Standardwerte.' })).toBeVisible();
  expect(state.putBodies).toEqual([{ categoryId: ids.tech, tagIds: [ids.alpha] }]);
  await expect(category).toHaveValue(ids.tech);
  await section.getByRole('button', { name: 'Schlagwort Alpha entfernen' }).click();
  await expect(section.getByRole('button', { name: 'Schlagwort Alpha entfernen' })).toHaveCount(0);
  const picker = section.getByRole('textbox', { name: `Schlagwort hinzufügen für ${WHO}`, exact: true });
  await picker.fill('bet');
  await section.getByRole('button', { name: 'Beta', exact: true }).click();
  await expect(section.getByRole('button', { name: 'Schlagwort Beta entfernen' })).toBeVisible();
  await picker.fill('Neu');
  await section.getByRole('button', { name: '„Neu“ neu anlegen' }).click();
  await expect(section.getByRole('button', { name: 'Schlagwort Neu entfernen' })).toBeVisible();
  expect(state.tagPosts).toEqual([{ label: 'Neu' }]);
  await save.click();
  await expect(section.getByRole('status').filter({ hasText: 'Gespeichert: Standardwerte.' })).toBeVisible();
  expect(state.putBodies[1]).toEqual({ categoryId: ids.tech, tagIds: [ids.beta, ids.created] });
});

test('failed sections keep the selection and report what was not saved', async ({ page }) => {
  const state = await mockDefaults(page);
  const section = await openSources(page);
  const category = section.getByLabel(`Kategorie für ${WHO}`, { exact: true });
  const weight = section.getByLabel(`Gewicht (manueller Offset) für ${WHO}`, { exact: true });
  const save = section.getByRole('button', { name: `Speichern für ${WHO}`, exact: true });
  await category.selectOption(ids.tech);
  await section.getByRole('textbox', { name: `Schlagwort hinzufügen für ${WHO}`, exact: true }).fill('Alp');
  await section.getByRole('button', { name: 'Alpha', exact: true }).click();
  await weight.fill('2.5');
  state.failPut = 400;
  state.failPatch = true;
  await save.click();
  await expect(section.getByRole('alert')).toContainText('Nicht gespeichert – Standardwerte: Ungültige Eingabe; Gewicht: Offset failed');
  await expect(section.getByRole('alert')).toContainText('Deine Auswahl bleibt erhalten.');
  expect(state.putBodies).toHaveLength(1);
  expect(state.patchBodies).toEqual([{ manualOffset: 2.5 }]);
  await expect(category).toHaveValue(ids.tech);
  await expect(section.getByRole('button', { name: 'Schlagwort Alpha entfernen' })).toBeVisible();
  await expect(weight).toHaveValue('2.5');
  state.failPatch = false;
  await save.click();
  await expect(section.getByRole('status').filter({ hasText: 'Gespeichert: Standardwerte, Gewicht.' })).toBeVisible();
  expect(state.putBodies).toHaveLength(2);
  expect(state.patchBodies).toHaveLength(2);
  await expect(weight).toHaveValue('2.5');
});

test('choosing KI entscheidet clears the default category; archived defaults stay visible and removable', async ({ page }) => {
  const state = await mockDefaults(page, { category: { id: ids.tech, label: 'Technik', archivedAt: null }, tags: [{ id: ids.archived, label: 'Ruhend', archivedAt: '2026-01-01T00:00:00.000Z' }] });
  const section = await openSources(page);
  const category = section.getByLabel(`Kategorie für ${WHO}`, { exact: true });
  await expect(section.getByText('Ruhend (archiviert)')).toBeVisible();
  await category.selectOption('');
  await section.getByRole('button', { name: 'Schlagwort Ruhend entfernen' }).click();
  await section.getByRole('button', { name: `Speichern für ${WHO}`, exact: true }).click();
  await expect(section.getByRole('status').filter({ hasText: 'Gespeichert: Standardwerte.' })).toBeVisible();
  expect(state.putBodies).toEqual([{ categoryId: null, tagIds: [] }]);
  await expect(category).toHaveValue('');
  await expect(section.getByText('Keine Standard-Schlagwörter.')).toBeVisible();
});

test('quellen tab fits 320px and 390px and is captured for review', async ({ page }) => {
  await mockDefaults(page, { category: { id: ids.tech, label: 'Technik', archivedAt: null }, tags: [{ id: ids.alpha, label: 'Alpha', archivedAt: null }, { id: ids.beta, label: 'Beta', archivedAt: null }] });
  mkdirSync('test-results/c2', { recursive: true });
  for (const width of [320, 390, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    await openSources(page);
    await expect(page.getByRole('heading', { name: 'News' })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    if (width !== 320) await page.screenshot({ path: `test-results/c2/sources-${width}.png`, fullPage: true });
    await page.goto('about:blank');
  }
});
