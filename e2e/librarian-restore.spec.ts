import { expect, test, type Page } from '@playwright/test';

// The demo devices run on the page clock; ?simspeed makes their paced messages take a fraction of real time.
const URL = '/librarian/?simspeed=20';

const nav = (page: Page, name: string) => page.getByRole('navigation', { name: 'Librarian pages' }).getByRole('link', { name }).click();

type Hooks = { miditools: { demoEdit(b: number, s: number, n: string): void; demoFmReceived(): number[][]; demoHoldAfter(n: number): void; demoRelease(): void; demoFmPaceMs(ms: number): void } };

async function openDemo(page: Page, name = 'Demo synth (simulated)') {
  await page.goto(URL);
  await page.getByRole('link', { name: `Open ${name}` }).click();
}

async function backUpEverything(page: Page) {
  await page.getByRole('button', { name: 'Back up everything' }).click();
  await expect(page.getByRole('heading', { name: '64 programs backed up' })).toBeVisible();
}

test('restore the one changed program from a backup: dry run, safety backup, written and verified', async ({ page }) => {
  await openDemo(page);
  await backUpEverything(page);
  // Change A03 on the device: "Dark Pad" becomes "Night Pad".
  await page.evaluate(() => (window as unknown as Hooks).miditools.demoEdit(0, 2, 'Night Pad'));

  await page.getByRole('button', { name: 'Restore…' }).click();
  await page.getByRole('region', { name: 'Restore from a backup' }).getByRole('link').first().click();
  await expect(page.getByRole('heading', { level: 2, name: 'Restore · Demo synth (simulated)' })).toBeVisible();
  // Every program of the backup is offered, all ticked, each into its own slot.
  const pick = page.getByRole('table', { name: 'Sounds to restore' });
  await expect(pick.getByRole('row')).toHaveCount(65);
  await expect(pick.getByRole('combobox', { name: 'Where program A03 goes' })).toHaveValue('program:0:2');

  await page.getByRole('button', { name: 'Check what will change' }).click();
  await expect(page.getByRole('heading', { name: 'What will change' })).toBeFocused();
  const changes = page.getByRole('table', { name: 'Slots that will change' });
  await expect(changes.getByRole('row')).toHaveCount(2);
  await expect(changes.getByRole('row').nth(1).getByRole('cell')).toHaveText(['program A03', 'Night Pad', 'Dark Pad']);
  await expect(page.getByText(/^63 slots already hold the same sound and are left alone: A01, A02, A04,/)).toBeVisible();
  // The demo synth's recipe is untested: every program is backed up first, and an extra confirmation is asked.
  await expect(page.getByText('Before writing, every program on the device (64 slots) is saved in the library, tagged “before restore”.')).toBeVisible();
  const write = page.getByRole('button', { name: 'Restore 1 program' });
  await expect(write).toBeDisabled();
  // The write look comes from the shared base CSS (@miditools/ui/base.css): the accent border, faded while it can't be used.
  const accent = await write.evaluate((b) => {
    const probe = document.createElement('div');
    probe.style.borderColor = 'var(--accent)';
    document.body.append(probe);
    const want = getComputedStyle(probe).borderTopColor;
    probe.remove();
    return [getComputedStyle(b).borderTopColor, want];
  });
  expect(accent[0]).toBe(accent[1]);
  await expect(write).toHaveCSS('opacity', '0.4');
  await page.getByRole('checkbox', { name: /restore recipe has not been checked on hardware/ }).check();
  await expect(write).toBeDisabled();
  // The demo profile names no firmware it was checked with, and the demo synth reports 0.0.0.0.
  await page.getByRole('checkbox', { name: 'The device reports firmware 0.0.0.0; this profile names no firmware it was checked with. Restore anyway.' }).check();
  await write.click();

  await expect(page.getByRole('heading', { name: '1 program restored and verified' })).toBeFocused();
  await expect(page.locator('.result')).toContainText('Written and verified: program A03.');
  await expect(page.locator('.result')).toContainText('Left alone, already the same: program A01, program A02, program A04');

  await nav(page, 'Library');
  const backups = page.getByRole('table', { name: 'Backups of Miditools Demo synth' });
  await expect(backups.getByRole('row')).toHaveCount(3);
  // Newest first: the safety backup, with its tag, holding all 64 programs as they were (A03 "Night Pad").
  const safety = backups.getByRole('row').nth(1);
  await expect(safety.getByRole('textbox', { name: /^Tags for backup/ })).toHaveValue('before restore');
  await expect(safety).toContainText('64 programs');

  // The device holds "Dark Pad" in A03 again.
  await nav(page, 'Devices');
  await page.getByRole('link', { name: 'Open Demo synth (simulated)' }).click();
  await backUpEverything(page);
  await expect(page.locator('label.slot[data-slot="A03"]')).toContainText('Dark Pad');
});

for (const end of ['release', 'stop'] as const) {
  test(`a running restore can’t be left; ${end === 'stop' ? 'Stop' : 'its end'} shows what was written and verified`, async ({ page }) => {
    await openDemo(page);
    await backUpEverything(page);
    await page.evaluate(() => {
      const m = (window as unknown as Hooks).miditools;
      m.demoEdit(0, 2, 'Night Pad');
      m.demoEdit(0, 3, 'Night Keys');
    });
    await page.getByRole('button', { name: 'Restore…' }).click();
    await page.getByRole('region', { name: 'Restore from a backup' }).getByRole('link').first().click();
    await page.getByRole('button', { name: 'Check what will change' }).click();
    await expect(page.getByRole('table', { name: 'Slots that will change' }).getByRole('row')).toHaveCount(3);
    for (const box of await page.locator('.confirm-extra input').all()) await box.check();
    // The read-back of A03 is answered; the one of A04 is held until released.
    await page.evaluate(() => (window as unknown as Hooks).miditools.demoHoldAfter(1));
    await page.getByRole('button', { name: 'Restore 2 programs' }).click();
    await expect(page.locator('.progress')).toContainText('Reading back program A04 · 2 of 2');
    await expect(page.getByRole('checkbox', { name: 'Restore all' })).toBeDisabled();

    // Disabled, the link has no address, so it is found by its text, not as a link.
    const library = page.getByRole('navigation', { name: 'Librarian pages' }).getByText('Library', { exact: true });
    const devices = page.getByRole('navigation', { name: 'Librarian pages' }).getByText('Devices', { exact: true });
    const home = page.getByRole('banner').getByText('Miditools', { exact: true });
    const switcher = page.getByRole('button', { name: 'Librarian', exact: true });
    // Every way out of the app bar is off: the view nav, the Miditools link and the tool switcher (ui-conventions §2.2).
    for (const link of [library, devices, home]) {
      await expect(link).toHaveAttribute('aria-disabled', 'true');
      await expect(link).not.toHaveAttribute('href');
    }
    await expect(switcher).toBeDisabled();
    await library.click({ force: true });
    await expect(page.locator('#status-message')).toHaveText('A restore is running: stop it first.');
    await expect(page.getByRole('heading', { level: 2, name: 'Restore · Demo synth (simulated)' })).toBeVisible();
    // Typing another address, or going back, is undone the same way.
    const here = await page.evaluate(() => location.hash);
    await page.evaluate(() => (location.hash = '#/library'));
    await expect.poll(() => page.evaluate(() => location.hash)).toBe(here);
    await expect(page.locator('.progress')).toContainText('Reading back program A04');

    if (end === 'release') {
      await page.evaluate(() => (window as unknown as Hooks).miditools.demoRelease());
      await expect(page.getByRole('heading', { name: '2 programs restored and verified' })).toBeFocused();
      await expect(page.locator('.result')).toContainText('Written and verified: program A03, program A04.');
    } else {
      // Closing the tab asks first; dismissed, the page stays.
      const dialog = page.waitForEvent('dialog');
      await page.close({ runBeforeUnload: true });
      const d = await dialog;
      expect(d.type()).toBe('beforeunload');
      await d.dismiss();
      await page.getByRole('button', { name: 'Stop' }).click();
      await expect(page.getByRole('heading', { name: 'Restore stopped' })).toBeFocused();
      await expect(page.locator('.result')).toContainText('Written and verified: program A03.');
      await expect(page.locator('.result')).toContainText('Written but not verified: program A04 (the restore was stopped before it was checked).');
    }
    // Free again.
    await expect(library).not.toHaveAttribute('aria-disabled', 'true');
    await expect(page.getByRole('navigation', { name: 'Librarian pages' }).getByRole('link', { name: 'Library' })).toHaveAttribute('href', '#/library');
    await expect(page.getByRole('navigation', { name: 'Librarian pages' }).getByRole('link', { name: 'Devices' })).toHaveAttribute('href', '#/');
    await expect(page.getByRole('banner').getByRole('link', { name: 'Miditools', exact: true })).toHaveAttribute('href', '/');
    await expect(switcher).toBeEnabled();
    await expect(page.locator('#status-message')).toHaveText('');
    await library.click();
    await expect(page.getByRole('heading', { level: 2, name: 'Library' })).toBeVisible();
  });
}

test('a backup offers Restore…, and two programs into one slot are refused before anything is read', async ({ page }) => {
  await openDemo(page);
  await backUpEverything(page);
  await nav(page, 'Library');
  await page.getByRole('table', { name: 'Backups of Miditools Demo synth' }).getByRole('link', { name: 'Open' }).click();
  await page.getByRole('link', { name: 'Restore…' }).click();
  await expect(page.getByRole('button', { name: 'Check what will change' })).toBeEnabled();
  // Moving A01 onto A02 while A02 still goes to A02: refused before anything is read.
  await page.getByRole('combobox', { name: 'Where program A01 goes' }).selectOption('program:0:1');
  await expect(page.getByText('program A01 and program A02 both go to program A02; pick one.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Check what will change' })).toBeDisabled();
});

test('the export reminder’s Not now holds for the rest of the session', async ({ page }) => {
  await openDemo(page);
  await backUpEverything(page);
  await page.getByRole('button', { name: 'Not now' }).click();
  await expect(page.getByRole('button', { name: 'Not now' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Back up everything' }).click();
  await expect(page.locator('.result')).toContainText('Saved in the library.');
  await nav(page, 'Library');
  await expect(page.getByRole('table', { name: 'Backups of Miditools Demo synth' }).getByRole('row')).toHaveCount(3);
  // The storage view starts checking after the reminder does and reads more, so once it shows, the reminder has decided.
  await expect(page.locator('.mt-storage-row[data-ns="librarian"]')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Not now' })).toHaveCount(0);
  await nav(page, 'Devices');
  await page.getByRole('link', { name: 'Open Demo synth (simulated)' }).click();
  await backUpEverything(page);
  await nav(page, 'Library');
  await expect(page.locator('.mt-storage-row[data-ns="librarian"]')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Not now' })).toHaveCount(0);
});

/**
 * A DX7 bank built by hand: 32 packed voices of 128 bytes, all zero but their names, "INIT VOICE", and voice 3
 * "E.PIANO 1 ", and voice 1's byte 11 at 70: bits 4–6, which no parameter uses (the curves sit in bits 0–3). Checksum:
 * "INIT VOICE" sums to 714, ×31 = 22134, plus "E.PIANO 1 " 603 = 22737, plus 112 = 22849; mod 128 = 65; 128 − 65 = 63
 * = 3F.
 */
function bank(): number[] {
  const b = new Array<number>(4104).fill(0);
  b.splice(0, 6, 0xf0, 0x43, 0x00, 0x09, 0x20, 0x00);
  for (let v = 0; v < 32; v++) {
    const name = v === 2 ? 'E.PIANO 1 ' : 'INIT VOICE';
    for (let i = 0; i < 10; i++) b[6 + v * 128 + 118 + i] = name.charCodeAt(i);
  }
  b[6 + 11] = 0x70;
  b[4102] = 0x3f;
  b[4103] = 0xf7;
  return b;
}

test('load a DX7 bank into the receive-only demo device: checked, sent as is, nothing read back, kept in the library', async ({ page }) => {
  await page.goto(URL);
  const row = page.getByRole('table', { name: 'Devices' }).getByRole('row').filter({ hasText: 'Demo FM (simulated)' });
  await expect(row).toContainText('Nothing: it only receives sounds');
  await row.getByRole('link', { name: 'Open Demo FM (simulated)' }).click();
  await expect(page.getByRole('heading', { name: 'Nothing is read back from this device' })).toBeVisible();

  // A damaged bank is refused before anything is sent.
  const bad = bank();
  bad[4102] = 0x30;
  await page.locator('#syx').setInputFiles({ name: 'bad.syx', mimeType: 'application/octet-stream', buffer: Buffer.from(bad) });
  await expect(page.getByRole('heading', { name: 'This file can’t be sent' })).toBeVisible();
  await expect(page.getByText('bad.syx: This DX7 bank has a wrong checksum, so it is damaged.')).toBeVisible();

  await page.locator('#syx').setInputFiles({ name: 'bank.syx', mimeType: 'application/octet-stream', buffer: Buffer.from(bank()) });
  await expect(page.getByRole('heading', { name: 'A bank of 32 sounds, checked' })).toBeFocused();
  const names = page.getByRole('list', { name: 'sounds in the file' }).getByRole('listitem');
  await expect(names).toHaveCount(32);
  await expect(names.nth(2)).toHaveText('E.PIANO 1');
  const send = page.getByRole('button', { name: 'Send the bank to the Demo FM' });
  await expect(page.getByText('The copy sent to the Demo FM carries the MIDI channel picked above, in its third byte. The file kept in the library stays exactly as it came in.')).toBeVisible();
  await expect(send).toBeDisabled();
  await page.getByRole('checkbox', { name: /recipe has not been checked on hardware/ }).check();
  await send.click();

  await expect(page.getByRole('heading', { name: 'Sent the bank of 32 sounds' })).toBeFocused();
  await expect(page.locator('.result')).toContainText('Nothing is read back from a receive-only device');
  await expect(page.locator('.result')).toContainText('Kept in the library on this computer.');
  const received = await page.evaluate(() => (window as unknown as Hooks).miditools.demoFmReceived());
  expect(received).toEqual([bank()]);
  await expect(page.getByRole('heading', { name: 'Sent before, kept in the library' })).toBeVisible();

  // Sent again from the library: the file as it came in, byte for byte, the unused bits included.
  await page.getByRole('button', { name: /^Send again: / }).click();
  await expect(page.getByRole('heading', { name: 'A bank of 32 sounds, checked' })).toBeFocused();
  await page.getByRole('checkbox', { name: /recipe has not been checked on hardware/ }).check();
  await page.getByRole('button', { name: 'Send the bank to the Demo FM' }).click();
  await expect(page.getByRole('heading', { name: 'Sent the bank of 32 sounds' })).toBeFocused();
  expect(await page.evaluate(() => (window as unknown as Hooks).miditools.demoFmReceived())).toEqual([bank(), bank()]);

  await nav(page, 'Library');
  await expect(page.getByRole('table', { name: 'Backups of Miditools Demo FM' })).toContainText('32 sounds');
});

test('a running send can’t be left either; Stop says what was sent', async ({ page }) => {
  await page.goto(URL);
  await page.getByRole('link', { name: 'Open Demo FM (simulated)' }).click();
  const sendBank = async () => {
    await page.getByRole('checkbox', { name: /recipe has not been checked on hardware/ }).check();
    await page.getByRole('button', { name: 'Send the bank to the Demo FM' }).click();
  };
  await page.locator('#syx').setInputFiles({ name: 'bank.syx', mimeType: 'application/octet-stream', buffer: Buffer.from(bank()) });
  await sendBank();
  await expect(page.getByRole('heading', { name: 'Sent the bank of 32 sounds' })).toBeFocused();
  // The next message waits out a pace far longer than the test: the send is held before it goes out.
  await page.evaluate(() => (window as unknown as Hooks).miditools.demoFmPaceMs(1_000_000_000));
  await page.getByRole('button', { name: /^Send again: / }).click();
  await sendBank();
  await expect(page.locator('.progress')).toContainText('Sending to the Demo FM…');

  // Disabled, the link has no address, so it is found by its text, not as a link.
  const library = page.getByRole('navigation', { name: 'Librarian pages' }).getByText('Library', { exact: true });
  await expect(library).toHaveAttribute('aria-disabled', 'true');
  await library.click({ force: true });
  await expect(page.locator('#status-message')).toHaveText('Sending is running: stop it first.');
  const here = await page.evaluate(() => location.hash);
  await page.evaluate(() => (location.hash = '#/library'));
  await expect.poll(() => page.evaluate(() => location.hash)).toBe(here);
  await expect(page.getByRole('heading', { level: 2, name: 'Demo FM (simulated)' })).toBeVisible();

  await page.getByRole('button', { name: 'Stop' }).click();
  await expect(page.getByRole('heading', { name: 'Sending stopped' })).toBeFocused();
  await expect(page.locator('.result')).toContainText('Nothing was sent.');
  expect(await page.evaluate(() => (window as unknown as Hooks).miditools.demoFmReceived())).toHaveLength(1);
  await expect(library).not.toHaveAttribute('aria-disabled', 'true');
});

test('Esc stops a running restore, as Stop does', async ({ page }) => {
  await openDemo(page);
  await backUpEverything(page);
  await page.evaluate(() => {
    const m = (window as unknown as Hooks).miditools;
    m.demoEdit(0, 2, 'Night Pad');
    m.demoEdit(0, 3, 'Night Keys');
  });
  await page.getByRole('button', { name: 'Restore…' }).click();
  await page.getByRole('region', { name: 'Restore from a backup' }).getByRole('link').first().click();
  await page.getByRole('button', { name: 'Check what will change' }).click();
  await expect(page.getByRole('table', { name: 'Slots that will change' }).getByRole('row')).toHaveCount(3);
  for (const box of await page.locator('.confirm-extra input').all()) await box.check();
  await page.evaluate(() => (window as unknown as Hooks).miditools.demoHoldAfter(1));
  await page.getByRole('button', { name: 'Restore 2 programs' }).click();
  await expect(page.locator('.progress')).toContainText('Reading back program A04 · 2 of 2');
  await expect(page.getByRole('button', { name: 'Stop' })).toHaveAttribute('title', 'Stop (Esc)');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('heading', { name: 'Restore stopped' })).toBeFocused();
  await expect(page.locator('.result')).toContainText('Written and verified: program A03.');
});

test('Ctrl+O during a running restore is taken on every page: no browser dialog, the page says to stop first', async ({ page }) => {
  await openDemo(page);
  await backUpEverything(page);
  await page.evaluate(() => {
    const m = (window as unknown as Hooks).miditools;
    m.demoEdit(0, 2, 'Night Pad');
    m.demoEdit(0, 3, 'Night Keys');
  });
  await page.getByRole('button', { name: 'Restore…' }).click();
  await page.getByRole('region', { name: 'Restore from a backup' }).getByRole('link').first().click();
  await page.getByRole('button', { name: 'Check what will change' }).click();
  await expect(page.getByRole('table', { name: 'Slots that will change' }).getByRole('row')).toHaveCount(3);
  for (const box of await page.locator('.confirm-extra input').all()) await box.check();
  await page.evaluate(() => (window as unknown as Hooks).miditools.demoHoldAfter(1));
  await page.getByRole('button', { name: 'Restore 2 programs' }).click();
  await expect(page.locator('.progress')).toContainText('Reading back program A04 · 2 of 2');
  const hash = await page.evaluate(() => location.hash);
  // Dispatched, so the browser's own Open can't run in the test either way: what counts is whether the page took it.
  const taken = await page.evaluate(() => {
    const e = new KeyboardEvent('keydown', { key: 'o', code: 'KeyO', ctrlKey: true, bubbles: true, cancelable: true });
    document.body.dispatchEvent(e);
    return e.defaultPrevented;
  });
  expect(taken).toBe(true);
  await expect(page.locator('#status-message')).toHaveText('A restore is running: stop it first.');
  expect(await page.evaluate(() => location.hash)).toBe(hash);
  await expect(page.getByRole('dialog', { name: 'Open' })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('heading', { name: 'Restore stopped' })).toBeFocused();
});

test('Esc stops a running send, as Stop does', async ({ page }) => {
  await page.goto(URL);
  await page.getByRole('link', { name: 'Open Demo FM (simulated)' }).click();
  const sendBank = async () => {
    await page.getByRole('checkbox', { name: /recipe has not been checked on hardware/ }).check();
    await page.getByRole('button', { name: 'Send the bank to the Demo FM' }).click();
  };
  await page.locator('#syx').setInputFiles({ name: 'bank.syx', mimeType: 'application/octet-stream', buffer: Buffer.from(bank()) });
  await sendBank();
  await expect(page.getByRole('heading', { name: 'Sent the bank of 32 sounds' })).toBeFocused();
  // The port paces from its last message: the next send waits out a pace far longer than the test.
  await page.evaluate(() => (window as unknown as Hooks).miditools.demoFmPaceMs(1_000_000_000));
  await page.getByRole('button', { name: /^Send again: / }).click();
  await sendBank();
  await expect(page.locator('.progress')).toContainText('Sending to the Demo FM…');
  await expect(page.getByRole('button', { name: 'Stop' })).toHaveAttribute('title', 'Stop (Esc)');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('heading', { name: 'Sending stopped' })).toBeFocused();
  await expect(page.locator('.result')).toContainText('Nothing was sent.');
});
