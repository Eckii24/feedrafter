import { expect, test, type Page } from '@playwright/test';
import { article, mockReader, uuid, type ReaderMock } from '../helpers/reader-mock';
import { answerConfirm } from '../helpers/confirm';

const rows = (page: Page) => page.locator('li[data-article-id]');
const select = async (page: Page, title: string) => rows(page).filter({ hasText: title }).getByRole('checkbox', { name: 'Auswählen' }).check();
const bar = (page: Page) => page.getByRole('region', { name: 'Aktionen für die Auswahl' });
const startSelecting = (page: Page) => page.getByRole('button', { name: 'Auswählen', exact: true }).click();

async function open(page: Page, configure?: (state: ReaderMock) => void) {
  const state = await mockReader(page, [article(1), article(2), article(3, { mailState: 'sent' }), article(4, { url: null })]);
  state.summaries[uuid(2)] = { status: 'current', text: 'Vorhanden', contentRevision: 1, limitation: null, completedAt: '2026-12-05T10:00:00Z' };
  configure?.(state);
  await page.goto('/');
  await expect(rows(page)).toHaveCount(4);
  return state;
}

test('the selection mode shows checkboxes and the bulk bar; read, favorite and mail apply to every selected article', async ({ page }) => {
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
  await bar(page).getByRole('button', { name: 'Für Mail' }).click();
  // Already sent mail is skipped.
  expect(state.articles.map(item => item.mailState)).toEqual(['selected', 'not_selected', 'sent', 'not_selected']);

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

test('bulk summary asks first and skips articles that already have one; bulk Karakeep marks read', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  const state = await open(page, state => { state.karakeepAvailable = true; });
  await startSelecting(page);
  await bar(page).getByRole('button', { name: 'Alle auswählen' }).click();
  const summarize = bar(page).getByRole('button', { name: 'Zusammenfassen (3)' });
  await summarize.click();
  expect(await answerConfirm(page, 'Anfordern')).toContain('3 Artikel');
  await expect(page.getByRole('status').filter({ hasText: '3 Artikel: Zusammenfassung angefordert.' })).toBeVisible();
  expect(state.calls.filter(call => call.startsWith('POST') && call.endsWith('/summary'))).toHaveLength(3);

  await bar(page).getByRole('button', { name: 'Alle auswählen' }).click();
  // Article 4 has no URL, so three can go to Karakeep.
  await bar(page).getByRole('button', { name: 'Zur Leseliste (3)' }).click();
  await expect(page.getByRole('status').filter({ hasText: '3 Artikel an Karakeep übergeben und als gelesen markiert.' })).toBeVisible();
  expect(state.articles.map(item => item.isRead)).toEqual([true, true, true, false]);
  await page.getByRole('button', { name: 'Fertig' }).click();
  await expect(rows(page).first().getByRole('img', { name: 'In der Leseliste gespeichert' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('the row bookmark saves one article to Karakeep and marks it read', async ({ page }) => {
  const state = await open(page, state => { state.karakeepAvailable = true; });
  const row = rows(page).filter({ hasText: 'Artikel 1' });
  await row.getByRole('button', { name: 'Zur Leseliste hinzufügen' }).click();
  await expect(row.getByRole('img', { name: 'In der Leseliste gespeichert' })).toBeVisible();
  await expect(row.getByRole('button', { name: 'Als gelesen markieren' })).toHaveAttribute('aria-pressed', 'true');
  expect(state.articles[0]!.isRead).toBe(true);
  // No URL: the action is offered but disabled.
  await expect(rows(page).filter({ hasText: 'Artikel 4' }).getByRole('button', { name: 'Zur Leseliste hinzufügen' })).toBeDisabled();
});
