import { expect, test, type Page } from '@playwright/test';
import { article, mockReader, uuid } from '../helpers/reader-mock';

const saved = (text: string) => ({ status: 'current' as const, text, contentRevision: 1, limitation: null, completedAt: '2026-12-05T10:00:00Z' });
/** The policy the server sends (src/server/kernel/http/plumbing.ts); vite preview sends none. */
const policy = "default-src 'self'; script-src 'self'; connect-src 'self'; img-src 'self' blob:; frame-src https://www.youtube-nocookie.com; object-src 'none'; frame-ancestors 'none'; base-uri 'none'";

async function openSummary(page: Page, text: string) {
  await page.setViewportSize({ width: 1280, height: 900 });
  const violations: string[] = [];
  page.on('console', message => { if (/Content.Security.Policy/i.test(message.text())) violations.push(message.text()); });
  const state = await mockReader(page, [article(1, { title: 'Erster Artikel' })]);
  await page.route(url => url.pathname === '/', async route => {
    const response = await route.fetch();
    await route.fulfill({ response, headers: { ...response.headers(), 'content-security-policy': policy } });
  });
  state.summaries[uuid(1)] = saved(text);
  await page.goto('/');
  await page.getByRole('button', { name: /Erster Artikel/ }).click();
  const summary = page.getByRole('region', { name: 'Zusammenfassung' });
  await summary.locator('summary').first().click();
  return { summary, violations };
}

test('a mermaid block in a summary renders as a diagram image under the server CSP', async ({ page }) => {
  const { summary, violations } = await openSummary(page, '**TL;DR:** Ablauf.\n\n```mermaid\nflowchart LR\n  A["Anfrage"] --> B["Prüfung"] --> C["Antwort"]\n```\n\n- **Punkt:** Text.');
  const image = summary.getByRole('img', { name: 'Diagramm zur Zusammenfassung' });
  await expect(image).toBeVisible({ timeout: 15000 });
  expect(await image.evaluate((element: HTMLImageElement) => element.src.startsWith('blob:') && element.naturalWidth > 100)).toBe(true);
  await expect(summary.getByText('Punkt:')).toBeVisible();
  await summary.screenshot({ path: 'test-results/summary-diagram.png' });
  // Mermaid's measuring pass sets inline styles the policy blocks (harmless: the finished SVG carries its own
  // stylesheet inside the image); what must not happen is a blocked image or script.
  expect(violations.filter(text => !/inline style/i.test(text))).toEqual([]);
});

test('sequence diagrams with longer labels render in the dark theme too', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('feedrafter.theme', 'dark'));
  const { summary } = await openSummary(page, '```mermaid\nsequenceDiagram\n  participant N as Nutzerin\n  participant S as Server mit langer Bezeichnung\n  N->>S: Anfrage mit Begründung\n  S-->>N: Antwort nach Prüfung\n```');
  await expect(summary.getByRole('img', { name: 'Diagramm zur Zusammenfassung' })).toBeVisible({ timeout: 15000 });
  await summary.screenshot({ path: 'test-results/summary-diagram-dark.png' });
});

test('several diagrams in one summary each render', async ({ page }) => {
  const { summary } = await openSummary(page, '**Architektur**\n\n```mermaid\nflowchart LR\n  A["Client"] --> B["Server"]\n```\n\n**Ablauf**\n\n```mermaid\nsequenceDiagram\n  Client->>Server: Anfrage\n  Server-->>Client: Antwort\n```');
  await expect(summary.getByRole('img', { name: 'Diagramm zur Zusammenfassung' })).toHaveCount(2, { timeout: 15000 });
});

test('an invalid mermaid block falls back to its source', async ({ page }) => {
  const { summary } = await openSummary(page, '```mermaid\nflowchart LR\n  A -->\n```');
  await expect(summary.getByText('Das Diagramm konnte nicht dargestellt werden')).toBeVisible({ timeout: 15000 });
  await expect(summary.locator('pre')).toContainText('flowchart LR');
});

test('nested summary points start collapsed behind a chevron and open on click or keyboard', async ({ page }) => {
  const { summary } = await openSummary(page, '**TL;DR:** Kurz.\n\n- **Erster:** Überblick eins.\n  - **Detail:** Tiefer.\n    - **Feinheit:** Noch tiefer.\n  - **Zweites Detail:** Mehr.\n- **Zweiter:** Ohne Unterpunkte.');
  const first = summary.locator('li details', { hasText: 'Überblick eins.' }).first();
  await expect(summary.getByText('Überblick eins.')).toBeVisible();
  await expect(summary.getByText('Ohne Unterpunkte.')).toBeVisible();
  await expect(summary.getByText('Detail:', { exact: true })).toBeHidden();
  // Only items with sub-items get a chevron.
  await expect(summary.locator('li details > summary span[aria-hidden="true"]')).toHaveCount(2);
  await summary.screenshot({ path: 'test-results/summary-collapsed.png' });
  const background = () => first.locator('> summary > span[aria-hidden="true"]').evaluate(element => getComputedStyle(element).backgroundColor);
  const closed = await background();
  await first.locator('> summary').click();
  await expect(summary.getByText('Detail:', { exact: true })).toBeVisible();
  await expect(summary.getByText('Feinheit:', { exact: true })).toBeHidden();
  const inner = summary.locator('li details', { hasText: 'Detail:' }).last().locator('> summary');
  await inner.focus();
  await page.keyboard.press('Enter');
  await expect(summary.getByText('Feinheit:', { exact: true })).toBeVisible();
  // The opened item's chevron turns; a closed one does not.
  // The badge shows the number of sub-items; on an opened item it is filled and its chevron turns.
  const badge = first.locator('> summary > span[aria-hidden="true"]');
  await expect(badge).toHaveText('2');
  await expect.poll(() => badge.locator('svg').evaluate(element => getComputedStyle(element).rotate)).toBe('90deg');
  expect(await background()).not.toBe(closed);
  await summary.screenshot({ path: 'test-results/summary-opened.png' });
});
