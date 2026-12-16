import { expect, test, type Page, type Route } from '@playwright/test';
import { article, defaultViews, mockReader, scoreDefinitions, uuid, viewFilters } from '../helpers/reader-mock';
import { answerConfirm } from '../helpers/confirm';
import { chooseView, showCondition } from '../helpers/reader-ui';

const row = (page: Page, n: number) => page.locator(`li[data-article-id="${uuid(n)}"]`);
const rowButton = (page: Page, title: RegExp) => page.getByRole('button', { name: title });
const json = (route: Route, body: unknown, status = 200) => route.fulfill({ status, json: body });
const articles = () => [article(1, { title: 'Erster Artikel' }), article(2, { title: 'Zweiter Artikel', isFavorite: true }), article(3, { title: 'Dritter Artikel', isRead: true, isFavorite: true })];
/** Checks one entry of a filter multi-select in the open filter panel and closes the checklist again. */
async function pick(page: Page, label: string, option: string) {
  await showCondition(page, label);
  await page.locator('#filter-panel').getByRole('button', { name: new RegExp(`^${label}`) }).click();
  await page.getByRole('group', { name: label }).getByRole('checkbox', { name: option, exact: true }).check();
  await page.keyboard.press('Escape');
}
/** Entries of a filter multi-select, in display order. */
async function multiOptions(page: Page, label: string) {
  await showCondition(page, label);
  await page.locator('#filter-panel').getByRole('button', { name: new RegExp(`^${label}`) }).click();
  const texts = await page.getByRole('group', { name: label }).getByRole('listitem').allTextContents();
  await page.keyboard.press('Escape');
  return texts;
}
/** Query strings of every list request, in order. */
async function recordLists(page: Page) {
  const queries: URLSearchParams[] = [];
  await page.route('**/api/v1/articles?**', route => { queries.push(new URL(route.request().url()).searchParams); return route.fallback(); });
  return queries;
}

test.describe('row actions', () => {
  test('icon buttons carry names, tooltips, state and the article as description', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await mockReader(page, [article(1, { title: 'Erster Artikel', outboxState: 'marked' }), article(2, { title: 'Zweiter Artikel', isFavorite: true, outboxState: 'done' })]);
    await page.goto('/');
    const first = row(page, 1);
    const read = first.getByRole('button', { name: 'Als gelesen markieren', exact: true });
    await expect(read).toHaveAttribute('aria-pressed', 'false');
    await expect(read).toHaveAttribute('title', 'Ungelesen – als gelesen markieren');
    await expect(read).toHaveClass(/text-orange-600/);
    await expect(read).toHaveAccessibleDescription(/Erster Artikel/);
    const star = first.getByRole('button', { name: 'Favorit', exact: true });
    await expect(star).toHaveAttribute('aria-pressed', 'false');
    await expect(star).toHaveAttribute('title', 'Zu Favoriten hinzufügen');
    const outbox = first.getByRole('button', { name: 'Weitergeben', exact: true });
    await expect(outbox).toHaveAttribute('aria-pressed', 'true');
    await expect(outbox).toHaveClass(/bg-primary/);
    // The original is no longer a row button: it sits in "Weitere Aktionen" (and in the open article).
    await expect(first.getByRole('link')).toHaveCount(0);
    await first.getByRole('button', { name: 'Weitere Aktionen', exact: true }).click();
    const original = page.getByRole('menu', { name: 'Weitere Aktionen' }).getByRole('menuitem', { name: 'Externen Link öffnen' });
    await expect(original).toHaveAttribute('href', 'https://example.com/artikel-1');
    await expect(original).toHaveAttribute('rel', 'noopener noreferrer');
    await page.keyboard.press('Escape');
    // A passed-on article shows it and can be passed on again; its star is filled.
    const second = row(page, 2);
    await expect(second.getByRole('button', { name: 'Weitergeben', exact: true })).toHaveAttribute('title', 'Weitergegeben – erneut weitergeben');
    await expect(second.getByRole('button', { name: 'Favorit', exact: true })).toHaveAttribute('aria-pressed', 'true');
    // Tab order inside a row: read first, then the meta line and the title, then favorite, outbox, bookmark, more actions.
    await expect(first.getByRole('button').first()).toHaveAccessibleName('Als gelesen markieren');
    await rowButton(page, /Erster Artikel/).focus();
    for (const name of ['Favorit', 'Weitergeben', 'Zur Leseliste hinzufügen', 'Weitere Aktionen']) {
      await page.keyboard.press('Tab');
      await expect(first.locator(':focus')).toHaveAccessibleName(name);
    }
  });

  test('the favorite toggle sends isFavorite, shows the new state and does not open the row', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    const state = await mockReader(page, articles());
    const bodies: unknown[] = [];
    await page.route(`**/api/v1/articles/${uuid(1)}`, route => { if (route.request().method() === 'PATCH') bodies.push(route.request().postDataJSON()); return route.fallback(); });
    await page.goto('/');
    const star = row(page, 1).getByRole('button', { name: 'Favorit', exact: true });
    await star.click();
    await expect(star).toHaveAttribute('aria-pressed', 'true');
    await expect(star).toHaveAttribute('title', 'Aus Favoriten entfernen');
    expect(bodies).toEqual([{ isFavorite: true }]);
    expect(state.articles[0]?.isFavorite).toBe(true);
    await expect(rowButton(page, /Erster Artikel/)).toHaveAttribute('aria-expanded', 'false');
    await star.click();
    await expect(star).toHaveAttribute('aria-pressed', 'false');
    expect(bodies).toEqual([{ isFavorite: true }, { isFavorite: false }]);
  });

  test('an unconfirmed favorite change is reported and the list reloads the server state', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await mockReader(page, articles());
    await page.route(`**/api/v1/articles/${uuid(1)}`, route => route.request().method() === 'PATCH' ? json(route, { error: { code: 'INTERNAL', message: 'boom', requestId: 'r' } }, 500) : route.fallback());
    await page.goto('/');
    await row(page, 1).getByRole('button', { name: 'Favorit', exact: true }).click();
    await expect(page.getByRole('alert')).toContainText('Favorit nicht bestätigt');
    await expect(row(page, 1).getByRole('button', { name: 'Favorit', exact: true })).toHaveAttribute('aria-pressed', 'false');
  });

  test('a favorite changed elsewhere appears in the row through the live refresh', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    const state = await mockReader(page, articles());
    await page.goto('/');
    const star = row(page, 1).getByRole('button', { name: 'Favorit', exact: true });
    await expect(star).toHaveAttribute('aria-pressed', 'false');
    state.articles[0]!.isFavorite = true;
    await page.evaluate(id => window.__feed.emit({ type: 'article.changed', entityId: id }), uuid(1));
    await expect(star).toHaveAttribute('aria-pressed', 'true');
  });

  test('offline disables the favorite toggle', async ({ page, context }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await mockReader(page, articles());
    await page.goto('/');
    await expect(row(page, 1).getByRole('button', { name: 'Favorit', exact: true })).toBeEnabled();
    await context.setOffline(true);
    await expect(row(page, 1).getByRole('button', { name: 'Favorit', exact: true })).toBeDisabled();
    await context.setOffline(false);
  });

  test('the favicon is shown, hidden when it fails and replaced by a neutral mark without an icon', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    const state = await mockReader(page, [article(1, { title: 'Mit Icon' }), article(2, { title: 'Ohne Icon', sourceId: uuid(402) }), article(3, { title: 'Defektes Icon', sourceId: uuid(403) })]);
    state.sources.push({ id: uuid(402), title: 'Quelle Zwei', iconUrl: null }, { id: uuid(403), title: 'Quelle Drei', iconUrl: `/api/v1/sources/${uuid(403)}/icon` });
    await page.route(`**/api/v1/sources/${uuid(403)}/icon`, route => route.fulfill({ status: 404, body: 'x' }));
    await page.goto('/');
    const icon = row(page, 1).locator('img');
    await expect(icon).toHaveAttribute('src', `/api/v1/sources/${uuid(401)}/icon`);
    await expect(icon).toHaveAttribute('alt', '');
    await expect(icon).toHaveAttribute('width', '16');
    await expect(icon).toHaveAttribute('loading', 'lazy');
    await expect.poll(() => icon.evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth > 0)).toBe(true);
    await expect(row(page, 2).locator('img')).toHaveCount(0);
    await expect(row(page, 2)).toContainText('Quelle Zwei');
    await expect(row(page, 3).locator('img')).toHaveCount(0);
    await expect(row(page, 3)).toContainText('Quelle Drei');
  });
});

test('clicking the source filters separately from the article and combines with own feedback', async ({ page }) => {
  const state = await mockReader(page, [
    article(1, { title: 'Artikel A', hasFeedback: true }),
    article(2, { title: 'Artikel B', sourceId: uuid(402), hasFeedback: true }),
    article(3, { title: 'Artikel C' }),
  ]);
  state.sources.push({ id: uuid(402), title: 'Quelle Zwei', iconUrl: null });
  await page.goto('/');
  const source = row(page, 1).getByRole('button', { name: 'Nach Quelle filtern: Quelle Eins', exact: true });
  await expect(row(page, 1).getByText('Feedback', { exact: true })).toBeVisible();
  expect(await row(page, 3).getByText('Feedback', { exact: true }).count()).toBe(0);
  await source.click();
  await expect(row(page, 2)).toHaveCount(0);
  await expect(source).toHaveAttribute('aria-pressed', 'true');
  await expect(row(page, 1).getByRole('button', { name: /Artikel A/ })).toHaveAttribute('aria-expanded', 'false');
  await page.getByRole('button', { name: /^Filter( \d+)?$/ }).click();
  await showCondition(page, 'Eigenes Feedback');
  const feedback = page.getByRole('combobox', { name: 'Eigenes Feedback' });
  await feedback.selectOption('with');
  await expect(row(page, 3)).toHaveCount(0);
  await expect(row(page, 1)).toBeVisible();
  await feedback.selectOption('without');
  await expect(row(page, 1)).toHaveCount(0);
  await expect(row(page, 3)).toBeVisible();
  await page.getByRole('button', { name: 'Filter entfernen: Quelle Quelle Eins' }).click();
  await feedback.selectOption('');
  await expect(row(page, 2)).toBeVisible();
});

test.describe('row chips and active filters', () => {
  const filterable = () => [
    article(1, { title: 'Erster Artikel' }),
    article(2, { title: 'Politik-Artikel', category: { id: uuid(302), label: 'Politik' } }),
    article(3, { title: 'Video-Clip', kind: 'video', hasFeedback: true }),
    article(4, { title: 'Zusammengefasst', category: { id: uuid(302), label: 'Politik' } }),
  ];
  const chips = (page: Page) => page.getByRole('list', { name: 'Aktive Filter' });
  const panelToggle = (page: Page) => page.getByRole('button', { name: /^Filter( \d+)?$/ });

  test('every chip is its own button outside the expand button and filters without expanding', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    const state = await mockReader(page, filterable());
    state.summaries[uuid(4)] = { status: 'current', text: 'Text', contentRevision: 1, limitation: null, completedAt: '2026-12-05T10:00:00Z' };
    const queries = await recordLists(page);
    await page.goto('/');
    await expect(page.locator('li[data-article-id]')).toHaveCount(4);
    // Nothing interactive is nested inside the expand button, and the scores stay inside it.
    await expect(page.locator('button[aria-expanded] button')).toHaveCount(0);
    await expect(row(page, 1).getByRole('button', { name: /Erster Artikel/ })).toContainText('Facts: 1');
    await expect(row(page, 1).getByRole('button', { name: /Erster Artikel/ })).not.toContainText('Technik');

    // Category
    const category = row(page, 2).getByRole('button', { name: 'Nach Kategorie filtern: Politik', exact: true });
    await expect(category).toHaveAttribute('aria-pressed', 'false');
    await category.click();
    await expect(page.locator('li[data-article-id]')).toHaveCount(2);
    await expect(row(page, 1)).toHaveCount(0);
    expect(queries.at(-1)!.get('category')).toBe(uuid(302));
    await expect(category).toHaveAttribute('aria-pressed', 'true');
    await expect(row(page, 2).getByRole('button', { name: /Politik-Artikel/ })).toHaveAttribute('aria-expanded', 'false');
    await expect(chips(page).getByRole('button', { name: 'Filter entfernen: Kategorie Politik', exact: true })).toBeVisible();
    await category.click();
    await expect(page.locator('li[data-article-id]')).toHaveCount(4);
    expect(queries.at(-1)!.has('category')).toBe(false);
    await expect(chips(page)).toHaveCount(0);

    // A video has no chip of its own: its favicon says it.
    await expect(row(page, 3).getByRole('button', { name: 'Nach Videos filtern', exact: true })).toHaveCount(0);

    // Feedback
    const feedback = row(page, 3).getByRole('button', { name: 'Nach Feedback filtern', exact: true });
    await feedback.click();
    expect(queries.at(-1)!.get('feedback')).toBe('true');
    await expect(chips(page).getByRole('button')).toHaveCount(1);
    await feedback.click();
    await expect(page.locator('li[data-article-id]')).toHaveCount(4);

    // Summary
    const summary = row(page, 4).getByRole('button', { name: 'Nach Zusammenfassung filtern', exact: true });
    await summary.click();
    await expect(page.locator('li[data-article-id]')).toHaveCount(1);
    expect(queries.at(-1)!.get('summary')).toBe('true');
    await expect(summary).toHaveAttribute('aria-pressed', 'true');
    await expect(chips(page).getByRole('button', { name: 'Filter entfernen: Zusammenfassung mit', exact: true })).toBeVisible();
    await expect(row(page, 4).getByRole('button', { name: /Zusammengefasst/ })).toHaveAttribute('aria-expanded', 'false');
    await summary.click();
    await expect(page.locator('li[data-article-id]')).toHaveCount(4);
  });

  test('a chip click restarts at page one and keeps the list stable until then', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await mockReader(page, filterable());
    const queries: URLSearchParams[] = [];
    await page.route('**/api/v1/articles?**', route => {
      const params = new URL(route.request().url()).searchParams;
      queries.push(params);
      // The first page offers a cursor; the filtered list ends.
      return json(route, { items: [article(2, { title: 'Politik-Artikel', category: { id: uuid(302), label: 'Politik' } })], nextCursor: params.has('category') ? null : 'c2' });
    });
    await page.goto('/');
    const pages = page.getByRole('navigation', { name: 'Seiten' });
    await pages.getByRole('button', { name: 'Nächste Seite' }).click();
    await expect(pages).toContainText('Seite 2');
    expect(queries.at(-1)!.get('cursor')).toBe('c2');
    await row(page, 2).getByRole('button', { name: 'Nach Kategorie filtern: Politik', exact: true }).click();
    // Page one of a list that ends there: no pager.
    await expect(pages).toHaveCount(0);
    expect(queries.at(-1)!.get('category')).toBe(uuid(302));
    expect(queries.at(-1)!.has('cursor')).toBe(false);
    // A live event does not touch the list or the filter.
    const before = queries.length;
    await page.evaluate(id => window.__feed.emit({ type: 'article.changed', entityId: id }), uuid(2));
    await expect(row(page, 2)).toBeVisible();
    await page.waitForTimeout(1300);
    expect(queries.length).toBe(before);
  });

  test('the toolbar offers active tags and non-archived categories and requests the chosen ones', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    const state = await mockReader(page, filterable());
    state.attached[uuid(1)] = [uuid(202)];
    state.attached[uuid(2)] = [uuid(201), uuid(202)];
    state.categories.push({ id: uuid(303), label: 'Archiv', archivedAt: '2026-01-01T00:00:00Z' }, { id: uuid(304), label: 'Alpha', archivedAt: null });
    const queries = await recordLists(page);
    await page.goto('/');
    await expect(row(page, 1)).toBeVisible();
    await panelToggle(page).click();
    await showCondition(page, 'Zusammenfassung');
    const summary = page.getByRole('combobox', { name: 'Zusammenfassung' });
    expect(await multiOptions(page, 'Schlagwörter')).toEqual(['Kubernetes', 'Sicherheit']);
    expect(await multiOptions(page, 'Kategorien')).toEqual(['Alpha', 'Politik', 'Technik']);
    await expect(summary.locator('option')).toHaveText(['Egal', 'Mit Zusammenfassung', 'Ohne Zusammenfassung']);

    await pick(page, 'Schlagwörter', 'Sicherheit');
    await expect(page.locator('li[data-article-id]')).toHaveCount(2);
    expect(queries.at(-1)!.get('tag')).toBe(uuid(202));
    await expect(panelToggle(page)).toContainText('1');
    await pick(page, 'Kategorien', 'Politik');
    await expect(page.locator('li[data-article-id]')).toHaveCount(1);
    await expect(row(page, 2)).toBeVisible();
    expect(queries.at(-1)!.get('category')).toBe(uuid(302));
    await summary.selectOption('without');
    await expect(row(page, 2)).toBeVisible();
    expect(queries.at(-1)!.get('summary')).toBe('false');
    await expect(panelToggle(page)).toContainText('3');
    await summary.selectOption('with');
    await expect(page.locator('li[data-article-id]')).toHaveCount(0);
    expect(queries.at(-1)!.get('summary')).toBe('true');

    // One removable chip per active filter, in panel order, each with its own accessible name.
    await expect(chips(page).getByRole('button')).toHaveText(['Schlagwort: Sicherheit×', 'Kategorie: Politik×', 'Zusammenfassung: mit×']);
    await chips(page).getByRole('button', { name: 'Filter entfernen: Zusammenfassung mit', exact: true }).click();
    await expect(summary).toHaveValue('');
    await expect(row(page, 2)).toBeVisible();
    await chips(page).getByRole('button', { name: 'Filter entfernen: Kategorie Politik', exact: true }).click();
    await expect(page.locator('#filter-panel').getByRole('button', { name: /^Kategorien/ })).toHaveText(/Alle Kategorien/);
    await chips(page).getByRole('button', { name: 'Filter entfernen: Schlagwort Sicherheit', exact: true }).click();
    await expect(page.locator('#filter-panel').getByRole('button', { name: /^Schlagwörter/ })).toHaveText(/Alle Schlagwörter/);
    await expect(chips(page)).toHaveCount(0);
    await expect(page.locator('li[data-article-id]')).toHaveCount(4);
    expect(['tag', 'category', 'summary'].some(key => queries.at(-1)!.has(key))).toBe(false);
  });

  test('all six filter kinds show as chips and the badge counts them', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    const state = await mockReader(page, filterable());
    state.sources.push({ id: uuid(402), title: 'Quelle Zwei', iconUrl: null });
    await page.goto('/');
    await expect(row(page, 1)).toBeVisible();
    await panelToggle(page).click();
    await pick(page, 'Quellen', 'Quelle Eins');
    await pick(page, 'Schlagwörter', 'Kubernetes');
    await pick(page, 'Kategorien', 'Technik');
    for (const name of ['Art', 'Zusammenfassung', 'Eigenes Feedback']) await showCondition(page, name);
    await page.getByRole('combobox', { name: 'Art' }).selectOption('article');
    await page.getByRole('combobox', { name: 'Zusammenfassung' }).selectOption('without');
    await page.getByRole('combobox', { name: 'Eigenes Feedback' }).selectOption('with');
    await expect(chips(page).getByRole('button')).toHaveText(['Quelle: Quelle Eins×', 'Schlagwort: Kubernetes×', 'Kategorie: Technik×', 'Art: Artikel×', 'Zusammenfassung: ohne×', 'Feedback: mit×']);
    await expect(panelToggle(page)).toContainText('6');
    for (const name of ['Quelle Quelle Eins', 'Schlagwort Kubernetes', 'Kategorie Technik', 'Art Artikel', 'Zusammenfassung ohne', 'Feedback mit']) {
      await expect(chips(page).getByRole('button', { name: `Filter entfernen: ${name}`, exact: true })).toBeVisible();
    }
    await chips(page).getByRole('button', { name: 'Filter entfernen: Kategorie Technik', exact: true }).click();
    await expect(chips(page).getByRole('button')).toHaveCount(5);
    await expect(panelToggle(page)).toContainText('5');
  });

  test('phone: a compact meta line replaces the filter chips and the row stays short', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 800 });
    const state = await mockReader(page, [article(3, { title: 'Video-Clip mit einem ziemlich langen Titel', kind: 'video', hasFeedback: true, isFavorite: true, category: { id: uuid(302), label: 'Eine sehr lange Kategorie mit vielen Wörtern darin' } })]);
    state.summaries[uuid(3)] = { status: 'current', text: 'Text', contentRevision: 1, limitation: null, completedAt: '2026-12-05T10:00:00Z' };
    await page.goto('/');
    const item = row(page, 3);
    await expect(item.getByRole('button', { name: /Video-Clip/ })).toBeVisible();
    for (const name of ['Nach Kategorie filtern: Eine sehr lange Kategorie mit vielen Wörtern darin', 'Nach Videos filtern', 'Nach Zusammenfassung filtern', 'Nach Feedback filtern']) {
      await expect(item.getByRole('button', { name, exact: true })).toHaveCount(0);
    }
    for (const name of ['Mit Zusammenfassung', 'Favorit']) await expect(item.getByRole('img', { name, exact: true })).toBeVisible();
    await expect(item.getByRole('img', { name: 'Video', exact: true })).toHaveCount(0);
    await expect(item.getByText('Eine sehr lange Kategorie mit vielen Wörtern darin', { exact: true })).toBeVisible();
    // Only the read toggle stays in the collapsed row; the other actions open with the detail.
    await expect(item.getByRole('button', { name: 'Als gelesen markieren', exact: true })).toBeVisible();
    await expect(item.getByRole('button', { name: 'Favorit', exact: true })).toHaveCount(0);
    expect((await item.boundingBox())!.height).toBeLessThan(110);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await item.getByRole('button', { name: /Video-Clip/ }).click();
    await expect(item.getByRole('group', { name: 'Aktionen' }).getByRole('button', { name: 'Favorit', exact: true })).toBeVisible();
    // The row shows the scores as dots only; the open article names them with their values (Facts is n % 100 in the mock).
    const values = item.getByRole('group', { name: 'Bewertungen', exact: true });
    await expect(values).toBeVisible();
    await expect(values).toContainText('Facts: 3');
    await expect(values.locator('span.ring-1', { hasText: /^Facts:/ })).toHaveClass(/score-level-0/);
    await page.setViewportSize({ width: 1280, height: 900 });
    // Wide rows show the values themselves; the detail does not repeat them.
    await expect(values).toHaveCount(0);
    const small = (await item.getByRole('button', { name: 'Nach Zusammenfassung filtern', exact: true }).boundingBox())!;
    expect(small.height).toBeLessThan(44);
    await expect(item.getByRole('img', { name: 'Mit Zusammenfassung', exact: true })).toHaveCount(0);
  });
});

test.describe('saved views', () => {
  test('the seeded favorites view lists every favorite, read or not', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await mockReader(page, articles());
    const queries = await recordLists(page);
    await page.goto('/');
    await expect(row(page, 1)).toBeVisible();
    await expect(row(page, 3)).toHaveCount(0);
    const views = page.getByRole('group', { name: 'Ansichten' });
    await expect(views.locator('button[aria-pressed]')).toHaveText(['Ungelesen', 'Alle', 'Gelesen', '★ Favoriten']);
    await expect(views.getByRole('button', { name: 'Ungelesen' })).toHaveAttribute('aria-pressed', 'true');
    await views.getByRole('button', { name: '★ Favoriten' }).click();
    await expect(views.getByRole('button', { name: '★ Favoriten' })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('li[data-article-id]')).toHaveCount(2);
    const last = queries.at(-1)!;
    expect(last.get('read')).toBe('all');
    expect(last.get('favorite')).toBe('true');
    await views.getByRole('button', { name: 'Alle' }).click();
    await expect(page.locator('li[data-article-id]')).toHaveCount(3);
    expect(queries.at(-1)!.has('favorite')).toBe(false);
  });

  test('the first view is the start filter and the first list request already uses it', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    const state = await mockReader(page, articles());
    state.views = [{ id: uuid(510), name: 'Beste Favoriten', filters: viewFilters({ read: 'favorites', sort: 'score', scoreId: uuid(102), direction: 'asc' }) }, ...defaultViews()];
    // The views answer is slow; the list must wait for it.
    await page.route('**/api/v1/reader-views', async route => { await new Promise(resolve => setTimeout(resolve, 400)); await route.fallback(); });
    const queries = await recordLists(page);
    await page.goto('/');
    await expect(page.getByRole('group', { name: 'Ansichten' }).getByRole('button', { name: 'Beste Favoriten' })).toHaveAttribute('aria-pressed', 'true');
    await page.getByRole('button', { name: /^Filter( \d+)?$/ }).click();
    await expect(page.getByRole('combobox', { name: 'Sortierung' })).toHaveValue(`score:${uuid(102)}`);
    await expect(page.getByRole('combobox', { name: 'Richtung' })).toHaveValue('asc');
    await expect(page.getByRole('combobox', { name: 'Status' })).toHaveValue('favorites');
    await expect(page.locator('li[data-article-id]')).toHaveCount(2);
    expect(state.calls.indexOf('GET /api/v1/reader-views')).toBeLessThan(state.calls.indexOf('GET /api/v1/articles'));
    expect(queries).toHaveLength(1);
    expect(Object.fromEntries(queries[0]!)).toMatchObject({ read: 'all', favorite: 'true', sort: 'score', scoreId: uuid(102), direction: 'asc' });
  });

  test('a failed views request falls back to the built-in unread list', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await mockReader(page, articles());
    await page.route('**/api/v1/reader-views', route => json(route, { error: { code: 'INTERNAL', message: 'boom', requestId: 'r' } }, 500));
    const queries = await recordLists(page);
    await page.goto('/');
    await expect(page.locator('li[data-article-id]')).toHaveCount(2);
    await expect(page.getByRole('group', { name: 'Ansichten' })).toHaveCount(0);
    expect(queries).toHaveLength(1);
    expect(Object.fromEntries(queries[0]!)).toMatchObject({ read: 'unread', sort: 'date', direction: 'desc' });
  });

  test('views changed while the settings are open are shown on return (button and browser Back)', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    const state = await mockReader(page, articles());
    await page.goto('/');
    const views = page.getByRole('group', { name: 'Ansichten' });
    await expect(views.locator('button[aria-pressed]')).toHaveText(['Ungelesen', 'Alle', 'Gelesen', '★ Favoriten']);
    const settings = page.getByRole('button', { name: 'Einstellungen', exact: true });
    await settings.click();
    state.views = [...state.views, { id: uuid(520), name: 'Neu', filters: viewFilters({ read: 'all' }) }];
    await page.getByRole('button', { name: '← Zurück zur Liste', exact: true }).click();
    await expect(views.locator('button[aria-pressed]')).toHaveText(['Ungelesen', 'Alle', 'Gelesen', '★ Favoriten', 'Neu']);
    await settings.click();
    state.views = state.views.filter(view => view.name !== 'Gelesen');
    await page.goBack();
    await expect(views.locator('button[aria-pressed]')).toHaveText(['Ungelesen', 'Alle', '★ Favoriten', 'Neu']);
  });

  test('a start view sorted by a score that is not active falls back to date with the notice', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    const state = await mockReader(page, articles());
    state.views = [{ id: uuid(510), name: 'Alt', filters: viewFilters({ sort: 'score', scoreId: uuid(999) }) }];
    await page.goto('/');
    await page.getByRole('button', { name: /^Filter( \d+)?$/ }).click();
    await expect(page.getByRole('combobox', { name: 'Sortierung' })).toHaveValue('date');
    await expect(page.getByText('Die gewählte Bewertung ist nicht mehr aktiv. Sortiert nach Datum.')).toBeVisible();
  });

  test('a filter changed before the views arrive is kept', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    const state = await mockReader(page, articles());
    state.views = defaultViews({ sort: 'date', direction: 'asc' });
    let release: () => void = () => {};
    const gate = new Promise<void>(resolve => { release = resolve; });
    await page.route('**/api/v1/reader-views', async route => { await gate; await route.fallback(); });
    const queries = await recordLists(page);
    await page.goto('/');
    await page.getByRole('button', { name: /^Filter( \d+)?$/ }).click();
    await page.getByRole('combobox', { name: 'Sortierung' }).selectOption('title');
    release();
    await expect(page.getByRole('group', { name: 'Ansichten' })).toBeVisible();
    await expect(page.locator('li[data-article-id]')).toHaveCount(2);
    expect(queries.map(query => query.get('sort'))).toEqual(['title']);
    expect(queries[0]!.get('direction')).toBe('desc');
  });

  test('several tags are alternatives, and the current filters can be saved as a new view and overwrite one', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    const state = await mockReader(page, articles());
    state.attached[uuid(1)] = [uuid(201)];
    state.attached[uuid(2)] = [uuid(202)];
    const queries = await recordLists(page);
    await page.goto('/');
    await page.getByRole('button', { name: /^Filter( \d+)?$/ }).click();
    const panel = page.locator('#filter-panel');
    await showCondition(page, 'Schlagwörter');
    await panel.getByRole('button', { name: /^Schlagwörter/ }).click();
    const tags = panel.getByRole('group', { name: 'Schlagwörter' });
    await tags.getByRole('checkbox', { name: 'Kubernetes' }).check();
    await tags.getByRole('checkbox', { name: 'Sicherheit' }).check();
    await expect(tags.getByRole('checkbox', { name: 'Altlast' })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(panel.getByRole('button', { name: /^Schlagwörter/ })).toHaveText(/2 ausgewählt/);
    await expect.poll(() => queries.at(-1)?.get('tag')).toBe([uuid(201), uuid(202)].sort().join(','));
    await expect(page.locator('li[data-article-id]')).toHaveCount(2);
    await expect(page.getByRole('list', { name: 'Aktive Filter' }).getByRole('button')).toHaveText([/Schlagwort: Kubernetes/, /Schlagwort: Sicherheit/]);
    // No seeded view matches any more.
    await expect(page.getByRole('group', { name: 'Ansichten' }).getByRole('button', { pressed: true })).toHaveCount(0);

    // The view chosen last stays the one to save into; the filters now differ from it.
    await expect(panel.getByRole('region', { name: 'Ansicht' })).toContainText('Die Filter weichen von der gespeicherten Ansicht ab');
    await panel.getByRole('textbox', { name: 'Name der neuen Ansicht' }).fill('Technik');
    await panel.getByRole('button', { name: 'Als neue Ansicht speichern', exact: true }).click();
    await expect(panel.getByRole('status')).toHaveText('Ansicht „Technik“ gespeichert.');
    await expect(page.getByRole('group', { name: 'Ansichten' }).getByRole('button', { name: 'Technik' })).toHaveAttribute('aria-pressed', 'true');
    expect(state.views.at(-1)!.filters).toMatchObject({ read: 'unread', tags: [uuid(201), uuid(202)] });

    // Removing one tag lets the view in use take the changed filters.
    const saveView = panel.getByRole('button', { name: 'Ansicht speichern', exact: true });
    await expect(saveView).toBeDisabled();
    // The view's own tags have no chips; one is removed in the panel.
    await expect(page.getByRole('list', { name: 'Aktive Filter' })).toHaveCount(0);
    await panel.getByRole('button', { name: /^Schlagwörter/ }).click();
    await panel.getByRole('group', { name: 'Schlagwörter' }).getByRole('checkbox', { name: 'Sicherheit' }).uncheck();
    await page.keyboard.press('Escape');
    await expect(panel.getByRole('region', { name: 'Ansicht' })).toContainText('Die Filter weichen von der gespeicherten Ansicht ab');
    await saveView.click();
    await expect(panel.getByRole('status')).toHaveText('Ansicht „Technik“ gespeichert.');
    expect(state.views.at(-1)!.filters.tags).toEqual([uuid(201)]);
    await expect(page.getByRole('group', { name: 'Ansichten' }).getByRole('button', { name: 'Technik' })).toHaveAttribute('aria-pressed', 'true');
  });
});

test.describe('view settings in the filter panel', () => {
  const viewNames = (page: Page) => page.getByRole('group', { name: 'Ansichten' }).locator('button[aria-pressed]');
  const section = (page: Page) => page.locator('#filter-panel').getByRole('region', { name: 'Ansicht' });

  test('the pencil opens the panel at the view in use; it describes it and fits 390px', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const state = await mockReader(page, articles());
    state.views[1]!.filters = viewFilters({ read: 'all', tags: [uuid(201), uuid(202)], sort: 'score', scoreId: uuid(102), direction: 'asc' });
    await page.goto('/');
    await page.getByRole('button', { name: 'Listen', exact: true }).click();
    await page.getByRole('dialog', { name: 'Listen' }).getByRole('button', { name: 'Ansicht bearbeiten' }).click();
    const name = section(page).getByRole('textbox', { name: 'Name der Ansicht' });
    await expect(name).toBeFocused();
    await expect(name).toHaveValue('Ungelesen');
    await expect(section(page)).toContainText('Startansicht · Ungelesen · Datum absteigend');
    await expect(section(page).getByRole('button', { name: 'In der Liste nach oben' })).toBeDisabled();
    await chooseView(page, 'Alle');
    await expect(name).toHaveValue('Alle');
    await expect(section(page)).toContainText('Alle · 2 Schlagwörter · Bewertung Signal aufsteigend');
    for (const button of await section(page).getByRole('button').all()) if (await button.isVisible() && await button.textContent() !== 'Als Startansicht') expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  });

  test('renames, reorders and deletes the view in use; the bar and the start view follow', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    const state = await mockReader(page, articles());
    await page.goto('/');
    await viewNames(page).nth(2).click();
    await page.getByRole('button', { name: 'Ansicht bearbeiten' }).click();
    const name = section(page).getByRole('textbox', { name: 'Name der Ansicht' });
    await name.fill('  Archiv ');
    await name.press('Enter');
    await expect(section(page).getByRole('status')).toHaveText('Ansicht „Archiv“ gespeichert.');
    await expect(viewNames(page)).toHaveText(['Ungelesen', 'Alle', 'Archiv', '★ Favoriten']);

    await section(page).getByRole('button', { name: 'In der Liste nach unten' }).click();
    await expect(section(page).getByRole('status')).toHaveText('Reihenfolge gespeichert.');
    await expect(viewNames(page)).toHaveText(['Ungelesen', 'Alle', '★ Favoriten', 'Archiv']);
    await section(page).getByRole('button', { name: 'Als Startansicht' }).click();
    await expect(section(page).getByRole('status')).toHaveText('„Archiv“ ist jetzt die Startansicht.');
    await expect(viewNames(page)).toHaveText(['Archiv', 'Ungelesen', 'Alle', '★ Favoriten']);
    await expect(section(page)).toContainText('Startansicht');

    // A failed write is reported and the stored order stays.
    await page.route('**/api/v1/reader-views/order', route => json(route, { error: { code: 'INTERNAL', message: 'boom', requestId: 'r' } }, 500), { times: 1 });
    await section(page).getByRole('button', { name: 'In der Liste nach unten' }).click();
    await expect(section(page).getByRole('alert')).toContainText('Nicht gespeichert');
    await expect(viewNames(page)).toHaveText(['Archiv', 'Ungelesen', 'Alle', '★ Favoriten']);

    await section(page).getByRole('button', { name: 'Ansicht löschen' }).click();
    expect(await answerConfirm(page, 'Löschen')).toContain('Ansicht „Archiv“ löschen?');
    await expect(section(page).getByRole('status')).toHaveText('Ansicht „Archiv“ gelöscht. Die Filter bleiben eingestellt.');
    await expect(viewNames(page)).toHaveText(['Ungelesen', 'Alle', '★ Favoriten']);
    expect(state.views.map(view => view.name)).toEqual(['Ungelesen', 'Alle', '★ Favoriten']);
  });

  test('offline the view settings are read-only', async ({ page, context }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await mockReader(page, articles());
    await page.goto('/');
    await page.getByRole('button', { name: 'Ansicht bearbeiten' }).click();
    await context.setOffline(true);
    await expect(section(page).getByRole('textbox', { name: 'Name der Ansicht' })).toBeDisabled();
    await expect(section(page).getByRole('button', { name: 'Ansicht löschen' })).toBeDisabled();
    await context.setOffline(false);
  });
});

test.describe('summary markdown', () => {
  const text = [
    '**TL;DR:** Kurz und *klar* mit `code`.',
    '',
    '## Hauptpunkte',
    '- **Erstens:** der Kern',
    '  - Detail eins',
    '    - Tiefe Ebene',
    '  - Detail zwei',
    '* Zweitens',
    '',
    '1. Schritt A',
    '2. Schritt B',
    '',
    'Mehr bei [der Quelle](https://example.org/a?b=1&c=2) oder [böse](javascript:alert(1)).',
    '<script>window.__pwned = true</script> <img src=x onerror="window.__pwned = true">',
  ].join('\n');

  test('renders headings, nested lists, emphasis and safe links as elements', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    const state = await mockReader(page, articles());
    state.summaries[uuid(1)] = { status: 'current', text, contentRevision: 1, limitation: null, completedAt: '2026-12-05T10:00:00Z' };
    await page.goto('/');
    await rowButton(page, /Erster Artikel/).click();
    const summary = page.getByRole('region', { name: 'Zusammenfassung' });
    await summary.locator('summary').first().click();
    await expect(summary.getByRole('heading', { name: 'Hauptpunkte', level: 5 })).toBeVisible();
    await expect(summary.locator('strong').first()).toHaveText('TL;DR:');
    await expect(summary.locator('em')).toHaveText('klar');
    await expect(summary.locator('code')).toHaveText('code');
    // Nesting follows the indentation; sub-lists sit in collapsed details: ul > li > details > ul > li > ….
    const outer = summary.locator('ul').first();
    await expect(outer.locator(':scope > li')).toHaveCount(2);
    await expect(outer.locator(':scope > li').first().locator(':scope > details > ul > li')).toHaveText([/Detail eins/, /Detail zwei/]);
    await expect(outer.locator(':scope > li > details > ul > li > details > ul > li')).toHaveText('Tiefe Ebene');
    await expect(summary.locator('ol > li')).toHaveText(['Schritt A', 'Schritt B']);
    // Bullets and indentation are visible: the reset removes them, so they are styled explicitly.
    await expect(outer).toHaveCSS('list-style-type', 'disc');
    await expect(outer.locator(':scope > li > details > ul').first()).toHaveCSS('list-style-type', 'circle');
    await expect(outer.locator(':scope > li > details > ul > li > details > ul')).toHaveCSS('list-style-type', 'square');
    await expect(summary.locator('ol')).toHaveCSS('list-style-type', 'decimal');
    const paddings = await Promise.all([outer, outer.locator(':scope > li > details > ul').first()].map(list => list.evaluate(element => parseFloat(getComputedStyle(element).paddingLeft))));
    expect(paddings[0]).toBeGreaterThan(12);
    expect(paddings[1]).toBeGreaterThan(12);
    // Links: the safe one opens in a new tab; the javascript: one is plain text.
    const link = summary.getByRole('link', { name: 'der Quelle' });
    await expect(link).toHaveAttribute('href', 'https://example.org/a?b=1&c=2');
    await expect(link).toHaveAttribute('target', '_blank');
    await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    await expect(summary.getByRole('link')).toHaveCount(1);
    await expect(summary).toContainText('böse');
    await expect(summary).not.toContainText('javascript:');
    // Raw HTML is text, never markup.
    await expect(summary).toContainText('<script>window.__pwned = true</script>');
    expect(await summary.locator('script, img').count()).toBe(0);
    expect(await page.evaluate(() => (window as unknown as { __pwned?: boolean }).__pwned)).toBeUndefined();
  });

  test('a legacy plain-text summary keeps its paragraphs and line breaks', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    const state = await mockReader(page, articles());
    state.summaries[uuid(1)] = { status: 'current', text: 'Erste Zeile\nZweite Zeile\n\nNeuer Absatz mit 5 * 3 * 2 und snake_case_name', contentRevision: 1, limitation: null, completedAt: '2026-12-05T10:00:00Z' };
    await page.goto('/');
    await rowButton(page, /Erster Artikel/).click();
    const region = page.getByRole('region', { name: 'Zusammenfassung' });
    const summary = region.locator('div.space-y-2.break-words');
    await expect(summary.locator('p')).toHaveCount(2);
    await expect(summary.locator('p').first().locator('br')).toHaveCount(1);
    await expect(summary.locator('p').nth(1)).toHaveText('Neuer Absatz mit 5 * 3 * 2 und snake_case_name');
    expect(await summary.locator('li, strong, em').count()).toBe(0);
  });
});

test.describe('pagination', () => {
  /** 75 matches, 30 per page: three pages. Cursors c2/c3 follow "Weiter"; offsets jump. */
  const paged = (page: Page, items: ReturnType<typeof articles>) => {
    const queries: URLSearchParams[] = [];
    void page.route('**/api/v1/articles?**', route => {
      const query = new URL(route.request().url()).searchParams;
      queries.push(query);
      const cursor = query.get('cursor'); const offset = Number(query.get('offset') ?? 0);
      const pageIndex = cursor === 'c2' ? 2 : cursor === 'c3' ? 3 : offset / 30 + 1;
      return json(route, { items, nextCursor: pageIndex < 3 ? `c${pageIndex + 1}` : null, total: 75 });
    });
    return queries;
  };

  test('the pager follows the list: first, back, page x of y, next, last; no bottom bar and no mark-page-read', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await mockReader(page, articles());
    const queries = paged(page, articles());
    await page.goto('/');
    const pages = page.getByRole('navigation', { name: 'Seiten' });
    await expect(pages).toContainText('Seite 1 von 3');
    await expect(pages).not.toHaveCSS('position', 'fixed');
    await expect(page.getByRole('region', { name: 'Listenaktionen' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: /Seite als gelesen/ })).toHaveCount(0);
    // Below the last row.
    const list = (await page.locator('li[data-article-id]').last().boundingBox())!;
    expect((await pages.boundingBox())!.y).toBeGreaterThan(list.y + list.height - 1);
    await expect(pages.getByRole('button', { name: 'Erste Seite' })).toBeDisabled();
    await expect(pages.getByRole('button', { name: 'Vorherige Seite' })).toBeDisabled();

    await pages.getByRole('button', { name: 'Nächste Seite' }).click();
    await expect(pages).toContainText('Seite 2 von 3');
    expect(queries.at(-1)!.get('cursor')).toBe('c2');

    await pages.getByRole('button', { name: 'Letzte Seite' }).click();
    await expect(pages).toContainText('Seite 3 von 3');
    expect(queries.at(-1)!.get('offset')).toBe('60');
    expect(queries.at(-1)!.has('cursor')).toBe(false);
    await expect(pages.getByRole('button', { name: 'Nächste Seite' })).toBeDisabled();
    await expect(pages.getByRole('button', { name: 'Letzte Seite' })).toBeDisabled();

    await pages.getByRole('button', { name: 'Vorherige Seite' }).click();
    await expect(pages).toContainText('Seite 2 von 3');
    expect(queries.at(-1)!.get('offset')).toBe('30');

    await pages.getByRole('button', { name: 'Erste Seite' }).click();
    await expect(pages).toContainText('Seite 1 von 3');
    expect(queries.at(-1)!.has('offset')).toBe(false);
    expect(queries.at(-1)!.has('cursor')).toBe(false);
  });

  for (const width of [320, 390]) {
    test(`${width}px: the pager stays one row, fits the screen and keeps 44px targets`, async ({ page }) => {
      await page.setViewportSize({ width, height: 700 });
      await mockReader(page, articles());
      paged(page, articles());
      await page.goto('/');
      const pages = page.getByRole('navigation', { name: 'Seiten' });
      await expect(pages).toContainText('Seite 1 von 3');
      expect((await pages.boundingBox())!.height).toBeLessThanOrEqual(48);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      for (const name of ['Erste Seite', 'Vorherige Seite', 'Nächste Seite', 'Letzte Seite']) {
        const target = (await pages.getByRole('button', { name }).boundingBox())!;
        expect(target.height).toBeGreaterThanOrEqual(44);
        expect(target.width).toBeGreaterThanOrEqual(44);
        expect(target.x + target.width).toBeLessThanOrEqual(width);
      }
    });
  }
});

test('the appearance is chosen under Einstellungen › Allgemein and kept per device', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.emulateMedia({ colorScheme: 'dark' });
  await mockReader(page, articles());
  await page.goto('/');
  const html = page.locator('html');
  await expect(html).toHaveClass(/dark/);
  // The menu has no theme switch any more.
  await expect(page.getByRole('navigation', { name: 'Hauptnavigation' }).getByRole('button', { name: /Darstellung/ })).toHaveCount(0);
  await page.getByRole('button', { name: 'Einstellungen', exact: true }).click();
  const theme = page.getByRole('radiogroup', { name: 'Darstellung' });
  await expect(theme.getByRole('radio', { name: 'Automatisch' })).toBeChecked();
  await theme.getByText('Hell', { exact: true }).click();
  await expect(html).not.toHaveClass(/dark/);
  await theme.getByText('Dunkel', { exact: true }).click();
  await page.emulateMedia({ colorScheme: 'light' });
  await page.reload();
  await expect(html).toHaveClass(/dark/);
  await expect(theme.getByRole('radio', { name: 'Dunkel' })).toBeChecked();
  await theme.getByText('Automatisch', { exact: true }).click();
  await expect(html).not.toHaveClass(/dark/);
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(html).toHaveClass(/dark/);
});


test.describe('grouping', () => {
  const groupBy = async (page: Page, label: string) => {
    await page.getByRole('button', { name: /^Filter( \d+)?$/ }).click();
    await page.getByRole('combobox', { name: 'Gruppierung' }).selectOption({ label });
    await page.getByRole('button', { name: /^Filter( \d+)?$/ }).click();
  };
  const group = (page: Page, name: RegExp) => page.getByRole('region', { name });
  const header = (page: Page, name: RegExp) => page.getByRole('heading', { level: 3, name }).getByRole('button');

  test('groups by category with counts over the whole result; groups collapse and stay collapsed', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    const state = await mockReader(page, [article(1, { title: 'Eins' }), article(2, { title: 'Zwei', category: { id: uuid(302), label: 'Politik' } }), article(3, { title: 'Drei' })]);
    const groupCalls = () => state.calls.filter(call => call === 'GET /api/v1/article-groups').length;
    await page.goto('/');
    await groupBy(page, 'Kategorie');
    await expect(page.getByRole('heading', { level: 3 })).toHaveText([/Politik\s*,?\s*1/, /Technik\s*,?\s*2/]);
    const technik = group(page, /^Technik/);
    await expect(technik.locator('li[data-article-id]')).toHaveCount(2);
    await expect(technik.getByRole('button', { name: /^Eins/ })).toContainText('Facts: 1');
    await expect(group(page, /^Politik/).getByRole('button', { name: /Zwei/ })).toBeVisible();
    await expect(page.getByRole('navigation', { name: 'Seiten' })).toHaveCount(0);
    await header(page, /^Technik/).click();
    await expect(header(page, /^Technik/)).toHaveAttribute('aria-expanded', 'false');
    await expect(technik.locator('li[data-article-id]')).toHaveCount(0);
    expect(groupCalls()).toBe(1);
    // The collapsed group stays collapsed after a reload of the page (the grouping is not saved, so choose it again).
    await page.reload();
    await groupBy(page, 'Kategorie');
    await expect(header(page, /^Technik/)).toHaveAttribute('aria-expanded', 'false');
    await expect(header(page, /^Politik/)).toHaveAttribute('aria-expanded', 'true');
    await page.getByRole('button', { name: 'Alle einklappen' }).click();
    await expect(header(page, /^Politik/)).toHaveAttribute('aria-expanded', 'false');
    await page.getByRole('button', { name: 'Alle ausklappen' }).click();
    await expect(group(page, /^Technik/).locator('li[data-article-id]')).toHaveCount(2);
  });

  test('an article with two tags is listed in both groups; one copy expands, changes show in both', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    const state = await mockReader(page, [article(1, { title: 'Beides' }), article(2, { title: 'Ohne Tag' })]);
    state.attached[uuid(1)] = [uuid(201), uuid(202)];
    await page.goto('/');
    await groupBy(page, 'Schlagwort');
    await expect(page.getByRole('heading', { level: 3 })).toHaveText([/Kubernetes/, /Sicherheit/, /Ohne Schlagwörter/]);
    const kubernetes = group(page, /^Kubernetes/);
    const security = group(page, /^Sicherheit/);
    await kubernetes.getByRole('button', { name: /Beides/ }).click();
    await expect(kubernetes.getByRole('button', { name: /Beides/ })).toHaveAttribute('aria-expanded', 'true');
    await expect(security.getByRole('button', { name: /Beides/ })).toHaveAttribute('aria-expanded', 'false');
    await security.getByRole('button', { name: 'Als gelesen markieren', exact: true }).click();
    await expect(kubernetes.getByRole('button', { name: 'Als gelesen markieren', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('[id]')).toHaveCount(await page.locator('[id]').evaluateAll(nodes => new Set(nodes.map(node => node.id)).size));
  });

  test('score bands group by the chosen score, load more on request and are kept in a saved view', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    // Facts is n % 100 in the mock: twenty articles at 90–99, one at 75 and one at 10. Bands are steps of ten.
    const high20 = Array.from({ length: 20 }, (_, i) => i < 10 ? 90 + i : 190 + i - 10);
    const state = await mockReader(page, high20.map(n => article(n, { title: `Hoch ${n}` })).concat([article(75, { title: 'Gut' }), article(10, { title: 'Niedrig' })]));
    await page.goto('/');
    await groupBy(page, 'Bewertung: Facts');
    await expect(page.getByRole('heading', { level: 3 })).toHaveText([/^90–100\s*,?\s*20/, /^70–79\s*,?\s*1/, /^10–19\s*,?\s*1/]);
    // A grouping the list does not have shows as a filter chip; removing it ungroups.
    await expect(page.getByRole('list', { name: 'Aktive Filter' })).toContainText('Gruppierung: Bewertung Facts');
    const high = group(page, /^90–100/);
    await expect(high.locator('li[data-article-id]')).toHaveCount(15);
    await high.getByRole('button', { name: 'Weitere laden (5)' }).click();
    await expect(high.locator('li[data-article-id]')).toHaveCount(20);
    await expect(high.getByRole('button', { name: /Weitere laden/ })).toHaveCount(0);
    await page.getByRole('button', { name: /^Filter( \d+)?$/ }).click();
    await page.getByRole('textbox', { name: 'Name der neuen Ansicht' }).fill('Nach Facts');
    await page.getByRole('button', { name: 'Als neue Ansicht speichern', exact: true }).click();
    await expect(page.getByRole('group', { name: 'Ansichten' }).getByRole('button', { name: 'Nach Facts' })).toBeVisible();
    expect(state.views.at(-1)!.filters).toMatchObject({ group: 'score', groupScoreId: uuid(101) });
  });

  test('groups by day, newest first, and the grouping chip returns to the list without groups', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    const state = await mockReader(page, [article(1, { title: 'Alt', publishedAt: '2026-11-30T10:00:00Z' }), article(2, { title: 'Neu', publishedAt: '2026-12-04T10:00:00Z' }), article(3, { title: 'Auch neu', publishedAt: '2026-12-04T11:00:00Z' })]);
    const groupQueries: URLSearchParams[] = [];
    page.on('request', request => { const url = new URL(request.url()); if (url.pathname === '/api/v1/article-groups') groupQueries.push(url.searchParams); });
    await page.goto('/');
    await groupBy(page, 'Tag');
    await expect(page.getByRole('heading', { level: 3 })).toHaveText([/4\. Dez\. 2026\s*,?\s*2/, /30\. Nov\. 2026\s*,?\s*1/]);
    expect(groupQueries.at(-1)!.get('by')).toBe('day');
    expect(groupQueries.at(-1)!.get('tz')).toBeTruthy();
    const chip = page.getByRole('button', { name: 'Filter entfernen: Gruppierung Tag' });
    await chip.click();
    await expect(page.getByRole('heading', { level: 3 })).toHaveCount(0);
    await expect(page.locator('li[data-article-id]')).toHaveCount(3);
    expect(state.calls.filter(call => call === 'GET /api/v1/article-groups')).toHaveLength(1);
  });
});

test.describe('article actions', () => {
  test('"Kategorie neu berechnen" and "Schlagwörter neu berechnen" are separate; each asks the server once', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    const state = await mockReader(page, articles());
    const bodies: unknown[] = [];
    page.on('request', request => { if (request.method() === 'POST' && request.url().endsWith(`/articles/${uuid(1)}/reclassify`)) bodies.push(request.postDataJSON()); });
    await page.goto('/');
    // The menu sits in the row and works without opening the article.
    const more = row(page, 1).getByRole('button', { name: 'Weitere Aktionen', exact: true });
    await more.click();
    const menu = page.getByRole('menu', { name: 'Weitere Aktionen' });
    // Summary, original, the article vote in one line, a separator, then the recalculations. Editing lives in the chips.
    await expect(menu.getByRole('menuitem')).toHaveText([/Zusammenfassung anfordern/, /Externen Link öffnen/, /Bewertungen neu berechnen/, /Kategorie neu berechnen/, /Schlagwörter neu berechnen/]);
    await expect(menu.getByRole('separator')).toHaveCount(1);
    // Every entry the same way: an icon and its name, no description below.
    for (const item of await menu.getByRole('menuitem').all()) await expect(item.locator('svg')).toHaveCount(1);
    await expect(menu.getByRole('menuitem', { name: 'Bewertungen neu berechnen' })).toHaveText('Bewertungen neu berechnen');
    const up = menu.getByRole('menuitemcheckbox', { name: 'Artikel: gefällt mir', exact: true });
    await expect(up).toBeEnabled();
    // Arrow keys move inside the menu; left and right along the vote line.
    await expect(menu.getByRole('menuitem').first()).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(menu.getByRole('menuitem', { name: 'Externen Link öffnen' })).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(up).toBeFocused();
    await page.keyboard.press('ArrowRight');
    await expect(menu.getByRole('menuitemcheckbox', { name: 'Artikel: gefällt mir nicht' })).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(menu.getByRole('menuitem', { name: 'Bewertungen neu berechnen' })).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(menu.getByRole('menuitem', { name: 'Kategorie neu berechnen' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('status').filter({ hasText: 'Die Kategorie wird neu berechnet, danach die Bewertungen.' })).toBeVisible();
    await expect(rowButton(page, /Erster Artikel/)).toHaveAttribute('aria-expanded', 'false');
    await more.click();
    await menu.getByRole('menuitem', { name: 'Schlagwörter neu berechnen' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Die Schlagwörter werden neu berechnet, danach die Bewertungen.' })).toBeVisible();
    expect(state.calls.filter(call => call === `POST /api/v1/articles/${uuid(1)}/reclassify`)).toHaveLength(2);
    expect(bodies).toEqual([{ scope: 'category' }, { scope: 'tags' }]);
  });


  test('scrolling past an open article brings its actions to the bottom edge', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 700 });
    const state = await mockReader(page, articles());
    state.summaries[uuid(1)] = { status: 'current', text: Array.from({ length: 30 }, (_, i) => `Absatz ${i + 1} mit etwas Text, damit die Zusammenfassung lang wird.`).join('\n\n'), contentRevision: 1, limitation: null, completedAt: '2026-12-05T10:00:00Z' };
    await page.goto('/');
    await rowButton(page, /Erster Artikel/).click();
    const bar = page.getByRole('toolbar', { name: 'Aktionen für den geöffneten Artikel' });
    await expect(page.getByRole('region', { name: 'Zusammenfassung' })).toContainText('Absatz 30');
    await expect(bar).toHaveCount(0);
    await page.getByRole('region', { name: 'Zusammenfassung' }).locator('summary').click();
    await page.mouse.wheel(0, 900);
    await expect(bar).toBeVisible();
    const box = (await bar.boundingBox())!;
    expect(Math.round(box.y + box.height)).toBe(700);
    // Narrow screens: favourite, outbox and bookmark lead the bar's menu, which opens upwards.
    await bar.getByRole('button', { name: 'Weitere Aktionen', exact: true }).click();
    const menu = page.getByRole('menu', { name: 'Weitere Aktionen' });
    const opener = (await bar.getByRole('button', { name: 'Weitere Aktionen', exact: true }).boundingBox())!;
    const placed = (await menu.boundingBox())!;
    expect(placed.y + placed.height).toBeLessThanOrEqual(opener.y);
    await menu.getByRole('menuitemcheckbox', { name: 'Favorit' }).click();
    await expect.poll(() => state.articles[0]!.isFavorite).toBe(true);
    await bar.getByRole('button', { name: 'Weitere Aktionen', exact: true }).click();
    await expect(menu.getByRole('menuitemcheckbox', { name: 'Aus Favoriten entfernen' })).toHaveAttribute('aria-checked', 'true');
    await page.keyboard.press('Escape');
    await bar.getByRole('button', { name: 'Artikel einklappen' }).click();
    await expect(row(page, 1).locator('[aria-controls^="article-panel-"]')).toHaveAttribute('aria-expanded', 'false');
    await expect(bar).toHaveCount(0);
  });
});

test('filters in the URL open the reader filtered; changes follow in the URL, the start view needs none', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const state = await mockReader(page, articles());
  state.attached[uuid(2)] = [uuid(201)];
  const queries = await recordLists(page);
  await page.goto(`/?read=all&tag=${uuid(201)}`);
  await expect(page.locator('li[data-article-id]')).toHaveCount(1);
  expect(Object.fromEntries(queries[0]!)).toMatchObject({ read: 'all', tag: uuid(201) });
  await expect(page.getByRole('list', { name: 'Aktive Filter' })).toContainText('Schlagwort: Kubernetes');
  await page.getByRole('button', { name: 'Filter entfernen: Schlagwort Kubernetes' }).click();
  await expect.poll(() => new URL(page.url()).search).toBe('?read=all');
  await expect(page.getByRole('group', { name: 'Ansichten' }).getByRole('button', { name: 'Alle' })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('group', { name: 'Ansichten' }).getByRole('button', { name: 'Ungelesen' }).click();
  await expect.poll(() => new URL(page.url()).search).toBe('');
});

test('score colours: five levels and their colours from the settings, inverted per score', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const state = await mockReader(page, [article(85, { title: 'Hoher Wert' }), article(10, { title: 'Niedriger Wert' })]);
  await page.goto('/');
  // Facts is n % 100 in the mock.
  const facts = (title: RegExp) => rowButton(page, title).locator('span.ring-1', { hasText: /^Facts:/ });
  const background = (title: RegExp) => facts(title).evaluate(node => getComputedStyle(node).backgroundColor);
  await expect(facts(/Hoher Wert/)).toHaveClass(/score-level-4/);
  await expect(facts(/Niedriger Wert/)).toHaveClass(/score-level-0/);
  const greenBefore = await background(/Hoher Wert/);
  await page.getByRole('button', { name: 'Einstellungen', exact: true }).click();
  await page.getByRole('tab', { name: 'Bewertungen & Zusammenfassung' }).click();
  const colours = page.getByRole('region', { name: 'Farbcodierung' });
  await expect(colours.getByRole('list', { name: 'Vorschau der Stufen' })).toContainText('Grün: ab 80');
  await colours.getByLabel('Hellgrün ab', { exact: true }).fill('90');
  await expect(colours.getByRole('alert')).toContainText('aufsteigen');
  await expect(colours.getByRole('button', { name: 'Farbcodierung speichern' })).toBeDisabled();
  await colours.getByLabel('Grün ab', { exact: true }).fill('95');
  // A colour picker per level; the choice is stored and applied at once.
  await expect(colours.getByLabel('Farbe Grün', { exact: true })).toHaveValue('#00bc7d');
  await colours.getByLabel('Farbe Gelb', { exact: true }).fill('#3355ff');
  await colours.getByRole('button', { name: 'Farbcodierung speichern' }).click();
  await expect(colours.getByRole('status')).toContainText('Farbcodierung gespeichert');
  expect(state.scoreThresholds).toEqual([20, 40, 90, 95]);
  expect(state.scoreColors).toEqual(['#fb2c36', '#ff8904', '#3355ff', '#7ccf00', '#00bc7d']);
  await page.getByRole('button', { name: /Zurück zur Liste/ }).click();
  await expect(facts(/Hoher Wert/)).toHaveClass(/score-level-2/);
  await expect.poll(() => background(/Hoher Wert/)).not.toBe(greenBefore);
  // The colours survive a reload: they come from the settings.
  await page.reload();
  await expect(facts(/Hoher Wert/)).toHaveClass(/score-level-2/);
  await expect.poll(() => page.evaluate(() => document.documentElement.style.getPropertyValue('--score-2'))).toBe('#3355ff');
  // A score where less is better turns the scale around.
  await page.route('**/api/v1/scores', route => route.fulfill({ json: { items: scoreDefinitions.map(score => score.id === uuid(101) ? { ...score, lowerIsBetter: true } : score) } }));
  await page.reload();
  await expect(facts(/Niedriger Wert/)).toHaveClass(/score-level-4/);
  await expect(facts(/Hoher Wert/)).toHaveClass(/score-level-2/);
});

test('one button at the start of the filter chips resets every active filter', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await mockReader(page, articles());
  await page.goto(`/?read=all&kind=article&tag=${uuid(201)},${uuid(202)}&summary=with`);
  const chips = page.getByRole('list', { name: 'Aktive Filter' });
  const reset = page.getByRole('button', { name: 'Alle Filter zurücksetzen' });
  // Kind, two tags and summary (read/unread shows in the letter toggles). The reset comes first and also returns to unread.
  await expect(chips.getByRole('button')).toHaveCount(4);
  expect(await reset.evaluate((node, list) => !!(node.compareDocumentPosition(list!) & Node.DOCUMENT_POSITION_FOLLOWING), await chips.elementHandle())).toBe(true);
  await reset.click();
  await expect(chips).toHaveCount(0);
  await expect(reset).toHaveCount(0);
  await expect.poll(() => new URL(page.url()).search).toBe('');
  await expect(page.getByRole('group', { name: 'Ansichten' }).getByRole('button', { name: 'Ungelesen' })).toHaveAttribute('aria-pressed', 'true');
});

test.describe('recovery, empty states and confirmations', () => {
  test('the error banner can be dismissed', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await mockReader(page, articles());
    await page.route(`**/api/v1/articles/${uuid(1)}`, route => route.request().method() === 'PATCH' ? json(route, { error: { code: 'INTERNAL', message: 'boom', requestId: 'r' } }, 500) : route.fallback());
    await page.goto('/');
    await row(page, 1).getByRole('button', { name: 'Favorit', exact: true }).click();
    const alert = page.getByRole('alert').filter({ hasText: 'Favorit nicht bestätigt' });
    await expect(alert).toBeVisible();
    await alert.getByRole('button', { name: 'Meldung schließen' }).click();
    await expect(alert).toHaveCount(0);
  });

  test('a failed list request offers a retry', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await mockReader(page, articles());
    await page.route('**/api/v1/articles?**', route => json(route, { error: { code: 'INTERNAL', message: 'boom', requestId: 'r' } }, 500), { times: 1 });
    await page.goto('/');
    const alert = page.getByRole('alert');
    await expect(alert).toBeVisible();
    await alert.getByRole('button', { name: 'Erneut versuchen' }).click();
    await expect(page.locator('li[data-article-id]')).toHaveCount(2);
    await expect(alert).toHaveCount(0);
  });

  test('an empty list offers ways out: read articles, the start view, an import', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await mockReader(page, [article(3, { title: 'Dritter Artikel', isRead: true })]);
    const queries = await recordLists(page);
    await page.goto('/');
    const empty = page.getByText('Keine passenden Artikel.').locator('..');
    await expect(empty.getByRole('button', { name: 'Neue Artikel importieren' })).toBeEnabled();
    await expect(empty.getByRole('button', { name: 'Zur Startansicht' })).toHaveCount(0);
    await empty.getByRole('button', { name: 'Auch gelesene zeigen' }).click();
    await expect(page.locator('li[data-article-id]')).toHaveCount(1);
    expect(queries.at(-1)!.get('read')).toBe('all');
    await page.getByRole('group', { name: 'Ansichten' }).getByRole('button', { name: '★ Favoriten' }).click();
    await empty.getByRole('button', { name: 'Zur Startansicht' }).click();
    await expect(page.getByRole('group', { name: 'Ansichten' }).getByRole('button', { name: 'Ungelesen' })).toHaveAttribute('aria-pressed', 'true');
  });

  test('"Fertig" closes the filter panel and returns to the filter button', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await mockReader(page, articles());
    await page.goto('/');
    const toggle = page.getByRole('button', { name: /^Filter( \d+)?$/ });
    await toggle.click();
    await page.locator('#filter-panel').getByRole('button', { name: 'Fertig' }).click();
    await expect(page.locator('#filter-panel')).toHaveCount(0);
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(toggle).toBeFocused();
  });

  test('Escape cancels a confirmation: nothing is deleted and the focus returns', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    const state = await mockReader(page, articles());
    await page.goto('/');
    await page.getByRole('button', { name: 'Ansicht bearbeiten' }).click();
    const remove = page.locator('#filter-panel').getByRole('button', { name: 'Ansicht löschen' });
    await remove.click();
    const dialog = page.getByRole('alertdialog', { name: 'Ansicht löschen?' });
    await expect(dialog.getByRole('button', { name: 'Abbrechen' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(remove).toBeFocused();
    expect(state.calls.filter(call => call.startsWith('DELETE'))).toEqual([]);
  });
});
