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

test('article score explanation loads on disclosure and distinguishes historic inputs from legacy results', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 850 });
  const article = { id: '00000000-0000-4000-8000-000000000001', title: 'Article with history', sourceId: null, importedAt: '2026-01-01T00:00:00Z', publishedAt: null, kind: 'article', isRead: false, scoreValue: null };
  let details = 0;
  await page.route('**/api/v1/**', route => {
    const { pathname } = new URL(route.request().url());
    if (pathname === '/api/v1/articles') return route.fulfill({ json: { items: [article], nextCursor: null } });
    if (pathname === '/api/v1/scores') return route.fulfill({ json: { items: [
      { id: 'current', name: 'Signal', active: true, deletedAt: null, prompt: 'Current prompt not in explanation' },
      { id: 'legacy', name: 'Prior', active: true, deletedAt: null },
    ] } });
    const results = [{ scoreTargetId: 'current', name: 'Signal', value: 75, stale: true, latestTask: null }, { scoreTargetId: 'legacy', name: 'Prior', value: 25, stale: false, latestTask: null }];
    if (pathname === '/api/v1/article-scores') return route.fulfill({ json: { items: [{ articleId: article.id, scores: results }] } });
    if (pathname === `/api/v1/articles/${article.id}/scores`) {
      details++;
      return route.fulfill({ json: { items: [
        { ...results[0], model: 'test/test-model', inputSnapshot: { version: 1, mode: 'generator', titleIncluded: true, contentIncluded: true, category: 'Historische Kategorie', categoryWeight: { preference: 0.5, signals: 2 }, sourceWeight: null, tagWeights: { total: 14, items: [{ tag: 'Historisches Schlagwort', preference: -0.75, signals: 3 }] } } },
        { ...results[1], model: null, inputSnapshot: null },
      ] } });
    }
    return route.abort();
  });
  await page.goto('/');
  await page.getByRole('button', { name: /Article with history/ }).click();
  const summary = page.getByText('Bewertungen erklären', { exact: true });
  await expect(summary).toBeVisible();
  expect(details).toBe(0);
  await summary.focus();
  await page.keyboard.press('Enter');
  const explanation = page.locator('details').filter({ has: summary });
  await expect(explanation.getByRole('heading', { name: 'Signal: 75 (veraltet)' })).toBeVisible();
  await expect(explanation.getByRole('heading', { name: 'Prior: 25' })).toBeVisible();
  await expect(explanation).toContainText('Bewertung mit dem Langtextmodell');
  await expect(explanation).toContainText('Kategorie: Historische Kategorie');
  await expect(explanation).toContainText('Kategorie-Präferenz: +0,5 (2 Signale)');
  await expect(explanation).toContainText('Historisches Schlagwort: -0,75 (3 Signale)');
  await expect(explanation).toContainText('Quellen-Präferenz: nicht verfügbar');
  await expect(explanation).toContainText('1 von 14 angezeigt');
  await expect(explanation).toContainText('keine Eingaben gespeichert');
  await expect(explanation).toContainText('keine Rechenformel');
  await expect(explanation).not.toContainText('Current prompt');
  expect(details).toBe(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.keyboard.press('Enter');
  await expect(explanation.getByRole('heading', { name: 'Prior: 25' })).not.toBeVisible();
});

test('1280px: scores short (dots) behind the title and long (badges) in another line', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 850 });
  const article = { id: '00000000-0000-4000-8000-000000000001', title: 'Dotted article', sourceId: null, importedAt: '2026-01-01T00:00:00Z', publishedAt: null, kind: 'article', isRead: false, scoreValue: null };
  const layout = { desktop: { line2: ['title', 'scoreDots'], line3: ['scores'] }, mobile: {} };
  await page.route('**/api/v1/**', route => {
    const { pathname } = new URL(route.request().url());
    if (pathname === '/api/v1/articles') return route.fulfill({ json: { items: [article], nextCursor: null } });
    if (pathname === '/api/v1/settings/list-layout') return route.fulfill({ json: { layout, custom: true } });
    if (pathname === '/api/v1/scores') return route.fulfill({ json: { items: [{ id: 'signal', name: 'Signal', active: true, deletedAt: null }] } });
    if (pathname === '/api/v1/article-scores') return route.fulfill({ json: { items: [{ articleId: article.id, scores: [{ scoreTargetId: 'signal', value: 75, stale: false, latestTask: null }] }] } });
    return route.abort();
  });
  await page.goto('/');
  const title = page.getByRole('button', { name: /Dotted article/ });
  await expect(title.locator('.score-dot')).toHaveCount(1);
  await expect(title.locator('.score-dot')).toHaveAttribute('title', 'Signal: 75');
  const row = page.locator('li', { has: title });
  await expect(row.getByText('Signal:', { exact: true })).toBeVisible();
  await expect(title.getByText('Signal:', { exact: true })).toHaveCount(0);
});
