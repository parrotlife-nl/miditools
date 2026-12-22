import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { bassline, drumLoop, smf } from '../tests/fixtures/build';

// Verovio draws each page as an <svg class="definition-scale"> inside an outer <svg>; a note head proves real engraving.
async function expectNotation(page: Page) {
  const score = page.locator('#score');
  await expect(score.locator('svg').first()).toBeVisible({ timeout: 30_000 });
  await expect(score.locator('g.note').first()).toBeAttached();
}

/** Picks an input in the MIDI chip's popover, as the user would, and closes the popover. '' is `Choose…`. */
async function pickInput(page: Page, label: string) {
  await page.getByRole('button', { name: /^MIDI: / }).click();
  const input = page.getByRole('dialog', { name: 'MIDI devices' }).getByLabel('Input', { exact: true });
  if (label) await input.selectOption({ label });
  else await input.selectOption('');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'MIDI devices' })).toBeHidden();
}

/** Opens the Export menu and finds one of its items. */
async function exportItem(page: Page, name: string) {
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  return page.getByRole('menu', { name: 'Export' }).getByRole('menuitem', { name, exact: true });
}

test('records the demo sequencer and engraves it', async ({ page }) => {
  await page.goto('/score/');
  // The demo input is always offered, with or without Web MIDI, so no hardware or permission is involved.
  await pickInput(page, 'Demo sequencer (simulated)');
  await page.getByRole('button', { name: 'Record' }).click();
  // The demo sends Start on its own; the live piano roll appears once the take is running.
  await expect(page.locator('#roll')).toBeVisible({ timeout: 10_000 });
  // Two full bars give the transcription enough notes; the position readout (bar:beat) says when they are in.
  await expect(page.getByLabel('Position (bar:beat)')).toHaveText(/^([3-9]|\d{2,}):/, { timeout: 20_000 });
  await page.getByRole('button', { name: 'Stop' }).click();
  await expect(page.locator('#status-message')).toContainText(/Recorded .*Transcribed [1-9]\d* bars/);
  await expectNotation(page);
});

test('a take without clock gets its tempo and bar 1 from the notes, once the user confirms', async ({ page }) => {
  await page.goto('/score/');
  await expect(page.locator('#inspector')).toBeVisible();
  // No simulated input plays without clock, so the take goes in through the app the way stopRecording hands it on:
  // Record pressed at 9 s with the BPM at 120, the player starting at 10 s at 96 BPM, bass on each downbeat.
  await page.evaluate(() => {
    const beat = 60000 / 96;
    const events: { t: number; bytes: number[] }[] = [];
    for (let bar = 0; bar < 16; bar++)
      for (const [b, p, v] of [[0, 40, 110], [0, 64, 80], [1, 67, 80], [1.5, 65, 80], [2, 64, 80], [3, 62, 80], [3.5, 60, 80]]) {
        const t = 10000 + (bar * 4 + b) * beat + ((bar * 7 + b * 3) % 5) * 2;
        events.push({ t, bytes: [0x90, p, v] }, { t: t + beat * 0.4, bytes: [0x80, p, 0] });
      }
    events.sort((a, b) => a.t - b.t);
    const raw = { source: 'live' as const, events, timing: { clock: false, bpm: 120, origin: 9000, stop: 10000 + 64 * beat }, label: 'free take' };
    const app = (window as unknown as { miditools: { raw: unknown; estimateTempo(r: unknown): void; retranscribe(fresh: boolean): void } }).miditools;
    app.raw = raw;
    app.estimateTempo(raw);
    app.retranscribe(true);
  });
  await expectNotation(page);
  const inspector = page.locator('#inspector');
  await expect(inspector).toContainText(/From the notes: ♩ = 9[56](\.\d)?, bar 1 on the first strong beat\./);
  // Half and double are one click away.
  await expect(inspector.getByRole('button', { name: /or ♩ = 4[78]/ })).toBeVisible();
  await inspector.getByRole('button', { name: 'Use this tempo' }).click();
  await expect(inspector).not.toContainText('From the notes');
  await expect(page.locator('#score g.tempo').first()).toContainText(/= 9[56]/);
  // The recorded timing can come back, and the offer with it.
  await inspector.getByRole('button', { name: 'Use the recorded timing' }).click();
  await expect(inspector).toContainText('From the notes: ♩ = 9');
  await expect(page.locator('#score g.tempo').first()).toContainText('= 120');
  await expectNotation(page);
});

test('opens a MIDI file and engraves it', async ({ page }) => {
  await page.goto('/score/');
  await page.locator('input[type=file]').setInputFiles({ name: 'bassline.mid', mimeType: 'audio/midi', buffer: Buffer.from(bassline()) });
  await expect(page.locator('#status-message')).toContainText('Opened bassline.mid');
  await expectNotation(page);
  // The shared base CSS draws the primary button bold (DESIGN.md, Buttons); Score's own rules don't reset it.
  await (await exportItem(page, 'Score as PDF…')).click();
  await expect(page.getByRole('button', { name: 'Save PDF' })).toHaveCSS('font-weight', '600');
});

test('a detected key change is proposed and applied with one click', async ({ page }) => {
  await page.goto('/score/');
  // 20 bars walking G major's scale, then 12 walking E♭ major's.
  const major = [0, 2, 4, 5, 7, 9, 11];
  const walk = [0, 2, 4, 0, 1, 3, 5, 4, 6, 4, 2, 0, 3, 1, 6, 0];
  const notes = Array.from({ length: 32 * 4 }, (_, i) => {
    const tonic = i < 20 * 4 ? 7 : 3;
    return { ch: 0, p: 60 + ((tonic + major[walk[i % walk.length]]) % 12), on: i * 480, len: 470 };
  });
  await page.locator('input[type=file]').setInputFiles({ name: 'modulates.mid', mimeType: 'audio/midi', buffer: Buffer.from(smf(notes)) });
  await expectNotation(page);
  const inspector = page.locator('#inspector');
  await expect(inspector).toContainText('Key change at bar 21: E♭ major?');
  await inspector.getByRole('button', { name: 'Change to E♭ major' }).click();
  await expect(inspector).not.toContainText('Key change at bar 21');
  await page.keyboard.press('Control+z');
  await expect(inspector).toContainText('Key change at bar 21: E♭ major?');
  await expectNotation(page);
});

test('grace notes are selected and deleted, and a trill is toggled, with undo', async ({ page }) => {
  await page.goto('/score/');
  // C D (grace E♭) E F in quarters, then a whole-note G tied into bar 3.
  const notes = [
    { ch: 0, p: 60, on: 0, len: 470 }, { ch: 0, p: 62, on: 480, len: 470 }, { ch: 0, p: 63, on: 925, len: 30 },
    { ch: 0, p: 64, on: 960, len: 470 }, { ch: 0, p: 65, on: 1440, len: 470 }, { ch: 0, p: 67, on: 1920, len: 2870 },
  ];
  await page.locator('input[type=file]').setInputFiles({ name: 'grace.mid', mimeType: 'audio/midi', buffer: Buffer.from(smf(notes)) });
  await expectNotation(page);
  const inspector = page.locator('#inspector');
  // Select D, then → reaches the grace note.
  await page.locator('#score g.measure').first().locator('g.note').nth(1).dispatchEvent('click');
  await expect(inspector).toContainText('D4, quarter');
  await page.keyboard.press('ArrowRight');
  await expect(inspector).toContainText(/[DE][♯♭]4, grace note/);
  await expect(inspector.getByRole('button', { name: 'Quarter' })).toHaveCount(0);
  const before = await page.locator('#score g.note').count();
  await page.keyboard.press('Delete');
  await expect(page.locator('#score g.note')).toHaveCount(before - 1);
  await expect(inspector).toContainText('E4, quarter');
  await page.keyboard.press('Control+z');
  await expect(page.locator('#score g.note')).toHaveCount(before);
  // Deleting E takes its grace along, and the rest left there is selected, so a second Delete changes nothing.
  await page.locator('#score g.measure').first().locator('g.note').nth(3).dispatchEvent('click');
  await expect(inspector).toContainText('E4, quarter');
  await page.keyboard.press('Delete');
  await expect(page.locator('#score g.note')).toHaveCount(before - 2);
  await expect(inspector).toContainText('Rest, quarter');
  await page.keyboard.press('Delete');
  await expect(page.locator('#score g.note')).toHaveCount(before - 2);
  await page.keyboard.press('Control+z');
  await expect(page.locator('#score g.note')).toHaveCount(before);
  // Trill on the tied G: the button turns on and a trill is drawn; undo takes it away.
  await page.locator('#score g.measure').nth(1).locator('g.note').first().dispatchEvent('click');
  await expect(inspector).toContainText('G4, whole');
  await inspector.getByRole('button', { name: 'Trill' }).click();
  await expect(page.locator('#score g.trill')).toHaveCount(1);
  const trill = inspector.getByRole('button', { name: 'Trill' });
  await expect(trill).toHaveAttribute('aria-pressed', 'true');
  // The pressed look comes from the shared base CSS (@miditools/ui/base.css): the --line fill.
  const fill = await trill.evaluate((b) => {
    const probe = document.createElement('div');
    probe.style.background = 'var(--line)';
    document.body.append(probe);
    const want = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return [getComputedStyle(b).backgroundColor, want];
  });
  expect(fill[0]).toBe(fill[1]);
  await page.keyboard.press('Control+z');
  await expect(page.locator('#score g.trill')).toHaveCount(0);
  await page.keyboard.press('w');
  await expect(page.locator('#score g.trill')).toHaveCount(1);
  await expectNotation(page);
});

test('keys follow the shared map: K metronome, Esc closes then deselects, Space keeps its meaning on a focused control', async ({ page }) => {
  await page.goto('/score/');
  await page.locator('input[type=file]').setInputFiles({ name: 'bassline.mid', mimeType: 'audio/midi', buffer: Buffer.from(bassline()) });
  await expectNotation(page);
  const metronome = page.getByRole('button', { name: 'Metronome' });
  const before = await metronome.getAttribute('aria-pressed');
  // M is the marker key (UI conventions §5.1); K is the metronome.
  await page.keyboard.press('m');
  await expect(metronome).toHaveAttribute('aria-pressed', before!);
  await page.keyboard.press('k');
  await expect(metronome).toHaveAttribute('aria-pressed', before === 'true' ? 'false' : 'true');
  // A key dispatched on the document itself (no element target) is handled too, without a page error.
  const errors: string[] = [];
  page.on('pageerror', (err) => errors.push(err.message));
  await page.evaluate(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k' })));
  await expect(metronome).toHaveAttribute('aria-pressed', before!);
  expect(errors).toEqual([]);
  // Esc closes the open panel view first, then clears the selection.
  const nothing = page.locator('#inspector').getByText('Click a note or rest.');
  const pdfView = page.locator('#inspector').getByRole('heading', { name: 'PDF', exact: true });
  await page.locator('#score g.note').first().dispatchEvent('click');
  await expect(nothing).toHaveCount(0);
  await (await exportItem(page, 'Score as PDF…')).click();
  await expect(pdfView).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(pdfView).toHaveCount(0);
  await expect(nothing).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(nothing).toHaveCount(1);
  // Space on a focused button presses it instead of playing; on a transport button it plays.
  const play = page.getByRole('button', { name: 'Play' });
  const open = page.getByRole('button', { name: 'Open…' });
  await open.focus();
  await page.keyboard.press(' ');
  await expect(open).toHaveAttribute('aria-expanded', 'true');
  await expect(play).toHaveAttribute('aria-pressed', 'false');
  await page.keyboard.press('Escape');
  await expect(open).toHaveAttribute('aria-expanded', 'false');
  await page.getByRole('button', { name: 'Stop' }).focus();
  await page.keyboard.press(' ');
  await expect(play).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Escape');
  await expect(play).toHaveAttribute('aria-pressed', 'false');
});

test('? shows the key map: shared keys under Everywhere, Score keys under Score, titles and status hints from the same map', async ({ page }) => {
  type Row = { column: string; keys: string[]; action: string };
  type Hook = { miditools: { keys: { test: { rows(): Row[]; list(): { id: string; keys: string[] }[] } } } };
  const rows = () => page.evaluate(() => (window as unknown as Hook).miditools.keys.test.rows());
  await page.goto('/score/');
  // Idle without a score: record and the metronome, then the overlay's own hint.
  await expect(page.locator('#status .mt-shell-key')).toHaveText(['R record', 'K metronome', '? keys']);
  const metronome = page.getByRole('button', { name: 'Metronome' });
  await expect(metronome).toHaveAttribute('title', 'Metronome: clicks while recording and playing (K)');
  await expect(metronome).toHaveAttribute('aria-keyshortcuts', 'K');
  await expect(page.getByRole('button', { name: 'Record' })).toHaveAttribute('title', 'Record (R)');
  await expect(page.getByRole('button', { name: 'Undo' })).toHaveAttribute('title', 'Undo (Ctrl+Z)');
  // ui-conventions §3.5: Open… carries §5.1's open key.
  await expect(page.getByRole('button', { name: 'Open…' })).toHaveAttribute('title', 'Open… (Ctrl+O)');

  const overlay = page.getByRole('dialog', { name: 'Keys' });
  await page.keyboard.press('?');
  await expect(overlay).toBeVisible();
  await expect(overlay.getByRole('heading', { name: 'Everywhere' })).toBeVisible();
  await expect(overlay.getByRole('heading', { name: 'Score' })).toBeVisible();
  const all = await rows();
  // §5.1's keys in its order (their words are the shared map's), with Score's own words where it refines them.
  expect(all.filter((r) => r.column === 'Everywhere').map((r) => r.keys)).toEqual([
    ['Space'], ['R'], ['Esc'], ['L'], ['K'], ['Home'], ['Ctrl+Z'], ['Ctrl+Shift+Z', 'Ctrl+Y'], ['Ctrl+O'], ['?'], ['[', ']'],
    ['←', '→'], ['↑'], ['↓'], ['Delete', 'Backspace'],
  ]);
  expect(all.filter((r) => r.column === 'Everywhere').slice(11).map((r) => r.action)).toEqual(['Select note', 'Semitone up', 'Semitone down', 'Turn into a rest']);
  // No M: Score has no markers (ui-conventions §5.1).
  expect(all.some((r) => r.keys.includes('M'))).toBe(false);
  expect(all.filter((r) => r.column === 'Score')).toEqual([
    ['Ctrl+↑', 'Octave up'], ['Ctrl+↓', 'Octave down'], ['Alt+↑ Alt+↓', 'Staff'],
    ['1', '16th'], ['2', '8th'], ['3', 'Quarter'], ['4', 'Half'], ['5', 'Whole'],
    ['.', 'Dot'], ['T', 'Tie'], ['J', 'Respell'], ['N', 'Enter note'],
    ['A', 'Accent'], ['S', 'Staccato'], ['W', 'Trill'], ['G', 'Ghost'], ['V', 'Voice'],
  ].map(([keys, action]) => ({ column: 'Score', keys: keys.split(' '), action })));
  // The overlay shows the same rows: one <kbd> per key; five durations on 1–5, nothing on 6.
  await expect(overlay.locator('kbd')).toHaveCount(all.reduce((n, r) => n + r.keys.length, 0));
  await expect(overlay.locator('kbd', { hasText: /^6$/ })).toHaveCount(0);
  await expect(overlay.locator('kbd', { hasText: /^5$/ })).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(overlay).toBeHidden();

  // With a score: play, record, select and undo; the selected note's buttons carry their keys.
  await page.locator('input[type=file]').setInputFiles({ name: 'bassline.mid', mimeType: 'audio/midi', buffer: Buffer.from(bassline()) });
  await expectNotation(page);
  await expect(page.locator('#status .mt-shell-key')).toHaveText(['Space play', 'R record', '←/→ select note', 'Ctrl+Z undo', '? keys']);
  await page.locator('#score g.note').first().dispatchEvent('click');
  const inspector = page.locator('#inspector');
  await expect(inspector.getByRole('button', { name: 'Whole' })).toHaveAttribute('title', 'Whole (5)');
  const down = inspector.getByRole('button', { name: '↓', exact: true });
  await expect(down).toHaveAttribute('title', 'Semitone down (↓)');
  await expect(down).toHaveAttribute('aria-keyshortcuts', 'ArrowDown');
  await expect(inspector.getByRole('button', { name: 'Delete' })).toHaveAttribute('title', 'Make it a rest (Delete)');

  // The keys act through the map: 6 is no duration, 5 makes the selected note whole.
  const whole = inspector.getByRole('button', { name: 'Whole' });
  await expect(whole).toHaveAttribute('aria-pressed', 'false');
  await page.keyboard.press('6');
  await expect(whole).toHaveAttribute('aria-pressed', 'false');
  await page.keyboard.press('5');
  await expect(whole).toHaveAttribute('aria-pressed', 'true');
});

test('L toggles the loop and Home goes back to bar 1', async ({ page }) => {
  await page.goto('/score/');
  await page.locator('input[type=file]').setInputFiles({ name: 'bassline.mid', mimeType: 'audio/midi', buffer: Buffer.from(bassline()) });
  await expectNotation(page);
  const status = page.locator('#status');
  const loop = page.getByRole('button', { name: 'Loop' });
  const startBar = () => page.evaluate(() => (window as unknown as { miditools: { startBar: number } }).miditools.startBar);
  await page.locator('#score g.measure').nth(1).dispatchEvent('click');
  await expect(status).toContainText('Play from bar 2.');
  expect(await startBar()).toBe(1);
  await page.keyboard.press('Home');
  await expect(status).toContainText('Play from bar 1.');
  expect(await startBar()).toBe(0);
  await page.keyboard.press('l');
  await expect(loop).toHaveAttribute('aria-pressed', 'true');
  await expect(loop).toHaveAttribute('title', 'Loop bars 1–2 (L or click to clear)');
  await page.keyboard.press('Home');
  await expect(status).toContainText('Play from bar 1, the start of the loop.');
  await page.keyboard.press('L');
  await expect(loop).toHaveAttribute('aria-pressed', 'false');
  // Home while playing changes nothing; Esc stops.
  await page.locator('#score g.measure').nth(1).dispatchEvent('click');
  await page.keyboard.press(' ');
  await expect(page.getByRole('button', { name: 'Play' })).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Home');
  expect(await startBar()).toBe(1);
  await page.keyboard.press('Escape');
  // On a focused select, Home picks its first option and leaves the start bar alone.
  const countIn = page.getByLabel('Count-in');
  await countIn.focus();
  await page.keyboard.press('Home');
  await expect(countIn).toHaveValue('0');
  expect(await startBar()).toBe(1);
});

test('the Count-in select offers None, 1 bar and 2 bars, and keeps the choice', async ({ page }) => {
  await page.goto('/score/');
  const countIn = page.getByLabel('Count-in');
  await expect(countIn.locator('option')).toHaveText(['None', '1 bar', '2 bars']);
  await expect(countIn).toHaveValue('1');
  await countIn.selectOption({ label: '2 bars' });
  // The tool bar is drawn again on every transport change; the choice stays.
  await page.getByRole('button', { name: 'Metronome' }).click();
  await expect(page.getByLabel('Count-in')).toHaveValue('2');
});

test('two voices on a staff: the lower voice is selected and edited, and notes move between voices', async ({ page }) => {
  await page.goto('/score/');
  // Bar 1: a held whole-note C4 under moving quarters; bar 2: one line of quarters.
  const notes = [
    { ch: 0, p: 60, on: 0, len: 1900 },
    ...[64, 65, 67, 69].map((p, i) => ({ ch: 0, p, on: i * 480, len: 470 })),
    ...[72, 71, 69, 67].map((p, i) => ({ ch: 0, p, on: 1920 + i * 480, len: 470 })),
  ];
  await page.locator('input[type=file]').setInputFiles({ name: 'lines.mid', mimeType: 'audio/midi', buffer: Buffer.from(smf(notes)) });
  await expectNotation(page);
  const bar = (n: number) => page.locator('#score g.measure').nth(n);
  await expect(bar(0).locator('g.layer')).toHaveCount(1);
  await page.locator('#channels').getByRole('checkbox', { name: 'Two voices' }).check();
  await expect(bar(0).locator('g.layer')).toHaveCount(2);
  const inspector = page.locator('#inspector');
  await bar(0).locator('g.layer').nth(1).locator('g.note').first().dispatchEvent('click');
  await expect(inspector).toContainText('C4, whole');
  await expect(inspector).toContainText('lower voice');
  await page.keyboard.press('ArrowDown');
  await expect(inspector).toContainText('B3, whole');
  // The upper voice is busy over the whole bar.
  await page.keyboard.press('v');
  await expect(page.locator('#status-message')).toContainText('The upper voice already has a note there.');
  // In bar 2, the second quarter goes down to a new lower voice, and comes back with undo.
  await bar(1).locator('g.note').nth(1).dispatchEvent('click');
  await expect(inspector).toContainText('B4, quarter');
  await inspector.getByRole('button', { name: 'To lower voice' }).click();
  await expect(inspector).toContainText('lower voice');
  await expect(bar(1).locator('g.layer')).toHaveCount(2);
  await page.keyboard.press('Control+z');
  await expect(bar(1).locator('g.layer')).toHaveCount(1);
  await expectNotation(page);
});

test('the shared shelf: put the score on it, open it back, delete the saved project', async ({ page }) => {
  await page.goto('/score/');
  await page.locator('input[type=file]').setInputFiles({ name: 'bassline.mid', mimeType: 'audio/midi', buffer: Buffer.from(bassline()) });
  await expectNotation(page);
  await (await exportItem(page, 'Put score on shelf')).click();
  await expect(page.locator('#status-message')).toContainText('bassline.mid');
  await expect(page.locator('#status-message')).toContainText('is on the shelf');

  // The shelf is in Open… (ui-conventions §3.5), filtered to what Score opens.
  await page.getByRole('button', { name: 'Open…' }).click();
  const shelf = page.getByRole('dialog', { name: 'Open' });
  await expect(shelf.locator('.mt-shelf-row', { hasText: 'bassline.mid' })).toContainText('Score');
  // A score is open, so opening from the shelf asks before replacing it.
  const shelfAsked: string[] = [];
  page.once('dialog', (d) => { shelfAsked.push(d.message()); void d.accept(); });
  await shelf.getByRole('button', { name: 'Open bassline.mid' }).click();
  await expect(page.locator('#status-message')).toContainText('Opened bassline.mid');
  expect(shelfAsked).toEqual(['Open bassline.mid? The current recording and score will be replaced.']);
  await expect(shelf).toBeHidden();
  await expectNotation(page);
  // Opening a file goes back to the Selection view, title and all.
  await expect(page.locator('#inspector').getByRole('heading', { name: 'Selection', exact: true })).toBeVisible();

  // The auto-saved project shows in Score's storage view, in ⚙ (the open popover follows each save), and can be
  // deleted there, even while the save queued by opening from the shelf is still to come.
  await page.getByRole('button', { name: 'Settings' }).click();
  await expect(page.getByRole('dialog', { name: 'Score settings' }).locator('.mt-storage-row[data-ns="score"]')).toBeVisible();
  await page.getByRole('button', { name: 'Delete your Score projects…' }).click();
  await page.getByRole('button', { name: 'Delete your Score projects now' }).click();
  await expect(page.locator('#status-message')).toContainText('Deleted the saved project');
  await expect(page.locator('.mt-storage-row[data-ns="score"]')).toHaveCount(0);
});

test('a score saved as MusicXML opens again as notation', async ({ page }) => {
  await page.goto('/score/');
  await page.locator('input[type=file]').setInputFiles({ name: 'bassline.mid', mimeType: 'audio/midi', buffer: Buffer.from(bassline()) });
  await expectNotation(page);
  const musicXml = await exportItem(page, 'Score as MusicXML');
  const [dl] = await Promise.all([page.waitForEvent('download'), musicXml.click()]);
  const xml = await (await dl.createReadStream()).toArray();
  const asked: string[] = [];
  page.once('dialog', (d) => { asked.push(d.message()); void d.accept(); });
  await page.locator('input[type=file]').setInputFiles({ name: 'bassline.musicxml', mimeType: 'application/xml', buffer: Buffer.concat(xml) });
  await expect(page.locator('#status-message')).toContainText(/Opened bassline\.musicxml: 1 part, \d+ bars/);
  expect(asked).toEqual(['Open bassline.musicxml? The current recording and score will be replaced.']);
  await expectNotation(page);
  // No recording behind it: nothing to re-transcribe, and no recording to export as played.
  await expect(page.locator('#inspector').getByText('Grid', { exact: true })).toHaveCount(0);
  const played = await exportItem(page, 'Recording as MIDI file');
  await expect(played).toHaveAttribute('aria-disabled', 'true');
  await expect(played).toHaveAttribute('title', 'No recording behind this score: it was opened as notation.');
});

// ui-conventions §2.3 group 7 and §3.5, §8.1 #5: Open… (with the shelf), Export (Score as PDF… in the right panel),
// ⚙ with New, and a drop anywhere on the page.
test('group 7: Open… with the shelf, Export with Score as PDF…, ⚙ with New, and a file dropped on the page', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/score/');
  const status = page.locator('#status-message');
  const openBtn = page.getByRole('button', { name: 'Open…' });
  const exportBtn = page.getByRole('button', { name: 'Export', exact: true });
  const gearBtn = page.getByRole('button', { name: 'Settings' });
  // The tool bar is one row at 1280px (§2.3): group 7 sits level with the transport, and New and Shelf are gone.
  // Controls of different heights are centred on the row, so the centres are compared, not the tops.
  const middle = async (b: ReturnType<Page['getByRole']>) => {
    const box = (await b.boundingBox())!;
    return box.y + box.height / 2;
  };
  expect(Math.abs((await middle(gearBtn)) - (await middle(page.getByRole('button', { name: 'Record' }))))).toBeLessThan(2);
  await expect(page.locator('.mt-shell-toolbar').getByRole('button', { name: 'New', exact: true })).toHaveCount(0);
  await expect(page.locator('.mt-shell-toolbar').getByRole('button', { name: 'Shelf', exact: true })).toHaveCount(0);

  // With no recording and no score: Export is disabled and ⚙'s New too.
  await expect(exportBtn).toBeDisabled();
  await gearBtn.click();
  const settings = page.getByRole('dialog', { name: 'Score settings' });
  await expect(settings.getByRole('button', { name: 'New', exact: true })).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(settings).toBeHidden();

  // A file dragged over the page shows the drop line; dropped, it opens. One Score can't read is refused.
  const bytes = [...bassline()];
  const drag = (type: string, name: string) =>
    page.evaluate(([type, name, bytes]) => {
      const dt = new DataTransfer();
      dt.items.add(new File([new Uint8Array(bytes as number[])], name as string));
      document.getElementById('main')!.dispatchEvent(new DragEvent(type as string, { dataTransfer: dt, bubbles: true, cancelable: true }));
    }, [type, name, bytes] as const);
  await drag('dragenter', 'bassline.mid');
  await expect(page.getByText('Drop to open .mid, .midi, .musicxml, .mxl, .xml and .mtproj files')).toBeVisible();
  await drag('drop', 'notes.txt');
  await expect(status).toHaveText('Error: Score opens .mid, .midi, .musicxml, .mxl, .xml and .mtproj files.');
  await expect(page.getByText('Drop to open .mid, .midi, .musicxml, .mxl, .xml and .mtproj files')).toBeHidden();
  await drag('drop', 'bassline.mid');
  await expect(status).toHaveText('Opened bassline.mid.');
  await expectNotation(page);

  // Export: Score's files, then Put score on shelf after a separator.
  await exportBtn.click();
  const menu = page.getByRole('menu', { name: 'Export' });
  await expect(menu.getByRole('menuitem')).toHaveText(['Score as PDF…', 'Score as MIDI file', 'Recording as MIDI file', 'Score as MusicXML', 'Project (.mtproj)', 'Put score on shelf']);
  await expect(menu.getByRole('separator')).toHaveCount(1);
  const [dl] = await Promise.all([page.waitForEvent('download'), menu.getByRole('menuitem', { name: 'Score as MIDI file' }).click()]);
  expect(dl.suggestedFilename()).toBe('bassline.mid');
  await expect(menu).toBeHidden();
  // Score as PDF… opens the PDF options in the right panel; Back returns to the score's settings.
  await (await exportItem(page, 'Score as PDF…')).click();
  const inspector = page.locator('#inspector');
  await expect(inspector.getByRole('heading', { name: 'PDF', exact: true })).toBeVisible();
  await expect(inspector.getByRole('button', { name: 'Save PDF' })).toBeVisible();
  await inspector.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(inspector.getByRole('heading', { name: 'Selection', exact: true })).toBeVisible();
  await (await exportItem(page, 'Put score on shelf')).click();
  await expect(status).toContainText('bassline.mid');

  // Open…: From this computer… (the file dialog), and the shelf listing what Score put there.
  await openBtn.click();
  const open = page.getByRole('dialog', { name: 'Open' });
  await expect(open.getByRole('button', { name: 'From this computer…' })).toBeVisible();
  await expect(open.getByRole('heading', { name: 'From the shelf' })).toBeVisible();
  await expect(open.getByRole('button', { name: 'Open bassline.mid' })).toBeVisible();
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), open.getByRole('button', { name: 'From this computer…' }).click()]);
  await expect(open).toBeHidden();
  page.once('dialog', (d) => void d.accept());
  await chooser.setFiles({ name: 'again.mid', mimeType: 'audio/midi', buffer: Buffer.from(bassline()) });
  await expect(status).toHaveText('Opened again.mid.');

  // ⚙ → New: closes first, asks, then clears back to the start screen.
  await gearBtn.click();
  const msgs: string[] = [];
  page.once('dialog', (d) => {
    msgs.push(d.message());
    void d.accept();
  });
  await settings.getByRole('button', { name: 'New', exact: true }).click();
  await expect(status).toHaveText('Cleared. Ready for a new recording.');
  expect(msgs).toEqual(['Clear the recording and the score and go back to the start screen? Download the project first (Export) if you want to keep it.']);
  await expect(settings).toBeHidden();
  await expect(page.getByText('Record MIDI, get sheet music.')).toBeVisible();
  await expect(exportBtn).toBeDisabled();
});

test('a note on the lower staff of a grand staff is clicked and edited', async ({ page }) => {
  await page.goto('/score/');
  const xml = readFileSync('apps/score/tests/fixtures/hand-grand-staff.musicxml');
  await page.locator('input[type=file]').setInputFiles({ name: 'hand.musicxml', mimeType: 'application/xml', buffer: xml });
  await expectNotation(page);
  await expect(page.locator('#status')).toContainText('2 staves');
  // Bar 1 of the lower staff holds one note, a whole G2.
  const lower = page.locator('#score g.measure').first().locator(':scope > g.staff').nth(1);
  // G2 sits on the bass staff's bottom line, whose path is drawn over the note head and takes a pointer click at its
  // centre; the click is dispatched on the note head itself, which is what Score's handler resolves.
  await lower.locator('g.note').first().dispatchEvent('click');
  const inspector = page.locator('#inspector');
  // G2 exists on the lower staff only, so this proves the lower staff's note is selected.
  await expect(inspector).toContainText('G2, whole');
  await page.keyboard.press('ArrowUp');
  await expect(inspector).not.toContainText('G2, whole');
  await expect(inspector).toContainText(/(G♯|A♭)2, whole/);
  await page.keyboard.press('Control+z');
  await expect(inspector).toContainText('G2, whole');
});

test('a key change is set from the selected bar and removed again', async ({ page }) => {
  await page.goto('/score/');
  // The fixture opens in G major and changes to B♭ major at bar 2.
  const xml = readFileSync('apps/score/tests/fixtures/hand-grand-staff.musicxml');
  await page.locator('input[type=file]').setInputFiles({ name: 'hand.musicxml', mimeType: 'application/xml', buffer: xml });
  await expectNotation(page);
  const inspector = page.locator('#inspector');
  const lowerBar2 = page.locator('#score g.measure').nth(1).locator(':scope > g.staff').nth(1);
  await lowerBar2.locator('g.note').first().dispatchEvent('click');
  await expect(inspector).toContainText('B♭2, quarter');
  const opening = inspector.getByLabel('Key', { exact: true });
  const fromBar2 = inspector.getByLabel('Key from bar 2');
  await expect(opening).toHaveValue('1major');
  await expect(fromBar2).toHaveValue('-2major');
  await expect(inspector).toContainText('Key changes here.');
  // Changing the opening key keeps the change at bar 2.
  await opening.selectOption('0major');
  await expect(inspector.getByLabel('Key', { exact: true })).toHaveValue('0major');
  await expect(inspector.getByLabel('Key from bar 2')).toHaveValue('-2major');
  await inspector.getByRole('button', { name: 'Back to C major' }).click();
  await expect(inspector.getByLabel('Key from bar 2')).toHaveValue('0major');
  await expect(inspector).not.toContainText('Key changes here.');
  // And a new change from bar 2, undone with Ctrl+Z.
  await inspector.getByLabel('Key from bar 2').selectOption('3major');
  await expect(inspector).toContainText('Key changes here.');
  await page.keyboard.press('Control+z');
  await expect(inspector).not.toContainText('Key changes here.');
  await expectNotation(page);
});

test('a tempo change is set from the selected bar and removed again', async ({ page }) => {
  await page.goto('/score/');
  const xml = readFileSync('apps/score/tests/fixtures/hand-grand-staff.musicxml');
  await page.locator('input[type=file]').setInputFiles({ name: 'hand.musicxml', mimeType: 'application/xml', buffer: xml });
  await expectNotation(page);
  const inspector = page.locator('#inspector');
  const bar2 = page.locator('#score g.measure').nth(1);
  await bar2.locator(':scope > g.staff').nth(1).locator('g.note').first().dispatchEvent('click');
  await expect(inspector).toContainText('B♭2, quarter');
  const tempo = inspector.getByLabel('Tempo from bar 2');
  await tempo.fill('90');
  await tempo.dispatchEvent('change');
  await expect(inspector).toContainText('Tempo changes here.');
  // The marking is drawn above bar 2.
  await expect(page.locator('#score g.tempo', { hasText: '= 90' })).toHaveCount(1);
  await inspector.getByRole('button', { name: 'Back to 120' }).click();
  await expect(inspector).not.toContainText('Tempo changes here.');
  await expect(page.locator('#score g.tempo', { hasText: '= 90' })).toHaveCount(0);
  await expectNotation(page);
});

test('opening MusicXML says what the score keeps as written or leaves out', async ({ page }) => {
  await page.goto('/score/');
  const xml = readFileSync('apps/score/tests/fixtures/hand-grand-staff.musicxml', 'utf8')
    .replace('<measure number="2">', '<measure number="2">\n      <print new-system="yes"/>')
    .replace('<type>quarter</type><staff>1</staff></note>', '<type>quarter</type><staff>1</staff><lyric><text>la</text></lyric></note>');
  await page.locator('input[type=file]').setInputFiles({ name: 'hand.musicxml', mimeType: 'application/xml', buffer: Buffer.from(xml) });
  await expect(page.locator('#status-message')).toContainText('Opened hand.musicxml: 1 part, 2 bars. Kept but not editable: 1 lyric line. Not imported: 1 layout instruction.');
  await expectNotation(page);
});

test('a voice’s device gives its drum sounds their names (§5.2)', async ({ page }) => {
  await page.goto('/score/');
  await page.locator('input[type=file]').setInputFiles({ name: 'drums.mid', mimeType: 'audio/midi', buffer: Buffer.from(drumLoop()) });
  await expectNotation(page);
  // The drum map is folded away by default, so its inputs are found by label attribute rather than by role.
  const names = page.locator('#channels input[aria-label="Instrument name"]');
  await expect(names.first()).toHaveValue('Kick');
  const device = page.getByLabel('Device on channel 10');
  // The published devices arrive after the page; the TR-8S is one of them.
  await expect(device.locator('option[value="tr8s"]')).toBeAttached();
  // The profile the page loads is the one to compare with: one instrument per TR-8S drum voice, in note order,
  // named as in that profile.
  const loaded = page.waitForResponse((r) => r.url().endsWith('/tr8s.json'));
  await device.selectOption('tr8s');
  const tr8s = (await (await loaded).json()) as { voices: Record<string, { name: string; note: number | null }> };
  const expected = Object.values(tr8s.voices).filter((v) => v.note !== null).sort((a, b) => a.note! - b.note!).map((v) => v.name);
  await expect(names).toHaveCount(expected.length);
  for (const [i, name] of expected.entries()) await expect(names.nth(i)).toHaveValue(name);
  await expectNotation(page);
});

type ShellHook = { status(): { text: string; error: boolean }; collapsed(side: 'left' | 'right'): boolean; tab(): string | null };
// The shell's supported test hook (packages/ui README, App shell, Tests), reached through Score's window.miditools.
type WithShell = { miditools: { shell: { test: ShellHook } } };

test('the shell keys leave the score alone: arrows in the tool menu do not transpose the selected note', async ({ page }) => {
  await page.goto('/score/');
  await page.locator('input[type=file]').setInputFiles({ name: 'bassline.mid', mimeType: 'audio/midi', buffer: Buffer.from(bassline()) });
  await expectNotation(page);
  await page.locator('#score g.note').first().dispatchEvent('click');
  const inspector = page.locator('#inspector');
  await expect(inspector.getByText('Click a note or rest.')).toHaveCount(0);
  const before = await inspector.innerText();
  const switcher = page.getByRole('button', { name: 'Score', exact: true });
  await switcher.focus();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('menu')).toBeVisible();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toBeHidden();
  // Same note, same pitch, and nothing to undo.
  expect(await inspector.innerText()).toBe(before);
  await expect(page.getByRole('button', { name: 'Undo' })).toBeDisabled();
});

test('Score sits in the shared shell: tool switcher, [ and ] panels, status message, About & licences', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/score/');
  // The tool name in the app bar is the page's only h1 (ui-conventions §2.2).
  await expect(page.locator('h1')).toHaveCount(1);
  await expect(page.locator('h1').getByRole('button', { name: 'Score', exact: true })).toBeVisible();
  // App bar: Miditools / Score, the switcher a menu button that lists Score as the current tool.
  await expect(page.getByRole('link', { name: 'Miditools', exact: true })).toHaveAttribute('href', '/');
  const switcher = page.getByRole('button', { name: 'Score', exact: true });
  await expect(switcher).toHaveAttribute('aria-haspopup', 'menu');
  await switcher.click();
  await expect(page.getByRole('menu', { name: 'Miditools tools' }).locator('[aria-current="page"]')).toContainText('Score');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu', { name: 'Miditools tools' })).toBeHidden();

  // [ hides Voices, ] the right panel; the panels keep their ids.
  await page.locator('#main').focus();
  await page.keyboard.press('[');
  await expect(page.locator('#channels')).toHaveAttribute('data-collapsed', '');
  await expect(page.getByRole('button', { name: 'Show Voices' })).toBeVisible();
  await page.keyboard.press(']');
  await expect(page.locator('#inspector')).toHaveAttribute('data-collapsed', '');
  expect(await page.evaluate(() => {
    const t = (window as unknown as WithShell).miditools.shell.test;
    return [t.collapsed('left'), t.collapsed('right')];
  })).toEqual([true, true]);
  await page.keyboard.press('[');
  await expect(page.locator('#channels')).not.toHaveAttribute('data-collapsed');

  // Score's messages go to the shell's status message: Space with nothing to play is an error.
  await page.keyboard.press(' ');
  await expect(page.locator('#status-message')).toHaveText('Error: Nothing to play yet.');
  await expect(page.locator('#status-message')).toHaveAttribute('data-error', '');
  expect(await page.evaluate(() => (window as unknown as WithShell).miditools.shell.test.status())).toEqual({ text: 'Error: Nothing to play yet.', error: true });
  await expect(page.locator('#status')).toContainText('Input: no input');

  // The About & licences fact opens the About view, showing the hidden right panel, whose title follows.
  await page.locator('#status').getByRole('button', { name: 'About & licences' }).click();
  await expect(page.locator('#inspector')).not.toHaveAttribute('data-collapsed');
  await expect(page.locator('#inspector').getByRole('heading', { name: 'About', exact: true })).toBeVisible();
  await expect(page.locator('#inspector')).toContainText('About Miditools Score');
  await page.keyboard.press('Escape');
  await expect(page.locator('#inspector').getByRole('heading', { name: 'Selection', exact: true })).toBeVisible();
});

test('below 1100px the columns are the tabs Voices | Score | Selection', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  await page.goto('/score/');
  await expect(page.getByRole('tablist', { name: 'Panels' }).getByRole('tab')).toHaveText(['Voices', 'Score', 'Selection']);
  await page.locator('#main').focus();
  await page.keyboard.press('[');
  expect(await page.evaluate(() => (window as unknown as WithShell).miditools.shell.test.tab())).toBe('left');
  // Opening a view from the status bar brings its tab forward.
  await page.locator('#status').getByRole('button', { name: 'About & licences' }).click();
  expect(await page.evaluate(() => (window as unknown as WithShell).miditools.shell.test.tab())).toBe('right');
  await expect(page.locator('#inspector')).toContainText('About Miditools Score');
});

// Score's own take and MIDI entry, reached through window.miditools. The page clock is Playwright's, paused, so the
// 250 ms tick and half a second without clock pass with runFor, not in real time.
type TakeHook = {
  miditools: {
    beginRecording(t: number, clock: boolean): void;
    onMidi(t: number, bytes: number[]): void;
    stopRecording(): void;
  };
  noticesAdded: number;
};

test('a lost clock while recording is one notice, cleared with Clock back. or by stopping', async ({ page }) => {
  await page.clock.install({ time: 0 });
  await page.clock.pauseAt(1000);
  await page.goto('/score/');
  await pickInput(page, 'Demo sequencer (simulated)');
  // Count each notice put into the slot: the lost clock is announced once however long it stays away.
  const pulses = () =>
    page.evaluate(() => {
      const app = (window as unknown as TakeHook).miditools;
      const now = performance.now();
      for (let i = 0; i < 24; i++) app.onMidi(now - (23 - i) * 20, [0xf8]);
    });
  await page.evaluate(() => {
    const w = window as unknown as TakeHook;
    w.noticesAdded = 0;
    new MutationObserver((records) => {
      for (const r of records) for (const n of r.addedNodes) if (n instanceof Element && n.classList.contains('mt-notice')) w.noticesAdded++;
    }).observe(document.querySelector('#notice')!, { childList: true });
    w.miditools.beginRecording(performance.now(), true);
  });
  await pulses();

  const notice = page.locator('#notice .mt-notice');
  await page.clock.runFor(250);
  await expect(notice).toHaveCount(0);
  await page.clock.runFor(500);
  await expect(notice).toHaveCount(1);
  await expect(notice).toHaveAttribute('data-notice-id', 'clock-lost');
  await expect(notice).toHaveAttribute('data-kind', 'problem');
  await expect(notice.locator('.mt-notice-text')).toHaveText('Clock lost. No MIDI clock from Demo sequencer (simulated) for half a second. Still recording at the last tempo.');
  // The tool-bar indicator stays as it was.
  await expect(page.locator('.clock')).toHaveText('Clock lost');
  await page.clock.runFor(2000);
  await expect(notice).toHaveCount(1);
  expect(await page.evaluate(() => (window as unknown as TakeHook).noticesAdded)).toBe(1);

  await pulses();
  await page.clock.runFor(250);
  await expect(notice).toHaveCount(0);
  await expect(page.locator('#status-message')).toHaveText('Clock back.');

  // Lost again, then the take stops: the notice goes with it.
  await page.clock.runFor(1000);
  await expect(notice).toHaveAttribute('data-notice-id', 'clock-lost');
  await page.evaluate(() => (window as unknown as TakeHook).miditools.stopRecording());
  await expect(notice).toHaveCount(0);
});

// The demo input stands in for a cable: a disconnected state and the hub's port change, as Web MIDI reports one.
type PlugHook = { miditools: { hub: { add(p: unknown): void; remove(p: unknown): void }; input: { demo: { state: string } } } };

test('an input unplugged during a clock take keeps its notice: the lost clock does not replace it', async ({ page }) => {
  await page.clock.install({ time: 0 });
  await page.clock.pauseAt(1000);
  await page.goto('/score/');
  await pickInput(page, 'Demo sequencer (simulated)');
  await page.evaluate(() => {
    const w = window as unknown as TakeHook;
    w.miditools.beginRecording(performance.now(), true);
    const now = performance.now();
    for (let i = 0; i < 24; i++) w.miditools.onMidi(now - (23 - i) * 20, [0xf8]);
  });
  await page.evaluate(() => {
    const { hub, input } = (window as unknown as PlugHook).miditools;
    input.demo.state = 'disconnected';
    hub.remove(input.demo);
  });
  const notice = page.locator('#notice .mt-notice');
  await expect(notice).toHaveAttribute('data-notice-id', 'unplugged');
  await page.clock.runFor(750);
  await expect(notice).toHaveCount(1);
  await expect(notice).toHaveAttribute('data-notice-id', 'unplugged');
});


test('an unplugged input is a notice, cleared when it comes back or another input is picked', async ({ page }) => {
  await page.goto('/score/');
  await pickInput(page, 'Demo sequencer (simulated)');
  const plug = (connected: boolean) =>
    page.evaluate((c) => {
      const { hub, input } = (window as unknown as PlugHook).miditools;
      input.demo.state = c ? 'connected' : 'disconnected';
      if (c) hub.add(input.demo);
      else hub.remove(input.demo);
    }, connected);
  const notice = page.locator('#notice .mt-notice');

  await plug(false);
  await expect(notice).toHaveCount(1);
  await expect(notice).toHaveAttribute('data-notice-id', 'unplugged');
  await expect(notice).toHaveAttribute('data-kind', 'problem');
  await expect(notice.locator('.mt-notice-text')).toHaveText('Demo sequencer (simulated) was unplugged. Plug it back in or pick another input.');
  await plug(true);
  await expect(notice).toHaveCount(0);

  await plug(false);
  await expect(notice).toHaveAttribute('data-notice-id', 'unplugged');
  await pickInput(page, '');
  await expect(notice).toHaveCount(0);
});

// Headless Chromium answers the MIDI permission prompt with a refusal, so any ask would show as "MIDI refused".
test('the MIDI chip: the demo without asking, kept across a reload, unplugged, and Record with no input', async ({ page }) => {
  await page.goto('/score/');
  const chip = page.getByRole('button', { name: /^MIDI: / });
  const status = page.locator('#status');
  const notice = page.locator('#notice .mt-notice');

  // Before access, nothing in use. The tool bar has no port selects of its own.
  await expect(chip).toHaveAccessibleName('MIDI: No MIDI device');
  await expect(page.getByLabel('MIDI input')).toHaveCount(0);
  await expect(page.getByLabel('Playback output')).toHaveCount(0);
  await expect(status).toContainText('Input: no input');

  // The demo is picked in the popover without any permission request.
  await pickInput(page, 'Demo sequencer (simulated)');
  await expect(chip).toHaveAccessibleName('MIDI: Demo sequencer');
  await expect(status).toContainText('Input: Demo sequencer (simulated)');
  await expect(chip).not.toHaveAccessibleName('MIDI: MIDI refused');

  // A reload keeps the input.
  await page.reload();
  await expect(chip).toHaveAccessibleName('MIDI: Demo sequencer');
  await expect(status).toContainText('Input: Demo sequencer (simulated)');

  // Unplugged: the chip says so, the notice too; the replug ends both.
  const plug = (connected: boolean) =>
    page.evaluate((c) => {
      const { hub, input } = (window as unknown as PlugHook).miditools;
      input.demo.state = c ? 'connected' : 'disconnected';
      if (c) hub.add(input.demo);
      else hub.remove(input.demo);
    }, connected);
  await plug(false);
  await expect(chip).toHaveAccessibleName('MIDI: Demo sequencer unplugged');
  await expect(notice).toHaveAttribute('data-notice-id', 'unplugged');
  await expect(status).toContainText('Input: Demo sequencer (simulated) (unplugged)');
  await plug(true);
  await expect(chip).toHaveAccessibleName('MIDI: Demo sequencer');
  await expect(notice).toHaveCount(0);

  // With no input, Record opens the MIDI popover and asks for nothing.
  await pickInput(page, '');
  await expect(chip).toHaveAccessibleName('MIDI: No MIDI device');
  await page.getByRole('button', { name: 'Record' }).click();
  await expect(page.getByRole('dialog', { name: 'MIDI devices' })).toBeVisible();
  await expect(page.locator('#roll')).toHaveCount(0);
  // Not asked: the popover still offers Use MIDI devices, where an ask would have left Ask again.
  await expect(page.getByRole('dialog', { name: 'MIDI devices' }).getByRole('button', { name: 'Use MIDI devices' })).toBeVisible();

  // Only Use MIDI devices asks; refused while the take waited, it is a notice with Ask again.
  await page.getByRole('dialog', { name: 'MIDI devices' }).getByRole('button', { name: 'Use MIDI devices' }).click();
  await expect(chip).toHaveAccessibleName('MIDI: MIDI refused');
  await expect(notice).toHaveAttribute('data-notice-id', 'midi-refused');
  await expect(notice).toHaveAttribute('data-kind', 'problem');
  await expect(notice.getByRole('button', { name: 'Ask again' })).toBeVisible();
});

test('the engraver: a loading line after 300 ms, then a state card when it could not load', async ({ page }) => {
  await page.clock.install({ time: 0 });
  await page.clock.pauseAt(1000);
  let requested!: () => void;
  const asked = new Promise<void>((r) => (requested = r));
  let fail!: () => void;
  const failed = new Promise<void>((r) => (fail = r));
  await page.route('**/vendor/verovio/verovio-module.mjs', async (route) => {
    requested();
    await failed;
    await route.abort();
  });
  await page.goto('/score/');
  await asked;
  await page.locator('input[type=file]').setInputFiles({ name: 'bassline.mid', mimeType: 'audio/midi', buffer: Buffer.from(bassline()) });
  await expect(page.locator('#status-message')).toContainText('Opened bassline.mid');

  const loading = page.locator('#score .mt-loading');
  await page.clock.runFor(299);
  await expect(loading).toHaveCount(0);
  await page.clock.runFor(1);
  await expect(loading).toHaveText('Loading the engraver…');

  fail();
  const card = page.getByRole('region', { name: 'The engraver could not load.' });
  await expect(card).toBeVisible();
  await expect(card.locator('.mt-state-line').last()).toHaveText('Reload the page. Playback and export of MIDI and MusicXML still work.');
  await expect(card.locator('.mt-state-line')).toHaveCount(2);
  await expect(card.getByRole('button', { name: 'Reload' })).toHaveClass(/primary/);
  await expect(loading).toHaveCount(0);
});

test('the saved output survives an unplug, and Choose… forgets it for the next visit', async ({ page }) => {
  await page.goto('/score/');
  // A simulated output port that the test can plug and unplug, as Web MIDI reports one.
  const plugOut = (connected: boolean) =>
    page.evaluate((c) => {
      const w = window as unknown as PlugHook & { testOut?: { state: string } };
      w.testOut ??= { id: 'test-out', name: 'Test synth (simulated)', manufacturer: '', kind: 'simulated', direction: 'output', state: 'connected', send() {}, clear: () => true } as unknown as { state: string };
      w.testOut.state = c ? 'connected' : 'disconnected';
      if (c) w.miditools.hub.add(w.testOut);
      else w.miditools.hub.remove(w.testOut);
    }, connected);
  const chip = page.getByRole('button', { name: /^MIDI: / });
  const output = page.getByRole('dialog', { name: 'MIDI devices' }).getByLabel('Output', { exact: true });
  await plugOut(true);
  await chip.click();
  await output.selectOption({ label: 'Test synth (simulated)' });
  await page.keyboard.press('Escape');
  expect(await page.evaluate(() => localStorage.getItem('miditools.score.output'))).toBe('Test synth (simulated)');

  // Unplugged: the saved name stays, so the output comes back with the device.
  await plugOut(false);
  expect(await page.evaluate(() => localStorage.getItem('miditools.score.output'))).toBe('Test synth (simulated)');

  // Choose… while it is unplugged: the user chose none, so the next visit starts without it.
  await chip.click();
  await output.selectOption('');
  await page.keyboard.press('Escape');
  expect(await page.evaluate(() => localStorage.getItem('miditools.score.output'))).toBeNull();
});

test('the start card: three steps, the demo, Open a MIDI file… straight to the file dialog, and the MIDI popover', async ({ page }) => {
  await page.goto('/score/');
  const card = page.getByRole('region', { name: 'Record MIDI, get sheet music.' });
  await expect(card).toBeVisible();
  await expect(card.locator('ol > li')).toHaveText([
    'Connect your sequencer, drum machine or keyboard, then pick it as Input under MIDI.',
    'Without MIDI clock from your device, set BPM and Time signature first; with clock, both come from the device.',
    'Press Record (R) or start your sequencer, then Esc or Stop to finish.',
  ]);
  await expect(card.getByRole('button', { name: 'Try the demo sequencer' })).toHaveClass(/primary/);
  await expect(card.getByText('You can also drop a .mid file or a Score project anywhere on this page.', { exact: true })).toBeVisible();

  // Use your own device opens the MIDI popover (§3.8).
  await card.getByRole('button', { name: 'Use your own device' }).click();
  await expect(page.getByRole('dialog', { name: 'MIDI devices' })).toBeVisible();
  await page.keyboard.press('Escape');

  // Open a MIDI file… opens the file dialog itself, without the Open… menu; the opened file takes the card's place.
  const chooser = page.waitForEvent('filechooser');
  await card.getByRole('button', { name: 'Open a MIDI file…' }).click();
  await expect(page.getByRole('dialog', { name: 'Open' })).toBeHidden();
  await (await chooser).setFiles({ name: 'bassline.mid', mimeType: 'audio/midi', buffer: Buffer.from(bassline()) });
  await expect(page.locator('#status-message')).toContainText('Opened bassline.mid');
  await expect(card).toHaveCount(0);
});

test("the start card's Try the demo sequencer picks the demo and records it; the card goes", async ({ page }) => {
  await page.goto('/score/');
  const card = page.getByRole('region', { name: 'Record MIDI, get sheet music.' });
  await card.getByRole('button', { name: 'Try the demo sequencer' }).click();
  await expect(page.getByRole('button', { name: /^MIDI: / })).toHaveAccessibleName('MIDI: Demo sequencer');
  // The demo sends Start on its own; the live piano roll takes the card's place once the take runs.
  await expect(page.locator('#roll')).toBeVisible({ timeout: 10_000 });
  await expect(card).toHaveCount(0);
});

test('? → Getting started brings the start card back over a score; Esc returns to the same score', async ({ page }) => {
  await page.goto('/score/');
  const card = page.getByRole('region', { name: 'Record MIDI, get sheet music.' });
  await page.locator('input[type=file]').setInputFiles({ name: 'bassline.mid', mimeType: 'audio/midi', buffer: Buffer.from(bassline()) });
  await expectNotation(page);
  await expect(card).toHaveCount(0);

  await page.keyboard.press('?');
  const overlay = page.getByRole('dialog', { name: 'Keys' });
  await overlay.getByRole('button', { name: 'Getting started' }).click();
  await expect(overlay).toBeHidden();
  await expect(card).toBeVisible();
  await expect(card.getByRole('heading', { name: 'Record MIDI, get sheet music.' })).toBeFocused();
  await expect(page.locator('#score svg')).toHaveCount(0);
  await expect(page.locator('#status-message')).toHaveText('Esc goes back to the score.');
  // The score is kept, not cleared: Export still has it.
  await expect(page.getByRole('button', { name: 'Export' })).toBeEnabled();

  await page.keyboard.press('Escape');
  await expect(card).toHaveCount(0);
  await expectNotation(page);

  // Nothing acts on the score behind the card: asking clears the selection, so T (tie) has nothing to edit, and
  // Undo stays as it was. → brings the score back with its first note selected.
  await page.locator('#score g.note').first().dispatchEvent('click');
  await expect(page.locator('#score .sel')).toHaveCount(1);
  await page.keyboard.press('?');
  await overlay.getByRole('button', { name: 'Getting started' }).click();
  await expect(card).toBeVisible();
  await page.keyboard.press('t');
  await expect(page.getByRole('button', { name: 'Undo' })).toBeDisabled();
  await expect(card).toBeVisible();
  await page.keyboard.press('ArrowRight');
  await expect(card).toHaveCount(0);
  await expectNotation(page);
  await expect(page.locator('#score .sel')).toHaveCount(1);

  // Asked again, then another file opens: its score takes the card's place.
  await page.keyboard.press('?');
  await overlay.getByRole('button', { name: 'Getting started' }).click();
  await expect(card).toBeVisible();
  page.once('dialog', (d) => void d.accept());
  await page.locator('input[type=file]').setInputFiles({ name: 'second.mid', mimeType: 'audio/midi', buffer: Buffer.from(bassline()) });
  await expect(page.locator('#status-message')).toContainText('Opened second.mid');
  await expect(card).toHaveCount(0);
  await expectNotation(page);
});


test('the voice reorder buttons and the inline editor follow the tokens (ui-conventions §8.1 #9)', async ({ page }) => {
  await page.goto('/score/');
  await page.locator('input[type=file]').setInputFiles({ name: 'drums.mid', mimeType: 'audio/midi', buffer: Buffer.from(drumLoop()) });
  await expectNotation(page);
  // Small buttons (DESIGN.md: --control-h-sm, 22px; --fs-label, 12px), not 10px text on 14px.
  const up = page.getByRole('button', { name: 'Move voice down' }).first();
  await expect(up).toHaveClass(/\bbtn\b.*\bsmall\b|\bsmall\b.*\bbtn\b/);
  expect(await up.evaluate((b) => [getComputedStyle(b).height, getComputedStyle(b).fontSize])).toEqual(['22px', '12px']);

  // The title on the page opens the inline editor: the UI font, ink on paper, a --focus border (#7aa7ff).
  await page.locator('#score g.pgHead text').first().click();
  const edit = page.getByRole('textbox', { name: 'Edit text' });
  await expect(edit).toBeVisible();
  const look = await edit.evaluate((e) => {
    const s = getComputedStyle(e);
    return { font: s.fontFamily, ui: getComputedStyle(document.documentElement).getPropertyValue('--font-ui').trim(), color: s.color, bg: s.backgroundColor, border: s.borderTopColor };
  });
  expect(look.font.replace(/"/g, "'")).toBe(look.ui.replace(/"/g, "'"));
  expect(look.font).not.toContain('Times');
  expect({ color: look.color, bg: look.bg, border: look.border }).toEqual({ color: 'rgb(0, 0, 0)', bg: 'rgb(255, 255, 255)', border: 'rgb(122, 167, 255)' });
  await page.keyboard.press('Escape');
});
