import { test, expect, type Locator, type Page } from '@playwright/test';
import { mockSettingsApi } from '../helpers/settings-api';

const id = (kind: number, n: number) => `${kind}0000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const fallbackId = '00000000-0000-4000-8000-000000000001';

type TagRow = { id: string; label: string; archivedAt: string | null; positive: number; negative: number; preference: number; signals: number; manualOffset: number; articleCount: number };
const tag = (n: number, label: string, extra: Partial<TagRow> = {}): TagRow => ({ id: id(4, n), label, archivedAt: null, positive: 0, negative: 0, preference: 0, signals: 0, manualOffset: 0, articleCount: 0, ...extra });

/** Stateful fake of the catalog endpoints; every write is recorded so tests can assert exact payloads. */
async function mockCatalog(page: Page, initial: { tags?: TagRow[]; pageSize?: number } = {}) {
  const tags = initial.tags ?? [tag(1, 'Alpha', { positive: 3, negative: 1, preference: 0.5, signals: 6, articleCount: 7 }), tag(2, 'Beta', { positive: 2, preference: 1, signals: 2 }), tag(3, 'Ruhend', { archivedAt: '2026-01-01T00:00:00.000Z' })];
  const categories = [
    { id: fallbackId, label: 'Nicht zugeordnet', archivedAt: null as string | null },
    { id: id(3, 1), label: 'Technik', archivedAt: null as string | null },
    { id: id(3, 2), label: 'Alt', archivedAt: '2026-01-01T00:00:00.000Z' },
  ];
  const pageSize = initial.pageSize ?? 50;
  const state = {
    tags, categories,
    queries: [] as URLSearchParams[],
    writes: [] as { method: string; path: string; body: unknown }[],
    fail: new Map<string, { status: number; message: string }>(),
    tagListReads: 0,
  };
  await mockSettingsApi(page, async (route, path, method) => {
    const body = method === 'GET' ? null : route.request().postDataJSON() as Record<string, unknown>;
    const key = `${method} ${path}`;
    if (body) state.writes.push({ method, path, body });
    const failure = state.fail.get(key);
    if (failure && body) { state.fail.delete(key); await route.fulfill({ status: failure.status, json: { error: { message: failure.message } } }); return true; }
    if (path === '/api/v1/preferences/tags') {
      state.tagListReads++;
      const params = new URL(route.request().url()).searchParams;
      state.queries.push(params);
      const query = (params.get('query') ?? '').toLowerCase();
      const hidden = params.get('includeArchived') === 'false';
      const items = tags.filter(item => item.label.toLowerCase().includes(query) && !(hidden && item.archivedAt));
      const start = params.get('cursor') ? Number(params.get('cursor')) : 0;
      const slice = items.slice(start, start + pageSize);
      await route.fulfill({ json: { items: slice, nextCursor: start + pageSize < items.length ? String(start + pageSize) : null, asOf: '2026-01-01T00:00:00.000Z', halfLifeDays: 90 } });
      return true;
    }
    if (path === '/api/v1/tags' && method === 'GET') { await route.fulfill({ json: { items: tags.map(({ id: tagId, label, archivedAt }) => ({ id: tagId, label, archivedAt })) } }); return true; }
    if (path === '/api/v1/tags' && method === 'POST') {
      const created = tag(90 + tags.length, String(body!.label));
      tags.push(created);
      await route.fulfill({ status: 201, json: created });
      return true;
    }
    if (path === '/api/v1/tags/merge') {
      const { targetId, sourceIds } = body as { targetId: string; sourceIds: string[] };
      const target = tags.find(item => item.id === targetId)!;
      for (const sourceId of sourceIds) { const index = tags.findIndex(item => item.id === sourceId); target.manualOffset += tags[index]!.manualOffset; tags.splice(index, 1); }
      await route.fulfill({ json: { ok: true } });
      return true;
    }
    const tagMatch = /^\/api\/v1\/tags\/([^/]+)(\/preference)?$/.exec(path);
    if (tagMatch && method === 'PATCH') {
      const item = tags.find(row => row.id === tagMatch[1])!;
      if (tagMatch[2]) item.manualOffset = Number(body!.manualOffset);
      else if (typeof body!.label === 'string') item.label = body!.label;
      else item.archivedAt = '2026-12-06T00:00:00.000Z';
      await route.fulfill({ json: tagMatch[2] ? { id: item.id, manualOffset: item.manualOffset } : { id: item.id, label: item.label, key: item.label.toLowerCase(), archivedAt: item.archivedAt } });
      return true;
    }
    if (path === '/api/v1/categories' && method === 'GET') { await route.fulfill({ json: { items: categories } }); return true; }
    if (path === '/api/v1/categories' && method === 'POST') {
      const created = { id: id(3, 50 + categories.length), label: String(body!.label), archivedAt: null };
      categories.push(created);
      await route.fulfill({ status: 201, json: created });
      return true;
    }
    const categoryMatch = /^\/api\/v1\/categories\/([^/]+)$/.exec(path);
    if (categoryMatch && method === 'PATCH') {
      const item = categories.find(row => row.id === categoryMatch[1])!;
      if (typeof body!.label === 'string') item.label = body!.label; else item.archivedAt = '2026-12-06T00:00:00.000Z';
      await route.fulfill({ json: item });
      return true;
    }
    return false;
  });
  return state;
}

const openCatalog = async (page: Page) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Einstellungen', exact: true }).click();
  await page.getByRole('tab', { name: 'Kategorien & Schlagwörter', exact: true }).click();
  return { categories: page.getByRole('region', { name: 'Kategorien', exact: true }), tags: page.getByRole('region', { name: 'Schlagwörter', exact: true }) };
};
/** Opens a row of a catalog list and its "Bearbeiten" dialog. */
const openEditor = async (page: Page, list: Locator, name: string, kind: 'Schlagwort' | 'Kategorie' = 'Schlagwort') => {
  if (await list.getByRole('group', { name, exact: true }).count() === 0) await list.getByRole('button', { name: new RegExp(`^${name}`) }).click();
  await list.getByRole('group', { name, exact: true }).getByRole('button', { name: 'Bearbeiten', exact: true }).click();
  return page.getByRole('dialog', { name: `${kind} bearbeiten: ${name}` });
};

test('worker proposals are reviewable and only merged after explicit confirmation', async ({ page }) => {
  const preferred = tag(11, 'Coding Agents');
  const variants = [tag(12, 'Coding-Agenten'), tag(13, 'Coding Agent')];
  const state = await mockCatalog(page, { tags: [preferred, ...variants] });
  await page.route('**/api/v1/tags/merge-suggestions', route => {
    const sources = state.tags.filter(item => item.id !== preferred.id);
    return route.fulfill({ json: { items: sources.length ? [{ target: preferred, sources }] : [] } });
  });
  const { tags } = await openCatalog(page);
  await tags.getByText('Bereinigungsvorschläge', { exact: true }).click();
  const confirm = tags.getByRole('button', { name: 'In Coding Agents zusammenführen', exact: true });
  await expect(confirm).toBeEnabled();
  expect(state.writes).toEqual([]);
  let warning = '';
  page.once('dialog', async dialog => { warning = dialog.message(); await dialog.dismiss(); });
  await confirm.click();
  expect(warning).toContain('„Coding-Agenten“, „Coding Agent“');
  expect(warning).toContain('werden gelöscht');
  expect(state.writes).toEqual([]);
  page.once('dialog', dialog => void dialog.accept());
  await confirm.click();
  await expect(tags.getByText('Keine passenden Vorschläge vorhanden.')).toBeVisible();
  expect(state.writes).toEqual([{ method: 'POST', path: '/api/v1/tags/merge', body: { targetId: preferred.id, sourceIds: variants.map(item => item.id) } }]);
});

test('the tag list is compact; a row opens its values read-only and "Bearbeiten" opens a dialog', async ({ page }) => {
  await mockCatalog(page);
  const { tags } = await openCatalog(page);
  const alpha = tags.getByRole('button', { name: /^Alpha/ });
  await expect(alpha).toContainText('7 Artikel · Präferenz +0,50');
  await expect(alpha).toHaveAttribute('aria-expanded', 'false');
  await alpha.click();
  await expect(alpha).toHaveAttribute('aria-expanded', 'true');
  const values = tags.getByRole('group', { name: 'Alpha', exact: true });
  await expect(values).toContainText('Präferenz+0,50 · 6 Signale · Stimmen +3 / −1');
  await expect(values).toContainText('Manueller Ausgleich0');
  // Nothing to type in the list itself; the votes stay behind their button.
  await expect(values.getByRole('textbox')).toHaveCount(0);
  await expect(values.getByRole('button', { name: 'Stimmen anzeigen (4)' })).toHaveAttribute('aria-expanded', 'false');
  await expect(values.getByRole('button', { name: 'Artikel anzeigen', exact: true })).toBeVisible();
  const editor = await openEditor(page, tags, 'Alpha');
  await expect(editor.getByLabel('Name', { exact: true })).toHaveValue('Alpha');
  await expect(editor.getByLabel('Manueller Ausgleich')).toHaveValue('0');
  await page.keyboard.press('Escape');
  await expect(editor).toHaveCount(0);
  await expect(values.getByRole('button', { name: 'Bearbeiten', exact: true })).toBeFocused();
  // Only one entry is open at a time.
  await tags.getByRole('button', { name: /^Beta/ }).click();
  await expect(values).toHaveCount(0);
  await expect(tags.getByRole('group', { name: 'Beta', exact: true })).toBeVisible();
});

test('the tag dialog renames and sets the offset; Abbrechen discards both', async ({ page }) => {
  const state = await mockCatalog(page);
  const { tags } = await openCatalog(page);
  let editor = await openEditor(page, tags, 'Alpha');
  await editor.getByLabel('Name', { exact: true }).fill('Alpha neu');
  await editor.getByLabel('Manueller Ausgleich').fill('1.25');
  await editor.getByRole('button', { name: 'Abbrechen' }).click();
  await expect(editor).toHaveCount(0);
  editor = await openEditor(page, tags, 'Alpha');
  const name = editor.getByLabel('Name', { exact: true });
  const offset = editor.getByLabel('Manueller Ausgleich');
  await expect(name).toHaveValue('Alpha');
  await expect(offset).toHaveValue('0');
  expect(state.writes).toEqual([]);

  // A name conflict is reported in the dialog, keeps the input and still saves the offset.
  state.fail.set(`PATCH /api/v1/tags/${id(4, 1)}`, { status: 409, message: 'conflict' });
  await name.fill('Beta');
  await offset.fill('1.25');
  await editor.getByRole('button', { name: 'Speichern' }).click();
  await expect(editor.getByRole('alert')).toContainText('Alpha: nicht gespeichert – Name: Dieser Name existiert bereits.');
  await expect(name).toHaveValue('Beta');
  await expect(offset).toHaveValue('1.25');
  await name.fill('Alpha neu');
  await editor.getByRole('button', { name: 'Speichern' }).click();
  await expect(tags.getByRole('status').filter({ hasText: 'Alpha: gespeichert (Name).' })).toBeVisible();
  await expect(editor).toHaveCount(0);
  await expect(tags.getByRole('button', { name: /^Alpha neu/ })).toBeVisible();
  await expect(tags.getByRole('group', { name: 'Alpha neu', exact: true })).toContainText('Manueller Ausgleich1,25');
  expect(state.writes.map(({ method, path, body }) => ({ method, path, body }))).toEqual([
    { method: 'PATCH', path: `/api/v1/tags/${id(4, 1)}`, body: { label: 'Beta' } },
    { method: 'PATCH', path: `/api/v1/tags/${id(4, 1)}/preference`, body: { manualOffset: 1.25 } },
    { method: 'PATCH', path: `/api/v1/tags/${id(4, 1)}`, body: { label: 'Alpha neu' } },
  ]);
  // The focus returns to "Bearbeiten" of the entry.
  await expect(tags.getByRole('group', { name: 'Alpha neu', exact: true }).getByRole('button', { name: 'Bearbeiten', exact: true })).toBeFocused();
});

test('Enter in the name field saves the dialog', async ({ page }) => {
  const state = await mockCatalog(page);
  const { tags } = await openCatalog(page);
  const editor = await openEditor(page, tags, 'Alpha');
  await editor.getByLabel('Name', { exact: true }).fill('Alpha 2');
  await editor.getByLabel('Name', { exact: true }).press('Enter');
  await expect(tags.getByRole('status').filter({ hasText: 'Alpha: gespeichert (Name).' })).toBeVisible();
  expect(state.writes).toHaveLength(1);
});

test('an empty offset is refused by the form before any request', async ({ page }) => {
  const state = await mockCatalog(page);
  const { tags } = await openCatalog(page);
  const editor = await openEditor(page, tags, 'Alpha');
  // type=number only accepts numbers; a cleared field fails native validation, so nothing is sent.
  await editor.getByLabel('Manueller Ausgleich').fill('');
  await editor.getByRole('button', { name: 'Speichern' }).click();
  await expect(editor).toBeVisible();
  expect(state.writes).toEqual([]);
});

test('merging asks for confirmation, offers only other active tags and removes the source', async ({ page }) => {
  const state = await mockCatalog(page);
  const { tags } = await openCatalog(page);
  const editor = await openEditor(page, tags, 'Alpha');
  const target = editor.getByLabel('Ziel-Schlagwort');
  const merge = editor.getByRole('button', { name: 'Zusammenführen', exact: true });
  await expect(editor.getByText('In anderes Schlagwort zusammenführen')).toBeVisible();
  await expect(target.getByRole('option')).toHaveText(['Ziel-Schlagwort wählen…', 'Beta']);
  await expect(merge).toBeDisabled();
  await target.selectOption({ label: 'Beta' });
  page.once('dialog', dialog => { expect(dialog.message()).toContain('„Alpha“ in „Beta“ zusammenführen'); void dialog.dismiss(); });
  await merge.click();
  expect(state.writes).toEqual([]);
  state.fail.set('POST /api/v1/tags/merge', { status: 409, message: 'Tags cannot be merged' });
  page.once('dialog', dialog => void dialog.accept());
  await merge.click();
  await expect(editor.getByRole('alert')).toContainText('Zusammenführen fehlgeschlagen: Tags cannot be merged');
  await expect(target).toHaveValue(id(4, 2));
  await expect(merge).toBeFocused();
  page.once('dialog', dialog => void dialog.accept());
  await merge.click();
  await expect(tags.getByRole('status').filter({ hasText: 'Schlagwort „Alpha“ in „Beta“ zusammengeführt.' })).toBeVisible();
  expect(state.writes.at(-1)).toEqual({ method: 'POST', path: '/api/v1/tags/merge', body: { targetId: id(4, 2), sourceIds: [id(4, 1)] } });
  await expect(editor).toHaveCount(0);
  await expect(tags.getByRole('button', { name: /^Alpha/ })).toHaveCount(0);
  await expect(tags.getByRole('heading', { name: 'Schlagwörter' })).toBeFocused();
});

test('a failed merge keeps the focus the user moved during the request', async ({ page }) => {
  const state = await mockCatalog(page);
  state.fail.set('POST /api/v1/tags/merge', { status: 409, message: 'Tags cannot be merged' });
  let release!: () => void;
  let started!: () => void;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  const requestStarted = new Promise<void>(resolve => { started = resolve; });
  await page.route('**/api/v1/tags/merge', async route => { started(); await blocked; await route.fallback(); });
  const { tags } = await openCatalog(page);
  try {
    const editor = await openEditor(page, tags, 'Alpha');
    await editor.getByLabel('Ziel-Schlagwort').selectOption({ label: 'Beta' });
    page.once('dialog', dialog => void dialog.accept());
    await editor.getByRole('button', { name: 'Zusammenführen', exact: true }).focus();
    await page.keyboard.press('Enter');
    await requestStarted;
    await page.keyboard.press('Shift+Tab');
    const movedTo = await page.locator(':focus').elementHandle();
    expect(movedTo).not.toBeNull();
    expect(await movedTo!.evaluate(element => element.tagName)).not.toBe('BODY');
    release();
    await expect(editor.getByRole('alert')).toBeVisible();
    await expect.poll(() => movedTo!.evaluate(element => element === document.activeElement)).toBe(true);
  } finally { release(); }
});

test('a failed offset save names the field, keeps the input and does not block a later retry', async ({ page }) => {
  const state = await mockCatalog(page);
  state.fail.set(`PATCH /api/v1/tags/${id(4, 1)}/preference`, { status: 500, message: 'Offset failed' });
  const { tags } = await openCatalog(page);
  const editor = await openEditor(page, tags, 'Alpha');
  const offset = editor.getByLabel('Manueller Ausgleich');
  await offset.fill('1.25');
  await editor.getByRole('button', { name: 'Speichern' }).click();
  await expect(editor.getByRole('alert')).toContainText('Alpha: nicht gespeichert – Ausgleich: Offset failed');
  await expect(offset).toHaveValue('1.25');
  await editor.getByRole('button', { name: 'Speichern' }).click();
  await expect(tags.getByRole('status').filter({ hasText: 'Alpha: gespeichert (Ausgleich).' })).toBeVisible();
  await expect(editor).toHaveCount(0);
  await expect(tags.getByRole('group', { name: 'Alpha', exact: true })).toContainText('Manueller Ausgleich1,25');
  expect(state.tags[0]!.manualOffset).toBe(1.25);
});

test('archived tags offer no archive or merge; archiving in the dialog marks the row while archived tags are shown', async ({ page }) => {
  const state = await mockCatalog(page);
  const { tags } = await openCatalog(page);
  await tags.getByLabel('Archivierte Schlagwörter anzeigen').check();
  await expect(tags.getByRole('button', { name: /^Ruhend/ })).toContainText('Archiviert');
  await tags.getByRole('button', { name: /^Ruhend/ }).click();
  await expect(tags.getByRole('group', { name: 'Ruhend', exact: true })).toContainText('kann nicht zusammengeführt werden');
  const old = await openEditor(page, tags, 'Ruhend');
  await expect(old.getByRole('button', { name: 'Archivieren' })).toHaveCount(0);
  await expect(old.getByLabel('Ziel-Schlagwort')).toHaveCount(0);
  await page.keyboard.press('Escape');
  const beta = await openEditor(page, tags, 'Beta');
  await beta.getByRole('button', { name: 'Archivieren' }).click();
  await expect(tags.getByRole('status').filter({ hasText: 'Schlagwort „Beta“ archiviert.' })).toBeVisible();
  await expect(beta).toHaveCount(0);
  await expect(tags.getByRole('button', { name: /^Beta/ })).toContainText('Archiviert');
  expect(state.writes).toEqual([{ method: 'PATCH', path: `/api/v1/tags/${id(4, 2)}`, body: { archived: true } }]);
  await expect(tags.getByRole('group', { name: 'Beta', exact: true })).toContainText('kann nicht zusammengeführt werden');
});

test('archived tags are hidden by the server until the checkbox is checked; pages stay full and archiving closes the entry', async ({ page }) => {
  const many = [tag(10, 'Tag 1'), tag(11, 'Tag 2', { archivedAt: '2026-01-01T00:00:00.000Z' }), tag(12, 'Tag 3'), tag(13, 'Tag 4', { archivedAt: '2026-01-01T00:00:00.000Z' }), tag(14, 'Tag 5'), tag(15, 'Tag 6')];
  const state = await mockCatalog(page, { tags: many, pageSize: 2 });
  const { tags } = await openCatalog(page);
  const shown = tags.getByLabel('Archivierte Schlagwörter anzeigen');
  await expect(shown).not.toBeChecked();
  const rows = tags.getByRole('button', { name: /^Tag \d/ });
  const opened = tags.getByRole('group', { name: /^Tag \d$/ });
  // Archived rows take no place on a page: the first page is full and the filter is a server parameter.
  await expect(rows).toHaveText([/^Tag 1/, /^Tag 3/]);
  expect(state.queries.at(-1)!.get('includeArchived')).toBe('false');
  await tags.getByRole('button', { name: 'Weiter →' }).click();
  await expect(rows).toHaveText([/^Tag 5/, /^Tag 6/]);
  await expect(tags.getByRole('button', { name: 'Weiter →' })).toBeDisabled();
  expect(state.queries.at(-1)!.get('includeArchived')).toBe('false');
  // Switching the filter restarts on the first page and asks the server for archived tags too.
  await shown.check();
  await expect(tags.getByText('Seite 1')).toBeVisible();
  await expect(rows).toHaveText([/^Tag 1/, /^Tag 2Archiviert/]);
  expect(state.queries.at(-1)!.get('includeArchived')).toBe('true');
  await tags.getByRole('button', { name: /^Tag 2/ }).click();
  await expect(tags.getByRole('group', { name: 'Tag 2', exact: true })).toBeVisible();
  // Hiding them again closes an entry that would otherwise be left without its row.
  await shown.uncheck();
  await expect(opened).toHaveCount(0);
  await expect(rows).toHaveText([/^Tag 1/, /^Tag 3/]);
  // Archiving a visible tag removes its row and returns the focus to the heading.
  const editor = await openEditor(page, tags, 'Tag 3');
  await editor.getByRole('button', { name: 'Archivieren' }).click();
  await expect(tags.getByRole('status').filter({ hasText: 'Schlagwort „Tag 3“ archiviert.' })).toBeVisible();
  await expect(rows).toHaveText([/^Tag 1/, /^Tag 5/]);
  await expect(opened).toHaveCount(0);
  await expect(tags.getByRole('heading', { name: 'Schlagwörter', exact: true })).toBeFocused();
});

test('tag search, sort and pagination reach the list endpoint; creating a tag reports conflicts', async ({ page }) => {
  const many = Array.from({ length: 3 }, (_, index) => tag(10 + index, `Tag ${index + 1}`));
  const state = await mockCatalog(page, { tags: many, pageSize: 2 });
  const { tags } = await openCatalog(page);
  await expect(tags.getByRole('button', { name: /^Tag \d/ })).toHaveCount(2);
  await tags.getByRole('button', { name: 'Weiter →' }).click();
  await expect(tags.getByRole('button', { name: /^Tag \d/ })).toHaveCount(1);
  await expect(tags.getByText('Seite 2')).toBeVisible();
  await tags.getByRole('button', { name: '← Zurück' }).click();
  await tags.getByLabel('Schlagwörter suchen').fill('Tag 3');
  await tags.getByRole('button', { name: 'Suchen' }).click();
  await tags.getByLabel('Sortierung').selectOption('preference');
  await tags.getByLabel('Richtung').selectOption('desc');
  await expect.poll(() => state.queries.some(q => q.get('query') === 'Tag 3' && q.get('sort') === 'preference' && q.get('direction') === 'desc')).toBe(true);
  await expect(tags.getByRole('button', { name: /^Tag \d/ })).toHaveCount(1);
  state.fail.set('POST /api/v1/tags', { status: 409, message: 'exists' });
  // Creating happens in a dialog behind the "+" button; the field is focused when it opens.
  const add = tags.getByRole('button', { name: 'Schlagwort hinzufügen' });
  await add.click();
  const dialog = page.getByRole('dialog', { name: 'Schlagwort anlegen' });
  const create = dialog.getByLabel('Neues Schlagwort');
  await expect(create).toBeFocused();
  await create.fill('Tag 3');
  await dialog.getByRole('button', { name: 'Schlagwort anlegen' }).click();
  await expect(dialog.getByRole('alert')).toHaveText('Dieser Name existiert bereits.');
  await expect(create).toHaveValue('Tag 3');
  await create.fill('Frisch');
  await create.press('Enter');
  await expect(tags.getByRole('status').filter({ hasText: 'Schlagwort angelegt.' })).toBeVisible();
  await expect(dialog).toHaveCount(0);
  await expect(add).toBeFocused();
  // A new dialog starts empty; Escape closes it without a request.
  await add.click();
  await expect(dialog.getByLabel('Neues Schlagwort')).toHaveValue('');
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
});

test('categories: compact list with badges, protected fallback, rename and archive in the dialog', async ({ page, context }) => {
  const state = await mockCatalog(page);
  const { categories, tags } = await openCatalog(page);
  await expect(categories.getByRole('button', { name: /^Nicht zugeordnet/ })).toContainText('Geschützt');
  await expect(categories.getByRole('button', { name: /^Alt/ })).toContainText('Archiviert');
  await categories.getByRole('button', { name: /^Nicht zugeordnet/ }).click();
  await expect(categories.getByRole('group', { name: 'Nicht zugeordnet', exact: true })).toContainText('kann nicht archiviert werden');
  const fallback = await openEditor(page, categories, 'Nicht zugeordnet', 'Kategorie');
  await expect(fallback.getByRole('button', { name: 'Archivieren' })).toHaveCount(0);
  await page.keyboard.press('Escape');
  const editor = await openEditor(page, categories, 'Technik', 'Kategorie');
  await expect(tags.getByRole('group', { name: /^(Alpha|Beta)$/ })).toHaveCount(0);
  const name = editor.getByLabel('Name', { exact: true });
  await name.fill('Technologie');
  state.fail.set(`PATCH /api/v1/categories/${id(3, 1)}`, { status: 400, message: 'bad' });
  await editor.getByRole('button', { name: 'Speichern' }).click();
  await expect(editor.getByRole('alert')).toHaveText('Der Name ist ungültig.');
  await expect(name).toHaveValue('Technologie');
  await editor.getByRole('button', { name: 'Speichern' }).click();
  await expect(categories.getByRole('status').filter({ hasText: 'Kategorie „Technologie“ gespeichert.' })).toBeVisible();
  await expect(editor).toHaveCount(0);
  await expect(categories.getByRole('button', { name: /^Technologie/ })).toBeVisible();
  // Opening a tag closes the open category: one entry is open on the tab.
  await tags.getByRole('button', { name: /^Alpha/ }).click();
  await expect(categories.getByRole('group', { name: 'Technologie', exact: true })).toHaveCount(0);
  const again = await openEditor(page, categories, 'Technologie', 'Kategorie');
  page.once('dialog', dialog => void dialog.accept());
  await again.getByRole('button', { name: 'Archivieren' }).click();
  await expect(categories.getByRole('status').filter({ hasText: 'Kategorie „Technologie“ archiviert.' })).toBeVisible();
  await expect(categories.getByRole('button', { name: /^Technologie/ })).toContainText('Archiviert');
  expect(state.writes.at(-1)).toEqual({ method: 'PATCH', path: `/api/v1/categories/${id(3, 1)}`, body: { archived: true } });
  // Offline: no writes possible.
  await context.setOffline(true);
  await expect(page.getByText('Offline. Änderungen am Katalog sind nicht möglich.')).toBeVisible();
  await expect(categories.getByRole('button', { name: 'Kategorie hinzufügen' })).toBeDisabled();
  await expect(tags.getByRole('button', { name: 'Schlagwort hinzufügen' })).toBeDisabled();
  await context.setOffline(false);
});

test('creating a category in the dialog confirms and closes it', async ({ page }) => {
  const state = await mockCatalog(page);
  const { categories } = await openCatalog(page);
  await expect(categories.getByLabel('Neue Kategorie')).toHaveCount(0);
  await categories.getByRole('button', { name: 'Kategorie hinzufügen' }).click();
  const dialog = page.getByRole('dialog', { name: 'Kategorie anlegen' });
  await dialog.getByLabel('Neue Kategorie').fill('Wissenschaft');
  await dialog.getByRole('button', { name: 'Kategorie anlegen' }).click();
  await expect(categories.getByRole('status').filter({ hasText: 'Kategorie angelegt.' })).toBeVisible();
  await expect(categories.getByRole('button', { name: /^Wissenschaft/ })).toBeVisible();
  await expect(dialog).toHaveCount(0);
  expect(state.writes).toEqual([{ method: 'POST', path: '/api/v1/categories', body: { label: 'Wissenschaft' } }]);
});
