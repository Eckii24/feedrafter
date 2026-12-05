import { expect, test } from '@playwright/test';

const id = '00000000-0000-4000-8000-000000000001';
const failed = '00000000-0000-4000-8000-000000000002';
const article = { id, title: 'Reader title', sourceId: null, url: 'https://example.com', author: null, publishedAt: null, importedAt: '2026-01-01T00:00:00Z', kind: 'article', isRead: false, mailState: 'not_selected', scoreValue: null };
const scores = [{ scoreTargetId: 's1', name: 'Facts', active: true, deleted: false, value: 1, stale: false, latestTask: null }, { scoreTargetId: 's2', name: 'Hype', active: true, deleted: false, value: 2, stale: false, latestTask: null }];
for (const width of [320, 390, 1440]) {
  test(`published text and fenced retry at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 850 });
    let posts = 0;
    await page.route('**/api/v1/**', async route => {
      const path = new URL(route.request().url()).pathname;
      if (path.endsWith('/pipeline/retry') && route.request().method() === 'POST') { posts++; expect(route.request().postDataJSON()).toEqual({ failedTaskId: failed }); return route.fulfill({ status: 202, json: { kind: 'not_eligible' } }); }
      if (route.request().method() !== 'GET') return route.abort();
      if (path === '/api/v1/articles') return route.fulfill({ json: { items: [article], nextCursor: null } });
      if (path === `/api/v1/articles/${id}`) return route.fulfill({ json: article });
      if (path === '/api/v1/scores') return route.fulfill({ json: { items: [] } });
      if (path.endsWith('/scores')) return route.fulfill({ json: { items: scores } });
      if (path.endsWith('/content')) return route.fulfill({ json: { status: 'outdated', text: 'First line\n<script>alert(1)</script>', revision: 2, quality: 'limited', limitation: 'Partial capture', capturedAt: '2026-01-01T00:00:00Z' } });
      if (path.endsWith('/processing')) return route.fulfill({ json: { eligibility: 'already_started', tasks: [{ id: failed, action: 'category', state: 'failed', errorCode: 'broken', generation: 1, scoreTargetId: null, endedAt: '2026-01-01T00:00:00Z' }] } });
      if (path.endsWith('/summary')) return route.fulfill({ json: { status: 'missing' } });
      return route.abort();
    });
    await page.goto('/');
    await page.getByRole('button', { name: /Reader title/ }).click();
    const content = page.getByRole('region', { name: 'Artikeltext' });
    await expect(content).toContainText('First line');
    await expect(content).toContainText('<script>alert(1)</script>');
    await expect(content.locator('script')).toHaveCount(0);
    await expect(content).toContainText('Veraltet');
    await expect(content).toContainText('Partial capture');
    await expect(page.getByRole('button', { name: /^Facts: / })).toBeVisible();
    await expect(page.getByRole('button', { name: /^Hype: / })).toBeVisible();
    const processing = page.getByRole('region', { name: 'Verarbeitung' });
    await expect(processing).toContainText('fehlgeschlagen');
    await expect(processing.getByText('broken')).toBeHidden();
    await processing.getByText('Verarbeitung steuern und Verlauf').click();
    await expect(processing).toContainText('Eine Wiederholung sendet den Inhalt');
    await processing.getByRole('button', { name: 'Kategorie und Bewertung wiederholen' }).click();
    await expect(processing).toContainText('Wiederholung nicht möglich');
    expect(posts).toBe(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  });
}

test('content loading, missing, empty and errors remain distinct', async ({ page }) => {
  let mode = 'loading';
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/v1/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/v1/articles') return route.fulfill({ json: { items: [article], nextCursor: null } });
    if (path === `/api/v1/articles/${id}`) return route.fulfill({ json: article });
    if (path === '/api/v1/scores' || path.endsWith('/scores')) return route.fulfill({ json: { items: [] } });
    if (path.endsWith('/processing')) return route.fulfill({ json: { eligibility: 'already_started', tasks: [] } });
    if (path.endsWith('/content')) {
      if (mode === 'loading') { await gate; return route.fulfill({ json: { status: 'missing' } }); }
      if (mode === 'error') return route.fulfill({ status: 500, json: {} });
      return route.fulfill({ json: { status: 'available', text: '  ', revision: 1, quality: 'good', limitation: null, capturedAt: '2026-01-01T00:00:00Z' } });
    }
    return route.abort();
  });
  await page.goto('/');
  await page.getByRole('button', { name: /Reader title/ }).click();
  const content = page.getByRole('region', { name: 'Artikeltext' });
  await expect(content).toContainText('Text wird geladen');
  release();
  await expect(content).toContainText('Noch kein Text gespeichert');
  mode = 'error';
  await page.reload();
  await page.getByRole('button', { name: /Reader title/ }).click();
  await expect(content).toContainText('konnte nicht geladen werden');
  mode = 'empty';
  await page.reload();
  await page.getByRole('button', { name: /Reader title/ }).click();
  await expect(content).toContainText('Der gespeicherte Text ist leer');
});

test('superseded failed pipeline task offers no retry', async ({ page }) => {
  await page.route('**/api/v1/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/v1/articles') return route.fulfill({ json: { items: [article], nextCursor: null } });
    if (path === `/api/v1/articles/${id}`) return route.fulfill({ json: article });
    if (path === '/api/v1/scores' || path.endsWith('/scores')) return route.fulfill({ json: { items: [] } });
    if (path.endsWith('/processing')) return route.fulfill({ json: { eligibility: 'already_started', tasks: [
      { id: failed, action: 'category', state: 'failed', errorCode: 'broken', generation: 1, scoreTargetId: null, endedAt: '2026-01-01T00:00:00Z' },
      { id: 'newer', action: 'category', state: 'running', errorCode: null, generation: 2, scoreTargetId: null, endedAt: null },
    ] } });
    return route.abort();
  });
  await page.goto('/');
  await page.getByRole('button', { name: /Reader title/ }).click();
  const processing = page.getByRole('region', { name: 'Verarbeitung' });
  await expect(processing).toContainText('Verarbeitung läuft');
  await processing.getByText('Verarbeitung steuern und Verlauf').click();
  await expect(processing.getByRole('button', { name: 'Kategorie und Bewertung wiederholen' })).toHaveCount(0);
});
