import { expect, test } from '@playwright/test';
import { article, mockReader, uuid } from '../helpers/reader-mock';

test('the activity panel lists the failures of the last 24 hours, grouped by cause and expandable', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const state = await mockReader(page, [article(1)]);
  const failure = (n: number, action: string, errorCode: string, title: string) => ({ taskId: uuid(700 + n), articleId: uuid(1), articleTitle: title, action, scoreName: null, state: 'failed', errorCode, startedAt: null, updatedAt: new Date().toISOString() });
  state.activity = { ...state.activity, counts: { ...state.activity.counts, failedRecent: 3 },
    failures: [failure(1, 'format', 'budget_exhausted', 'Video A'), failure(2, 'format', 'budget_exhausted', 'Video B'), failure(3, 'format', 'provider_failure', 'Artikel C')] } as never;
  await page.goto('/');
  await page.locator('#nav-activity').click();
  const panel = page.locator('#activity-panel');
  const list = panel.locator('details').filter({ hasText: 'Fehler der letzten 24 Stunden (3)' }).first();
  await list.locator('summary').first().click();
  await expect(list.getByText('Aufbereitung: 2×')).toBeVisible();
  await expect(list.getByText('Tageslimit der Anfragen erreicht. Wird am nächsten Tag (UTC) automatisch fortgesetzt.')).toBeVisible();
  await expect(list.getByText('budget_exhausted')).toBeVisible();
  await expect(list.getByText('Video A')).toBeHidden();
  await list.getByText('Aufbereitung: 2×').click();
  await expect(list.getByText('Video A')).toBeVisible();
  await expect(list.getByText('Video B')).toBeVisible();
  await expect(list.getByText('Aufbereitung: 1×')).toBeVisible();
});
