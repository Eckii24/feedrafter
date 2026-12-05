import { expect, test } from '@playwright/test';

const id = '00000000-0000-4000-8000-000000000001';
const retired = '00000000-0000-4000-8000-000000000002';
const unknown = '00000000-0000-4000-8000-000000000003';
const article = { id, title: 'Score example', sourceId: null, url: null, author: null, publishedAt: null, importedAt: '2026-01-01T00:00:00Z', kind: 'article', isRead: false, mailState: 'not_selected', scoreValue: 14.249999999999998 };

test('mobile reader formats scores and names historical score tasks without writes', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  let writes = 0;
  await page.route('**/api/v1/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (route.request().method() !== 'GET') { writes++; return route.abort(); }
    if (path === '/api/v1/articles') return route.fulfill({ json: { items: [article], nextCursor: null } });
    if (path === `/api/v1/articles/${id}`) return route.fulfill({ json: article });
    if (path === '/api/v1/scores') return route.fulfill({ json: { items: [{ id, name: 'Signal', active: true, deletedAt: null }, { id: retired, name: 'Retired score', active: false, deletedAt: '2026-01-01' }] } });
    if (path.endsWith('/processing')) return route.fulfill({ json: { eligibility: 'already_started', tasks: [{ id: 'task1', action: 'score', state: 'succeeded', generation: 1, errorCode: null, scoreTargetId: retired }, { id: 'task2', action: 'score', state: 'failed', generation: 2, errorCode: 'failed', scoreTargetId: unknown }] } });
    if (path === `/api/v1/articles/${id}/scores`) return route.fulfill({ json: { items: [{ scoreTargetId: id, name: 'Signal', active: true, deleted: false, value: 14.249999999999998, calculatedAt: '2026-01-01T00:00:00Z', contentRevision: 1, assignmentRevision: 1, stale: false, condensed: false, limited: false, latestTask: null }] } });
    if (path.endsWith('/summary')) return route.fulfill({ json: { status: 'missing' } });
    if (path.endsWith('/catalog')) return route.fulfill({ json: { category: { id, label: 'Fallback', archivedAt: null }, tags: [], assignmentRevision: 0 } });
    if (path.endsWith('/categories') || path.endsWith('/tags')) return route.fulfill({ json: { items: [] } });
    return route.abort();
  });
  await page.goto('/');
  await page.getByText('Suche & Filter').click();
  await page.getByRole('combobox', { name: /^Sortieren nach/ }).selectOption('score');
  const scoreSelect = page.getByRole('combobox', { name: 'Score', exact: true });
  await expect(scoreSelect.getByRole('option', { name: 'Signal' })).toBeAttached();
  await expect(scoreSelect.getByRole('option', { name: 'Retired score' })).toHaveCount(0);
  await scoreSelect.selectOption(id);
  await page.getByRole('button', { name: 'Filter anwenden' }).click();
  await expect(page.getByRole('button', { name: /Score example/ })).toContainText('Score: 14.25');
  await page.getByRole('button', { name: /Score example/ }).click();
  await expect(page.getByRole('region', { name: 'Bewertungen' }).getByRole('button', { name: 'Signal: 14.25. Details' })).toBeVisible();
  const processing = page.getByRole('region', { name: 'Verarbeitung' });
  await expect(processing).toContainText('Retired score:');
  await expect(processing).toContainText('Unbekannte Bewertung');
  await expect(processing).not.toContainText(retired);
  await expect(processing).not.toContainText(unknown);
  expect(writes).toBe(0);
});