import { expect, test, type Page } from '@playwright/test';
import { article, mockReader, uuid, type ReaderMock } from '../helpers/reader-mock';

async function openCatalog(page: Page) {
  await page.goto('/');
  const menu = page.getByRole('button', { name: 'Menü', exact: true });
  if (await menu.isVisible()) await menu.click();
  await page.getByRole('button', { name: 'Einstellungen', exact: true }).click();
  await page.getByRole('tab', { name: 'Kategorien & Schlagwörter', exact: true }).click();
}
async function setup(page: Page): Promise<ReaderMock> {
  const state = await mockReader(page, [article(1, { title: 'Artikel Eins' })]);
  await openCatalog(page);
  return state;
}
const section = (page: Page) => page.getByRole('region', { name: 'Regeln für automatische Schlagwörter', exact: true });
const limit = (page: Page) => section(page).getByLabel('Obergrenze aktiver Schlagwörter', { exact: true });
const perArticle = (page: Page) => section(page).getByLabel('Neue Schlagwörter pro Artikel', { exact: true });
const target = (page: Page) => section(page).getByLabel('Ziel der Bereinigung', { exact: true });
const save = (page: Page) => section(page).getByRole('button', { name: 'Regeln speichern', exact: true });
const policyPatches = (state: ReaderMock) => state.calls.filter(call => call === 'PATCH /api/v1/settings/tag-policy');
const noOverflow = async (page: Page, width: number) => expect(await page.evaluate(() => ({ width: document.documentElement.clientWidth, scroll: document.documentElement.scrollWidth }))).toEqual({ width, scroll: width });

test('the section shows the stored rules, the active tag count and a help text per field', async ({ page }) => {
  await setup(page);
  await expect(section(page).getByRole('heading', { name: 'Regeln für automatische Schlagwörter', level: 2 })).toBeVisible();
  await expect(limit(page)).toHaveValue('100');
  await expect(perArticle(page)).toHaveValue('3');
  await expect(target(page)).toHaveValue('80');
  // Two active tags; the archived one does not count.
  await expect(section(page).getByTestId('tag-policy-count')).toContainText('Aktuell 2 aktive Schlagwörter (archivierte zählen nicht).');
  await expect(section(page).getByTestId('tag-policy-count')).toContainText('sind noch 98 Plätze frei');
  const help = section(page).getByRole('button', { name: 'Info: Obergrenze aktiver Schlagwörter', exact: true });
  await expect(help).toHaveAttribute('aria-expanded', 'false');
  await help.click();
  await expect(section(page).getByText(/Eine niedrigere Obergrenze löscht keine Schlagwörter/)).toBeVisible();
  await section(page).getByRole('button', { name: 'Info: Ziel der Bereinigung', exact: true }).click();
  await expect(section(page).getByText(/Es wird nichts automatisch zusammengeführt/)).toBeVisible();
  await section(page).getByRole('button', { name: 'Info: Neue Schlagwörter pro Artikel', exact: true }).click();
  await expect(section(page).getByText(/Bei 0 vergibt sie nur vorhandene Schlagwörter/)).toBeVisible();
});

test('saving sends all three values, confirms, keeps the focus and survives a reload', async ({ page }) => {
  const state = await setup(page);
  await limit(page).fill('150');
  await perArticle(page).fill('5');
  await target(page).fill('120');
  await save(page).focus();
  await page.keyboard.press('Enter');
  await expect(section(page).getByRole('status')).toContainText('Regeln gespeichert.');
  await expect(save(page)).toBeFocused();
  expect(policyPatches(state)).toHaveLength(1);
  expect(state.tagPolicy).toEqual({ catalogLimit: 150, newTagsPerArticle: 5, cleanupTarget: 120 });
  await expect(section(page).getByTestId('tag-policy-count')).toContainText('sind noch 148 Plätze frei');
  await expect(section(page).getByText('Gespeichert: 150.')).toBeVisible();
  await page.reload();
  await page.getByRole('button', { name: 'Einstellungen', exact: true }).click();
  await page.getByRole('tab', { name: 'Kategorien & Schlagwörter', exact: true }).click();
  await expect(limit(page)).toHaveValue('150');
  await expect(perArticle(page)).toHaveValue('5');
  await expect(target(page)).toHaveValue('120');
});

test('saving without a change makes no request', async ({ page }) => {
  const state = await setup(page);
  await expect(limit(page)).toHaveValue('100');
  await save(page).click();
  await expect(section(page).getByRole('status')).toContainText('Keine Änderungen zu speichern.');
  expect(policyPatches(state)).toHaveLength(0);
});

test('invalid values are named, focus the field and send nothing', async ({ page }) => {
  const state = await setup(page);
  // Target not below the limit.
  await limit(page).fill('50');
  await save(page).click();
  const alert = section(page).getByRole('alert');
  await expect(alert).toContainText('Bereinigungsziel: Bitte eine ganze Zahl von 1 bis 49');
  await expect(target(page)).toBeFocused();
  await expect(target(page)).toHaveAttribute('aria-invalid', 'true');
  // Lowering the limit together with the target is fine for the client and the (validating) server.
  await target(page).fill('40');
  await expect(alert).toHaveCount(0);
  // Out of range / not whole numbers.
  await perArticle(page).fill('11');
  await save(page).click();
  await expect(alert).toContainText('Neue Schlagwörter pro Artikel: Bitte eine ganze Zahl von 0 bis 10');
  await expect(perArticle(page)).toBeFocused();
  await perArticle(page).fill('2.5');
  await save(page).click();
  await expect(alert).toContainText('Neue Schlagwörter pro Artikel');
  await limit(page).fill('9');
  await save(page).click();
  await expect(alert).toContainText('Obergrenze: Bitte eine ganze Zahl von 10 bis 1000');
  await expect(limit(page)).toBeFocused();
  await limit(page).fill('');
  await save(page).click();
  await expect(alert).toContainText('Obergrenze: Bitte eine ganze Zahl');
  expect(policyPatches(state)).toHaveLength(0);
  expect(state.tagPolicy).toEqual({ catalogLimit: 100, newTagsPerArticle: 3, cleanupTarget: 80 });
  // Every value valid again: one request with the full policy.
  await limit(page).fill('50');
  await perArticle(page).fill('0');
  await save(page).click();
  await expect(section(page).getByRole('status')).toContainText('Regeln gespeichert.');
  expect(state.tagPolicy).toEqual({ catalogLimit: 50, newTagsPerArticle: 0, cleanupTarget: 40 });
  await expect(section(page).getByTestId('tag-policy-count')).toContainText('legen derzeit keine neuen Schlagwörter an');
});

test('a server rejection or failure keeps the input and focus; a retry saves', async ({ page }) => {
  const state = await setup(page);
  await limit(page).fill('200');
  state.tagPolicyFailure = { status: 400, message: 'cleanupTarget must be at least 1 and below catalogLimit' };
  await save(page).focus();
  await page.keyboard.press('Enter');
  await expect(section(page).getByRole('alert')).toContainText('Der Server hat die Werte abgelehnt: cleanupTarget must be at least 1 and below catalogLimit');
  await expect(limit(page)).toHaveValue('200');
  await expect(save(page)).toBeFocused();
  state.tagPolicyFailure = { status: 500, message: 'Datenbank nicht erreichbar' };
  await page.keyboard.press('Enter');
  await expect(section(page).getByRole('alert')).toContainText('Datenbank nicht erreichbar');
  await expect(limit(page)).toHaveValue('200');
  await page.keyboard.press('Enter');
  await expect(section(page).getByRole('status')).toContainText('Regeln gespeichert.');
  expect(state.tagPolicy.catalogLimit).toBe(200);
  expect(policyPatches(state)).toHaveLength(3);
});

test('the active tag count follows tag changes and reports a reached limit', async ({ page }) => {
  const state = await mockReader(page, [article(1)]);
  state.tagPolicy = { catalogLimit: 10, newTagsPerArticle: 3, cleanupTarget: 8 };
  for (let n = 0; n < 7; n++) state.tags.push({ id: uuid(500 + n), label: `Zusatz ${n}`, archivedAt: null });
  await openCatalog(page);
  const count = section(page).getByTestId('tag-policy-count');
  await expect(count).toContainText('Aktuell 9 aktive Schlagwörter');
  await expect(count).toContainText('ist noch 1 Platz frei');
  await page.getByRole('region', { name: 'Schlagwörter', exact: true }).getByRole('button', { name: 'Schlagwort hinzufügen' }).click();
  await page.getByRole('dialog').getByLabel('Neues Schlagwort').fill('Neu');
  await page.getByRole('dialog').getByRole('button', { name: 'Schlagwort anlegen' }).click();
  await expect(count).toContainText('Aktuell 10 aktive Schlagwörter');
  await expect(count).toContainText('Die Obergrenze von 10 ist erreicht: Automatisch werden keine neuen Schlagwörter angelegt, vorhandene werden weiter vergeben.');
});

test('the cleanup proposals text names the stored values, before and after saving', async ({ page }) => {
  const state = await mockReader(page, [article(1)]);
  state.tagPolicy = { catalogLimit: 40, newTagsPerArticle: 2, cleanupTarget: 20 };
  await openCatalog(page);
  const tags = page.getByRole('region', { name: 'Schlagwörter', exact: true });
  await tags.getByText('Bereinigungsvorschläge', { exact: true }).click();
  await expect(tags.getByText('Ab 40 aktiven Schlagwörtern schlägt der Worker ähnlich benannte Tags vor, mit Ziel 20.')).toBeVisible();
  await expect(tags.getByText('Automatisch höchstens 2 neue Tags pro Artikel und keine weiteren ab 40.')).toBeVisible();
  await expect(tags.getByText(/Regeln für automatische Schlagwörter/)).toBeVisible();
  await limit(page).fill('60');
  await perArticle(page).fill('0');
  await target(page).fill('30');
  await save(page).click();
  await expect(section(page).getByRole('status')).toContainText('Regeln gespeichert.');
  await expect(tags.getByText('Ab 60 aktiven Schlagwörtern schlägt der Worker ähnlich benannte Tags vor, mit Ziel 30.')).toBeVisible();
  await expect(tags.getByText('Automatisch werden keine neuen Tags angelegt.')).toBeVisible();
  await expect(tags.getByText(/ 100 | 80 /)).toHaveCount(0);
});

test('offline disables the inputs and the save button; reconnecting enables them again', async ({ page, context }) => {
  const state = await setup(page);
  await expect(limit(page)).toBeEnabled();
  await context.setOffline(true);
  await expect(page.getByText(/Offline\. Änderungen am Katalog sind nicht möglich\./)).toBeVisible();
  for (const control of [limit(page), perArticle(page), target(page), save(page)]) await expect(control).toBeDisabled();
  await context.setOffline(false);
  for (const control of [limit(page), perArticle(page), target(page), save(page)]) await expect(control).toBeEnabled();
  expect(policyPatches(state)).toHaveLength(0);
});

test('a failed load offers a retry and the form stays hidden', async ({ page }) => {
  const state = await mockReader(page, [article(1)]);
  let fail = true;
  await page.route('**/api/v1/settings/tag-policy', async route => {
    if (route.request().method() === 'GET' && fail) { fail = false; await route.fulfill({ status: 500, json: { error: { message: 'Regeln nicht lesbar' } } }); return; }
    await route.fallback();
  });
  await openCatalog(page);
  await expect(section(page).getByRole('alert')).toContainText('Regeln nicht lesbar');
  await expect(save(page)).toHaveCount(0);
  await section(page).getByRole('button', { name: 'Erneut laden' }).click();
  await expect(limit(page)).toHaveValue('100');
  expect(state.calls.filter(call => call === 'GET /api/v1/settings/tag-policy').length).toBeGreaterThanOrEqual(1);
});

test('390px: the three fields stack, stay within the viewport and keep 44px targets', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await setup(page);
  await section(page).scrollIntoViewIfNeeded();
  const boxes = [];
  for (const control of [limit(page), perArticle(page), target(page), save(page), section(page).getByRole('button', { name: 'Info: Obergrenze aktiver Schlagwörter', exact: true })]) {
    await control.scrollIntoViewIfNeeded();
    const box = await control.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.height).toBeGreaterThanOrEqual(44);
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(390);
    boxes.push(box!);
  }
  // Stacked: each field sits below the previous one.
  expect(boxes[1]!.y).toBeGreaterThan(boxes[0]!.y + boxes[0]!.height);
  expect(boxes[2]!.y).toBeGreaterThan(boxes[1]!.y + boxes[1]!.height);
  // Everything open at once (help texts, error message) still fits.
  for (const name of ['Obergrenze aktiver Schlagwörter', 'Neue Schlagwörter pro Artikel', 'Ziel der Bereinigung']) await section(page).getByRole('button', { name: `Info: ${name}`, exact: true }).click();
  await limit(page).fill('50');
  await save(page).click();
  await expect(section(page).getByRole('alert')).toBeVisible();
  await noOverflow(page, 390);
});

test('wide screens put the three fields side by side', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 800 });
  await setup(page);
  const [a, b, c] = await Promise.all([limit(page).boundingBox(), perArticle(page).boundingBox(), target(page).boundingBox()]);
  expect(Math.abs(a!.y - b!.y)).toBeLessThan(2);
  expect(Math.abs(b!.y - c!.y)).toBeLessThan(2);
});
