import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { test, expect } from '@playwright/test';
import { chooseView } from '../helpers/reader-ui';
import { createDatabase } from '../../src/server/kernel/db/client.js';
import { migrateDatabase } from '../../src/server/kernel/db/migrate.js';
import { ImportStore } from '../../src/server/modules/feeds/infra/import-store.js';
import { buildHttpApp } from '../../src/server/http/app.js';
import { answerConfirm } from '../helpers/confirm';

const docker = (...args: string[]) => execFileSync('docker', ['--host', 'unix:///var/run/docker.sock', ...args], { encoding: 'utf8' }).trim();

test('built reader uses the same-origin Fastify and PostgreSQL API', async ({ page }) => {
  test.setTimeout(60000);
  let container = '';
  let database: ReturnType<typeof createDatabase> | undefined;
  let app: Awaited<ReturnType<typeof buildHttpApp>> | undefined;
  // Writes are held on the server (not through page.route) so the test controls when the UI sees the response.
  let hold: Promise<void> | null = null;
  const statuses: number[] = [];
  try {
    container = docker('run', '--detach', '--rm', '--pull=never', '--name', `feedrafter-ui-${randomUUID()}`, '-e', 'POSTGRES_PASSWORD=disposable-test-only', '-e', 'POSTGRES_DB=feedrafter_test', '-p', '127.0.0.1::5432', 'postgres:18');
    const match = /^127\.0\.0\.1:(\d+)$/.exec(docker('port', container, '5432/tcp'));
    if (!match) throw new Error('Unexpected PostgreSQL port');
    database = createDatabase(`postgresql://postgres:disposable-test-only@127.0.0.1:${match[1]}/feedrafter_test`);
    let ready = false;
    for (let i = 0; i < 100; i++) { try { await database.pool.query('select 1'); ready = true; break; } catch { await delay(200); } }
    if (!ready) throw new Error('Disposable PostgreSQL did not become ready');
    await migrateDatabase(database.pool);
    const store = new ImportStore(database.db);
    const context = await store.ensureContext('ui-test', 'account');
    const [articleId, otherId] = await store.importPage(context.id, [
      { id: 'ui-real-article', title: 'Real server article', url: 'https://example.org/article', author: 'Writer', publishedAt: null, feedId: 'feed/real', feedTitle: 'Real feed' },
      { id: 'ui-second-article', title: 'Second server article', url: null, author: null, publishedAt: null, feedId: 'feed/real', feedTitle: 'Real feed' },
      { id: 'ui-unscored-article', title: 'Unscored server article', url: null, author: null, publishedAt: null, feedId: 'feed/real', feedTitle: 'Real feed' },
    ], new Date());
    const scoreId = (await database.pool.query("insert into score_definitions(name, description, prompt) values ('Browser rank', 'test', 'test') returning id")).rows[0].id as string;
    await database.pool.query('insert into article_scores(article_id, score_id, value, calculated_at, content_revision, assignment_revision) values ($1, $2, 0, now(), 0, 0), ($3, $2, 75.5, now(), 0, 0)', [articleId, scoreId, otherId]);
    await database.pool.query("insert into score_definitions(name, description, prompt, active) values ('Hidden rank', 'test', 'test', false)");
    const tag = (await database.pool.query("insert into tags(label, key) values ('Local topic', '') returning id")).rows[0].id as string;
    await database.pool.query('insert into article_tags(article_id, tag_id) values ($1, $2)', [articleId, tag]);
    const oldTag = (await database.pool.query("insert into tags(label, key, archived_at) values ('Historical topic', '', now()) returning id")).rows[0].id as string;
    await database.pool.query('insert into article_tags(article_id, tag_id) values ($1, $2)', [articleId, oldTag]);
    await database.pool.query("insert into tags(label, key) values ('New topic', '')");
    const socket = createServer();
    await new Promise<void>(resolve => socket.listen(0, '127.0.0.1', resolve));
    const address = socket.address();
    if (!address || typeof address === 'string') throw new Error('No port');
    const port = address.port;
    await new Promise<void>((resolve, reject) => socket.close(error => error ? reject(error) : resolve()));
    app = await buildHttpApp({ db: database.db, pool: database.pool, origin: `http://127.0.0.1:${port}`, trustedProxies: [] });
    app.addHook('onRequest', async request => { if (hold && request.method !== 'GET') await hold; });
    app.addHook('onResponse', async (request, reply) => { if (request.method !== 'GET') statuses.push(reply.statusCode); });
    await app.listen({ host: '127.0.0.1', port });
    await page.setViewportSize({ width: 320, height: 850 });
    let bulkReads = 0; let individualReads = 0;
    page.on('request', request => {
      const path = new URL(request.url()).pathname;
      if (path === '/api/v1/article-scores') bulkReads++;
      if (/\/api\/v1\/articles\/[^/]+\/scores$/.test(path)) individualReads++;
    });
    await page.goto(`http://127.0.0.1:${port}/`);
    await expect(page.getByRole('button', { name: /Real server article/ })).toContainText('Browser rank: 0');
    await expect(page.getByRole('button', { name: /Second server article/ })).toContainText('Browser rank: 75.5');
    await expect(page.getByRole('button', { name: /Unscored server article/ })).toContainText('Browser rank: –');
    // The list uses the bulk endpoint (an SSE-triggered refresh may read it again), never per-article reads.
    expect(bulkReads).toBeGreaterThanOrEqual(1);
    expect(individualReads).toBe(0);
    await page.setViewportSize({ width: 1280, height: 850 });
    await page.getByRole('button', { name: /^Filter( \d+)?$/ }).click();
    const sortBy = page.getByRole('combobox', { name: 'Sortierung' });
    // The start list sorts by the total (Gesamtwert).
    await expect(sortBy.locator('option:checked')).toHaveText('Bewertung: Gesamtwert');
    await expect(sortBy.getByRole('option', { name: 'Bewertung: Browser rank' })).toHaveCount(1);
    await expect(sortBy.getByRole('option', { name: 'Bewertung: Hidden rank' })).toHaveCount(0);
    await sortBy.selectOption({ label: 'Bewertung: Browser rank' });
    const rows = page.getByRole('region', { name: 'Artikel' }).locator('li[data-article-id]');
    await expect(rows.first()).toContainText('Second server article');
    await expect(rows.first()).toContainText('Browser rank: 75.5');
    await expect(rows.nth(1)).toContainText('Browser rank: 0');
    await expect(rows.last()).toContainText('Unscored server article');
    await expect(rows.last()).toContainText('Browser rank: –');
    await page.getByRole('combobox', { name: 'Richtung' }).selectOption('asc');
    await expect(rows.first()).toContainText('Real server article');
    await sortBy.selectOption('date');

    await page.getByRole('button', { name: 'Einstellungen', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Einstellungen', exact: true })).toBeFocused();
    await page.getByRole('tab', { name: 'Kategorien & Schlagwörter', exact: true }).click();
    const categorySection = page.getByRole('region', { name: 'Kategorien', exact: true });
    const tagSection = page.getByRole('region', { name: 'Schlagwörter', exact: true });
    await expect(categorySection.getByRole('button', { name: /^Nicht zugeordnet/ })).toContainText('Geschützt');
    await categorySection.getByRole('button', { name: /^Nicht zugeordnet/ }).click();
    await expect(categorySection.getByRole('group', { name: 'Nicht zugeordnet', exact: true })).toContainText('kann nicht archiviert werden');
    await categorySection.getByRole('button', { name: 'Bearbeiten', exact: true }).click();
    await expect(page.getByRole('dialog', { name: 'Kategorie bearbeiten: Nicht zugeordnet' }).getByRole('button', { name: 'Archivieren', exact: true })).toHaveCount(0);
    await page.keyboard.press('Escape');
    for (const kind of ['category', 'tag'] as const) {
      const table = kind === 'category' ? 'categories' : 'tags';
      const section = kind === 'category' ? categorySection : tagSection;
      const action = kind === 'category' ? 'Kategorie anlegen' : 'Schlagwort anlegen';
      const add = section.getByRole('button', { name: kind === 'category' ? 'Kategorie hinzufügen' : 'Schlagwort hinzufügen' });
      const dialog = page.getByRole('dialog', { name: action });
      const input = dialog.getByLabel(kind === 'category' ? 'Neue Kategorie' : 'Neues Schlagwort');
      const create = dialog.getByRole('button', { name: action });
      for (const expectedStatus of [201, 409]) {
        const before = (await database.pool.query(`select * from ${table} order by id`)).rows;
        await add.click();
        await expect(input).toBeFocused();
        await input.fill(`Browser ${kind}`);
        await input.focus();
        await page.keyboard.press('Tab');
        await expect(create).toBeFocused();
        let release!: () => void;
        hold = new Promise<void>(resolve => { release = resolve; });
        const sent = statuses.length;
        await page.keyboard.press('Enter');
        try { await expect(create).toBeDisabled(); } finally { release(); hold = null; }
        await expect.poll(() => statuses.length).toBe(sent + 1);
        expect(statuses.at(-1)).toBe(expectedStatus);
        if (expectedStatus === 201) {
          await expect(section.getByRole('status').filter({ hasText: kind === 'category' ? 'Kategorie angelegt.' : 'Schlagwort angelegt.' })).toBeVisible();
          await expect(dialog).toHaveCount(0);
          await expect(add).toBeFocused();
          await expect(section.getByRole('button', { name: new RegExp(`^Browser ${kind}`) })).toBeVisible();
        } else {
          await expect(dialog.getByRole('alert')).toHaveText('Dieser Name existiert bereits.');
          await expect(section.getByText(/angelegt\./)).toHaveCount(0);
          await expect(input).toHaveValue(`Browser ${kind}`);
          expect((await database.pool.query(`select * from ${table} order by id`)).rows).toEqual(before);
          await page.keyboard.press('Escape');
          await expect(dialog).toHaveCount(0);
        }
      }
      // The dialog renames and archives; after a save the focus returns to "Bearbeiten" of the entry.
      const noun = kind === 'category' ? 'Kategorie' : 'Schlagwort';
      await section.getByRole('button', { name: new RegExp(`^Browser ${kind}`) }).click();
      await section.getByRole('group', { name: `Browser ${kind}`, exact: true }).getByRole('button', { name: 'Bearbeiten', exact: true }).click();
      const editor = page.getByRole('dialog', { name: `${noun} bearbeiten: Browser ${kind}` });
      const nameField = editor.getByLabel('Name', { exact: true });
      await nameField.fill(`Renamed ${kind}`);
      await nameField.press('Enter');
      await expect(editor).toHaveCount(0);
      const renamed = section.getByRole('group', { name: `Renamed ${kind}`, exact: true });
      await expect(renamed.getByRole('button', { name: 'Bearbeiten', exact: true })).toBeFocused();
      await expect(section.getByRole('button', { name: new RegExp(`^Renamed ${kind}`) })).toBeVisible();
      await renamed.getByRole('button', { name: 'Bearbeiten', exact: true }).click();
      const again = page.getByRole('dialog', { name: `${noun} bearbeiten: Renamed ${kind}` });
      await again.getByRole('button', { name: 'Archivieren', exact: true }).click();
      if (kind === 'category') await answerConfirm(page, 'Archivieren');
      await expect(again).toHaveCount(0);
      if (kind === 'tag') {
        // Archived tags are hidden by default: the row leaves the list and the focus moves to the heading.
        await expect(section.getByRole('status').filter({ hasText: `Schlagwort „Renamed ${kind}“ archiviert.` })).toBeVisible();
        await expect(section.getByRole('button', { name: new RegExp(`^Renamed ${kind}`) })).toHaveCount(0);
        await expect(section.getByRole('heading', { name: 'Schlagwörter', exact: true })).toBeFocused();
        await section.getByLabel('Archivierte Schlagwörter anzeigen').check();
        await expect(section.getByRole('button', { name: new RegExp(`^Renamed ${kind}`) })).toContainText('Archiviert');
      } else {
        await expect(section.getByRole('button', { name: new RegExp(`^Renamed ${kind}`) })).toContainText('Archiviert');
        await expect(renamed).toContainText('Archiviert: wird nicht mehr vergeben.');
      }
    }
    for (const label of ['Collision first', 'Collision second']) {
      await categorySection.getByRole('button', { name: 'Kategorie hinzufügen' }).click();
      await page.getByRole('dialog').getByLabel('Neue Kategorie').fill(label);
      await page.getByRole('dialog').getByRole('button', { name: 'Kategorie anlegen' }).click();
      await expect(categorySection.getByRole('button', { name: new RegExp(`^${label}`) })).toBeVisible();
    }
    const categoriesBefore = (await database.pool.query("select id, label, archived_at from categories where label like 'Collision %' order by label")).rows;
    expect(categoriesBefore).toHaveLength(2);
    let catalogReloads = 0;
    page.on('request', request => {
      if (request.method() === 'GET' && /\/api\/v1\/(categories|tags)$/.test(new URL(request.url()).pathname)) catalogReloads++;
    });
    await categorySection.getByRole('button', { name: /^Collision first/ }).click();
    await categorySection.getByRole('group', { name: 'Collision first', exact: true }).getByRole('button', { name: 'Bearbeiten', exact: true }).click();
    const firstEditor = page.getByRole('dialog', { name: 'Kategorie bearbeiten: Collision first' });
    const firstRename = firstEditor.getByLabel('Name', { exact: true });
    await firstRename.fill('Collision second');
    const saveFirst = firstEditor.getByRole('button', { name: 'Speichern' });
    await saveFirst.focus();
    let releaseConflict!: () => void;
    hold = new Promise<void>(resolve => { releaseConflict = resolve; });
    const sentBeforeConflict = statuses.length;
    await page.keyboard.press('Enter');
    try { await expect(saveFirst).toBeDisabled(); } finally { releaseConflict(); hold = null; }
    await expect.poll(() => statuses.length).toBe(sentBeforeConflict + 1);
    expect(statuses.at(-1)).toBe(409);
    await expect(firstEditor.getByRole('alert')).toHaveText('Dieser Name existiert bereits.');
    await expect(categorySection.getByText(/gespeichert\./)).toHaveCount(0);
    await expect(firstRename).toBeFocused();
    await expect(firstRename).toHaveValue('Collision second');
    expect((await database.pool.query("select id, label, archived_at from categories where label like 'Collision %' order by label")).rows).toEqual(categoriesBefore);
    expect(catalogReloads).toBe(0);
    await page.keyboard.press('Escape');
    await expect(firstEditor).toHaveCount(0);
    await page.setViewportSize({ width: 375, height: 844 });
    const longLabel = 'x'.repeat(200);
    const tagDialog = page.getByRole('dialog', { name: 'Schlagwort anlegen' });
    await tagSection.getByRole('button', { name: 'Schlagwort hinzufügen' }).click();
    await tagDialog.getByLabel('Neues Schlagwort').fill(longLabel);
    await tagDialog.getByRole('button', { name: 'Schlagwort anlegen' }).click();
    await expect(tagSection.getByRole('button', { name: new RegExp(`^${longLabel}`) })).toBeVisible();
    expect(await page.evaluate(() => ({ width: document.documentElement.clientWidth, scroll: document.documentElement.scrollWidth }))).toEqual({ width: 375, scroll: 375 });
    await page.setViewportSize({ width: 1280, height: 720 });
    await tagSection.getByRole('button', { name: 'Schlagwort hinzufügen' }).click();
    await tagDialog.getByLabel('Neues Schlagwort').fill('LOCAL TOPIC');
    await tagDialog.getByRole('button', { name: 'Schlagwort anlegen' }).click();
    await expect(tagDialog.getByRole('alert')).toHaveText('Dieser Name existiert bereits.');
    await tagDialog.getByLabel('Neues Schlagwort').fill('  ');
    await tagDialog.getByRole('button', { name: 'Schlagwort anlegen' }).click();
    await expect(tagDialog.getByRole('alert')).toHaveText('Der Name ist ungültig.');
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Zurück zur Liste' }).click();
    await expect(page.getByRole('button', { name: 'Einstellungen', exact: true })).toBeFocused();
    await page.getByRole('button', { name: /Real server article/ }).click();
    await expect(page.getByRole('link', { name: /Original öffnen/ })).toHaveAttribute('href', 'https://example.org/article');
    // Category and tags are edited in the chip panels, next to the vote buttons.
    const editChips = page.getByRole('region', { name: 'Stimmen und Präferenzen' });
    const tagChipNamed = (label: string) => editChips.getByRole('button', { name: new RegExp(`^Schlagwort: ${label},`) });
    await expect(tagChipNamed('Historical topic')).toBeVisible();
    await editChips.getByRole('button', { name: 'Schlagwort hinzufügen' }).click();
    const addTag = editChips.getByRole('textbox', { name: 'Schlagwort hinzufügen' });
    await addTag.fill('Historical');
    await expect(editChips.getByRole('group', { name: 'Schlagwort hinzufügen' }).getByRole('button', { name: /^Historical topic/ })).toHaveCount(0);
    await addTag.fill('New topic');
    await editChips.getByRole('group', { name: 'Schlagwort hinzufügen' }).getByRole('button', { name: 'New topic', exact: true }).click();
    await expect(tagChipNamed('New topic')).toBeVisible();
    await page.keyboard.press('Escape');
    await editChips.getByRole('button', { name: /^Kategorie: / }).first().click();
    await editChips.getByRole('combobox', { name: 'Kategorie ändern' }).selectOption({ label: 'Collision first' });
    await expect(editChips.getByRole('status')).toHaveText('Kategorie „Collision first“ gespeichert.');
    await tagChipNamed('Historical topic').click();
    await editChips.getByRole('button', { name: 'Schlagwort entfernen' }).click();
    await expect(tagChipNamed('Historical topic')).toHaveCount(0);
    expect((await database.pool.query('select assignment_revision from articles where id = $1', [articleId])).rows[0].assignment_revision).toBe(3);
    await tagChipNamed('New topic').click();
    await editChips.getByRole('button', { name: 'Schlagwort entfernen' }).click();
    await expect(tagChipNamed('New topic')).toHaveCount(0);
    // Source, category and tags are chips with this article's vote and the target's preference; one click per vote.
    const realRow = page.locator('li[data-article-id]').filter({ hasText: 'Real server article' });
    const chips = page.getByRole('region', { name: 'Stimmen und Präferenzen' });
    const panel = (noun: string, label: string) => chips.getByRole('group', { name: `Aktionen für ${noun} ${label}` });
    const sourceChip = chips.getByRole('button', { name: /^Quelle: Real feed,/ });
    const tagChip = chips.getByRole('button', { name: /^Schlagwort: Local topic,/ });
    const categoryChip = chips.getByRole('button', { name: /^Kategorie: Collision first,/ });
    await expect(chips.getByRole('button', { name: 'Neutral', exact: true })).toHaveCount(0);
    await expect(realRow.getByText('Feedback', { exact: true })).toHaveCount(0);
    await sourceChip.click();
    await panel('Quelle', 'Real feed').getByRole('button', { name: '👍 Mehr davon' }).click();
    await expect(chips.getByRole('status')).toContainText('Gespeichert: Mehr davon für Quelle „Real feed“.');
    await expect(sourceChip).toHaveAccessibleName(/Stimme: mehr davon, Präferenz (0,00|[+−][01],\d\d), \d+ Signale?$/);
    await expect(realRow.getByText('Feedback', { exact: true })).toBeVisible();
    expect((await database.pool.query('select value from source_votes where article_id = $1', [articleId])).rows).toEqual([{ value: 1 }]);
    // Switching chips closes the first panel.
    await tagChip.click();
    await expect(panel('Quelle', 'Real feed')).toHaveCount(0);
    await panel('Schlagwort', 'Local topic').getByRole('button', { name: '👍 Mehr davon' }).click();
    await expect(chips.getByRole('status')).toContainText('Gespeichert: Mehr davon für Schlagwort „Local topic“.');
    expect((await database.pool.query('select value from tag_votes where article_id = $1', [articleId])).rows).toEqual([{ value: 1 }]);
    await panel('Schlagwort', 'Local topic').getByRole('button', { name: '👎 Weniger davon' }).click();
    await expect(chips.getByRole('status')).toContainText('Gespeichert: Weniger davon für Schlagwort „Local topic“.');
    await expect(tagChip).toHaveAccessibleName(/Stimme: weniger davon, Präferenz (0,00|[+−][01],\d\d), \d+ Signale?$/);
    expect((await database.pool.query('select value from tag_votes where article_id = $1', [articleId])).rows).toEqual([{ value: -1 }]);
    expect((await database.pool.query('select value from source_votes where article_id = $1', [articleId])).rows).toEqual([{ value: 1 }]);
    await categoryChip.click();
    await panel('Kategorie', 'Collision first').getByRole('button', { name: '👍 Mehr davon' }).click();
    await expect(categoryChip).toHaveAccessibleName(/Stimme: mehr davon/);
    expect((await database.pool.query('select value from category_votes where article_id = $1', [articleId])).rows).toEqual([{ value: 1 }]);
    // A detached tag keeps its vote as a muted chip that only offers removal.
    await tagChip.click();
    await panel('Schlagwort', 'Local topic').getByRole('button', { name: 'Schlagwort entfernen' }).click();
    await expect(chips.getByRole('status')).toContainText('Schlagwort „Local topic“ entfernt.');
    expect((await database.pool.query('select value from tag_votes where article_id = $1 and tag_id = $2', [articleId, tag])).rows).toEqual([{ value: -1 }]);
    const detachedChip = chips.getByRole('button', { name: /^Schlagwort: Local topic \(entfernt\),/ });
    await detachedChip.click();
    await expect(panel('Schlagwort', 'Local topic').getByRole('button')).toHaveText(['Stimme entfernen']);
    await panel('Schlagwort', 'Local topic').getByRole('button', { name: 'Stimme entfernen' }).click();
    await expect(chips.getByRole('status')).toContainText('Stimme für Schlagwort „Local topic“ entfernt.');
    await expect(detachedChip).toHaveCount(0);
    expect((await database.pool.query('select value from tag_votes where article_id = $1 and tag_id = $2', [articleId, tag])).rows).toEqual([]);
    // The open article may be scrolled past its header, so its actions also float at the bottom: use the row's own.
    const outbox = realRow.getByRole('button', { name: 'Weitergeben', exact: true }).first();
    await outbox.click();
    await expect(outbox).toHaveAttribute('aria-pressed', 'true');
    await outbox.click();
    await expect(outbox).toHaveAttribute('aria-pressed', 'false');
    await outbox.click();
    await expect(outbox).toHaveAttribute('aria-pressed', 'true');
    const acknowledgement = await app.inject({ method: 'POST', url: '/api/v1/outbox/acknowledgements', headers: { host: `127.0.0.1:${port}` }, payload: { articleIds: [articleId] } });
    expect(acknowledgement.json().confirmed).toEqual([articleId]);
    await expect(outbox).toHaveAttribute('title', 'Weitergegeben – erneut weitergeben');
    const read = realRow.getByRole('button', { name: 'Als gelesen markieren', exact: true }).first();
    await read.click();
    await expect(read).toHaveAttribute('aria-pressed', 'true');
    await chooseView(page, 'Gelesen');
    await expect(page.getByRole('button', { name: /Real server article/ })).toBeVisible();

    // Real same-origin URL intake, no processing worker or network fixture.
    await page.setViewportSize({ width: 390, height: 850 });
    await page.reload();
    await chooseView(page, 'Ungelesen');
    // On a phone, adding a link sits at the top of the lists drawer.
    await page.getByRole('button', { name: 'Listen', exact: true }).click();
    await page.getByRole('button', { name: 'Link zur Leseliste hinzufügen', exact: true }).click();
    const addressField = page.getByLabel('Webadresse (URL)');
    await addressField.fill('http://127.0.0.1/');
    await page.getByRole('button', { name: 'Link speichern' }).click();
    await expect(page.getByRole('alert')).toContainText('gültige öffentliche HTTP- oder HTTPS-Adresse');
    await expect(addressField).toHaveValue('http://127.0.0.1/');
    for (const url of ['HTTPS://EXAMPLE.ORG:443/manual-story#section', 'https://example.org/manual-story']) {
      // A saved link closes the dialog; the next one opens it again.
      if (!await addressField.isVisible()) await page.getByRole('button', { name: 'Link zur Leseliste hinzufügen', exact: true }).click();
      await addressField.fill(url);
      await page.getByRole('button', { name: 'Link speichern' }).click();
      await expect(page.getByRole('status').filter({ hasText: 'Link in der Leseliste gespeichert.' })).toBeVisible();
      await expect(addressField).toHaveCount(0);
    }
    const manualRow = page.locator('li[data-article-id]').filter({ hasText: 'https://example.org/manual-story' });
    // Manual links are bookmarked: "Ungelesen" leaves them out, "Später" lists them.
    await page.reload();
    await expect(manualRow).toHaveCount(0);
    await chooseView(page, 'Später');
    await expect(manualRow).toHaveCount(1);
    await expect(manualRow).toContainText('Manuell hinzugefügt');
    await expect(manualRow).toHaveCount(1);
    expect((await database.pool.query("select state from processing_tasks where action='prepare'")).rows).toEqual([{ state: 'queued' }]);
  } finally {
    if (app) await app.close();
    if (database) await database.close();
    if (container) docker('rm', '--force', '--volumes', container);
  }
});
