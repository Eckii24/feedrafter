import { expect, test, type Page } from '@playwright/test';
import { article, fallbackCategory, mockReader, uuid } from '../helpers/reader-mock';

const kubernetes = uuid(201);
const source = uuid(401);
const technik = uuid(301);
const row = (page: Page, n: number) => page.locator(`li[data-article-id="${uuid(n)}"]`);
const chips = (page: Page) => page.getByRole('region', { name: 'Stimmen und Präferenzen' });
const panel = (page: Page, noun: string, label: string) => chips(page).getByRole('group', { name: `Aktionen für ${noun} ${label}` });
const chip = (page: Page, noun: string, label: string) => chips(page).getByRole('button', { name: new RegExp(`^${noun}: ${label}[ ,]`) });
const articles = () => [article(1, { title: 'Erster Artikel' }), article(2, { title: 'Zweiter Artikel' })];
/** Writes sent to the feedback endpoints, in order. */
const writes = (calls: string[]) => calls.filter(call => /^(POST|DELETE) .*\/feedback/.test(call));

async function openFirst(page: Page, width = 1280) {
  await page.setViewportSize({ width, height: 900 });
  await page.goto('/');
  await page.getByRole('button', { name: /Erster Artikel/ }).click();
  await expect(chips(page).getByRole('button').first()).toBeVisible();
}

test('chips show this article\'s vote and the target\'s preference, spelled out in their accessible name', async ({ page }) => {
  const state = await mockReader(page, articles());
  state.attached[uuid(1)] = [kubernetes];
  state.offsets[kubernetes] = 0.8;
  state.votes.push(
    { articleId: uuid(1), type: 'tag', targetId: kubernetes, value: 1, votedAt: new Date().toISOString() },
    // Another tag below average: Kubernetes ranks as the most liked tag (+1), Sicherheit as the least liked.
    { articleId: uuid(2), type: 'tag', targetId: uuid(202), value: -1, votedAt: new Date().toISOString() },
    { articleId: uuid(1), type: 'source', targetId: source, value: -1, votedAt: new Date().toISOString() },
    { articleId: uuid(1), type: 'category', targetId: technik, value: 0, votedAt: new Date().toISOString() },
  );
  await openFirst(page);
  const tag = chip(page, 'Schlagwort', 'Kubernetes');
  await expect(tag).toHaveAccessibleName('Schlagwort: Kubernetes, Stimme: mehr davon, Präferenz +1,00, 1 Signal');
  await expect(tag).toContainText('▲');
  await expect(tag).toContainText('+1,00');
  const quelle = chip(page, 'Quelle', 'Quelle Eins');
  // The only source with evidence is the average.
  await expect(quelle).toHaveAccessibleName('Quelle: Quelle Eins, Stimme: weniger davon, Präferenz 0,00, 1 Signal');
  await expect(quelle).toContainText('▼');
  await expect(quelle.locator('img')).toHaveAttribute('src', `/api/v1/sources/${source}/icon`);
  // A legacy neutral vote shows no marker.
  const kategorie = chip(page, 'Kategorie', 'Technik');
  await expect(kategorie).toHaveAccessibleName('Kategorie: Technik, keine Stimme, Präferenz 0,00, 1 Signal');
  await expect(kategorie).not.toContainText(/[▲▼]/);
  await expect(page.getByRole('region', { name: 'Zusammenfassung' })).toBeVisible();
  // The old picker is gone.
  await expect(page.getByRole('region', { name: 'Feedback' })).toHaveCount(0);
});

test('one click saves a vote; switching and toggling off follow, and the row badge updates in place', async ({ page }) => {
  const state = await mockReader(page, articles());
  state.attached[uuid(1)] = [kubernetes];
  const bodies: unknown[] = [];
  page.on('request', request => { if (request.method() === 'POST' && request.url().endsWith('/feedback')) bodies.push(request.postDataJSON()); });
  await openFirst(page);
  const feedbackBadge = row(page, 1).getByRole('button', { name: 'Nach Feedback filtern' });
  await expect(feedbackBadge).toHaveCount(0);

  const tag = chip(page, 'Schlagwort', 'Kubernetes');
  await expect(tag).toHaveAttribute('aria-expanded', 'false');
  await tag.click();
  await expect(tag).toHaveAttribute('aria-expanded', 'true');
  const actions = panel(page, 'Schlagwort', 'Kubernetes');
  await expect(tag).toHaveAttribute('aria-controls', (await actions.getAttribute('id'))!);
  const up = actions.getByRole('button', { name: '👍 Mehr davon' });
  const down = actions.getByRole('button', { name: '👎 Weniger davon' });
  await expect(up).toBeFocused();
  await expect(up).toHaveAttribute('aria-pressed', 'false');
  await expect(down).toHaveAttribute('aria-pressed', 'false');
  await expect(actions.getByRole('button', { name: 'Stimme entfernen' })).toHaveCount(0);

  await up.click();
  await expect(tag).toHaveAccessibleName('Schlagwort: Kubernetes, Stimme: mehr davon, Präferenz 0,00, 1 Signal');
  await expect(tag).toContainText('▲');
  await expect(up).toHaveAttribute('aria-pressed', 'true');
  await expect(chips(page).getByRole('status')).toHaveText('Gespeichert: Mehr davon für Schlagwort „Kubernetes“.');
  await expect(feedbackBadge).toBeVisible();
  expect(bodies).toEqual([{ value: 1, targets: [{ type: 'tag', id: kubernetes }] }]);
  expect(writes(state.calls)).toEqual([`POST /api/v1/articles/${uuid(1)}/feedback`]);

  await down.click();
  await expect(tag).toHaveAccessibleName('Schlagwort: Kubernetes, Stimme: weniger davon, Präferenz 0,00, 1 Signal');
  await expect(tag).toContainText('▼');
  await expect(down).toHaveAttribute('aria-pressed', 'true');
  await expect(up).toHaveAttribute('aria-pressed', 'false');
  expect(bodies.at(-1)).toEqual({ value: -1, targets: [{ type: 'tag', id: kubernetes }] });

  // Pressing the active direction removes the vote: one DELETE, then the badge disappears.
  await down.click();
  await expect(tag).toHaveAccessibleName('Schlagwort: Kubernetes, keine Stimme, Präferenz 0,00, 0 Signale');
  await expect(down).toHaveAttribute('aria-pressed', 'false');
  await expect(feedbackBadge).toHaveCount(0);
  await expect(chips(page).getByRole('status')).toHaveText('Stimme für Schlagwort „Kubernetes“ entfernt.');
  expect(writes(state.calls)).toEqual([`POST /api/v1/articles/${uuid(1)}/feedback`, `POST /api/v1/articles/${uuid(1)}/feedback`, `DELETE /api/v1/articles/${uuid(1)}/feedback/tags/${kubernetes}`]);

  // "Stimme entfernen" is the explicit way to the same request.
  await up.click();
  await expect(feedbackBadge).toBeVisible();
  await actions.getByRole('button', { name: 'Stimme entfernen' }).click();
  await expect(tag).toHaveAccessibleName('Schlagwort: Kubernetes, keine Stimme, Präferenz 0,00, 0 Signale');
  await expect(feedbackBadge).toHaveCount(0);
  expect(writes(state.calls).at(-1)).toBe(`DELETE /api/v1/articles/${uuid(1)}/feedback/tags/${kubernetes}`);
  await expect(actions.getByRole('button', { name: 'Stimme entfernen' })).toHaveCount(0);
});

test('source and category votes use their own targets; signals add up across articles', async ({ page }) => {
  const state = await mockReader(page, articles());
  const bodies: unknown[] = [];
  page.on('request', request => { if (request.method() === 'POST' && request.url().endsWith('/feedback')) bodies.push(request.postDataJSON()); });
  state.votes.push({ articleId: uuid(2), type: 'source', targetId: source, value: 1, votedAt: new Date().toISOString() });
  await openFirst(page);
  await expect(chip(page, 'Quelle', 'Quelle Eins')).toHaveAccessibleName('Quelle: Quelle Eins, keine Stimme, Präferenz 0,00, 1 Signal');
  await chip(page, 'Quelle', 'Quelle Eins').click();
  await panel(page, 'Quelle', 'Quelle Eins').getByRole('button', { name: '👍 Mehr davon' }).click();
  await expect(chip(page, 'Quelle', 'Quelle Eins')).toHaveAccessibleName('Quelle: Quelle Eins, Stimme: mehr davon, Präferenz 0,00, 2 Signale');
  await chip(page, 'Kategorie', 'Technik').click();
  await panel(page, 'Kategorie', 'Technik').getByRole('button', { name: '👎 Weniger davon' }).click();
  await expect(chip(page, 'Kategorie', 'Technik')).toHaveAccessibleName('Kategorie: Technik, Stimme: weniger davon, Präferenz 0,00, 1 Signal');
  expect(bodies).toEqual([{ value: 1, targets: [{ type: 'source', id: source }] }, { value: -1, targets: [{ type: 'category', id: technik }] }]);
});

test('the article thumbs-up/down toggles, applies to all chips without their own vote and counts as feedback', async ({ page }) => {
  const state = await mockReader(page, articles());
  state.attached[uuid(1)] = [kubernetes];
  // A second, unvoted source article keeps the comparison: the article vote then lifts this article's targets.
  state.votes.push({ articleId: uuid(2), type: 'category', targetId: technik, value: -1, votedAt: new Date().toISOString() });
  const bodies: { method: string; body: unknown }[] = [];
  page.on('request', request => { if (request.url().endsWith('/vote')) bodies.push({ method: request.method(), body: request.postDataJSON() }); });
  await openFirst(page);
  const feedbackBadge = row(page, 1).getByRole('button', { name: 'Nach Feedback filtern' });
  const group = chips(page).getByRole('group', { name: 'Artikel bewerten' });
  const up = group.getByRole('button', { name: 'Artikel: gefällt mir', exact: true });
  const down = group.getByRole('button', { name: 'Artikel: gefällt mir nicht' });
  await expect(up).toHaveAttribute('aria-pressed', 'false');
  await expect(down).toHaveAttribute('aria-pressed', 'false');

  await up.click();
  await expect(up).toHaveAttribute('aria-pressed', 'true');
  await expect(chips(page).getByRole('status')).toHaveText('Gespeichert: Artikel gefällt.');
  await expect(feedbackBadge).toBeVisible();
  // The chips are read again: the tag and source gain a signal, the category ranks above its other (negative) vote.
  await expect(chip(page, 'Schlagwort', 'Kubernetes')).toHaveAccessibleName('Schlagwort: Kubernetes, keine Stimme, Präferenz 0,00, 1 Signal');
  await expect(chip(page, 'Kategorie', 'Technik')).toHaveAccessibleName(/keine Stimme, Präferenz (0,00|[+−][01],\d\d), 2 Signale$/);

  await down.click();
  await expect(down).toHaveAttribute('aria-pressed', 'true');
  await expect(up).toHaveAttribute('aria-pressed', 'false');
  // Pressing the active one again removes the vote.
  await down.click();
  await expect(down).toHaveAttribute('aria-pressed', 'false');
  await expect(chips(page).getByRole('status')).toHaveText('Artikel-Stimme entfernt.');
  await expect(feedbackBadge).toHaveCount(0);
  await expect(chip(page, 'Schlagwort', 'Kubernetes')).toHaveAccessibleName('Schlagwort: Kubernetes, keine Stimme, Präferenz 0,00, 0 Signale');
  expect(bodies).toEqual([{ method: 'PUT', body: { value: 1 } }, { method: 'PUT', body: { value: -1 } }, { method: 'DELETE', body: {} }]);
  expect(state.articleVotes).toEqual({});
});

test('one panel at a time; Escape and an outside click close it and the focus returns to the chip', async ({ page }) => {
  await mockReader(page, articles());
  await openFirst(page);
  const quelle = chip(page, 'Quelle', 'Quelle Eins');
  const kategorie = chip(page, 'Kategorie', 'Technik');
  await quelle.click();
  await expect(panel(page, 'Quelle', 'Quelle Eins')).toBeVisible();
  await kategorie.click();
  await expect(panel(page, 'Quelle', 'Quelle Eins')).toHaveCount(0);
  await expect(quelle).toHaveAttribute('aria-expanded', 'false');
  await expect(kategorie).toHaveAttribute('aria-expanded', 'true');
  await expect(chips(page).getByRole('group', { name: /^Aktionen für/ })).toHaveCount(1);

  await page.keyboard.press('Escape');
  await expect(panel(page, 'Kategorie', 'Technik')).toHaveCount(0);
  await expect(kategorie).toBeFocused();
  await expect(kategorie).toHaveAttribute('aria-expanded', 'false');

  // Keyboard: Enter opens and moves into the panel, Escape returns.
  await page.keyboard.press('Enter');
  await expect(panel(page, 'Kategorie', 'Technik').getByRole('button', { name: '👍 Mehr davon' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(kategorie).toBeFocused();

  await kategorie.click();
  await expect(panel(page, 'Kategorie', 'Technik')).toBeVisible();
  await page.getByRole('heading', { name: 'Artikel', exact: true }).click();
  await expect(panel(page, 'Kategorie', 'Technik')).toHaveCount(0);
  await expect(kategorie).toHaveAttribute('aria-expanded', 'false');
  // A click on the chip toggles it closed again.
  await kategorie.click();
  await kategorie.click();
  await expect(panel(page, 'Kategorie', 'Technik')).toHaveCount(0);
});

test('an outside click closes the panel and still reaches a control that moves up when it closes', async ({ page }) => {
  await mockReader(page, articles());
  await openFirst(page);
  await chip(page, 'Kategorie', 'Technik').click();
  await expect(panel(page, 'Kategorie', 'Technik')).toBeVisible();
  // The control sits below the panel: one click must both close the panel and press it.
  const raw = page.locator('summary', { hasText: /^Text$/ });
  await raw.click();
  await expect(panel(page, 'Kategorie', 'Technik')).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Text', exact: true })).toBeVisible();
});

test('"Liste nach … filtern" applies and removes the source, category and tag filter through the list callback', async ({ page }) => {
  const state = await mockReader(page, articles());
  state.attached[uuid(1)] = [kubernetes];
  const queries: URLSearchParams[] = [];
  await page.route('**/api/v1/articles?**', route => { queries.push(new URL(route.request().url()).searchParams); return route.fallback(); });
  await openFirst(page);

  await chip(page, 'Schlagwort', 'Kubernetes').click();
  await panel(page, 'Schlagwort', 'Kubernetes').getByRole('button', { name: 'Liste nach Schlagwort filtern' }).click();
  await expect.poll(() => queries.at(-1)?.get('tag')).toBe(kubernetes);
  // Only the first article carries the tag: it stays open, the panel is closed and the chip has the focus.
  await expect(row(page, 2)).toHaveCount(0);
  await expect(panel(page, 'Schlagwort', 'Kubernetes')).toHaveCount(0);
  await expect(chip(page, 'Schlagwort', 'Kubernetes')).toBeFocused();

  await chip(page, 'Schlagwort', 'Kubernetes').click();
  const apply = panel(page, 'Schlagwort', 'Kubernetes').getByRole('button', { name: 'Liste nach Schlagwort filtern' });
  await expect(apply).toHaveAttribute('aria-pressed', 'true');
  await apply.click();
  await expect.poll(() => queries.at(-1)?.get('tag')).toBeNull();
  await expect(row(page, 2)).toBeVisible();

  await chip(page, 'Kategorie', 'Technik').click();
  await panel(page, 'Kategorie', 'Technik').getByRole('button', { name: 'Liste nach Kategorie filtern' }).click();
  await expect.poll(() => queries.at(-1)?.get('category')).toBe(technik);
  await chip(page, 'Quelle', 'Quelle Eins').click();
  await panel(page, 'Quelle', 'Quelle Eins').getByRole('button', { name: 'Liste nach Quelle filtern' }).click();
  await expect.poll(() => queries.at(-1)?.get('source')).toBe(source);
  expect(queries.at(-1)!.get('category')).toBe(technik);
  expect(writes(state.calls)).toEqual([]);
});

test('a detached tag with a vote is a muted chip that only offers removal', async ({ page }) => {
  const state = await mockReader(page, [article(1, { title: 'Erster Artikel', hasFeedback: true }), article(2, { title: 'Zweiter Artikel' })]);
  state.votes.push({ articleId: uuid(1), type: 'tag', targetId: uuid(202), value: 1, votedAt: new Date().toISOString() });
  await openFirst(page);
  const feedbackBadge = row(page, 1).getByRole('button', { name: 'Nach Feedback filtern' });
  await expect(feedbackBadge).toBeVisible();
  const detached = chip(page, 'Schlagwort', 'Sicherheit \\(entfernt\\)');
  await expect(detached).toHaveAccessibleName('Schlagwort: Sicherheit (entfernt), Stimme: mehr davon, Präferenz 0,00, 1 Signal');
  await expect(detached).toContainText('(entfernt)');
  await detached.click();
  const actions = panel(page, 'Schlagwort', 'Sicherheit');
  await expect(actions.getByRole('button')).toHaveText(['Stimme entfernen']);
  await actions.getByRole('button', { name: 'Stimme entfernen' }).click();
  await expect(detached).toHaveCount(0);
  await expect(actions).toHaveCount(0);
  await expect(chips(page)).toBeFocused();
  await expect(chips(page).getByRole('status')).toHaveText('Stimme für Schlagwort „Sicherheit“ entfernt.');
  await expect(feedbackBadge).toHaveCount(0);
  expect(state.votes).toEqual([]);
  expect(writes(state.calls)).toEqual([`DELETE /api/v1/articles/${uuid(1)}/feedback/tags/${uuid(202)}`]);
});

test('the fallback category shows no vote and offers only the list filter', async ({ page }) => {
  await mockReader(page, [article(1, { title: 'Erster Artikel', category: fallbackCategory })]);
  await openFirst(page);
  const fallback = chip(page, 'Kategorie', 'Nicht zugeordnet');
  await expect(fallback).toHaveAccessibleName('Kategorie: Nicht zugeordnet, Auffangkategorie, nicht bewertbar');
  await fallback.click();
  await expect(panel(page, 'Kategorie', 'Nicht zugeordnet').getByRole('button')).toHaveText(['Liste nach Kategorie filtern']);
});

test('offline the chips are read-only with a short note; they return online', async ({ page, context }) => {
  const state = await mockReader(page, articles());
  state.attached[uuid(1)] = [kubernetes];
  state.votes.push({ articleId: uuid(1), type: 'tag', targetId: kubernetes, value: 1, votedAt: new Date().toISOString() });
  await openFirst(page);
  await chip(page, 'Schlagwort', 'Kubernetes').click();
  await expect(panel(page, 'Schlagwort', 'Kubernetes')).toBeVisible();
  await context.setOffline(true);
  await expect(chips(page).getByRole('status').filter({ hasText: 'Stimmen sind nur online möglich.' })).toBeVisible();
  await expect(chips(page).getByRole('button')).toHaveCount(0);
  await expect(chips(page)).toContainText('Schlagwort: Kubernetes, Stimme: mehr davon, Präferenz 0,00, 1 Signal');
  await expect(chips(page)).toContainText('Kubernetes');
  const before = writes(state.calls);
  await context.setOffline(false);
  await expect(chips(page).getByRole('status').filter({ hasText: 'nur online' })).toHaveCount(0);
  await expect(chip(page, 'Schlagwort', 'Kubernetes')).toBeVisible();
  expect(writes(state.calls)).toEqual(before);
});

test('the chip panels change the category, remove a tag and add one through the "+", next to the vote buttons', async ({ page }) => {
  const state = await mockReader(page, articles());
  state.articles[0]!.category = { id: technik, label: 'Technik' };
  state.attached[uuid(1)] = [kubernetes];
  await openFirst(page);
  // Category: the vote buttons and a choice of another category.
  await chip(page, 'Kategorie', 'Technik').click();
  const category = panel(page, 'Kategorie', 'Technik');
  await expect(category.getByRole('button', { name: /Mehr davon/ })).toBeVisible();
  await category.getByRole('combobox', { name: 'Kategorie ändern' }).selectOption({ label: 'Politik' });
  await expect(chip(page, 'Kategorie', 'Politik')).toBeVisible();
  await expect(chip(page, 'Kategorie', 'Technik')).toHaveCount(0);
  await expect(chips(page).getByRole('status')).toHaveText('Kategorie „Politik“ gespeichert.');
  expect(state.calls).toContain(`PATCH /api/v1/articles/${uuid(1)}/category`);
  // Tag: the vote buttons and its removal.
  await chip(page, 'Schlagwort', 'Kubernetes').click();
  const tag = panel(page, 'Schlagwort', 'Kubernetes');
  await expect(tag.getByRole('button', { name: /Weniger davon/ })).toBeVisible();
  await tag.getByRole('button', { name: 'Schlagwort entfernen' }).click();
  await expect(chip(page, 'Schlagwort', 'Kubernetes')).toHaveCount(0);
  await expect(chips(page)).toContainText('Keine Schlagwörter');
  // "+" at the end of the tags: an existing tag, then a new one.
  await chips(page).getByRole('button', { name: 'Schlagwort hinzufügen' }).click();
  const add = chips(page).getByRole('group', { name: 'Schlagwort hinzufügen' });
  await expect(add.getByRole('textbox', { name: 'Schlagwort hinzufügen' })).toBeFocused();
  await add.getByRole('textbox', { name: 'Schlagwort hinzufügen' }).fill('Sicher');
  await add.getByRole('button', { name: 'Sicherheit', exact: true }).click();
  await expect(chip(page, 'Schlagwort', 'Sicherheit')).toBeVisible();
  await add.getByRole('textbox', { name: 'Schlagwort hinzufügen' }).fill('Raumfahrt');
  await add.getByRole('button', { name: '„Raumfahrt“ neu anlegen' }).click();
  await expect(chip(page, 'Schlagwort', 'Raumfahrt')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(add).toHaveCount(0);
  await expect(chips(page).getByRole('button', { name: 'Schlagwort hinzufügen' })).toBeFocused();
});

test('390px: chips and their panel fit the viewport and have 44px targets', async ({ page }) => {
  const state = await mockReader(page, [article(1, { title: 'Erster Artikel mit einem langen Titel, der umbrechen muss', category: { id: uuid(302), label: 'Eine sehr lange Kategorie mit vielen Wörtern darin' } })]);
  state.tags.push({ id: uuid(204), label: 'Ein ausgesprochen langes Schlagwort ohne jede Trennstelle Donaudampfschifffahrtsgesellschaft', archivedAt: null });
  state.categories[1]!.label = 'Eine sehr lange Kategorie mit vielen Wörtern darin';
  state.attached[uuid(1)] = [kubernetes, uuid(202), uuid(204)];
  state.votes.push({ articleId: uuid(1), type: 'tag', targetId: uuid(204), value: -1, votedAt: new Date().toISOString() });
  await openFirst(page, 390);
  const long = chips(page).getByRole('button', { name: /Donaudampfschifffahrtsgesellschaft/ });
  await long.click();
  const actions = chips(page).getByRole('group', { name: /^Aktionen für Schlagwort Ein ausgesprochen/ });
  await expect(actions).toBeVisible();
  expect(await page.evaluate(() => ({ width: document.documentElement.clientWidth, scroll: document.documentElement.scrollWidth }))).toEqual({ width: 390, scroll: 390 });
  for (const target of [...await chips(page).getByRole('button').all()]) expect((await target.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
  const box = await actions.boundingBox();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(390);
  // Review screenshot: a tall viewport keeps the sticky header and bottom bar off the metadata zone.
  await page.setViewportSize({ width: 390, height: 1100 });
  await chips(page).scrollIntoViewIfNeeded();
  await page.screenshot({ path: 'test-results/weights/article-metadata-popover-390.png' });
});

test('1280px: metadata zone with an open panel for review', async ({ page }) => {
  const state = await mockReader(page, articles());
  state.attached[uuid(1)] = [kubernetes, uuid(202)];
  state.offsets[kubernetes] = 0.8;
  state.votes.push(
    { articleId: uuid(1), type: 'tag', targetId: kubernetes, value: 1, votedAt: new Date().toISOString() },
    { articleId: uuid(2), type: 'source', targetId: source, value: -1, votedAt: new Date().toISOString() },
    { articleId: uuid(1), type: 'tag', targetId: uuid(203), value: -1, votedAt: new Date().toISOString() },
  );
  await openFirst(page);
  await chip(page, 'Schlagwort', 'Kubernetes').click();
  await expect(panel(page, 'Schlagwort', 'Kubernetes')).toBeVisible();
  await chips(page).scrollIntoViewIfNeeded();
  await page.screenshot({ path: 'test-results/weights/article-metadata-popover-1280.png' });
});
