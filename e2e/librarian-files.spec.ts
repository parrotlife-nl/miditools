import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, test, type Download, type Page } from '@playwright/test';
import JSZip from 'jszip';

/*
 * User goal 2 (Librarian proposal §16): "Back up my TR-8S card folder, and after a month see what changed."
 *
 * The card is generated here, the size of a full card backup: 297 files, 3,937,000 bytes, under ROLAND/TR-8S/BACKUP
 * (the folder the TR-8S profile's route notes and the proposal name). The subfolders and file names below it are
 * made up: the layout is NOT verified against a real TR-8S card, and the TR-8S profile has no file recipes, so the
 * Librarian keeps the folder whole without checking it.
 *   PATTERN/PTN001.PRM … PTN128.PRM   128 × 8,000 bytes = 1,024,000
 *   KIT/KIT001.PRM … KIT128.PRM       128 × 4,000 bytes =   512,000
 *   SAMPLE/SMP001.WAV … SMP040.WAV     40 × 60,000 bytes = 2,400,000
 *   SYSTEM.PRM                           1 × 1,000 bytes =     1,000
 * A month later: PTN005, PTN077 and KIT010 changed (same size, other bytes), KIT128 removed, SMP041 and SMP042 added
 * (60,000 bytes each): 298 files, 3,937,000 - 4,000 + 120,000 = 4,053,000 bytes.
 */
/** A download saved under its own name: Playwright keeps it without one, and Open… opens only names ending in .mtlib. */
async function saved(download: Download): Promise<string> {
  const to = join(dirname((await download.path())!), 'named', download.suggestedFilename());
  await download.saveAs(to);
  return to;
}

/** Picks an item of a backup page's Export menu in the tool bar (ui-conventions §8.5 #8). */
async function exportItem(page: Page, name: string) {
  await page.locator('.mt-shell-toolbar').getByRole('button', { name: 'Export' }).click();
  await page.getByRole('menu', { name: 'Export' }).getByRole('menuitem', { name }).click();
}

/** Imports a file through the Library's Open… → Import .mtlib…. */
async function importMtlib(page: Page, path: string) {
  await page.locator('.mt-shell-toolbar').getByRole('button', { name: 'Open…' }).click();
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('dialog', { name: 'Open' }).getByRole('button', { name: 'Import .mtlib…' }).click()]);
  await chooser.setFiles(path);
}

const BASE = 'ROLAND/TR-8S/BACKUP';
const num = (n: number) => String(n).padStart(3, '0');

function fill(size: number, seed: number): Buffer {
  const b = Buffer.alloc(size);
  for (let i = 0; i < size; i++) b[i] = (seed * 31 + i * 7) & 0xff;
  return b;
}

function card(month: 1 | 2): Map<string, Buffer> {
  const files = new Map<string, Buffer>();
  for (let n = 1; n <= 128; n++) files.set(`${BASE}/PATTERN/PTN${num(n)}.PRM`, fill(8000, n));
  for (let n = 1; n <= 128; n++) files.set(`${BASE}/KIT/KIT${num(n)}.PRM`, fill(4000, 1000 + n));
  for (let n = 1; n <= 40; n++) files.set(`${BASE}/SAMPLE/SMP${num(n)}.WAV`, fill(60000, 2000 + n));
  files.set(`${BASE}/SYSTEM.PRM`, fill(1000, 3000));
  if (month === 2) {
    for (const p of ['PATTERN/PTN005.PRM', 'PATTERN/PTN077.PRM', 'KIT/KIT010.PRM']) {
      const b = Buffer.from(files.get(`${BASE}/${p}`)!);
      b[0] = b[0]! ^ 0xff;
      files.set(`${BASE}/${p}`, b);
    }
    files.delete(`${BASE}/KIT/KIT128.PRM`);
    files.set(`${BASE}/SAMPLE/SMP041.WAV`, fill(60000, 2041));
    files.set(`${BASE}/SAMPLE/SMP042.WAV`, fill(60000, 2042));
  }
  return files;
}

function writeCard(root: string, files: Map<string, Buffer>): string {
  for (const [path, data] of files) {
    const at = join(root, ...path.split('/'));
    mkdirSync(dirname(at), { recursive: true });
    writeFileSync(at, data);
  }
  return root;
}

/** Opens a folder for the TR-8S through the webkitdirectory input (File System Access is taken away in this test). */
async function openCard(page: Page, dir: string) {
  await page.getByRole('navigation', { name: 'Librarian pages' }).getByRole('link', { name: 'Devices' }).click();
  const pick = page.getByRole('combobox', { name: 'Which device is the folder from?' });
  await expect(pick.getByRole('option', { name: 'Roland TR-8S' })).toBeAttached();
  await pick.selectOption({ label: 'Roland TR-8S' });
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Open an SD card or drive folder' }).click()]);
  await chooser.setFiles(dir);
}

test.beforeEach(async ({ page }) => {
  // Playwright can't answer the File System Access picker; without it core falls back to the webkitdirectory input,
  // the path Firefox and Safari take.
  await page.addInitScript(() => delete (window as unknown as { showDirectoryPicker?: unknown }).showDirectoryPicker);
});

test('user goal 2: back up a full TR-8S card folder, a month later back it up again and see exactly what changed', async ({ page }, info) => {
  test.setTimeout(120_000);
  const before = writeCard(info.outputPath('SD 2026-11'), card(1));
  const after = writeCard(info.outputPath('SD 2026-12'), card(2));
  await page.goto('/librarian/');

  await openCard(page, before);
  await expect(page.getByRole('heading', { level: 2, name: 'Roland TR-8S · SD 2026-11' })).toBeVisible();
  await expect(page.getByText('297 files, 3.8 MB in the folder you picked.')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Folder layout not known yet for this device' })).toBeVisible();
  await expect(page.getByText('The device writes a full backup to ROLAND/TR-8S/BACKUP on the SD card.')).toBeVisible();
  await expect(page.getByText('The Librarian doesn’t write to cards yet.', { exact: false })).toBeVisible();
  await page.getByRole('button', { name: 'Back up this folder' }).click();
  await expect(page.getByRole('heading', { name: '297 files, 3.8 MB backed up' })).toBeFocused();

  await openCard(page, after);
  await expect(page.getByRole('heading', { level: 2, name: 'Roland TR-8S · SD 2026-12' })).toBeVisible();
  await page.getByRole('button', { name: 'Back up this folder' }).click();
  await expect(page.getByRole('heading', { name: '298 files, 3.9 MB backed up' })).toBeFocused();

  await page.getByRole('navigation', { name: 'Librarian pages' }).getByRole('link', { name: 'Library' }).click();
  const backups = page.getByRole('table', { name: 'Backups of Roland TR-8S' });
  await expect(backups.getByRole('row')).toHaveCount(3);
  await expect(backups.getByRole('row').nth(1)).toContainText('Folder SD 2026-12: 298 files, 3.9 MB');
  await expect(backups.getByRole('row').nth(2)).toContainText('Folder SD 2026-11: 297 files, 3.8 MB');
  for (const box of await backups.getByRole('checkbox').all()) await box.check();
  await page.getByRole('button', { name: 'Compare the two ticked backups' }).click();

  await expect(page.getByText('3 changed, 2 added, 1 removed, 0 not read in one, 293 the same')).toBeVisible();
  const rows = async (folder: string) => (await page.getByRole('table', { name: `Changed files in ${folder}` }).getByRole('row').allInnerTexts()).slice(1).map((r) => r.split('\t').slice(0, 2).join(' '));
  expect(await rows(`${BASE}/KIT`)).toEqual(['KIT010.PRM changed', 'KIT128.PRM removed']);
  expect(await rows(`${BASE}/PATTERN`)).toEqual(['PTN005.PRM changed', 'PTN077.PRM changed']);
  expect(await rows(`${BASE}/SAMPLE`)).toEqual(['SMP041.WAV added', 'SMP042.WAV added']);
  await expect(page.getByRole('table', { name: /^Changed files in/ })).toHaveCount(3);

  // The newer backup as a ZIP of the card's files at their paths, to copy back by hand.
  await page.getByRole('navigation', { name: 'Librarian pages' }).getByRole('link', { name: 'Library' }).click();
  await backups.getByRole('row').nth(1).getByRole('link', { name: 'Open' }).click();
  await expect(page.getByRole('table', { name: `Files in ${BASE}/SAMPLE` }).getByRole('row')).toHaveCount(43); // header + 42
  const [zipDl] = await Promise.all([page.waitForEvent('download'), exportItem(page, 'Backup as ZIP')]);
  expect(zipDl.suggestedFilename()).toBe('SD 2026-12.zip');
  const zip = await JSZip.loadAsync(readFileSync((await zipDl.path())!));
  const names = Object.values(zip.files).filter((f) => !f.dir).map((f) => f.name);
  expect(names).toHaveLength(298);
  expect(names).toContain(`${BASE}/SAMPLE/SMP042.WAV`);
  expect(names).not.toContain(`${BASE}/KIT/KIT128.PRM`);
  const smp042 = await zip.file(`${BASE}/SAMPLE/SMP042.WAV`)!.async('nodebuffer');
  expect(smp042.equals(fill(60000, 2042))).toBe(true);

  // Exported and imported again, the card backup compares the same as itself.
  const [mtlib] = await Promise.all([page.waitForEvent('download'), exportItem(page, 'Backup (.mtlib)')]);
  await page.getByRole('navigation', { name: 'Librarian pages' }).getByRole('link', { name: 'Library' }).click();
  await importMtlib(page, await saved(mtlib));
  await expect(backups.getByRole('row')).toHaveCount(4);
  await backups.getByRole('row').nth(1).getByRole('checkbox').check();
  await backups.getByRole('row').nth(2).getByRole('checkbox').check();
  await page.getByRole('button', { name: 'Compare the two ticked backups' }).click();
  await expect(page.getByText('0 changed, 0 added, 0 removed, 0 not read in one, 298 the same')).toBeVisible();
});

test('a folder for Any device is kept whole, without a layout check', async ({ page }, info) => {
  const dir = writeCard(info.outputPath('USB'), new Map([['a/b.txt', Buffer.from('abc')]]));
  await page.goto('/librarian/');
  const pick = page.getByRole('combobox', { name: 'Which device is the folder from?' });
  await expect(pick.getByRole('option', { name: 'Roland TR-8S' })).toBeAttached();
  await pick.selectOption({ label: 'Any device (whole folder)' });
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Open an SD card or drive folder' }).click()]);
  await chooser.setFiles(dir);
  await expect(page.getByRole('heading', { level: 2, name: 'Any device · USB' })).toBeVisible();
  await expect(page.getByText('1 file, 3 bytes in the folder you picked.')).toBeVisible();
  await page.getByRole('button', { name: 'Back up this folder' }).click();
  await expect(page.getByRole('heading', { name: '1 file, 3 bytes backed up' })).toBeFocused();
  await page.getByRole('link', { name: 'Open in the library' }).click();
  await expect(page.getByRole('heading', { level: 2, name: /^Any device \(whole folder\) · / })).toBeVisible();
  await expect(page.getByRole('table', { name: 'Files in a' })).toContainText('b.txt');
});

test('a card folder dragged onto the drop zone opens the card screen as the picker does', async ({ page, browserName }, info) => {
  // Chromium's DevTools protocol drops real paths, folders too, as a file manager does; other browsers have no such way.
  test.skip(browserName !== 'chromium', 'needs the DevTools protocol to drop a folder');
  const dir = writeCard(info.outputPath('DROPPED'), new Map([[`${BASE}/SYSTEM.PRM`, fill(1000, 3000)], [`${BASE}/KIT/KIT001.PRM`, fill(4000, 1001)]]));
  await page.goto('/librarian/');
  const pick = page.getByRole('combobox', { name: 'Which device is the folder from?' });
  await expect(pick.getByRole('option', { name: 'Roland TR-8S' })).toBeAttached();
  await pick.selectOption({ label: 'Roland TR-8S' });
  // The drop lands at a point in the window: the zone, below the start card, is scrolled to first.
  const zone = page.getByText('Or drag the card’s folder here from your file manager.');
  await zone.scrollIntoViewIfNeeded();
  const box = (await zone.boundingBox())!;
  const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  const cdp = await page.context().newCDPSession(page);
  const data = { items: [], files: [dir], dragOperationsMask: 1 };
  for (const type of ['dragEnter', 'dragOver', 'drop'] as const) await cdp.send('Input.dispatchDragEvent', { type, ...at, data });
  await expect(page.getByRole('heading', { level: 2, name: 'Roland TR-8S · DROPPED' })).toBeVisible();
  await expect(page.getByText('2 files, 4.9 KB in the folder you picked.')).toBeVisible();
  await page.getByRole('button', { name: 'Back up this folder' }).click();
  await expect(page.getByRole('heading', { name: '2 files, 4.9 KB backed up' })).toBeFocused();
});

test('an empty folder picked through the file input says there is nothing to back up', async ({ page }, info) => {
  const dir = info.outputPath('EMPTY');
  mkdirSync(dir, { recursive: true });
  await page.goto('/librarian/');
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Open an SD card or drive folder' }).click()]);
  await chooser.setFiles(dir);
  // The Devices screen goes on: a notice in the shell's notice line (ui-conventions §3.7), not a card.
  const notice = page.locator('#notice .mt-notice');
  await expect(notice.locator('.mt-notice-state')).toHaveText('The folder could not be opened.');
  await expect(notice.locator('.mt-notice-sentence')).toHaveText('This folder is empty: nothing to back up.');
});

test('a drop beside the drop zone stays in the page on every screen and says where to drop; the guard goes with the page', async ({ page }, info) => {
  await page.goto('/librarian/');
  await expect(page.getByRole('heading', { level: 2, name: 'Devices' })).toBeVisible();
  const taken = () =>
    page.evaluate(() => ['dragover', 'drop'].map((type) => {
      // A drag of files, as from the file manager.
      const e = new Event(type, { cancelable: true, bubbles: true });
      Object.defineProperty(e, 'dataTransfer', { value: { types: ['Files'] } });
      document.body.dispatchEvent(e);
      return e.defaultPrevented;
    }));
  expect(await taken()).toEqual([true, true]);
  await expect(page.getByRole('status').filter({ hasText: 'To back up a folder, drop it on the drop zone of the Devices screen.' })).toBeAttached();
  await page.getByRole('navigation', { name: 'Librarian pages' }).getByRole('link', { name: 'Library' }).click();
  await expect(page.getByRole('heading', { level: 2, name: 'Library' })).toBeVisible();
  expect(await taken()).toEqual([true, true]);
  // The card screen.
  const dir = writeCard(info.outputPath('USB'), new Map([['a/b.txt', Buffer.from('abc')]]));
  await page.getByRole('navigation', { name: 'Librarian pages' }).getByRole('link', { name: 'Devices' }).click();
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Open an SD card or drive folder' }).click()]);
  await chooser.setFiles(dir);
  await expect(page.getByRole('heading', { level: 2, name: /· USB$/ })).toBeVisible();
  expect(await taken()).toEqual([true, true]);
  // Gone with the page (App.dispose).
  await page.evaluate(() => (window as unknown as { miditools: { dispose(): void } }).miditools.dispose());
  expect(await taken()).toEqual([false, false]);
});

/*
 * A card folder over the 256 MiB a whole-file .mtlib allowed: four samples of 64 MiB and one of 1 MiB, 257 MiB
 * (269,484,032 bytes), backed up, exported, imported again and compared. Every file stays a Blob, never read whole.
 */
test('a card folder of 257 MiB backs up, exports, imports again and compares the same', async ({ page }, info) => {
  // Each of the four steps reads or writes all 257 MiB: alone a step takes 1 to 4 s, but under several workstreams'
  // verifies at once one took over the 15 s expect default. Each step gets a minute, and the test four of them plus setup.
  const STEP = { timeout: 60_000 };
  test.setTimeout(5 * 60_000);
  const MiB = 1048576;
  const files = new Map<string, Buffer>();
  for (let n = 1; n <= 4; n++) {
    const b = Buffer.alloc(64 * MiB, n);
    b.writeUInt32BE(n, 64 * MiB - 4);
    files.set(`SAMPLES/BIG${n}.WAV`, b);
  }
  files.set('SAMPLES/SMALL.WAV', fill(MiB, 5));
  const dir = writeCard(info.outputPath('BIG CARD'), files);
  files.clear();
  const started = Date.now();
  await page.goto('/librarian/');
  const pick = page.getByRole('combobox', { name: 'Which device is the folder from?' });
  await expect(pick.getByRole('option', { name: 'Roland TR-8S' })).toBeAttached();
  await pick.selectOption({ label: 'Any device (whole folder)' });
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Open an SD card or drive folder' }).click()]);
  await chooser.setFiles(dir);
  await expect(page.getByText('5 files, 257 MB in the folder you picked.')).toBeVisible();
  await page.getByRole('button', { name: 'Back up this folder' }).click();
  await expect(page.getByRole('heading', { name: '5 files, 257 MB backed up' })).toBeFocused(STEP);
  const backedUp = Date.now();
  await page.getByRole('link', { name: 'Open in the library' }).click();
  await expect(page.getByRole('table', { name: 'Files in SAMPLES' }).getByRole('row')).toHaveCount(6); // header + 5
  const [mtlib] = await Promise.all([page.waitForEvent('download', STEP), exportItem(page, 'Backup (.mtlib)')]);
  const mtlibPath = await saved(mtlib);
  const exported = Date.now();
  await page.getByRole('navigation', { name: 'Librarian pages' }).getByRole('link', { name: 'Library' }).click();
  await importMtlib(page, mtlibPath);
  const backups = page.getByRole('table', { name: 'Backups of Any device (whole folder)' });
  await expect(backups.getByRole('row')).toHaveCount(3, STEP);
  const imported = Date.now();
  for (const box of await backups.getByRole('checkbox').all()) await box.check();
  await page.getByRole('button', { name: 'Compare the two ticked backups' }).click();
  await expect(page.getByText('0 changed, 0 added, 0 removed, 0 not read in one, 5 the same')).toBeVisible(STEP);
  const ms = (a: number, b: number) => `${((b - a) / 1000).toFixed(1)} s`;
  info.annotations.push({ type: 'timing', description: `back up ${ms(started, backedUp)}, export ${ms(backedUp, exported)}, import ${ms(exported, imported)}, all ${ms(started, Date.now())}` });
  console.log(`257 MiB card: back up ${ms(started, backedUp)}, export ${ms(backedUp, exported)}, import ${ms(exported, imported)}, all ${ms(started, Date.now())}`);
});

test('every main page has one h1, the app bar’s tool name; the page’s own heading is h2', async ({ page }, info) => {
  const onlyH1 = async (heading: string | RegExp) => {
    await expect(page.getByRole('heading', { level: 2, name: heading })).toBeVisible();
    await expect(page.locator('h1')).toHaveCount(1);
    // The caret is aria-hidden: the heading's name is the tool's.
    await expect(page.getByRole('heading', { level: 1 })).toHaveAccessibleName('Librarian');
    // Every state is the shared state card (ui-conventions §8.5 #5): no dashed box is left.
    await expect(page.locator('.midi-state')).toHaveCount(0);
  };
  const backUp = async () => {
    await page.getByRole('button', { name: 'Back up everything' }).click();
    await expect(page.getByRole('heading', { name: '64 programs backed up' })).toBeVisible();
  };
  await page.goto('/librarian/?simspeed=20');
  await onlyH1('Devices');
  await page.getByRole('link', { name: 'Open Demo synth (simulated)' }).click();
  await onlyH1('Demo synth (simulated)');
  await backUp();
  await backUp();
  await page.getByRole('button', { name: 'Restore…' }).click();
  await page.getByRole('region', { name: 'Restore from a backup' }).getByRole('link').first().click();
  await onlyH1('Restore · Demo synth (simulated)');
  await page.getByRole('navigation', { name: 'Librarian pages' }).getByRole('link', { name: 'Library' }).click();
  await onlyH1('Library');
  const backups = page.getByRole('table', { name: 'Backups of Miditools Demo synth' });
  await backups.getByRole('link', { name: 'Open' }).first().click();
  await onlyH1(/^Miditools Demo synth · /);
  await page.getByRole('navigation', { name: 'Librarian pages' }).getByRole('link', { name: 'Library' }).click();
  // all() doesn't wait: the table is painted after the library is read, so both backup rows must be there first.
  await expect(backups.getByRole('checkbox')).toHaveCount(2);
  for (const box of await backups.getByRole('checkbox').all()) await box.check();
  await page.getByRole('button', { name: 'Compare the two ticked backups' }).click();
  await onlyH1(/^Compare · /);
  await page.getByRole('navigation', { name: 'Librarian pages' }).getByRole('link', { name: 'Devices' }).click();
  await page.getByRole('link', { name: 'Open Demo FM (simulated)' }).click();
  await onlyH1('Demo FM (simulated)');
  await page.getByRole('navigation', { name: 'Librarian pages' }).getByRole('link', { name: 'Devices' }).click();
  await page.getByRole('combobox', { name: 'Which device is the folder from?' }).selectOption({ label: 'Any device (whole folder)' });
  const dir = writeCard(info.outputPath('USB'), new Map([['a/b.txt', Buffer.from('abc')]]));
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Open an SD card or drive folder' }).click()]);
  await chooser.setFiles(dir);
  await onlyH1('Any device · USB');
  // A screen that is only a state box gives it the page heading's level.
  await page.goto('/librarian/#/device/nobody');
  await onlyH1('Device unplugged');
});
