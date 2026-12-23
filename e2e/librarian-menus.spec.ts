import { dirname, join } from 'node:path';
import { expect, test, type Download, type Page } from '@playwright/test';

// The Librarian's tool bars (ui-conventions §2.3, §8.5 #8) on the shared menus (§3.5, §8.0 #6). Texts by hand.
const URL = '/librarian/?simspeed=20';

/** A download saved under its own name: Playwright keeps it without one, and Open… opens only names ending in .mtlib. */
async function saved(download: Download): Promise<string> {
  const to = join(dirname((await download.path())!), 'named', download.suggestedFilename());
  await download.saveAs(to);
  return to;
}

const toolbar = (page: Page) => page.locator('.mt-shell-toolbar');
const nav = (page: Page, name: string) => page.getByRole('navigation', { name: 'Librarian pages' }).getByRole('link', { name }).click();

async function backUpDemo(page: Page) {
  await page.goto(URL);
  await page.getByRole('link', { name: 'Open Demo synth (simulated)' }).click();
  await expect(page.getByRole('group', { name: 'Bank A' })).toBeVisible();
  await page.getByRole('button', { name: 'Back up everything' }).click();
  await expect(page.getByRole('heading', { name: '64 programs backed up' })).toBeVisible();
}

test('the Devices list has no tool bar; a device’s page has Back up everything, Back up selected, Restore… and Stop in it', async ({ page }) => {
  await page.goto(URL);
  await expect(page.getByRole('heading', { level: 2, name: 'Devices' })).toBeVisible();
  await expect(toolbar(page)).toBeHidden();
  await page.getByRole('link', { name: 'Open Demo synth (simulated)' }).click();
  await expect(page.getByRole('group', { name: 'Bank A' })).toBeVisible();
  await expect(toolbar(page)).toBeVisible();
  // Stop shows only while a backup runs; nothing of group 7 on this page.
  await expect(toolbar(page).getByRole('button')).toHaveText(['Back up everything', 'Back up selected', 'Restore…']);
  // Restore… in the tool bar opens the list in the page: aria-controls names it.
  const restore = toolbar(page).getByRole('button', { name: 'Restore…' });
  await expect(restore).toHaveAttribute('aria-controls', 'restore-pick');
  await restore.click();
  await expect(restore).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('#restore-pick')).toHaveAccessibleName('Restore from a backup');
  await expect(page.locator('#restore-pick')).toBeVisible();
  await restore.click();
  await expect(page.locator('#main').getByRole('button', { name: /^Back up|^Restore…$/ })).toHaveCount(0);
  await page.evaluate(() => (window as unknown as { miditools: { demoHoldAfter(n: number): void } }).miditools.demoHoldAfter(2));
  await toolbar(page).getByRole('button', { name: 'Back up everything' }).click();
  await expect(toolbar(page).getByRole('button', { name: 'Stop' })).toBeFocused();
  await expect(toolbar(page).getByRole('button')).toHaveText(['Back up everything', 'Back up selected', 'Restore…', 'Stop']);
  await toolbar(page).getByRole('button', { name: 'Stop' }).click();
  await expect(page.getByRole('heading', { name: 'Backup stopped halfway' })).toBeFocused();
  // Back on the list, the tool bar goes again.
  await page.getByRole('link', { name: '← Devices' }).click();
  await expect(page.getByRole('heading', { level: 2, name: 'Devices' })).toBeVisible();
  await expect(toolbar(page)).toBeHidden();
});

test('the Library’s tool bar is Open… alone, with Import .mtlib…; another file is refused, a stray drop keeps its message', async ({ page }) => {
  await backUpDemo(page);
  await nav(page, 'Library');
  const backups = page.getByRole('table', { name: 'Backups of Miditools Demo synth' });
  await expect(backups.getByRole('row')).toHaveCount(2);
  await expect(toolbar(page).getByRole('button')).toHaveText(['Open…']);
  await expect(page.locator('#main').getByText('Import .mtlib…')).toHaveCount(0);

  // Export the backup from its row, then import it back through Open….
  const [download] = await Promise.all([page.waitForEvent('download'), backups.getByRole('button', { name: 'Export .mtlib' }).click()]);
  const path = await saved(download);
  await toolbar(page).getByRole('button', { name: 'Open…' }).click();
  const open = page.getByRole('dialog', { name: 'Open' });
  await expect(open.getByRole('button')).toHaveText(['Import .mtlib…']);
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), open.getByRole('button', { name: 'Import .mtlib…' }).click()]);
  expect(chooser.isMultiple()).toBe(false);
  await chooser.setFiles(path);
  await expect(backups.getByRole('row')).toHaveCount(3);
  await expect(open).toBeHidden();
  await expect(toolbar(page).getByRole('button', { name: 'Open…' })).toBeFocused();
  // Focus stays on Open…, so the status line says what happened.
  await expect(page.locator('#status-message')).toHaveText(`Imported ${download.suggestedFilename()} into the library.`);

  // A file without the extension is refused (§3.5), and nothing is imported.
  await toolbar(page).getByRole('button', { name: 'Open…' }).click();
  const [again] = await Promise.all([page.waitForEvent('filechooser'), open.getByRole('button', { name: 'Import .mtlib…' }).click()]);
  await again.setFiles({ name: 'backup.zip', mimeType: 'application/zip', buffer: Buffer.from('PK') });
  await expect(page.locator('#status-message')).toHaveText('Error: Librarian opens .mtlib files.');
  await expect(backups.getByRole('row')).toHaveCount(3);

  // A drop here gets the message it had (§3.5): the folder drop is the Devices page's.
  await page.evaluate(() => {
    const e = new Event('drop', { cancelable: true, bubbles: true });
    Object.defineProperty(e, 'dataTransfer', { value: { types: ['Files'] } });
    document.body.dispatchEvent(e);
  });
  await expect(page.locator('#status-message')).toHaveText('To back up a folder, drop it on the drop zone of the Devices screen.');
  await expect(backups.getByRole('row')).toHaveCount(3);
});

test('a MIDI backup’s page: Export holds Backup (.mtlib), which downloads, and Backup as ZIP, off with its why', async ({ page }) => {
  await backUpDemo(page);
  await page.getByRole('link', { name: 'Open in the library' }).click();
  await expect(page.getByRole('table', { name: 'Slots in this backup' })).toBeVisible();
  await expect(toolbar(page).getByRole('button')).toHaveText(['Export']);
  await expect(page.locator('#main').getByRole('button', { name: 'Export .mtlib' })).toHaveCount(0);
  await toolbar(page).getByRole('button', { name: 'Export' }).click();
  const menu = page.getByRole('menu', { name: 'Export' });
  await expect(menu.getByRole('menuitem')).toHaveText(['Backup (.mtlib)', 'Backup as ZIP']);
  const zip = menu.getByRole('menuitem', { name: 'Backup as ZIP' });
  await expect(zip).toHaveAttribute('aria-disabled', 'true');
  await expect(zip).toHaveAttribute('title', 'Only a backup of a card or drive folder has files to put in a ZIP.');
  // Pressed (Playwright won't click an aria-disabled item, so the click is sent to it), it does nothing.
  let downloads = 0;
  page.on('download', () => void downloads++);
  await zip.dispatchEvent('click');
  await expect(menu).toBeVisible();
  expect(downloads).toBe(0);
  const [download] = await Promise.all([page.waitForEvent('download'), menu.getByRole('menuitem', { name: 'Backup (.mtlib)' }).click()]);
  expect(download.suggestedFilename()).toMatch(/^Miditools Demo synth .+\.mtlib$/);
  await expect(toolbar(page).getByRole('button', { name: 'Export' })).toBeFocused();
  // The Library's Open… is not on this page.
  await expect(toolbar(page).getByRole('button', { name: 'Open…' })).toBeHidden();
});

test('a backup that can’t be opened has nothing to export: no tool bar', async ({ page }) => {
  await page.goto('/librarian/#/backup/nothing-here');
  await expect(page.getByRole('heading', { level: 2, name: 'This backup is not in the library' })).toBeVisible();
  await expect(toolbar(page)).toBeHidden();
});

test('a menu open at a route change is closed, and the next Esc is the new page’s', async ({ page }) => {
  await backUpDemo(page);
  const setHash = (hash: string) => page.evaluate((x) => void (location.hash = x), hash);

  // Export on a backup's page, left by a hash change: shut when we come back, focus not moved to it.
  await page.getByRole('link', { name: 'Open in the library' }).click();
  await expect(page.getByRole('table', { name: 'Slots in this backup' })).toBeVisible();
  const backupHash = await page.evaluate(() => location.hash);
  const exportBtn = toolbar(page).getByRole('button', { name: 'Export' });
  await exportBtn.click();
  await expect(page.getByRole('menu', { name: 'Export' })).toBeVisible();
  await setHash('#/devices');
  await expect(page.getByRole('heading', { level: 2, name: 'Devices' })).toBeVisible();
  await expect(page.getByRole('menu', { name: 'Export' })).toBeHidden();
  await expect(page.locator('#main').getByRole('link', { name: 'Open Demo synth (simulated)' })).not.toBeFocused();
  await setHash(backupHash);
  await expect(exportBtn).toBeVisible();
  await expect(exportBtn).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByRole('menu', { name: 'Export' })).toBeHidden();

  // Open… on the Library, same.
  await setHash('#/library');
  const openBtn = toolbar(page).getByRole('button', { name: 'Open…' });
  await openBtn.click();
  await expect(page.getByRole('dialog', { name: 'Open' })).toBeVisible();
  await setHash('#/devices');
  await expect(page.getByRole('heading', { level: 2, name: 'Devices' })).toBeVisible();
  await setHash('#/library');
  await expect(openBtn).toBeVisible();
  await expect(openBtn).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByRole('dialog', { name: 'Open' })).toBeHidden();

  // Esc is the new page's: with Export left open, a device page's Restore… list is what Esc closes.
  await setHash(backupHash);
  await exportBtn.click();
  await expect(page.getByRole('menu', { name: 'Export' })).toBeVisible();
  await setHash('#/devices');
  await page.getByRole('link', { name: 'Open Demo synth (simulated)' }).click();
  await expect(page.getByRole('group', { name: 'Bank A' })).toBeVisible();
  const restore = toolbar(page).getByRole('button', { name: 'Restore…' });
  await restore.click();
  await expect(restore).toHaveAttribute('aria-expanded', 'true');
  await page.keyboard.press('Escape');
  await expect(restore).toHaveAttribute('aria-expanded', 'false');
  await expect(page.locator('#restore-pick')).toBeHidden();
});
