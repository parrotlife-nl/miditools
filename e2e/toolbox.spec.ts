import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { parseMidi, writeMidi, type MidiEvent } from 'midi-file';

/** Four quarter notes on C4–G4, one exact duplicate of the first and one note that is never released. */
function faulty(): Buffer {
  const on = (deltaTime: number, noteNumber: number): MidiEvent => ({ deltaTime, type: 'noteOn', channel: 0, noteNumber, velocity: 90 });
  const off = (deltaTime: number, noteNumber: number): MidiEvent => ({ deltaTime, type: 'noteOff', channel: 0, noteNumber, velocity: 0 });
  const meta: MidiEvent[] = [
    { deltaTime: 0, meta: true, type: 'setTempo', microsecondsPerBeat: 500000 },
    { deltaTime: 0, meta: true, type: 'timeSignature', numerator: 4, denominator: 4, metronome: 24, thirtyseconds: 8 },
    { deltaTime: 0, meta: true, type: 'endOfTrack' },
  ];
  const notes: MidiEvent[] = [
    { deltaTime: 0, meta: true, type: 'trackName', text: 'Lead' },
    on(0, 60), on(0, 60), off(480, 60), off(0, 60),
    on(0, 62), off(480, 62), on(0, 64), off(480, 64), on(0, 67), off(480, 67),
    on(0, 72), // stuck
    { deltaTime: 960, meta: true, type: 'endOfTrack' },
  ];
  return Buffer.from(writeMidi({ header: { format: 1, numTracks: 2, ticksPerBeat: 480 }, tracks: [meta, notes] }));
}

/** Picks an item of the tool bar's Export menu (ui-conventions §3.5), as the user would. */
async function exportPick(page: Page, label: string) {
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  await page.getByRole('menu', { name: 'Export' }).getByRole('menuitem', { name: label }).click();
}

test('opens a file, fixes a problem, transposes, undoes, redoes and exports', async ({ page }) => {
  await page.goto('/toolbox/');
  await expect(page).toHaveTitle('Toolbox · Miditools');
  // The start card (ui-conventions §3.8): Core's state card, three numbered steps, one primary button, the drop line as its note.
  const start = page.getByRole('region', { name: 'Open a MIDI file to inspect it.' });
  await expect(start).toBeVisible();
  await expect(start.getByRole('listitem')).toHaveCount(3);
  await expect(start.getByRole('button')).toHaveText(['Open files…']);
  await expect(start.getByRole('button', { name: 'Open files…' })).toHaveClass(/primary/);
  // It opens Open… (§3.5), with From this computer… first.
  await start.getByRole('button', { name: 'Open files…' }).click();
  await expect(page.getByRole('dialog', { name: 'Open' }).getByRole('button').first()).toHaveText('From this computer…');
  await page.keyboard.press('Escape');
  await expect(start.locator('p').last()).toHaveText('You can also drop a .mid file anywhere on this page.');
  // The shared app bar: the tool switcher is the page's h1.
  await expect(page.getByRole('heading', { level: 1 }).getByRole('button', { name: 'Toolbox', exact: true })).toHaveAttribute('aria-haspopup', 'menu');
  await expect(page.locator('#status')).toContainText('No file');
  await expect(page.locator('#status')).toContainText('Works without Web MIDI');
  // Key hints only where the keys act: with a file shown in the file view.
  await expect(page.locator('#status .mt-shell-key')).toHaveText(['? keys']);

  await page.getByLabel('From this computer…').setInputFiles({ name: 'faulty.mid', mimeType: 'audio/midi', buffer: faulty() });
  await expect(page.locator('#status-message')).toContainText('Opened faulty.mid');
  // Six note-ons (one a duplicate, one never released) on the track after the tempo track.
  await expect(page.locator('#status')).toContainText('faulty.mid · 6 notes · 2 tracks');
  await expect(page.locator('#status .mt-shell-key')).toHaveText(['Space play', 'Home start', 'B A/B', 'L loop', '? keys']);
  // ui-conventions §2.3: transport, position, tool controls (Target device), spacer, Undo and Redo, export. Ports are in the MIDI chip (§3.2).
  const order = await page.locator('.mt-shell-toolbar').evaluate((bar) =>
    [...bar.children].map((el) => el.matches('.spacer') ? '|' : el.matches('.sep') ? '/' : el.getAttribute('role') === 'group' ? el.getAttribute('aria-label') : el.querySelector('select') || el.matches('select') ? 'select' : (el.textContent ?? '').trim()));
  expect(order.slice(0, 9)).toEqual(['Transport', '/', 'Position and playback', '/', 'select', '|', 'Undo', 'Redo', '/']);
  await expect(page.getByRole('button', { name: /^MIDI: / })).toHaveText(/No MIDI device/);
  await expect(page.getByLabel('Play to')).toHaveCount(0);
  // Group 7 (§3.5): Open…, then Export at the end.
  expect(order.at(-1)).toBe('Export');
  await expect(page.locator('.mt-shell-toolbar > *').nth(-2).getByRole('button', { name: 'Open…' })).toBeVisible();
  // §3.4: icon buttons in the order To start, Play, Stop, Loop, each naming its key; then the A/B segment.
  const transport = page.locator('.mt-shell-toolbar').getByRole('group', { name: 'Transport' });
  await expect(transport.locator('.tbtn')).toHaveCount(4);
  const titles = await transport.locator('.tbtn').evaluateAll((bs) => bs.map((b) => [b.getAttribute('aria-label'), b.getAttribute('title')?.split(':')[0].split('.')[0]]));
  expect(titles).toEqual([['To start', 'To start (Home)'], ['Play', 'Play / stop (Space)'], ['Stop', 'Stop (Esc)'], ['Loop', 'Loop (L)']]);
  await expect(transport.getByRole('group', { name: 'Before and after' }).getByRole('button')).toHaveText(['A', 'B']);
  await expect(page.getByRole('main').getByRole('button', { name: 'Play' })).toHaveCount(0);
  const summary = page.getByRole('region', { name: 'Summary' });
  await expect(summary.getByLabel('Notes', { exact: true })).toHaveText(/^\d+$/);
  await expect(page.locator('.mt-roll canvas')).toBeVisible();

  const steps = page.getByRole('list', { name: 'Steps' });
  const fix = page.getByRole('region', { name: 'Problems' }).getByRole('button', { name: /^Fix:/ }).first();
  await expect(fix).toBeVisible();
  await fix.click();
  await expect(steps.getByRole('listitem')).toHaveCount(1);

  await page.getByRole('button', { name: 'Transpose', exact: true }).click();
  const form = page.getByRole('region', { name: 'Transpose options' });
  await form.getByRole('spinbutton').first().fill('12');
  await expect(page.getByRole('status', { name: 'Preview' })).not.toBeEmpty();
  await form.getByRole('button', { name: 'Apply' }).click();
  await expect(steps.getByRole('listitem')).toHaveCount(2);
  await expect(steps).toContainText('Transpose');

  await page.keyboard.press('Control+z');
  await expect(steps.getByRole('listitem')).toHaveCount(1);
  await page.keyboard.press('Control+Shift+z');
  await expect(steps.getByRole('listitem')).toHaveCount(2);

  const [dl] = await Promise.all([page.waitForEvent('download'), exportPick(page, 'File as MIDI (.mid)')]);
  expect(dl.suggestedFilename()).toBe('faulty-edited.mid');
  const out = parseMidi(readFileSync((await dl.path())!));
  const pitches = out.tracks.flat().flatMap((e) => (e.type === 'noteOn' && e.velocity > 0 ? [e.noteNumber] : []));
  expect(pitches.length).toBeGreaterThan(0);
  expect(Math.min(...pitches)).toBe(72); // C4 moved up an octave

  await page.getByRole('banner').getByRole('link', { name: 'Miditools', exact: true }).click();
  await expect(page).toHaveURL(/\/$/);
});

test('saves two steps as a recipe and runs it as a batch on two files, with a failing file reported', async ({ page }) => {
  await page.goto('/toolbox/');
  await page.getByLabel('From this computer…').setInputFiles({ name: 'faulty.mid', mimeType: 'audio/midi', buffer: faulty() });
  await expect(page.locator('#status-message')).toContainText('Opened faulty.mid');

  const steps = page.getByRole('list', { name: 'Steps' });
  await page.getByRole('region', { name: 'Problems' }).getByRole('button', { name: /^Fix:/ }).first().click();
  await page.getByRole('button', { name: 'Transpose', exact: true }).click();
  const form = page.getByRole('region', { name: 'Transpose options' });
  await form.getByRole('spinbutton').first().fill('5');
  await form.getByRole('button', { name: 'Apply' }).click();
  await expect(steps.getByRole('listitem')).toHaveCount(2);

  await page.getByRole('button', { name: 'Save as recipe' }).click();
  const save = page.getByRole('form', { name: 'Save as recipe' });
  await expect(save).toContainText('Hand edits are left out');
  await save.getByLabel('Recipe name').fill('Fix and lift');
  await save.getByRole('button', { name: 'Save recipe' }).click();
  await expect(page.getByRole('list', { name: 'Recipe list' })).toContainText('Fix and lift');

  await page.getByLabel('From this computer…').setInputFiles({ name: 'second.mid', mimeType: 'audio/midi', buffer: faulty() });
  await expect(page.locator('#status-message')).toContainText('Opened second.mid');

  await page.getByRole('button', { name: 'Batch…' }).click();
  // No roll here, so the transport rests (§3.4); it played in the file view.
  await expect(page.getByRole('button', { name: 'Play', exact: true })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Loop' })).toBeDisabled();
  const batch = page.getByRole('region', { name: 'Batch' });
  await expect(page.locator('#status .mt-shell-key')).toHaveText(['? keys']); // Space and the other keys do nothing here
  await batch.getByLabel('Recipe').selectOption({ label: 'Fix and lift' });
  await page.getByLabel('Add files to the batch').setInputFiles({ name: 'broken.mid', mimeType: 'audio/midi', buffer: Buffer.from('not a midi file') });
  await expect(batch.getByRole('list', { name: 'Batch files' }).getByRole('listitem')).toHaveCount(3);

  await batch.getByRole('button', { name: 'Dry run' }).click();
  await expect(batch.getByRole('region', { name: 'Dry run' })).toContainText('faulty-fix-and-lift.mid');

  await batch.getByRole('button', { name: 'Run', exact: true }).click();
  const report = batch.getByRole('region', { name: 'Batch report' });
  await expect(report).toContainText('second-fix-and-lift.mid');
  await expect(report.getByRole('row').filter({ hasText: 'broken.mid' })).toContainText('Failed');
  await expect(report).toContainText('1 of 3 file(s) failed');
  if (process.env.TOOLBOX_SHOT) await page.screenshot({ path: process.env.TOOLBOX_SHOT });

  const [dl] = await Promise.all([page.waitForEvent('download'), report.getByRole('button', { name: 'Download ZIP' }).click()]);
  expect(dl.suggestedFilename()).toMatch(/\.zip$/);
  const zip = readFileSync((await dl.path())!);
  expect(zip.subarray(0, 2).toString('latin1')).toBe('PK');
});

test('edits a starter recipe and runs it on the open file with an asked value', async ({ page }) => {
  await page.goto('/toolbox/');
  await page.getByLabel('From this computer…').setInputFiles({ name: 'faulty.mid', mimeType: 'audio/midi', buffer: faulty() });
  await page.getByRole('list', { name: 'Recipe list' }).getByRole('button', { name: /Clean up a DAW export/ }).click();
  const rec = page.getByRole('region', { name: 'Recipe' });
  const rsteps = rec.getByRole('list', { name: 'Recipe steps' });
  await expect(rsteps.getByRole('listitem')).toHaveCount(5);
  await rec.getByRole('button', { name: 'Move step 1 down' }).click();
  await expect(rec.getByRole('button', { name: 'Move step 2 down' })).toBeFocused();
  await expect(rsteps.getByRole('listitem').first()).toContainText('Fix overlapping notes');
  await rec.getByRole('button', { name: /^Remove step 5/ }).click();
  await rec.getByLabel('Operation to add').selectOption({ label: 'Transpose' });
  await rec.getByRole('button', { name: 'Add step' }).click();
  const edit = rec.getByRole('group', { name: 'Step 5 options' });
  await edit.getByRole('checkbox', { name: 'Semitones' }).check();
  await edit.getByLabel('Condition').selectOption({ label: 'Only channel' });
  await expect(rec.getByRole('region', { name: 'Asked when it runs' })).toBeVisible();
  await rec.getByRole('region', { name: 'Asked when it runs' }).getByRole('spinbutton').fill('7');
  await rec.getByRole('button', { name: 'Run on faulty' }).click();
  const steps = page.getByRole('list', { name: 'Steps' });
  await expect(steps.getByRole('listitem')).toHaveCount(5);
  await expect(steps).toContainText('Transpose');
  await expect(page.getByRole('region', { name: 'Summary' })).toBeVisible();
});

/** Centre of the i-th note (by start, then high to low) in page coordinates, from the roll itself. */
async function noteAt(page: import('@playwright/test').Page, i: number) {
  type Roll = { geometry(): { lanes: { notes: { id: string; start: number; pitch: number }[] }[] }; noteCenter(id: string): { x: number; y: number } | null };
  const c = await page.locator('.mt-roll').evaluate((el, i) => {
    const roll = (el as unknown as { roll: Roll }).roll;
    const notes = roll.geometry().lanes.flatMap((l) => l.notes).sort((a, b) => a.start - b.start || b.pitch - a.pitch);
    return notes[i] ? roll.noteCenter(notes[i].id) : null;
  }, i);
  expect(c).not.toBeNull();
  return c!;
}

test('the page does not move when the device list and MIDI ports arrive', async ({ page }) => {
  // Narrowest width with three columns, where the top bar is tightest; the index is held back so the first paint
  // happens without it.
  await page.setViewportSize({ width: 1120, height: 720 });
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  await page.route('**/data/profiles/**/index.json', async (route) => {
    await held;
    await route.continue();
  });
  await page.goto('/toolbox/');
  await page.getByLabel('From this computer…').setInputFiles({ name: 'faulty.mid', mimeType: 'audio/midi', buffer: faulty() });
  const roll = page.locator('.mt-roll');
  const before = await roll.boundingBox();
  release();
  await expect(page.getByLabel('Target device').locator('option', { hasText: 'TR-8S' })).toHaveCount(1);
  expect(await roll.boundingBox()).toEqual(before);
});

test('edits notes by hand in the piano roll, undoes, plays and switches A/B', async ({ page }) => {
  // The shell's app bar and tool bar leave the roll too short at 720px for C4–C5 to show above the velocity lane.
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/toolbox/');
  await page.getByLabel('From this computer…').setInputFiles({ name: 'faulty.mid', mimeType: 'audio/midi', buffer: faulty() });
  const notes = page.getByRole('region', { name: 'Summary' }).getByLabel('Notes', { exact: true });
  await expect(notes).toHaveText('6');
  const sel = page.getByRole('status', { name: 'Selection' });
  const steps = page.getByRole('list', { name: 'Steps' });

  const d = await noteAt(page, 2); // D4 on beat 2
  await page.mouse.click(d.x, d.y);
  await expect(sel).toHaveText('1 note selected: D4, 1:2:0, velocity 90');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowUp'); // merges with the previous nudge
  await expect(sel).toHaveText('1 note selected: E4, 1:2:0, velocity 90');
  await expect(steps.getByRole('listitem')).toHaveCount(1);
  await expect(steps).toContainText('Move note up');
  await page.keyboard.press('Alt+ArrowUp');
  await expect(sel).toHaveText('1 note selected: E4, 1:2:0, velocity 91');
  await expect(steps.getByRole('listitem')).toHaveCount(2);
  if (process.env.TOOLBOX_EDIT_SHOT) await page.screenshot({ path: process.env.TOOLBOX_EDIT_SHOT });

  const e = await noteAt(page, 3); // E4 on beat 3
  await page.mouse.click(e.x, e.y);
  await expect(sel).toContainText('1:3:0');
  await page.keyboard.press('Delete');
  await expect(notes).toHaveText('5');
  await expect(steps.getByRole('listitem')).toHaveCount(3);
  await page.keyboard.press('Control+z');
  await expect(notes).toHaveText('6');
  await expect(steps.getByRole('listitem')).toHaveCount(2);

  // Drag a note later, then draw a new one where it was.
  const g = await noteAt(page, 4);
  await page.mouse.move(g.x, g.y);
  await page.mouse.down();
  await page.mouse.move(g.x + 60, g.y, { steps: 5 });
  await page.mouse.up();
  await expect(steps.getByRole('listitem')).toHaveCount(3);
  await expect(steps.getByRole('listitem').nth(2)).toContainText('Move note');
  await page.getByRole('button', { name: 'Draw notes on empty space' }).click();
  await page.mouse.click(g.x, g.y);
  await expect(notes).toHaveText('7');
  await page.getByRole('button', { name: 'Select and move notes' }).click();
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+z');
  await expect(page.locator('#status-message')).toContainText('Undone: Move note');
  await expect(notes).toHaveText('6');
  await page.keyboard.press('Control+Shift+z');
  await expect(page.locator('#status-message')).toContainText('Redone: Move note');
  await page.keyboard.press('Control+z');
  await expect(steps.getByRole('listitem')).toHaveCount(2);

  // A hand edit can be switched off like any step.
  await page.getByRole('checkbox', { name: /^Step 2 Change velocity/ }).uncheck();
  await expect(steps.getByRole('listitem').nth(1)).toContainText('off');
  await page.getByRole('checkbox', { name: /^Step 2 Change velocity/ }).check();

  const state = page.getByRole('status', { name: 'Playback state' });
  await page.locator('.mt-roll-scroll').focus();
  // Looping, so playback can't reach the end of this short file before the A/B checks on a busy machine.
  await page.keyboard.press('l');
  await page.keyboard.press('Space');
  await expect(state).toHaveText('Playing edited');
  await page.keyboard.press('b');
  await expect(state).toHaveText('Playing original');
  await expect(page.getByRole('button', { name: 'A: original' })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'B: edited' }).click();
  await expect(state).toHaveText('Playing edited');
  // Space on the focused B button would press B (§5.4); from the roll it is play / stop.
  await page.locator('.mt-roll-scroll').focus();
  await page.keyboard.press('Space');
  await expect(state).toHaveText('Stopped');
  await expect(page.getByRole('button', { name: 'Stop' })).toBeDisabled();
  // Esc stops too (§3.4), and so does the Stop button.
  await page.keyboard.press('Space');
  await expect(state).toHaveText(/^Playing/);
  await expect(page.getByRole('button', { name: 'Play', exact: true })).toHaveAttribute('aria-pressed', 'true');
  // §5.1: the first Esc clears the selection in the roll, the next one stops.
  await page.keyboard.press('Escape');
  await expect(page.getByRole('status', { name: 'Selection' })).not.toContainText('selected:');
  await expect(state).toHaveText(/^Playing/);
  await page.keyboard.press('Escape');
  await expect(state).toHaveText('Stopped');
  await page.keyboard.press('Space');
  await expect(state).toHaveText(/^Playing/);
  await page.getByRole('button', { name: 'Stop' }).click();
  await expect(state).toHaveText('Stopped');
  // A press keeps its focus: the buttons are updated, not rebuilt.
  const play = page.getByRole('button', { name: 'Play', exact: true });
  await play.click();
  await expect(state).toHaveText(/^Playing/);
  await expect(play).toBeFocused();
  // Space on a focused transport button is play / stop, once.
  await page.keyboard.press('Space');
  await expect(state).toHaveText('Stopped');
  await expect(play).toBeFocused();
  // Space on another button presses that button (§5.4): A is chosen, nothing starts.
  await page.getByRole('button', { name: 'A: original' }).focus();
  await page.keyboard.press('Space');
  await expect(page.getByRole('button', { name: 'A: original' })).toHaveAttribute('aria-pressed', 'true');
  await expect(state).toHaveText('Stopped');
  // Esc during a drag in the roll cancels the drag and leaves playback running: the roll marks that Esc as handled.
  await play.click();
  await expect(state).toHaveText(/^Playing/);
  const n = await noteAt(page, 2);
  await page.mouse.move(n.x, n.y);
  await page.mouse.down();
  await page.mouse.move(n.x + 40, n.y, { steps: 4 });
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await expect(steps.getByRole('listitem')).toHaveCount(2);
  await expect(state).toHaveText(/^Playing/);
  await page.getByRole('button', { name: 'Stop' }).click();
  await expect(state).toHaveText('Stopped');

  await page.getByRole('tab', { name: 'Event list' }).click();
  const list = page.getByRole('region', { name: 'Event list' });
  await expect(list).toContainText('Tempo (BPM)');
  await list.getByLabel(/^Tempo \(BPM\) value/).fill('90');
  await list.getByLabel(/^Tempo \(BPM\) value/).press('Enter');
  await expect(steps.getByRole('listitem')).toHaveCount(3);
  await expect(page.getByRole('region', { name: 'Summary' }).getByLabel('Tempo')).toContainText('90 BPM');
});

test('scope picker limits an operation to the selected notes', async ({ page }) => {
  await page.goto('/toolbox/');
  await page.getByLabel('From this computer…').setInputFiles({ name: 'faulty.mid', mimeType: 'audio/midi', buffer: faulty() });
  await page.getByRole('button', { name: 'Transpose', exact: true }).click();
  await page.getByRole('region', { name: 'Transpose options' }).getByRole('spinbutton').first().fill('12');
  await page.getByLabel('Apply to').selectOption('notes');
  await expect(page.getByRole('region', { name: /options$/ })).toContainText('Select notes in the piano roll first');
  const d = await noteAt(page, 2);
  await page.mouse.click(d.x, d.y);
  await expect(page.getByRole('region', { name: /options$/ })).toContainText('1 selected note');
  await expect(page.getByRole('status', { name: 'Preview' })).toContainText(/^1 note/);
  await page.getByRole('region', { name: 'Transpose options' }).getByRole('button', { name: 'Apply' }).click();
  await expect(page.getByRole('list', { name: 'Steps' })).toContainText('Transpose');
});

test('channel scope transposes only the chosen channel', async ({ page }) => {
  const on = (deltaTime: number, channel: number, noteNumber: number): MidiEvent => ({ deltaTime, type: 'noteOn', channel, noteNumber, velocity: 90 });
  const off = (deltaTime: number, channel: number, noteNumber: number): MidiEvent => ({ deltaTime, type: 'noteOff', channel, noteNumber, velocity: 0 });
  const track: MidiEvent[] = [
    { deltaTime: 0, meta: true, type: 'trackName', text: 'Two channels' },
    on(0, 0, 60), on(0, 1, 48), off(480, 0, 60), off(0, 1, 48),
    on(0, 0, 62), on(0, 1, 50), off(480, 0, 62), off(0, 1, 50),
    { deltaTime: 0, meta: true, type: 'endOfTrack' },
  ];
  const buf = Buffer.from(writeMidi({ header: { format: 0, numTracks: 1, ticksPerBeat: 480 }, tracks: [track] }));
  await page.goto('/toolbox/');
  await page.getByLabel('From this computer…').setInputFiles({ name: 'two.mid', mimeType: 'audio/midi', buffer: buf });
  await expect(page.locator('#status-message')).toContainText('Opened two.mid');

  await page.getByRole('button', { name: 'Transpose', exact: true }).click();
  const form = page.getByRole('region', { name: 'Transpose options' });
  await form.getByRole('spinbutton').first().fill('12');
  await page.getByLabel('Apply to').selectOption('channels');
  await form.getByRole('checkbox', { name: 'Channel 2' }).check();
  await expect(page.getByRole('status', { name: 'Preview' })).toContainText(/^2 notes/);
  await form.getByRole('button', { name: 'Apply' }).click();
  await expect(page.getByRole('list', { name: 'Steps' })).toContainText('Transpose');

  const [dl] = await Promise.all([page.waitForEvent('download'), exportPick(page, 'File as MIDI (.mid)')]);
  const out = parseMidi(readFileSync((await dl.path())!));
  const byChannel = (ch: number) => out.tracks.flat().flatMap((e) => (e.type === 'noteOn' && e.velocity > 0 && e.channel === ch ? [e.noteNumber] : []));
  expect(byChannel(0)).toEqual([60, 62]); // left alone
  expect(byChannel(1)).toEqual([60, 62]); // 48, 50 up an octave
});

for (const [w, hgt] of [[768, 1024], [1024, 768]]) {
  test(`narrow layout ${w}×${hgt}: roll and operations both reachable, nothing covered`, async ({ page }) => {
    await page.setViewportSize({ width: w, height: hgt });
    await page.goto('/toolbox/');
    await page.getByLabel('From this computer…').setInputFiles({ name: 'faulty.mid', mimeType: 'audio/midi', buffer: faulty() });
    const panels = page.getByRole('tablist', { name: 'Panels' });
    await expect(panels.getByRole('tab')).toHaveText(['Files', 'Editor', 'Operations']);
    const roll = page.locator('.mt-roll-scroll');
    await expect(roll).toBeVisible();
    const box = (await roll.boundingBox())!;
    expect(box.width).toBeGreaterThan(w * 0.8);
    await expect(page.getByRole('region', { name: 'Summary' })).toBeVisible();
    await expect(page.locator('#side')).toBeHidden();
    if (w === 768 && process.env.TOOLBOX_NARROW_SHOT) await page.screenshot({ path: process.env.TOOLBOX_NARROW_SHOT });
    await panels.getByRole('tab', { name: 'Operations' }).click();
    await expect(page.getByRole('button', { name: 'Transpose', exact: true })).toBeVisible();
    await expect(roll).toBeHidden();
    await page.getByRole('button', { name: 'Transpose', exact: true }).click();
    await page.getByRole('region', { name: 'Transpose options' }).getByRole('button', { name: 'Apply' }).click();
    await panels.getByRole('tab', { name: 'Editor' }).click();
    await expect(roll).toBeVisible();
    await panels.getByRole('tab', { name: 'Files' }).click();
    await expect(page.getByRole('list', { name: 'Opened files' })).toBeVisible();
    // A file opened from the Files tab shows in the Editor tab.
    await page.getByLabel('From this computer…').setInputFiles({ name: 'second.mid', mimeType: 'audio/midi', buffer: faulty() });
    await expect(panels.getByRole('tab', { name: 'Editor' })).toHaveAttribute('aria-selected', 'true');
    await expect(roll).toBeVisible();
    // So does a file picked under Files.
    await panels.getByRole('tab', { name: 'Files' }).click();
    await page.locator('#files').getByRole('button', { name: /^faulty/ }).click();
    await expect(panels.getByRole('tab', { name: 'Editor' })).toHaveAttribute('aria-selected', 'true');
    await expect(roll).toBeVisible();
    // / brings the Operations tab forward with the filter focused.
    await page.keyboard.press('/');
    await expect(panels.getByRole('tab', { name: 'Operations' })).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByRole('searchbox', { name: 'Find an operation' })).toBeFocused();
  });
}

test('draws a 50,000-note file quickly', async ({ page }) => {
  // Four-note chords every 120 ticks, each 100 ticks long.
  const track: MidiEvent[] = [{ deltaTime: 0, meta: true, type: 'trackName', text: 'Big' }];
  for (let i = 0; i < 12_500; i++) {
    const ps = [0, 1, 2, 3].map((k) => 48 + ((i * 7 + k * 4) % 36));
    ps.forEach((p, k) => track.push({ deltaTime: k === 0 && i > 0 ? 20 : 0, type: 'noteOn', channel: 0, noteNumber: p, velocity: 80 }));
    ps.forEach((p, k) => track.push({ deltaTime: k === 0 ? 100 : 0, type: 'noteOff', channel: 0, noteNumber: p, velocity: 0 }));
  }
  track.push({ deltaTime: 0, meta: true, type: 'endOfTrack' });
  const buf = Buffer.from(writeMidi({ header: { format: 0, numTracks: 1, ticksPerBeat: 480 }, tracks: [track] }));
  await page.goto('/toolbox/');
  await page.getByLabel('From this computer…').setInputFiles({ name: 'big.mid', mimeType: 'audio/midi', buffer: buf });
  await expect(page.getByRole('region', { name: 'Summary' }).getByLabel('Notes', { exact: true })).toHaveText('50000');
  const roll = page.locator('.mt-roll');
  await expect(roll).toHaveAttribute('data-draw-ms', /\d/);
  const ms = async () => {
    await page.locator('.mt-roll-scroll').evaluate((el) => el.scrollBy(400, 0));
    await page.waitForTimeout(100);
    return Number(await roll.getAttribute('data-draw-ms'));
  };
  const normal = await ms();
  await roll.getByRole('button', { name: 'Fit the whole file' }).click();
  const fit = await ms();
  console.log(`50,000 notes: draw ${normal} ms at the normal zoom, ${fit} ms with the whole file in view`);
  expect(normal).toBeLessThan(50);
  expect(fit).toBeLessThan(250);
});

/** A drum loop on channel 1 (most DAWs' default), with a General MIDI electric snare (40) and closed hi-hat (42). */
function drumLoop(): Buffer {
  const meta: MidiEvent[] = [
    { deltaTime: 0, meta: true, type: 'setTempo', microsecondsPerBeat: 500000 },
    { deltaTime: 0, meta: true, type: 'timeSignature', numerator: 4, denominator: 4, metronome: 24, thirtyseconds: 8 },
    { deltaTime: 0, meta: true, type: 'endOfTrack' },
  ];
  const hit = (noteNumber: number): MidiEvent[] => [
    { deltaTime: 0, type: 'noteOn', channel: 0, noteNumber, velocity: 100 },
    { deltaTime: 240, type: 'noteOff', channel: 0, noteNumber, velocity: 0 },
  ];
  const drums: MidiEvent[] = [{ deltaTime: 0, meta: true, type: 'trackName', text: 'Drums' }, ...[36, 42, 40, 42, 36, 42, 40, 42].flatMap(hit), { deltaTime: 0, meta: true, type: 'endOfTrack' }];
  return Buffer.from(writeMidi({ header: { format: 1, numTracks: 2, ticksPerBeat: 480 }, tracks: [meta, drums] }));
}

test('target device: a TR-8S problem is fixed, drums are mapped with the table, and play to a simulated output', async ({ page }) => {
  // The page's clock, so the test can run time past the look-ahead after Stop instead of waiting for it.
  await page.clock.install();
  await page.goto('/toolbox/');
  await page.getByLabel('From this computer…').setInputFiles({ name: 'loop.mid', mimeType: 'audio/midi', buffer: drumLoop() });
  await expect(page.locator('#status-message')).toContainText('Opened loop.mid');

  const target = page.getByLabel('Target device');
  await expect(target.locator('option', { hasText: 'Roland TR-8S' })).toHaveCount(1);
  await target.focus();
  await target.selectOption({ label: 'Roland TR-8S' });
  const problems = page.getByRole('region', { name: 'Problems' });
  await expect(problems).toContainText('Parts on channels the TR-8S doesn’t use');
  // The page has redrawn for the new device; someone choosing with the keyboard is still on the picker.
  await expect(target).toBeFocused();
  // Whether the TR-8S profile has sequencer data is the profiles' business; devices.test.ts covers both cases.
  const steps = page.getByRole('list', { name: 'Steps' });

  await page.getByRole('button', { name: 'Map to device', exact: true }).click();
  const form = page.getByRole('region', { name: 'Map to device options' });
  const table = form.getByRole('table', { name: 'Drum mapping' });
  await expect(table.getByRole('row')).toHaveCount(4); // header, 36, 40, 42
  // The TR-8S has no electric snare: the closest sound, its snare, is chosen and marked.
  const snare = table.getByLabel('On the TR-8S for 40 Electric snare');
  await expect(snare).toHaveValue('38');
  await expect(table.getByRole('row', { name: /40 Electric snare/ })).toContainText('closest');
  await snare.selectOption({ label: '39 Hand clap' });
  await expect(form.getByRole('textbox')).toHaveValue('40=39');
  await expect(page.getByRole('status', { name: 'Preview' })).toContainText('2 drum notes mapped from General MIDI to the TR-8S');
  await table.scrollIntoViewIfNeeded();
  await page.screenshot({ path: process.env.TOOLBOX_DEVICE_SHOT || 'test-results/toolbox-device.png' });

  await problems.getByRole('button', { name: 'Fix: Parts on channels the TR-8S doesn’t use' }).click();
  await expect(steps.getByRole('listitem')).toHaveCount(1);
  await expect(steps).toContainText('Fit to device');
  await expect(problems).not.toContainText('Parts on channels');
  // Undo brings the device problem back; Redo fixes it again.
  await page.keyboard.press('Control+z');
  await expect(steps.getByRole('listitem')).toHaveCount(0);
  await expect(problems).toContainText('Parts on channels the TR-8S doesn’t use');
  await page.keyboard.press('Control+Shift+z');
  await expect(steps.getByRole('listitem')).toHaveCount(1);
  await expect(problems).not.toContainText('Parts on channels');

  await form.getByRole('button', { name: 'Apply' }).click();
  await expect(steps.getByRole('listitem')).toHaveCount(2);
  await expect(steps).toContainText('Map to device');

  // The output is picked in the MIDI chip's popover (§3.2); its Setup part has a channel per track.
  const chip = page.getByRole('button', { name: /^MIDI: / });
  const popover = page.getByRole('dialog', { name: 'MIDI devices' });
  await chip.click();
  await popover.getByLabel('Output', { exact: true }).selectOption({ label: 'Silent device (simulated)' });
  await expect(popover.getByLabel('Channel for Drums')).toHaveValue('10');
  await page.keyboard.press('Escape');
  await expect(popover).toBeHidden();
  await expect(chip).toContainText('Silent device');
  await page.getByRole('button', { name: 'Play', exact: true }).click();
  await expect(page.getByRole('status', { name: 'Playback state' })).toHaveText('Playing edited to Silent device (simulated)');
  await page.getByRole('button', { name: 'Stop', exact: true }).click();
  // What was handed to the port up to the look-ahead (200 ms), then the note-offs and All Notes Off after it,
  // still arrive after Stop; past a second the count stays where it is.
  await page.clock.runFor(1000);
  await chip.click();
  const count = popover.getByRole('status', { name: 'MIDI out' });
  await expect(count).toHaveText(/^[1-9]\d* MIDI messages received$/);
  // A change of the chip's state that keeps the output (asking for MIDI here) keeps the count.
  const received = await count.textContent();
  await popover.getByRole('button', { name: 'Use MIDI devices' }).click();
  // The permission part changes (Asking…, Ask again, or granted), so the chip's state did.
  await expect(popover.getByRole('button', { name: 'Use MIDI devices', exact: true })).toHaveCount(0);
  // The answer is a second change of the chip's state; the count is checked after it, so a reset then is seen too.
  type Hook = { miditools: { chip: { test: { panel(): string } } } };
  await expect.poll(() => page.evaluate(() => (window as unknown as Hook).miditools.chip.test.panel())).not.toBe('asking');
  await expect(count).toHaveText(received!);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('status', { name: 'Playback state' })).toHaveText('Stopped');
});

test('the shared shelf: put the result on it, open it back, see it in the storage view', async ({ page }) => {
  await page.goto('/toolbox/');
  const shelf = page.getByLabel('Shared shelf');
  await expect(shelf).toContainText('The shelf is empty');

  await page.getByLabel('From this computer…').setInputFiles({ name: 'faulty.mid', mimeType: 'audio/midi', buffer: faulty() });
  await page.getByRole('region', { name: 'Problems' }).getByRole('button', { name: /^Fix:/ }).first().click();
  await exportPick(page, 'Put on shelf');
  // The status sentence is the shelf's own wording (packages/ui); the row under Shelf is what this tool checks.
  const row = shelf.locator('.mt-shelf-row', { hasText: 'faulty-edited' });
  await expect(row).toContainText('Toolbox');
  // With its extension, so Open… → From the shelf (filtered by type) lists it, here and in the other tools.
  await expect(row).toContainText('faulty-edited.mid');

  await row.getByRole('button', { name: 'Open' }).click();
  await expect(page.locator('#status-message')).toContainText('Opened faulty-edited');
  await expect(page.getByRole('list', { name: 'Opened files' }).getByRole('listitem')).toHaveCount(2);
  await expect(page.locator('#status')).toContainText('faulty-edited.mid · ');
  // The fix is in the file now: the problem it fixed is gone from the shelf copy.
  await expect(page.getByRole('list', { name: 'Steps' }).getByRole('listitem')).toHaveCount(0);

  // Open… → From the shelf lists it too, and opens it the same way (§3.5).
  await page.getByRole('button', { name: 'Open…' }).click();
  const open = page.getByRole('dialog', { name: 'Open' });
  const shelfRow = open.getByRole('region', { name: 'From the shelf' }).locator('.mt-shelf-row', { hasText: 'faulty-edited' });
  await shelfRow.getByRole('button', { name: 'Open' }).click();
  await expect(open).toBeHidden();
  await expect(page.getByRole('list', { name: 'Opened files' }).getByRole('listitem')).toHaveCount(3);

  // Toolbox's storage view shows Toolbox's data only; the shelf is managed in its own panel.
  await page.getByText('Saved in this browser', { exact: true }).first().click();
  await expect(page.locator('#files .storage')).toContainText('Nothing saved yet');
  await expect(page.locator('.mt-storage-row')).toHaveCount(0);
});

test('a damaged file opens as far as possible and says what was skipped', async ({ page }) => {
  await page.goto('/toolbox/');
  const whole = faulty();
  // Cut inside the second track: its length still claims the full track.
  await page.getByLabel('From this computer…').setInputFiles({ name: 'cut.mid', mimeType: 'audio/midi', buffer: whole.subarray(0, whole.length - 12) });
  await expect(page.locator('#status-message')).toContainText('Opened cut.mid as far as possible');
  // Core's notice bar: the work goes on, so it is a notice of kind problem, naming what was skipped.
  const notice = page.locator('#notice .mt-notice');
  await expect(notice).toHaveAttribute('data-notice-id', 'damaged-file');
  await expect(notice).toHaveAttribute('data-kind', 'problem');
  await expect(notice).toContainText('Damaged or non-standard file.');
  await expect(notice).toContainText('skipped: see Skipped when opening, under Problems.');
  const skipped = page.getByRole('region', { name: 'Problems' }).getByRole('region', { name: 'Skipped when opening' });
  await expect(skipped.getByRole('listitem').first()).not.toBeEmpty();
  // A sound file has no such state, so the notice goes; back on the damaged file it returns.
  await page.getByLabel('From this computer…').setInputFiles({ name: 'whole.mid', mimeType: 'audio/midi', buffer: whole });
  await expect(page.locator('#notice .mt-notice')).toHaveCount(0);
  const files = page.locator('#files');
  await files.getByRole('button', { name: /^cut/ }).click();
  await expect(notice).toHaveAttribute('data-notice-id', 'damaged-file');
  // Dismissed, it stays away for this file, also after showing another file and coming back.
  await notice.getByRole('button', { name: 'Dismiss' }).click();
  await expect(page.locator('#notice .mt-notice')).toHaveCount(0);
  await files.getByRole('button', { name: /^whole/ }).click();
  await files.getByRole('button', { name: /^cut/ }).click();
  await expect(page.locator('#status')).toContainText('cut.mid');
  await expect(page.locator('#notice .mt-notice')).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Summary' }).getByLabel('Notes', { exact: true })).toHaveText(/^\d+$/);
});

test('saved recipes: a reminder to export them, gone once they are exported', async ({ page }) => {
  await page.goto('/toolbox/');
  await page.getByLabel('From this computer…').setInputFiles({ name: 'faulty.mid', mimeType: 'audio/midi', buffer: faulty() });
  await page.getByRole('region', { name: 'Problems' }).getByRole('button', { name: /^Fix:/ }).first().click();
  await page.getByRole('button', { name: 'Save as recipe' }).click();
  const save = page.getByRole('form', { name: 'Save as recipe' });
  await save.getByLabel('Recipe name').fill('Just fix');
  await save.getByRole('button', { name: 'Save recipe' }).click();

  const reminder = page.locator('#files .reminder');
  await expect(reminder).toContainText('Your Toolbox recipes are only in this browser');
  const download = page.waitForEvent('download');
  await reminder.getByRole('button', { name: 'Export' }).click();
  expect((await download).suggestedFilename()).toBe('just-fix.mtrecipe');
  await expect(reminder).toBeEmpty();
  await expect(page.getByRole('button', { name: 'Export saved' })).toBeVisible();

  await page.getByText('Saved in this browser', { exact: true }).first().click();
  await expect(page.locator('.mt-storage-row')).toHaveCount(1);
  await expect(page.locator('.mt-storage-row[data-ns="toolbox"]')).toContainText('Toolbox');
});

/** Eight bars of quarter notes on track 2 and an unnamed drum track on channel 10. */
function eightBars(): Buffer {
  const meta: MidiEvent[] = [
    { deltaTime: 0, meta: true, type: 'setTempo', microsecondsPerBeat: 500000 },
    { deltaTime: 0, meta: true, type: 'timeSignature', numerator: 4, denominator: 4, metronome: 24, thirtyseconds: 8 },
    { deltaTime: 0, meta: true, type: 'endOfTrack' },
  ];
  const beats = (channel: number, pitch: (i: number) => number): MidiEvent[] => [
    ...Array.from({ length: 32 }, (_, i): MidiEvent[] => [
      { deltaTime: 0, type: 'noteOn', channel, noteNumber: pitch(i), velocity: 90 },
      { deltaTime: 480, type: 'noteOff', channel, noteNumber: pitch(i), velocity: 0 },
    ]).flat(),
    { deltaTime: 0, meta: true, type: 'endOfTrack' },
  ];
  return Buffer.from(writeMidi({ header: { format: 1, numTracks: 3, ticksPerBeat: 480 }, tracks: [meta, beats(0, (i) => 60 + (i % 5)), beats(9, (i) => (i % 2 ? 38 : 36))] }));
}

test('playhead and loop on the ruler, back to the start, and a track extracted from the Summary', async ({ page }) => {
  await page.goto('/toolbox/');
  await page.getByLabel('From this computer…').setInputFiles({ name: 'eight.mid', mimeType: 'audio/midi', buffer: eightBars() });
  const pos = page.getByLabel('Position (bar:beat)');
  await expect(pos).toHaveText('1:1');
  const roll = page.locator('.mt-roll-scroll');
  const box = (await roll.boundingBox())!;
  const rulerY = box.y + 10;

  // A click on the ruler moves the playhead; To start brings it back.
  await page.mouse.click(box.x + 132 + 200, rulerY);
  await expect(pos).not.toHaveText('1:1');
  await page.getByRole('button', { name: 'To start' }).click();
  await expect(pos).toHaveText('1:1');

  // A drag along the ruler sets a loop of whole bars.
  await page.mouse.move(box.x + 132 + 5, rulerY);
  await page.mouse.down();
  await page.mouse.move(box.x + 132 + 160, rulerY, { steps: 6 });
  await page.mouse.up();
  await expect(page.locator('#status-message')).toContainText(/Loop bars 1–\d/);
  await expect(page.getByRole('button', { name: 'Loop' })).toHaveAttribute('aria-pressed', 'true');
  const first = await page.locator('#status-message').textContent();
  // Dragging its end marker moves it; the marker shows a resize cursor.
  const end = Number(/1–(\d+)/.exec(first!)![1]);
  let markerX = 0;
  for (let x = box.x + 132 + 100; x < box.x + 132 + 300 && !markerX; x += 2) {
    await page.mouse.move(x, rulerY);
    if ((await roll.evaluate((el) => (el as HTMLElement).style.cursor)) === 'ew-resize') markerX = x + 2;
  }
  expect(markerX).toBeGreaterThan(0);
  await page.mouse.move(markerX, rulerY);
  await page.mouse.down();
  await page.mouse.move(box.x + 132 + 400, rulerY, { steps: 6 });
  await page.mouse.up();
  await expect(page.locator('#status-message')).not.toHaveText(first!);
  expect(Number(/1–(\d+)/.exec((await page.locator('#status-message').textContent())!)![1])).toBeGreaterThan(end);

  // The unnamed drum track is labelled, and Extract opens its form with the track filled in.
  const summary = page.getByRole('region', { name: 'Summary' });
  await expect(summary.locator('tr', { hasText: 'Drums' })).toHaveCount(1);
  await summary.getByRole('button', { name: 'Extract track 3' }).click();
  const form = page.getByRole('region', { name: 'Extract a track options' });
  await expect(form.getByRole('spinbutton')).toHaveValue('3');
  await form.getByRole('button', { name: 'Apply' }).click();
  await expect(summary.getByLabel('Tracks', { exact: true })).toHaveText('2');
  await expect(page.locator('#status')).toContainText('eight.mid → eight-track3.mid');
});

test('the shelf: a file put on it can be removed again', async ({ page }) => {
  await page.goto('/toolbox/');
  await page.getByLabel('From this computer…').setInputFiles({ name: 'faulty.mid', mimeType: 'audio/midi', buffer: faulty() });
  await exportPick(page, 'Put on shelf');
  const shelf = page.getByLabel('Shared shelf');
  await expect(shelf.locator('.mt-shelf-row')).toHaveCount(1);
  await shelf.getByRole('button', { name: /^Remove/ }).click();
  await shelf.getByRole('button', { name: /^Remove/ }).click();
  await expect(shelf.locator('.mt-shelf-row')).toHaveCount(0);
  await expect(shelf).toContainText('The shelf is empty');
});

test('a cancelled drag on the ruler leaves no loop behind', async ({ page }) => {
  await page.goto('/toolbox/');
  await page.getByLabel('From this computer…').setInputFiles({ name: 'eight.mid', mimeType: 'audio/midi', buffer: eightBars() });
  const roll = page.locator('.mt-roll-scroll');
  const box = (await roll.boundingBox())!;
  await page.mouse.move(box.x + 140, box.y + 10);
  await page.mouse.down();
  await page.mouse.move(box.x + 400, box.y + 10, { steps: 6 });
  await roll.dispatchEvent('pointercancel');
  await page.mouse.up();
  await expect(page.getByRole('button', { name: 'Loop' })).toHaveAttribute('aria-pressed', 'false');
  // Nothing drawn either: the ruler pixel inside the dragged range is not the loop's colour.
  const canvas = page.locator('.mt-roll canvas');
  const tinted = await canvas.evaluate((c: HTMLCanvasElement) => {
    const [r, g, b] = c.getContext('2d')!.getImageData(Math.round(200 * devicePixelRatio), Math.round(10 * devicePixelRatio), 1, 1).data;
    return [r, g, b];
  });
  const plain = await canvas.evaluate((c: HTMLCanvasElement) => {
    const [r, g, b] = c.getContext('2d')!.getImageData(Math.round((c.clientWidth - 20) * devicePixelRatio), Math.round(10 * devicePixelRatio), 1, 1).data;
    return [r, g, b];
  });
  expect(tinted).toEqual(plain);
});

test('the operation filter finds operations by name or description, and / and Esc work as the conventions say', async ({ page }) => {
  await page.goto('/toolbox/');
  await page.getByLabel('From this computer…').setInputFiles({ name: 'faulty.mid', mimeType: 'audio/midi', buffer: faulty() });
  await expect(page.getByRole('region', { name: 'Summary' })).toBeVisible();
  const ops = page.locator('#side');
  const filter = page.getByRole('searchbox', { name: 'Find an operation' });

  // ] hides the Operations panel; / opens it again with the filter focused.
  await page.locator('body').click({ position: { x: 1, y: 1 } });
  await page.keyboard.press(']');
  await expect(ops).toHaveAttribute('data-collapsed', '');
  await page.keyboard.press('/');
  await expect(ops).not.toHaveAttribute('data-collapsed');
  await expect(filter).toBeFocused();

  // Only Transpose's description mentions semitones.
  await filter.fill('semitones');
  await expect(ops.locator('button.op:visible')).toHaveText(['Transpose']);
  await expect(ops.getByRole('group', { name: 'Timing' })).toBeHidden();

  await filter.fill('qUANT');
  await expect(ops.getByRole('button', { name: 'Quantize', exact: true })).toBeVisible();
  await expect(ops.getByRole('button', { name: 'Transpose', exact: true })).toBeHidden();

  await filter.fill('zzz');
  await expect(ops.locator('button.op:visible')).toHaveCount(0);
  await expect(ops.getByText('No operation matches “zzz”.')).toBeVisible();

  // The first Esc clears the field and shows everything again; the second leaves the field.
  await filter.press('Escape');
  await expect(filter).toHaveValue('');
  await expect(filter).toBeFocused();
  await expect(ops.getByRole('button', { name: 'Transpose', exact: true })).toBeVisible();
  await expect(ops.getByText('No operation matches')).toBeHidden();
  await filter.press('Escape');
  await expect(filter).not.toBeFocused();

  // Typing in the field never triggers single-key shortcuts, and the text survives picking an operation.
  await page.keyboard.press('/');
  await filter.pressSequentially('trans l b');
  await expect(page.getByRole('status', { name: 'Playback state' })).toHaveText('Stopped');
  await filter.fill('trans');
  await ops.getByRole('button', { name: 'Transpose', exact: true }).click();
  await expect(filter).toHaveValue('trans');
  await expect(ops.getByRole('region', { name: 'Transpose options' })).toBeVisible();
});

test('the status bar names a file with the extension it was opened with', async ({ page }) => {
  await page.goto('/toolbox/');
  await page.getByLabel('From this computer…').setInputFiles({ name: 'song.midi', mimeType: 'audio/midi', buffer: faulty() });
  await expect(page.locator('#status')).toContainText('song.midi · 6 notes · 2 tracks');
});

test('a result without notes shows no key hints, and the page has one h1', async ({ page }) => {
  await page.goto('/toolbox/');
  // ui-conventions §2.2: the tool name in the app bar is the page's only h1.
  await expect(page.locator('h1')).toHaveCount(1);
  // Format 0, one track holding only a tempo (120 BPM) and the end of the track.
  const noNotes = Buffer.from([
    0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 0, 0, 1, 0x01, 0xe0,
    0x4d, 0x54, 0x72, 0x6b, 0, 0, 0, 11, 0x00, 0xff, 0x51, 0x03, 0x07, 0xa1, 0x20, 0x00, 0xff, 0x2f, 0x00,
  ]);
  await page.getByLabel('From this computer…').setInputFiles({ name: 'tempo-only.mid', mimeType: 'audio/midi', buffer: noNotes });
  await expect(page.getByRole('heading', { name: 'No notes' })).toBeVisible();
  await expect(page.locator('#status .mt-shell-key')).toHaveText(['? keys']);
  await expect(page.locator('h1')).toHaveCount(1);
  // B has no hint here, so it does nothing: no switch to the edited file.
  await page.locator('body').press('b');
  await expect(page.locator('#status-message')).not.toContainText('Hearing');
  await page.getByLabel('From this computer…').setInputFiles({ name: 'faulty.mid', mimeType: 'audio/midi', buffer: faulty() });
  await expect(page.locator('#status .mt-shell-key')).toHaveCount(5);
});

test('the ? overlay lists Toolbox keys, and Getting started brings back the start card', async ({ page }) => {
  await page.goto('/toolbox/');
  await page.getByLabel('From this computer…').setInputFiles({ name: 'faulty.mid', mimeType: 'audio/midi', buffer: faulty() });
  await expect(page.locator('#status')).toContainText('faulty.mid');
  await page.locator('body').press('?');
  const overlay = page.getByRole('dialog', { name: 'Keys' });
  await expect(overlay).toBeVisible();
  // §5.1 keys Toolbox has, and §5.2's own (B, /, the roll's).
  await expect(overlay).toContainText('Play / stop');
  await expect(overlay).toContainText('Undo');
  await expect(overlay).toContainText('Hear the original or the edited file (A/B)');
  await expect(overlay).toContainText('Find an operation');
  await expect(overlay).toContainText('Duplicate the selected notes');
  await page.keyboard.press('Escape');
  await expect(overlay).toBeHidden();
  // Tooltips name the key (§5.3).
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toHaveAttribute('title', 'Undo (Ctrl+Z)');
  await expect(page.getByRole('searchbox', { name: 'Find an operation' })).toHaveAttribute('aria-keyshortcuts', '/');
  // Getting started (§3.8) shows the start card although a file is open; picking the file brings it back.
  await page.locator('body').press('?');
  await overlay.getByRole('button', { name: 'Getting started' }).click();
  await expect(page.getByRole('region', { name: 'Open a MIDI file to inspect it.' })).toBeVisible();
  await expect(page.locator('#status .mt-shell-key')).toHaveText(['? keys']);
  await page.locator('#files').getByRole('button', { name: /^faulty/ }).click();
  await expect(page.getByRole('region', { name: 'Open a MIDI file to inspect it.' })).toHaveCount(0);
  await expect(page.locator('#status .mt-shell-key')).toHaveCount(5);
});

test('Getting started ends with any change, and Ctrl+O opens the file picker of the view', async ({ page }) => {
  await page.goto('/toolbox/');
  await page.getByLabel('From this computer…').setInputFiles({ name: 'faulty.mid', mimeType: 'audio/midi', buffer: faulty() });
  await expect(page.locator('#status')).toContainText('faulty.mid');
  const start = page.getByRole('region', { name: 'Open a MIDI file to inspect it.' });
  const steps = page.getByRole('list', { name: 'Steps' });
  await page.getByRole('region', { name: 'Problems' }).getByRole('button', { name: /^Fix:/ }).first().click();
  await expect(steps.getByRole('listitem')).toHaveCount(1);
  // Playing when Getting started is asked for: playback stops, as its keys rest under the card.
  const state = page.getByRole('status', { name: 'Playback state' });
  await page.getByRole('button', { name: 'Play', exact: true }).click();
  await expect(state).toHaveText(/^Playing/);
  await page.locator('body').press('?');
  await page.getByRole('dialog', { name: 'Keys' }).getByRole('button', { name: 'Getting started' }).click();
  await expect(start).toBeVisible();
  await expect(state).toHaveText('Stopped');
  // An undone step ends the card.
  await page.locator('body').press('Control+z');
  await expect(page.locator('#status-message')).toContainText('Undone:');
  await expect(start).toHaveCount(0);
  // So does a trip to Batch and back.
  await page.locator('body').press('?');
  await page.getByRole('dialog', { name: 'Keys' }).getByRole('button', { name: 'Getting started' }).click();
  await expect(start).toBeVisible();
  await page.getByRole('button', { name: 'Batch…' }).click();
  await page.locator('#files').getByRole('button', { name: /^faulty/ }).click();
  await expect(start).toHaveCount(0);
  // Ctrl+O opens Open… (§3.5), whose button names the key (§5.3); From this computer… is the file dialog.
  await expect(page.getByRole('button', { name: 'Open…' })).toHaveAttribute('title', 'Open… (Ctrl+O)');
  await page.locator('body').press('Control+o');
  const open = page.getByRole('dialog', { name: 'Open' });
  await expect(open).toBeVisible();
  let chooser = page.waitForEvent('filechooser');
  await open.getByRole('button', { name: 'From this computer…' }).click();
  await (await chooser).setFiles({ name: 'second.mid', mimeType: 'audio/midi', buffer: faulty() });
  await expect(page.locator('#files').getByRole('button', { name: /^second/ })).toBeVisible();
  // In the Batch view it adds files to the batch.
  await page.getByRole('button', { name: 'Batch…' }).click();
  chooser = page.waitForEvent('filechooser');
  await page.locator('body').press('Control+o');
  expect(await (await chooser).element().getAttribute('aria-label')).toBe('Add files to the batch');
});

test('the Export menu: its items, why one is off, a ZIP of every result and the steps as a recipe', async ({ page }) => {
  await page.goto('/toolbox/');
  const button = page.getByRole('button', { name: 'Export', exact: true });
  await expect(button).toHaveAttribute('aria-haspopup', 'menu');
  await button.click();
  const menu = page.getByRole('menu', { name: 'Export' });
  // §8.6 #3: the four items, Put on shelf last; with no file each says why it is off.
  await expect(menu.getByRole('menuitem')).toHaveText(['File as MIDI (.mid)', 'All results as ZIP', 'Recipe (.mtrecipe)', 'Put on shelf']);
  await expect(menu.getByRole('menuitem', { name: 'File as MIDI (.mid)' })).toHaveAttribute('title', 'Nothing to export yet: open a file.');
  await page.keyboard.press('Escape');
  // The old buttons are gone from the tool bar.
  await expect(page.locator('.mt-shell-toolbar').getByRole('button', { name: /^Export all|^Put on shelf/ })).toHaveCount(0);

  await page.getByLabel('From this computer…').setInputFiles({ name: 'faulty.mid', mimeType: 'audio/midi', buffer: faulty() });
  await expect(page.locator('#status')).toContainText('faulty.mid');
  await button.click();
  await expect(menu.getByRole('menuitem', { name: 'All results as ZIP' })).toHaveAttribute('title', 'One result only: export it as a MIDI file.');
  await expect(menu.getByRole('menuitem', { name: 'Recipe (.mtrecipe)' })).toHaveAttribute('title', 'No steps yet: apply an operation first.');
  await page.keyboard.press('Escape');

  // Eight bars split every 4 give two results: the ZIP holds both, and the recipe holds the step.
  await page.getByLabel('From this computer…').setInputFiles({ name: 'eight.mid', mimeType: 'audio/midi', buffer: eightBars() });
  await expect(page.locator('#status')).toContainText('eight.mid');
  await page.getByRole('button', { name: 'Split every N bars', exact: true }).click();
  await page.getByRole('region', { name: 'Split every N bars options' }).getByRole('button', { name: 'Apply' }).click();
  await expect(page.getByRole('group', { name: 'Outputs' })).toBeVisible();
  const [zip] = await Promise.all([page.waitForEvent('download'), exportPick(page, 'All results as ZIP')]);
  expect(zip.suggestedFilename()).toBe('eight-edited.zip');
  // A ZIP stores each name in the clear: one edited file per four bars.
  const zipText = readFileSync((await zip.path())!).toString('latin1');
  expect(zipText).toContain('eight-bars1-4-edited.mid');
  expect(zipText).toContain('eight-bars5-8-edited.mid');
  const [rec] = await Promise.all([page.waitForEvent('download'), exportPick(page, 'Recipe (.mtrecipe)')]);
  expect(rec.suggestedFilename()).toBe('eight.mtrecipe');
  const recipe = JSON.parse(readFileSync((await rec.path())!, 'utf8'));
  expect(recipe.kind).toBe('recipe');
  expect(recipe.steps).toHaveLength(1);
  expect(recipe.steps[0]).toMatchObject({ op: 'splitEveryBars', bars: 4 });

  // With the start card in front, files are open: every item says to pick one under Files.
  await page.locator('body').press('?');
  await page.getByRole('dialog', { name: 'Keys' }).getByRole('button', { name: 'Getting started' }).click();
  await button.click();
  for (const label of ['File as MIDI (.mid)', 'All results as ZIP', 'Recipe (.mtrecipe)']) {
    await expect(menu.getByRole('menuitem', { name: label })).toHaveAttribute('title', 'Pick a file under Files to export it.');
  }
  await expect(menu.getByRole('menuitem', { name: 'Put on shelf' })).toHaveAttribute('title', 'Pick a file under Files to put it on the shelf.');
});

// ui-conventions §3.5: every file dropped anywhere on the page opens, as Open… does; a file Toolbox can't read is refused.
test('a drop anywhere opens every .mid in it, and a file of another type is refused', async ({ page }) => {
  await page.goto('/toolbox/');
  const drop = (names: string[], on: string) =>
    page.evaluate(([names, bytes, on]) => {
      const dt = new DataTransfer();
      for (const n of names as string[]) dt.items.add(new File([new Uint8Array(bytes as number[])], n));
      const el = document.querySelector(on as string)!;
      for (const type of ['dragenter', 'dragover', 'drop']) el.dispatchEvent(new DragEvent(type, { dataTransfer: dt, bubbles: true, cancelable: true }));
    }, [names, [...faulty()], on] as const);
  const opened = page.getByRole('list', { name: 'Opened files' }).getByRole('listitem');
  const status = page.locator('#status-message');

  // Two at once, on the app bar, outside the main area: both open, the last one is shown.
  await drop(['one.mid', 'two.midi'], 'header.mt-shell-appbar');
  await expect(opened).toHaveCount(2);
  await expect(page.locator('#status')).toContainText('two.midi · ');
  await expect(status).not.toHaveAttribute('data-error');

  // A text file opens nothing and says so as an error.
  await drop(['notes.txt'], '#main');
  await expect(status).toHaveAttribute('data-error', /.*/);
  await expect(opened).toHaveCount(2);

  // Two through Open… → From this computer… open the same way.
  await page.getByRole('button', { name: 'Open…' }).click();
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('dialog', { name: 'Open' }).getByRole('button', { name: 'From this computer…' }).click();
  await (await chooser).setFiles([
    { name: 'three.mid', mimeType: 'audio/midi', buffer: faulty() },
    { name: 'four.mid', mimeType: 'audio/midi', buffer: faulty() },
  ]);
  await expect(opened).toHaveCount(4);
  await expect(page.locator('#status')).toContainText('four.mid · ');
  // Focus comes back to Open… (packages/ui) and stays there after the page renders the new files.
  await expect(page.getByRole('button', { name: 'Open…' })).toBeFocused();
});

// A file from a device opened through Open… → From the shelf keeps its device and slot, so it can go back: putting it
// on the shelf again carries them. The entry is seeded through Open…'s test hook, never the shelf's storage.
test('a device file opened through Open… → From the shelf keeps its device and slot', async ({ page }) => {
  type Hook = { miditools: { open: { test: { seedShelf(f: unknown): Promise<void> } } } };
  await page.goto('/toolbox/');
  await page.evaluate((bytes) => (window as unknown as Hook).miditools.open.test.seedShelf({
    name: 'pattern.mid', source: 'librarian', data: new Uint8Array(bytes), device: { profile: 'tr8s', alias: 'Studio TR' }, slot: 'A07',
  }), [...faulty()]);
  await page.getByRole('button', { name: 'Open…' }).click();
  const open = page.getByRole('dialog', { name: 'Open' });
  await open.getByRole('region', { name: 'From the shelf' }).locator('.mt-shelf-row', { hasText: 'pattern.mid' }).getByRole('button', { name: 'Open' }).click();
  await expect(page.locator('#status')).toContainText('pattern.mid · ');

  await exportPick(page, 'Put on shelf');
  const rows = page.getByLabel('Shared shelf').locator('.mt-shelf-row', { hasText: 'Toolbox' });
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText('Studio TR');
  await expect(rows).toContainText('A07');
});

// Files opened together: a file that can't be read keeps its error after the next file opens.
test('several files at once: a file that can not be read is still named after the others open', async ({ page }) => {
  await page.goto('/toolbox/');
  await page.evaluate((good) => {
    const dt = new DataTransfer();
    dt.items.add(new File([new TextEncoder().encode('not a MIDI file')], 'broken.mid'));
    dt.items.add(new File([new Uint8Array(good)], 'good.mid'));
    for (const type of ['dragenter', 'dragover', 'drop']) document.body.dispatchEvent(new DragEvent(type, { dataTransfer: dt, bubbles: true, cancelable: true }));
  }, [...faulty()]);
  await expect(page.getByRole('list', { name: 'Opened files' }).getByRole('listitem')).toHaveCount(1);
  // The status line moves on to the good file; the notice keeps the failure until it is dismissed.
  const notice = page.locator('#notice .mt-notice');
  await expect(notice).toHaveAttribute('data-notice-id', 'open-failed');
  await expect(notice).toHaveAttribute('data-kind', 'problem');
  await expect(notice).toContainText('A file could not be opened.');
  await expect(notice).toContainText('Could not open broken.mid');
  await notice.getByRole('button', { name: /dismiss/i }).click();
  await expect(page.locator('#notice .mt-notice')).toHaveCount(0);

  // After a dismissal, new failures show again: two files, the first one's reason and the other's name.
  await page.evaluate(() => {
    const dt = new DataTransfer();
    for (const n of ['bad-a.mid', 'bad-b.mid']) dt.items.add(new File([new TextEncoder().encode('not a MIDI file')], n));
    for (const type of ['dragenter', 'dragover', 'drop']) document.body.dispatchEvent(new DragEvent(type, { dataTransfer: dt, bubbles: true, cancelable: true }));
  });
  await expect(notice).toContainText('2 files could not be opened.');
  await expect(notice).toContainText('Could not open bad-a.mid');
  await expect(notice).toContainText('Also: bad-b.mid.');

  // In the Batch view too, and once per file: the same file failing twice is one entry.
  await notice.getByRole('button', { name: /dismiss/i }).click();
  await page.getByRole('button', { name: 'Batch…' }).click();
  for (let i = 0; i < 2; i++) {
    await page.evaluate(() => {
      const dt = new DataTransfer();
      dt.items.add(new File([new TextEncoder().encode('not a MIDI file')], 'bad-a.mid'));
      for (const type of ['dragenter', 'dragover', 'drop']) document.body.dispatchEvent(new DragEvent(type, { dataTransfer: dt, bubbles: true, cancelable: true }));
    });
    await expect(page.locator('#status-message')).toContainText('Could not open bad-a.mid');
  }
  await expect(notice).toContainText('A file could not be opened.');
  await expect(notice).not.toContainText('Also:');
});
