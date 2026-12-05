import { expect, test, type Page } from '@playwright/test';

const ids = ['00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-0000000000a2'];
const sources = [{ id: '00000000-0000-4000-8000-0000000000b1', title: 'Heise Online' }, { id: '00000000-0000-4000-8000-0000000000b2', title: 'Tech-Kanal' }];
const definitions = ['Facts', 'Hype', 'Signal', 'Persönliche Relevanz'].map((name, i) => ({ id: `00000000-0000-4000-8000-00000000000${i}`, name, active: true, deletedAt: null }));
const longText = Array.from({ length: 120 }, (_, i) => `Absatz ${i + 1}: Ein ausführlicher Text mit vielen konkreten Details, damit der Inhalt deutlich länger als ein Bildschirm ist.`).join('\n\n');

type State = { isRead: boolean; mailState: 'not_selected' | 'selected' | 'sent'; summary: 'missing' | 'running' | 'current'; requests: string[] };

async function mock(page: Page, state: State) {
  const articles = [
    { id: ids[0], title: 'Neue Version veröffentlicht', sourceId: sources[0]!.id, url: 'https://example.com/a', author: 'Redaktion', publishedAt: '2026-12-01T08:00:00Z', importedAt: '2026-12-01T09:00:00Z', kind: 'article', scoreValue: null },
    { id: ids[1], title: 'Video: Erklärung in zehn Minuten', sourceId: sources[1]!.id, url: 'https://youtu.be/abcdefghijk', author: null, publishedAt: null, importedAt: '2026-12-02T09:00:00Z', kind: 'video', scoreValue: null },
  ];
  await page.route('**/api/v1/**', async route => {
    const url = new URL(route.request().url());
    const path = url.pathname, method = route.request().method();
    state.requests.push(`${method} ${path}${url.search}`);
    const current = (id: string) => ({ ...articles.find(a => a.id === id)!, isRead: state.isRead, mailState: state.mailState });
    if (method === 'GET' && path === '/api/v1/articles') {
      const kind = url.searchParams.get('kind'), source = url.searchParams.get('source');
      return route.fulfill({ json: { items: articles.filter(a => (!kind || a.kind === kind) && (!source || a.sourceId === source)).map(a => current(a.id)), nextCursor: null } });
    }
    if (method === 'GET' && path === '/api/v1/sources') return route.fulfill({ json: { items: sources } });
    if (method === 'GET' && path === '/api/v1/scores') return route.fulfill({ json: { items: definitions } });
    if (method === 'GET' && path === '/api/v1/article-scores') return route.fulfill({ json: { items: ids.map(articleId => ({ articleId, scores: definitions.map((d, i) => ({ scoreTargetId: d.id, value: i * 25, stale: false, latestTask: null })) })) } });
    if (method === 'GET' && path === `/api/v1/articles/${ids[0]}`) return route.fulfill({ json: current(ids[0]!) });
    if (method === 'PATCH' && path === `/api/v1/articles/${ids[0]}`) { state.isRead = JSON.parse(route.request().postData()!).isRead; return route.fulfill({ json: current(ids[0]!) }); }
    if (method === 'PUT' && path === `/api/v1/articles/${ids[0]}/mail-selection`) { state.mailState = JSON.parse(route.request().postData()!).selected ? 'selected' : 'not_selected'; return route.fulfill({ json: current(ids[0]!) }); }
    if (method === 'GET' && path.endsWith('/scores')) return route.fulfill({ json: { items: definitions.map((d, i) => ({ scoreTargetId: d.id, name: d.name, active: true, deleted: false, value: i * 25, calculatedAt: '2026-12-01T10:00:00Z', contentRevision: 1, assignmentRevision: 1, stale: false, condensed: false, limited: false, model: i === 3 ? 'openai-codex/gpt-6-luna' : 'typesafe/jev-latest', tagsUnavailable: i === 3, latestTask: null })) } });
    if (method === 'GET' && path.endsWith('/processing')) return route.fulfill({ json: { eligibility: 'already_started', tasks: [{ id: 't1', action: 'prepare', state: 'succeeded', errorCode: null, generation: 1, scoreTargetId: null }] } });
    if (method === 'GET' && path.endsWith('/content')) return route.fulfill({ json: { status: 'available', text: longText, revision: 1, quality: 'uncertain', limitation: 'quality uncertain: text may be incomplete or contain page residue', capturedAt: '2026-12-01T09:01:00Z' } });
    if (method === 'GET' && path.endsWith('/summary')) {
      if (state.summary === 'missing') return route.fulfill({ json: { status: 'missing', request: null } });
      if (state.summary === 'running') { state.summary = 'current'; return route.fulfill({ json: { status: 'missing', request: { taskId: ids[0], state: 'running', errorCode: null, updatedAt: '2026-12-01T10:00:00Z' } } }); }
      return route.fulfill({ json: { status: 'current', text: '• Kernaussage\n• Wichtige Zahl\n• Folge', contentRevision: 1, limitation: null, completedAt: '2026-12-01T10:01:00Z', model: 'openai-codex/gpt-6-luna', request: { taskId: ids[0], state: 'succeeded', errorCode: null, updatedAt: '2026-12-01T10:01:00Z' } } });
    }
    if (method === 'POST' && path.endsWith('/summary')) { state.summary = 'running'; return route.fulfill({ status: 202, json: { kind: 'started', taskId: ids[0] } }); }
    if (method === 'GET' && (path.endsWith('/feedback') || path.endsWith('/catalog') || path === '/api/v1/karakeep')) return route.fulfill({ status: 404, json: { error: { code: 'NOT_FOUND', message: 'Not found', requestId: 'r' } } });
    return route.fulfill({ status: 404, json: { error: { code: 'NOT_FOUND', message: 'Not found', requestId: 'r' } } });
  });
  await page.route('**/api/v1/events', route => route.abort());
}

for (const width of [320, 390, 1440]) {
  test(`reader core journey at ${width}px: frequent actions before long content, all scores, explicit summary`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 });
    const state: State = { isRead: false, mailState: 'not_selected', summary: 'missing', requests: [] };
    await mock(page, state);
    await page.goto('/');
    const item = page.getByRole('button', { name: /Neue Version veröffentlicht/ });
    await expect(item).toContainText('Heise Online');
    for (const name of ['Facts', 'Hype', 'Signal', 'Persönliche Relevanz']) await expect(item).toContainText(name);
    await page.screenshot({ path: info.outputPath(`list-${width}.png`) });
    await item.click();
    const toolbar = page.getByRole('toolbar', { name: 'Artikelaktionen' });
    await expect(toolbar.getByRole('link', { name: 'Original öffnen ↗' })).toHaveAttribute('href', 'https://example.com/a');
    const content = page.getByRole('region', { name: 'Artikeltext' });
    await expect(content).toContainText('Absatz 120');
    await expect(content).toContainText('Qualität unsicher');
    // Every frequent action is in view without scrolling past the long text.
    for (const name of ['Als gelesen markieren', 'Für Mail-Zusammenfassung auswählen', 'Zusammenfassung anfordern']) {
      const button = toolbar.getByRole('button', { name });
      await expect(button).toBeVisible();
      expect((await button.boundingBox())!.y).toBeLessThan((await content.boundingBox())!.y);
    }
    const scores = page.getByRole('region', { name: 'Bewertungen' });
    for (const name of ['Facts', 'Hype', 'Signal', 'Persönliche Relevanz']) await expect(scores).toContainText(name);
    await page.screenshot({ path: info.outputPath(`detail-${width}.png`) });
    await toolbar.getByRole('button', { name: 'Als gelesen markieren' }).click();
    await expect(toolbar.getByRole('button', { name: 'Als ungelesen markieren' })).toBeVisible();
    await toolbar.getByRole('button', { name: 'Für Mail-Zusammenfassung auswählen' }).click();
    await expect(toolbar.getByRole('button', { name: 'Aus Mail-Zusammenfassung entfernen' })).toHaveAttribute('aria-pressed', 'true');
    await toolbar.getByRole('button', { name: 'Zusammenfassung anfordern' }).click();
    const summary = page.getByRole('region', { name: 'Zusammenfassung' });
    await expect(summary).toContainText('Kernaussage', { timeout: 10000 });
    await expect(summary).toContainText('openai-codex/gpt-6-luna');
    // Read state is local; mail selection is not sending; no FreshRSS call exists in this flow.
    expect(state.requests.filter(r => r.startsWith('POST') || r.startsWith('PUT') || r.startsWith('PATCH'))).toEqual([
      `PATCH /api/v1/articles/${ids[0]}`, `PUT /api/v1/articles/${ids[0]}/mail-selection`, `POST /api/v1/articles/${ids[0]}/summary`,
    ]);
    await page.screenshot({ path: info.outputPath(`summary-${width}.png`), fullPage: false });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  });
}

test('source filter uses readable names and the video filter narrows the list', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const state: State = { isRead: false, mailState: 'not_selected', summary: 'missing', requests: [] };
  await mock(page, state);
  await page.goto('/');
  await page.getByText('Suche & Filter').click();
  const sourceSelect = page.getByRole('combobox', { name: /^Quelle/ });
  await expect(sourceSelect.locator('option')).toHaveText(['Alle Quellen', 'Heise Online', 'Tech-Kanal']);
  await page.getByRole('combobox', { name: /^Art/ }).selectOption('video');
  await page.getByRole('button', { name: 'Filter anwenden' }).click();
  await expect(page.getByRole('button', { name: /Video: Erklärung/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /Neue Version/ })).toHaveCount(0);
  expect(state.requests.some(r => r.includes('kind=video'))).toBe(true);
  await page.getByRole('combobox', { name: /^Art/ }).selectOption('');
  await sourceSelect.selectOption({ label: 'Heise Online' });
  await page.getByRole('button', { name: 'Filter anwenden' }).click();
  await expect(page.getByRole('button', { name: /Neue Version/ })).toBeVisible();
  expect(state.requests.some(r => r.includes(`source=${sources[0]!.id}`))).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test('a possibly dispatched summary needs an explicit, cost-aware confirmation', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const state: State = { isRead: false, mailState: 'not_selected', summary: 'missing', requests: [] };
  await mock(page, state);
  let confirmed = false;
  await page.route(`**/api/v1/articles/${ids[0]}/summary`, async route => {
    if (route.request().method() === 'GET') return route.fulfill({ json: confirmed ? { status: 'missing', request: { taskId: ids[0], state: 'running', errorCode: null, updatedAt: '2026-12-01T10:00:00Z' } } : { status: 'missing', request: { taskId: ids[0], state: 'failed', errorCode: 'dispatch_uncertain', updatedAt: '2026-12-01T10:00:00Z' } } });
    const body = JSON.parse(route.request().postData() || '{}');
    if (!body.confirmRetry) return route.fulfill({ status: 409, json: { kind: 'confirmation_required', taskId: ids[0] } });
    confirmed = true;
    return route.fulfill({ status: 202, json: { kind: 'started', taskId: ids[0] } });
  });
  await page.goto('/');
  await page.getByRole('button', { name: /Neue Version veröffentlicht/ }).click();
  const summary = page.getByRole('region', { name: 'Zusammenfassung' });
  await expect(summary).toContainText('Unklar, ob die Anfrage beim Anbieter ankam');
  await page.getByRole('toolbar', { name: 'Artikelaktionen' }).getByRole('button', { name: 'Zusammenfassung anfordern' }).click();
  const confirm = page.getByRole('alertdialog', { name: 'Wiederholung bestätigen' });
  await expect(confirm).toContainText('zusätzliche Kosten');
  await confirm.getByRole('button', { name: 'Trotzdem erneut anfordern' }).click();
  await expect(summary).toContainText('Wird erstellt');
  expect(confirmed).toBe(true);
});
