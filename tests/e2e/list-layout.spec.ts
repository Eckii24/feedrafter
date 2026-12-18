import { expect, test } from '@playwright/test';
import { article, mockReader } from '../helpers/reader-mock';

test('settings: move actions and information, add a menu separator, see the preview and save the default', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const state = await mockReader(page, [article(1, { title: 'Erster Artikel' })]);
  await page.goto('/#settings/general');
  const section = page.getByRole('region', { name: 'Listenansicht' });
  const right = section.getByRole('region', { name: 'Rechts vom Titel' });
  await expect(right.getByRole('listitem')).toHaveText([/Favorit/, /Weitergeben/, /Lesezeichen/]);
  await section.getByLabel('Platz: Favorit').selectOption({ label: 'Menü „Weitere Aktionen“' });
  await expect(right.getByRole('listitem')).toHaveText([/Weitergeben/, /Lesezeichen/]);
  await section.getByLabel('Platz: Datum').selectOption({ label: 'Zeile 3' });
  await section.getByRole('button', { name: 'Lesezeichen nach oben' }).click();
  await expect(right.getByRole('listitem')).toHaveText([/Lesezeichen/, /Weitergeben/]);
  await section.getByRole('button', { name: '＋ Trenner' }).click();
  await section.getByLabel('Platz: Gelesen/ungelesen').selectOption({ label: 'Menü „Weitere Aktionen“' });
  // The preview follows the draft: no read toggle left of the title, the bookmark first on the right.
  const preview = section.getByRole('region', { name: 'Vorschau' });
  await expect(preview.getByRole('button', { name: 'Als gelesen markieren' })).toHaveCount(0);
  await expect(preview.getByRole('button', { name: 'Aus der Leseliste entfernen' })).toBeVisible();
  await section.getByRole('button', { name: 'Zeilenaufbau speichern' }).click();
  await expect(section.getByText('Zeilenaufbau gespeichert.')).toBeVisible();
  expect(state.listLayout!.desktop).toEqual({ line1: ['source', 'duration', 'category', 'summaryChip', 'feedbackChip'], line2: ['title', 'scores'], line3: ['date'], left: [], right: ['bookmark', 'outbox'],
    menu: ['summarize', 'original', 'vote', '|', 'reevaluate', 'recategorize', 'retag', 'favorite', '|', 'read'] });
  // The reader uses it: no read toggle and no star in the row, both in the menu.
  await page.getByRole('button', { name: 'Zurück zur Liste' }).click();
  const row = page.locator(`li[data-article-id="${article(1).id}"]`);
  await expect(row.getByRole('button', { name: 'Favorit' })).toHaveCount(0);
  await expect(row.getByRole('button', { name: 'Als gelesen markieren' })).toHaveCount(0);
  await row.getByRole('button', { name: 'Weitere Aktionen' }).click();
  await expect(page.getByRole('menuitemcheckbox', { name: 'Favorit' })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: 'Als gelesen markieren' })).toBeVisible();
});

test('a view changes one group in the filter panel and inherits the rest; the other views keep the default', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const state = await mockReader(page, [article(1, { title: 'Erster Artikel' }), article(2, { title: 'Gelesener Artikel', isRead: true })]);
  await page.goto('/');
  const row = page.locator(`li[data-article-id="${article(1).id}"]`);
  await expect(row.getByRole('button', { name: 'Favorit' })).toBeVisible();
  await page.getByRole('complementary', { name: 'Seitenleiste' }).getByRole('button', { name: 'Ansicht bearbeiten' }).click();
  const panel = page.locator('#filter-panel');
  await panel.getByText('Zeilenaufbau: Standard').click();
  await expect(panel.getByRole('region', { name: 'Rechts vom Titel' }).getByText('erbt von Standard (Desktop)')).toBeVisible();
  await panel.getByLabel('Platz: Favorit').selectOption({ label: 'Ausgeblendet' });
  await expect(panel.getByRole('region', { name: 'Rechts vom Titel' }).getByText('eigen', { exact: true })).toBeVisible();
  await panel.getByRole('button', { name: 'Ansicht speichern', exact: true }).click();
  await expect(panel.getByText('Ansicht „Ungelesen“ gespeichert.')).toBeVisible();
  // Only the changed group is the view's own; everything else still comes from the default.
  expect((state.views[0] as { layout?: unknown }).layout).toEqual({ desktop: { right: ['outbox', 'bookmark'] }, mobile: {} });
  await expect(row.getByRole('button', { name: 'Favorit' })).toHaveCount(0);
  await page.getByRole('group', { name: 'Ansichten' }).getByRole('button', { name: 'Alle', exact: true }).click();
  await expect(row.getByRole('button', { name: 'Favorit' })).toBeVisible();
});

test('the mobile default can inherit everything from desktop', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const state = await mockReader(page, [article(1, { title: 'Erster Artikel' })]);
  await page.goto('/#settings/general');
  const section = page.getByRole('region', { name: 'Listenansicht' });
  await section.getByRole('tab', { name: 'Mobil' }).click();
  await section.getByRole('button', { name: 'Mobil komplett erben' }).click();
  await expect(section.getByRole('region', { name: 'Menü „Weitere Aktionen“' }).getByText('erbt von Desktop')).toBeVisible();
  await expect(section.getByRole('region', { name: 'Rechts vom Titel' }).getByRole('listitem')).toHaveText([/Favorit/, /Weitergeben/, /Lesezeichen/]);
  await section.getByRole('button', { name: 'Zeilenaufbau speichern' }).click();
  await expect(section.getByText('Zeilenaufbau gespeichert.')).toBeVisible();
  expect(state.listLayout!.mobile).toEqual({});
});
