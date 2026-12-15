import { test, expect, type Page } from '@playwright/test';
import { integrationStatus, mockSettingsApi } from '../helpers/settings-api';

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
  await expect(page.getByRole('region', { name: 'Ansichten der Artikelliste' })).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Präferenzen aus Stimmen und Signalen' })).toBeVisible();
});

test('settings tab survives reload; Back restores reader and Forward restores the same tab', async ({ page }) => {
  await mockSettingsApi(page);
  await openGeneral(page);
  const sources = page.getByRole('tab', { name: 'Quellen', exact: true });
  await sources.click();
  await expect(page).toHaveURL(/#settings\/sources$/);
  await page.reload();
  await expect(sources).toHaveAttribute('aria-selected', 'true');
  await page.goBack();
  await expect(page.getByRole('button', { name: 'Einstellungen', exact: true })).toBeVisible();
  await expect(page).toHaveURL(/\/$/);
  await page.goForward();
  await expect(sources).toHaveAttribute('aria-selected', 'true');
});

test('direct settings link returns to the reader without leaving the app', async ({ page }) => {
  await mockSettingsApi(page);
  await page.goto('/?title=Linux#settings/sources');
  await expect(page.getByRole('tab', { name: 'Quellen', exact: true })).toHaveAttribute('aria-selected', 'true');
  await page.getByRole('button', { name: '← Zurück zur Liste', exact: true }).click();
  await expect(page).toHaveURL(/\?title=Linux$/);
  await expect(page.getByRole('button', { name: 'Einstellungen', exact: true })).toBeFocused();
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

test('signal strengths: all eight load, a sign error stays local, a save sends them together', async ({ page }) => {
  let weights = { target: 5, article: 3, summaryOpened: 0.5, contentOpened: 0.5, favorite: 1, bookmark: 1.5, outbox: 1.5, skip: -1 };
  const patches: unknown[] = [];
  await mockSettingsApi(page, async (route, path, method) => {
    if (path !== '/api/v1/settings/preferences') return false;
    if (method === 'PATCH') { const body = route.request().postDataJSON(); patches.push(body); weights = { ...weights, ...body.weights }; }
    await route.fulfill({ json: { halfLifeDays: 90, weights } });
    return true;
  });
  await openGeneral(page);
  const form = page.getByRole('form', { name: 'Stärke der Signale' });
  await expect(form.getByRole('spinbutton', { name: 'Artikel 👍/👎' })).toHaveValue('3');
  await expect(form.getByRole('spinbutton', { name: 'Gelesen ohne Öffnen' })).toHaveValue('-1');
  await expect(form.getByRole('spinbutton')).toHaveCount(8);
  // A positive skip is refused by the field's own range before any request.
  const skip = form.getByRole('spinbutton', { name: 'Gelesen ohne Öffnen' });
  await skip.fill('2');
  await form.getByRole('button', { name: 'Stärken speichern' }).click();
  expect(await skip.evaluate(input => (input as HTMLInputElement).validity.rangeOverflow)).toBe(true);
  expect(patches).toEqual([]);
  await form.getByRole('spinbutton', { name: 'Gelesen ohne Öffnen' }).fill('-2');
  await form.getByRole('spinbutton', { name: 'Zusammenfassung geöffnet' }).fill('0');
  await form.getByRole('spinbutton', { name: 'Rohtext geöffnet', exact: true }).fill('0.25');
  await form.getByRole('button', { name: 'Stärken speichern' }).click();
  await expect(form.getByText('Stärken gespeichert.')).toBeVisible();
  expect(patches).toEqual([{ weights: { target: 5, article: 3, summaryOpened: 0, contentOpened: 0.25, favorite: 1, bookmark: 1.5, outbox: 1.5, skip: -2 } }]);
  await expect(form.getByRole('spinbutton', { name: 'Gelesen ohne Öffnen' })).toHaveValue('-2');
});

test('390px: the settings tabs stay on one row that scrolls sideways; the selected tab is in view', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockSettingsApi(page);
  await page.goto('/#settings/processing');
  const tabs = page.getByRole('tab');
  await expect(tabs).toHaveCount(5);
  const tops = await tabs.evaluateAll(items => items.map(item => item.getBoundingClientRect().top));
  expect(new Set(tops).size).toBe(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await expect(page.getByRole('tab', { name: 'KI & Limits' })).toBeInViewport({ ratio: 1 });
});

test('unsaved settings: leaving asks first (button, browser Back, closing); saved or reverted edits leave freely', async ({ page }) => {
  await mockSettingsApi(page, async (route, path) => {
    if (path !== '/api/v1/settings/preferences') return false;
    await route.fulfill({ json: { halfLifeDays: 90 } });
    return true;
  });
  await openGeneral(page);
  const field = page.getByLabel('Halbwertszeit der Stimmen (Tage)');
  const back = page.getByRole('button', { name: '← Zurück zur Liste', exact: true });
  const ask = page.getByRole('alertdialog', { name: 'Ungespeicherte Änderungen verwerfen?' });
  await expect(field).toHaveValue('90');
  await field.fill('30');

  await back.click();
  await ask.getByRole('button', { name: 'Abbrechen' }).click();
  await expect(field).toHaveValue('30');
  await expect(back).toBeFocused();

  await page.goBack();
  await expect(ask).toBeVisible();
  await expect(page).toHaveURL(/#settings\/general$/);
  await ask.getByRole('button', { name: 'Abbrechen' }).click();
  await expect(field).toHaveValue('30');

  let unloadAsked = false;
  page.once('dialog', dialog => { unloadAsked = dialog.type() === 'beforeunload'; void dialog.dismiss(); });
  await page.close({ runBeforeUnload: true });
  await expect.poll(() => unloadAsked).toBe(true);

  await page.goBack();
  await ask.getByRole('button', { name: 'Verwerfen' }).click();
  await expect(page.getByRole('button', { name: 'Einstellungen', exact: true })).toBeVisible();
  await expect(page).toHaveURL(/\/$/);

  // Back to the same value: nothing is unsaved, so the list is reached without a question.
  await page.getByRole('button', { name: 'Einstellungen', exact: true }).click();
  await field.fill('30');
  await field.fill('90');
  await back.click();
  await expect(ask).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Einstellungen', exact: true })).toBeVisible();
});

test('Integrationen: an own Karakeep access sends the token once and never shows it again', async ({ page }) => {
  const puts: unknown[] = [];
  await mockSettingsApi(page, async (route, path, method) => {
    if (path === '/api/v1/settings/integrations/karakeep' && method === 'PUT') {
      const body = route.request().postDataJSON() as { mode: string; baseUrl: string };
      puts.push(body);
      await route.fulfill({ json: { ...integrationStatus, restarting: true, karakeep: { ...integrationStatus.karakeep, mode: body.mode, baseUrl: body.baseUrl, secretSaved: true } } });
      return true;
    }
    return false;
  });
  await openGeneral(page);
  const form = page.getByRole('form', { name: 'Karakeep' });
  await expect(form.getByLabel('Zugang')).toHaveValue('environment');
  await form.getByLabel('Zugang').selectOption('settings');
  const save = form.getByRole('button', { name: 'Karakeep speichern' });
  await form.getByLabel('Adresse').fill('https://kk.example');
  await expect(save).toBeDisabled();
  await form.getByLabel('API-Token').fill('geheim');
  await save.click();
  await expect(form).toContainText('Karakeep-Zugang gespeichert.');
  expect(puts).toEqual([{ mode: 'settings', baseUrl: 'https://kk.example', token: 'geheim' }]);
  await expect(form.getByLabel('API-Token')).toHaveValue('');
  await expect(form.getByLabel('API-Token')).toHaveAttribute('placeholder', /gespeichert/);
  await expect(page.getByRole('status').filter({ hasText: 'starten neu' })).toBeVisible();
});

test('Aufbereitung: thresholds are edited in percent and saved as shares', async ({ page }) => {
  let saved: unknown;
  await mockSettingsApi(page, async (route, path, method) => {
    if (path === '/api/v1/settings/formatting' && method === 'PUT') {
      saved = route.request().postDataJSON();
      const body = saved as { prompt: string; kept: number; keptTranscript: number; added: number };
      await route.fulfill({ json: { ...body, defaultPrompt: 'Formatiere.', custom: false, defaults: { kept: 0.9, keptTranscript: 0.8, added: 0.08 } } });
      return true;
    }
    return false;
  });
  await page.goto('/#settings/scores');
  const section = page.getByRole('region', { name: 'Aufbereitung' });
  await section.getByLabel('Wörter behalten, mindestens (%)').fill('85');
  await section.getByRole('button', { name: 'Speichern' }).click();
  await expect(section).toContainText('Einstellungen der Aufbereitung gespeichert.');
  expect(saved).toEqual({ prompt: 'Formatiere.', kept: 0.85, keptTranscript: 0.8, added: 0.08 });
});
