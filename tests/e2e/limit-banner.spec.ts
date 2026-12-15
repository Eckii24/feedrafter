import { expect, test } from '@playwright/test';
import { article, mockReader } from '../helpers/reader-mock';

test('a used-up daily limit shows a warning above the list; "+25" raises it for today and the warning goes', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const state = await mockReader(page, [article(1)]);
  const automatic = state.processing.budgets.find(budget => budget.bucket === 'automatic')!;
  automatic.dailyRequests = 250;
  automatic.serverCeiling = null;
  state.processing.usage.automatic = { [state.processing.today]: 250 };
  await page.goto('/');
  const banner = page.getByRole('status').filter({ hasText: 'Tageslimit „Automatisch“ erreicht' });
  await expect(banner).toContainText('250 von 250 Anfragen');
  await banner.getByRole('button', { name: '+25 Anfragen für heute freischalten' }).click();
  await expect(banner).toHaveCount(0);
  expect(automatic.todayExtra).toBe(25);
});

test('settings: "+25 für heute" per bucket shows today\'s extra', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const state = await mockReader(page, [article(1)]);
  const interactive = state.processing.budgets.find(budget => budget.bucket === 'interactive')!;
  interactive.dailyRequests = 50;
  await page.goto('/#settings/processing');
  await page.getByRole('tab', { name: 'KI & Limits', exact: true }).click();
  const card = page.getByRole('form', { name: 'Interaktiv' });
  await card.getByRole('button', { name: '+25 für heute' }).click();
  await expect(card.getByText('Heute +25 Anfragen freigeschaltet; gilt bis Mitternacht UTC.')).toBeVisible();
  await expect(card.getByText('Heute +25 (wirksam: 75)')).toBeVisible();
  expect(interactive.todayExtra).toBe(25);
});
