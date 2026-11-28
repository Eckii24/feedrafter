import { expect, test } from '@playwright/test';

const ids = ['00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002'];
const definitions = ['Facts', 'Hype', 'Signal', 'Persönliche Relevanz'].map((name, i) => ({ id: `score-${i}`, name, active: true, deletedAt: null }));
for (const width of [320, 390, 1440]) {
  test(`article list associates all scores with each article at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 850 });
    await page.route('**/api/v1/**', route => {
      const path = new URL(route.request().url()).pathname;
      if (route.request().method() !== 'GET') return route.abort();
      if (path === '/api/v1/articles') return route.fulfill({ json: { items: ids.map((id, i) => ({ id, title: `Article ${i}`, sourceId: null, url: null, author: null, publishedAt: null, importedAt: '2026-01-01T00:00:00Z', kind: 'article', isRead: false, mailState: 'not_selected', scoreValue: null })), nextCursor: null } });
      if (path === '/api/v1/scores') return route.fulfill({ json: { items: definitions } });
      if (path === '/api/v1/article-scores') return route.fulfill({ json: { items: ids.map((articleId, index) => ({ articleId, scores: definitions.map((s, i) => ({ scoreTargetId: s.id, name: s.name, active: true, deleted: false, value: i === 3 ? null : index * 10 + i, stale: false, latestTask: i === 3 && index === 0 ? { state: 'failed' } : null })) })) } });
      const index = ids.findIndex(id => path === `/api/v1/articles/${id}/scores`);
      if (index !== -1) return route.fulfill({ json: { items: definitions.map((s, i) => ({ scoreTargetId: s.id, name: s.name, active: true, deleted: false, value: i === 3 ? null : index * 10 + i, stale: false, latestTask: i === 3 && index === 0 ? { state: 'failed' } : null })) } });
      return route.abort();
    });
    await page.goto('/');
    const first = page.getByRole('button', { name: /Article 0/ });
    const second = page.getByRole('button', { name: /Article 1/ });
    await expect(first).toContainText('Facts: 0');
    await expect(first).toContainText('Signal: 2');
    await expect(first).toContainText('Persönliche Relevanz: Failed');
    await expect(second).toContainText('Facts: 10');
    await expect(second).toContainText('Persönliche Relevanz: Not scored');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  });
}

 test('detail puts scores directly after the title and keeps secondary actions in named disclosures', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const article = { id: ids[0], title: 'Readable title', sourceId: null, url: 'https://example.com', author: null, publishedAt: null, importedAt: '2026-01-01T00:00:00Z', kind: 'article', isRead: false, mailState: 'not_selected', scoreValue: null };
  await page.route('**/api/v1/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (route.request().method() !== 'GET') return route.abort();
    if (path === '/api/v1/articles') return route.fulfill({ json: { items: [article], nextCursor: null } });
    if (path === `/api/v1/articles/${ids[0]}`) return route.fulfill({ json: article });
    if (path === '/api/v1/scores') return route.fulfill({ json: { items: definitions } });
    if (path.endsWith('/scores')) return route.fulfill({ json: { items: definitions.map((s, i) => ({ scoreTargetId: s.id, name: s.name, active: true, deleted: false, value: i, stale: false, latestTask: null })) } });
    if (path.endsWith('/processing')) return route.fulfill({ json: { eligibility: 'already_started', tasks: [{ id: 'prepare', action: 'prepare', state: 'failed', errorCode: 'broken', generation: 1, scoreTargetId: null }] } });
    if (path.endsWith('/summary') || path.endsWith('/content')) return route.fulfill({ json: { status: 'missing' } });
    return route.abort();
  });
  await page.goto('/');
  await page.getByRole('button', { name: /Readable title/ }).click();
  const heading = page.getByRole('heading', { name: 'Readable title' });
  const scores = page.getByRole('region', { name: 'Score results' });
  await expect(scores).toBeVisible();
  expect(await heading.evaluate(el => el.nextElementSibling?.getAttribute('aria-label'))).toBe('Score results');
  await expect(scores).toContainText('Facts');
  await expect(scores.locator('details').first()).not.toHaveAttribute('open', '');
  const processing = page.getByRole('region', { name: 'Article processing' });
  await expect(processing.getByText('Processing failed', { exact: true })).toBeVisible();
  await expect(processing.getByText(/prepare: failed/)).toBeHidden();
  await processing.getByText('Processing controls and history').click();
  await expect(processing).toContainText('prepare: failed');
  await expect(processing).toContainText('broken');
  await expect(processing.getByText('Execution logs are unavailable.')).toBeVisible();
  await expect(page.getByRole('region', { name: 'Article content' })).toContainText('not available');
  await expect(page.getByText('More article actions')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Mark read' })).toBeVisible();
  await expect(page.getByRole('link', { name: /Open original/ })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
