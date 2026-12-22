import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { parseMidi } from 'midi-file';
import { smf, type N } from '../tests/fixtures/build';

/** 8 bars at 100 BPM in C major: I–vi–IV–V as held chords, a root bass on every beat, a hi-hat on 8ths. */
function progression(): Uint8Array {
  const n: N[] = [];
  const chords = [
    [60, 64, 67],
    [57, 60, 64],
    [53, 57, 60],
    [55, 59, 62],
  ];
  for (let bar = 0; bar < 8; bar++) {
    const b = bar * 1920;
    const c = chords[bar % 4];
    for (const p of c) n.push({ ch: 1, p, on: b, len: 1800, v: 80 });
    for (let beat = 0; beat < 4; beat++) n.push({ ch: 0, p: c[0] - 24, on: b + beat * 480, len: 400, v: 96 });
    for (let i = 0; i < 8; i++) n.push({ ch: 9, p: 42, on: b + i * 240, len: 60, v: i % 2 ? 70 : 100 });
  }
  return smf(n, { bpm: 100 });
}

const readout = (page: Page, card: string) => page.locator(`#card-${card} .big`);
/** The background colour a token computes to on this page, to compare a control's look with without hard-coding it. */
const tokenBackground = (page: Page, token: string) =>
  page.evaluate((t) => {
    const probe = document.createElement('div');
    probe.style.background = `var(${t})`;
    document.body.append(probe);
    const c = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return c;
  }, token);

test('the demo input shows tempo from clock, a key and chords', async ({ page }) => {
  await page.goto('/analyzer/');
  await expect(page).toHaveTitle('Analyzer · Miditools');
  // One recording is a take (ui-conventions §7.3), on screen as in the Window segment.
  const windowSeg = page.getByRole('group', { name: 'Analysis window' });
  await expect(windowSeg.getByRole('button', { name: 'Take' })).toHaveAttribute('title', 'Analyse the whole take');
  // The pressed segment's look comes from the shared base CSS (@miditools/ui/base.css): the --line fill.
  const pressedWindow = windowSeg.locator('button[aria-pressed="true"]');
  await expect(pressedWindow).toHaveCount(1);
  await expect(pressedWindow).toHaveCSS('background-color', await tokenBackground(page, '--line'));
  // The demo input is always offered, with or without Web MIDI, so no hardware or permission is involved.
  await tickInput(page, 'Demo sequencer (simulated)');
  const record = page.getByRole('button', { name: 'Record' });
  await expect(record).toHaveAttribute('aria-pressed', 'false');
  await record.click();
  // Recording is pressed, and the base CSS fills a pressed Record button with the accent.
  await expect(record).toHaveAttribute('aria-pressed', 'true');
  await expect(record).toHaveCSS('background-color', await tokenBackground(page, '--accent'));
  await expect(readout(page, 'tempo')).toHaveText(/^11[12]\.\d BPM$/, { timeout: 15_000 });
  await expect(page.locator('#card-tempo')).toContainText('from MIDI clock');
  await expect(page.locator('.clock')).toHaveText(/Clock · Demo/);
  await expect(page.getByLabel('Position (bar:beat)')).toHaveText(/^([2-9]|\d{2,}):[1-4]$/, { timeout: 15_000 });
  await expect(readout(page, 'key')).not.toHaveText('–', { timeout: 15_000 });
  await expect(readout(page, 'chord')).not.toHaveText('–', { timeout: 15_000 });
  // Tempo accuracy needs the tempo set on the device; the demo clock runs at 112 BPM.
  const accuracy = page.locator('#card-tempo .accuracy');
  await expect(accuracy).toHaveText(/Enter the tempo set on the device/);
  const deviceBpm = page.getByLabel('Tempo set on the device (BPM)');
  await deviceBpm.fill('112');
  await deviceBpm.press('Enter');
  await expect(accuracy).toHaveText(/^Accuracy .+ · [+-]?\d+ ppm$/, { timeout: 15_000 });
  // Escape leaves the field, so the shared keys work again.
  await deviceBpm.press('Escape');
  await expect(deviceBpm).not.toBeFocused();
  await expect(deviceBpm).toHaveValue('112');
  // M drops a marker at the current bar.
  await page.keyboard.press('m');
  await expect(page.getByRole('button', { name: 'Drop marker' })).toHaveText('Marker · 1');
  await page.getByRole('button', { name: 'Stop' }).click();
  await expect(page.locator('#status-message')).toContainText('Stopped.');
  await expect(readout(page, 'tempo')).toHaveText(/^11[12]\.\d BPM$/);
});

test('opens a MIDI file, shows the whole-file result, and plays it through the analysis', async ({ page }) => {
  await page.goto('/analyzer/');
  await page.locator('input[type=file]').setInputFiles({ name: 'progression.mid', mimeType: 'audio/midi', buffer: Buffer.from(progression()) });
  await expect(page.locator('#status-message')).toContainText('Opened progression.mid');
  // Instant whole-session result, no playback needed.
  await expect(readout(page, 'tempo')).toHaveText(/^(99\.\d|100\.\d) BPM$/);
  await expect(readout(page, 'key')).toHaveText(/C major/);
  await expect(readout(page, 'chord')).not.toHaveText('–');
  // Play replays it at playback speed through the same engine; the position advances.
  const play = page.getByRole('button', { name: 'Play' });
  await expect(play).toHaveAttribute('aria-pressed', 'false');
  await play.click();
  await expect(play).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByLabel('Position (bar:beat)')).toHaveText(/^([2-9]|\d{2,}):[1-4]$/, { timeout: 15_000 });
  // Home plays the file again from its start (ui-conventions §5.1).
  await page.keyboard.press('Home');
  await expect(page.locator('#status-message')).toContainText('Back to the start of progression.mid.');
  await expect(page.getByLabel('Position (bar:beat)')).toHaveText(/^(–:–|1:[1-4])$/);
  await expect(page.getByRole('button', { name: 'Stop' })).toBeEnabled();
  await page.keyboard.press(' ');
  await expect(page.locator('#status-message')).toContainText('Stopped.');
  await expect(play).toHaveAttribute('aria-pressed', 'false');
});

test('the piano roll and the circle draw their labels at --fs-label', async ({ page }) => {
  // Record the font of every text the roll canvas draws.
  await page.addInitScript(() => {
    const fonts: string[] = [];
    (window as unknown as { rollFonts: string[] }).rollFonts = fonts;
    const fill = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function (this: CanvasRenderingContext2D, ...a: Parameters<typeof fill>) {
      if (this.canvas.id === 'roll') fonts.push(this.font);
      return fill.apply(this, a);
    };
  });
  await page.goto('/analyzer/');
  // A label size other than the default shows the token is read, not a number that happens to match.
  await page.evaluate(() => {
    document.documentElement.style.setProperty('--fs-label', '15px');
    // Only what is drawn from now on counts; the first draw at load used the default.
    (window as unknown as { rollFonts: string[] }).rollFonts.length = 0;
  });
  await page.locator('input[type=file]').setInputFiles({ name: 'progression.mid', mimeType: 'audio/midi', buffer: Buffer.from(progression()) });
  await expect(page.locator('#status-message')).toContainText('Opened progression.mid');
  await expect.poll(() => page.evaluate(() => (window as unknown as { rollFonts: string[] }).rollFonts.length)).toBeGreaterThan(0);
  const sizes = await page.evaluate(() => [...new Set((window as unknown as { rollFonts: string[] }).rollFonts.map((f) => f.match(/(\d+(?:\.\d+)?)px/)?.[1]))]);
  expect(sizes).toEqual(['15']);
  const circle = page.locator('#card-notes .circle .lbl').first();
  await expect(circle).toHaveCSS('font-size', '15px');
});

test('a fresh page offers no Reopen last take', async ({ page }) => {
  await page.goto('/analyzer/');
  await page.getByRole('button', { name: 'Open…', exact: true }).click();
  const panel = page.getByRole('dialog', { name: 'Open' });
  await expect(panel).toBeVisible();
  // Nothing was kept in this browser, so the item is left out, not just inert.
  await expect(panel.getByRole('button', { name: 'Reopen last take' })).toHaveCount(0);
});

// ui-conventions §2.3 group 7, §3.5 and §8.2 #4, #6: a file dropped anywhere opens, one without the extension is
// refused; Open… lists the file dialog, the shelf and Reopen last take in that order; Export's items that can't run
// are disabled with their reason; ⚙ opens the settings.
test('group 7: a dropped file opens, Open… in §3.5 order, Export says why, ⚙ opens the settings', async ({ page }) => {
  type Hook = { miditools: { drop: { test: { active(): boolean } } } };
  await page.goto('/analyzer/');
  const status = page.locator('#status-message');
  // `on`: where the file is let go; the whole page takes it (§3.5), not only the main area.
  const drag = (type: string, name: string, bytes: number[] = [...progression()], on = '#main') =>
    page.evaluate(([type, name, bytes, on]) => {
      const dt = new DataTransfer();
      dt.items.add(new File([new Uint8Array(bytes as number[])], name as string));
      document.querySelector(on as string)!.dispatchEvent(new DragEvent(type as string, { dataTransfer: dt, bubbles: true, cancelable: true }));
    }, [type, name, bytes, on] as const);
  const dropActive = () => page.evaluate(() => (window as unknown as Hook).miditools.drop.test.active());

  // Export before anything is recorded: the items that can't run are disabled and say why; Dashboard as PNG can run.
  const exportBtn = page.getByRole('button', { name: 'Export', exact: true });
  await exportBtn.click();
  const menu = page.getByRole('menu', { name: 'Export' });
  for (const item of ['Take as project (.mtproj)', 'Take as MIDI file', 'Event log as CSV (midicsv)', 'Put take on shelf']) {
    await expect(menu.getByRole('menuitem', { name: item, exact: true })).toHaveAttribute('aria-disabled', 'true');
    await expect(menu.getByRole('menuitem', { name: item, exact: true })).toHaveAttribute('title', 'Nothing recorded yet: record, or open a file.');
  }
  await expect(menu.getByRole('menuitem', { name: 'Markers as JSON' })).toHaveAttribute('title', 'No markers yet: press M while it plays.');
  await expect(menu.getByRole('menuitem', { name: 'Dashboard as PNG' })).not.toHaveAttribute('aria-disabled', 'true');
  // A disabled item does nothing when pressed: the menu stays and nothing is saved.
  await menu.getByRole('menuitem', { name: 'Take as MIDI file' }).dispatchEvent('click');
  await expect(menu).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();

  // A file without the extension is refused with a message naming the types; the drop outline goes.
  await drag('dragenter', 'progression.mid');
  expect(await dropActive()).toBe(true);
  await drag('drop', 'progression');
  expect(await dropActive()).toBe(false);
  await expect(status).toHaveAttribute('data-error', /.*/);
  await expect(status).toContainText('.mid');
  await expect(status).toContainText('.mtproj');
  await expect(page.getByRole('region', { name: 'Play something, see what it is.' })).toBeVisible();

  // A .mid dropped anywhere on the page opens: here on the app bar, outside the main area.
  await drag('dragenter', 'progression.mid', undefined, 'header.mt-shell-appbar');
  await drag('drop', 'progression.mid', undefined, 'header.mt-shell-appbar');
  await expect(status).toContainText('Opened progression.mid');
  await expect(status).not.toHaveAttribute('data-error');
  await expect(readout(page, 'key')).not.toHaveText('–');

  // A dropped project opens too, and is kept in this browser, so Open… offers it.
  const [dl] = await Promise.all([page.waitForEvent('download'), (await exportItem(page, 'Take as project (.mtproj)')).click()]);
  const project = readFileSync((await dl.path())!);
  await drag('drop', 'take.mtproj', [...project]);
  await expect(status).toContainText('Opened take.mtproj');
  await page.getByRole('button', { name: 'Open…', exact: true }).click();
  const open = page.getByRole('dialog', { name: 'Open' });
  await expect(open.getByRole('button', { name: 'Reopen last take' })).toBeVisible();
  // In §3.5's order: the file dialog, From the shelf, Reopen last take.
  const order = await open.evaluate((d) => [...d.querySelectorAll('button, h2')].map((e) => e.textContent ?? ''));
  const shelfAt = order.indexOf('From the shelf');
  const reopenAt = order.indexOf('Reopen last take');
  expect(shelfAt).toBeGreaterThan(0);
  expect(reopenAt).toBeGreaterThan(shelfAt);
  // The first is the file dialog.
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), open.getByRole('button', { name: order[0], exact: true }).click()]);
  await expect(open).toBeHidden();
  await chooser.setFiles({ name: 'again.mid', mimeType: 'audio/midi', buffer: Buffer.from(progression()) });
  await expect(status).toContainText('Opened again.mid');
  // Reopen last take brings the kept take back.
  await page.getByRole('button', { name: 'Open…', exact: true }).click();
  await open.getByRole('button', { name: 'Reopen last take' }).click();
  await expect(open).toBeHidden();
  await expect(status).toContainText('Opened the last take');

  // ⚙ opens the settings, with what the Analyzer keeps in this browser.
  const gear = page.getByRole('button', { name: 'Settings' });
  await gear.click();
  const settings = page.getByRole('dialog', { name: 'Analyzer settings' });
  await expect(settings).toBeVisible();
  await expect(settings.getByRole('region', { name: 'Stored data' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(settings).toBeHidden();
  await expect(gear).toBeFocused();
});

/** Opens the Export menu and finds one of its items. */
async function exportItem(page: Page, name: string) {
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  return page.getByRole('menu', { name: 'Export' }).getByRole('menuitem', { name, exact: true });
}

const card = (page: Page, id: string) => page.locator(`#card-${id}`);
const place = (page: Page, id: string) =>
  card(page, id).evaluate((el) => [el.dataset.x, el.dataset.y, el.dataset.w, el.dataset.h].map(Number));

test.describe('dashboard', () => {
  test('remove a card and add it back from the library', async ({ page }) => {
    await page.goto('/analyzer/');
    const library = page.getByRole('complementary', { name: 'Card library' });
    await page.getByRole('button', { name: 'Remove Which notes?' }).click();
    await expect(card(page, 'notes')).toHaveCount(0);
    await expect(page.locator('#dash-live')).toHaveText(/Which notes\? removed/);
    const add = library.getByRole('button', { name: 'Add Which notes?' });
    await expect(add).toBeVisible();
    await add.click();
    await expect(card(page, 'notes')).toBeVisible();
    await expect(card(page, 'notes')).toBeFocused();
    await expect(add).toHaveCount(0);
  });

  test('drag a card in from the library onto the grid', async ({ page }) => {
    await page.goto('/analyzer/');
    await page.getByRole('button', { name: 'Remove Tempo' }).click();
    const item = page.getByRole('button', { name: 'Add Tempo' });
    const target = await card(page, 'key').boundingBox();
    await item.hover();
    await page.mouse.down();
    await page.mouse.move(target!.x + 10, target!.y + 10, { steps: 8 });
    await page.mouse.up();
    await expect(card(page, 'tempo')).toBeVisible();
    expect((await place(page, 'tempo')).slice(0, 2)).toEqual([4, 0]);
  });

  test('move and resize a card with the keyboard; the layout is kept after a reload', async ({ page }) => {
    await page.goto('/analyzer/');
    await card(page, 'tempo').focus();
    await page.keyboard.press('ArrowRight');
    await expect(page.locator('#dash-live')).toHaveText('Tempo moved to column 2, row 1.');
    await page.keyboard.press('Shift+ArrowLeft');
    await expect(page.locator('#dash-live')).toHaveText('Tempo resized to 3 columns by 4 rows.');
    expect(await place(page, 'tempo')).toEqual([1, 0, 3, 4]);
    await expect(card(page, 'tempo')).toBeFocused();
    // The shared keys still work while a card has focus: R opens the MIDI popover for an input, and the card stays put.
    await page.keyboard.press('r');
    await expect(page.getByRole('dialog', { name: 'MIDI devices' })).toBeVisible();
    await page.keyboard.press('Escape');
    expect(await place(page, 'tempo')).toEqual([1, 0, 3, 4]);
    await card(page, 'chord').getByRole('button', { name: 'Numerals' }).click();
    await page.getByRole('button', { name: 'Remove Which notes?' }).click();
    // Reload once every change is written, as a user's next visit would find it.
    await expect(page.locator('html')).toHaveAttribute('data-dashboard-saved', 'yes');
    await page.reload();
    await expect(card(page, 'tempo')).toBeVisible();
    expect(await place(page, 'tempo')).toEqual([1, 0, 3, 4]);
    await expect(card(page, 'notes')).toHaveCount(0);
    await expect(card(page, 'chord').getByRole('button', { name: 'Numerals' })).toHaveAttribute('aria-pressed', 'true');
  });

  test('Settings shows the stored dashboard; deleting it brings back the default layout', async ({ page }) => {
    await page.goto('/analyzer/');
    await page.getByRole('button', { name: 'Remove Which notes?' }).click();
    await expect(page.locator('html')).toHaveAttribute('data-dashboard-saved', 'yes');
    const open = page.getByRole('button', { name: 'Settings' });
    await open.click();
    const stored = page.getByRole('dialog', { name: 'Analyzer settings' }).getByRole('region', { name: 'Stored data' });
    await expect(stored.getByRole('heading', { name: 'Saved in this browser' })).toBeVisible();
    const row = stored.locator('.mt-storage-row[data-ns="analyzer"]');
    await expect(row).toContainText('Analyzer');
    await row.getByRole('button', { name: /^Delete your .*…$/ }).click();
    await stored.getByRole('button', { name: /^Delete your .* now$/ }).click();
    await expect(card(page, 'notes')).toBeVisible();
    await expect(row.getByRole('button', { name: /^Delete your .*…$/ })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog', { name: 'Analyzer settings' })).toBeHidden();
    await expect(open).toBeFocused();
    await page.reload();
    await expect(card(page, 'notes')).toBeVisible();
  });

  test('pick the Harmony layout, save it under a name and open it again', async ({ page }) => {
    await page.goto('/analyzer/');
    await page.getByRole('button', { name: 'Harmony' }).click();
    await expect(page.locator('#dashboard .card')).toHaveCount(4);
    for (const id of ['key', 'chord', 'notes', 'progression']) await expect(card(page, id)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Add Tempo' })).toBeVisible();
    await page.getByLabel('Layout name').fill('Keys only');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await page.getByRole('button', { name: 'Reset ★' }).click();
    await expect(page.locator('#dashboard .card')).toHaveCount(7);
    await page.getByLabel('Saved layouts').selectOption('Keys only');
    await page.getByRole('button', { name: 'Open', exact: true }).click();
    await expect(page.locator('#dashboard .card')).toHaveCount(4);
  });

  test('drag a header to move and the corner to resize', async ({ page }) => {
    await page.goto('/analyzer/');
    const head = card(page, 'tempo').locator('h2');
    const tempo = await card(page, 'tempo').boundingBox();
    const key = await card(page, 'key').boundingBox();
    const hb = await head.boundingBox();
    // Grab the header beside the title and drag it one card width to the right.
    const [x, y] = [hb!.x + hb!.width + 6, hb!.y + hb!.height / 2];
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + key!.x - tempo!.x, y, { steps: 10 });
    await page.mouse.up();
    expect((await place(page, 'tempo')).slice(0, 2)).toEqual([4, 0]);
    // The start card above the dashboard can push the corner below the roll: bring it into view first.
    await card(page, 'tempo').locator('.card-resize').scrollIntoViewIfNeeded();
    const grip = await card(page, 'tempo').locator('.card-resize').boundingBox();
    await page.mouse.move(grip!.x + 8, grip!.y + 8);
    await page.mouse.down();
    await page.mouse.move(grip!.x + 8 - 200, grip!.y + 8, { steps: 10 });
    await page.mouse.up();
    expect((await place(page, 'tempo'))[2]).toBe(3);
  });
});

test('only Use MIDI devices asks for MIDI permission; opening the MIDI popover and the demo never do', async ({ page }) => {
  // Headless Chromium answers the permission prompt with a refusal, so any ask shows as "refused".
  await page.goto('/analyzer/');
  const chip = page.getByRole('button', { name: /^MIDI: / });
  const pop = page.getByRole('dialog', { name: 'MIDI devices' });
  await chip.click();
  // Ticking from the keyboard: focus stays on the same checkbox.
  const demo = pop.getByLabel('Demo sequencer (simulated)');
  // Its accessible name is the port's name, from the label around it (not its value, demo).
  await expect(pop.getByRole('checkbox', { name: 'Demo sequencer (simulated)', exact: true })).toHaveCount(1);
  await demo.focus();
  await page.keyboard.press('Space');
  await expect(demo).toBeChecked();
  await expect(demo).toBeFocused();
  await expect(chip).toHaveAccessibleName('MIDI: Demo sequencer');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Record' }).click();
  await expect(page.getByLabel('Position (bar:beat)')).toHaveText(/^\d+:[1-4]$/, { timeout: 15_000 });
  await chip.click();
  await expect(pop.getByRole('button', { name: 'Use MIDI devices' })).toBeVisible();
  await expect(pop).not.toContainText('refused');
  await expect(page.locator('#notice')).not.toContainText('refused');

  // From the keyboard: focus stays on the popover's button while it changes to Asking… and Ask again.
  await pop.getByRole('button', { name: 'Use MIDI devices' }).focus();
  await page.keyboard.press('Enter');
  await expect(pop).toContainText('MIDI access was refused');
  await expect(pop.getByRole('button', { name: 'Ask again' })).toBeFocused();
  await expect(chip).toHaveAccessibleName('MIDI: MIDI refused');
  // The take had its input, so the refusal is the chip's alone: no notice (ui-conventions §3.7). Never the browser's
  // own error text.
  await expect(page.locator('#notice')).not.toContainText('refused');
  await expect(pop).not.toContainText('NotAllowedError');
  await expect(pop.getByRole('button', { name: 'Ask again' })).toBeEnabled();
  // The demo kept running throughout.
  await expect(demo).toBeChecked();
  await expect(page.getByRole('button', { name: 'Record' })).toHaveAttribute('aria-pressed', 'true');
});

test('R with no input opens the MIDI popover; the demo ticked there is the one input; Use your own device opens it', async ({ page }) => {
  await page.goto('/analyzer/');
  const chip = page.getByRole('button', { name: /^MIDI: / });
  const pop = page.getByRole('dialog', { name: 'MIDI devices' });
  const record = page.getByRole('button', { name: 'Record' });
  const card = page.getByRole('region', { name: 'Play something, see what it is.' });
  await expect(chip).toHaveAccessibleName('MIDI: No MIDI device');
  // The tool bar has no inputs list of its own.
  await expect(page.locator('summary', { hasText: 'Inputs' })).toHaveCount(0);

  // The start card's third way in opens the popover.
  await card.getByRole('button', { name: 'Use your own device' }).click();
  await expect(pop).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(pop).toBeHidden();

  // R with no input: the popover opens, nothing records, and nothing was asked (Use MIDI devices is still offered).
  await page.keyboard.press('r');
  await expect(pop).toBeVisible();
  await expect(record).toHaveAttribute('aria-pressed', 'false');
  await expect(pop.getByRole('button', { name: 'Use MIDI devices' })).toBeVisible();

  // Ticking the demo there: the chip reads one input, and the status bar names it.
  await pop.getByLabel('Demo sequencer (simulated)').check();
  await expect(chip).toHaveAccessibleName('MIDI: Demo sequencer');
  await expect(page.locator('#status')).toContainText('Input: Demo sequencer (simulated)');
  await pop.getByLabel('Demo sequencer (simulated)').uncheck();
  await expect(chip).toHaveAccessibleName('MIDI: No MIDI device');
  await page.keyboard.press('Escape');

  // R again with no input, then refused while the take waited: now it is a notice with Ask again.
  await page.keyboard.press('r');
  await pop.getByRole('button', { name: 'Use MIDI devices' }).click();
  await expect(chip).toHaveAccessibleName('MIDI: MIDI refused');
  const notice = page.locator('#notice .mt-notice');
  await expect(notice).toHaveAttribute('data-notice-id', 'midi-refused');
  await expect(notice.getByRole('button', { name: 'Ask again' })).toBeVisible();
});

test('a fresh page shows the start card; it goes once something plays or a file opens', async ({ page }) => {
  await page.goto('/analyzer/');
  const card = page.getByRole('region', { name: 'Play something, see what it is.' });
  await expect(card).toBeVisible();
  await expect(card.getByRole('button', { name: 'Try the demo sequencer' })).toHaveClass(/primary/);
  await expect(card.getByRole('button', { name: 'Open a MIDI file…' })).toBeVisible();
  await expect(card.locator('ol > li')).toHaveText([
    'Tick your keyboard or sequencer under Inputs in MIDI at the top right.',
    'Press Record (R) and play: tempo, key and chords show as you go.',
  ]);
  await expect(card.getByText('You can also drop a .mid file anywhere on this page.', { exact: true })).toBeVisible();
  // The start card is the only state shown: no notice with it.
  await expect(page.locator('#notice .mt-notice')).toHaveCount(0);

  // Use your own device opens the MIDI popover.
  await card.getByRole('button', { name: 'Use your own device' }).click();
  await expect(page.getByRole('dialog', { name: 'MIDI devices' })).toBeVisible();
  await page.keyboard.press('Escape');

  // Open a MIDI file… opens the file dialog itself, without the Open… menu; the opened file takes the card's place.
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), card.getByRole('button', { name: 'Open a MIDI file…' }).click()]);
  await expect(page.getByRole('dialog', { name: 'Open' })).toBeHidden();
  await chooser.setFiles({ name: 'progression.mid', mimeType: 'audio/midi', buffer: Buffer.from(progression()) });
  await expect(page.locator('#status-message')).toContainText('Opened progression.mid');
  await expect(card).toHaveCount(0);
  await expect(readout(page, 'key')).not.toHaveText('–');
});

test('the start card\'s Try the demo sequencer records the demo, and the card goes', async ({ page }) => {
  await page.goto('/analyzer/');
  const card = page.getByRole('region', { name: 'Play something, see what it is.' });
  await card.getByRole('button', { name: 'Try the demo sequencer' }).click();
  await expect(page.getByRole('button', { name: 'Record' })).toHaveAttribute('aria-pressed', 'true');
  await expect(card).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^MIDI: / })).toHaveAccessibleName('MIDI: Demo sequencer');
});

/** Ticks (or unticks) an input in the MIDI chip's popover, as the user would, and closes the popover. */
async function tickInput(page: Page, label: string, on = true) {
  const pop = page.getByRole('dialog', { name: 'MIDI devices' });
  await page.getByRole('button', { name: /^MIDI: / }).click();
  await pop.getByLabel(label).setChecked(on);
  await page.keyboard.press('Escape');
  await expect(pop).toBeHidden();
}

/** Start the demo sequencer through the MIDI popover and record it. */
async function recordDemo(page: Page) {
  await tickInput(page, 'Demo sequencer (simulated)');
  await page.getByRole('button', { name: 'Record' }).click();
}

test.describe('cards beyond the ★ layout', () => {
  test('add the new cards from the library; they show the demo', async ({ page }) => {
    await page.goto('/analyzer/');
    const library = page.getByRole('complementary', { name: 'Card library' });
    for (const title of ['Chord progression', 'Velocity', 'Describe it', 'MIDI activity']) await library.getByRole('button', { name: `Add ${title}` }).click();
    await recordDemo(page);
    await expect(card(page, 'activity').locator('.light.on.notes').first()).toBeVisible();
    await expect(card(page, 'activity')).toContainText('messages per second');
    await expect(card(page, 'velocity').locator('.vrow')).toHaveCount(4, { timeout: 15_000 }); // drums, bass, chords, lead
    await expect(card(page, 'progression').locator('.prog-chord').first()).toBeVisible({ timeout: 15_000 });
    await expect(card(page, 'describe').locator('p.line')).toContainText('BPM from MIDI clock', { timeout: 15_000 });
    // Detailed lists every part, the held-back ones with their reason.
    await card(page, 'describe').getByRole('button', { name: 'Detailed' }).click();
    await expect(card(page, 'describe').locator('tbody tr')).toHaveCount(11);
    await expect(card(page, 'describe').getByRole('rowheader', { name: 'Kick pattern' })).toBeVisible();
    // Hovering a chord on the timeline lights its bar in the roll; it does not move or break the card.
    await card(page, 'progression').locator('.prog-chord').first().hover();
    await expect(card(page, 'progression').locator('.prog-chord').first()).toBeVisible();
    await page.getByRole('button', { name: 'Stop' }).click();
  });

  test('M drops a marker with a note; open it from the Markers card and go back to live', async ({ page }) => {
    await page.goto('/analyzer/');
    await page.getByRole('complementary', { name: 'Card library' }).getByRole('button', { name: 'Add Markers' }).click();
    await expect(card(page, 'markers')).toContainText('Press M');
    await recordDemo(page);
    await expect(page.getByLabel('Position (bar:beat)')).toHaveText(/^([2-9]|\d{2,}):[1-4]$/, { timeout: 15_000 });
    await page.keyboard.press('m');
    await expect(page.getByRole('button', { name: 'Drop marker' })).toHaveText('Marker · 1');
    // The note field waits without focus: the shared keys keep working until it is clicked.
    const note = page.getByLabel(/^Note for Marker 1 · bar \d+/);
    await expect(note).toBeVisible();
    await expect(note).not.toBeFocused();
    await note.click();
    await note.fill('drop');
    await note.press('Enter');
    await expect(note).toBeHidden();
    const pin = card(page, 'markers').locator('.mk-pin');
    await expect(pin).toHaveCount(1);
    const label = (await pin.getAttribute('aria-label'))!;
    expect(label).toMatch(/^Marker 1 · bar \d+, drop$/);
    const bar = label.match(/bar (\d+)/)![1];
    // Keyboard: focus the marker and press Enter.
    await pin.focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('#notice')).toContainText(`Marker 1 · bar ${bar}.`);
    await expect(page.locator('#dashboard')).toHaveClass(/past/);
    await expect(pin).toHaveAttribute('aria-pressed', 'true');
    // The tempo readout is the stored one, still there while the demo keeps playing.
    await expect(readout(page, 'tempo')).toHaveText(/^11[12]\.\d BPM$/);
    await page.getByRole('button', { name: 'Back to live' }).click();
    await expect(page.locator('#dashboard')).not.toHaveClass(/past/);
    await expect(page.locator('#notice')).not.toContainText('Marker 1');
    await expect(page.locator('#status-message')).toContainText('Back to live.');
    // A note typed but not saved is kept when the next marker is dropped.
    await page.keyboard.press('m');
    const note2 = page.getByLabel(/^Note for Marker 2 · bar \d+/);
    await note2.fill('fill');
    await page.getByRole('button', { name: 'Drop marker' }).click();
    await expect(page.getByLabel(/^Note for Marker 3 · bar \d+/)).toHaveValue('');
    await expect(card(page, 'markers').locator('.mk-pin[data-marker="2"]')).toHaveAttribute('aria-label', /^Marker 2 · bar \d+, fill$/);
    await page.getByRole('button', { name: 'Stop' }).click();
  });
});

test('export the demo session as a MIDI file, its event log and the analysis bar by bar', async ({ page }) => {
  await page.goto('/analyzer/');
  const exportBtn = page.getByRole('button', { name: 'Export', exact: true });
  const panel = page.getByRole('menu', { name: 'Export' });
  const midiItem = await exportItem(page, 'Take as MIDI file');
  await expect(midiItem).toHaveAttribute('aria-disabled', 'true');
  await expect(midiItem).toHaveAttribute('title', 'Nothing recorded yet: record, or open a file.');
  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();
  await expect(exportBtn).toBeFocused();

  await recordDemo(page);
  await expect(page.getByLabel('Position (bar:beat)')).toHaveText(/^([3-9]|\d{2,}):[1-4]$/, { timeout: 20_000 });
  await page.getByRole('button', { name: 'Stop' }).click();
  const name = /^analyzer-\d{4}-\d\d-\d\d-\d{4}\./;

  const [mid] = await Promise.all([page.waitForEvent('download'), (await exportItem(page, 'Take as MIDI file')).click()]);
  expect(mid.suggestedFilename()).toMatch(new RegExp(`${name.source}mid$`));
  const file = parseMidi(readFileSync((await mid.path())!));
  expect(file.header.ticksPerBeat).toBe(1920);
  expect(file.tracks[0].some((e) => e.type === 'setTempo')).toBe(true);
  expect(file.tracks.flat().filter((e) => e.type === 'noteOn' && e.velocity > 0).length).toBeGreaterThan(10);

  const [csv] = await Promise.all([page.waitForEvent('download'), (await exportItem(page, 'Event log as CSV (midicsv)')).click()]);
  expect(csv.suggestedFilename()).toMatch(new RegExp(`${name.source}csv$`));
  const log = readFileSync((await csv.path())!, 'utf8').split('\n');
  expect(log[0]).toBe(`0, 0, Header, 1, ${file.tracks.length}, 1920`);
  expect(log.some((l) => / Note_on_c, 9, /.test(l))).toBe(true);

  const [bars] = await Promise.all([page.waitForEvent('download'), (await exportItem(page, 'Bar by bar as JSON')).click()]);
  expect(bars.suggestedFilename()).toMatch(new RegExp(`${name.source}json$`));
  const json = JSON.parse(readFileSync((await bars.path())!, 'utf8'));
  expect(json).toMatchObject({ app: 'miditools', kind: 'analyzer-bars', schemaVersion: 1 });
  expect(json.bars.length).toBeGreaterThanOrEqual(2);
  await expect(page.locator('#status-message')).toContainText(`Saved ${bars.suggestedFilename()}.`);
});

test('Put marker range on shelf… opens the range in the right panel; the range goes on the shelf and opens', async ({ page }) => {
  await page.goto('/analyzer/');
  await recordDemo(page);
  const pos = page.getByLabel('Position (bar:beat)');
  await expect(pos).toHaveText(/^([2-9]|\d{2,}):[1-4]$/, { timeout: 15_000 });
  await page.keyboard.press('m');
  await expect(page.getByRole('button', { name: 'Drop marker' })).toHaveText('Marker · 1');
  // The second marker on a later bar, so the range holds at least a bar of the demo.
  await expect(pos).toHaveText(/^([4-9]|\d{2,}):[1-4]$/, { timeout: 20_000 });
  await page.keyboard.press('m');
  await expect(page.getByRole('button', { name: 'Drop marker' })).toHaveText('Marker · 2');
  await page.getByRole('button', { name: 'Stop' }).click();

  await (await exportItem(page, 'Put marker range on shelf…')).click();
  const range = page.getByRole('region', { name: 'Marker range' });
  await expect(range).toBeVisible();
  await expect(page.getByRole('complementary', { name: 'Marker range' })).toBeVisible();
  // From the first marker to the last, picked by default.
  await expect(range.getByLabel('From marker').locator('option')).toHaveCount(2);
  await expect(range.getByLabel('To marker').locator('option')).toHaveCount(2);
  await expect(range.getByLabel('From marker')).toBeFocused();
  await range.getByLabel('To marker').selectOption({ index: 1 });
  await range.getByRole('button', { name: 'Put on shelf' }).click();
  await expect(page.locator('#status-message')).toContainText(/analyzer-\d{4}-\d\d-\d\d-\d{4}-markers-1-2\.mid/);
  await expect(page.locator('#status-message')).not.toHaveAttribute('data-error');

  // Back returns the card library to the panel.
  await range.getByRole('button', { name: 'Back' }).click();
  await expect(range).toBeHidden();
  await expect(page.getByRole('complementary', { name: 'Card library' })).toBeVisible();

  // The range is on the shelf and opens. Opened with the range view showing: the new take closes the view, whose
  // markers belonged to the old one, and the card library is back.
  await (await exportItem(page, 'Put marker range on shelf…')).click();
  await expect(range).toBeVisible();
  await page.getByRole('button', { name: 'Open…', exact: true }).click();
  await page.getByRole('button', { name: /^Open analyzer-\d{4}-\d\d-\d\d-\d{4}-markers-1-2\.mid$/ }).click();
  await expect(page.locator('#status-message')).toContainText(/Opened analyzer-\d{4}-\d\d-\d\d-\d{4}-markers-1-2\.mid/);
  await expect(range).toBeHidden();
  await expect(page.getByRole('complementary', { name: 'Card library' })).toBeVisible();
});

test('put the demo session on the shelf, open it from there, and save the dashboard as a PNG', async ({ page }) => {
  await page.goto('/analyzer/');
  await recordDemo(page);
  await expect(page.getByLabel('Position (bar:beat)')).toHaveText(/^([3-9]|\d{2,}):[1-4]$/, { timeout: 20_000 });
  await page.getByRole('button', { name: 'Stop' }).click();
  await expect(page.locator('#status-message')).toContainText('Stopped.');

  const panel = page.getByRole('menu', { name: 'Export' });
  const [png] = await Promise.all([page.waitForEvent('download'), (await exportItem(page, 'Dashboard as PNG')).click()]);
  expect(png.suggestedFilename()).toMatch(/^analyzer-\d{4}-\d\d-\d\d-\d{4}\.png$/);
  expect([...readFileSync((await png.path())!).subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  await expect(page.locator('#status-message')).toContainText(`Saved ${png.suggestedFilename()}`);

  await (await exportItem(page, 'Put take on shelf')).click();
  await expect(page.locator('#status-message')).toContainText(/analyzer-\d{4}-\d\d-\d\d-\d{4}\.mid/);

  // Opening Open… closes Export: one popover at a time.
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  await expect(panel).toBeVisible();
  await page.getByRole('button', { name: 'Open…', exact: true }).click();
  const open = page.getByRole('dialog', { name: 'Open' });
  await expect(panel).toBeHidden();
  const entry = open.getByRole('button', { name: /^Open analyzer-\d{4}-\d\d-\d\d-\d{4}\.mid$/ });
  await entry.click();
  await expect(open).toBeHidden();
  await expect(page.locator('#status-message')).toContainText(/Opened analyzer-\d{4}-\d\d-\d\d-\d{4}\.mid/);
  // The demo plays at 112 BPM in C; the file brings both back.
  await expect(readout(page, 'tempo')).toHaveText(/^11[12]\.\d BPM$/);
  await expect(readout(page, 'key')).not.toHaveText('–');
});

test('save the session as a project, reload, open it: the markers and the layout come back', async ({ page }) => {
  await page.goto('/analyzer/');
  await page.getByRole('complementary', { name: 'Card library' }).getByRole('button', { name: 'Add Markers' }).click();
  await recordDemo(page);
  await expect(page.getByLabel('Position (bar:beat)')).toHaveText(/^([3-9]|\d{2,}):[1-4]$/, { timeout: 20_000 });
  await page.keyboard.press('m');
  const note = page.getByLabel(/^Note for Marker 1 · bar \d+/);
  await note.fill('here');
  await note.press('Enter');
  await page.getByRole('button', { name: 'Stop' }).click();
  await expect(page.locator('#status-message')).toContainText('Stopped.');

  const [dl] = await Promise.all([page.waitForEvent('download'), (await exportItem(page, 'Take as project (.mtproj)')).click()]);
  expect(dl.suggestedFilename()).toMatch(/^analyzer-\d{4}-\d\d-\d\d-\d{4}\.mtproj$/);
  const text = readFileSync((await dl.path())!, 'utf8');
  expect(JSON.parse(text)).toMatchObject({ app: 'miditools', kind: 'analyzer-session', schemaVersion: 1, markers: [{ id: 1, note: 'here' }] });

  await expect(page.locator('html')).toHaveAttribute('data-dashboard-saved', 'yes');
  await page.reload();
  // The kept session is offered; the Markers card is removed so the file has to bring the layout back.
  await page.getByRole('button', { name: 'Open…', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Reopen last take' })).toBeVisible();
  await page.keyboard.press('Escape');
  await card(page, 'markers').getByRole('button', { name: 'Remove Markers' }).click();
  await expect(card(page, 'markers')).toHaveCount(0);

  await page.locator('input[type=file]').setInputFiles({ name: dl.suggestedFilename(), mimeType: 'application/json', buffer: Buffer.from(text) });
  await expect(page.locator('#status-message')).toContainText(`Opened ${dl.suggestedFilename()} with 1 marker.`);
  await expect(page.getByRole('button', { name: 'Drop marker' })).toHaveText('Marker · 1');
  await expect(card(page, 'markers').locator('.mk-pin')).toHaveAttribute('aria-label', /^Marker 1 · bar \d+, here$/);
  await expect(readout(page, 'tempo')).toHaveText(/^11[12]\.\d BPM$/);
  await expect(readout(page, 'key')).not.toHaveText('–');
  await expect(readout(page, 'chord')).not.toHaveText('–');
});

test('below 1100px the roll draws a file opened while the Card library tab was in front', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  // Count the roll's draws: each one starts by filling its background.
  await page.addInitScript(() => {
    const w = window as unknown as { rollDraws: number };
    w.rollDraws = 0;
    const fill = CanvasRenderingContext2D.prototype.fillRect;
    CanvasRenderingContext2D.prototype.fillRect = function (this: CanvasRenderingContext2D, ...a: Parameters<typeof fill>) {
      if (this.canvas.id === 'roll' && a[0] === 0 && a[1] === 0) w.rollDraws++;
      return fill.apply(this, a);
    };
  });
  await page.goto('/analyzer/');
  const tabs = page.getByRole('tablist', { name: 'Panels' });
  await tabs.getByRole('tab', { name: 'Card library' }).click();
  await page.locator('input[type=file]').setInputFiles({ name: 'progression.mid', mimeType: 'audio/midi', buffer: Buffer.from(progression()) });
  await expect(page.locator('#status-message')).toContainText('Opened progression.mid');
  await page.evaluate(() => ((window as unknown as { rollDraws: number }).rollDraws = 0));
  await tabs.getByRole('tab', { name: 'Dashboard' }).click();
  await expect.poll(() => page.evaluate(() => (window as unknown as { rollDraws: number }).rollDraws)).toBeGreaterThan(0);
});

test('removing the last card from the keyboard opens the collapsed Card library and focuses it', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/analyzer/');
  await page.getByRole('complementary', { name: 'Card library' }).getByRole('button', { name: 'Live', exact: true }).click();
  await expect(page.locator('.card')).toHaveCount(3);
  await page.locator('body').click({ position: { x: 5, y: 400 } });
  await page.keyboard.press(']');
  await expect(page.locator('#library')).toHaveAttribute('data-collapsed', '');
  for (const title of ['Tempo', 'Key', 'Chord now']) {
    await page.getByRole('button', { name: `Remove ${title}` }).focus();
    await page.keyboard.press('Enter');
  }
  await expect(page.locator('.card')).toHaveCount(0);
  await expect(page.locator('#library')).not.toHaveAttribute('data-collapsed');
  expect(await page.evaluate(() => !!document.activeElement?.closest('#library'))).toBe(true);
});

type ShellHook = { status(): { text: string; error: boolean }; collapsed(side: 'left' | 'right'): boolean };
// The shell's supported test hook (packages/ui README, App shell, Tests), reached through the Analyzer's window.miditools.
type WithShell = { miditools: { shell: { test: ShellHook } } };
const shellTest = (page: Page) => page.evaluate(() => {
  const t = (window as unknown as WithShell).miditools.shell.test;
  return { status: t.status(), right: t.collapsed('right') };
});

test('Analyzer sits in the shared shell: tool switcher, ] card library, error message, key hints by state', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/analyzer/');
  // App bar: Miditools / Analyzer ▾ and the tagline (Core spec §2).
  await expect(page.getByRole('banner').getByRole('link', { name: 'Miditools', exact: true })).toHaveAttribute('href', '/');
  const switcher = page.getByRole('button', { name: 'Analyzer', exact: true });
  await expect(switcher).toHaveAttribute('aria-haspopup', 'menu');
  await expect(page.getByRole('banner')).toContainText('Live analysis dashboard');
  await switcher.click();
  const menu = page.getByRole('menu', { name: 'Miditools tools' });
  await expect(menu.locator('[aria-current="page"]')).toContainText('Analyzer');
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();

  // ] hides the card library (the right panel) and shows it again; there is no left panel, so [ changes nothing.
  const library = page.getByRole('complementary', { name: 'Card library' });
  await page.locator('#main').focus();
  await page.keyboard.press(']');
  await expect(page.locator('#library')).toHaveAttribute('data-collapsed', '');
  await expect(page.getByRole('button', { name: 'Show Card library' })).toBeVisible();
  expect((await shellTest(page)).right).toBe(true);
  await page.keyboard.press('[');
  await expect(page.locator('#library')).toHaveAttribute('data-collapsed', '');
  await page.keyboard.press(']');
  await expect(page.locator('#library')).not.toHaveAttribute('data-collapsed');
  await expect(library.getByRole('button', { name: 'Add Chord progression' })).toBeVisible();

  // Idle, nothing opened: only R acts, and a lone hint isn't shown (2–4), so just the overlay's; the context says no
  // input is picked; the floor is a fact.
  const hints = page.locator('#status .mt-shell-key');
  await expect(hints).toHaveText(['? keys']);
  await expect(page.locator('#status')).toContainText('Input: no input');
  await expect(page.locator('#status')).toContainText(/Floor \d\.\d{2,3} ms/);

  // R with no input picked opens the MIDI popover; nothing records.
  await page.keyboard.press('r');
  const pop = page.getByRole('dialog', { name: 'MIDI devices' });
  await expect(pop).toBeVisible();
  await expect(page.getByRole('button', { name: 'Record' })).toHaveAttribute('aria-pressed', 'false');
  const message = page.locator('#status-message');

  // Recording: R stops, M drops a marker.
  await pop.getByLabel('Demo sequencer (simulated)').check();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Record' }).click();
  await expect(message).toHaveText('Listening. Press R or Stop to end the take.');
  await expect(message).not.toHaveAttribute('data-error');
  await expect(hints).toHaveText(['R stop', 'M marker', '? keys']);
  await expect(page.locator('#status')).toContainText('Input: Demo sequencer (simulated)');
  await page.getByRole('button', { name: 'Stop' }).click();
  await expect(hints).toHaveText(['? keys']);

  // A file opened: Space plays it; playing: Space stops, Home goes to the start, M drops a marker.
  await page.locator('input[type=file]').setInputFiles({ name: 'progression.mid', mimeType: 'audio/midi', buffer: Buffer.from(progression()) });
  await expect(hints).toHaveText(['Space play', 'R record', '? keys']);
  await expect(page.locator('#status')).toContainText('File: progression.mid');
  await page.getByRole('button', { name: 'Play' }).click();
  await expect(hints).toHaveText(['Space stop', 'Home to start', 'M marker', '? keys']);
  await page.getByRole('button', { name: 'Stop' }).click();
  await expect(hints).toHaveText(['Space play', 'R record', '? keys']);
});

test('? lists the Analyzer keys; the transport and Marker buttons carry their keys; R in a text field is typed', async ({ page }) => {
  type Row = { column: string; keys: string[]; action: string };
  type Hook = { miditools: { keys: { test: { rows(): Row[] } } } };
  await page.goto('/analyzer/');
  const overlay = page.getByRole('dialog', { name: 'Keys' });
  await page.locator('#main').focus();
  await page.keyboard.press('?');
  await expect(overlay).toBeVisible();
  const rows = await page.evaluate(() => (window as unknown as Hook).miditools.keys.test.rows());
  // §5.1's keys the Analyzer has, in §5.1's order: the shell's ? and only ] (no left panel) sit before the arrows.
  expect(rows.filter((r) => r.column === 'Everywhere').map((r) => r.keys)).toEqual([
    ['Space'], ['R'], ['Esc'], ['M'], ['Home'], ['Ctrl+O'], ['?'], [']'], ['←', '→', '↑', '↓'],
  ]);
  expect(rows.find((r) => r.keys.includes('←'))!.action).toBe('Move the focused card; on the roll handle, resize the roll');
  expect(rows.filter((r) => r.column === 'Analyzer')).toEqual([
    { column: 'Analyzer', keys: ['Shift+←', 'Shift+→', 'Shift+↑', 'Shift+↓'], action: 'Resize the focused card' },
  ]);
  await expect(overlay.getByRole('heading', { name: 'Analyzer' })).toBeVisible();
  await expect(overlay.locator('kbd', { hasText: /^M$/ })).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(overlay).toBeHidden();

  const record = page.getByRole('button', { name: 'Record' });
  await expect(record).toHaveAttribute('aria-keyshortcuts', 'R');
  await expect(record).toHaveAttribute('title', 'Record: listen live and keep the take (R)');
  await expect(page.getByRole('button', { name: 'Play' })).toHaveAttribute('title', 'Play the opened MIDI file through the analysis (Space)');
  await expect(page.getByRole('button', { name: 'Stop' })).toHaveAttribute('title', 'Stop (Space)');
  await expect(page.getByRole('button', { name: 'Drop marker' })).toHaveAttribute('aria-keyshortcuts', 'M');
  // ui-conventions §3.5: Open… carries §5.1's open key.
  await expect(page.getByRole('button', { name: 'Open…', exact: true })).toHaveAttribute('aria-keyshortcuts', /Control\+O/);

  // With an input picked R would record; typed in a text field it is a letter.
  await tickInput(page, 'Demo sequencer (simulated)');
  const name = page.getByRole('textbox', { name: 'Layout name' });
  await name.click();
  await page.keyboard.type('Rr');
  await expect(name).toHaveValue('Rr');
  await expect(record).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('#status-message')).not.toContainText('Listening');
});
