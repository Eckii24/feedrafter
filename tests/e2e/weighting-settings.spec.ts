import { expect, test, type Locator, type Page } from '@playwright/test';
import { article, mockReader, uuid, type ReaderMock } from '../helpers/reader-mock';

const kubernetes = uuid(201);
const source = uuid(401);
const technik = uuid(301);
const day = 86_400_000;
const ago = (days: number) => new Date(Date.now() - days * day).toISOString();

/** Two articles with votes on the tag, the source and the category; the second vote is older and weighs less. */
async function seed(page: Page): Promise<ReaderMock> {
  const state = await mockReader(page, [article(1, { title: 'Artikel Eins' }), article(2, { title: 'Artikel Zwei' })]);
  state.attached[uuid(1)] = [kubernetes];
  for (const [type, targetId] of [['tag', kubernetes], ['source', source], ['category', technik]] as const) {
    state.votes.push({ articleId: uuid(1), type, targetId, value: 1, votedAt: ago(0) }, { articleId: uuid(2), type, targetId, value: -1, votedAt: ago(30) });
  }
  state.halfLifeDays = 30;
  return state;
}

async function openTab(page: Page, tab: 'Kategorien & Schlagwörter' | 'Quellen & Import') {
  await page.goto('/');
  const menu = page.getByRole('button', { name: 'Menü', exact: true });
  if (await menu.isVisible()) await menu.click();
  await page.getByRole('button', { name: 'Einstellungen', exact: true }).click();
  await page.getByRole('tab', { name: tab, exact: true }).click();
}
const tagsSection = (page: Page) => page.getByRole('region', { name: 'Schlagwörter', exact: true });
const categoriesSection = (page: Page) => page.getByRole('region', { name: 'Kategorien', exact: true });
const sourcesSection = (page: Page) => page.getByRole('region', { name: 'Quellen', exact: true });
const deletes = (state: ReaderMock) => state.calls.filter(call => call.startsWith('DELETE'));
const noOverflow = async (page: Page, width: number) => expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);

/** Shared flow: votes are hidden by default; the toggle lists them with date and contribution; removing one updates the weight. */
async function checkVoteList(page: Page, state: ReaderMock, editor: Locator, toggleName: string, name: string, remove: { path: string; weightBefore: RegExp; weightAfter: RegExp; row: Locator }) {
  const toggle = editor.getByRole('button', { name: /^Stimmen anzeigen/ });
  await expect(toggle).toHaveText(toggleName);
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(editor.getByRole('list', { name: `Stimmen für ${name}` })).toHaveCount(0);
  await expect(editor.getByLabel('Manueller Ausgleich')).toHaveCount(0);
  await expect(remove.row).toContainText(remove.weightBefore);
  expect(state.calls.filter(call => call.includes('/votes'))).toEqual([]);

  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect(editor.locator(`[id="${await toggle.getAttribute('aria-controls')}"]`)).toBeVisible();
  const list = editor.getByRole('list', { name: `Stimmen für ${name}` });
  const items = list.getByRole('listitem');
  await expect(items).toHaveCount(2);
  // The votes are a block of their own: the editor's form (name, offset, save) does not contain them, so its save button cannot be mistaken for saving votes.
  await expect(editor.locator('form').getByRole('list')).toHaveCount(0);
  await expect(editor.locator('form').getByRole('button', { name: /^Stimmen anzeigen|^Entfernen/ })).toHaveCount(0);
  const save = (await editor.getByRole('button', { name: 'Speichern', exact: true }).boundingBox())!;
  expect(save.y + save.height).toBeLessThanOrEqual((await list.boundingBox())!.y);
  // Newest first: the +1 vote of today, then the −1 vote of 30 days ago (half a life: −0,50).
  await expect(items.nth(0)).toContainText('Artikel Eins');
  await expect(items.nth(0).getByRole('img', { name: 'Mehr davon' })).toBeVisible();
  await expect(items.nth(0)).toContainText(new Date().toLocaleDateString('de-DE'));
  await expect(items.nth(0)).toContainText('+1,00');
  await expect(items.nth(1)).toContainText('Artikel Zwei');
  await expect(items.nth(1).getByRole('img', { name: 'Weniger davon' })).toBeVisible();
  await expect(items.nth(1)).toContainText('−0,50');
  await expect(items.nth(1).getByRole('button', { name: 'Entfernen' })).toHaveText('Entfernen');

  await items.nth(1).getByRole('button', { name: 'Entfernen' }).click();
  await expect(editor.getByRole('status').filter({ hasText: 'Stimme für „Artikel Zwei“ entfernt.' })).toBeVisible();
  await expect(items).toHaveCount(1);
  expect(deletes(state)).toEqual([`DELETE ${remove.path.replace('{article}', uuid(2))}`]);
  // The item's weight and vote count follow, and the focus stays inside the list.
  await expect(remove.row).toContainText(remove.weightAfter);
  await expect(toggle).toHaveText(toggleName.replace('(2)', '(1)'));
  await expect(items.nth(0).getByRole('button', { name: 'Entfernen' })).toBeFocused();

  await items.nth(0).getByRole('button', { name: 'Entfernen' }).click();
  await expect(list).toHaveCount(0);
  await expect(editor.getByText('Keine Stimmen.')).toBeVisible();
  await expect(toggle).toHaveText(toggleName.replace('(2)', '(0)'));
  await expect(toggle).toBeFocused();
  // Without votes the closed toggle is replaced by a plain note.
  await toggle.click();
  await expect(toggle).toHaveCount(0);
  await expect(editor.getByText('Keine Stimmen', { exact: true })).toBeVisible();
}

test('tags: the vote list is hidden by default, shows contributions and removes votes one by one', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const state = await seed(page);
  await openTab(page, 'Kategorien & Schlagwörter');
  const row = tagsSection(page).getByRole('button', { name: /^Kubernetes/ });
  await row.click();
  const editor = tagsSection(page).getByRole('group', { name: 'Kubernetes bearbeiten' });
  await checkVoteList(page, state, editor, 'Stimmen anzeigen (2)', 'Kubernetes', { path: `/api/v1/articles/{article}/feedback/tags/${kubernetes}`, weightBefore: /Gewicht 0,5 · Stimmen \+1 \/ −1/, weightAfter: /Gewicht 1 · Stimmen \+1 \/ −0/, row });
});

test('sources: the vote list is hidden by default, shows contributions and removes votes one by one', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const state = await seed(page);
  await openTab(page, 'Quellen & Import');
  const row = sourcesSection(page).getByRole('button', { name: /^Quelle Eins/ });
  await expect(row).toContainText('Effektives Gewicht 0,5 (Stimmen +1 / −1)');
  await row.click();
  const editor = sourcesSection(page).locator(`#source-panel-${source}`);
  await checkVoteList(page, state, editor, 'Stimmen anzeigen (2)', 'Quelle Eins', { path: `/api/v1/articles/{article}/feedback/sources/${source}`, weightBefore: /Effektives Gewicht 0,5/, weightAfter: /Effektives Gewicht 1 \(Stimmen \+1 \/ −0\)/, row });
});

test('categories: weight, vote list and offset editing live in the category editor', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const state = await seed(page);
  await openTab(page, 'Kategorien & Schlagwörter');
  const row = categoriesSection(page).getByRole('button', { name: /^Technik/ });
  await expect(row).toContainText('Gewicht 0,5 · Stimmen +1 / −1');
  await row.click();
  const editor = categoriesSection(page).getByRole('group', { name: 'Technik bearbeiten' });
  await checkVoteList(page, state, editor, 'Stimmen anzeigen (2)', 'Technik', { path: `/api/v1/articles/{article}/feedback/categories/${technik}`, weightBefore: /Gewicht 0,5 · Stimmen \+1 \/ −1/, weightAfter: /Gewicht 1 · Stimmen \+1 \/ −0/, row });

  // The offset stays behind its button; saving goes through the bottom bar and the category preference endpoint.
  await editor.getByRole('button', { name: 'Ausgleich bearbeiten' }).click();
  await editor.getByLabel('Manueller Ausgleich').fill('0.5');
  const bar = page.getByRole('region', { name: 'Ungespeicherte Änderungen' });
  await expect(bar).toContainText('Technik: ungespeicherte Änderungen');
  await bar.getByRole('button', { name: 'Speichern' }).click();
  await expect(categoriesSection(page).getByRole('status').filter({ hasText: 'Kategorie „Technik“ gespeichert.' })).toBeVisible();
  expect(state.calls).toContain(`PATCH /api/v1/categories/${technik}/preference`);
  expect(state.offsets[technik]).toBe(0.5);
  await expect(row).toContainText('Ausgleich 0,5');
  await expect(bar).toHaveCount(0);
});

test('the fallback category has no weight panel', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const state = await seed(page);
  state.categories.unshift({ id: uuid(1), label: 'Nicht zugeordnet', archivedAt: null });
  await openTab(page, 'Kategorien & Schlagwörter');
  await categoriesSection(page).getByRole('button', { name: /^Nicht zugeordnet/ }).click();
  const editor = categoriesSection(page).getByRole('group', { name: 'Nicht zugeordnet bearbeiten' });
  await expect(editor.getByRole('button', { name: /Stimmen anzeigen|Ausgleich bearbeiten/ })).toHaveCount(0);
});

test('390px: the weighting area and its vote list fit and have 44px targets', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 1000 });
  const state = await seed(page);
  state.articles[1]!.title = 'Ein sehr langer Artikeltitel ohne Trennstellen Donaudampfschifffahrtsgesellschaftskapitänsmütze und noch mehr Text';
  await openTab(page, 'Kategorien & Schlagwörter');
  await tagsSection(page).getByRole('button', { name: /^Kubernetes/ }).click();
  const editor = tagsSection(page).getByRole('group', { name: 'Kubernetes bearbeiten' });
  await editor.getByRole('button', { name: 'Stimmen anzeigen (2)' }).click();
  await expect(editor.getByRole('listitem')).toHaveCount(2);
  await noOverflow(page, 390);
  for (const target of [...await editor.getByRole('button', { name: /^Entfernen|Stimmen anzeigen|Ausgleich bearbeiten/ }).all()]) expect((await target.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
  await editor.getByRole('button', { name: 'Ausgleich bearbeiten' }).click();
  await expect(editor.getByLabel('Manueller Ausgleich')).toBeVisible();
  // Name, offset and save stay contiguous; the vote list follows below them.
  const y = async (target: Locator) => (await target.boundingBox())!.y;
  expect(await y(editor.getByLabel('Name', { exact: true }))).toBeLessThan(await y(editor.getByLabel('Manueller Ausgleich')));
  expect(await y(editor.getByLabel('Manueller Ausgleich'))).toBeLessThan(await y(editor.getByRole('button', { name: 'Speichern', exact: true })));
  expect(await y(editor.getByRole('button', { name: 'Speichern', exact: true }))).toBeLessThan(await y(editor.getByRole('list', { name: 'Stimmen für Kubernetes' })));
  await noOverflow(page, 390);
  await editor.scrollIntoViewIfNeeded();
  await page.screenshot({ path: 'test-results/weights/tag-settings-votes-390.png' });
});

test('1280px: tag settings with an open vote list for review', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await seed(page);
  await openTab(page, 'Kategorien & Schlagwörter');
  await tagsSection(page).getByRole('button', { name: /^Kubernetes/ }).click();
  const editor = tagsSection(page).getByRole('group', { name: 'Kubernetes bearbeiten' });
  await editor.getByRole('button', { name: 'Stimmen anzeigen (2)' }).click();
  await expect(editor.getByRole('listitem')).toHaveCount(2);
  await editor.scrollIntoViewIfNeeded();
  await page.screenshot({ path: 'test-results/weights/tag-settings-votes-1280.png' });
});
