import { test, expect, type Page } from '@playwright/test';
import { mockSettingsApi } from '../helpers/settings-api';

const sourceId = '00000000-0000-4000-8000-000000000012';
const items = Array.from({ length: 50 }, (_, i) => ({ id: `id-${i}`, label: `Item ${i}`, archivedAt: null }));

const tabNames = ['Allgemein', 'Quellen', 'Kategorien & Schlagwörter', 'Bewertungen & Zusammenfassung', 'KI & Limits'];

async function openSettings(page: Page) {
  await page.getByRole('button', { name: 'Menü', exact: true }).click();
  await page.getByRole('button', { name: 'Einstellungen', exact: true }).click();
}

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await mockSettingsApi(page, async (route, path, method) => {
    if (method !== 'GET') { await route.abort(); return true; }
    if (path === '/api/v1/settings/sources') { await route.fulfill({ json: { items: [{ id: sourceId, title: 'Readable News with a very long title that must wrap on narrow screens', articleCount: 4, unreadCount: 2, defaultCategory: null, defaultTags: items.slice(0, 20).map(({ id, label }) => ({ id, label, archivedAt: null })), manualOffset: 0 }] } }); return true; }
    if (path === '/api/v1/settings/source-permissions') { await route.fulfill({ json: { sources: [{ id: sourceId, title: 'Readable News', externalFeedId: 'feed', contextId: 'context', override: null }], hostRules: [] } }); return true; }
    if (path === '/api/v1/preferences/tags') { await route.fulfill({ json: { items: items.map(item => ({ id: item.id, label: item.label, archivedAt: null, positive: 1, negative: 0, preference: 1, signals: 1, manualOffset: 0 })), nextCursor: null, asOf: 'today', halfLifeDays: 90 } }); return true; }
    if (path === '/api/v1/categories' || path === '/api/v1/tags') { await route.fulfill({ json: { items } }); return true; }
    return false;
  });
});

test('settings tabs fit 320px, keep 44px targets and support keyboard navigation', async ({ page }) => {
  await page.goto('/');
  await openSettings(page);
  await expect(page.getByRole('heading', { name: 'Einstellungen', exact: true })).toBeFocused();
  const tabs = page.getByRole('tab');
  await expect(tabs).toHaveCount(5);
  for (const name of tabNames) {
    const tab = page.getByRole('tab', { name, exact: true });
    const box = await tab.boundingBox();
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
  }
  await expect(page.getByRole('tab', { name: 'Allgemein', exact: true })).toHaveAttribute('aria-selected', 'true');
  for (const name of tabNames) {
    await page.getByRole('tab', { name, exact: true }).click();
    await expect(page.getByRole('tab', { name, exact: true })).toHaveAttribute('aria-selected', 'true');
    const panel = page.getByRole('tabpanel', { name, exact: true });
    await expect(panel).toBeVisible();
    await expect(panel.getByRole('button', { name: /^Info: / }).first()).toBeVisible();
    expect(await page.evaluate(() => ({ width: document.documentElement.clientWidth, scroll: document.documentElement.scrollWidth }))).toEqual({ width: 320, scroll: 320 });
  }
  // Roving focus: arrows, Home and End move selection and focus between tabs.
  await page.getByRole('tab', { name: 'Quellen', exact: true }).focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('tab', { name: 'Kategorien & Schlagwörter', exact: true })).toBeFocused();
  await expect(page.getByRole('tab', { name: 'Kategorien & Schlagwörter', exact: true })).toHaveAttribute('tabindex', '0');
  await page.keyboard.press('End');
  await expect(page.getByRole('tab', { name: 'KI & Limits', exact: true })).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('tab', { name: 'Allgemein', exact: true })).toBeFocused();
  await page.keyboard.press('ArrowLeft');
  await expect(page.getByRole('tab', { name: 'KI & Limits', exact: true })).toBeFocused();
  await page.keyboard.press('Home');
  await expect(page.getByRole('tab', { name: 'Allgemein', exact: true })).toHaveAttribute('aria-selected', 'true');
});

test.describe('setting help', () => {
  test.use({ hasTouch: true });

  test('opens on touch and keyboard at 320px without submitting the form', async ({ page }) => {
    const writes: string[] = [];
    page.on('request', request => { if (request.method() !== 'GET' && request.url().includes('/api/v1/')) writes.push(request.method()); });
    await page.goto('/');
    await openSettings(page);
    const filter = page.getByRole('button', { name: 'Info: Halbwertszeit der Stimmen', exact: true });
    const text = page.getByText('Bei 90 Tagen zählt eine Stimme nach 90 Tagen halb', { exact: false });
    await expect(filter).toHaveAttribute('aria-expanded', 'false');
    await expect(text).toBeHidden();
    expect((await filter.boundingBox())?.width ?? 0).toBeGreaterThanOrEqual(44);
    await filter.tap();
    await expect(text).toBeVisible();
    await expect(filter).toHaveAttribute('aria-expanded', 'true');
    await filter.tap();
    await expect(text).toBeHidden();
    await filter.press('Enter');
    await expect(text).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(text).toBeHidden();
    await expect(filter).toBeFocused();
    await expect(page.getByLabel('Halbwertszeit der Stimmen (Tage)')).toHaveValue('90');

    await page.getByRole('tab', { name: 'Quellen', exact: true }).click();
    await page.getByRole('button', { name: /Readable News/ }).click();
    await page.getByRole('button', { name: 'Bearbeiten', exact: true }).tap();
    const fallback = page.getByRole('dialog').getByRole('button', { name: 'Info: Fallback-Freigabe', exact: true });
    await fallback.tap();
    await expect(page.getByText('Gilt für den erweiterten Abruf am Original-Host.', { exact: false })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
    expect(writes).toEqual([]);
  });
});

test('long tag lists, source rows and the edit dialogs stay inside 320px', async ({ page }) => {
  await page.goto('/');
  await openSettings(page);
  await page.getByRole('tab', { name: 'Quellen', exact: true }).click();
  const source = page.getByRole('region', { name: 'Quellen' });
  await expect(source.getByRole('button', { name: /Readable News/ })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await source.getByRole('button', { name: /Readable News/ }).click();
  await source.getByRole('button', { name: 'Bearbeiten', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Manueller Ausgleich', { exact: true }).fill('3');
  for (const name of ['Abbrechen', 'Speichern']) expect((await dialog.getByRole('button', { name, exact: true }).boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await dialog.getByRole('button', { name: 'Abbrechen', exact: true }).click();
  await page.getByRole('tab', { name: 'Kategorien & Schlagwörter', exact: true }).click();
  const tags = page.getByRole('region', { name: 'Schlagwörter', exact: true });
  await expect(tags.getByRole('button', { name: /^Item 0/ })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await tags.getByRole('button', { name: /^Item 0/ }).click();
  await tags.getByRole('button', { name: 'Bearbeiten', exact: true }).click();
  await page.getByRole('dialog').getByLabel('Name', { exact: true }).fill('Ein sehr langer Name, der auf schmalen Bildschirmen umbrechen muss '.repeat(3));
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});
