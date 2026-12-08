import { expect, test, type Page, type Route } from '@playwright/test';
import { article, mockReader, scoreDefinitions, uuid } from '../helpers/reader-mock';
import { menuAction, openHistory, toggleRaw } from '../helpers/reader-ui';

const first = uuid(1);
const row = (page: Page, n: number) => page.locator(`li[data-article-id="${uuid(n)}"]`);
const open = (page: Page, title: RegExp) => page.getByRole('button', { name: title }).click();
const json = (route: Route, body: unknown, status = 200) => route.fulfill({ status, json: body });
const articles = () => [article(1, { title: 'Erster Artikel' }), article(2, { title: 'Zweiter Artikel' })];
const processingTask = (id: number, action: string, state: string, errorCode: string | null = null, generation = 1) =>
  ({ id: uuid(id), action, generation, state, errorCode, scoreTargetId: action === 'scores' ? uuid(101) : null, endedAt: '2026-12-05T10:00:00Z' });

test.describe('reader behaviour', () => {
  test('saved summary has a row badge, can be collapsed, and preserves status and offline behaviour', async ({ page, context }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    const state = await mockReader(page, articles());
    state.summaries[first] = { status: 'current', text: 'Gespeicherte Zusammenfassung', contentRevision: 1, limitation: null, completedAt: '2026-01-02T03:04:05.000Z' };
    await page.goto('/');
    await expect(row(page, 1).getByText('Zusammenfassung', { exact: true })).toBeVisible();
    await expect(row(page, 2).getByText('Zusammenfassung', { exact: true })).toHaveCount(0);
    expect(state.calls.filter(call => call.endsWith('/summary'))).toHaveLength(0);
    await open(page, /Erster Artikel/);
    const summary = page.getByRole('region', { name: 'Zusammenfassung' });
    // A saved summary starts collapsed and opens with the keyboard or a click; only the first opening is reported.
    const disclosure = summary.locator('summary');
    const text = summary.getByText('Gespeicherte Zusammenfassung', { exact: true });
    await expect(text).toBeHidden();
    await disclosure.press('Enter');
    await expect(text).toBeVisible();
    await disclosure.press('Space');
    await expect(text).toBeHidden();
    await disclosure.click();
    await expect(text).toBeVisible();
    await expect.poll(() => state.calls.filter(call => call.endsWith('/summary-opened'))).toEqual([`POST /api/v1/articles/${first}/summary-opened`]);
    await expect(summary).toContainText('Erstellt');
    await expect(summary.getByRole('button', { name: /Zusammenfassung (neu )?anfordern/ })).toHaveCount(0);
    const menu = page.getByRole('button', { name: 'Weitere Aktionen', exact: true });
    const retry = page.getByRole('menuitem', { name: 'Zusammenfassung neu anfordern' });
    await expect(retry).toHaveCount(0);
    await menu.click();
    await expect(retry).toBeEnabled();
    await expect(retry).toHaveAccessibleDescription(/erneut an die KI-Dienste/);
    await page.keyboard.press('Escape');
    await expect(menu).toBeFocused();
    state.summaries[first] = { status: 'outdated', text: 'Gespeicherte Zusammenfassung', contentRevision: 1, limitation: null, completedAt: '2026-01-02T03:04:05.000Z' };
    await page.evaluate(id => window.__feed.emit({ type: 'activity.changed', articleIds: [id] }), first);
    await expect(summary).toContainText('veraltet');
    state.summaries[first] = { status: 'limited', text: 'Gespeicherte Zusammenfassung', contentRevision: 1, limitation: 'Ersatzquelle', completedAt: '2026-01-02T03:04:05.000Z' };
    await page.evaluate(id => window.__feed.emit({ type: 'activity.changed', articleIds: [id] }), first);
    await expect(summary).toContainText('Grundlage: Ersatzquelle');
    await context.setOffline(true);
    await expect(summary).toContainText('Zusammenfassung nur online verfügbar.');
    await menu.click();
    await expect(retry).toBeDisabled();
    await context.setOffline(false);
  });

  test('summary retry confirmation appears with the summary it repeats', async ({ page }) => {
    const state = await mockReader(page, articles());
    const saved = { status: 'current' as const, text: 'Gespeicherte Zusammenfassung', contentRevision: 1, limitation: null, completedAt: '2026-01-02T03:04:05.000Z' };
    state.summaries[first] = saved;
    const requests: unknown[] = [];
    await page.route(`**/api/v1/articles/${first}/summary`, route => {
      if (route.request().method() !== 'POST') return route.fallback();
      const body = route.request().postDataJSON();
      requests.push(body);
      if (!body.confirmRetry) return json(route, { kind: 'confirmation_required' }, 409);
      state.summaries[first] = { ...saved, request: { taskId: uuid(402), state: 'queued', errorCode: null, updatedAt: saved.completedAt } };
      return json(route, { kind: 'started' }, 202);
    });
    await page.goto('/');
    await open(page, /Erster Artikel/);
    await menuAction(page, 'Zusammenfassung neu anfordern');
    const summary = page.getByRole('region', { name: 'Zusammenfassung' });
    const confirm = summary.getByRole('alertdialog', { name: 'Wiederholung bestätigen' });
    await expect(confirm).toBeVisible();
    expect(requests).toEqual([{}]);
    await confirm.getByRole('button', { name: 'Trotzdem erneut anfordern' }).click();
    await expect(confirm).toBeHidden();
    await expect(summary).toContainText('Zusammenfassung wird erstellt');
    await page.getByRole('button', { name: 'Weitere Aktionen', exact: true }).click();
    await expect(page.getByRole('menuitem', { name: 'Zusammenfassung läuft…' })).toBeDisabled();
    expect(requests).toEqual([{}, { confirmRetry: true }]);
  });

  test('refreshing with a deleted score falls back to date sort with a notice', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await mockReader(page, articles());
    let deleted = false;
    const sorts: string[] = [];
    await page.route('**/api/v1/scores', route => json(route, { items: scoreDefinitions.map(score => score.id === uuid(102) ? { ...score, active: !deleted, deletedAt: deleted ? '2026-01-01' : null } : score) }));
    await page.route('**/api/v1/articles?**', route => {
      const query = new URL(route.request().url()).searchParams;
      sorts.push(query.get('sort') ?? '');
      if (query.get('sort') === 'score' && deleted) return json(route, { error: { code: 'INVALID_REQUEST', message: 'Score is not active', requestId: 'r' } }, 400);
      return json(route, { items: articles(), nextCursor: null });
    });
    await page.goto('/');
    const sorted = page.waitForResponse(response => {
      const url = new URL(response.url());
      return url.pathname === '/api/v1/articles' && url.searchParams.get('scoreId') === uuid(102) && response.ok();
    });
    await page.getByRole('button', { name: /^Filter( \d+)?$/ }).click();
    await page.getByRole('combobox', { name: 'Sortierung' }).selectOption(`score:${uuid(102)}`);
    await sorted;
    await expect(page.getByRole('button', { name: 'Liste aktualisieren', exact: true })).toBeEnabled();
    deleted = true;
    await page.evaluate(() => window.__feed.reopen());
    await page.getByRole('button', { name: 'Liste aktualisieren – Änderungen verfügbar', exact: true }).click();
    await expect(page.getByRole('combobox', { name: 'Sortierung' })).toHaveValue('date', { timeout: 10000 });
    await expect(page.getByText('Die gewählte Bewertung ist nicht mehr aktiv. Sortiert nach Datum.')).toBeVisible();
  });

  test('mobile: pulling down from the top reloads the list; the menu shows pending changes', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 800 });
    const state = await mockReader(page, articles());
    await page.goto('/');
    await expect(row(page, 1)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Menü', exact: true })).toBeVisible();
    const drag = (to: number) => page.evaluate(async end => {
      const touch = (y: number) => new Touch({ identifier: 1, target: document.querySelector('main')!, clientX: 100, clientY: y });
      const main = document.querySelector('main')!;
      main.dispatchEvent(new TouchEvent('touchstart', { bubbles: true, touches: [touch(200)] }));
      for (let y = 210; y <= end; y += 10) main.dispatchEvent(new TouchEvent('touchmove', { bubbles: true, touches: [touch(y)] }));
      await new Promise(resolve => requestAnimationFrame(resolve));
      main.dispatchEvent(new TouchEvent('touchend', { bubbles: true, touches: [] }));
    }, to);
    state.calls.length = 0;
    await drag(260);
    expect(state.calls).not.toContain('GET /api/v1/articles');
    const reloaded = page.waitForRequest(request => new URL(request.url()).pathname === '/api/v1/articles');
    await drag(400);
    await reloaded;
    // Pending changes show on the menu button, and the refresh entry inside it.
    await page.evaluate(() => window.__feed.reopen());
    const menu = page.getByRole('button', { name: 'Menü', exact: true });
    await expect(menu).toHaveAccessibleDescription('Änderungen an der Artikelliste verfügbar.');
    await menu.click();
    await page.getByRole('button', { name: 'Liste aktualisieren – Änderungen verfügbar', exact: true }).click();
    await expect(menu).not.toHaveAttribute('aria-describedby');
  });

  test('an expired cursor restarts at page one with a notice', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await mockReader(page, articles());
    let cursorRequests = 0;
    await page.route('**/api/v1/articles?**', route => {
      const query = new URL(route.request().url()).searchParams;
      if (query.has('cursor')) { cursorRequests++; return json(route, { error: { code: 'INVALID_REQUEST', message: 'Cursor expired', requestId: 'r' } }, 400); }
      return json(route, { items: articles(), nextCursor: 'expired' });
    });
    await page.goto('/');
    await page.getByRole('button', { name: 'Weiter →' }).click();
    await expect(page.getByText('Die Seitenangabe ist abgelaufen. Erste Seite wird angezeigt.')).toBeVisible();
    await expect(page.getByText('Seite 1', { exact: true })).toBeVisible();
    expect(cursorRequests).toBe(1);
  });

  test('a failed read change is not shown as done and the list reloads the server state', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await mockReader(page, articles());
    await page.route(`**/api/v1/articles/${first}`, route => route.request().method() === 'PATCH' ? json(route, { error: { code: 'INTERNAL', message: 'boom', requestId: 'r' } }, 500) : route.fallback());
    await page.goto('/');
    await row(page, 1).getByRole('button', { name: 'Als gelesen markieren', exact: true }).click();
    await expect(page.getByRole('alert')).toContainText('Gelesen-Status nicht bestätigt');
    await expect(row(page, 1).getByRole('button', { name: 'Als gelesen markieren', exact: true })).toHaveAttribute('aria-pressed', 'false');
  });

  test('sent mail is shown without a reset control', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await mockReader(page, [article(1, { title: 'Erster Artikel', mailState: 'sent' })]);
    await page.goto('/');
    await expect(row(page, 1).getByTitle('Versendet', { exact: true })).toBeVisible();
    await expect(row(page, 1).getByRole('button', { name: /Für Mail/ })).toHaveCount(0);
    await open(page, /Erster Artikel/);
    await expect(page.getByRole('button', { name: /Mail-Auswahl/ })).toHaveCount(0);
  });

  test('offline disables writes and reconnecting does not replace the list', async ({ page, context }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    const state = await mockReader(page, articles());
    await page.goto('/');
    await open(page, /Erster Artikel/);
    await context.setOffline(true);
    await expect(page.getByRole('status').filter({ hasText: 'Offline.' }).first()).toBeVisible();
    await expect(row(page, 1).getByRole('button', { name: 'Als gelesen markieren', exact: true })).toBeDisabled();
    await expect(row(page, 1).getByRole('button', { name: 'Für Mail', exact: true })).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Importieren' })).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Seite als gelesen markieren (2)' })).toBeDisabled();
    state.articles[0]!.isRead = true;
    state.calls.length = 0;
    await context.setOffline(false);
    await expect(page.getByRole('button', { name: 'Liste aktualisieren – Änderungen verfügbar', exact: true })).toBeEnabled();
    await expect(page.getByRole('region', { name: 'Erster Artikel' })).toBeVisible();
    expect(state.calls).not.toContain('GET /api/v1/articles');
  });

  test('raw text is loaded only on open and shows each stored state', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    const state = await mockReader(page, articles());
    const contents: [object, RegExp][] = [
      [{ status: 'missing' }, /Noch kein Text gespeichert/],
      [{ status: 'available', text: '   ', revision: 1, quality: 'usable', limitation: null, capturedAt: '2026-12-05T10:00:00Z' }, /Der gespeicherte Text ist leer\./],
      [{ status: 'outdated', text: 'Absatz 120', revision: 0, quality: 'uncertain', limitation: null, capturedAt: '2026-12-05T10:00:00Z' }, /Veraltet/],
    ];
    let current = contents[0][0];
    await page.route(`**/api/v1/articles/${first}/content`, route => json(route, current));
    await page.goto('/');
    await open(page, /Erster Artikel/);
    expect(state.calls.some(call => call.endsWith('/content'))).toBe(false);
    for (const [content, expectation] of contents) {
      current = content;
      await page.evaluate(id => window.__feed.emit({ type: 'activity.changed', articleIds: [id] }), first);
      await toggleRaw(page);
      await expect(page.getByRole('region', { name: 'Rohtext' })).toContainText(expectation);
      await toggleRaw(page);
    }
    await expect(page.getByRole('region', { name: 'Rohtext' })).toBeHidden();
    current = { status: 'available', text: 'Absatz 120', revision: 0, quality: 'uncertain', limitation: null, capturedAt: '2026-12-05T10:00:00Z' };
    await page.evaluate(id => window.__feed.emit({ type: 'activity.changed', articleIds: [id] }), first);
    await toggleRaw(page);
    await expect(page.getByRole('region', { name: 'Rohtext' })).toContainText('Absatz 120');
    await expect(page.getByRole('region', { name: 'Rohtext' })).toContainText('Qualität unsicher');
  });

  test('explicit processing reports admission, and an unconfirmed request is not shown as success', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await mockReader(page, articles());
    let fail = false;
    await page.route(`**/api/v1/articles/${first}/processing`, route => {
      if (route.request().method() === 'POST') return fail ? route.abort() : json(route, { kind: 'queued', prepareTaskId: uuid(601) }, 202);
      return json(route, { eligibility: 'eligible', tasks: [] });
    });
    await page.goto('/');
    await open(page, /Erster Artikel/);
    await openHistory(page);
    await page.getByRole('button', { name: 'Artikel verarbeiten' }).click();
    await expect(page.getByText('Verarbeitung angenommen. Das Ergebnis erscheint, sobald sie fertig ist.')).toBeVisible();
    fail = true;
    await page.getByRole('button', { name: 'Artikel verarbeiten' }).click();
    await expect(page.getByText('Verarbeitung nicht bestätigt. Sie läuft eventuell schon.')).toBeVisible();
  });

  test('a failed pipeline retry is sent once and stays fenced after reload', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await mockReader(page, articles());
    const failed = processingTask(611, 'category', 'failed', 'provider_failure');
    const posts: unknown[] = [];
    await page.route(`**/api/v1/articles/${first}/processing`, route => json(route, { eligibility: 'already_started', tasks: [failed] }));
    await page.route(`**/api/v1/articles/${first}/pipeline/retry`, route => { posts.push(route.request().postDataJSON()); return json(route, { kind: 'admitted' }, 202); });
    await page.goto('/');
    await open(page, /Erster Artikel/);
    // Something failed: the collapsed history says so in its summary line.
    await expect(page.getByRole('region', { name: 'Verlauf' }).locator('summary')).toContainText('Teilweise fehlgeschlagen');
    await openHistory(page);
    const retry = page.getByRole('button', { name: 'Kategorie und Bewertung wiederholen' });
    await retry.click();
    await expect(page.getByText('Wiederholung angenommen.')).toBeVisible();
    expect(posts).toEqual([{ failedTaskId: uuid(611) }]);
    await page.reload();
    await open(page, /Erster Artikel/);
    await openHistory(page);
    await expect(page.getByRole('button', { name: 'Kategorie und Bewertung wiederholen' })).toBeDisabled();
    await expect(page.getByText('Gesperrt, bis ein neuer Versuch im Verlauf erscheint.').first()).toBeVisible();
    expect(posts).toHaveLength(1);
  });

  test('a score retry sends exactly the selected failed task', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await mockReader(page, articles());
    const failed = processingTask(621, 'scores', 'failed', 'invalid_score_answer');
    const posts: unknown[] = [];
    await page.route(`**/api/v1/articles/${first}/processing`, route => json(route, { eligibility: 'already_started', tasks: [failed] }));
    await page.route(`**/api/v1/articles/${first}/scores/retry`, route => { posts.push(route.request().postDataJSON()); return json(route, { result: 'ok' }, 202); });
    await page.goto('/');
    await open(page, /Erster Artikel/);
    await openHistory(page);
    await page.getByRole('button', { name: 'Bewertung wiederholen' }).click();
    await expect(page.getByText('Neue Bewertung angenommen.')).toBeVisible();
    expect(posts).toEqual([{ failedTaskId: uuid(621) }]);
  });

  test('video without an address is not eligible for processing', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await mockReader(page, [article(1, { title: 'Ohne Adresse', kind: 'video', url: null })]);
    await page.route(`**/api/v1/articles/${first}/processing`, route => json(route, { eligibility: 'ineligible', tasks: [] }));
    await page.goto('/');
    await open(page, /Ohne Adresse/);
    await openHistory(page);
    await expect(page.getByText('Nur Artikel und Videos mit Adresse können verarbeitet werden.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Artikel verarbeiten' })).toHaveCount(0);
  });

  test('source names are readable and unknown sources show no identifier', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await mockReader(page, [article(1, { title: 'Bekannt' }), article(2, { title: 'Unbekannt', sourceId: uuid(999) })]);
    await page.goto('/');
    await page.getByRole('button', { name: /^Filter( \d+)?$/ }).click();
    await expect(row(page, 1)).toContainText('Quelle Eins');
    await expect(row(page, 2)).toContainText('Unbekannte Quelle');
    await expect(row(page, 2)).not.toContainText(uuid(999));
    await page.locator('#filter-panel').getByRole('button', { name: /^Quellen/ }).click();
    expect(await page.getByRole('group', { name: 'Quellen' }).getByRole('listitem').allTextContents()).toEqual(['Quelle Eins']);
  });

  test('the Art filter narrows the list to videos', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await mockReader(page, [article(1, { title: 'Text' }), article(2, { title: 'Film', kind: 'video' })]);
    const kinds: string[] = [];
    await page.route('**/api/v1/articles?**', route => {
      const query = new URL(route.request().url()).searchParams;
      kinds.push(query.get('kind') ?? '');
      const items = [article(1, { title: 'Text' }), article(2, { title: 'Film', kind: 'video' })].filter(item => !query.get('kind') || item.kind === query.get('kind'));
      return json(route, { items, nextCursor: null });
    });
    await page.goto('/');
    await page.getByRole('button', { name: /^Filter( \d+)?$/ }).click();
    await page.getByRole('combobox', { name: 'Art' }).selectOption('video');
    await expect(page.locator('li[data-article-id]')).toHaveCount(1);
    await expect(page.getByRole('button', { name: /Film/ })).toBeVisible();
    expect(kinds).toContain('video');
  });

  test('an import is visible as progress in the activity panel', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    const state = await mockReader(page, articles());
    await page.goto('/');
    state.activity.import = { id: uuid(888), status: 'running', phase: 'fetch', fetchedCount: 12, confirmedCount: 3, pendingCount: 9, errorCode: null };
    await page.getByRole('button', { name: 'Importieren' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Import gestartet' }).first()).toBeVisible();
    await page.getByRole('button', { name: /Aktivität:/ }).click();
    await expect(page.getByRole('dialog', { name: 'Aktivität' })).toContainText('läuft · Abruf · abgerufen 12, bestätigt 3, ausstehend 9');
  });

  test('reevaluation shows admission state and a rejected request is not described as admitted', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await mockReader(page, articles());
    await page.route(`**/api/v1/articles/${first}/reevaluations`, route => json(route, { error: { code: 'INVALID_REQUEST', message: 'Keine Konfiguration', requestId: 'r' } }, 400));
    await page.goto('/');
    await open(page, /Erster Artikel/);
    await menuAction(page, 'Bewertungen neu berechnen');
    const notice = page.getByRole('status').filter({ hasText: 'Abgelehnt: Keine Konfiguration' });
    await expect(notice).toBeVisible();
    await expect(notice).not.toContainText('neu berechnet');
  });

  test('a late reevaluation answer cannot appear after switching articles', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await mockReader(page, articles());
    let release: () => void = () => {};
    const gate = new Promise<void>(resolve => { release = resolve; });
    await page.route(`**/api/v1/articles/${first}/reevaluations`, async route => {
      await gate;
      await json(route, { tasks: [{ taskId: uuid(701), scoreTargetId: uuid(101), generation: 2, state: 'queued' }] }, 202);
    });
    await page.goto('/');
    await open(page, /Erster Artikel/);
    await menuAction(page, 'Bewertungen neu berechnen');
    await open(page, /Zweiter Artikel/);
    release();
    await page.waitForTimeout(300);
    await expect(page.getByRole('region', { name: 'Zweiter Artikel' })).not.toContainText('neu berechnet');
  });

  test('a failed content retry is sent once and stays fenced after reload', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await mockReader(page, articles());
    const failed = processingTask(631, 'prepare', 'failed', 'fetch_failed');
    const posts: unknown[] = [];
    await page.route(`**/api/v1/articles/${first}/processing`, route => json(route, { eligibility: 'already_started', retryFailedTaskId: uuid(631), tasks: [failed] }));
    await page.route(`**/api/v1/articles/${first}/processing/retry`, route => { posts.push(route.request().postDataJSON()); return json(route, { kind: 'queued', prepareTaskId: uuid(632) }, 202); });
    await page.goto('/');
    await open(page, /Erster Artikel/);
    await openHistory(page);
    await page.getByRole('button', { name: 'Inhalt erneut abrufen' }).click();
    await expect(page.getByText('Neuer Abruf angenommen.')).toBeVisible();
    expect(posts).toEqual([{ failedTaskId: uuid(631) }]);
    await page.reload();
    await open(page, /Erster Artikel/);
    await openHistory(page);
    await expect(page.getByRole('button', { name: 'Inhalt erneut abrufen' })).toBeDisabled();
    expect(posts).toHaveLength(1);
  });

  test('a failed pipeline task superseded by a newer generation offers no retry', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await mockReader(page, articles());
    const old = processingTask(641, 'category', 'failed', 'provider_failure', 1);
    const newer = processingTask(642, 'category', 'succeeded', null, 2);
    await page.route(`**/api/v1/articles/${first}/processing`, route => json(route, { eligibility: 'already_started', tasks: [old, newer] }));
    await page.goto('/');
    await open(page, /Erster Artikel/);
    await openHistory(page);
    await expect(page.getByRole('button', { name: 'Kategorie und Bewertung wiederholen' })).toHaveCount(0);
  });

  test('a lost reevaluation response is ambiguous, and reevaluation is disabled offline', async ({ page, context }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await mockReader(page, articles());
    await page.route(`**/api/v1/articles/${first}/reevaluations`, route => route.abort());
    await page.goto('/');
    await open(page, /Erster Artikel/);
    await menuAction(page, 'Bewertungen neu berechnen');
    await expect(page.getByRole('status').filter({ hasText: 'Nicht bestätigt. Die Anfrage kam eventuell an' })).toBeVisible();
    await context.setOffline(true);
    await page.getByRole('button', { name: 'Weitere Aktionen', exact: true }).click();
    await expect(page.getByRole('menuitem', { name: 'Bewertungen neu berechnen' })).toBeDisabled();
    await context.setOffline(false);
  });

  test('titles are rendered as text and unsafe links are not offered', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await mockReader(page, [article(1, { title: '<img src=x onerror=alert(1)>', url: 'javascript:alert(1)' })]);
    await page.goto('/');
    await expect(row(page, 1)).toContainText('<img src=x onerror=alert(1)>');
    expect(await page.locator('img[src="x"]').count()).toBe(0);
    await expect(row(page, 1).getByRole('link', { name: /Original/ })).toHaveCount(0);
  });

  test('a failed category change shows an error and the saved category stays', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await mockReader(page, articles());
    await page.route(`**/api/v1/articles/${first}/category`, route => json(route, { error: { code: 'INTERNAL', message: 'boom', requestId: 'r' } }, 500));
    await page.goto('/');
    await open(page, /Erster Artikel/);
    const chips = page.getByRole('region', { name: 'Stimmen und Präferenzen' });
    await chips.getByRole('button', { name: /^Kategorie: Technik,/ }).click();
    await chips.getByRole('combobox', { name: 'Kategorie ändern' }).selectOption(uuid(302));
    await expect(chips.getByRole('alert')).toContainText('Kategorie nicht gespeichert');
    await expect(chips.getByRole('button', { name: /^Kategorie: Technik,/ })).toBeVisible();
    await expect(chips.getByRole('combobox', { name: 'Kategorie ändern' })).toHaveValue(uuid(301));
  });

  test('an unavailable source catalogue shows no identifiers', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await mockReader(page, [article(1, { title: 'Ohne Quelle', sourceId: uuid(999) })]);
    await page.route('**/api/v1/sources', route => json(route, { error: { code: 'INTERNAL', message: 'boom', requestId: 'r' } }, 500));
    await page.goto('/');
    await page.getByRole('button', { name: /^Filter( \d+)?$/ }).click();
    await expect(row(page, 1)).toContainText('Unbekannte Quelle');
    await expect(row(page, 1)).not.toContainText(uuid(999));
    await expect(page.locator('#filter-panel').getByRole('button', { name: /^Quellen/ })).toHaveText(/Alle Quellen/);
  });
});
