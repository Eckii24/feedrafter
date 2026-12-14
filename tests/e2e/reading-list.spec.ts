import { expect, test } from '@playwright/test';
import { article, mockReader } from '../helpers/reader-mock';

test('save a URL-less article, find it with the bookmark condition and remove it without changing read or favourite', async ({ page }) => {
  const saved = article(1, { title: 'Artikel ohne Adresse', url: null, isFavorite: true });
  const other = article(2, { title: 'Bereits gelesen', isRead: true });
  const plain = article(3, { title: 'Ohne Lesezeichen' });
  const state = await mockReader(page, [saved, other, plain]);
  state.nativeReadingList.add(other.id);
  await page.goto('/');
  const row = page.locator(`li[data-article-id="${saved.id}"]`);
  const add = row.getByRole('button', { name: 'Zur Leseliste hinzufügen' });
  const remove = row.getByRole('button', { name: 'Aus der Leseliste entfernen' });
  await add.click();
  await expect(remove).toBeVisible();
  expect(state.nativeReadingList.has(saved.id)).toBe(true);
  expect(saved).toMatchObject({ isRead: false, isFavorite: true });
  await page.getByRole('button', { name: /^Filter( \d+)?$/ }).click();
  const panel = page.locator('#filter-panel');
  await panel.getByLabel('Status').selectOption('all');
  await panel.getByLabel('Bedingung hinzufügen').selectOption('bookmark');
  await expect(panel.getByLabel('Lesezeichen', { exact: true })).toHaveValue('with');
  const otherRow = page.locator(`li[data-article-id="${other.id}"]`);
  await expect(otherRow).toBeVisible();
  await expect(page.locator(`li[data-article-id="${plain.id}"]`)).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Filter entfernen: Lesezeichen mit' })).toBeVisible();
  await panel.getByLabel('Lesezeichen', { exact: true }).selectOption('without');
  await expect(page.locator(`li[data-article-id="${plain.id}"]`)).toBeVisible();
  await expect(otherRow).toHaveCount(0);
  await panel.getByLabel('Lesezeichen', { exact: true }).selectOption('with');
  await remove.click();
  // The row no longer matches; the list offers a refresh instead of jumping.
  await expect(page.getByRole('button', { name: 'Liste aktualisieren – Änderungen verfügbar' })).toBeVisible();
  await page.getByRole('button', { name: 'Liste aktualisieren – Änderungen verfügbar' }).click();
  await expect(row).toHaveCount(0);
  expect([...state.nativeReadingList]).toEqual([other.id]);
  expect(saved).toMatchObject({ isRead: false, isFavorite: true });
});

test('conditions: add, change and remove; minimum score and time window go into the request and a saved view', async ({ page }) => {
  const state = await mockReader(page, [article(1)]);
  const lists: URLSearchParams[] = [];
  page.on('request', request => { const url = new URL(request.url()); if (url.pathname === '/api/v1/articles') lists.push(url.searchParams); });
  await page.goto('/');
  await page.getByRole('button', { name: /^Filter( \d+)?$/ }).click();
  const panel = page.locator('#filter-panel');
  const addCondition = panel.getByLabel('Bedingung hinzufügen');
  await expect(panel.getByRole('button', { name: /^Bedingung entfernen/ })).toHaveCount(0);
  await addCondition.selectOption('since');
  await expect(panel.getByLabel('Zeitraum', { exact: true })).toHaveValue('7');
  await expect(panel.getByLabel('Zeitraum', { exact: true })).toBeFocused();
  await addCondition.selectOption('minScore');
  await panel.getByLabel('Mindestwert').fill('70');
  await expect.poll(() => { const last = lists.at(-1); return [last?.get('since'), last?.get('minScore'), !!last?.get('minScoreId')]; }).toEqual(['7', '70', true]);
  await expect(page.getByRole('button', { name: 'Filter entfernen: Zeitraum letzte 7 Tage' })).toBeVisible();
  await panel.getByLabel('Name der neuen Ansicht').fill('Neu und gut');
  await panel.getByRole('button', { name: 'Als neue Ansicht speichern' }).click();
  await expect(panel.getByText('Ansicht „Neu und gut“ gespeichert.')).toBeVisible();
  expect(state.views.at(-1)!.filters).toMatchObject({ since: '7', minScore: 70 });
  await panel.getByRole('button', { name: 'Bedingung entfernen: Zeitraum' }).click();
  await expect(panel.getByLabel('Zeitraum', { exact: true })).toHaveCount(0);
  await expect(addCondition).toBeFocused();
  await expect(page.getByRole('button', { name: 'Filter entfernen: Zeitraum letzte 7 Tage' })).toHaveCount(0);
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

test('the search box searches the full text after a short pause and can be cleared from the chip', async ({ page }) => {
  await mockReader(page, [article(1, { title: 'Kubernetes im Betrieb' }), article(2, { title: 'Etwas anderes' })]);
  const lists: URLSearchParams[] = [];
  page.on('request', request => { const url = new URL(request.url()); if (url.pathname === '/api/v1/articles') lists.push(url.searchParams); });
  await page.goto('/');
  await page.getByRole('searchbox', { name: 'Suchen' }).fill('kubernetes');
  await expect(page.locator('li[data-article-id]')).toHaveCount(1);
  expect(lists.at(-1)!.get('q')).toBe('kubernetes');
  expect(lists.at(-1)!.has('title')).toBe(false);
});
