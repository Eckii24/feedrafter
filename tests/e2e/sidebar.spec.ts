import { expect, test } from '@playwright/test';
import { article, mockReader } from '../helpers/reader-mock';

test('desktop: the sidebar lists the views with counts, adds links at the top and edits the view in use', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const state = await mockReader(page, [article(1), article(2)]);
  state.viewCounts = { [state.views[0]!.id]: 2, [state.views[1]!.id]: 1234 };
  await page.goto('/');
  const sidebar = page.getByRole('complementary', { name: 'Seitenleiste' });
  await expect(sidebar.getByRole('button', { name: 'Link zur Leseliste hinzufügen' })).toBeVisible();
  const views = sidebar.getByRole('group', { name: 'Ansichten' });
  await expect(views.getByRole('button')).toHaveText(['Ungelesen', 'Alle', 'Gelesen', '★ Favoriten']);
  await expect(views.getByRole('button', { name: 'Ungelesen', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(views.getByRole('button', { name: 'Ungelesen', exact: true })).toHaveAccessibleDescription('Anzahl: 2');
  await expect(sidebar).toContainText('999+');
  // No drawer button on a wide screen.
  await expect(page.getByRole('button', { name: 'Listen', exact: true })).toBeHidden();
  await sidebar.getByRole('button', { name: 'Ansicht bearbeiten' }).click();
  await expect(page.locator('#filter-panel').getByRole('textbox', { name: 'Name der Ansicht' })).toBeFocused();
  await sidebar.getByRole('button', { name: '＋ Neu' }).click();
  await expect(page.locator('#filter-panel').getByRole('textbox', { name: 'Name der neuen Ansicht' })).toBeFocused();
  await views.getByRole('button', { name: 'Gelesen', exact: true }).click();
  await expect(views.getByRole('button', { name: 'Gelesen', exact: true })).toHaveAttribute('aria-pressed', 'true');
});

test('phone: the lists drawer opens from the header, chooses a view, closes on Escape and returns the focus', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockReader(page, [article(1), article(2, { isRead: true })]);
  await page.goto('/');
  await expect(page.getByRole('complementary', { name: 'Seitenleiste' })).toBeHidden();
  const opener = page.getByRole('button', { name: 'Listen', exact: true });
  await opener.click();
  const drawer = page.getByRole('dialog', { name: 'Listen' });
  await expect(drawer.getByRole('button', { name: 'Ungelesen', exact: true })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(drawer).toHaveCount(0);
  await expect(opener).toBeFocused();
  // The toolbar names the view in use and opens the drawer, too.
  await page.getByRole('button', { name: 'Listen – Ungelesen' }).click();
  await drawer.getByRole('button', { name: 'Gelesen', exact: true }).click();
  await expect(drawer).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Listen – Gelesen' })).toBeVisible();
  await expect(page.locator('li[data-article-id]')).toHaveCount(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
