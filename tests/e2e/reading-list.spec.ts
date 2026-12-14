import { expect, test } from '@playwright/test';
import { article, mockReader } from '../helpers/reader-mock';

test('save a URL-less article, find it in the reading list and remove it without changing read or favourite', async ({ page }) => {
  const saved = article(1, { title: 'Artikel ohne Adresse', url: null, isFavorite: true });
  const other = article(2, { title: 'Bereits gelesen', isRead: true });
  const state = await mockReader(page, [saved, other]);
  state.nativeReadingList.add(other.id);
  await page.goto('/');
  const row = page.locator(`li[data-article-id="${saved.id}"]`);
  const add = row.getByRole('button', { name: 'Zur Leseliste hinzufügen' });
  const remove = row.getByRole('button', { name: 'Aus der Leseliste entfernen' });
  await add.click();
  await expect(remove).toBeVisible();
  expect(state.nativeReadingList.has(saved.id)).toBe(true);
  expect(saved).toMatchObject({ isRead: false, isFavorite: true });
  await page.reload();
  await page.getByRole('button', { name: 'Leseliste', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Gespeicherte Artikel' })).toBeVisible();
  const otherRow = page.locator(`li[data-article-id="${other.id}"]`);
  await expect(otherRow).toBeVisible();
  await page.getByRole('searchbox', { name: 'In der Leseliste suchen' }).fill('Adresse');
  await page.getByRole('button', { name: 'Suchen', exact: true }).click();
  await expect(otherRow).toHaveCount(0);
  await remove.click();
  await expect(row).toHaveCount(0);
  await expect(page.getByText('Keine passenden Artikel in der Leseliste.')).toBeVisible();
  expect([...state.nativeReadingList]).toEqual([other.id]);
  expect(saved).toMatchObject({ isRead: false, isFavorite: true });
  expect(state.calls.filter(call => call.includes('/karakeep') || call.startsWith('GET /api/v1/processing-tasks/'))).toEqual([]);
});

test('bulk saves include URL-less articles and leave both read and favourite unchanged', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  const items = [article(1, { isFavorite: true }), article(2, { url: null })];
  const state = await mockReader(page, items);
  await page.goto('/');
  await page.getByRole('button', { name: 'Auswählen', exact: true }).click();
  const bar = page.getByRole('region', { name: 'Aktionen für die Auswahl' });
  await bar.getByRole('button', { name: 'Alle auswählen' }).click();
  await bar.getByRole('button', { name: 'Zur Leseliste (2)' }).click();
  await expect(page.getByRole('status').filter({ hasText: '2 Artikel in der Leseliste gespeichert.' })).toBeVisible();
  expect([...state.nativeReadingList].sort()).toEqual(items.map(item => item.id));
  expect(items.map(({ isRead, isFavorite }) => ({ isRead, isFavorite }))).toEqual([{ isRead: false, isFavorite: true }, { isRead: false, isFavorite: false }]);
});

test('a bookmarked article shows the formatted text first and the raw text on request', async ({ page }) => {
  const item = article(1, { title: 'Aufbereiteter Artikel' });
  const state = await mockReader(page, [item]);
  state.nativeReadingList.add(item.id);
  state.content = { status: 'available', text: 'roher text ohne struktur', revision: 1, quality: 'usable', limitation: null, capturedAt: '2026-12-01T10:00:00Z',
    formatted: { text: '## Überschrift\n\nRoher Text mit **Struktur**.', current: true, completedAt: '2026-12-01T11:00:00Z', model: 'fixture' }, formatting: { state: 'succeeded', errorCode: null } } as never;
  await page.goto('/');
  await page.getByRole('button', { name: 'Aufbereiteter Artikel' }).click();
  await page.locator('summary', { hasText: /^Text$/ }).click();
  const text = page.getByRole('region', { name: 'Text', exact: true });
  await expect(text.getByRole('tab', { name: 'Aufbereitet' })).toHaveAttribute('aria-selected', 'true');
  await expect(text.getByRole('heading', { name: 'Überschrift' })).toBeVisible();
  await expect(text.locator('strong', { hasText: 'Struktur' })).toBeVisible();
  await text.getByRole('tab', { name: 'Rohtext' }).click();
  await expect(text.getByText('roher text ohne struktur')).toBeVisible();
  await expect(text.getByRole('heading', { name: 'Überschrift' })).toHaveCount(0);
});

test('without formatted text the raw text shows with the formatting state', async ({ page }) => {
  const item = article(1, { title: 'Noch roh' });
  const state = await mockReader(page, [item]);
  state.content = { status: 'available', text: 'nur roh', revision: 1, quality: 'usable', limitation: null, capturedAt: '2026-12-01T10:00:00Z', formatted: null, formatting: { state: 'running', errorCode: null } } as never;
  await page.goto('/');
  await page.getByRole('button', { name: 'Noch roh' }).click();
  await page.locator('summary', { hasText: /^Text$/ }).click();
  const text = page.getByRole('region', { name: 'Text', exact: true });
  await expect(text.getByText('Der Text wird gerade aufbereitet.')).toBeVisible();
  await expect(text.getByText('nur roh')).toBeVisible();
  await expect(text.getByRole('tab')).toHaveCount(0);
});
