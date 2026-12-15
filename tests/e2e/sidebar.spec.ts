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
  await opener.click();
  await drawer.getByRole('button', { name: 'Gelesen', exact: true }).click();
  await expect(drawer).toHaveCount(0);
  await expect(page.locator('li[data-article-id]')).toHaveCount(1);
  // The list's toolbar keeps only the read toggle and the search; filters open from the drawer.
  await expect(page.getByRole('button', { name: /^Filter/ })).toHaveCount(0);
  await opener.click();
  await drawer.getByRole('button', { name: /^Filter/ }).click();
  await expect(drawer).toHaveCount(0);
  await expect(page.locator('#filter-panel').getByLabel('Sortierung')).toBeFocused();
  await page.locator('#filter-panel').getByRole('button', { name: 'Fertig' }).click();
  await expect(opener).toBeFocused();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test('phone: a swipe from the left edge drags the drawer in; a short one lets it slide back; a swipe left closes it', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockReader(page, [article(1)]);
  await page.goto('/');
  await expect(page.locator('li[data-article-id]')).toHaveCount(1);
  const swipe = (from: number, to: number) => page.evaluate(([a, b]) => {
    const touch = (x: number) => new Touch({ identifier: 1, target: document.body, clientX: x, clientY: 400 });
    window.dispatchEvent(new TouchEvent('touchstart', { touches: [touch(a)] }));
    for (let x = a; a < b ? x <= b : x >= b; x += a < b ? 20 : -20) window.dispatchEvent(new TouchEvent('touchmove', { touches: [touch(x)] }));
    window.dispatchEvent(new TouchEvent('touchend', { touches: [] }));
  }, [from, to]);
  const drawer = page.getByRole('dialog', { name: 'Listen' });
  await swipe(5, 50);
  await expect(drawer).toHaveCount(0);
  await swipe(200, 350);
  await expect(drawer).toHaveCount(0);
  await swipe(5, 250);
  await expect(drawer).toBeVisible();
  // Swiping the open panel to the left closes it.
  await drawer.evaluate(panel => {
    const touch = (x: number) => new Touch({ identifier: 2, target: panel, clientX: x, clientY: 400 });
    panel.dispatchEvent(new TouchEvent('touchstart', { touches: [touch(250)], bubbles: true }));
    for (let x = 250; x >= 50; x -= 20) panel.dispatchEvent(new TouchEvent('touchmove', { touches: [touch(x)], bubbles: true }));
    panel.dispatchEvent(new TouchEvent('touchend', { touches: [], bubbles: true }));
  });
  await expect(drawer).toHaveCount(0);
});

test('the read toggle switches the list between unread and read', async ({ page }) => {
  await mockReader(page, [article(1, { title: 'Neu' }), article(2, { title: 'Alt', isRead: true })]);
  await page.goto('/');
  await expect(page.locator('li[data-article-id]')).toHaveText([/Neu/]);
  await page.getByRole('button', { name: 'Gelesene anzeigen' }).click();
  await expect(page.locator('li[data-article-id]')).toHaveText([/Alt/]);
  await page.getByRole('button', { name: 'Ungelesene anzeigen' }).click();
  await expect(page.locator('li[data-article-id]')).toHaveText([/Neu/]);
});
