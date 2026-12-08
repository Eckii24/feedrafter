import { test, expect, type Page } from '@playwright/test';

const id = '00000000-0000-4000-8000-000000000001';
const base = { id, sourceId: null, author: null, publishedAt: null, importedAt: '2026-01-01T00:00:00Z', isRead: false, mailState: 'not_selected' };

async function open(page: Page, item: Record<string, unknown>) {
  await page.route('**/api/v1/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/events')) return route.abort();
    if (path === '/api/v1/karakeep') return route.fulfill({ json: { available: false } });
    if (path === '/api/v1/articles') return route.fulfill({ json: { items: [item], nextCursor: null } });
    if (path === `/api/v1/articles/${id}`) return route.fulfill({ json: item });
    if (path.endsWith('/catalog')) return route.fulfill({ json: { category: { id, label: 'Fallback', archivedAt: null }, tags: [], assignmentRevision: 0 } });
    if (path.endsWith('/categories') || path.endsWith('/tags') || path.endsWith('/scores')) return route.fulfill({ json: { items: [] } });
    return route.abort();
  });
  // Never load the real player in tests.
  await page.route('https://www.youtube-nocookie.com/**', route => route.fulfill({ contentType: 'text/html', body: '<p>player</p>' }));
  await page.goto('/');
  await page.getByRole('button', { name: String(item.title) }).click();
}

test('a YouTube video plays inside the expanded article only', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 700 });
  await open(page, { ...base, title: 'Ein Video', kind: 'video', url: 'https://youtu.be/abcdefghijk?t=42' });
  const frame = page.locator('iframe[title="Video: Ein Video"]');
  await expect(frame).toHaveAttribute('src', 'https://www.youtube-nocookie.com/embed/abcdefghijk?rel=0&playsinline=1&start=42');
  await expect(frame).toHaveAttribute('referrerpolicy', 'strict-origin-when-cross-origin');
  await expect(frame).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.getByRole('button', { name: 'Ein Video' }).click();
  await expect(frame).toHaveCount(0);
});

test('articles get no player', async ({ page }) => {
  await open(page, { ...base, title: 'Ein Artikel', kind: 'article', url: 'https://example.com/a' });
  await expect(page.locator('summary', { hasText: /^Rohtext$/ })).toBeVisible();
  await expect(page.locator('iframe')).toHaveCount(0);
});
