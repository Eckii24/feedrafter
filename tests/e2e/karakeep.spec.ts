import { expect, test } from '@playwright/test';
import { article, mockReader } from '../helpers/reader-mock';

test('the Karakeep mirror is a setting; a bookmark stays unread and shows the mirror state', async ({ page }) => {
  const item = article(1, { title: 'Gespiegelter Artikel' });
  const state = await mockReader(page, [item]);
  state.karakeepAvailable = true;
  await page.goto('/');
  const row = page.locator(`li[data-article-id="${item.id}"]`);
  await page.getByRole('button', { name: 'Einstellungen', exact: true }).click();
  const mirror = page.getByRole('checkbox', { name: 'Lesezeichen zusätzlich in Karakeep speichern' });
  await expect(mirror).not.toBeChecked();
  await mirror.check();
  await page.getByRole('button', { name: 'Leseliste speichern' }).click();
  await expect(page.getByText('Leselisten-Einstellung gespeichert.')).toBeVisible();
  expect(state.karakeepMirror).toBe(true);
  await page.getByRole('button', { name: 'Zurück zur Liste' }).click();
  await row.getByRole('button', { name: 'Gespiegelter Artikel' }).click();
  await row.getByRole('button', { name: 'Zur Leseliste hinzufügen' }).first().click();
  await expect(row.getByRole('status').filter({ hasText: 'In der Leseliste gespeichert. Auch in Karakeep gespeichert.' })).toBeVisible();
  expect(item).toMatchObject({ isRead: false, karakeepState: 'saved' });
});

test('without Karakeep configured the setting explains why it has no effect', async ({ page }) => {
  await mockReader(page, [article(1)]);
  await page.goto('/#settings/general');
  await expect(page.getByText('Karakeep ist in dieser Installation nicht konfiguriert; die Einstellung wirkt erst, wenn es eingerichtet ist.')).toBeVisible();
});
