import { test, expect } from '@playwright/test';
import { mockSettingsApi } from '../helpers/settings-api';

const sourceId = '00000000-0000-4000-8000-000000000012';
const items = Array.from({ length: 50 }, (_, i) => ({ id: `id-${i}`, label: `Item ${i}`, archivedAt: null }));

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await mockSettingsApi(page, async (route, path, method) => {
    if (method !== 'GET') { await route.abort(); return true; }
    if (path === '/api/v1/settings/sources') { await route.fulfill({ json: { items: [{ id: sourceId, title: 'Readable News with a very long title that must wrap on narrow screens', articleCount: 4, unreadCount: 2, defaultCategory: null, defaultTags: items.slice(0, 20).map(({ id, label }) => ({ id, label, archivedAt: null })), manualOffset: 0 }] } }); return true; }
    if (path === '/api/v1/settings/source-permissions') { await route.fulfill({ json: { sources: [{ id: sourceId, title: 'Readable News', externalFeedId: 'feed', contextId: 'context', override: null }], hostRules: [] } }); return true; }
    if (path === '/api/v1/preferences/tags') { await route.fulfill({ json: { items: items.map(item => ({ id: item.id, label: item.label, positive: 1, negative: 0, weight: 1, manualOffset: 0 })), nextCursor: null, asOf: 'today', halfLifeDays: 90 } }); return true; }
    if (path === '/api/v1/categories' || path === '/api/v1/tags') { await route.fulfill({ json: { items } }); return true; }
    return false;
  });
});

test('settings tabs fit 320px, keep 44px targets and support keyboard navigation', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Einstellungen', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Einstellungen', exact: true })).toBeFocused();
  const tabs = page.getByRole('tab');
  await expect(tabs).toHaveCount(5);
  for (const name of ['Quellen', 'Kategorien & Tags', 'Bewertungen', 'Zusammenfassung', 'Präferenzen']) {
    const tab = page.getByRole('tab', { name, exact: true });
    const box = await tab.boundingBox();
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
  }
  for (const name of ['Quellen', 'Kategorien & Tags', 'Bewertungen', 'Zusammenfassung', 'Präferenzen']) {
    await page.getByRole('tab', { name, exact: true }).click();
    await expect(page.getByRole('tab', { name, exact: true })).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByRole('tabpanel', { name, exact: true })).toBeVisible();
    expect(await page.evaluate(() => ({ width: document.documentElement.clientWidth, scroll: document.documentElement.scrollWidth }))).toEqual({ width: 320, scroll: 320 });
  }
  // Roving focus: arrows, Home and End move selection and focus between tabs.
  await page.getByRole('tab', { name: 'Quellen', exact: true }).focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('tab', { name: 'Kategorien & Tags', exact: true })).toBeFocused();
  await expect(page.getByRole('tab', { name: 'Kategorien & Tags', exact: true })).toHaveAttribute('tabindex', '0');
  await page.keyboard.press('End');
  await expect(page.getByRole('tab', { name: 'Präferenzen', exact: true })).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('tab', { name: 'Quellen', exact: true })).toBeFocused();
  await page.keyboard.press('ArrowLeft');
  await expect(page.getByRole('tab', { name: 'Präferenzen', exact: true })).toBeFocused();
  await page.keyboard.press('Home');
  await expect(page.getByRole('tab', { name: 'Quellen', exact: true })).toHaveAttribute('aria-selected', 'true');
});

test('long tag lists and source rows stay inside 320px', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Einstellungen', exact: true }).click();
  const source = page.getByRole('region', { name: 'Quellen' });
  await expect(source.getByRole('heading', { name: /Readable News/ })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await page.getByRole('tab', { name: 'Präferenzen' }).click();
  await expect(page.getByLabel('Manueller Offset für Item 0').first()).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});
