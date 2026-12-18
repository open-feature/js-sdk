import { expect, test } from '@playwright/test';

test('shows the new checkout when the flag is on', async ({ page }) => {
  await page.goto('/?new-checkout=on');
  await expect(page.getByRole('heading', { name: 'New checkout', exact: true })).toBeVisible();
});

test('shows the standard checkout when the flag is off', async ({ page }) => {
  await page.goto('/?new-checkout=off');
  await expect(page.getByRole('heading', { name: 'Standard checkout', exact: true })).toBeVisible();
});
