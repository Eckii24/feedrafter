import { expect, test } from '@playwright/test';

const id = '00000000-0000-4000-8000-000000000001';
const article = { id, title: 'GLM-5.4 is The Best Open Coding Model Yet! (My Early Access Review)', sourceId: null, url: null, author: null, publishedAt: null, importedAt: '2026-01-01T00:00:00Z', kind: 'article', isRead: false, mailState: 'not_selected', scoreValue: null };
const scores = ['Facts', 'Hype', 'Persönliche Relevanz', 'Signal'].map((name, i) => ({ scoreTargetId: String(i), name, active: true, deleted: false, value: [67, 33.25, 72.5, 84][i], calculatedAt: '2026-01-01T00:00:00Z', contentRevision: 1, assignmentRevision: 2, stale: i === 2, condensed: i === 2, limited: false, latestTask: null }));

for (const width of [320, 390, 1440]) {
  test(`score disclosures are compact and accessible at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await page.route('**/api/v1/**', route => {
      const path = new URL(route.request().url()).pathname;
      if (route.request().method() !== 'GET') return route.abort();
      if (path === '/api/v1/articles') return route.fulfill({ json: { items: [article], nextCursor: null } });
      if (path === `/api/v1/articles/${id}`) return route.fulfill({ json: article });
      if (path === `/api/v1/articles/${id}/scores`) return route.fulfill({ json: { items: scores } });
      if (path.endsWith('/summary')) return route.fulfill({ json: { status: 'missing' } });
      if (path.endsWith('/catalog')) return route.fulfill({ json: { category: { id, label: 'Fallback', archivedAt: null }, tags: [], assignmentRevision: 0 } });
      if (path.endsWith('/categories') || path.endsWith('/tags') || path.endsWith('/scores')) return route.fulfill({ json: { items: [] } });
      return route.abort();
    });
    await page.goto('/');
    await page.getByRole('button', { name: /GLM-5.4/ }).click();
    const region = page.getByRole('region', { name: 'Score results' });
    await expect(region).toContainText('67');
    for (const score of scores) {
      const summary = region.getByRole('button', { name: new RegExp(`^${score.name} score details:`) });
      await expect(summary).toBeVisible();
      const box = (await summary.boundingBox())!;
      expect(box.height).toBeGreaterThanOrEqual(44);
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(width);
      const [nameBox, valueBox] = await Promise.all([summary.locator('.score-name').boundingBox(), summary.locator('.score-value').boundingBox()]);
      expect(nameBox!.x + nameBox!.width).toBeLessThanOrEqual(valueBox!.x);
    }
    if (width === 390 && process.env.SCORE_SCREENSHOT) await page.screenshot({ path: process.env.SCORE_SCREENSHOT });
    const bounds = await region.boundingBox();
    expect(bounds).not.toBeNull();
    if (width <= 390) expect(bounds!.height).toBeLessThanOrEqual(160);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    const stale = region.locator('summary').filter({ hasText: 'Persönliche Relevanz' });
    await expect(stale).toContainText(/stale/i);
    await stale.focus();
    await page.keyboard.press('Enter');
    await expect(region.getByRole('button', { name: 'Persönliche Relevanz score details: 72.5, stale', expanded: true })).toBeVisible();
    await expect(stale.locator('..').getByText(/Content revision: 1.*Assignment revision: 2/)).toBeVisible();
    await expect(region.getByText('Condensed', { exact: true })).toBeVisible();
  });
}
