import { test, expect } from '@playwright/test';

const sourceId = '00000000-0000-4000-8000-000000000012';
const articleId = '00000000-0000-4000-8000-000000000013';
const article = { id: articleId, sourceId, title: 'Mobile article', kind: 'article', isRead: false, publishedAt: null, importedAt: null, url: null, mailState: 'not_selected' };

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await page.route('**/api/v1/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (route.request().method() !== 'GET') throw new Error('Unexpected write');
    if (path === '/api/v1/articles') return route.fulfill({ json: { items: [article], nextCursor: null } });
    if (path === `/api/v1/articles/${articleId}`) return route.fulfill({ json: article });
    if (path === '/api/v1/settings/source-permissions') return route.fulfill({ json: { sources: [{ id: sourceId, title: 'Readable News', externalFeedId: 'feed', contextId: 'context', override: null }], hostRules: [] } });
    if (path === '/api/v1/sources') return route.fulfill({ json: { items: [{ id: sourceId, title: 'Readable News' }] } });
    if (path === '/api/v1/settings/preferences') return route.fulfill({ json: { halfLifeDays: 90 } });
    if (path === '/api/v1/preferences/tags' || path === '/api/v1/preferences/sources') return route.fulfill({ json: { items: Array.from({ length: 50 }, (_, i) => ({ id: `id-${i}`, label: `Item ${i}`, positive: 1, negative: 0, weight: 1, manualOffset: 0 })), nextCursor: null, asOf: 'today', halfLifeDays: 90 } });
    if (path === '/api/v1/categories' || path === '/api/v1/tags') return route.fulfill({ json: { items: Array.from({ length: 50 }, (_, i) => ({ id: `id-${i}`, label: `Item ${i}`, archivedAt: null })) } });
    if (path === '/api/v1/scores') return route.fulfill({ json: { items: [] } });
    return route.abort();
  });
});

test('reader resolves source names without exposing opaque IDs', async ({ page }) => {
  await page.goto('/');
  const item = page.getByRole('button', { name: /Mobile article/ });
  await expect(item).toContainText('Readable News');
  await item.click();
  await expect(page.getByLabel('Artikeldetails')).toContainText('Readable News');
  await expect(page.getByLabel('Artikeldetails')).not.toContainText(sourceId);
});

test('unknown and unavailable source catalogues do not expose IDs', async ({ page }) => {
  await page.route('**/api/v1/sources', route => route.fulfill({ status: 503, json: {} }));
  await page.goto('/');
  const item = page.getByRole('button', { name: /Mobile article/ });
  await expect(item).toContainText('Unbekannte Quelle');
  await expect(item).not.toContainText(sourceId);
  await item.click();
  await expect(page.getByLabel('Artikeldetails')).toContainText('Unbekannte Quelle');
});

test('mobile settings collapse long lists and preserve keyboard access', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Katalog' }).click();
  const categories = page.getByText('Browse categories', { exact: true });
  await expect(categories).toBeVisible();
  await expect(page.getByLabel('Rename Item 0').first()).toBeHidden();
  expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBeLessThan(2000);
  await categories.focus(); await page.keyboard.press('Enter');
  await expect(page.getByLabel('Rename Item 0').first()).toBeVisible();
  await page.getByRole('button', { name: '← Back to reader' }).click();
  await page.getByRole('button', { name: 'Einstellungen', exact: true }).click();
  const tags = page.getByText('Browse tag preferences', { exact: true });
  await expect(tags).toBeVisible();
  await expect(page.getByLabel('Manual offset for Item 0').first()).toBeHidden();
  expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBeLessThan(3000);
  await tags.focus(); await page.keyboard.press('Space');
  await expect(page.getByLabel('Manual offset for Item 0').first()).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});
