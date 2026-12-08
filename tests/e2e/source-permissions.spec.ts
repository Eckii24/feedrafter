import { test, expect } from '@playwright/test';
import { mockSettingsApi } from '../helpers/settings-api';


test('manages source fallback permission and exact-host rules with retry, refresh and offline protection', async ({ page, context }) => {
  const source = { id: 'source/1', contextId: 'context', externalFeedId: 'feed-42', title: 'News', override: null as boolean | null };
  const hostRules = [{ host: 'youtube.com', allowed: true }];
  const writes: { method: string; path: string; body: unknown }[] = [];
  let reads = 0;
  let failRead = true;
  let failWrite = true;
  let failRefresh = false;
  let releaseWrite!: () => void;
  let writeStarted!: () => void;
  const blockedWrite = new Promise<void>(resolve => { releaseWrite = resolve; });
  const pendingWrite = new Promise<void>(resolve => { writeStarted = resolve; });
  await mockSettingsApi(page, async (route, path, method) => {
    if (path === '/api/v1/settings/source-permissions') {
      reads++;
      if (failRead || failRefresh) { failRead = false; failRefresh = false; await route.fulfill({ status: 500, json: { error: { message: 'Read failed' } } }); return true; }
      await route.fulfill({ json: { sources: [source], hostRules } });
      return true;
    }
    if (path === '/api/v1/settings/sources') {
      await route.fulfill({ json: { items: [{ id: source.id, title: 'News', articleCount: 3, unreadCount: 1, defaultCategory: null, defaultTags: [], manualOffset: 0 }] } });
      return true;
    }
    if (path === '/api/v1/sources/source%2F1/fallback-permission') {
      const body = route.request().postDataJSON() as { override: boolean | null };
      writes.push({ path, method, body });
      if (failWrite) { failWrite = false; await route.fulfill({ status: 500, json: { error: { message: 'Write failed' } } }); return true; }
      if (body.override === true) { writeStarted(); await blockedWrite; failRefresh = true; }
      source.override = body.override;
      await route.fulfill({ json: { ok: true } });
      return true;
    }
    if (path === '/api/v1/settings/source-permissions/host') {
      const body = route.request().postDataJSON() as { host: string; allowed: boolean };
      writes.push({ path, method, body });
      hostRules.push({ host: body.host.toLowerCase(), allowed: body.allowed });
      await route.fulfill({ json: hostRules[hostRules.length - 1] });
      return true;
    }
    return false;
  });
  try {
    await page.goto('/');
    await page.getByRole('button', { name: 'Einstellungen', exact: true }).click();
    await page.getByRole('tab', { name: 'Quellen', exact: true }).click();
    const section = page.getByRole('region', { name: 'Quellen' });
    await expect(section.getByRole('alert')).toContainText('Read failed');
    await section.getByRole('button', { name: 'Erneut laden' }).click();
    await section.getByRole('button', { name: /^News/ }).click();
    await expect(section.getByText('youtube.com')).toBeVisible();
    const values = section.getByRole('group', { name: 'News', exact: true });
    await expect(values).toContainText('Fallback-FreigabeStandardregel');
    const edit = values.getByRole('button', { name: 'Bearbeiten', exact: true });
    const editor = page.getByRole('dialog', { name: 'Quelle bearbeiten: News' });
    const select = editor.getByLabel('Fallback-Freigabe', { exact: true });
    const save = editor.getByRole('button', { name: 'Speichern', exact: true });
    await edit.click();
    await select.selectOption('allow');
    await save.click();
    // A failed write keeps the dialog open with the choice.
    await expect(editor.getByRole('alert')).toContainText('Write failed');
    await expect(select).toHaveValue('allow');
    await expect(save).toBeEnabled();
    await save.click();
    await pendingWrite;
    await expect(select).toBeDisabled();
    releaseWrite();
    // The write succeeded and closed the dialog; the refresh after it failed and blocks further edits.
    await expect(editor).toHaveCount(0);
    await expect(section.getByRole('alert')).toContainText('Read failed');
    await expect(edit).toBeDisabled();
    await expect(section.getByRole('button', { name: 'Host-Regel hinzufügen' })).toBeDisabled();
    await section.getByRole('button', { name: 'Erneut laden' }).click();
    await expect(values).toContainText('Fallback-FreigabeErlaubt');
    await edit.click();
    await expect(select).toHaveValue('allow');
    await select.selectOption('deny');
    await save.click();
    await expect(section.getByRole('status').filter({ hasText: 'News: gespeichert (Fallback-Freigabe).' })).toBeVisible();
    await expect(values).toContainText('Fallback-FreigabeVerboten');
    await edit.click();
    await select.selectOption('inherit');
    await save.click();
    await expect(editor).toHaveCount(0);
    await expect(values).toContainText('Fallback-FreigabeStandardregel');
    await section.getByRole('button', { name: 'Host-Regel hinzufügen' }).click();
    const hostDialog = page.getByRole('dialog', { name: 'Neue Host-Regel' });
    await expect(hostDialog.getByLabel('Exakter Host')).toBeFocused();
    await hostDialog.getByLabel('Exakter Host').fill('Example.COM');
    await hostDialog.getByLabel('Freigabe', { exact: true }).selectOption('deny');
    await hostDialog.getByRole('button', { name: 'Host-Regel speichern' }).click();
    await expect(hostDialog).toHaveCount(0);
    await expect(section.getByText('example.com')).toBeVisible();
    expect(reads).toBeGreaterThanOrEqual(6);
    expect(writes).toEqual([
      { path: '/api/v1/sources/source%2F1/fallback-permission', method: 'PATCH', body: { override: true } },
      { path: '/api/v1/sources/source%2F1/fallback-permission', method: 'PATCH', body: { override: true } },
      { path: '/api/v1/sources/source%2F1/fallback-permission', method: 'PATCH', body: { override: false } },
      { path: '/api/v1/sources/source%2F1/fallback-permission', method: 'PATCH', body: { override: null } },
      { path: '/api/v1/settings/source-permissions/host', method: 'PUT', body: { host: 'Example.COM', allowed: false } },
    ]);
    await edit.click();
    await select.selectOption('allow');
    await context.setOffline(true);
    await expect(save).toBeDisabled();
    await expect(section.getByRole('button', { name: 'Host-Regel hinzufügen' })).toBeDisabled();
    await context.setOffline(false);
    await expect(select).toBeEnabled();
    await expect(select).toHaveValue('allow');
    expect(writes).toHaveLength(5);
  } finally { releaseWrite(); }
});

test('numbers sources that share a title, shows no technical IDs and saves the selected one', async ({ page }) => {
  const sources = [
    { id: '11111111-1111-4111-8111-111111111111', contextId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1', externalFeedId: 'feed/42', title: 'News', override: null as boolean | null },
    { id: '22222222-2222-4222-8222-222222222222', contextId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2', externalFeedId: 'feed/42', title: 'News', override: null as boolean | null },
  ];
  const writes: { method: string; path: string; body: unknown }[] = [];
  await mockSettingsApi(page, async (route, path, method) => {
    if (path === '/api/v1/settings/source-permissions') {
      await route.fulfill({ json: { sources, hostRules: [] } });
      return true;
    }
    if (path === '/api/v1/settings/sources') {
      await route.fulfill({ json: { items: sources.map(item => ({ id: item.id, title: 'News', articleCount: 0, unreadCount: 0, defaultCategory: null, defaultTags: [], manualOffset: 0 })) } });
      return true;
    }
    if (path.startsWith('/api/v1/sources/') && path.endsWith('/fallback-permission')) {
      const body = route.request().postDataJSON() as { override: boolean | null };
      writes.push({ method, path, body });
      const source = sources.find(item => path === `/api/v1/sources/${item.id}/fallback-permission`);
      if (!source) { await route.fulfill({ status: 404 }); return true; }
      source.override = body.override;
      await route.fulfill({ json: { ok: true } });
      return true;
    }
    return false;
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'Einstellungen', exact: true }).click();
  await page.getByRole('tab', { name: 'Quellen', exact: true }).click();
  const section = page.getByRole('region', { name: 'Quellen' });
  await expect(section.getByRole('button', { name: /^News \(1\)/ })).toBeVisible();
  await expect(section.getByRole('button', { name: /^News \(2\)/ })).toBeVisible();
  await expect(section.getByText(/feed\/42|aaaaaaaa|11111111|22222222/)).toHaveCount(0);
  await section.getByRole('button', { name: /^News \(2\)/ }).click();
  await section.getByRole('group', { name: 'News (2)', exact: true }).getByRole('button', { name: 'Bearbeiten', exact: true }).click();
  const editor = page.getByRole('dialog', { name: 'Quelle bearbeiten: News (2)' });
  const select = editor.getByLabel('Fallback-Freigabe', { exact: true });
  const save = editor.getByRole('button', { name: 'Speichern', exact: true });
  await expect(select).toHaveValue('inherit');
  await expect(save).toBeDisabled();
  await select.selectOption('allow');
  await save.click();
  await expect(section.getByRole('status').filter({ hasText: 'News (2): gespeichert (Fallback-Freigabe).' })).toBeVisible();
  await expect(section.getByRole('group', { name: 'News (2)', exact: true })).toContainText('Fallback-FreigabeErlaubt');
  await section.getByRole('button', { name: /^News \(1\)/ }).click();
  await expect(section.getByRole('group', { name: 'News (1)', exact: true })).toContainText('Fallback-FreigabeStandardregel');
  expect(writes).toEqual([{ method: 'PATCH', path: `/api/v1/sources/${sources[1].id}/fallback-permission`, body: { override: true } }]);
});
