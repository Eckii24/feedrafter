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
  await expect(views.locator('button[aria-pressed]')).toHaveText(['Ungelesen', 'Alle', 'Gelesen', '★ Favoriten']);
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

test('two letter toggles show read and/or unread articles; at least one stays on', async ({ page }) => {
  await mockReader(page, [article(1, { title: 'Neu' }), article(2, { title: 'Alt', isRead: true })]);
  await page.goto('/');
  const read = page.getByRole('button', { name: 'Gelesene anzeigen', exact: true });
  const unread = page.getByRole('button', { name: 'Ungelesene anzeigen', exact: true });
  // Default: unread only; the last one on cannot be switched off.
  await expect(read).toHaveAttribute('aria-pressed', 'false');
  await expect(unread).toHaveAttribute('aria-pressed', 'true');
  await expect(unread).toBeDisabled();
  await expect(unread).toHaveClass(/text-red-600/);
  await expect(page.locator('li[data-article-id]')).toHaveText([/Neu/]);
  await read.click();
  await expect(page.locator('li[data-article-id]')).toHaveCount(2);
  await expect(unread).toBeEnabled();
  await unread.click();
  await expect(page.locator('li[data-article-id]')).toHaveText([/Alt/]);
  await expect(read).toBeDisabled();
  await unread.click();
  await read.click();
  await expect(page.locator('li[data-article-id]')).toHaveText([/Neu/]);
});

test('the logo returns to the start view from page one and loads the list again', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const state = await mockReader(page, [article(1, { title: 'Neu' }), article(2, { title: 'Alt', isRead: true })]);
  await page.goto('/');
  await page.getByRole('group', { name: 'Ansichten' }).getByRole('button', { name: 'Gelesen', exact: true }).click();
  await expect(page.locator('li[data-article-id]')).toHaveText([/Alt/]);
  const loads = state.calls.filter(call => call === 'GET /api/v1/articles').length;
  await page.getByRole('button', { name: 'Feedrafter – zur Startansicht' }).click();
  await expect(page.locator('li[data-article-id]')).toHaveText([/Neu/]);
  await expect(page.getByRole('group', { name: 'Ansichten' }).getByRole('button', { name: 'Ungelesen', exact: true })).toHaveAttribute('aria-pressed', 'true');
  expect(state.calls.filter(call => call === 'GET /api/v1/articles').length).toBeGreaterThan(loads);
});

test('"+ Hinzufügen" opens a centred dialog; Abbrechen closes it without saving', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const state = await mockReader(page, [article(1)]);
  await page.goto('/');
  await page.getByRole('button', { name: 'Link zur Leseliste hinzufügen' }).click();
  const dialog = page.getByRole('dialog', { name: 'Link hinzufügen' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel('Webadresse (URL)')).toBeFocused();
  const box = (await dialog.boundingBox())!;
  expect(Math.abs(box.x + box.width / 2 - 640)).toBeLessThan(20);
  await dialog.getByLabel('Webadresse (URL)').fill('https://example.org/x');
  await dialog.getByRole('button', { name: 'Abbrechen' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Link zur Leseliste hinzufügen' })).toBeFocused();
  expect(state.calls.some(call => call.includes('/reading-list/urls'))).toBe(false);
});

test('"Abbrechen" in the filter panel restores the filters from when it opened', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await mockReader(page, [article(1, { title: 'Text' }), article(2, { title: 'Film', kind: 'video' })]);
  await page.goto('/');
  await page.getByRole('button', { name: /^Filter( \d+)?$/ }).click();
  const panel = page.locator('#filter-panel');
  await panel.getByLabel('Bedingung hinzufügen').selectOption({ label: 'Zeitraum' });
  await panel.getByLabel('Status').selectOption('all');
  await expect(page.getByRole('button', { name: /^Filter 1$/ })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Gelesene anzeigen', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await panel.getByRole('button', { name: 'Abbrechen' }).click();
  await expect(panel).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^Filter$/ })).toBeVisible();
  await expect(page.getByRole('group', { name: 'Ansichten' }).getByRole('button', { name: 'Ungelesen', exact: true })).toHaveAttribute('aria-pressed', 'true');
});

test('the chips show every condition of the list, also when it is a saved view', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const state = await mockReader(page, [article(1)]);
  state.views[0]!.filters = { ...state.views[0]!.filters, bookmark: 'without' } as never;
  state.views[1]!.filters = { ...state.views[1]!.filters, kind: 'video' } as never;
  await page.goto('/');
  const chips = page.getByRole('list', { name: 'Aktive Filter' });
  await expect(chips.getByRole('button')).toHaveText([/Lesezeichen: ohne/]);
  await expect(page.getByRole('button', { name: /^Filter 1$/ })).toBeVisible();
  await page.getByRole('group', { name: 'Ansichten' }).getByRole('button', { name: 'Alle', exact: true }).click();
  await expect(chips.getByRole('button')).toHaveText([/Art: Video/]);
  await expect(page.getByRole('button', { name: /^Filter 1$/ })).toBeVisible();
});
