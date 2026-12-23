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

// Expected texts are written from ui-conventions §3.1 and Core §2, not read from the page's source.
const GROUPS: { heading: string; rows: [name: string, line: string, need: string][] }[] = [
  { heading: 'Play and learn', rows: [
    ['Score', 'MIDI to editable notation', 'Try it without a device'],
    ['Analyzer', 'Live analysis dashboard', 'Try it without a device'],
    ['Practice', 'Learn parts, tighten timing', 'Try it without a device'],
  ] },
  { heading: 'Look after your gear', rows: [
    ['Timing', 'Clock, latency and drift tests', 'Try it without a device'],
    ['Librarian', 'Back up and restore what is stored in devices', 'Try it without a device'],
    ['Profiles', 'What Miditools knows about each device; the shared device data', 'No device needed'],
  ] },
  { heading: 'Fix files', rows: [['Toolbox', 'Inspect, fix and batch-edit MIDI files', 'Works with files only']] },
];

test('the start page has its heading, line and footer', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Miditools');
  await expect(page.getByText('Tools for MIDI gear that run in your browser. Nothing is uploaded.')).toBeVisible();
  await expect(page.getByText('Web MIDI needs Chrome, Edge or Firefox. Open source, MIT licence.')).toBeVisible();
});

test('the start page lists the tools in three groups, in order', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 2 })).toHaveText(GROUPS.map((g) => g.heading));
  for (const g of GROUPS) {
    const group = page.locator('section.group', { has: page.getByRole('heading', { level: 2, name: g.heading, exact: true }) });
    await expect(group.locator('li')).toHaveCount(g.rows.length);
    for (const [i, [name, line, need]] of g.rows.entries()) {
      const row = group.locator('li').nth(i);
      await expect(row.getByRole('link', { name, exact: true })).toBeVisible();
      await expect(row).toContainText(line);
      await expect(row.locator('.line')).toHaveText(line);
      await expect(row.locator('.need')).toHaveText(need);
      await expect(row.locator('.state')).toHaveText('Ready');
    }
  }
});

test('the start page app bar has no tool switcher and no MIDI chip', async ({ page }) => {
  await page.goto('/');
  const bar = page.getByRole('banner');
  await expect(bar).toContainText('Miditools');
  await expect(bar.getByRole('button')).toHaveCount(0);
  await expect(bar.getByRole('link')).toHaveCount(0);
  await expect(page.locator('.mt-shell-midi')).toHaveCount(0);
  await expect(page.locator('.mt-shell-switch')).toHaveCount(0);
});
