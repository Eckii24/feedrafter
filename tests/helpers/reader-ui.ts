import { expect, type Page } from '@playwright/test';

/** Interactions with an expanded article in the reader, shared by the browser tests. */

/** Waits until the detail of the expanded article rendered (its summary section is always present). */
export const detailShown = (page: Page) => expect(page.getByRole('region', { name: 'Zusammenfassung' })).toBeVisible();
/** Opens "Weitere Aktionen" and chooses the item named `name`. */
export async function menuAction(page: Page, name: string | RegExp) {
  await page.getByRole('button', { name: 'Weitere Aktionen', exact: true }).click();
  await page.getByRole('menuitem', { name }).click();
}
/** The "Verlauf" section of the expanded article, opened. */
export async function openHistory(page: Page) {
  const history = page.getByRole('region', { name: 'Verlauf' });
  if (await history.locator('details').getAttribute('open') === null) await history.locator('summary').click();
  return history;
}
/** Toggles the "Rohtext" disclosure of the expanded article. */
export const toggleRaw = (page: Page) => page.locator('details', { has: page.locator('summary', { hasText: /^Rohtext$/ }) }).locator('summary').click();
