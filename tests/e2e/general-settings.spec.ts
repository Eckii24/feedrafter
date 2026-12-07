import { test, expect, type Page } from '@playwright/test';
import { mockSettingsApi } from '../helpers/settings-api';

const scoreId = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const scores = [
  { id: scoreId(101), name: 'Facts', active: true, deletedAt: null },
  { id: scoreId(102), name: 'Signal', active: true, deletedAt: null },
  { id: scoreId(103), name: 'Inaktiv', active: false, deletedAt: null },
  { id: scoreId(104), name: 'Gelöscht', active: true, deletedAt: '2026-01-01T00:00:00.000Z' },
];

const openGeneral = async (page: Page) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Einstellungen', exact: true }).click();
};

test('Allgemein is the first and default tab', async ({ page }) => {
  await mockSettingsApi(page);
  await openGeneral(page);
  await expect(page.getByRole('tab').first()).toHaveText('Allgemein');
  await expect(page.getByRole('tab', { name: 'Allgemein' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('tab', { name: 'Präferenzen' })).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Ansichten der Artikelliste' })).toBeVisible();
});

const viewFilters = (patch: Record<string, unknown> = {}) => ({ read: 'unread', kind: '', sources: [], tags: [], categories: [], summary: '', feedback: '', title: '', sort: 'date', scoreId: '', direction: 'desc', ...patch });
const viewId = (n: number) => `00000000-0000-4000-8000-${String(500 + n).padStart(12, '0')}`;

/** Stateful fake of /api/v1/reader-views; `writes` records every change request, `failNext` makes the next write fail. */
async function mockViews(page: Page) {
  const state = {
    views: [
      { id: viewId(1), name: 'Ungelesen', filters: viewFilters() },
      { id: viewId(2), name: 'Favoriten nach Signal', filters: viewFilters({ read: 'favorites', tags: ['t1', 't2'], sort: 'score', scoreId: scoreId(102), direction: 'asc' }) },
      { id: viewId(3), name: 'Gelesen', filters: viewFilters({ read: 'read' }) },
    ],
    writes: [] as string[],
    failNext: false,
  };
  await mockSettingsApi(page, async (route, path, method) => {
    if (path === '/api/v1/scores') { await route.fulfill({ json: { items: scores } }); return true; }
    if (!path.startsWith('/api/v1/reader-views')) return false;
    if (method === 'GET') { await route.fulfill({ json: { items: state.views } }); return true; }
    const body = route.request().postDataJSON() ?? {};
    state.writes.push(`${method} ${path.replace('/api/v1/reader-views', '') || '/'}`);
    if (state.failNext) { state.failNext = false; await route.fulfill({ status: 500, json: { error: { message: 'View write failed' } } }); return true; }
    if (path === '/api/v1/reader-views/order') {
      state.views = (body.ids as string[]).map(id => state.views.find(view => view.id === id)!);
      await route.fulfill({ json: { items: state.views } }); return true;
    }
    const view = state.views.find(item => path.endsWith(item.id))!;
    if (method === 'DELETE') { state.views = state.views.filter(item => item !== view); await route.fulfill({ json: { removed: true } }); return true; }
    view.name = body.name.trim();
    await route.fulfill({ json: view }); return true;
  });
  return state;
}

test('lists the saved views with the start view first and a summary of each filter', async ({ page }) => {
  await mockViews(page);
  await openGeneral(page);
  const region = page.getByRole('region', { name: 'Ansichten der Artikelliste' });
  await expect(region).toContainText('Die oberste ist die Startansicht beim Öffnen.');
  const items = region.getByRole('listitem');
  await expect(items).toHaveCount(3);
  await expect(items.nth(0)).toContainText('Startansicht · Ungelesen · Datum absteigend');
  await expect(items.nth(1)).toContainText('Favoriten · 2 Schlagwörter · Bewertung Signal aufsteigend');
  await expect(region.getByRole('button', { name: 'Ungelesen nach oben' })).toBeDisabled();
  await expect(region.getByRole('button', { name: 'Gelesen nach unten', exact: true })).toBeDisabled();
});

test('renames, reorders and deletes views; a failed write reloads the stored state', async ({ page }) => {
  const state = await mockViews(page);
  await openGeneral(page);
  const region = page.getByRole('region', { name: 'Ansichten der Artikelliste' });
  const names = () => region.getByRole('textbox').evaluateAll(inputs => inputs.map(input => (input as HTMLInputElement).value));

  const name = region.getByRole('textbox', { name: 'Name der Ansicht Gelesen' });
  await name.fill('  Archiv ');
  await name.press('Enter');
  await expect(region.getByRole('status')).toHaveText('Umbenannt in „Archiv“.');
  await expect.poll(names).toEqual(['Ungelesen', 'Favoriten nach Signal', 'Archiv']);

  await region.getByRole('button', { name: 'Favoriten nach Signal nach oben' }).click();
  await expect(region.getByRole('status')).toHaveText('„Favoriten nach Signal“ ist jetzt die Startansicht.');
  await expect.poll(names).toEqual(['Favoriten nach Signal', 'Ungelesen', 'Archiv']);
  await expect(region.getByRole('listitem').first()).toContainText('Startansicht ·');

  state.failNext = true;
  await region.getByRole('button', { name: 'Archiv nach oben' }).click();
  await expect(region.getByRole('alert')).toContainText('View write failed');
  await expect.poll(names).toEqual(['Favoriten nach Signal', 'Ungelesen', 'Archiv']);

  page.once('dialog', dialog => dialog.accept());
  await region.getByRole('button', { name: 'Ungelesen löschen' }).click();
  await expect(region.getByRole('status')).toHaveText('Ansicht „Ungelesen“ gelöscht.');
  await expect.poll(names).toEqual(['Favoriten nach Signal', 'Archiv']);
  expect(state.writes).toEqual([`PATCH /${viewId(3)}`, 'PUT /order', 'PUT /order', `DELETE /${viewId(1)}`]);
  expect(state.views.map(view => view.name)).toEqual(['Favoriten nach Signal', 'Archiv']);
});

test('half-life: failure keeps the input and focus, success saves; offline disables the forms', async ({ page, context }) => {
  let halfLife = 90;
  let failHalfLife = true;
  const writes: unknown[] = [];
  await mockSettingsApi(page, async (route, path, method) => {
    if (path !== '/api/v1/settings/preferences') return false;
    if (method === 'PATCH') {
      if (failHalfLife) { failHalfLife = false; await route.fulfill({ status: 500, json: { error: { message: 'Half-life failed' } } }); return true; }
      halfLife = route.request().postDataJSON().halfLifeDays; writes.push(halfLife);
    }
    await route.fulfill({ json: { halfLifeDays: halfLife } });
    return true;
  });
  await openGeneral(page);
  const field = page.getByLabel('Halbwertszeit der Stimmen (Tage)');
  await expect(field).toHaveValue('90');
  await field.fill('30');
  await page.keyboard.press('Tab');
  const save = page.getByRole('button', { name: 'Halbwertszeit speichern' });
  await expect(save).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('alert')).toContainText('Half-life failed');
  await expect(field).toHaveValue('30');
  await expect(save).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByText('Halbwertszeit gespeichert.')).toBeVisible();
  await expect(save).toBeFocused();
  expect(writes).toEqual([30]);
  await context.setOffline(true);
  await expect(page.getByText(/Offline\. Einstellungen/)).toBeVisible();
  await expect(save).toBeDisabled();
  await context.setOffline(false);
  await expect(save).toBeEnabled();
});

test('rejects a non-positive half-life without a request', async ({ page }) => {
  let patches = 0;
  await mockSettingsApi(page, async (route, path, method) => {
    if (path === '/api/v1/settings/preferences' && method === 'PATCH') { patches++; await route.fulfill({ json: { halfLifeDays: 1 } }); return true; }
    return false;
  });
  await openGeneral(page);
  await page.getByLabel('Halbwertszeit der Stimmen (Tage)').fill('0');
  await page.getByRole('button', { name: 'Halbwertszeit speichern' }).click();
  await expect(page.getByRole('alert')).toContainText('Die Halbwertszeit muss größer als null sein.');
  expect(patches).toBe(0);
});

test('a failed views load shows the error until retried', async ({ page }) => {
  // The reader also reads the views on app start; only the first read from the settings page fails.
  let failNext = false;
  await mockSettingsApi(page, async (route, path, method) => {
    if (path !== '/api/v1/reader-views' || method !== 'GET') return false;
    if (failNext) { failNext = false; await route.fulfill({ status: 500, json: { error: { message: 'Views read failed' } } }); return true; }
    await route.fulfill({ json: { items: [{ id: viewId(1), name: 'Ungelesen', filters: viewFilters() }] } });
    return true;
  });
  const startViews = page.waitForResponse(response => response.url().endsWith('/api/v1/reader-views'));
  await page.goto('/');
  await startViews;
  failNext = true;
  await page.getByRole('button', { name: 'Einstellungen', exact: true }).click();
  const region = page.getByRole('region', { name: 'Ansichten der Artikelliste' });
  await expect(region.getByRole('alert')).toContainText('Views read failed');
  await region.getByRole('button', { name: 'Erneut laden' }).click();
  await expect(region.getByRole('alert')).toHaveCount(0);
  await expect(region.getByRole('textbox', { name: 'Name der Ansicht Ungelesen' })).toBeEnabled();
});

/** Counts parsed settings reads, so a test can wait until a held-back response was processed. */
const countSettingsReads = () => {
  const originalFetch = window.fetch;
  window.fetch = async (...args) => {
    const response = await originalFetch(...args);
    if (String(args[0]).endsWith('/api/v1/settings/preferences') && (!args[1]?.method || args[1].method === 'GET')) {
      const originalJson = response.json.bind(response);
      response.json = () => originalJson().then(value => {
        setTimeout(() => { document.documentElement.dataset.settingsReads = String(Number(document.documentElement.dataset.settingsReads || 0) + 1); }, 0);
        return value;
      });
    }
    return response;
  };
};

for (const staleFails of [false, true]) {
  test(`older settings GET ${staleFails ? 'failure' : 'success'} cannot replace a confirmed save`, async ({ page, context }) => {
    let release!: () => void;
    const blocked = new Promise<void>(resolve => { release = resolve; });
    let getCount = 0;
    let patchBody: unknown;
    await page.addInitScript(countSettingsReads);
    await mockSettingsApi(page, async (route, path, method) => {
      if (path !== '/api/v1/settings/preferences') return false;
      if (method === 'PATCH') { patchBody = route.request().postDataJSON(); await route.fulfill({ json: { halfLifeDays: 30 } }); return true; }
      // Read 2 starts after the first load (offline/online) and is held back until after the save.
      if (++getCount === 2) await blocked;
      if (getCount === 2 && staleFails) await route.fulfill({ status: 500, json: { error: { message: 'Stale load failed' } } });
      else await route.fulfill({ json: { halfLifeDays: 90 } });
      return true;
    });
    try {
      await openGeneral(page);
      const halfLife = page.getByLabel('Halbwertszeit der Stimmen (Tage)');
      await expect(halfLife).toHaveValue('90');
      await context.setOffline(true);
      await expect(page.getByText(/Offline\. Einstellungen/)).toBeVisible();
      await context.setOffline(false);
      await expect.poll(() => getCount).toBe(2);
      await halfLife.fill('30');
      await page.getByRole('button', { name: 'Halbwertszeit speichern' }).click();
      await expect(page.getByRole('status').filter({ hasText: 'Halbwertszeit gespeichert.' })).toBeVisible();
      expect(patchBody).toEqual({ halfLifeDays: 30 });
      release();
      await expect.poll(() => page.locator('html').getAttribute('data-settings-reads')).toBe('2');
      await expect(halfLife).toHaveValue('30');
      await expect(page.getByRole('status').filter({ hasText: 'Halbwertszeit gespeichert.' })).toBeVisible();
      await expect(page.getByRole('alert')).toHaveCount(0);
      await expect(halfLife).toBeEnabled();
    } finally { release(); }
  });
}

for (const staleFails of [false, true]) {
  test(`settings GET ${staleFails ? 'failure' : 'success'} during a pending half-life save is ignored`, async ({ page, context }) => {
    let releasePatch!: () => void;
    let patchStarted!: () => void;
    const blockedPatch = new Promise<void>(resolve => { releasePatch = resolve; });
    const patchPending = new Promise<void>(resolve => { patchStarted = resolve; });
    let getCount = 0;
    let patchBody: unknown;
    await page.addInitScript(countSettingsReads);
    await mockSettingsApi(page, async (route, path, method) => {
      if (path !== '/api/v1/settings/preferences') return false;
      if (method === 'PATCH') { patchBody = route.request().postDataJSON(); patchStarted(); await blockedPatch; await route.fulfill({ json: { halfLifeDays: 30 } }); return true; }
      if (++getCount === 2 && staleFails) await route.fulfill({ status: 500, json: { error: { message: 'Stale load failed' } } });
      else await route.fulfill({ json: { halfLifeDays: 90 } });
      return true;
    });
    try {
      await openGeneral(page);
      const halfLife = page.getByLabel('Halbwertszeit der Stimmen (Tage)');
      await expect(halfLife).toHaveValue('90');
      await halfLife.fill('30');
      await page.getByRole('button', { name: 'Halbwertszeit speichern' }).click();
      await patchPending;
      expect(patchBody).toEqual({ halfLifeDays: 30 });
      await context.setOffline(true);
      await expect(page.getByText(/Offline\. Einstellungen/)).toBeVisible();
      await context.setOffline(false);
      await expect.poll(() => getCount).toBe(2);
      await expect.poll(() => page.locator('html').getAttribute('data-settings-reads')).toBe('2');
      await expect(halfLife).toHaveValue('30');
      await expect(halfLife).toBeDisabled();
      await expect(page.getByRole('alert')).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Erneut laden' })).toHaveCount(0);
      releasePatch();
      await expect(page.getByRole('status').filter({ hasText: 'Halbwertszeit gespeichert.' })).toBeVisible();
      await expect(halfLife).toHaveValue('30');
      await expect(halfLife).toBeEnabled();
      await expect(page.getByRole('alert')).toHaveCount(0);
    } finally { releasePatch(); }
  });
}

for (const fails of [false, true]) {
  test(`half-life ${fails ? 'failure' : 'success'} preserves focus moved during the request`, async ({ page }) => {
    let release!: () => void;
    let started!: () => void;
    const blocked = new Promise<void>(resolve => { release = resolve; });
    const requestStarted = new Promise<void>(resolve => { started = resolve; });
    await mockSettingsApi(page, async (route, path, method) => {
      if (path !== '/api/v1/settings/preferences' || method !== 'PATCH') return false;
      started();
      await blocked;
      await route.fulfill(fails ? { status: 500, json: { error: { message: 'Write failed' } } } : { json: { halfLifeDays: 30 } });
      return true;
    });
    try {
      await openGeneral(page);
      await page.getByLabel('Halbwertszeit der Stimmen (Tage)').fill('30');
      await page.keyboard.press('Tab');
      await expect(page.getByRole('button', { name: 'Halbwertszeit speichern' })).toBeFocused();
      await page.keyboard.press('Enter');
      await requestStarted;
      // The form is disabled during the request; moving back lands on the tab panel (nothing follows the form).
      await page.keyboard.press('Shift+Tab');
      const movedTo = await page.locator(':focus').elementHandle();
      expect(movedTo).not.toBeNull();
      expect(await movedTo!.evaluate(element => element.tagName)).not.toBe('BODY');
      release();
      await expect(page.getByText(fails ? 'Write failed' : 'Halbwertszeit gespeichert.', { exact: !fails })).toBeVisible();
      await expect.poll(() => movedTo!.evaluate(element => element === document.activeElement)).toBe(true);
    } finally { release(); }
  });
}
