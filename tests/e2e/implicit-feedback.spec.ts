import { expect, test, type Page } from '@playwright/test';
import { article, mockReader, uuid } from '../helpers/reader-mock';

const signals = (calls: string[]) => calls.filter(call => /\/(opened|summary-opened|content-opened)$/.test(call));
const saved = (text: string) => ({ status: 'current' as const, text, contentRevision: 1, limitation: null, completedAt: '2026-12-05T10:00:00Z' });

async function start(page: Page) {
  await page.setViewportSize({ width: 1280, height: 900 });
  const state = await mockReader(page, [article(1, { title: 'Erster Artikel' }), article(2, { title: 'Zweiter Artikel' })]);
  await page.goto('/');
  return state;
}

test('expanding an article reports it as opened once, in the background', async ({ page }) => {
  const state = await start(page);
  const first = page.getByRole('button', { name: /Erster Artikel/ });
  await first.click();
  await expect.poll(() => signals(state.calls)).toEqual([`POST /api/v1/articles/${uuid(1)}/opened`]);
  // Collapsing and expanding again sends nothing more; opening does not mark the article read.
  await first.click();
  await first.click();
  await page.getByRole('button', { name: /Zweiter Artikel/ }).click();
  await expect.poll(() => signals(state.calls)).toEqual([`POST /api/v1/articles/${uuid(1)}/opened`, `POST /api/v1/articles/${uuid(2)}/opened`]);
  expect(state.calls.filter(call => call.startsWith('PATCH'))).toEqual([]);
});

test('a failed report is dropped, not retried, and does not disturb the reader', async ({ page }) => {
  const state = await start(page);
  let attempts = 0;
  await page.route('**/api/v1/articles/*/opened', route => { attempts++; return route.fulfill({ status: 500, json: { error: { message: 'down' } } }); });
  const first = page.getByRole('button', { name: /Erster Artikel/ });
  await first.click();
  await expect.poll(() => attempts).toBe(1);
  await first.click();
  await first.click();
  await expect(page.getByRole('region', { name: 'Stimmen und Präferenzen' })).toBeVisible();
  expect(attempts).toBe(1);
  expect(state.calls.filter(call => call.startsWith('PATCH'))).toEqual([]);
});

test('a saved summary stays collapsed until opened; a summary requested here opens when ready', async ({ page }) => {
  const state = await start(page);
  state.summaries[uuid(1)] = saved('Kurzfassung eins');
  await page.getByRole('button', { name: /Erster Artikel/ }).click();
  const summary = page.getByRole('region', { name: 'Zusammenfassung' });
  await expect(summary.getByText('Kurzfassung eins')).toBeHidden();
  expect(signals(state.calls)).not.toContain(`POST /api/v1/articles/${uuid(1)}/summary-opened`);
  await summary.locator('summary').click();
  await expect(summary.getByText('Kurzfassung eins')).toBeVisible();
  await expect.poll(() => signals(state.calls)).toContain(`POST /api/v1/articles/${uuid(1)}/summary-opened`);

  // Article 2: requested in the detail view, the summary opens (and counts as opened) once the worker has finished.
  await page.getByRole('button', { name: /Zweiter Artikel/ }).click();
  const second = page.getByRole('region', { name: 'Zusammenfassung' });
  await second.getByRole('button', { name: 'Zusammenfassung anfordern' }).click();
  await expect.poll(() => state.calls).toContain(`POST /api/v1/articles/${uuid(2)}/summary`);
  expect(signals(state.calls)).not.toContain(`POST /api/v1/articles/${uuid(2)}/summary-opened`);
  state.summaries[uuid(2)] = saved('Kurzfassung zwei');
  await page.evaluate(id => window.__feed.emit({ type: 'activity.changed', articleIds: [id] }), uuid(2));
  await expect(second.getByText('Kurzfassung zwei')).toBeVisible();
  await expect.poll(() => signals(state.calls)).toContain(`POST /api/v1/articles/${uuid(2)}/summary-opened`);
});

test('expanding the raw text reports its own signal once', async ({ page }) => {
  const state = await start(page);
  await page.getByRole('button', { name: /Erster Artikel/ }).click();
  await expect.poll(() => signals(state.calls)).toEqual([`POST /api/v1/articles/${uuid(1)}/opened`]);
  const raw = page.locator('summary', { hasText: /^Text$/ });
  await raw.click();
  await expect.poll(() => signals(state.calls)).toEqual([`POST /api/v1/articles/${uuid(1)}/opened`, `POST /api/v1/articles/${uuid(1)}/content-opened`]);
  await raw.click();
  await raw.click();
  await expect(page.getByRole('region', { name: 'Text', exact: true })).toBeVisible();
  expect(signals(state.calls)).toEqual([`POST /api/v1/articles/${uuid(1)}/opened`, `POST /api/v1/articles/${uuid(1)}/content-opened`]);
});

test('a summary that exists without being requested here (automatic or bulk) stays collapsed and unreported', async ({ page }) => {
  const state = await start(page);
  await page.getByRole('button', { name: /Erster Artikel/ }).click();
  const summary = page.getByRole('region', { name: 'Zusammenfassung' });
  await expect(summary.getByRole('button', { name: 'Zusammenfassung anfordern' })).toBeVisible();
  state.summaries[uuid(1)] = saved('Automatisch erstellt');
  await page.evaluate(id => window.__feed.emit({ type: 'activity.changed', articleIds: [id] }), uuid(1));
  await expect(summary.locator('summary')).toBeVisible();
  await expect(summary.getByText('Automatisch erstellt')).toBeHidden();
  expect(signals(state.calls)).not.toContain(`POST /api/v1/articles/${uuid(1)}/summary-opened`);
});
