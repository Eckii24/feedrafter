import { expect, test, type Page } from '@playwright/test';
import { article, mockReader, uuid, type ReaderMock } from '../helpers/reader-mock';
import { toggleRaw } from '../helpers/reader-ui';

const articles = () => [
  article(1, { title: 'Erster Artikel', mailState: 'not_selected' }),
  article(2, { title: 'Zweiter Artikel', mailState: 'selected', author: 'Autorin' }),
  article(3, { title: 'Video-Beitrag', kind: 'video', category: null }),
  article(4, { title: 'Schon gelesen', isRead: true }),
];
const row = (page: Page, n: number) => page.locator(`li[data-article-id="${uuid(n)}"]`);
const rowButton = (page: Page, title: RegExp) => page.getByRole('button', { name: title });
const count = (state: ReaderMock, call: string) => state.calls.filter(item => item === call).length;
/** Selection mode, every shown article, "Gelesen". */
async function markAllRead(page: Page) {
  await page.getByRole('button', { name: 'Auswählen', exact: true }).click();
  const bar = page.getByRole('region', { name: 'Aktionen für die Auswahl' });
  await bar.getByRole('button', { name: 'Alle auswählen' }).click();
  await bar.getByRole('button', { name: 'Gelesen', exact: true }).click();
}

test.describe('reader screening core paths', () => {
  test('list rows show title, source, category and every score', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await mockReader(page, articles());
    await page.goto('/');
    const first = rowButton(page, /Erster Artikel/);
    await expect(first).toHaveAttribute('aria-expanded', 'false');
    await expect(row(page, 1).getByRole('button', { name: 'Nach Quelle filtern: Quelle Eins', exact: true })).toBeVisible();
    await expect(row(page, 1).getByRole('button', { name: 'Nach Kategorie filtern: Technik', exact: true })).toBeVisible();
    await expect(first).not.toContainText('Technik');
    await expect(first).toContainText('Facts: 1');
    await expect(first).toContainText('Signal: 55');
    await expect(first).not.toContainText('veraltet');
    await expect(rowButton(page, /Zweiter Artikel/)).toContainText('Signal: 55 (veraltet)');
    await expect(first).toContainText('Persönliche Relevanz: fehlgeschlagen');
    await expect(rowButton(page, /Schon gelesen/)).toBeHidden();
    // A video needs no mark of its own: its source (favicon) says it.
    await expect(row(page, 3).getByText('Video', { exact: true })).toHaveCount(0);
  });

  test('read and mail toggles work in the list without opening the article', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    const state = await mockReader(page, articles());
    await page.goto('/');
    const item = row(page, 1);
    const read = item.getByRole('button', { name: 'Als gelesen markieren', exact: true });
    await expect(read).toHaveAttribute('aria-pressed', 'false');
    await read.click();
    await expect(read).toHaveAttribute('aria-pressed', 'true');
    await expect(rowButton(page, /Erster Artikel/)).toHaveCSS('font-weight', '400');
    await item.getByRole('button', { name: 'Für Mail', exact: true }).click();
    await expect(item.getByRole('button', { name: 'Für Mail', exact: true })).toHaveAttribute('aria-pressed', 'true');
    expect(state.calls).toContain(`PATCH /api/v1/articles/${uuid(1)}`);
    expect(state.calls).toContain(`PUT /api/v1/articles/${uuid(1)}/mail-selection`);
  });

  test('mark the visible page as read with one bulk request from the selection mode', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    const state = await mockReader(page, articles());
    await page.goto('/');
    await markAllRead(page);
    await expect(page.getByRole('status').filter({ hasText: '3 Artikel als gelesen markiert.' })).toBeVisible();
    await page.getByRole('button', { name: 'Fertig' }).click();
    expect(state.calls.filter(call => call === 'POST /api/v1/articles/read-state')).toHaveLength(1);
    await expect(row(page, 1).getByRole('button', { name: 'Als gelesen markieren', exact: true })).toHaveAttribute('aria-pressed', 'true');
  });

  test('expanding is inline and only one article is open at a time', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    const state = await mockReader(page, articles());
    await page.goto('/');
    await rowButton(page, /Erster Artikel/).click();
    await expect(rowButton(page, /Erster Artikel/)).toHaveAttribute('aria-expanded', 'true');
    await expect(page.getByRole('region', { name: 'Zusammenfassung' })).toBeVisible();
    // The category chip shows the current assignment; its panel offers the change.
    await expect(page.getByRole('combobox', { name: 'Kategorie ändern' })).toHaveCount(0);
    await page.getByRole('region', { name: 'Stimmen und Präferenzen' }).getByRole('button', { name: /^Kategorie: Technik/ }).click();
    await expect(page.getByRole('combobox', { name: 'Kategorie ändern' })).toHaveValue(uuid(301));
    // Raw text is not requested until the reader opens it.
    expect(state.calls.some(call => call.endsWith('/content'))).toBe(false);
    await toggleRaw(page);
    await expect(page.getByText('Rohtext Zeile eins')).toBeVisible();
    await rowButton(page, /Zweiter Artikel/).click();
    await expect(rowButton(page, /Erster Artikel/)).toHaveAttribute('aria-expanded', 'false');
    await expect(rowButton(page, /Zweiter Artikel/)).toHaveAttribute('aria-expanded', 'true');
    await expect(page.locator('[aria-expanded="true"]')).toHaveCount(1);
  });

  test('tags: remove in the chip panel, add an existing tag and create a new one with "+"', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    const state = await mockReader(page, articles());
    state.attached[uuid(1)] = [uuid(201)];
    await page.goto('/');
    await rowButton(page, /Erster Artikel/).click();
    const chips = page.getByRole('region', { name: 'Stimmen und Präferenzen' });
    const tagChip = (label: string) => chips.getByRole('button', { name: new RegExp(`^Schlagwort: ${label},`) });
    await tagChip('Kubernetes').click();
    await chips.getByRole('button', { name: 'Schlagwort entfernen' }).click();
    await expect(tagChip('Kubernetes')).toHaveCount(0);
    expect(state.calls).toContain(`DELETE /api/v1/articles/${uuid(1)}/tags/${uuid(201)}`);

    await chips.getByRole('button', { name: 'Schlagwort hinzufügen' }).click();
    const add = chips.getByRole('group', { name: 'Schlagwort hinzufügen' });
    await add.getByRole('textbox', { name: 'Schlagwort hinzufügen' }).fill('Sicher');
    await add.getByRole('button', { name: 'Sicherheit', exact: true }).click();
    await expect(tagChip('Sicherheit')).toBeVisible();
    expect(state.calls).toContain(`PUT /api/v1/articles/${uuid(1)}/tags/${uuid(202)}`);

    await add.getByRole('textbox', { name: 'Schlagwort hinzufügen' }).fill('Neues Thema');
    await add.getByRole('button', { name: 'Hinzufügen' }).click();
    await expect(tagChip('Neues Thema')).toBeVisible();
    expect(state.calls).toContain('POST /api/v1/tags');
  });

  test('category change is saved and shown in the row', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    const state = await mockReader(page, articles());
    await page.goto('/');
    await rowButton(page, /Erster Artikel/).click();
    const chips = page.getByRole('region', { name: 'Stimmen und Präferenzen' });
    await chips.getByRole('button', { name: /^Kategorie: Technik,/ }).click();
    await chips.getByRole('combobox', { name: 'Kategorie ändern' }).selectOption(uuid(302));
    await expect(page.getByRole('status').filter({ hasText: 'Kategorie „Politik“ gespeichert.' })).toBeVisible();
    await expect(row(page, 1).getByRole('button', { name: 'Nach Kategorie filtern: Politik', exact: true })).toBeVisible();
    expect(state.calls).toContain(`PATCH /api/v1/articles/${uuid(1)}/category`);
  });

  test('activity indicator, panel and worker-offline state', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    const state = await mockReader(page, articles());
    state.activity.items = [{ taskId: uuid(701), articleId: uuid(1), articleTitle: 'Erster Artikel', action: 'scores', scoreName: 'Facts', state: 'running', errorCode: null, startedAt: new Date().toISOString(), updatedAt: new Date().toISOString() }];
    await page.goto('/');
    const indicator = page.getByRole('button', { name: /Aktivität: 2 aktiv · 12 wartend/ });
    await expect(indicator).toBeVisible();
    await indicator.click();
    const panel = page.getByRole('dialog', { name: 'Aktivität' });
    await expect(panel).toContainText('Erster Artikel');
    await expect(panel).toContainText('Bewertung: Facts · läuft');
    await panel.getByRole('button', { name: 'Schließen' }).click();
    await expect(panel).toBeHidden();

    state.activity.worker = { state: 'offline', lastSeenAt: '2026-12-05T09:00:00Z', processing: null };
    await page.evaluate(() => window.__feed.emit({ type: 'activity.changed', articleIds: [] }));
    await expect(page.getByRole('button', { name: /Worker offline/ })).toBeVisible();
    await expect(page.getByRole('button', { name: /Worker offline/ }).locator('span[aria-hidden="true"]')).toHaveClass(/bg-red-500/);
  });

  test('a summary produced by the worker adds the badge in place and can be opened', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    const state = await mockReader(page, articles());
    await page.goto('/');
    await rowButton(page, /Erster Artikel/).click();
    const summary = page.getByRole('region', { name: 'Zusammenfassung' });
    // Without a summary only the request button shows.
    await expect(summary.getByRole('button', { name: 'Zusammenfassung anfordern', exact: true })).toBeEnabled();
    await expect(summary).not.toContainText('Noch keine Zusammenfassung');
    state.summaries[uuid(1)] = { status: 'current', text: 'Kurzfassung vom Worker', contentRevision: 1, limitation: null, completedAt: '2026-12-05T10:00:00Z' };
    await page.evaluate((id) => window.__feed.emit({ type: 'activity.changed', articleIds: [id] }), uuid(1));
    await expect(page.locator(`li[data-article-id="${uuid(1)}"] > div`).first().getByText('Zusammenfassung', { exact: true })).toBeVisible();
    await expect(summary.getByRole('button', { name: /Zusammenfassung (neu )?anfordern/ })).toHaveCount(0);
    // It arrives collapsed (not requested here) and opens on demand.
    await expect(summary.getByText('Kurzfassung vom Worker', { exact: true })).toBeHidden();
    await summary.locator('summary').click();
    await expect(summary.getByText('Kurzfassung vom Worker', { exact: true })).toBeVisible();
  });

  test('a summary request for another article does not refresh the open one', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    const state = await mockReader(page, articles());
    await page.goto('/');
    await rowButton(page, /Erster Artikel/).click();
    await expect(page.getByRole('region', { name: 'Zusammenfassung' })).toBeVisible();
    const summaryCalls = () => count(state, `GET /api/v1/articles/${uuid(1)}/summary`);
    const before = summaryCalls();
    await page.evaluate((id) => window.__feed.emit({ type: 'activity.changed', articleIds: [id] }), uuid(2));
    await page.waitForTimeout(1500);
    expect(summaryCalls()).toBe(before);
  });

  test('event storm: many messages cause a bounded number of requests', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    const state = await mockReader(page, articles());
    await page.goto('/');
    await rowButton(page, /Erster Artikel/).click();
    await expect(page.getByRole('region', { name: 'Zusammenfassung' })).toBeVisible();
    await expect.poll(() => count(state, 'GET /api/v1/article-scores')).toBeGreaterThan(0);
    state.calls.length = 0;
    // 300 task changes in one tick, spread over all visible articles and the open one.
    await page.evaluate((ids) => {
      for (let i = 0; i < 300; i++) window.__feed.emit({ type: 'activity.changed', articleIds: [ids[i % ids.length]] });
      window.__feed.emit({ type: 'activity.changed', articleIds: [] });
    }, [uuid(1), uuid(2), uuid(3)]);
    await page.waitForTimeout(2500);
    // Coalesced detail and activity refreshes must not disturb the list snapshot.
    expect(state.calls.length).toBeGreaterThan(0);
    expect(state.calls.length).toBeLessThanOrEqual(12);
    expect(count(state, 'GET /api/v1/articles')).toBe(0);
    expect(count(state, 'GET /api/v1/article-scores')).toBe(0);
    expect(count(state, `GET /api/v1/articles/${uuid(1)}/scores`)).toBeLessThanOrEqual(3);
  });

  test('reconnect leaves the open article and scroll in place until the reader refreshes', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    const state = await mockReader(page, [...articles(), ...Array.from({ length: 20 }, (_, i) => article(i + 10, { title: `Langer Feed ${i + 1}` }))]);
    await page.goto('/');
    const open = rowButton(page, /Langer Feed 16/);
    await open.click();
    await expect(page.getByRole('region', { name: 'Zusammenfassung' })).toBeVisible();
    await open.evaluate(element => element.scrollIntoView({ block: 'center' }));
    const scrollBefore = await page.evaluate(() => scrollY);
    expect(scrollBefore).toBeGreaterThan(300);
    // The article stopped matching the unread filter while the connection was down.
    state.articles.find(item => item.id === uuid(25))!.isRead = true;
    state.calls.length = 0;
    await page.evaluate(() => window.__feed.reopen());
    await page.waitForTimeout(1100);
    expect(count(state, 'GET /api/v1/articles')).toBe(0);
    await expect(open).toHaveAttribute('aria-expanded', 'true');
    expect(await page.evaluate(() => scrollY)).toBeCloseTo(scrollBefore, 0);
    await page.getByRole('button', { name: 'Liste aktualisieren – Änderungen verfügbar', exact: true }).click();
    await expect(open).toHaveCount(0);
    expect(count(state, 'GET /api/v1/articles')).toBe(1);
  });

  test('mobile menu overlays the reader and activity changes do not resize the header', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 800 });
    const state = await mockReader(page, articles());
    state.activity.counts = { running: 0, queued: 0, waiting: 0, paused: 0, failedRecent: 0 };
    await page.goto('/');
    const heading = page.getByRole('heading', { name: 'Artikel', exact: true });
    await expect(heading).toBeVisible();
    const header = page.getByRole('banner');
    const before = (await header.boundingBox())!.height;
    const menu = header.getByRole('button', { name: 'Menü', exact: true });
    const nav = header.getByRole('navigation', { name: 'Hauptnavigation', exact: true });
    await expect(nav).toBeHidden();
    expect((await menu.boundingBox())!.width).toBeGreaterThanOrEqual(44);
    await menu.press('Enter');
    await expect(menu).toHaveAttribute('aria-expanded', 'true');
    await expect(nav.getByRole('button', { name: /Aktivität: Leerlauf/ })).toBeVisible();
    await expect(nav.getByRole('button', { name: 'Importieren', exact: true })).toBeVisible();
    state.activity.counts = { running: 10, queued: 120, waiting: 880, paused: 20, failedRecent: 0 };
    await page.evaluate(() => window.__feed.emit({ type: 'activity.changed', articleIds: [] }));
    await expect(nav.getByRole('button', { name: /1000 wartend/ })).toBeVisible();
    expect((await header.boundingBox())!.height).toBe(before);
    await page.keyboard.press('Escape');
    await expect(nav).toBeHidden();
    await expect(menu).toBeFocused();
    await menu.click();
    await nav.getByRole('button', { name: /Aktivität:/ }).click();
    await expect(page.getByRole('dialog', { name: 'Aktivität', exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(menu).toBeFocused();
    await menu.click();
    await nav.getByRole('button', { name: 'Einstellungen', exact: true }).click();
    await page.getByRole('button', { name: /Zurück zur Liste/ }).click();
    await expect(menu).toBeFocused();
  });

  test('a completed import flags the list instead of inserting rows automatically', async ({ page }) => {
    const state = await mockReader(page, articles());
    await page.goto('/');
    await expect(page.getByRole('button', { name: /Aktivität:/ })).toContainText('wartend');
    await expect(rowButton(page, /Erster Artikel/)).toBeVisible();
    state.calls.length = 0;
    state.articles.unshift(article(91, { title: 'Neuer Import-Artikel' }));
    state.activity.import = { id: uuid(888), status: 'succeeded', phase: 'complete', fetchedCount: 7, confirmedCount: 0, pendingCount: 0, errorCode: null };
    await page.evaluate(() => window.__feed.emit({ type: 'activity.changed', articleIds: [] }));
    const refresh = page.getByRole('button', { name: 'Liste aktualisieren – Änderungen verfügbar', exact: true });
    await expect(refresh).toBeEnabled();
    await expect(rowButton(page, /Neuer Import-Artikel/)).toHaveCount(0);
    expect(count(state, 'GET /api/v1/articles')).toBe(0);
    await refresh.click();
    await expect(rowButton(page, /Neuer Import-Artikel/)).toBeVisible();
  });

  for (const width of [320, 390]) {
    test(`${width}px: no horizontal overflow, touch targets at least 44px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 844 });
      await mockReader(page, [...articles(), article(5, { title: 'Ein sehr langer Titel ohne Leerzeichen und mit vielen Wörtern, damit der Umbruch geprüft wird', url: null, category: { id: uuid(301), label: 'Eine besonders lange Kategorie-Bezeichnung' } })]);
      await page.goto('/');
      await rowButton(page, /Erster Artikel/).click();
      await expect(page.getByRole('region', { name: 'Zusammenfassung' })).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      for (const target of [row(page, 1).getByRole('button', { name: 'Als gelesen markieren', exact: true }), row(page, 1).getByRole('button', { name: 'Favorit', exact: true }),
        row(page, 1).getByRole('button', { name: 'Für Mail', exact: true }), row(page, 1).getByRole('link', { name: /^Original öffnen/ })]) {
        const box = await target.boundingBox();
        expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
        expect(box?.width ?? 0).toBeGreaterThanOrEqual(44);
      }
      await page.getByRole('button', { name: 'Zusammenfassung anfordern' }).click();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    });
  }

  test('tags added with Enter or Hinzufügen in an expanded article stay on the page', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    const state = await mockReader(page, articles());
    await page.goto('/');
    await rowButton(page, /Erster Artikel/).click();
    const tags = page.getByRole('region', { name: 'Stimmen und Präferenzen' });
    await tags.getByRole('button', { name: 'Schlagwort hinzufügen' }).click();
    const picker = tags.getByRole('textbox', { name: 'Schlagwort hinzufügen' });
    await picker.fill('Sicher');
    await picker.press('Enter');
    await expect(tags.getByRole('button', { name: /^Schlagwort: Sicherheit,/ })).toBeVisible();
    await picker.fill('Neues Enter');
    await picker.press('Enter');
    await expect(tags.getByRole('button', { name: /^Schlagwort: Neues Enter,/ })).toBeVisible();
    await picker.fill('Kuber');
    await tags.getByRole('button', { name: 'Hinzufügen', exact: true }).click();
    await expect(tags.getByRole('button', { name: /^Schlagwort: Kubernetes,/ })).toBeVisible();
    expect(new URL(page.url()).search).toBe('');
    expect(state.calls).toContain('POST /api/v1/tags');
    expect(state.calls).toContain(`PUT /api/v1/articles/${uuid(1)}/tags/${uuid(201)}`);
  });

  test('a row marked as read stays in place when the server echoes the change', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    const state = await mockReader(page, articles());
    await page.goto('/');
    const first = row(page, 1);
    await first.getByRole('button', { name: 'Als gelesen markieren', exact: true }).click();
    await expect(first.getByRole('button', { name: 'Als gelesen markieren', exact: true })).toHaveAttribute('aria-pressed', 'true');
    state.calls.length = 0;
    await page.evaluate(id => window.__feed.emit({ type: 'article.changed', entityId: id }), uuid(1));
    await page.waitForTimeout(1500);
    await expect(first.getByRole('button', { name: 'Als gelesen markieren', exact: true })).toHaveAttribute('aria-pressed', 'true');
    expect(count(state, 'GET /api/v1/articles')).toBe(0);
  });

  test('bulk read keeps the marked rows in place when the server echoes them', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    const state = await mockReader(page, articles());
    await page.goto('/');
    await markAllRead(page);
    await expect(page.getByRole('status').filter({ hasText: '3 Artikel als gelesen markiert.' })).toBeVisible();
    await page.getByRole('button', { name: 'Fertig' }).click();
    state.calls.length = 0;
    await page.evaluate(ids => { for (const id of ids) window.__feed.emit({ type: 'article.changed', entityId: id }); }, [uuid(1), uuid(2), uuid(3)]);
    await page.waitForTimeout(1500);
    await expect(row(page, 1).getByRole('button', { name: 'Als gelesen markieren', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(row(page, 2)).toBeVisible();
    await expect(row(page, 3)).toBeVisible();
    expect(count(state, 'GET /api/v1/articles')).toBe(0);
  });

  test('screenshots of the list and an expanded article', async ({ page }) => {
    for (const width of [390, 1280]) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await mockReader(page, articles());
      await page.goto('/');
      await expect(rowButton(page, /Erster Artikel/)).toBeVisible();
      await page.screenshot({ path: `test-results/c1/list-${width}.png`, fullPage: true });
      await rowButton(page, /Erster Artikel/).click();
      await expect(page.getByRole('region', { name: 'Zusammenfassung' })).toBeVisible();
      await page.screenshot({ path: `test-results/c1/expanded-${width}.png`, fullPage: true });
    }
  });
});
