import { expect, test } from '@playwright/test';

for (const width of [320, 390]) test(`list loads scores in one request at ${width}px`, async ({ page }) => {
  await page.setViewportSize({ width, height: 850 });
  const scoreId = '00000000-0000-4000-8000-000000000099';
  const articles = Array.from({ length: 30 }, (_, i) => ({ id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`, title: `Article ${i + 1}`, sourceId: null, importedAt: '2026-01-01T00:00:00Z', publishedAt: null, kind: 'article', isRead: false, scoreValue: null }));
  let bulk = 0; let individual = 0;
  await page.route('**/api/v1/**', route => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/v1/articles') return route.fulfill({ json: { items: articles, nextCursor: null } });
    if (url.pathname === '/api/v1/scores') return route.fulfill({ json: { items: [{ id: scoreId, name: 'Signal', active: true, deletedAt: null }] } });
    if (url.pathname === '/api/v1/article-scores') {
      bulk++;
      expect(url.searchParams.get('ids')?.split(',')).toEqual(articles.map(a => a.id));
      return route.fulfill({ json: { items: articles.map((a, i) => ({ articleId: a.id, scores: [{ scoreTargetId: scoreId, value: i, stale: i === 1, latestTask: null }] })) } });
    }
    if (/\/articles\/.*\/scores$/.test(url.pathname)) individual++;
    return route.abort();
  });
  await page.goto('/');
  await expect(page.getByRole('button', { name: /Article 1 / })).toContainText('Signal: 0');
  await expect(page.getByRole('button', { name: /Article 2 / })).toContainText('Signal: 1 (veraltet)');
  expect(bulk).toBe(1);
  expect(individual).toBe(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
});
