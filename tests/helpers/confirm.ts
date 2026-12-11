import { expect, type Page } from '@playwright/test';

/** The app's confirmation dialog (src/web/lib/confirm.tsx); it replaces `window.confirm`. */
export const confirmDialog = (page: Page) => page.getByRole('alertdialog');

/** Answers the open confirmation: `label` is the confirming button, or null to cancel. Returns the asked message. */
export async function answerConfirm(page: Page, label: string | null): Promise<string> {
  const dialog = confirmDialog(page);
  await expect(dialog).toBeVisible();
  const text = await dialog.innerText();
  await dialog.getByRole('button', { name: label ?? 'Abbrechen', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  return text;
}
