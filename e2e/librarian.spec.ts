import { dirname, join } from 'node:path';
import { expect, test, type Download, type Page } from '@playwright/test';
import JSZip from 'jszip';

// The demo synth runs on the page clock; ?simspeed makes its 64 paced dumps take a fraction of real time.
const URL = '/librarian/?simspeed=20';

const nav = (page: Page, name: string) => page.getByRole('navigation', { name: 'Librarian pages' }).getByRole('link', { name }).click();

async function backUpEverything(page: Page) {
  await page.getByRole('button', { name: 'Back up everything' }).click();
  await expect(page.getByRole('heading', { name: '64 programs backed up' })).toBeVisible();
}

/** A download saved under its own name: Playwright keeps it without one, and Open… opens only names ending in .mtlib. */
async function saved(download: Download): Promise<string> {
  const to = join(dirname((await download.path())!), 'named', download.suggestedFilename());
  await download.saveAs(to);
  return to;
}

/** Imports files through the Library's Open… → Import .mtlib… (ui-conventions §8.5 #8). */
async function importMtlib(page: Page, files: Parameters<import('@playwright/test').FileChooser['setFiles']>[0]) {
  await page.locator('.mt-shell-toolbar').getByRole('button', { name: 'Open…' }).click();
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('dialog', { name: 'Open' }).getByRole('button', { name: 'Import .mtlib…' }).click()]);
  await chooser.setFiles(files);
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

  await expect(page.getByRole('heading', { level: 2, name: 'Demo synth (simulated)' })).toBeVisible();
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

const chip = (page: Page) => page.getByRole('button', { name: /^MIDI: / });
const popover = (page: Page) => page.getByRole('dialog', { name: 'MIDI devices' });
type ChipHook = { panel(): string; lines(): string[] };
/** The MIDI chip's supported test hook (packages/ui, midiChip), reached through the Librarian's window.miditools. */
const chipHook = (page: Page) => ({
  panel: () => page.evaluate(() => (window as unknown as { miditools: { chip: { test: ChipHook } } }).miditools.chip.test.panel()),
  lines: () => page.evaluate(() => (window as unknown as { miditools: { chip: { test: ChipHook } } }).miditools.chip.test.lines()),
});

test('the MIDI chip on a cold start: no device in use, and the popover says why the Librarian asks for SysEx', async ({ page }) => {
  await page.goto(URL);
  // The app bar's tagline is the Core §2 one-liner.
  await expect(page.getByRole('banner')).toContainText('Back up and restore what is stored in devices');
  // The demo synth is listed, not in use: the chip names no device (ui-conventions §3.2).
  await expect(page.getByRole('banner').getByRole('button', { name: /^MIDI: / })).toHaveAccessibleName('MIDI: No MIDI device');
  await expect(popover(page)).toBeHidden();
  // The permission lines live in the popover now, not in a box on the Devices screen (§8.5 #4).
  await expect(page.getByRole('heading', { name: 'Connect your devices' })).toHaveCount(0);
  await chip(page).click();
  await expect(popover(page)).toBeVisible();
  await expect(popover(page).getByRole('heading', { name: 'Connect your devices' })).toBeVisible();
  expect(await chipHook(page).lines()).toEqual([
    'The browser asks once before this page may use MIDI devices.',
    'Librarian reads what is stored in your devices with SysEx, the messages devices use for their memory.',
    'Firefox asks you to add a site-permission add-on for MIDI, and asks again for SysEx.',
  ]);
  await expect(popover(page).getByRole('button', { name: 'Use MIDI devices' })).toBeVisible();
  // Opening it asked nothing: the chip still says no device, not refused.
  await expect(chip(page)).toHaveAccessibleName('MIDI: No MIDI device');
  await page.keyboard.press('Escape');
  await expect(popover(page)).toBeHidden();
  await expect(chip(page)).toBeFocused();
});

test('a refusal is the chip’s state, in its words, without the browser’s error text', async ({ page }) => {
  // Headless Chromium answers the permission prompt with a refusal, as a musician clicking Block would.
  await page.goto(URL);
  await chip(page).click();
  await popover(page).getByRole('button', { name: 'Use MIDI devices' }).click();
  await expect(chip(page)).toHaveAccessibleName('MIDI: MIDI refused');
  await expect(popover(page).getByRole('heading', { name: 'MIDI access was refused' })).toBeVisible();
  expect(await chipHook(page).lines()).toEqual([
    'Allow MIDI devices for this site: click the icon left of the address bar, then press Ask again. In Firefox, the add-on asks first.',
  ]);
  await expect(popover(page).getByRole('button', { name: 'Ask again' })).toBeVisible();
  // The browser's own words for the refusal appear nowhere on the page.
  // The hub keeps the browser's error text (core's MidiHub.error); the Librarian's hub, read for the test only.
  const error = await page.evaluate(() => (window as unknown as { miditools: { hub: { error: string } } }).miditools.hub.error);
  expect(error).not.toBe('');
  expect(await page.locator('body').innerText()).not.toContain(error);
  await expect(page.getByText('No SysEx permission')).toHaveCount(0);
  // The demo synth needs no permission.
  await expect(page.getByRole('table', { name: 'Devices' })).toContainText('Miditools Demo synth, firmware 0.0.0.0');
});

// A real synth naming the chip, two counted and both gone: apps/librarian/tests/start-card.test.ts, the MIDI chip.

test('unplugging the demo synth on its page is a notice, and the chip is unchanged', async ({ page }) => {
  await openDemo(page);
  await page.evaluate(() => (window as unknown as Hooks).miditools.demoUnplug());
  await expect(page.getByText('Demo synth (simulated) was unplugged.')).toBeVisible();
  await expect(page.getByText('Plug it back in and open it again from the Devices screen.')).toBeVisible();
  await expect(chip(page)).toHaveAccessibleName('MIDI: No MIDI device');
});

const startCard = (page: Page) => page.locator('#start-card');

test('the start card on a cold start: what you get, three steps, the demo synth first and one Use MIDI devices on the page', async ({ page }) => {
  await page.goto(URL);
  const card = startCard(page);
  await expect(card.getByRole('heading', { level: 3, name: 'Back up what is stored in your devices.' })).toBeVisible();
  await expect(card.locator('ol > li')).toHaveText([
    'Click Use MIDI devices, then Use MIDI devices in the popover, and allow MIDI with SysEx when the browser asks.',
    'Open a device and click Back up everything.',
    'Find every backup under Library.',
  ]);
  await expect(card.getByRole('button')).toHaveText(['Open the demo synth', 'Use MIDI devices']);
  await expect(card.getByRole('button', { name: 'Open the demo synth' })).toHaveClass(/primary/);
  // Above the Devices table, which lists only the simulated devices.
  const above = await card.evaluate((el) => !!(el.compareDocumentPosition(document.querySelector('table.devices')!) & Node.DOCUMENT_POSITION_FOLLOWING));
  expect(above).toBe(true);
  // No Connect your devices box on the screen: its text is in the MIDI popover (ui-conventions §8.5 #4).
  await expect(page.getByRole('heading', { name: 'Connect your devices' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Use MIDI devices' })).toHaveCount(1);
  await expect(page.getByText('No MIDI devices are connected.', { exact: false })).toHaveCount(0);
});

test('the start card’s Use MIDI devices opens the MIDI popover and asks nothing', async ({ page }) => {
  await page.goto(URL);
  await startCard(page).getByRole('button', { name: 'Use MIDI devices' }).click();
  await expect(popover(page)).toBeVisible();
  await expect(popover(page).getByRole('heading', { name: 'Connect your devices' })).toBeVisible();
  // Focus is in the popover, and nothing was asked yet: headless Chromium would have refused.
  expect(await popover(page).evaluate((el) => el.contains(document.activeElement))).toBe(true);
  await expect(chip(page)).toHaveAccessibleName('MIDI: No MIDI device');
});

test('Open the demo synth opens the demo synth’s page, its heading focused', async ({ page }) => {
  await page.goto(URL);
  // Recognised first: the card's button goes to the device page the table's Open goes to.
  await expect(page.getByRole('link', { name: 'Open Demo synth (simulated)' })).toBeVisible();
  await startCard(page).getByRole('button', { name: 'Open the demo synth' }).click();
  await expect(page).toHaveURL(/#\/device\/demo$/);
  const heading = page.getByRole('heading', { level: 2, name: 'Demo synth (simulated)' });
  await expect(heading).toBeFocused();
  await expect(page.getByRole('group', { name: 'Bank A' })).toBeVisible();
});

test('after a refusal the start card still opens the popover, which says Ask again', async ({ page }) => {
  // Headless Chromium refuses the MIDI permission.
  await page.goto(URL);
  await startCard(page).getByRole('button', { name: 'Use MIDI devices' }).click();
  await popover(page).getByRole('button', { name: 'Use MIDI devices' }).click();
  await expect(chip(page)).toHaveAccessibleName('MIDI: MIDI refused');
  await page.keyboard.press('Escape');
  await expect(popover(page)).toBeHidden();
  await expect(startCard(page).getByRole('button')).toHaveText(['Open the demo synth', 'Use MIDI devices']);
  // The first step says what the popover now asks for.
  await expect(startCard(page).locator('ol > li').first()).toHaveText('Click Use MIDI devices, allow MIDI with SysEx for this site at the icon left of the address bar, then press Ask again.');
  await startCard(page).getByRole('button', { name: 'Use MIDI devices' }).click();
  await expect(popover(page).getByRole('button', { name: 'Ask again' })).toBeVisible();
  // Ask again is pressed and refused again: focus stays in the popover, the chip still says refused.
  await popover(page).getByRole('button', { name: 'Ask again' }).click();
  await expect(chip(page)).toHaveAccessibleName('MIDI: MIDI refused');
  expect(await popover(page).evaluate((el) => el.contains(document.activeElement))).toBe(true);
});

test('a card that goes somewhere has a real link in it: its href, a middle-click opens a new tab, a click goes there', async ({ page, context }) => {
  await page.goto('/librarian/#/device/gone');
  const card = page.getByRole('region', { name: 'Device unplugged' });
  const back = card.getByRole('link', { name: '← Devices' });
  await expect(back).toHaveAttribute('href', '#/');
  await expect(back).toHaveClass(/\bbtn\b/);
  // Nothing of it outside the card.
  await expect(page.getByRole('link', { name: '← Devices' })).toHaveCount(1);
  const opened = context.waitForEvent('page');
  await back.click({ button: 'middle' });
  const tab = await opened;
  await tab.waitForLoadState();
  expect(tab.url()).toMatch(/\/librarian\/#\/$/);
  await tab.close();
  await expect(page).toHaveURL(/#\/device\/gone$/);
  await back.click();
  await expect(page.getByRole('heading', { level: 2, name: 'Devices' })).toBeVisible();
});

test('an .mtlib of another format version is refused on import', async ({ page }) => {
  await page.goto('/librarian/#/library');
  await expect(page.getByRole('heading', { name: 'No backups yet' })).toBeVisible();
  const zip = new JSZip();
  zip.file('manifest.json', JSON.stringify({ app: 'miditools', kind: 'device-backup', schemaVersion: 2, created: '2026-12-14T10:00:00.000Z' }));
  const bytes = await zip.generateAsync({ type: 'nodebuffer' });
  await importMtlib(page, { name: 'old.mtlib', mimeType: 'application/zip', buffer: bytes });
  // The Library goes on: a notice in the shell's notice line (ui-conventions §3.7), not a card.
  const notice = page.locator('#notice .mt-notice');
  await expect(notice.locator('.mt-notice-state')).toHaveText('This file can’t be imported.');
  await expect(notice.locator('.mt-notice-sentence')).toHaveText('This backup has format version 2; this Librarian reads version 1 only.');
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

/** Ctrl+O dispatched as the browser would get it; true when the page took it (the browser's own Open can't run). */
const ctrlO = (page: Page) =>
  page.evaluate(() => {
    const e = new KeyboardEvent('keydown', { key: 'o', code: 'KeyO', ctrlKey: true, bubbles: true, cancelable: true });
    document.body.dispatchEvent(e);
    return e.defaultPrevented;
  });

for (const end of ['release', 'escape', 'unplug'] as const) {
  test(`a running device backup can’t be left (PM ruling, #7); after it ends (${end}) everything is free again`, async ({ page }) => {
    await startHeldAtA03(page);
    const views = page.getByRole('navigation', { name: 'Librarian pages' });
    const library = views.getByText('Library', { exact: true });
    const switcher = page.getByRole('button', { name: 'Librarian', exact: true });
    const heading = page.getByRole('heading', { level: 2, name: 'Demo synth (simulated)' });
    const status = page.locator('#status-message');

    // Ctrl+O is taken on the device page too, and says why.
    expect(await ctrlO(page)).toBe(true);
    await expect(status).toHaveText('A backup is running: stop it first.');
    // The app-bar links are off; a click on one keeps the page.
    for (const link of [library, views.getByText('Devices', { exact: true }), page.getByRole('banner').getByText('Miditools', { exact: true })]) {
      await expect(link).toHaveAttribute('aria-disabled', 'true');
      await expect(link).not.toHaveAttribute('href');
    }
    await expect(switcher).toBeDisabled();
    await library.click({ force: true });
    await expect(heading).toBeVisible();
    // A change of address is put back.
    const here = await page.evaluate(() => location.hash);
    await page.evaluate(() => (location.hash = '#/library'));
    await expect.poll(() => page.evaluate(() => location.hash)).toBe(here);
    await expect(heading).toBeVisible();
    // Closing the tab asks first; dismissed, the page stays and the run goes on.
    const dialog = page.waitForEvent('dialog');
    await page.close({ runBeforeUnload: true });
    const d = await dialog;
    expect(d.type()).toBe('beforeunload');
    await d.dismiss();
    await expect(page.locator('label.slot[data-slot="A03"]')).toContainText('reading…');

    if (end === 'release') {
      await page.evaluate(() => (window as unknown as Hooks).miditools.demoRelease());
      await expect(page.getByRole('heading', { name: '64 programs backed up' })).toBeFocused();
    } else if (end === 'escape') {
      // Esc still stops the run while the page is locked.
      await page.keyboard.press('Escape');
      await expect(page.getByRole('heading', { name: 'Backup stopped halfway' })).toBeFocused();
    } else {
      await page.evaluate(() => (window as unknown as Hooks).miditools.demoUnplug());
      await expect(page.getByRole('heading', { name: 'Device unplugged' })).toBeFocused();
    }
    await expect(status).toHaveText('');
    await expect(views.getByRole('link', { name: 'Library' })).toHaveAttribute('href', '#/library');
    await expect(views.getByRole('link', { name: 'Devices' })).toHaveAttribute('href', '#/');
    await expect(page.getByRole('banner').getByRole('link', { name: 'Miditools', exact: true })).toHaveAttribute('href', '/');
    await expect(switcher).toBeEnabled();
    // Ctrl+O is left to the browser again on the device page.
    expect(await ctrlO(page)).toBe(false);
    await library.click();
    await expect(page.getByRole('heading', { level: 2, name: 'Library' })).toBeVisible();
    // Closing the tab no longer asks.
    const asked: string[] = [];
    page.on('dialog', (x) => {
      asked.push(x.type());
      void x.dismiss();
    });
    await page.close({ runBeforeUnload: true });
    await expect.poll(() => page.isClosed()).toBe(true);
    expect(asked).toEqual([]);
  });
}

test('export a backup as .mtlib, import it back, compare it with itself, then delete the copy', async ({ page }) => {
  await openDemo(page);
  await backUpEverything(page);
  await nav(page, 'Library');
  const backups = page.getByRole('table', { name: 'Backups of Miditools Demo synth' });
  const [download] = await Promise.all([page.waitForEvent('download'), backups.getByRole('button', { name: 'Export .mtlib' }).click()]);
  expect(download.suggestedFilename()).toMatch(/^Miditools Demo synth .+\.mtlib$/);
  await importMtlib(page, await saved(download));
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
  await expect(page.getByRole('heading', { level: 2, name: 'Library' })).toBeFocused();
});

type ShellHook = { status(): { text: string; error: boolean } };
// The shell's supported test hook (packages/ui README, App shell, Tests), reached through the Librarian's window.miditools.
type WithShell = { miditools: { shell: { test: ShellHook } } };

test('the Librarian sits in the shared shell: Miditools / Librarian ▾, Devices | Library, titles, status bar', async ({ page }) => {
  await page.goto(URL);
  // App bar (ui-conventions §2.2, §8.5 #1): Miditools links home, the switcher lists Librarian as the current tool.
  const banner = page.getByRole('banner');
  await expect(banner.getByRole('link', { name: 'Miditools', exact: true })).toHaveAttribute('href', '/');
  const switcher = page.getByRole('heading', { level: 1, name: 'Librarian' }).getByRole('button', { name: 'Librarian', exact: true });
  await expect(switcher).toHaveAttribute('aria-haspopup', 'menu');
  await switcher.click();
  const menu = page.getByRole('menu', { name: 'Miditools tools' });
  await expect(menu.locator('[aria-current="page"]')).toContainText('Librarian');
  await expect(menu.getByRole('menuitem', { name: /^Score/ })).toHaveAttribute('href', '/score/');
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await expect(banner).toContainText('Back up and restore what is stored in devices');

  // View nav: Devices is the current page, and the title is the tool's (§2.1).
  const views = page.getByRole('navigation', { name: 'Librarian pages' });
  await expect(views.getByRole('link')).toHaveText(['Devices', 'Library']);
  await expect(views.getByRole('link', { name: 'Devices' })).toHaveAttribute('aria-current', 'page');
  await expect(views.getByRole('link', { name: 'Library' })).not.toHaveAttribute('aria-current');
  await expect(page).toHaveTitle('Librarian · Miditools');
  // Status bar: the two demo devices, no backups yet; the profile data version at the right.
  const status = page.locator('#status');
  await expect(status).toContainText('2 devices · 0 backups');
  await expect(status).toContainText(/Profile data \d+\.\d+\.\d+/);

  await nav(page, 'Library');
  await expect(page.getByRole('heading', { level: 2, name: 'Library' })).toBeVisible();
  await expect(page).toHaveTitle('Library · Librarian · Miditools');
  await expect(views.getByRole('link', { name: 'Library' })).toHaveAttribute('aria-current', 'page');
  await expect(views.getByRole('link', { name: 'Devices' })).not.toHaveAttribute('aria-current');

  // A device's page is below the views: neither is current, and the title names the device.
  await nav(page, 'Devices');
  await page.getByRole('link', { name: 'Open Demo synth (simulated)' }).click();
  await expect(page).toHaveTitle('Demo synth (simulated) · Librarian · Miditools');
  await expect(views.locator('[aria-current]')).toHaveCount(0);
  await backUpEverything(page);
  // The context follows the library without leaving the page.
  await expect(status).toContainText('2 devices · 1 backup');
  await expect(status).not.toContainText('1 backups');
});

test('a stray drop says where to drop in the status bar', async ({ page }) => {
  await page.goto(URL);
  await expect(page.getByRole('heading', { level: 2, name: 'Devices' })).toBeVisible();
  await page.evaluate(() => {
    const e = new Event('drop', { cancelable: true, bubbles: true });
    Object.defineProperty(e, 'dataTransfer', { value: { types: ['Files'] } });
    document.body.dispatchEvent(e);
  });
  await expect(page.locator('#status-message')).toHaveText('To back up a folder, drop it on the drop zone of the Devices screen.');
  expect(await page.evaluate(() => (window as unknown as WithShell).miditools.shell.test.status())).toEqual({ text: 'To back up a folder, drop it on the drop zone of the Devices screen.', error: false });
});

test('the skip link focuses the main area and keeps the address', async ({ page }) => {
  await page.goto(URL);
  await expect(page.getByRole('heading', { level: 2, name: 'Devices' })).toBeVisible();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('link', { name: 'Skip to Librarian' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('#main')).toBeFocused();
  expect(await page.evaluate(() => location.hash)).toBe('');
  await expect(page.getByRole('heading', { level: 2, name: 'Devices' })).toBeVisible();
});

test('during a backup the skip link still focuses the main area, says nothing and keeps the run', async ({ page }) => {
  await startHeldAtA03(page);
  const here = await page.evaluate(() => location.hash);
  await page.getByRole('link', { name: 'Skip to Librarian' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('#main')).toBeFocused();
  await expect(page.locator('#status-message')).toHaveText('');
  expect(await page.evaluate(() => location.hash)).toBe(here);
  await expect(page.locator('label.slot[data-slot="A03"]')).toContainText('reading…');
});

// Keys (ui-conventions §5): the shared registry runs them, the status bar shows the screen's, `?` lists them.
const hints = (page: Page) => page.locator('#status .mt-shell-key');

test('? shows the keys: Esc and Ctrl+O under Everywhere, Ctrl+A under Librarian; Esc closes it', async ({ page }) => {
  await page.goto(URL);
  await expect(page.getByRole('heading', { level: 2, name: 'Devices' })).toBeVisible();
  // The Devices list has no key of its own: only the overlay's hint.
  await expect(hints(page)).toHaveText(['? keys']);
  const overlay = page.getByRole('dialog', { name: 'Keys' });
  await page.keyboard.press('?');
  await expect(overlay).toBeVisible();
  const everywhere = overlay.getByRole('region', { name: 'Everywhere' });
  const librarian = overlay.getByRole('region', { name: 'Librarian' });
  await expect(everywhere.locator('.mt-keys-row')).toHaveText(['EscClose, clear the selection or stop', 'Ctrl+OOpen a file', '?Show these keys']);
  await expect(librarian.locator('.mt-keys-row')).toHaveText(['Ctrl+ASelect all slots in the bank']);
  await page.keyboard.press('Escape');
  await expect(overlay).toBeHidden();
});

test('Getting started in the keys overlay goes to the Devices screen with the start card, its heading focused', async ({ page }) => {
  await openDemo(page);
  await expect(startCard(page)).toHaveCount(0);
  await page.keyboard.press('?');
  const overlay = page.getByRole('dialog', { name: 'Keys' });
  await overlay.getByRole('button', { name: 'Getting started' }).click();
  await expect(overlay).toBeHidden();
  await expect(page).toHaveTitle('Librarian · Miditools');
  await expect(page.getByRole('heading', { level: 2, name: 'Devices' })).toBeVisible();
  await expect(startCard(page).getByRole('heading', { level: 3, name: 'Back up what is stored in your devices.' })).toBeFocused();
});

test('on a device page Ctrl+A ticks the focused bank, Esc closes Restore… and clears the ticks', async ({ page }) => {
  await openDemo(page);
  // Nothing ticked: Esc has nothing to clear, and Ctrl+A alone would be one hint (§2.6: 2–4), so only the overlay's.
  await expect(hints(page)).toHaveText(['? keys']);
  const bankA = page.getByRole('group', { name: 'Bank A' });
  const bankB = page.getByRole('group', { name: 'Bank B' });
  await bankB.getByRole('checkbox').first().focus();
  await page.keyboard.press('Control+a');
  await expect(bankB.locator('input:checked')).toHaveCount(32);
  await expect(bankA.locator('input:checked')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Back up selected (32)' })).toBeVisible();
  await expect(hints(page)).toHaveText(['Ctrl+A select bank', 'Esc clear', '? keys']);

  const restore = page.getByRole('button', { name: 'Restore…' });
  await restore.click();
  await expect(restore).toHaveAttribute('aria-expanded', 'true');
  await expect(hints(page)).toHaveText(['Ctrl+A select bank', 'Esc close', '? keys']);
  await page.keyboard.press('Escape');
  await expect(restore).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByRole('region', { name: 'Restore from a backup' })).toBeHidden();
  // Closing came first: the ticks are still there.
  await expect(bankB.locator('input:checked')).toHaveCount(32);
  await page.keyboard.press('Escape');
  await expect(page.locator('fieldset.bank input:checked')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Back up selected', exact: true })).toBeDisabled();
  await expect(hints(page)).toHaveText(['? keys']);
  // Restore… open with nothing ticked: Esc closes it, so both hints show.
  await restore.click();
  await expect(hints(page)).toHaveText(['Ctrl+A select bank', 'Esc close', '? keys']);
});

test('Esc closing Restore… during a run puts focus on Stop, not on the disabled Restore…', async ({ page }) => {
  await openDemo(page);
  await backUpEverything(page);
  const restore = page.getByRole('button', { name: 'Restore…' });
  await restore.click();
  const picker = page.getByRole('region', { name: 'Restore from a backup' });
  await expect(picker.getByRole('link')).toHaveCount(1);
  await page.evaluate(() => (window as unknown as Hooks).miditools.demoHoldAfter(2));
  await page.getByRole('button', { name: 'Back up everything' }).click();
  const stop = page.getByRole('button', { name: 'Stop' });
  await expect(stop).toBeFocused();
  await expect(restore).toBeDisabled();
  await picker.getByRole('link').focus();
  await page.keyboard.press('Escape');
  await expect(picker).toBeHidden();
  await expect(stop).toBeFocused();
  // The run is still going: closing came first, the next Esc stops it.
  await expect(page.locator('label.slot[data-slot="A03"]')).toContainText('reading…');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('heading', { name: 'Backup stopped halfway' })).toBeFocused();
});

test('Esc stops a running backup, as Stop does; Stop says so in its title', async ({ page }) => {
  await startHeldAtA03(page);
  const stop = page.getByRole('button', { name: 'Stop' });
  await expect(stop).toHaveAttribute('title', 'Stop (Esc)');
  await expect(stop).toHaveAttribute('aria-keyshortcuts', 'Escape');
  // During a run Ctrl+A does nothing, and a single key can't be a hint (§2.6: 2–4): only the overlay's.
  await expect(hints(page)).toHaveText(['? keys']);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('heading', { name: 'Backup stopped halfway' })).toBeFocused();
  await expect(page.locator('.result')).toContainText('2 of 64 programs read and saved in the library as a partial backup.');
  // Stopped, nothing failed, so nothing is ticked: only the overlay's hint again.
  await expect(hints(page)).toHaveText(['? keys']);
});

test('Ctrl+A and Esc in the Note field of the Library are the field’s', async ({ page }) => {
  await openDemo(page);
  await backUpEverything(page);
  await nav(page, 'Library');
  const note = page.getByRole('textbox', { name: /^Note for backup of / });
  await note.fill('gig set');
  await page.keyboard.press('Control+a');
  await page.keyboard.type('x');
  await expect(note).toHaveValue('x');
  await page.keyboard.press('Escape');
  await expect(note).toBeFocused();
});

test('Ctrl+O opens the Library’s Open…, which says so in its title; on the Devices page the key is left unused', async ({ page }) => {
  await page.goto('/librarian/#/library');
  await expect(page.getByRole('heading', { name: 'No backups yet' })).toBeVisible();
  const open = page.locator('.mt-shell-toolbar').getByRole('button', { name: 'Open…' });
  await expect(open).toHaveAttribute('title', 'Open… (Ctrl+O)');
  await page.getByRole('heading', { level: 2, name: 'Library' }).click();
  await page.keyboard.press('Control+o');
  const dialog = page.getByRole('dialog', { name: 'Open' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Import .mtlib…' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(open).toBeFocused();
  // Devices has no Open…: the key is not the page's (§5.1), so the press is not taken.
  await nav(page, 'Devices');
  await expect(page.getByRole('heading', { level: 2, name: 'Devices' })).toBeVisible();
  const taken = await page.evaluate(() => {
    const e = new KeyboardEvent('keydown', { key: 'o', code: 'KeyO', ctrlKey: true, bubbles: true, cancelable: true });
    document.body.dispatchEvent(e);
    return e.defaultPrevented;
  });
  expect(taken).toBe(false);
  await expect(dialog).toBeHidden();
});

// Unplugged mid-run with Restore… open: after the run Restore… is off and Stop hidden, so Esc from inside the panel focuses the hidden Stop and focus falls to body. Fix: fall back to the page heading.
test.fixme('Esc closing Restore… after a mid-run unplug keeps focus on the page', () => {});
