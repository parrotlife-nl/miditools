import { expect, test, type Page } from '@playwright/test';
import JSZip from 'jszip';

// The demo synth runs on the page clock; ?simspeed makes its 64 paced dumps take a fraction of real time.
const URL = '/librarian/?simspeed=20';

const nav = (page: Page, name: string) => page.getByRole('navigation', { name: 'Librarian' }).getByRole('link', { name }).click();

async function backUpEverything(page: Page) {
  await page.getByRole('button', { name: 'Back up everything' }).click();
  await expect(page.getByRole('heading', { name: '64 programs backed up' })).toBeVisible();
}

type Hooks = { miditools: { demoEdit(b: number, s: number, n: string): void; demoUnplug(): void; demoHoldAfter(n: number): void; demoRelease(): void } };

async function openDemo(page: Page, url = URL) {
  await page.goto(url);
  await page.getByRole('link', { name: 'Open Demo synth (simulated)' }).click();
  await expect(page.getByRole('group', { name: 'Bank A' })).toBeVisible();
}

test('back up the demo synth twice, find both in the library and see the changed slot', async ({ page }) => {
  await page.goto(URL);
  await expect(page).toHaveTitle('Librarian · Miditools');
  const devices = page.getByRole('table', { name: 'Devices' });
  const demo = devices.getByRole('row').filter({ hasText: 'Demo synth (simulated)' });
  // Recognised by its Identity Reply: the pattern's open bytes come back as 00.
  await expect(demo).toContainText('Miditools Demo synth, firmware 0.0.0.0');
  await expect(demo).toContainText('Programs (64 slots)');
  await expect(demo).toContainText('Never');
  await demo.getByRole('link', { name: 'Open Demo synth (simulated)' }).click();

  await expect(page.getByRole('heading', { level: 1, name: 'Demo synth (simulated)' })).toBeVisible();
  await expect(page.getByText('Nothing to set up: the demo synth lives in this page.')).toBeVisible();
  await expect(page.getByRole('group', { name: 'Bank A' })).toBeVisible();
  // Stop shows only during a run; the shared base CSS gives .btn a display that would otherwise beat [hidden].
  // One Stop button, there but hidden: toBeHidden alone would also pass with none.
  await expect(page.locator('button', { hasText: 'Stop' })).toHaveCount(1);
  await expect(page.locator('button', { hasText: 'Stop' })).toBeHidden();
  await backUpEverything(page);
  // Names come from the dumps: slot 0 of bank A is "Warm Pad", slot 2 "Dark Pad".
  const a03 = page.locator('label.slot[data-slot="A03"]');
  await expect(a03).toContainText('Dark Pad');
  await expect(a03).toContainText('✓ read');
  await expect(page.locator('label.slot[data-slot="B32"]')).toContainText('Dusty Brass');

  await nav(page, 'Library');
  const backups = page.getByRole('table', { name: 'Backups of Miditools Demo synth' });
  await expect(backups.getByRole('row')).toHaveCount(2); // header + one backup
  await expect(backups).toContainText('64 programs');
  await backups.getByRole('textbox', { name: /^Note for backup/ }).fill('before the gig');
  await backups.getByRole('textbox', { name: /^Note for backup/ }).press('Tab');

  // Change A03 on the device, then back up again.
  await page.evaluate(() => (window as unknown as { miditools: { demoEdit(b: number, s: number, n: string): void } }).miditools.demoEdit(0, 2, 'Night Pad'));
  await nav(page, 'Devices');
  await page.getByRole('link', { name: 'Open Demo synth (simulated)' }).click();
  // Before reading again, the grid shows the names of the last backup.
  await expect(page.locator('label.slot[data-slot="A03"]')).toContainText('Dark Pad');
  await backUpEverything(page);
  await expect(page.locator('label.slot[data-slot="A03"]')).toContainText('Night Pad');

  await nav(page, 'Library');
  await expect(backups.getByRole('row')).toHaveCount(3);
  // The note was kept on the older backup (newest first: row 2 is the older).
  await expect(backups.getByRole('row').nth(2).getByRole('textbox', { name: /^Note for backup/ })).toHaveValue('before the gig');
  for (const box of await backups.getByRole('checkbox').all()) await box.check();
  await page.getByRole('button', { name: 'Compare the two ticked backups' }).click();

  await expect(page.getByText('1 changed, 0 added, 0 empty now, 0 not in both, 63 the same')).toBeVisible();
  const changed = page.getByRole('table', { name: 'Changed slots' });
  await expect(changed.getByRole('row')).toHaveCount(2);
  await expect(changed.getByRole('row').nth(1).getByRole('cell')).toHaveText(['program A03', 'changed', 'Dark Pad', 'Night Pad']);
});

test('the SysEx permission is explained first, and refusing it is its own state', async ({ page }) => {
  // Headless Chromium answers the permission prompt with a refusal, as a musician clicking Block would.
  await page.goto(URL);
  // The app bar's tagline is the Core §2 one-liner.
  await expect(page.getByRole('banner')).toContainText('Back up and restore what is stored in devices');
  await expect(page.getByRole('heading', { name: 'Connect your devices' })).toBeVisible();
  await expect(page.getByText(/reads what is stored in your instruments with SysEx/)).toBeVisible();
  await page.getByRole('button', { name: 'Use MIDI devices' }).click();
  await expect(page.getByRole('heading', { name: 'No SysEx permission' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Ask again' })).toBeVisible();
  // The demo synth needs no permission.
  await expect(page.getByRole('table', { name: 'Devices' })).toContainText('Miditools Demo synth, firmware 0.0.0.0');
});

test('an .mtlib of another format version is refused on import', async ({ page }) => {
  await page.goto('/librarian/#/library');
  await expect(page.getByRole('heading', { name: 'No backups yet' })).toBeVisible();
  const zip = new JSZip();
  zip.file('manifest.json', JSON.stringify({ app: 'miditools', kind: 'device-backup', schemaVersion: 2, created: '2026-12-14T10:00:00.000Z' }));
  const bytes = await zip.generateAsync({ type: 'nodebuffer' });
  await page.locator('#import').setInputFiles({ name: 'old.mtlib', mimeType: 'application/zip', buffer: bytes });
  await expect(page.getByRole('heading', { name: 'This file can’t be imported' })).toBeVisible();
  await expect(page.getByText('This backup has format version 2; this Librarian reads version 1 only.')).toBeVisible();
});

/** Starts Back up everything with the demo synth holding its answers after A01 and A02: the run waits at A03. */
async function startHeldAtA03(page: Page) {
  await openDemo(page);
  await page.evaluate(() => (window as unknown as Hooks).miditools.demoHoldAfter(2));
  await page.getByRole('button', { name: 'Back up everything' }).click();
  await expect(page.getByRole('button', { name: 'Stop' })).toBeFocused();
  await expect(page.locator('label.slot[data-slot="A02"]')).toContainText('✓ read');
  await expect(page.locator('label.slot[data-slot="A03"]')).toContainText('reading…');
}

test('Stop ends the run halfway, keeps what was read and moves focus to the result', async ({ page }) => {
  await startHeldAtA03(page);
  await page.getByRole('button', { name: 'Stop' }).click();
  await expect(page.getByRole('heading', { name: 'Backup stopped halfway' })).toBeFocused();
  await expect(page.locator('.result')).toContainText('2 of 64 programs read and saved in the library as a partial backup.');
  await nav(page, 'Library');
  await expect(page.getByRole('table', { name: 'Backups of Miditools Demo synth' })).toContainText('2 programs, 62 not read');
});

test('unplugging the device during a backup stops it, says so and turns the backup buttons off', async ({ page }) => {
  await startHeldAtA03(page);
  await page.evaluate(() => (window as unknown as Hooks).miditools.demoUnplug());
  await expect(page.getByRole('heading', { name: 'Device unplugged' })).toBeFocused();
  await expect(page.locator('.result')).toContainText('The device was disconnected during the backup, so it stopped.');
  await expect(page.locator('.result')).toContainText('2 of 64 programs read and saved in the library as a partial backup.');
  await expect(page.getByRole('button', { name: 'Back up everything' })).toBeDisabled();
  await expect(page.getByRole('button', { name: /^Back up selected/ })).toBeDisabled();
  await nav(page, 'Devices');
  await expect(page.getByRole('table', { name: 'Devices' })).not.toContainText('Demo synth (simulated)');
});

test('held answers arrive when released, and the run finishes', async ({ page }) => {
  await startHeldAtA03(page);
  await page.evaluate(() => (window as unknown as Hooks).miditools.demoRelease());
  await expect(page.getByRole('heading', { name: '64 programs backed up' })).toBeFocused();
});

test('export a backup as .mtlib, import it back, compare it with itself, then delete the copy', async ({ page }) => {
  await openDemo(page);
  await backUpEverything(page);
  await nav(page, 'Library');
  const backups = page.getByRole('table', { name: 'Backups of Miditools Demo synth' });
  const [download] = await Promise.all([page.waitForEvent('download'), backups.getByRole('button', { name: 'Export .mtlib' }).click()]);
  expect(download.suggestedFilename()).toMatch(/^Miditools Demo synth .+\.mtlib$/);
  const path = await download.path();
  await page.locator('#import').setInputFiles(path!);
  await expect(backups.getByRole('row')).toHaveCount(3);
  for (const box of await backups.getByRole('checkbox').all()) await box.check();
  await page.getByRole('button', { name: 'Compare the two ticked backups' }).click();
  // The same 64 slots, the same data.
  await expect(page.getByText('0 changed, 0 added, 0 empty now, 0 not in both, 64 the same')).toBeVisible();

  await nav(page, 'Library');
  await backups.getByRole('row').nth(1).getByRole('button', { name: 'Delete…' }).click();
  await expect(page.getByText('Delete this backup? It can’t be undone.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Keep', exact: true })).toBeFocused();
  await page.getByRole('button', { name: 'Keep', exact: true }).click();
  await expect(backups.getByRole('row')).toHaveCount(3);
  await backups.getByRole('row').nth(1).getByRole('button', { name: 'Delete…' }).click();
  await page.getByRole('button', { name: 'Delete for good' }).click();
  await expect(backups.getByRole('row')).toHaveCount(2);
  await expect(page.getByRole('heading', { level: 1, name: 'Library' })).toBeFocused();
});
