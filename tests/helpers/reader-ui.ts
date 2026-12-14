import { expect, type Page } from '@playwright/test';

/** Interactions with an expanded article in the reader, shared by the browser tests. */

/** Waits until the detail of the expanded article rendered (its summary section is always present). */
export const detailShown = (page: Page) => expect(page.getByRole('region', { name: 'Zusammenfassung' })).toBeVisible();
/** The "Weitere Aktionen" button of the expanded article's row. */
export const menuButton = (page: Page) => page.locator('li[data-article-id]').filter({ has: page.locator('[aria-controls^="article-panel-"][aria-expanded="true"]') })
  .getByRole('button', { name: 'Weitere Aktionen', exact: true }).first();
/** Opens "Weitere Aktionen" of the expanded article and chooses the item named `name`. */
export async function menuAction(page: Page, name: string | RegExp) {
  await menuButton(page).click();
  await page.getByRole('menuitem', { name }).click();
}
/** The "Verlauf" section of the expanded article, opened. */
export async function openHistory(page: Page) {
  const history = page.getByRole('region', { name: 'Verlauf' });
  if (await history.locator('details').getAttribute('open') === null) await history.locator('summary').click();
  return history;
}
/** Toggles the "Rohtext" disclosure of the expanded article. */
export const toggleRaw = (page: Page) => page.locator('details', { has: page.locator('summary', { hasText: /^Text$/ }) }).locator('summary').click();
/** Shows one condition row in the open filter panel ("＋ Bedingung"), unless it is already there. */
export async function showCondition(page: Page, name: string) {
  const panel = page.locator('#filter-panel');
  if (await panel.getByRole('button', { name: `Bedingung entfernen: ${name}`, exact: true }).count()) return;
  await panel.getByLabel('Bedingung hinzufügen').selectOption({ label: name });
}
/** Chooses a saved view: in the sidebar, or below `lg` through the lists drawer. */
export async function chooseView(page: Page, name: string) {
  const group = page.getByRole('group', { name: 'Ansichten' });
  if (!await group.isVisible()) await page.getByRole('button', { name: 'Listen', exact: true }).click();
  await page.getByRole('group', { name: 'Ansichten' }).getByRole('button', { name, exact: true }).click();
}
