import { expect, test } from '@playwright/test';

const id = '00000000-0000-4000-8000-000000000001';
const article = { id, title: 'Long article', sourceId: null, url: 'https://example.com', author: null, publishedAt: null, importedAt: '2026-01-01T00:00:00Z', kind: 'article', isRead: false, mailState: 'not_selected', scoreValue: null };

test('selecting the already selected desktop article preserves its detail', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 850 });
  await page.route('**/api/v1/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/v1/events') return route.abort();
    if (path === '/api/v1/articles') return route.fulfill({ json: { items: [article], nextCursor: null } });
    if (path === `/api/v1/articles/${id}`) return route.fulfill({ json: article });
    if (path === '/api/v1/scores' || path.endsWith('/scores')) return route.fulfill({ json: { items: [] } });
    if (path.endsWith('/processing')) return route.fulfill({ json: { eligibility: 'already_started', tasks: [] } });
    if (path.endsWith('/content') || path.endsWith('/summary')) return route.fulfill({ json: { status: 'missing' } });
    return route.abort();
  });
  await page.goto('/');
  const item = page.getByRole('button', { name: /Long article/ });
  await item.click();
  await expect(page.getByRole('heading', { name: 'Long article' })).toBeVisible();
  await item.click();
  await expect(page.getByRole('heading', { name: 'Long article' })).toBeVisible();
});

for (const width of [390, 1440]) {
  test(`processing recovery precedes long content at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 850 });
    await page.route('**/api/v1/**', route => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/api/v1/articles') return route.fulfill({ json: { items: [article], nextCursor: null } });
      if (path === `/api/v1/articles/${id}`) return route.fulfill({ json: article });
      if (path === '/api/v1/scores' || path.endsWith('/scores')) return route.fulfill({ json: { items: [] } });
      if (path.endsWith('/processing')) return route.fulfill({ json: { eligibility: 'already_started', tasks: [{ id: 'failed', action: 'scores', state: 'failed', generation: 1, scoreTargetId: 's', errorCode: 'broken' }] } });
      if (path.endsWith('/content')) return route.fulfill({ json: { status: 'available', text: 'long content '.repeat(3000), revision: 1, quality: 'good', limitation: null, capturedAt: '2026-01-01T00:00:00Z' } });
      if (path.endsWith('/summary')) return route.fulfill({ json: { status: 'missing' } });
      return route.abort();
    });
    await page.goto('/');
    await page.getByRole('button', { name: /Long article/ }).click();
    const processing = page.getByRole('region', { name: 'Verarbeitung' });
    await expect(processing.getByText('Verarbeitung teilweise fehlgeschlagen', { exact: true })).toBeVisible();
    const entry = processing.getByText('Verarbeitung steuern und Verlauf');
    const box = await entry.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.y).toBeGreaterThanOrEqual(0);
    expect(box!.y + box!.height).toBeLessThanOrEqual(850);
    await expect(processing.locator('details')).not.toHaveAttribute('open', '');
    await expect(processing.getByRole('button', { name: 'Bewertung wiederholen' })).toBeHidden();
    // No summary yet: only the request button shows, so long content stays close.
    await expect(page.getByRole('toolbar', { name: 'Artikelaktionen' }).getByRole('button', { name: 'Zusammenfassung anfordern' })).toBeVisible();
    expect(await processing.evaluate(el => !!(el.compareDocumentPosition(document.querySelector('[aria-label="Artikeltext"]')!) & Node.DOCUMENT_POSITION_FOLLOWING))).toBe(true);
  });
}

test('uncertain score retry stays fenced across stale polls and reload until newer history appears', async ({ page }) => {
  let newer = false;
  let newerFailed = false;
  let posts = 0;
  let reads = 0;
  const failed = { id: 'failed-score', action: 'scores', state: 'failed', generation: 1, scoreTargetId: 's', errorCode: 'broken' };
  await page.route('**/api/v1/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/scores/retry')) { posts++; return route.abort('failed'); }
    if (path === '/api/v1/articles') return route.fulfill({ json: { items: [article], nextCursor: null } });
    if (path === `/api/v1/articles/${id}`) return route.fulfill({ json: article });
    if (path === '/api/v1/scores' || path.endsWith('/scores')) return route.fulfill({ json: { items: [] } });
    if (path.endsWith('/processing')) { reads++; return route.fulfill({ json: { eligibility: 'already_started', tasks: newer ? [failed, { ...failed, id: 'new', state: newerFailed ? 'failed' : 'running', generation: 2 }] : [failed] } }); }
    if (path.endsWith('/content') || path.endsWith('/summary')) return route.fulfill({ json: { status: 'missing' } });
    return route.abort();
  });
  await page.goto('/');
  await page.getByRole('button', { name: /Long article/ }).click();
  const processing = page.getByRole('region', { name: 'Verarbeitung' });
  await processing.getByText('Verarbeitung steuern und Verlauf').click();
  const retry = processing.getByRole('button', { name: 'Bewertung wiederholen' });
  await expect(retry).toBeEnabled();
  await retry.click();
  await expect(processing).toContainText('Neue Bewertung nicht bestätigt');
  await expect.poll(() => reads).toBeGreaterThan(1);
  await expect(retry).toBeDisabled();
  await page.reload();
  await page.getByRole('button', { name: /Long article/ }).click();
  await processing.getByText('Verarbeitung steuern und Verlauf').click();
  await expect(retry).toBeDisabled();
  expect(posts).toBe(1);
  newer = true;
  await expect(processing).toContainText('Verarbeitung läuft', { timeout: 7000 });
  await expect(retry).toHaveCount(0);
  newerFailed = true;
  await expect(retry).toBeEnabled({ timeout: 7000 });
  expect(posts).toBe(1);
});

test('uncertain pipeline retry remains fenced after stale history and reload', async ({ page }) => {
  const failed = { id: 'failed-pipeline', action: 'category', state: 'failed', generation: 1, scoreTargetId: null, endedAt: '2026-01-01T00:00:00Z', errorCode: 'broken' };
  await page.route('**/api/v1/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/pipeline/retry')) return route.abort('failed');
    if (path === '/api/v1/articles') return route.fulfill({ json: { items: [article], nextCursor: null } });
    if (path === `/api/v1/articles/${id}`) return route.fulfill({ json: article });
    if (path === '/api/v1/scores' || path.endsWith('/scores')) return route.fulfill({ json: { items: [] } });
    if (path.endsWith('/processing')) return route.fulfill({ json: { eligibility: 'already_started', tasks: [failed] } });
    if (path.endsWith('/content') || path.endsWith('/summary')) return route.fulfill({ json: { status: 'missing' } });
    return route.abort();
  });
  await page.goto('/');
  await page.getByRole('button', { name: /Long article/ }).click();
  const processing = page.getByRole('region', { name: 'Verarbeitung' });
  await processing.getByText('Verarbeitung steuern und Verlauf').click();
  const retry = processing.getByRole('button', { name: 'Kategorie und Bewertung wiederholen' });
  await retry.click();
  await expect(processing).toContainText('Wiederholung nicht bestätigt');
  await expect(retry).toBeDisabled();
  await page.reload();
  await page.getByRole('button', { name: /Long article/ }).click();
  await processing.getByText('Verarbeitung steuern und Verlauf').click();
  await expect(retry).toBeDisabled();
});

test('uncertain preparation retry remains fenced after stale history and reload', async ({ page }) => {
  await page.route('**/api/v1/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/processing/retry')) return route.abort('failed');
    if (path === '/api/v1/articles') return route.fulfill({ json: { items: [article], nextCursor: null } });
    if (path === `/api/v1/articles/${id}`) return route.fulfill({ json: article });
    if (path === '/api/v1/scores' || path.endsWith('/scores')) return route.fulfill({ json: { items: [] } });
    if (path.endsWith('/processing')) return route.fulfill({ json: { eligibility: 'already_started', retryFailedTaskId: 'failed-preparation', tasks: [{ id: 'failed-preparation', action: 'prepare', state: 'failed', generation: 1, scoreTargetId: null, errorCode: 'broken' }] } });
    if (path.endsWith('/content') || path.endsWith('/summary')) return route.fulfill({ json: { status: 'missing' } });
    return route.abort();
  });
  await page.goto('/');
  await page.getByRole('button', { name: /Long article/ }).click();
  const processing = page.getByRole('region', { name: 'Verarbeitung' });
  await processing.getByText('Verarbeitung steuern und Verlauf').click();
  const retry = processing.getByRole('button', { name: 'Inhalt erneut abrufen' });
  await retry.click();
  await expect(processing).toContainText('Neuer Abruf nicht bestätigt');
  await expect(retry).toBeDisabled();
  await page.reload();
  await page.getByRole('button', { name: /Long article/ }).click();
  await processing.getByText('Verarbeitung steuern und Verlauf').click();
  await expect(retry).toBeDisabled();
});
