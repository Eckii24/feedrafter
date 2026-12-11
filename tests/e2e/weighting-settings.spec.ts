import { expect, test, type Locator, type Page } from '@playwright/test';
import { article, mockReader, uuid, type ReaderMock } from '../helpers/reader-mock';

const kubernetes = uuid(201);
const source = uuid(401);
const technik = uuid(301);
const day = 86_400_000;
const ago = (days: number) => new Date(Date.now() - days * day).toISOString();

/** Two articles with votes on the tag, the source and the category; the second vote is older and weighs less. Each target is the only one of its type with evidence, so its preference is the average (0). */
async function seed(page: Page): Promise<ReaderMock> {
  const state = await mockReader(page, [article(1, { title: 'Artikel Eins' }), article(2, { title: 'Artikel Zwei' })]);
  state.attached[uuid(1)] = [kubernetes];
  for (const [type, targetId] of [['tag', kubernetes], ['source', source], ['category', technik]] as const) {
    state.votes.push({ articleId: uuid(1), type, targetId, value: 1, votedAt: ago(0) }, { articleId: uuid(2), type, targetId, value: -1, votedAt: ago(30) });
  }
  state.halfLifeDays = 30;
  return state;
}

async function openTab(page: Page, tab: 'Kategorien & Schlagwörter' | 'Quellen') {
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

/** Shared flow: votes are hidden by default; the toggle lists them with date and contribution; removing one updates the evidence. */
async function checkVoteList(page: Page, state: ReaderMock, editor: Locator, toggleName: string, name: string, remove: { path: string; before: RegExp; after: RegExp; row: Locator }) {
  const toggle = editor.getByRole('button', { name: /^Stimmen anzeigen/ });
  await expect(toggle).toHaveText(toggleName);
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(editor.getByRole('list', { name: `Stimmen für ${name}` })).toHaveCount(0);
  await expect(editor.getByLabel('Manueller Ausgleich')).toHaveCount(0);
  await expect(remove.row).toContainText(remove.before);
  expect(state.calls.filter(call => call.includes('/votes'))).toEqual([]);

  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect(editor.locator(`[id="${await toggle.getAttribute('aria-controls')}"]`)).toBeVisible();
  const list = editor.getByRole('list', { name: `Stimmen für ${name}` });
  const items = list.getByRole('listitem');
  await expect(items).toHaveCount(2);
  // The votes sit with the read-only values: nothing there is a form whose save could be mistaken for saving votes.
  await expect(editor.locator('form')).toHaveCount(0);
  // Newest first: the +1 vote of today (×5), then the −1 vote of 30 days ago (half a life: −2,50).
  await expect(items.nth(0)).toContainText('Artikel Eins');
  await expect(items.nth(0).getByRole('img', { name: 'Mehr davon' })).toBeVisible();
  await expect(items.nth(0)).toContainText(new Date().toLocaleDateString('de-DE'));
  await expect(items.nth(0)).toContainText('+5,00');
  await expect(items.nth(1)).toContainText('Artikel Zwei');
  await expect(items.nth(1).getByRole('img', { name: 'Weniger davon' })).toBeVisible();
  await expect(items.nth(1)).toContainText('−2,50');
  await expect(items.nth(1).getByRole('button', { name: 'Entfernen' })).toHaveText('Entfernen');

  await items.nth(1).getByRole('button', { name: 'Entfernen' }).click();
  await expect(editor.getByRole('status').filter({ hasText: 'Stimme für „Artikel Zwei“ entfernt.' })).toBeVisible();
  await expect(items).toHaveCount(1);
  expect(deletes(state)).toEqual([`DELETE ${remove.path.replace('{article}', uuid(2))}`]);
  // The item's signals and vote count follow, and the focus stays inside the list.
  await expect(remove.row).toContainText(remove.after);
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
  const editor = tagsSection(page).getByRole('group', { name: 'Kubernetes', exact: true });
  await checkVoteList(page, state, editor, 'Stimmen anzeigen (2)', 'Kubernetes', { path: `/api/v1/articles/{article}/feedback/tags/${kubernetes}`, before: /Präferenz0,00 · 2 Signale · Stimmen \+1 \/ −1/, after: /Präferenz0,00 · 1 Signal · Stimmen \+1 \/ −0/, row: editor });
});

test('tag preferences explain the result and reveal the contributing articles on demand', async ({ page }) => {
  await seed(page);
  await page.route(`**/api/v1/preferences/tags/${kubernetes}/explanation`, route => route.fulfill({ json: {
    preference: 1, asOf: ago(0), halfLifeDays: 30, baseline: 0, smoothedRate: 0.125, deviation: 0.125,
    signalTotal: 0.75, exposure: 1, manualOffset: 0, offsetContribution: 0, smoothing: 5,
    signals: [{ signal: 'summaryOpened', count: 1, contribution: 0.75, exposure: 1 }],
    articles: [{ articleId: uuid(1), title: 'Artikel Eins', signal: 'summaryOpened', at: ago(0), value: 0.75, decay: 1, contribution: 0.75 }], truncated: false,
  } }));
  await openTab(page, 'Kategorien & Schlagwörter');
  await tagsSection(page).getByRole('button', { name: /^Kubernetes/ }).click();
  const editor = tagsSection(page).getByRole('group', { name: 'Kubernetes', exact: true });
  const toggle = editor.getByRole('button', { name: 'Präferenz erklären' });
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await toggle.click();
  await expect(editor.getByText('Präferenz +1,00', { exact: true })).toBeVisible();
  await expect(editor.getByRole('list', { name: 'Signalaufteilung' })).toContainText('Zusammenfassung geöffnet');
  await editor.getByText('Artikelbeiträge (1)', { exact: true }).click();
  await expect(editor.getByText('Artikel Eins', { exact: true })).toBeVisible();
});

test('sources: the vote list is hidden by default, shows contributions and removes votes one by one', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const state = await seed(page);
  await openTab(page, 'Quellen');
  const row = sourcesSection(page).getByRole('button', { name: /^Quelle Eins/ });
  await expect(row).toContainText('Präferenz 0,00');
  await row.click();
  const editor = sourcesSection(page).getByRole('group', { name: 'Quelle Eins', exact: true });
  await checkVoteList(page, state, editor, 'Stimmen anzeigen (2)', 'Quelle Eins', { path: `/api/v1/articles/{article}/feedback/sources/${source}`, before: /Präferenz0,00 · 2 Signale · Stimmen \+1 \/ −1/, after: /Präferenz0,00 · 1 Signal · Stimmen \+1 \/ −0/, row: editor });
});

test('categories: preference and vote list sit with the values, the offset in the dialog', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const state = await seed(page);
  await openTab(page, 'Kategorien & Schlagwörter');
  const row = categoriesSection(page).getByRole('button', { name: /^Technik/ });
  await expect(row).toContainText('Präferenz 0,00');
  await row.click();
  const editor = categoriesSection(page).getByRole('group', { name: 'Technik', exact: true });
  await checkVoteList(page, state, editor, 'Stimmen anzeigen (2)', 'Technik', { path: `/api/v1/articles/{article}/feedback/categories/${technik}`, before: /Präferenz0,00 · 2 Signale · Stimmen \+1 \/ −1/, after: /Präferenz0,00 · 1 Signal · Stimmen \+1 \/ −0/, row: editor });

  // The offset is edited in the dialog and saved through the category preference endpoint.
  await editor.getByRole('button', { name: 'Bearbeiten', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Kategorie bearbeiten: Technik' });
  await dialog.getByLabel('Manueller Ausgleich').fill('0.5');
  await dialog.getByRole('button', { name: 'Speichern' }).click();
  await expect(categoriesSection(page).getByRole('status').filter({ hasText: 'Kategorie „Technik“ gespeichert.' })).toBeVisible();
  expect(state.calls).toContain(`PATCH /api/v1/categories/${technik}/preference`);
  expect(state.offsets[technik]).toBe(0.5);
  await expect(editor).toContainText('Manueller Ausgleich0,5');
  await expect(dialog).toHaveCount(0);
});

test('the fallback category has no preference panel', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const state = await seed(page);
  state.categories.unshift({ id: uuid(1), label: 'Nicht zugeordnet', archivedAt: null });
  await openTab(page, 'Kategorien & Schlagwörter');
  await categoriesSection(page).getByRole('button', { name: /^Nicht zugeordnet/ }).click();
  const editor = categoriesSection(page).getByRole('group', { name: 'Nicht zugeordnet', exact: true });
  await expect(editor.getByRole('button', { name: /Stimmen anzeigen/ })).toHaveCount(0);
  await editor.getByRole('button', { name: 'Bearbeiten', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Kategorie bearbeiten: Nicht zugeordnet' }).getByLabel('Manueller Ausgleich')).toHaveCount(0);
});

test('390px: the weighting area and its vote list fit and have 44px targets', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 1000 });
  const state = await seed(page);
  state.articles[1]!.title = 'Ein sehr langer Artikeltitel ohne Trennstellen Donaudampfschifffahrtsgesellschaftskapitänsmütze und noch mehr Text';
  await openTab(page, 'Kategorien & Schlagwörter');
  await tagsSection(page).getByRole('button', { name: /^Kubernetes/ }).click();
  const editor = tagsSection(page).getByRole('group', { name: 'Kubernetes', exact: true });
  await editor.getByRole('button', { name: 'Stimmen anzeigen (2)' }).click();
  await expect(editor.getByRole('listitem')).toHaveCount(2);
  await noOverflow(page, 390);
  for (const target of [...await editor.getByRole('button', { name: /^Entfernen|Stimmen anzeigen|Bearbeiten|Artikel anzeigen/ }).all()]) expect((await target.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
  await editor.scrollIntoViewIfNeeded();
  await page.screenshot({ path: 'test-results/weights/tag-settings-votes-390.png' });
  // The dialog keeps name, offset and save in order and fits the screen.
  await editor.getByRole('button', { name: 'Bearbeiten', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Schlagwort bearbeiten: Kubernetes' });
  const y = async (target: Locator) => (await target.boundingBox())!.y;
  expect(await y(dialog.getByLabel('Name', { exact: true }))).toBeLessThan(await y(dialog.getByLabel('Manueller Ausgleich')));
  expect(await y(dialog.getByLabel('Manueller Ausgleich'))).toBeLessThan(await y(dialog.getByRole('button', { name: 'Speichern', exact: true })));
  await noOverflow(page, 390);
});

test('1280px: tag settings with an open vote list for review', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await seed(page);
  await openTab(page, 'Kategorien & Schlagwörter');
  await tagsSection(page).getByRole('button', { name: /^Kubernetes/ }).click();
  const editor = tagsSection(page).getByRole('group', { name: 'Kubernetes', exact: true });
  await editor.getByRole('button', { name: 'Stimmen anzeigen (2)' }).click();
  await expect(editor.getByRole('listitem')).toHaveCount(2);
  await editor.scrollIntoViewIfNeeded();
  await page.screenshot({ path: 'test-results/weights/tag-settings-votes-1280.png' });
});
