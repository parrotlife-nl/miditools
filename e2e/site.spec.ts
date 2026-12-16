import { expect, test } from '@playwright/test';

test('the start page links to Score', async ({ page }) => {
  await page.goto('/');
  await expect(page).toHaveTitle('Miditools');
  await page.getByRole('link', { name: 'Score' }).click();
  await expect(page).toHaveURL(/\/score\/$/);
  await expect(page).toHaveTitle('Score · Miditools');
  // Score links back to the start page from the shared app bar.
  await page.getByRole('banner').getByRole('link', { name: 'Miditools', exact: true }).click();
  await expect(page).toHaveURL(/\/$/);
});

test('the start page links to Analyzer', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('link', { name: 'Analyzer' }).click();
  await expect(page).toHaveURL(/\/analyzer\/$/);
  await expect(page).toHaveTitle('Analyzer · Miditools');
  await page.getByRole('banner').getByRole('link', { name: 'Miditools', exact: true }).click();
  await expect(page).toHaveURL(/\/$/);
});

test('the start page links to Toolbox', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('link', { name: 'Toolbox' }).click();
  await expect(page).toHaveURL(/\/toolbox\/$/);
  await expect(page).toHaveTitle('Toolbox · Miditools');
});

test('the start page links to Profiles', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('link', { name: 'Profiles' }).click();
  await expect(page).toHaveURL(/\/profiles\/$/);
  await expect(page).toHaveTitle('Profiles · Miditools');
  await page.getByRole('banner').getByRole('link', { name: 'Miditools', exact: true }).click();
  await expect(page).toHaveURL(/\/$/);
});

test('the start page links to Practice', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('link', { name: 'Practice' }).click();
  await expect(page).toHaveURL(/\/practice\/$/);
  await expect(page).toHaveTitle('Practice · Miditools');
});

test('the start page lists all seven tools as ready', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('.tools .state')).toHaveText(['Ready', 'Ready', 'Ready', 'Ready', 'Ready', 'Ready', 'Ready']);
});
