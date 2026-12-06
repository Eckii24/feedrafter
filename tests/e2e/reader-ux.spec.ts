import { expect, test, type Page, type Route } from '@playwright/test';
import { article, mockReader, uuid } from '../helpers/reader-mock';

const row = (page: Page, n: number) => page.locator(`li[data-article-id="${uuid(n)}"]`);
const rowButton = (page: Page, title: RegExp) => page.getByRole('button', { name: title });
const json = (route: Route, body: unknown, status = 200) => route.fulfill({ status, json: body });
const articles = () => [article(1, { title: 'Erster Artikel' }), article(2, { title: 'Zweiter Artikel', isFavorite: true }), article(3, { title: 'Dritter Artikel', isRead: true, isFavorite: true })];
/** Query strings of every list request, in order. */
async function recordLists(page: Page) {
  const queries: URLSearchParams[] = [];
  await page.route('**/api/v1/articles?**', route => { queries.push(new URL(route.request().url()).searchParams); return route.fallback(); });
  return queries;
}

test.describe('row actions', () => {
  test('icon buttons carry names, tooltips, state and the article as description', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await mockReader(page, [article(1, { title: 'Erster Artikel', mailState: 'selected' }), article(2, { title: 'Zweiter Artikel', isFavorite: true, mailState: 'sent' })]);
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
    const mail = first.getByRole('button', { name: 'Für Mail', exact: true });
    await expect(mail).toHaveAttribute('aria-pressed', 'true');
    await expect(mail).toHaveClass(/bg-brand-700/);
    await expect(first.getByRole('link', { name: 'Original öffnen: Erster Artikel' })).toHaveAttribute('href', 'https://example.com/artikel-1');
    await expect(first.getByRole('link', { name: /Original öffnen/ })).toHaveAttribute('rel', 'noopener noreferrer');
    // A sent article keeps a non-interactive marker and no mail button; its star is filled.
    const second = row(page, 2);
    await expect(second.getByTitle('Versendet', { exact: true })).toBeVisible();
    await expect(second.getByRole('button', { name: 'Für Mail' })).toHaveCount(0);
    await expect(second.getByRole('button', { name: 'Favorit', exact: true })).toHaveAttribute('aria-pressed', 'true');
    // Tab order inside a row: title, read, favorite, mail, original.
    await rowButton(page, /Erster Artikel/).focus();
    for (const name of ['Als gelesen markieren', 'Favorit', 'Für Mail', 'Original öffnen: Erster Artikel']) {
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
  await page.getByRole('button', { name: /^Filter/ }).click();
  const feedback = page.getByRole('combobox', { name: 'Eigenes Feedback' });
  await feedback.selectOption('with');
  await expect(row(page, 3)).toHaveCount(0);
  await expect(row(page, 1)).toBeVisible();
  await feedback.selectOption('without');
  await expect(row(page, 1)).toHaveCount(0);
  await expect(row(page, 3)).toBeVisible();
  await page.getByRole('button', { name: 'Quellenfilter entfernen: Quelle Eins' }).click();
  await feedback.selectOption('');
  await expect(row(page, 2)).toBeVisible();
});

test.describe('favorites filter', () => {
  test('the fourth status segment lists every favorite, read or not', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await mockReader(page, articles());
    const queries = await recordLists(page);
    await page.goto('/');
    await expect(row(page, 1)).toBeVisible();
    await expect(row(page, 3)).toHaveCount(0);
    const status = page.getByRole('group', { name: 'Status' });
    await expect(status.getByRole('button')).toHaveText(['Ungelesen', 'Alle', 'Gelesen', '★ Favoriten']);
    await status.getByRole('button', { name: '★ Favoriten' }).click();
    await expect(status.getByRole('button', { name: '★ Favoriten' })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('li[data-article-id]')).toHaveCount(2);
    await expect(row(page, 2)).toBeVisible();
    await expect(row(page, 3)).toBeVisible();
    const last = queries.at(-1)!;
    expect(last.get('read')).toBe('all');
    expect(last.get('favorite')).toBe('true');
    await status.getByRole('button', { name: 'Alle' }).click();
    await expect(page.locator('li[data-article-id]')).toHaveCount(3);
    expect(queries.at(-1)!.has('favorite')).toBe(false);
  });
});

test.describe('reader defaults', () => {
  test('saved defaults are the starting filters and the first list request already uses them', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    const state = await mockReader(page, articles());
    state.readerSettings = { read: 'favorites', sort: 'score', scoreId: uuid(102), direction: 'asc' };
    // The settings answer is slow; the list must wait for it.
    await page.route('**/api/v1/settings/reader', async route => { await new Promise(resolve => setTimeout(resolve, 400)); await route.fallback(); });
    const queries = await recordLists(page);
    await page.goto('/');
    await expect(page.getByRole('group', { name: 'Status' }).getByRole('button', { name: '★ Favoriten' })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByRole('combobox', { name: 'Sortierung' })).toHaveValue(`score:${uuid(102)}`);
    await page.getByRole('button', { name: /^Filter/ }).click();
    await expect(page.getByRole('combobox', { name: 'Richtung' })).toHaveValue('asc');
    await expect(page.locator('li[data-article-id]')).toHaveCount(2);
    expect(state.calls.indexOf('GET /api/v1/settings/reader')).toBeGreaterThanOrEqual(0);
    expect(state.calls.indexOf('GET /api/v1/settings/reader')).toBeLessThan(state.calls.indexOf('GET /api/v1/articles'));
    expect(queries).toHaveLength(1);
    expect(Object.fromEntries(queries[0]!)).toMatchObject({ read: 'all', favorite: 'true', sort: 'score', scoreId: uuid(102), direction: 'asc' });
  });

  test('plain defaults keep the unread list; a failed settings request falls back to the built-in filters', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await mockReader(page, articles());
    await page.route('**/api/v1/settings/reader', route => json(route, { error: { code: 'INTERNAL', message: 'boom', requestId: 'r' } }, 500));
    const queries = await recordLists(page);
    await page.goto('/');
    await expect(page.locator('li[data-article-id]')).toHaveCount(2);
    await expect(row(page, 3)).toHaveCount(0);
    await expect(page.getByRole('group', { name: 'Status' }).getByRole('button', { name: 'Ungelesen' })).toHaveAttribute('aria-pressed', 'true');
    expect(queries).toHaveLength(1);
    expect(Object.fromEntries(queries[0]!)).toMatchObject({ read: 'unread', sort: 'date', direction: 'desc' });
    expect(queries[0]!.has('favorite')).toBe(false);
  });

  test('a default sort by a score that is not active falls back to date with the notice', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    const state = await mockReader(page, articles());
    state.readerSettings = { read: 'unread', sort: 'score', scoreId: uuid(999), direction: 'desc' };
    await page.goto('/');
    await expect(page.getByRole('combobox', { name: 'Sortierung' })).toHaveValue('date');
    await expect(page.getByText('Die gewählte Bewertung ist nicht mehr aktiv. Sortiert nach Datum.')).toBeVisible();
  });

  test('a filter changed before the defaults arrive is kept', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    const state = await mockReader(page, articles());
    state.readerSettings = { read: 'read', sort: 'title', scoreId: null, direction: 'asc' };
    let release: () => void = () => {};
    const gate = new Promise<void>(resolve => { release = resolve; });
    await page.route('**/api/v1/settings/reader', async route => { await gate; await route.fallback(); });
    const queries = await recordLists(page);
    await page.goto('/');
    await page.getByRole('group', { name: 'Status' }).getByRole('button', { name: 'Alle' }).click();
    release();
    await expect(page.locator('li[data-article-id]')).toHaveCount(3);
    expect(queries.map(query => query.get('read'))).toEqual(['all']);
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
    await summary.getByRole('button', { name: 'Zusammenfassung', exact: true }).click();
    await expect(summary.getByRole('heading', { name: 'Hauptpunkte', level: 5 })).toBeVisible();
    await expect(summary.locator('strong').first()).toHaveText('TL;DR:');
    await expect(summary.locator('em')).toHaveText('klar');
    await expect(summary.locator('code')).toHaveText('code');
    // Nesting follows the indentation: ul > li > ul > li > ul > li.
    const outer = summary.locator('ul').first();
    await expect(outer.locator(':scope > li')).toHaveCount(2);
    await expect(outer.locator(':scope > li').first().locator(':scope > ul > li')).toHaveText([/Detail eins/, /Detail zwei/]);
    await expect(outer.locator(':scope > li > ul > li > ul > li')).toHaveText('Tiefe Ebene');
    await expect(summary.locator('ol > li')).toHaveText(['Schritt A', 'Schritt B']);
    // Bullets and indentation are visible: the reset removes them, so they are styled explicitly.
    await expect(outer).toHaveCSS('list-style-type', 'disc');
    await expect(outer.locator(':scope > li > ul').first()).toHaveCSS('list-style-type', 'circle');
    await expect(outer.locator(':scope > li > ul > li > ul')).toHaveCSS('list-style-type', 'square');
    await expect(summary.locator('ol')).toHaveCSS('list-style-type', 'decimal');
    const paddings = await Promise.all([outer, outer.locator(':scope > li > ul').first()].map(list => list.evaluate(element => parseFloat(getComputedStyle(element).paddingLeft))));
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
    await region.getByRole('button', { name: 'Zusammenfassung', exact: true }).click();
    const summary = region.locator('div.space-y-2.break-words');
    await expect(summary.locator('p')).toHaveCount(2);
    await expect(summary.locator('p').first().locator('br')).toHaveCount(1);
    await expect(summary.locator('p').nth(1)).toHaveText('Neuer Absatz mit 5 * 3 * 2 und snake_case_name');
    expect(await summary.locator('li, strong, em').count()).toBe(0);
  });
});

test.describe('list actions bar', () => {
  const paged = (page: Page, items: ReturnType<typeof articles>) => page.route('**/api/v1/articles?**', route => {
    const next = new URL(route.request().url()).searchParams.get('cursor') ? null : 'c2';
    return json(route, { items, nextCursor: next });
  });

  test('pagination and mark-page-read live in the bottom bar and the list header has neither', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    const state = await mockReader(page, articles());
    await paged(page, articles());
    await page.goto('/');
    const bar = page.getByRole('region', { name: 'Listenaktionen' });
    await expect(bar).toHaveCSS('position', 'fixed');
    await expect(bar.getByRole('navigation', { name: 'Seiten' })).toContainText('Seite 1');
    await expect(bar.getByRole('button', { name: '← Zurück' })).toBeDisabled();
    await expect(page.getByRole('region', { name: 'Listenaktionen' }).getByRole('button', { name: 'Seite als gelesen markieren (2)' })).toBeEnabled();
    await expect(page.locator('section[aria-labelledby="list-heading"]').getByRole('button', { name: /Seite als gelesen|Weiter|Zurück/ })).toHaveCount(0);
    await bar.getByRole('button', { name: 'Weiter →' }).click();
    await expect(bar.getByRole('navigation', { name: 'Seiten' })).toContainText('Seite 2');
    await expect(bar.getByRole('button', { name: 'Weiter →' })).toBeDisabled();
    await bar.getByRole('button', { name: '← Zurück' }).click();
    await expect(bar.getByRole('navigation', { name: 'Seiten' })).toContainText('Seite 1');
    const markAsRead = bar.getByRole('button', { name: 'Seite als gelesen markieren (2)' });
    let confirmation = '';
    page.once('dialog', async dialog => { confirmation = dialog.message(); await dialog.dismiss(); });
    await markAsRead.click();
    expect(confirmation).toBe('2 ungelesene Artikel auf dieser Seite als gelesen markieren?\n\nAndere Seiten und FreshRSS bleiben unverändert.');
    expect(state.calls).not.toContain('POST /api/v1/articles/read-state');
    await expect(markAsRead).toBeEnabled();
    page.once('dialog', dialog => void dialog.accept());
    await markAsRead.click();
    await expect(page.getByRole('status').filter({ hasText: '2 Artikel als gelesen markiert.' })).toBeVisible();
    await expect(bar.getByRole('button', { name: 'Seite als gelesen markieren' })).toBeDisabled();
    expect(state.calls.filter(call => call === 'POST /api/v1/articles/read-state')).toHaveLength(1);
  });

  for (const width of [320, 390]) {
    test(`${width}px: the bar stays one row, does not cover the last row and fits the screen`, async ({ page }) => {
      await page.setViewportSize({ width, height: 700 });
      await mockReader(page, articles());
      await paged(page, articles());
      await page.goto('/');
      const bar = page.getByRole('region', { name: 'Listenaktionen' });
      await expect(bar.getByRole('button', { name: 'Weiter →' })).toBeEnabled();
      const box = (await bar.boundingBox())!;
      expect(box.height).toBeLessThanOrEqual(80);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      for (const name of ['← Zurück', 'Weiter →', 'Seite als gelesen markieren (2)']) {
        const target = (await bar.getByRole('button', { name }).boundingBox())!;
        expect(target.height).toBeGreaterThanOrEqual(44);
        expect(target.width).toBeGreaterThanOrEqual(44);
        expect(target.x + target.width).toBeLessThanOrEqual(width);
      }
      await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
      const last = (await page.locator('li[data-article-id]').last().boundingBox())!;
      expect(last.y + last.height).toBeLessThanOrEqual(box.y + 1);
    });
  }
});
