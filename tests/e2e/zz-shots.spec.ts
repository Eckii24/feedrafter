import { test } from '@playwright/test';
import { article, mockReader, uuid } from '../helpers/reader-mock';
const out = '/home/matthias/.claude/jobs/2ce5249d/tmp';
const long = Array.from({ length: 12 }, (_, i) => '## Abschnitt ' + (i + 1) + '\n\nEin längerer Absatz der Zusammenfassung, damit man durch den Text scrollen muss und die Aktionsleiste unten erscheint.').join('\n\n');
for (const [name, width] of [['m', 390], ['d', 1280]] as const) test('detail ' + name, async ({ page }) => {
  await page.setViewportSize({ width, height: 844 });
  const state = await mockReader(page, [article(1, { title: 'Kubernetes 1.40 bringt neue Scheduler-Funktionen', isFavorite: true }), article(2, { title: 'Zweiter Artikel' })]);
  state.summaries[uuid(1)] = { status: 'current', text: long, contentRevision: 1, limitation: null, completedAt: '2026-12-05T10:00:00Z' };
  state.attached[uuid(1)] = [uuid(201)];
  await page.goto('/');
  await page.getByRole('button', { name: /Kubernetes 1.40/ }).click();
  await page.waitForTimeout(1000);
  await page.screenshot({ path: out + '/det-' + name + '.png' });
  await page.getByRole('button', { name: 'Weitere Aktionen' }).click();
  await page.screenshot({ path: out + '/det-menu-' + name + '.png' });
  await page.keyboard.press('Escape');
  await page.mouse.wheel(0, 900); await page.waitForTimeout(600);
  await page.screenshot({ path: out + '/det-scroll-' + name + '.png' });
});
