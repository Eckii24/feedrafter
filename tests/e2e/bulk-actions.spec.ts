import { expect, test, type Page } from '@playwright/test';
import { article, mockReader, uuid, type ReaderMock } from '../helpers/reader-mock';
import { answerConfirm } from '../helpers/confirm';

const rows = (page: Page) => page.locator('li[data-article-id]');
const select = async (page: Page, title: string) => rows(page).filter({ hasText: title }).getByRole('checkbox', { name: 'Auswählen' }).check();
const bar = (page: Page) => page.getByRole('region', { name: 'Aktionen für die Auswahl' });
const startSelecting = (page: Page) => page.getByRole('button', { name: 'Auswählen', exact: true }).click();

async function open(page: Page, configure?: (state: ReaderMock) => void) {
  const state = await mockReader(page, [article(1), article(2), article(3, { outboxState: 'done' }), article(4, { url: null })]);
  state.summaries[uuid(2)] = { status: 'current', text: 'Vorhanden', contentRevision: 1, limitation: null, completedAt: '2026-12-05T10:00:00Z' };
  configure?.(state);
  await page.goto('/');
  await expect(rows(page)).toHaveCount(4);
  return state;
}

test('the selection mode shows checkboxes and the bulk bar; read, favorite and outbox apply to every selected article', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const state = await open(page);
  // No bar and no checkboxes outside the selection mode; the read toggle leads each row.
  await expect(bar(page)).toHaveCount(0);
  await expect(page.getByRole('checkbox')).toHaveCount(0);
  await expect(rows(page).first().getByRole('button', { name: 'Als gelesen markieren' })).toBeVisible();
  await startSelecting(page);
  await expect(bar(page)).toContainText('0 ausgewählt');
  await expect(bar(page).getByRole('button', { name: 'Favorit', exact: true })).toBeDisabled();
  await select(page, 'Artikel 1');
  // A click on the row selects it instead of opening it.
  await rows(page).filter({ hasText: 'Artikel 3' }).getByRole('button', { name: /Artikel 3/ }).click();
  await expect(bar(page)).toContainText('2 ausgewählt');
  await expect(page.locator('[aria-expanded="true"]')).toHaveCount(0);

  await bar(page).getByRole('button', { name: 'Favorit', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: '2 Artikel zu Favoriten hinzugefügt.' })).toBeVisible();
  expect(state.articles.filter(item => item.isFavorite).map(item => item.title)).toEqual(['Artikel 1', 'Artikel 3']);
  // The selection is cleared after an action; the mode stays.
  await expect(bar(page)).toContainText('0 ausgewählt');

  await select(page, 'Artikel 1'); await select(page, 'Artikel 3');
  await bar(page).getByRole('button', { name: 'Weitergeben', exact: true }).click();
  // A done article is marked again: a new round of passing it on.
  await expect.poll(() => state.articles.map(item => item.outboxState)).toEqual(['marked', 'none', 'marked', 'none']);

  await bar(page).getByRole('button', { name: 'Alle auswählen' }).click();
  await expect(bar(page)).toContainText('4 ausgewählt');
  await bar(page).getByRole('button', { name: 'Keine auswählen' }).click();
  await expect(bar(page)).toContainText('0 ausgewählt');
  await bar(page).getByRole('button', { name: 'Alle auswählen' }).click();
  await bar(page).getByRole('button', { name: 'Gelesen', exact: true }).click();
  expect(state.articles.every(item => item.isRead)).toBe(true);
  await page.getByRole('button', { name: 'Fertig' }).click();
  await expect(bar(page)).toHaveCount(0);
  await expect(rows(page).first().getByRole('button', { name: 'Als gelesen markieren' })).toHaveAttribute('aria-pressed', 'true');
});

test('bulk summary asks first and skips articles that already have one; bulk bookmarks leave articles unread', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  const state = await open(page);
  await startSelecting(page);
  await bar(page).getByRole('button', { name: 'Alle auswählen' }).click();
  const summarize = bar(page).getByRole('button', { name: 'Zusammenfassen (3)' });
  await summarize.click();
  expect(await answerConfirm(page, 'Anfordern')).toContain('3 Artikel');
  await expect(page.getByRole('status').filter({ hasText: '3 Artikel: Zusammenfassung angefordert.' })).toBeVisible();
  expect(state.calls.filter(call => call.startsWith('POST') && call.endsWith('/summary'))).toHaveLength(3);

  await bar(page).getByRole('button', { name: 'Alle auswählen' }).click();
  // Bookmarks need no URL, so all four are saved.
  await bar(page).getByRole('button', { name: 'Zur Leseliste (4)' }).click();
  await expect(page.getByRole('status').filter({ hasText: '4 Artikel in der Leseliste gespeichert.' })).toBeVisible();
  expect(state.articles.map(item => item.isRead)).toEqual([false, false, false, false]);
  await page.getByRole('button', { name: 'Fertig' }).click();
  await expect(rows(page).first().getByRole('img', { name: 'In der Leseliste gespeichert' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('the row bookmark saves one article without marking it read, also without a URL', async ({ page }) => {
  const state = await open(page);
  const row = rows(page).filter({ hasText: 'Artikel 1' });
  await row.getByRole('button', { name: 'Zur Leseliste hinzufügen' }).click();
  await expect(row.getByRole('button', { name: 'Aus der Leseliste entfernen' })).toBeVisible();
  await expect(row.getByRole('button', { name: 'Als gelesen markieren' })).toHaveAttribute('aria-pressed', 'false');
  expect(state.articles[0]!.isRead).toBe(false);
  await expect(rows(page).filter({ hasText: 'Artikel 4' }).getByRole('button', { name: 'Zur Leseliste hinzufügen' })).toBeEnabled();
});
