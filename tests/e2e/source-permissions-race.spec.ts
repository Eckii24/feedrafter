import { test, expect } from '@playwright/test';
import { mockSettingsApi } from '../helpers/settings-api';

test('reconnect during post-save refresh does not discard its result or strand loading', async ({ page }) => {
  let reads = 0;
  let release!: () => void;
  let started!: () => void;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  const refreshStarted = new Promise<void>(resolve => { started = resolve; });
  await mockSettingsApi(page, async (route, path) => {
    if (path === '/api/v1/settings/source-permissions') {
      const count = ++reads;
      if (count === 2) { started(); await blocked; }
      await route.fulfill({ json: { sources: [{ id: 's', contextId: 'c', externalFeedId: 'f', title: 'News', override: count === 1 ? null : true }], hostRules: [] } });
      return true;
    }
    if (path === '/api/v1/settings/sources') {
      await route.fulfill({ json: { items: [{ id: 's', title: 'News', articleCount: 0, unreadCount: 0, defaultCategory: null, defaultTags: [], manualOffset: 0 }] } });
      return true;
    }
    if (path === '/api/v1/sources/s/fallback-permission') {
      await route.fulfill({ json: { ok: true } });
      return true;
    }
    return false;
  });
  try {
    await page.goto('/');
    await page.getByRole('button', { name: 'Einstellungen', exact: true }).click();
    await page.getByRole('tab', { name: 'Quellen & Import', exact: true }).click();
    const section = page.getByRole('region', { name: 'Quellen' });
    await section.getByRole('button', { name: /^News/ }).click();
    const select = section.getByLabel('Fallback-Freigabe', { exact: true });
    await select.selectOption('allow');
    await section.getByRole('button', { name: 'Speichern', exact: true }).click();
    await refreshStarted;
    await page.evaluate(() => window.dispatchEvent(new Event('offline')));
    await expect(section.getByText(/Offline/)).toBeVisible();
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await expect(section.getByText(/Offline/)).toHaveCount(0);
    release();
    await expect(section.getByRole('status').filter({ hasText: 'News: gespeichert (Fallback-Freigabe).' })).toBeVisible();
    await expect(select).toBeEnabled();
    await expect(select).toHaveValue('allow');
    await expect(section.getByText('Quellen werden geladen…')).toHaveCount(0);
    expect(reads).toBe(2);
  } finally { release(); }
});
