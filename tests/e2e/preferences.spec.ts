import { test, expect } from '@playwright/test';
import { mockSettingsApi } from '../helpers/settings-api';

const openPreferences = async (page: import('@playwright/test').Page) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Einstellungen', exact: true }).click();
  await page.getByRole('tab', { name: 'Präferenzen' }).click();
};

test('manages half-life and tag preferences, paginates and merges selected tags', async ({ page, context }) => {
  const tags = [
    { id: 'a', label: 'Alpha', positive: 3, negative: 1, weight: 1.5, manualOffset: 0 },
    { id: 'b', label: 'Beta', positive: 2, negative: 0, weight: 2, manualOffset: 0 },
  ];
  let halfLife = 90;
  let mergeBody: unknown;
  let failOffset = true;
  let failHalfLife = true;
  let failMerge = true;
  const queries: string[] = [];
  const writes: string[] = [];
  await mockSettingsApi(page, async (route, path, method) => {
    if (path === '/api/v1/settings/preferences') {
      if (method === 'PATCH') {
        if (failHalfLife) { failHalfLife = false; await route.fulfill({ status: 500, json: { error: { message: 'Half-life failed' } } }); return true; }
        halfLife = route.request().postDataJSON().halfLifeDays; writes.push('half-life');
      }
      await route.fulfill({ json: { halfLifeDays: halfLife } });
      return true;
    }
    if (path === '/api/v1/preferences/tags') {
      const url = new URL(route.request().url());
      queries.push(url.search);
      const items = url.searchParams.has('cursor') ? tags.slice(1) : tags.slice(0, 1);
      await route.fulfill({ json: { items, nextCursor: !url.searchParams.has('cursor') && tags.length > 1 ? 'next' : null, asOf: '2026-01-01T00:00:00.000Z', halfLifeDays: halfLife } });
      return true;
    }
    if (path === '/api/v1/tags/a/preference') {
      if (failOffset) { failOffset = false; await route.fulfill({ status: 500, json: { error: { message: 'Offset failed' } } }); return true; }
      tags[0]!.manualOffset = route.request().postDataJSON().manualOffset; writes.push('tag offset');
      await route.fulfill({ json: { id: 'a', manualOffset: tags[0]!.manualOffset } });
      return true;
    }
    if (path === '/api/v1/tags/merge') {
      if (failMerge) { failMerge = false; await route.fulfill({ status: 409, json: { error: { message: 'Tags cannot be merged' } } }); return true; }
      mergeBody = route.request().postDataJSON(); writes.push('merge'); tags.splice(1, 1);
      await route.fulfill({ json: { ok: true } });
      return true;
    }
    return false;
  });
  await openPreferences(page);
  const tagSection = page.getByRole('region', { name: 'Schlagwort-Präferenzen' });
  await expect(tagSection.getByText(/Positive Stimmen: 3; Negative Stimmen: 1; Gewicht: 1.5/)).toBeVisible();
  await page.getByLabel('Halbwertszeit der Stimmen (Tage)').fill('30');
  await page.keyboard.press('Tab');
  const saveHalfLife = page.getByRole('button', { name: 'Halbwertszeit speichern' });
  await expect(saveHalfLife).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('alert')).toContainText('Half-life failed');
  await expect(saveHalfLife).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByText('Halbwertszeit gespeichert.')).toBeVisible();
  await expect(saveHalfLife).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(tagSection.getByLabel('Schlagwörter suchen')).toBeFocused();
  expect(halfLife).toBe(30);
  await tagSection.getByLabel('Manueller Offset für Alpha').fill('1.25');
  await tagSection.getByRole('button', { name: 'Offset speichern für Alpha' }).click();
  await expect(tagSection.getByRole('alert')).toContainText('Offset failed');
  await expect(tagSection.getByLabel('Manueller Offset für Alpha')).toHaveValue('1.25');
  await tagSection.getByRole('button', { name: 'Offset speichern für Alpha' }).click();
  await expect(tagSection.getByText('Manueller Offset gespeichert.')).toBeVisible();
  expect(tags[0]!.manualOffset).toBe(1.25);
  await tagSection.getByLabel('Schlagwörter suchen').fill('alp');
  await tagSection.getByRole('button', { name: 'Suchen' }).click();
  await tagSection.getByLabel('Sortierung').selectOption('weight');
  await tagSection.getByLabel('Richtung').selectOption('desc');
  await expect.poll(() => queries.some(q => q.includes('query=alp') && q.includes('sort=weight') && q.includes('direction=desc'))).toBe(true);
  await tagSection.getByLabel('Alpha zum Zusammenführen auswählen').check();
  await tagSection.getByRole('button', { name: 'Weiter →' }).click();
  await tagSection.getByLabel('Beta zum Zusammenführen auswählen').check();
  await tagSection.getByRole('button', { name: '← Zurück' }).click();
  await expect(tagSection.getByLabel('Alpha zum Zusammenführen auswählen')).toBeChecked();
  await tagSection.getByLabel('Ziel: Alpha').check();
  page.once('dialog', dialog => dialog.dismiss());
  await tagSection.getByRole('button', { name: 'Schlagwörter zusammenführen' }).click();
  expect(mergeBody).toBeUndefined();
  page.once('dialog', dialog => dialog.accept());
  await tagSection.getByRole('button', { name: 'Schlagwörter zusammenführen' }).focus();
  await page.keyboard.press('Enter');
  await expect(tagSection.getByRole('alert')).toContainText('Tags cannot be merged');
  await expect(tagSection.getByLabel('Ziel: Alpha')).toBeChecked();
  await expect(tagSection.getByRole('button', { name: 'Schlagwörter zusammenführen' })).toBeFocused();
  page.once('dialog', dialog => dialog.accept());
  await page.keyboard.press('Enter');
  await expect(tagSection.getByText('Schlagwörter zusammengeführt.')).toBeVisible();
  await expect(tagSection.getByRole('heading', { name: 'Schlagwort-Präferenzen' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(tagSection.getByLabel('Schlagwörter suchen')).toBeFocused();
  expect(mergeBody).toEqual({ targetId: 'a', sourceIds: ['b'] });
  await context.setOffline(true);
  await expect(page.getByText(/Offline\. Präferenzen/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Halbwertszeit speichern' })).toBeDisabled();
  expect(writes).toEqual(['half-life', 'tag offset', 'merge']);
  await context.setOffline(false);
  await page.getByRole('button', { name: 'Zurück zur Liste' }).click();
  await expect(page.getByRole('button', { name: 'Einstellungen', exact: true })).toBeFocused();
});

for (const staleFails of [false, true]) {
  test(`older settings GET ${staleFails ? 'failure' : 'success'} cannot replace a confirmed save`, async ({ page, context }) => {
    let release!: () => void;
    const blocked = new Promise<void>(resolve => { release = resolve; });
    let getCount = 0;
    let patchBody: unknown;
    await page.addInitScript(() => {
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
    });
    await mockSettingsApi(page, async (route, path, method) => {
      if (path !== '/api/v1/settings/preferences') return false;
      if (method === 'PATCH') {
        patchBody = route.request().postDataJSON();
        await route.fulfill({ json: { halfLifeDays: 30 } });
        return true;
      }
      const current = ++getCount;
      if (current !== 2) await blocked;
      if (current === 3 && staleFails) await route.fulfill({ status: 500, json: { error: { message: 'Stale load failed' } } });
      else await route.fulfill({ json: { halfLifeDays: 90 } });
      return true;
    });
    await page.goto('/');
    await page.getByRole('button', { name: 'Einstellungen', exact: true }).click();
    await page.getByRole('tab', { name: 'Präferenzen' }).click();
    await expect.poll(() => getCount).toBe(1);
    await page.getByRole('button', { name: 'Präferenzen erneut laden' }).click();
    const halfLife = page.getByLabel('Halbwertszeit der Stimmen (Tage)');
    await expect(halfLife).toHaveValue('90');
    await context.setOffline(true);
    await expect(page.getByText(/Offline\. Präferenzen/)).toBeVisible();
    await context.setOffline(false);
    await expect.poll(() => getCount).toBe(3);
    await halfLife.fill('30');
    await page.getByRole('button', { name: 'Halbwertszeit speichern' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Halbwertszeit gespeichert.' })).toBeVisible();
    expect(patchBody).toEqual({ halfLifeDays: 30 });
    release();
    await expect.poll(() => page.locator('html').getAttribute('data-settings-reads')).toBe('3');
    await expect(halfLife).toHaveValue('30');
    await expect(page.getByRole('status').filter({ hasText: 'Halbwertszeit gespeichert.' })).toBeVisible();
    await expect(page.getByRole('alert')).toHaveCount(0);
    await expect(halfLife).toBeEnabled();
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
    await page.addInitScript(() => {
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
    });
    await mockSettingsApi(page, async (route, path, method) => {
      if (path !== '/api/v1/settings/preferences') return false;
      if (method === 'PATCH') {
        patchBody = route.request().postDataJSON();
        patchStarted();
        await blockedPatch;
        await route.fulfill({ json: { halfLifeDays: 30 } });
        return true;
      }
      const current = ++getCount;
      if (current === 2 && staleFails) await route.fulfill({ status: 500, json: { error: { message: 'Stale load failed' } } });
      else await route.fulfill({ json: { halfLifeDays: 90 } });
      return true;
    });
    try {
      await page.goto('/');
      await page.getByRole('button', { name: 'Einstellungen', exact: true }).click();
      await page.getByRole('tab', { name: 'Präferenzen' }).click();
      const halfLife = page.getByLabel('Halbwertszeit der Stimmen (Tage)');
      await expect(halfLife).toHaveValue('90');
      await halfLife.fill('30');
      await page.getByRole('button', { name: 'Halbwertszeit speichern' }).click();
      await patchPending;
      expect(patchBody).toEqual({ halfLifeDays: 30 });
      await context.setOffline(true);
      await expect(page.getByText(/Offline\. Präferenzen/)).toBeVisible();
      await context.setOffline(false);
      await expect.poll(() => getCount).toBe(2);
      await expect.poll(() => page.locator('html').getAttribute('data-settings-reads')).toBe('2');
      await expect(halfLife).toHaveValue('30');
      await expect(halfLife).toBeDisabled();
      await expect(page.getByRole('alert')).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Präferenzen erneut laden' })).toHaveCount(0);
      releasePatch();
      await expect(page.getByRole('status').filter({ hasText: 'Halbwertszeit gespeichert.' })).toBeVisible();
      await expect(halfLife).toHaveValue('30');
      await expect(halfLife).toBeEnabled();
      await expect(page.getByRole('alert')).toHaveCount(0);
    } finally {
      releasePatch();
    }
  });
}

for (const action of ['half-life', 'merge'] as const) {
  for (const fails of [false, true]) {
    test(`${action} ${fails ? 'failure' : 'success'} preserves focus moved during request`, async ({ page }) => {
      let release!: () => void;
      let started!: () => void;
      const blocked = new Promise<void>(resolve => { release = resolve; });
      const requestStarted = new Promise<void>(resolve => { started = resolve; });
      const tags = [
        { id: 'a', label: 'Alpha', positive: 0, negative: 0, weight: 0, manualOffset: 0 },
        { id: 'b', label: 'Beta', positive: 0, negative: 0, weight: 0, manualOffset: 0 },
      ];
      await mockSettingsApi(page, async (route, path, method) => {
        if ((action === 'half-life' && path === '/api/v1/settings/preferences' && method === 'PATCH') || (action === 'merge' && path === '/api/v1/tags/merge')) {
          started();
          await blocked;
          await route.fulfill(fails ? { status: 500, json: { error: { message: 'Write failed' } } } : { json: action === 'merge' ? { ok: true } : { halfLifeDays: 30 } });
          return true;
        }
        if (path === '/api/v1/preferences/tags') {
          await route.fulfill({ json: { items: tags, nextCursor: null, asOf: '2026-01-01T00:00:00.000Z', halfLifeDays: 90 } });
          return true;
        }
        return false;
      });
      await page.goto('/');
      await page.getByRole('button', { name: 'Einstellungen', exact: true }).click();
      await page.getByRole('tab', { name: 'Präferenzen' }).click();
      if (action === 'half-life') {
        await page.getByLabel('Halbwertszeit der Stimmen (Tage)').fill('30');
        await page.keyboard.press('Tab');
        await expect(page.getByRole('button', { name: 'Halbwertszeit speichern' })).toBeFocused();
      } else {
        await page.getByLabel('Alpha zum Zusammenführen auswählen').check();
        await page.getByLabel('Beta zum Zusammenführen auswählen').check();
        await page.getByLabel('Ziel: Alpha').check();
        await page.getByRole('button', { name: 'Schlagwörter zusammenführen' }).focus();
        page.once('dialog', dialog => dialog.accept());
      }
      await page.keyboard.press('Enter');
      await requestStarted;
      await page.keyboard.press('Tab');
      const movedTo = await page.locator(':focus').elementHandle();
      expect(movedTo).not.toBeNull();
      expect(await movedTo!.evaluate(element => element.tagName)).not.toBe('BODY');
      release();
      await expect(page.getByText(fails ? 'Write failed' : action === 'merge' ? 'Schlagwörter zusammengeführt.' : 'Halbwertszeit gespeichert.', { exact: !fails })).toBeVisible();
      await expect.poll(() => movedTo!.evaluate(element => element === document.activeElement)).toBe(true);
    });
  }
}
