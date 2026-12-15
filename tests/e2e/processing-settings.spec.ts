import { expect, test, type Locator, type Page } from '@playwright/test';
import { article, mockReader, type ReaderMock } from '../helpers/reader-mock';

/** Models and limits live under "KI & Limits"; the import schedule under "Allgemein". */
async function openProcessing(page: Page, tab = 'KI & Limits') {
  await page.goto('/');
  const menu = page.getByRole('button', { name: 'Menü', exact: true });
  if (await menu.isVisible()) await menu.click();
  await page.getByRole('button', { name: 'Einstellungen', exact: true }).click();
  await page.getByRole('tab', { name: tab, exact: true }).click();
}
const openImport = (page: Page) => openProcessing(page, 'Allgemein');

async function seed(page: Page): Promise<ReaderMock> {
  return mockReader(page, [article(1)]);
}

const panel = (page: Page) => page.getByRole('tabpanel', { name: 'KI & Limits', exact: true });
const limits = (page: Page) => page.getByRole('region', { name: 'Limits', exact: true });
const usage = (page: Page) => page.getByRole('region', { name: 'Verbrauch', exact: true });
const models = (page: Page) => page.getByRole('region', { name: 'Modelle', exact: true });
const role = (page: Page, name: string) => models(page).getByRole('group', { name, exact: true });
const importer = (page: Page) => page.getByRole('region', { name: 'Automatischer Import', exact: true });
const card = (page: Page, name: string) => limits(page).getByRole('form', { name, exact: true });
const todayRow = (page: Page) => usage(page).getByRole('row', { name: /^Heute/ });
const patches = (state: ReaderMock) => state.processing.patches;
const usageReads = (state: ReaderMock) => state.calls.filter(call => call === 'GET /api/v1/usage').length;
const noOverflow = async (page: Page, width: number) => expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
const tall = async (locator: Locator, minimum = 44) => expect((await locator.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(minimum);

test.describe('KI & Limits', () => {
  test('is the last tab and shows models, limits and usage from the server; the import sits under Allgemein', async ({ page }) => {
    const state = await seed(page);
    await openProcessing(page);
    await expect(page.getByRole('tab').last()).toHaveText('KI & Limits');
    await expect(page.getByRole('tab', { name: 'KI & Limits', exact: true })).toHaveAttribute('aria-selected', 'true');
    await expect(panel(page).getByRole('region')).toHaveCount(3);
    await expect(panel(page).getByRole('heading', { level: 2 })).toHaveText(['Modelle', 'Limits', 'Verbrauch']);

    // Limits: one card per bucket with what runs in it.
    const automatic = card(page, 'Automatisch');
    await expect(automatic).toContainText('Schlagwörter, Bewertungen, automatische Zusammenfassungen und die Aufbereitung von Lesezeichen');
    await expect(automatic.getByLabel('Tageslimit (Anfragen pro Tag)', { exact: true })).toHaveValue('250');
    await expect(automatic.getByLabel('Unbegrenzt', { exact: true })).not.toBeChecked();
    await expect(automatic.getByLabel('Gleichzeitige Anfragen', { exact: true })).toHaveValue('1');
    await expect(automatic.getByRole('button', { name: 'Speichern', exact: true })).toBeDisabled();
    const interactive = card(page, 'Interaktiv');
    await expect(interactive).toContainText('Zusammenfassungen, die du im Artikel ausdrücklich anforderst');
    await expect(interactive.getByLabel('Tageslimit (Anfragen pro Tag)', { exact: true })).toHaveValue('50');
    const classifier = card(page, 'Qualität & Kategorie (JEV)');
    await expect(classifier).toContainText('Kein Tageslimit');
    await expect(classifier.getByRole('spinbutton')).toHaveCount(0);
    await expect(classifier.getByLabel('Gleichzeitige Anfragen', { exact: true })).toHaveValue('2');
    // A bucket that nothing uses yet has no controls and says so.
    const transcription = limits(page).getByRole('group', { name: 'Lokale Transkription', exact: true });
    await expect(transcription).toContainText('Noch nicht in Betrieb');
    await expect(transcription.getByRole('button')).toHaveCount(0);
    await expect(limits(page)).toContainText('Mitternacht UTC');
    await expect(limits(page)).toContainText('Eine Änderung gilt ab der nächsten Anfrage');

    // Usage: today against the limit, the other days plain, a sum row.
    const table = usage(page).getByRole('table', { name: /Anfragen pro UTC-Tag/ });
    await expect(table.getByRole('columnheader')).toHaveText(['Tag (UTC)', 'Automatisch', 'Interaktiv', 'Qualität & Kategorie']);
    await expect(table.getByRole('row')).toHaveCount(1 + 7 + 1);
    await expect(todayRow(page).getByRole('cell')).toHaveText(['6 / 250', '2 / 50', '41kein Tageslimit']);
    await expect(table.getByRole('row', { name: /^So\., 06\.12\./ }).getByRole('cell')).toHaveText(['120', '0', '380']);
    await expect(table.getByRole('row', { name: /^Summe \(7 Tage\)/ }).getByRole('cell')).toHaveText(['159', '11', '421']);
    await expect(table.locator('time').first()).toHaveAttribute('datetime', '2026-12-07');

    // Import: switch, interval and the schedule the server computed.
    await page.getByRole('tab', { name: 'Allgemein', exact: true }).click();
    await expect(importer(page).getByLabel('Automatisch importieren', { exact: true })).toBeChecked();
    await expect(importer(page).getByLabel('Intervall', { exact: true })).toHaveValue('4');
    await expect(importer(page).getByLabel('Einheit des Intervalls', { exact: true })).toHaveValue('hours');
    await expect(importer(page)).toContainText('Gespeichert: alle 4 Stunden');
    await expect(importer(page).locator('time')).toHaveAttribute('datetime', state.processing.import.nextImportAt!);
    await expect(importer(page).getByRole('button', { name: 'Speichern', exact: true })).toBeDisabled();

    expect(state.calls.filter(call => call.startsWith('PATCH'))).toEqual([]);
  });

  test('explains each setting in an inline help that opens by keyboard', async ({ page }) => {
    await seed(page);
    await openProcessing(page);
    const help = limits(page).getByRole('button', { name: 'Info: Tageslimit Automatisch', exact: true });
    await expect(help).toHaveAttribute('aria-expanded', 'false');
    await help.focus();
    await page.keyboard.press('Enter');
    await expect(help).toHaveAttribute('aria-expanded', 'true');
    await expect(card(page, 'Automatisch').getByText('Höchstzahl der Anfragen dieser Gruppe pro UTC-Tag')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(help).toHaveAttribute('aria-expanded', 'false');
    await expect(help).toBeFocused();
    await limits(page).getByRole('button', { name: 'Info: Gleichzeitige Anfragen Interaktiv', exact: true }).click();
    await expect(card(page, 'Interaktiv').getByText('mehr als eine gleichzeitige Anfrage entsteht nur')).toBeVisible();
    await page.getByRole('tab', { name: 'Allgemein', exact: true }).click();
    await importer(page).getByRole('button', { name: 'Info: Automatisch importieren', exact: true }).click();
    await expect(importer(page).getByText('holt er den Import einmal nach')).toBeVisible();
    await importer(page).getByRole('button', { name: 'Info: Import-Intervall', exact: true }).click();
    await expect(importer(page).getByText('Beim Speichern beginnt das Intervall neu')).toBeVisible();
  });

  test('saves one bucket with only the changed field and refreshes today against the new limit', async ({ page }) => {
    const state = await seed(page);
    await openProcessing(page);
    const automatic = card(page, 'Automatisch');
    const save = automatic.getByRole('button', { name: 'Speichern', exact: true });
    await expect(todayRow(page)).toContainText('6 / 250');
    // The reader's limit warning reads today's usage too; count the settings' own reads from here.
    const reads = usageReads(state) - 1;
    expect(reads).toBeGreaterThanOrEqual(0);
    await automatic.getByLabel('Tageslimit (Anfragen pro Tag)', { exact: true }).fill('300');
    await expect(save).toBeEnabled();
    await save.click();
    await expect(automatic.getByText('Gespeichert. Gilt ab der nächsten Anfrage.')).toBeVisible();
    expect(patches(state)).toEqual([{ path: '/api/v1/settings/budgets/automatic', body: { dailyRequests: 300 } }]);
    await expect(automatic.getByLabel('Tageslimit (Anfragen pro Tag)', { exact: true })).toHaveValue('300');
    await expect(save).toBeDisabled();
    await expect(todayRow(page)).toContainText('6 / 300');
    expect(usageReads(state) - reads).toBe(2);
    // Other buckets are untouched.
    await expect(card(page, 'Interaktiv').getByLabel('Tageslimit (Anfragen pro Tag)', { exact: true })).toHaveValue('50');
    expect(state.processing.budgets.map(budget => budget.dailyRequests)).toEqual([300, 50, null, null]);

    // Concurrency and daily limit together in one request.
    const interactive = card(page, 'Interaktiv');
    await interactive.getByLabel('Gleichzeitige Anfragen', { exact: true }).selectOption('3');
    await interactive.getByLabel('Tageslimit (Anfragen pro Tag)', { exact: true }).fill('75');
    await interactive.getByRole('button', { name: 'Speichern', exact: true }).click();
    await expect(interactive.getByText('Gespeichert. Gilt ab der nächsten Anfrage.')).toBeVisible();
    expect(patches(state).at(-1)).toEqual({ path: '/api/v1/settings/budgets/interactive', body: { dailyRequests: 75, concurrency: 3 } });
    await expect(todayRow(page)).toContainText('2 / 75');

    // The classifier has no daily limit: only concurrency is sent.
    const classifier = card(page, 'Qualität & Kategorie (JEV)');
    await classifier.getByLabel('Gleichzeitige Anfragen', { exact: true }).selectOption('4');
    await classifier.getByRole('button', { name: 'Speichern', exact: true }).click();
    await expect(classifier.getByText('Gespeichert. Gilt ab der nächsten Anfrage.')).toBeVisible();
    expect(patches(state).at(-1)).toEqual({ path: '/api/v1/settings/budgets/classifier', body: { concurrency: 4 } });
  });

  test('"Unbegrenzt" removes the daily limit and typing a number brings it back', async ({ page }) => {
    const state = await seed(page);
    await openProcessing(page);
    const automatic = card(page, 'Automatisch');
    const daily = automatic.getByLabel('Tageslimit (Anfragen pro Tag)', { exact: true });
    const unlimited = automatic.getByLabel('Unbegrenzt', { exact: true });
    await unlimited.check();
    await expect(daily).toBeDisabled();
    await automatic.getByRole('button', { name: 'Speichern', exact: true }).click();
    await expect(automatic.getByText('Gespeichert.')).toBeVisible();
    expect(patches(state)).toEqual([{ path: '/api/v1/settings/budgets/automatic', body: { dailyRequests: null } }]);
    await expect(daily).toHaveValue('');
    await expect(unlimited).toBeChecked();
    await expect(todayRow(page)).toContainText('6unbegrenzt');

    await unlimited.uncheck();
    await expect(daily).toBeEnabled();
    await daily.fill('40');
    await automatic.getByRole('button', { name: 'Speichern', exact: true }).click();
    await expect(automatic.getByLabel('Unbegrenzt', { exact: true })).not.toBeChecked();
    expect(patches(state).at(-1)).toEqual({ path: '/api/v1/settings/budgets/automatic', body: { dailyRequests: 40 } });
    await expect(todayRow(page)).toContainText('6 / 40');
  });

  test('invalid limits are reported without a request; a server error keeps the input', async ({ page }) => {
    const state = await seed(page);
    await openProcessing(page);
    const automatic = card(page, 'Automatisch');
    const daily = automatic.getByLabel('Tageslimit (Anfragen pro Tag)', { exact: true });
    const save = automatic.getByRole('button', { name: 'Speichern', exact: true });
    for (const value of ['0', '1.5', '-2', '']) {
      await daily.fill(value);
      await save.click();
      await expect(automatic.getByRole('alert')).toContainText('Das Tageslimit muss eine ganze Zahl von 1 bis 2.147.483.647 sein');
    }
    expect(patches(state)).toEqual([]);
    await daily.fill('250');
    await expect(save).toBeDisabled();

    await page.route('**/api/v1/settings/budgets/automatic', route => route.request().method() === 'PATCH'
      ? route.fulfill({ status: 500, json: { error: { code: 'INTERNAL', message: 'Datenbank nicht erreichbar', requestId: 'r' } } }) : route.fallback());
    await daily.fill('300');
    await save.click();
    await expect(automatic.getByRole('alert')).toContainText('Datenbank nicht erreichbar');
    await expect(daily).toHaveValue('300');
    await expect(save).toBeEnabled();
    await expect(todayRow(page)).toContainText('6 / 250');
  });

  test('a server ceiling is shown, with what is effective', async ({ page }) => {
    const state = await seed(page);
    state.processing.budgets[0]!.serverCeiling = { daily: 100, concurrency: 1 };
    state.processing.budgets[2]!.serverCeiling = { daily: null, concurrency: 2 };
    await openProcessing(page);
    const automatic = card(page, 'Automatisch');
    await expect(automatic).toContainText('Server-Obergrenze: höchstens 100 Anfragen pro Tag, höchstens 1 gleichzeitig. Die strengere Grenze gilt.');
    await expect(automatic).toContainText('Aktuell wirksam: 100 pro Tag.');
    await expect(todayRow(page)).toContainText('6 / 100');
    // The saved limit stays editable and is what the form shows.
    await expect(automatic.getByLabel('Tageslimit (Anfragen pro Tag)', { exact: true })).toHaveValue('250');
    const classifier = card(page, 'Qualität & Kategorie (JEV)');
    await expect(classifier).toContainText('Server-Obergrenze: höchstens 2 gleichzeitig');
    await expect(classifier).not.toContainText('Aktuell wirksam');
    await expect(card(page, 'Interaktiv')).not.toContainText('Server-Obergrenze');
    await automatic.getByRole('button', { name: 'Info: Server-Obergrenze Automatisch', exact: true }).click();
    await expect(automatic).toContainText('Der Betreiber hat diese Obergrenze in der Server-Umgebung festgelegt');
  });

  test('a daily limit left over on the classifier can be removed', async ({ page }) => {
    const state = await seed(page);
    state.processing.budgets[2]!.dailyRequests = 500;
    await openProcessing(page);
    const classifier = card(page, 'Qualität & Kategorie (JEV)');
    await expect(classifier).toContainText('Aus einer früheren Einstellung ist noch ein Limit von 500 pro Tag gespeichert');
    await expect(classifier).not.toContainText('Kein Tageslimit');
    await expect(classifier).toContainText('500 pro Tag');
    await expect(todayRow(page)).toContainText('41 / 500');
    await classifier.getByRole('button', { name: 'Altes Tageslimit entfernen', exact: true }).click();
    await expect(classifier.getByText('Altes Tageslimit entfernt.')).toBeVisible();
    expect(patches(state)).toEqual([{ path: '/api/v1/settings/budgets/classifier', body: { dailyRequests: null } }]);
    await expect(classifier).toContainText('Kein Tageslimit');
    await expect(classifier.getByRole('button', { name: 'Altes Tageslimit entfernen' })).toHaveCount(0);
    await expect(todayRow(page)).toContainText('41kein Tageslimit');
  });

  test('usage marks a reached limit, reloads on request and reports a failed read with a retry', async ({ page }) => {
    const state = await seed(page);
    state.processing.usage.automatic!['2026-12-07'] = 250;
    let failing = true;
    await page.route('**/api/v1/usage**', route => failing
      ? route.fulfill({ status: 500, json: { error: { code: 'INTERNAL', message: 'Verbrauch gerade nicht lesbar', requestId: 'r' } } }) : route.fallback());
    await openProcessing(page);
    await expect(usage(page).getByRole('alert')).toContainText('Verbrauch gerade nicht lesbar');
    await expect(usage(page).getByRole('table')).toHaveCount(0);
    // A failed usage read does not block the limits or the import.
    await expect(card(page, 'Automatisch').getByLabel('Tageslimit (Anfragen pro Tag)', { exact: true })).toHaveValue('250');
    failing = false;
    await usage(page).getByRole('button', { name: 'Erneut laden', exact: true }).click();
    await expect(todayRow(page)).toContainText('250 / 250');
    await expect(todayRow(page)).toContainText('Limit erreicht');
    await expect(usage(page).getByRole('alert')).toHaveCount(0);

    state.processing.usage.automatic!['2026-12-07'] = 251;
    await usage(page).getByRole('button', { name: 'Aktualisieren', exact: true }).click();
    await expect(todayRow(page)).toContainText('251 / 250');
  });

  test('the import switch and interval save only what changed; the schedule follows the server', async ({ page }) => {
    const state = await seed(page);
    await openImport(page);
    const section = importer(page);
    const save = section.getByRole('button', { name: 'Speichern', exact: true });
    const value = section.getByLabel('Intervall', { exact: true });
    const unit = section.getByLabel('Einheit des Intervalls', { exact: true });
    const before = await section.locator('time').getAttribute('datetime');

    // Only the switch: the interval is not sent.
    await section.getByLabel('Automatisch importieren', { exact: true }).uncheck();
    await save.click();
    await expect(section.getByText('Gespeichert.')).toBeVisible();
    expect(patches(state)).toEqual([{ path: '/api/v1/settings/import', body: { importEnabled: false } }]);
    await expect(section).toContainText('Aus. Es ist kein automatischer Import geplant.');
    await expect(section.getByLabel('Automatisch importieren', { exact: true })).not.toBeChecked();

    // Changing the unit converts the number: 4 hours are 240 minutes, not 4 minutes. Nothing to save yet.
    await section.getByLabel('Automatisch importieren', { exact: true }).check();
    await expect(save).toBeEnabled();
    await unit.selectOption('minutes');
    await expect(value).toHaveValue('240');
    await value.fill('90');
    await save.click();
    await expect(section.getByText('Gespeichert.')).toBeVisible();
    expect(patches(state).at(-1)).toEqual({ path: '/api/v1/settings/import', body: { importEnabled: true, importIntervalSeconds: 5400 } });
    await expect(section).toContainText('Gespeichert: alle 90 Minuten');
    await expect(value).toHaveValue('90');
    await expect(unit).toHaveValue('minutes');
    await expect(section.locator('time')).toHaveAttribute('datetime', state.processing.import.nextImportAt!);
    expect(await section.locator('time').getAttribute('datetime')).not.toBe(before);
    await expect(save).toBeDisabled();

    // Hours that divide evenly are shown as hours again after a reload.
    await unit.selectOption('hours');
    await expect(value).toHaveValue('1.5');
    await value.fill('2');
    await save.click();
    await expect(section).toContainText('Gespeichert: alle 2 Stunden');
    expect(patches(state).at(-1)).toEqual({ path: '/api/v1/settings/import', body: { importIntervalSeconds: 7200 } });
  });

  test('the FreshRSS read-marking switch saves alone and keeps the schedule', async ({ page }) => {
    const state = await seed(page);
    await openImport(page);
    const section = importer(page);
    const markRead = section.getByLabel('Übernommene Artikel in FreshRSS als gelesen markieren', { exact: true });
    const before = await section.locator('time').getAttribute('datetime');
    await expect(markRead).not.toBeChecked();
    await markRead.check();
    await section.getByRole('button', { name: 'Speichern', exact: true }).click();
    await expect(section.getByText('Gespeichert.')).toBeVisible();
    expect(patches(state)).toEqual([{ path: '/api/v1/settings/import', body: { freshrssMarkRead: true } }]);
    await expect(markRead).toBeChecked();
    expect(await section.locator('time').getAttribute('datetime')).toBe(before);
  });

  test('an import interval below one minute is reported without a request', async ({ page }) => {
    const state = await seed(page);
    await openImport(page);
    const section = importer(page);
    const value = section.getByLabel('Intervall', { exact: true });
    await section.getByLabel('Einheit des Intervalls', { exact: true }).selectOption('minutes');
    for (const text of ['0', '0.5', '']) {
      await value.fill(text);
      await section.getByRole('button', { name: 'Speichern', exact: true }).click();
      await expect(section.getByRole('alert')).toContainText('Das Intervall muss mindestens 1 Minute betragen.');
    }
    await value.fill('1');
    await section.getByRole('button', { name: 'Speichern', exact: true }).click();
    await expect(section.getByText('Gespeichert.')).toBeVisible();
    expect(patches(state)).toEqual([{ path: '/api/v1/settings/import', body: { importIntervalSeconds: 60 } }]);
    await expect(section).toContainText('Gespeichert: alle 1 Minute');
  });

  test('the schedule says when an import is due or switched off', async ({ page }) => {
    const state = await seed(page);
    state.processing.import.nextImportAt = null;
    await openImport(page);
    await expect(importer(page)).toContainText('Fällig: startet mit der nächsten Prüfung des Workers');
    await expect(importer(page).locator('time')).toHaveCount(0);
    state.processing.import.nextImportAt = new Date(Date.now() - 5 * 60_000).toISOString();
    await page.reload();
    await expect(page.getByRole('tab', { name: 'Allgemein', exact: true })).toHaveAttribute('aria-selected', 'true');
    await expect(importer(page)).toContainText('Fällig seit');
    await expect(importer(page).locator('time')).toHaveAttribute('datetime', state.processing.import.nextImportAt);
  });

  test('offline disables every control and keeps the shown values', async ({ page, context }) => {
    const state = await seed(page);
    await openProcessing(page);
    await expect(card(page, 'Automatisch').getByLabel('Tageslimit (Anfragen pro Tag)', { exact: true })).toBeEnabled();
    await context.setOffline(true);
    await expect(panel(page).getByText('Offline. Modelle und Limits sind nicht änderbar.')).toBeVisible();
    for (const control of [card(page, 'Automatisch').getByLabel('Tageslimit (Anfragen pro Tag)', { exact: true }), card(page, 'Automatisch').getByLabel('Unbegrenzt', { exact: true }),
      card(page, 'Interaktiv').getByLabel('Gleichzeitige Anfragen', { exact: true }), usage(page).getByRole('button', { name: 'Aktualisieren', exact: true })]) await expect(control).toBeDisabled();
    await expect(card(page, 'Automatisch').getByLabel('Tageslimit (Anfragen pro Tag)', { exact: true })).toHaveValue('250');
    await expect(todayRow(page)).toContainText('6 / 250');
    await page.getByRole('tab', { name: 'Allgemein', exact: true }).click();
    for (const control of [importer(page).getByLabel('Automatisch importieren', { exact: true }), importer(page).getByLabel('Intervall', { exact: true })]) await expect(control).toBeDisabled();
    await page.getByRole('tab', { name: 'KI & Limits', exact: true }).click();
    await context.setOffline(false);
    await expect(panel(page).getByText('Offline. Modelle und Limits sind nicht änderbar.')).toHaveCount(0);
    await expect(card(page, 'Automatisch').getByLabel('Tageslimit (Anfragen pro Tag)', { exact: true })).toBeEnabled();
    expect(patches(state)).toEqual([]);
  });

  test('a failed limits read offers a retry and nothing can be saved meanwhile', async ({ page }) => {
    await seed(page);
    let failing = true;
    await page.route('**/api/v1/settings/budgets', route => failing
      ? route.fulfill({ status: 500, json: { error: { code: 'INTERNAL', message: 'Limits gerade nicht lesbar', requestId: 'r' } } }) : route.fallback());
    await openProcessing(page);
    await expect(limits(page).getByRole('alert')).toContainText('Limits gerade nicht lesbar');
    await expect(limits(page).getByRole('form')).toHaveCount(0);
    failing = false;
    await limits(page).getByRole('button', { name: 'Erneut laden', exact: true }).click();
    await expect(card(page, 'Automatisch')).toBeVisible();
    await expect(limits(page).getByRole('alert')).toHaveCount(0);
  });

  for (const width of [390, 320]) {
    test(`fits ${width}px: no horizontal scroll, 44px targets, the table stays inside`, async ({ page }) => {
      await page.setViewportSize({ width, height: 844 });
      const state = await seed(page);
      state.processing.budgets[0]!.serverCeiling = { daily: 100, concurrency: 1 };
      state.processing.budgets[2]!.dailyRequests = 500;
      // A seven-digit count is far beyond any real limit, but must not break the 390px layout; 320px is checked with realistic numbers.
      if (width >= 390) state.processing.usage.automatic!['2026-12-07'] = 1_234_567;
      await openProcessing(page);
      await expect(card(page, 'Automatisch')).toBeVisible();
      await expect(todayRow(page)).toBeVisible();
      await noOverflow(page, width);

      for (const control of [
        card(page, 'Automatisch').getByLabel('Tageslimit (Anfragen pro Tag)', { exact: true }), card(page, 'Automatisch').getByLabel('Gleichzeitige Anfragen', { exact: true }),
        card(page, 'Automatisch').getByRole('button', { name: 'Speichern', exact: true }), card(page, 'Qualität & Kategorie (JEV)').getByRole('button', { name: 'Altes Tageslimit entfernen' }),
        usage(page).getByRole('button', { name: 'Aktualisieren', exact: true }),
      ]) await tall(control);
      await tall(card(page, 'Automatisch').locator('label', { hasText: 'Unbegrenzt' }));
      for (const help of await panel(page).getByRole('button', { name: /^Info: / }).all()) {
        const box = await help.boundingBox();
        expect(box?.width ?? 0).toBeGreaterThanOrEqual(44);
        expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
      }
      // At 390px the table fits its box. Below that it scrolls inside a keyboard-focusable box (never the page) and the last column can be reached.
      const box = usage(page).locator('table').locator('..');
      const fit = await box.evaluate(wrapper => ({ table: wrapper.scrollWidth, box: wrapper.clientWidth }));
      if (width >= 390) expect(fit.table).toBeLessThanOrEqual(fit.box);
      else {
        await expect(box).toHaveAttribute('tabindex', '0');
        const last = usage(page).getByRole('columnheader', { name: 'Qualität & Kategorie', exact: true });
        await last.scrollIntoViewIfNeeded();
        expect((await last.boundingBox())!.x + (await last.boundingBox())!.width).toBeLessThanOrEqual(width);
        await noOverflow(page, width);
      }

      // Opened helps and the save notes also stay inside.
      for (const help of await panel(page).getByRole('button', { name: /^Info: / }).all()) await help.click();
      await card(page, 'Automatisch').getByLabel('Tageslimit (Anfragen pro Tag)', { exact: true }).fill('3');
      await card(page, 'Automatisch').getByRole('button', { name: 'Speichern', exact: true }).click();
      await expect(card(page, 'Automatisch').getByText('Gespeichert. Gilt ab der nächsten Anfrage.')).toBeVisible();
      await noOverflow(page, width);

      // The import schedule, now under "Quellen & Import", keeps the same targets.
      await page.getByRole('tab', { name: 'Allgemein', exact: true }).click();
      for (const control of [importer(page).getByLabel('Intervall', { exact: true }), importer(page).getByLabel('Einheit des Intervalls', { exact: true }), importer(page).getByRole('button', { name: 'Speichern', exact: true })]) await tall(control);
      await tall(importer(page).locator('label', { hasText: 'Automatisch importieren' }));
      await noOverflow(page, width);
    });
  }

  test.describe('Modelle', () => {
    const confirmation = (page: Page) => models(page).getByRole('alertdialog');
    // A `<details>` element is a group too; the role cards are the ones inside the list.
    const cards = (page: Page) => models(page).locator('ul > li > [role="group"]');
    const pick = async (page: Page, label: string) => role(page, 'Zusammenfassung').getByLabel('Modell', { exact: true }).selectOption({ label });
    const textModel = 'OpenAI Codex · gpt-6-luna (Textmodell)';

    test('lists the used roles, fixes the five processing roles and keeps unused ones collapsed', async ({ page }) => {
      const state = await seed(page);
      await openProcessing(page);
      await expect(models(page).getByRole('heading', { name: 'Modelle', exact: true })).toBeVisible();
      await expect(cards(page)).toHaveCount(6);
      await expect(cards(page).getByRole('heading')).toHaveText(['Qualitätsprüfung', 'Kategorie', 'Schlagwörter', 'Bewertungen', 'Textverdichtung', 'Zusammenfassung']);

      // The five processing roles run one pair each: shown, with the reason, and nothing to choose or save.
      for (const [name, text] of [['Qualitätsprüfung', 'TypeSafe · jev-latest (Klassifizierer)'], ['Kategorie', 'TypeSafe · jev-latest (Klassifizierer)'], ['Bewertungen', 'TypeSafe · jev-latest (Klassifizierer)'],
        ['Schlagwörter', 'OpenAI Codex · gpt-6-luna (Textmodell)'], ['Textverdichtung', 'OpenAI Codex · gpt-6-luna (Textmodell)']]) {
        const fixed = role(page, name!);
        await expect(fixed).toContainText(text!);
        await expect(fixed).toContainText('Fest vorgegeben');
        await expect(fixed.getByRole('combobox')).toHaveCount(0);
        await expect(fixed.getByRole('button')).toHaveCount(0);
      }

      // The summary is the one role with a choice: unset or the text model.
      const summary = role(page, 'Zusammenfassung');
      const select = summary.getByLabel('Modell', { exact: true });
      await expect(select).toHaveValue('');
      await expect(select.locator('option')).toHaveText(['Nicht festgelegt (Standard)', textModel]);
      await expect(summary.getByRole('button', { name: 'Speichern', exact: true })).toBeDisabled();
      await expect(summary.getByRole('button', { name: 'Standard wiederherstellen' })).toHaveCount(0);

      // Roles no code runs are collapsed and read-only.
      const unused = models(page).locator('details');
      await expect(unused).not.toHaveAttribute('open', '');
      await expect(unused.locator('summary')).toHaveText('Nicht verwendete Aufgaben (3)');
      await unused.locator('summary').click();
      await expect(unused.getByRole('heading')).toHaveText(['Inhaltsextraktion', 'Chat', 'Transkription']);
      await expect(unused.getByText('nicht verwendet', { exact: true })).toHaveCount(3);
      await expect(unused.getByRole('combobox')).toHaveCount(0);
      await expect(unused.getByRole('button')).toHaveCount(0);
      expect(patches(state)).toEqual([]);
    });

    test('a change asks first with the four warnings; cancelling sends nothing', async ({ page }) => {
      const state = await seed(page);
      await openProcessing(page);
      const summary = role(page, 'Zusammenfassung');
      await pick(page, textModel);
      await summary.getByRole('button', { name: 'Speichern', exact: true }).click();

      const dialog = confirmation(page);
      await expect(dialog).toHaveAccessibleName('Modell für „Zusammenfassung“ ändern?');
      await expect(dialog).toContainText('Von: Nicht festgelegt');
      await expect(dialog).toContainText(`Zu: ${textModel}`);
      await expect(dialog).toContainText('Kosten können sich ändern');
      await expect(dialog).toContainText('Vorhandene Bewertungen und Schlagwörter bleiben erhalten. Ergebnisse von Aufgaben, die gerade laufen, gelten als veraltet');
      await expect(dialog).toContainText('Wartende Aufgaben können mit „Konfiguration erforderlich“ fehlschlagen');
      await expect(dialog).toContainText('Zusammenfassungen funktionieren nur mit unterstützten Modellen');
      await expect(dialog.getByRole('button', { name: 'Abbrechen', exact: true })).toBeFocused();
      // Nothing can be edited while the question is open.
      await expect(summary.getByLabel('Modell', { exact: true })).toBeDisabled();
      await expect(summary.getByRole('button', { name: 'Speichern', exact: true })).toBeDisabled();

      await dialog.getByRole('button', { name: 'Abbrechen', exact: true }).click();
      await expect(dialog).toHaveCount(0);
      await expect(summary.getByRole('button', { name: 'Speichern', exact: true })).toBeFocused();
      await expect(summary.getByLabel('Modell', { exact: true })).toHaveValue('openai-codex/gpt-6-luna');
      expect(patches(state)).toEqual([]);
      expect(state.processing.epoch).toBe(1);

      // Escape cancels as well.
      await summary.getByRole('button', { name: 'Speichern', exact: true }).click();
      await expect(dialog).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0);
      expect(patches(state)).toEqual([]);
    });

    test('confirming saves the pair; "Standard wiederherstellen" confirms again and unsets it', async ({ page }) => {
      const state = await seed(page);
      await openProcessing(page);
      const summary = role(page, 'Zusammenfassung');
      await pick(page, textModel);
      await summary.getByRole('button', { name: 'Speichern', exact: true }).click();
      await confirmation(page).getByRole('button', { name: 'Modell ändern', exact: true }).click();
      await expect(summary.getByText('Gespeichert.', { exact: true })).toBeVisible();
      await expect(confirmation(page)).toHaveCount(0);
      expect(patches(state)).toEqual([{ path: '/api/v1/settings/models/summary', body: { provider: 'openai-codex', model: 'gpt-6-luna' } }]);
      expect(state.processing.epoch).toBe(2);
      await expect(summary.getByLabel('Modell', { exact: true })).toHaveValue('openai-codex/gpt-6-luna');
      await expect(summary).toBeFocused();
      await expect(summary.getByRole('button', { name: 'Speichern', exact: true })).toBeDisabled();
      // The five fixed roles were not touched.
      await expect(role(page, 'Bewertungen')).toContainText('TypeSafe · jev-latest (Klassifizierer)');

      await summary.getByRole('button', { name: 'Standard wiederherstellen', exact: true }).click();
      await expect(confirmation(page)).toHaveAccessibleName('Standard für „Zusammenfassung“ wiederherstellen?');
      await expect(confirmation(page)).toContainText('Von: OpenAI Codex');
      await expect(confirmation(page)).toContainText('Zu: Nicht festgelegt');
      await expect(confirmation(page)).toContainText('Kosten können sich ändern');
      await confirmation(page).getByRole('button', { name: 'Wiederherstellen', exact: true }).click();
      await expect(summary.getByText('Gespeichert.', { exact: true })).toBeVisible();
      expect(patches(state).at(-1)).toEqual({ path: '/api/v1/settings/models/summary', body: { provider: null, model: null } });
      await expect(summary.getByLabel('Modell', { exact: true })).toHaveValue('');
      await expect(summary.getByRole('button', { name: 'Standard wiederherstellen' })).toHaveCount(0);
      expect(state.processing.epoch).toBe(3);
    });

    test('a rejected save keeps the stored value and says so', async ({ page }) => {
      const state = await seed(page);
      await openProcessing(page);
      const summary = role(page, 'Zusammenfassung');
      await pick(page, textModel);
      await summary.getByRole('button', { name: 'Speichern', exact: true }).click();
      // The role stopped being used meanwhile (processing was switched off on the server).
      state.processing.processingEnabled = false;
      await confirmation(page).getByRole('button', { name: 'Modell ändern', exact: true }).click();
      await expect(summary.getByRole('alert')).toContainText('Der Server hat diese Auswahl abgelehnt');
      await expect(confirmation(page)).toHaveCount(0);
      expect(patches(state)).toEqual([]);
      expect(state.processing.models.find(row => row.role === 'summary')!.model).toBeNull();
      await expect(summary.getByRole('button', { name: 'Modell ändern' })).toHaveCount(0);
      await expect(summary.getByRole('button', { name: 'Speichern', exact: true })).toBeFocused();
    });

    test('a saved value the server cannot run is flagged and can be reset; the restart hint follows the server', async ({ page }) => {
      const state = await seed(page);
      const stored = state.processing.models;
      stored.find(row => row.role === 'quality')!.model = 'jev-old';
      Object.assign(stored.find(row => row.role === 'summary')!, { provider: 'openai', model: 'gpt-4.1-mini' });
      state.processing.restartPending = ['tags'];
      await openProcessing(page);

      const quality = role(page, 'Qualitätsprüfung');
      await expect(quality).toContainText('typesafe/jev-old');
      await expect(quality).not.toContainText('Fest vorgegeben');
      await expect(quality).toContainText('Der Server kann für diese Aufgabe nur TypeSafe · jev-latest (Klassifizierer) ausführen');
      await expect(quality.getByRole('alert')).toContainText('Der Worker startet damit die KI-Verarbeitung nicht');
      await expect(role(page, 'Zusammenfassung').getByRole('alert')).toContainText('Zusammenfassungen sind damit abgeschaltet');
      // The unsupported value stays selected, so "Nicht festgelegt" is a change the user can make.
      const unsupported = role(page, 'Zusammenfassung').getByLabel('Modell', { exact: true });
      await expect(unsupported).toHaveValue('openai/gpt-4.1-mini');
      await expect(role(page, 'Zusammenfassung').getByRole('button', { name: 'Speichern', exact: true })).toBeDisabled();
      await unsupported.selectOption('');
      await expect(role(page, 'Zusammenfassung').getByRole('button', { name: 'Speichern', exact: true })).toBeEnabled();
      await expect(role(page, 'Schlagwörter').getByRole('status')).toHaveText(/^Neustart von Worker nötig/);
      await expect(role(page, 'Kategorie').getByRole('status')).toHaveCount(0);

      // The deployment default can be restored even where nothing else is selectable; repairing needs a restart.
      await quality.getByRole('button', { name: 'Standard wiederherstellen', exact: true }).click();
      await expect(confirmation(page)).toContainText('Von: typesafe/jev-old');
      await expect(confirmation(page)).toContainText('Zu: TypeSafe · jev-latest (Klassifizierer)');
      await confirmation(page).getByRole('button', { name: 'Wiederherstellen', exact: true }).click();
      await expect(quality.getByText('Gespeichert.', { exact: true })).toBeVisible();
      expect(patches(state)).toEqual([{ path: '/api/v1/settings/models/quality', body: { provider: 'typesafe', model: 'jev-latest' } }]);
      await expect(quality.getByRole('alert')).toHaveCount(0);
      await expect(quality.getByRole('status').filter({ hasText: 'Neustart' })).toHaveText(/^Neustart von Worker nötig/);
      await expect(quality.getByRole('button', { name: 'Standard wiederherstellen' })).toHaveCount(0);

      // The summary says the web process needs the restart, too.
      await role(page, 'Zusammenfassung').getByRole('button', { name: 'Standard wiederherstellen', exact: true }).click();
      await confirmation(page).getByRole('button', { name: 'Wiederherstellen', exact: true }).click();
      await expect(role(page, 'Zusammenfassung').getByRole('status').filter({ hasText: 'Neustart' })).toHaveText(/^Neustart von Web und Worker nötig/);
    });

    test('says so when the server runs no AI processing', async ({ page }) => {
      const state = await seed(page);
      state.processing.processingEnabled = false;
      await openProcessing(page);
      await expect(models(page)).toContainText('Auf diesem Server ist die KI-Verarbeitung ausgeschaltet');
      await expect(cards(page)).toHaveCount(0);
      await expect(models(page).locator('details summary')).toHaveText('Nicht verwendete Aufgaben (9)');
    });

    test('a failed read offers a retry; offline disables every control', async ({ page, context }) => {
      const state = await seed(page);
      let failing = true;
      await page.route('**/api/v1/settings/models', route => failing
        ? route.fulfill({ status: 500, json: { error: { code: 'INTERNAL', message: 'Modelle gerade nicht lesbar', requestId: 'r' } } }) : route.fallback());
      await openProcessing(page);
      await expect(models(page).getByRole('alert')).toContainText('Modelle gerade nicht lesbar');
      await expect(cards(page)).toHaveCount(0);
      failing = false;
      await models(page).getByRole('button', { name: 'Erneut laden', exact: true }).click();
      const summary = role(page, 'Zusammenfassung');
      await expect(summary).toBeVisible();
      await expect(models(page).getByRole('alert')).toHaveCount(0);

      await pick(page, textModel);
      await expect(summary.getByRole('button', { name: 'Speichern', exact: true })).toBeEnabled();
      await context.setOffline(true);
      await expect(panel(page).getByText('Offline. Modelle und Limits sind nicht änderbar.')).toBeVisible();
      await expect(summary.getByLabel('Modell', { exact: true })).toBeDisabled();
      await expect(summary.getByRole('button', { name: 'Speichern', exact: true })).toBeDisabled();
      await expect(summary.getByLabel('Modell', { exact: true })).toHaveValue('openai-codex/gpt-6-luna');
      await context.setOffline(false);
      await expect(summary.getByRole('button', { name: 'Speichern', exact: true })).toBeEnabled();
      expect(patches(state)).toEqual([]);
    });

    for (const width of [390, 320]) {
      test(`fits ${width}px: the confirmation stays on screen, no horizontal scroll, 44px targets`, async ({ page }) => {
        await page.setViewportSize({ width, height: 844 });
        const state = await seed(page);
        state.processing.models.find(row => row.role === 'category')!.model = 'jev-a-very-long-model-name-that-is-not-served-by-this-deployment-at-all';
        await openProcessing(page);
        const summary = role(page, 'Zusammenfassung');
        await expect(summary).toBeVisible();
        await noOverflow(page, width);
        await tall(summary.getByLabel('Modell', { exact: true }));
        await pick(page, textModel);
        await tall(summary.getByRole('button', { name: 'Speichern', exact: true }));
        await summary.getByRole('button', { name: 'Speichern', exact: true }).click();
        const dialog = confirmation(page);
        await expect(dialog).toBeVisible();
        await noOverflow(page, width);
        for (const name of ['Abbrechen', 'Modell ändern']) await tall(dialog.getByRole('button', { name, exact: true }));
        await dialog.scrollIntoViewIfNeeded();
        const box = (await dialog.boundingBox())!;
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(width);
        await dialog.getByRole('button', { name: 'Abbrechen', exact: true }).click();

        // A long unsupported model name wraps inside its card and the restore button is a full touch target.
        const category = role(page, 'Kategorie');
        await expect(category).toContainText('jev-a-very-long-model-name');
        await tall(category.getByRole('button', { name: 'Standard wiederherstellen', exact: true }));
        await noOverflow(page, width);
        for (const help of await models(page).getByRole('button', { name: /^Info: / }).all()) {
          const helpBox = await help.boundingBox();
          expect(helpBox?.width ?? 0).toBeGreaterThanOrEqual(44);
          expect(helpBox?.height ?? 0).toBeGreaterThanOrEqual(44);
        }
        await models(page).locator('details summary').click();
        await noOverflow(page, width);
        await tall(models(page).locator('details summary'));
      });
    }
  });
});
