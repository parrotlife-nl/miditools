/**
 * Profiles: one end-to-end test per user goal, each with real-size data (CLAUDE.md, "Done for a workstream").
 *
 * The goals, from Profiles proposal §3 (Goals) and §7 (The tool):
 *   1. Find out what Miditools knows about my device: browse and search the whole published index, open the largest
 *      pinned profile (Synthstrom Deluge, 128 MIDI Guide CC rows in 31 sections) and read its sections, CC groups and
 *      sources (§3 "visible … in one screen"; §7 Browse, Device).
 *   2. Check a profile on my device: Test on the device against the simulated device, on the largest profile with a
 *      voice and a SysEx id (Access Virus TI, 126 CC rows): play its voice, move every CC slider, send an Identity
 *      Request; and play every voice and every note row of the largest note map (Roland TR-8S, 22 + 22)
 *      (§3 "testable"; §7 Test on the device).
 *   3. Read a device's storage over SysEx: the SysEx sandbox on the TB-3's recipe, then raw mode with about 100 KB of
 *      SysEx in 124 messages, stray bytes and a write among them: message boundaries, the 4096-byte drawing cap, and
 *      the page still answering (§7 SysEx sandbox).
 *   4. Make a profile for my own gear: import a MIDI Guide CSV pair of 560 CC/NRPN rows and 128 note rows, edit it,
 *      save it, reopen it after a reload (§3 "make profiles for their own gear"; §7 My devices).
 *   5. Contribute: export such a device's CSVs, .mtdevice and contribution ZIP; the CSVs come back byte for byte and
 *      the ZIP carries the attribution. Then Export, then All my devices, with three such devices and restore them in a fresh browser
 *      (§3 "contribute them"; §7 Contribute; §12 round trip).
 *
 * Expected values come from the pinned source files in profiles/ (read and parsed here, not by the app) and from the
 * generator's own parameters; nothing is read back from the code under test. The spec gives no time budget for any of
 * these, so the tests assert completion only; times are recorded as annotations.
 *
 * Device pages run on an accelerated page clock (?simspeed), so Note Offs, Identity Request timeouts and the sandbox's
 * one-second quiet wait never wait on real time. The tests with large data are marked slow (three times the default
 * timeout): the editor of a 560-row device holds about 25,000 elements, and every wait is on state, with the default
 * expect timeout.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import JSZip from 'jszip';

const SIM = '?simspeed=20';
const GUIDE = 'profiles/midi-guide';

// ---- CSV, written here (RFC 4180, as MIDI Guide writes it) so the expected values don't come from the app ----

const CC_COLUMNS = ['manufacturer', 'device', 'section', 'parameter_name', 'parameter_description', 'cc_msb', 'cc_lsb', 'cc_min_value', 'cc_max_value', 'cc_default_value', 'nrpn_msb', 'nrpn_lsb', 'nrpn_min_value', 'nrpn_max_value', 'nrpn_default_value', 'orientation', 'notes', 'usage'] as const;
const NOTE_COLUMNS = ['manufacturer', 'device', 'section', 'sound_name', 'sound_description', 'midi_channel', 'note_number_min_value', 'note_number_max_value', 'note_number_default_value', 'comments', 'velocity_usage'] as const;
type CcRow = Record<(typeof CC_COLUMNS)[number], string>;
type NoteRow = Record<(typeof NOTE_COLUMNS)[number], string>;

function parseCsv(text: string): Record<string, string>[] {
  const records: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') (field += '"'), i++;
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') row.push(field), (field = '');
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field), records.push(row), (row = []), (field = '');
    } else field += c;
  }
  if (field || row.length) row.push(field), records.push(row);
  const [head, ...rest] = records.filter((r) => r.some((f) => f !== ''));
  return rest.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ''])));
}

const csvField = (s: string) => (/[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
const writeCsv = (columns: readonly string[], rows: Record<string, string>[]) => [columns.join(','), ...rows.map((r) => columns.map((c) => csvField(r[c] ?? '')).join(','))].join('\n') + '\n';

const guideRows = (path: string) => parseCsv(readFileSync(`${GUIDE}/${path}`, 'utf8'));
/** Sections in first-appearance order with their row counts. */
function sectionCounts(rows: Record<string, string>[]): [string, number][] {
  const m = new Map<string, number>();
  for (const r of rows) m.set(r.section, (m.get(r.section) ?? 0) + 1);
  return [...m];
}

const hex = (bytes: number[]) => bytes.map((b) => b.toString(16).toUpperCase().padStart(2, '0')).join(' ');

/** What the simulated device of the current or last device page received, as hex (the app's test hook). */
const received = (page: Page) => page.evaluate(() => (window as unknown as { miditools: { simulatedReceived(): string[] } }).miditools.simulatedReceived());

/** Picks an output in the MIDI chip's popover, as the user would, and closes the popover. */
async function pickOutput(page: Page, label: string) {
  await page.getByRole('button', { name: /^MIDI: / }).click();
  await page.getByRole('dialog', { name: 'MIDI devices' }).getByLabel('Output', { exact: true }).selectOption({ label });
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'MIDI devices' })).toBeHidden();
}

function pageErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  return errors;
}

/** Records how long a step took, for the report; not an assertion (the spec states no budget). */
async function timed<T>(what: string, step: () => Promise<T>): Promise<T> {
  const t0 = Date.now();
  const out = await step();
  test.info().annotations.push({ type: 'time', description: `${what}: ${Date.now() - t0} ms` });
  return out;
}

// ---- goal 1 ----

test('goal 1: browse the whole index, then read the largest profile (Deluge) section by section', async ({ page }) => {
  const errors = pageErrors(page);
  // Every pinned extension is a device in the index, plus General MIDI.
  const extensions = readdirSync('profiles/extensions', { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.mtdevice'));
  const types = extensions.map((f) => JSON.parse(readFileSync(`profiles/extensions/${f}`, 'utf8')).engine?.device_type as string | undefined);
  const drumMachines = types.filter((t) => t === 'drum_machine').length;
  // What is known and how far it is checked, from the same files: a sequencer block, and a source checked on hardware.
  // General MIDI (profiles/general-midi) has neither.
  const exts = extensions.map((f) => JSON.parse(readFileSync(`profiles/extensions/${f}`, 'utf8')) as { sequencer?: object; sources?: { status: string }[] });
  const gm = JSON.parse(readFileSync('profiles/general-midi/general-midi.json', 'utf8')) as { sequencer?: object; sources?: { status: string }[] };
  const all = [...exts, gm];
  const withSequencer = all.filter((e) => e.sequencer).length;
  const onHardware = all.filter((e) => e.sources?.some((x) => x.status === 'hardware')).length;

  await page.goto('/profiles/');
  const devices = page.getByRole('table', { name: 'Devices' });
  await timed('index listed', () => expect(devices.locator('tbody tr')).toHaveCount(extensions.length + 1));
  await page.getByLabel('Type').selectOption('drum_machine');
  await expect(devices.locator('tbody tr')).toHaveCount(drumMachines);
  await page.getByLabel('Type').selectOption('');
  await page.getByRole('group', { name: 'Known' }).getByRole('checkbox', { name: 'Sequencer' }).check();
  await expect(devices.locator('tbody tr')).toHaveCount(withSequencer);
  await page.getByRole('group', { name: 'Known' }).getByRole('checkbox', { name: 'Sequencer' }).uncheck();
  await page.getByLabel('Verification').selectOption('hardware');
  await expect(devices.locator('tbody tr')).toHaveCount(onHardware);
  await page.getByLabel('Verification').selectOption('');
  await expect(devices.locator('tbody tr')).toHaveCount(extensions.length + 1);
  await page.getByRole('searchbox', { name: 'Search' }).fill('synthstrom');
  await expect(devices.locator('tbody tr')).toHaveCount(1);
  await page.getByRole('searchbox', { name: 'Search' }).fill('deluge');
  await expect(devices.locator('tbody tr')).toHaveCount(1);

  const rows = guideRows('Synthstrom/Deluge.csv');
  const sections = sectionCounts(rows);
  expect(rows).toHaveLength(128);
  expect(sections).toHaveLength(31);

  await timed('Deluge page drawn', async () => {
    await devices.getByRole('link', { name: 'Synthstrom Deluge' }).click();
    await expect(page.getByRole('heading', { level: 2, name: 'Synthstrom Deluge' })).toBeVisible();
    await expect(page.locator('#sec-controls tbody tr')).toHaveCount(rows.length);
  });

  // One group per MIDI Guide section, in the CSV's order, each with all its rows.
  const controls = page.locator('#sec-controls');
  await expect(controls.locator('[role=group]')).toHaveCount(sections.length);
  expect(await controls.locator('[role=group]').evaluateAll((gs) => gs.map((g) => g.getAttribute('aria-label')))).toEqual(sections.map(([s]) => s));
  for (const [s, n] of sections) await expect(controls.getByRole('group', { name: s, exact: true }).locator('tbody tr')).toHaveCount(n);
  // Every row with its CC number.
  for (const r of rows) {
    const row = controls.getByRole('group', { name: r.section, exact: true }).getByRole('row').filter({ has: page.getByRole('cell', { name: r.parameter_name, exact: true }) });
    await expect(row.getByRole('cell').nth(1)).toHaveText(`CC ${r.cc_msb}`);
  }

  // Sections and where the facts come from.
  for (const h of ['Identity', 'Voices', 'CCs and NRPNs', 'Note map', 'Engine', 'Storage', 'Timing', 'Sources', 'Notes', 'Contribute'])
    await expect(page.getByRole('heading', { level: 3, name: h, exact: true })).toBeVisible();
  // The Deluge's sources as the page shows them: a source naming a repository file links to it on GitHub.
  const expected: { text: string; file: string | null; status: string }[] = [
    { text: 'MIDI Guide', file: 'profiles/midi-guide/source.json', status: 'Community data, not checked' },
    { text: 'Librarian proposal §7.2', file: null, status: 'Untested' },
    {
      text: "Synthstrom, The Official Guidebook, Deluge OS 4.1.0 (OLED edition), https://synthstrom-audible-deluge.s3.us-east-2.amazonaws.com/Deluge-Guidebook-4p1-OLED.pdf, read 2026-12-12: PDF p. 18 'File Structure' (KITS, SONGS, SYNTHS), PDF p. 30 saving a synth or kit preset (SYNT171A.XML, KIT000A.XML), PDF p. 157 moving a song (SONG100.XML and folder SONG100)",
      file: null,
      status: 'From documentation',
    },
  ];
  const sources = page.getByRole('table', { name: 'Sources' });
  await expect(sources.locator('tbody tr')).toHaveCount(expected.length);
  for (const e of expected) {
    const row = sources.locator('tbody tr').filter({ has: page.locator('td:nth-child(2)').getByText(e.text, { exact: true }) });
    await expect(row).toHaveCount(1);
    await expect(row.getByRole('cell').nth(2)).toHaveText(e.status);
    const link = row.getByRole('cell').nth(1).getByRole('link');
    if (e.file) {
      await expect(link).toHaveAccessibleName(`${e.text}, file ${e.file}`);
      await expect(link).toHaveAttribute('href', `https://github.com/parrotlife-nl/miditools/blob/main/${e.file}`);
    }
    else await expect(link).toHaveCount(0);
  }
  const pin = JSON.parse(readFileSync(`${GUIDE}/source.json`, 'utf8')) as { commit: string };
  await expect(page.getByRole('link', { name: `Synthstrom/Deluge.csv @ ${pin.commit.slice(0, 7)}` })).toBeVisible();
  // The Deluge has no voices and no note rows: those sections say so rather than stay empty.
  await expect(page.locator('#sec-voices')).toHaveClass(/missing/);
  await expect(page.locator('#sec-triggers')).toHaveClass(/missing/);
  expect(errors).toEqual([]);
});

// ---- goal 2 ----

test('goal 2: test the Virus TI on the simulated device: its voice, every CC slider, an Identity Request', async ({ page }) => {
  test.slow();
  const errors = pageErrors(page);
  const rows = guideRows('Access/Virus TI.csv');
  expect(rows).toHaveLength(126);
  await page.goto(`/profiles/${SIM}#/device/virus`);
  await expect(page.getByRole('heading', { level: 2, name: 'Access Virus TI' })).toBeVisible();
  const sec = page.locator('#sec-test');
  // No channel in the profile: channel 1.
  await expect(sec.getByLabel('Channel')).toHaveValue('1');
  await pickOutput(page, 'Virus TI, silent (simulated)');

  // The one voice is melodic: middle C (3C) at velocity 100 (64), Note Off after it.
  await page.getByRole('table', { name: 'Voices' }).getByRole('button', { name: 'Play Synth (C4)' }).click();

  // Every slider to the other end of its MIDI Guide range: CC (B0 on channel 1), number, value.
  const expected: string[] = [];
  await timed('126 sliders moved', async () => {
    for (const r of rows) {
      const min = Number(r.cc_min_value || 0);
      const max = Number(r.cc_max_value || 127);
      const def = r.cc_default_value === '' ? undefined : Number(r.cc_default_value);
      const start = def !== undefined && def >= min && def <= max ? def : min;
      const to = start === max ? min : max;
      if (to === start) continue;
      const slider = page.locator('#sec-controls').getByRole('group', { name: r.section, exact: true }).getByRole('slider', { name: `${r.parameter_name} value`, exact: true });
      await slider.fill(String(to));
      expected.push(hex([0xb0, Number(r.cc_msb), to]));
    }
  });
  expect(expected).toHaveLength(126);
  await expect.poll(async () => (await received(page)).filter((m) => m.startsWith('B0'))).toEqual(expected);
  await expect.poll(async () => (await received(page)).filter((m) => /^[89]0/.test(m))).toEqual(['90 3C 64', '80 3C 00']);

  // No Identity Reply pattern, but a SysEx manufacturer id (00 20 33): the simulated device answers a Universal
  // Identity Reply on device id 10 with that id and family, model and version all zero.
  await sec.getByRole('button', { name: 'Send Identity Request' }).click();
  const reply = sec.getByRole('status', { name: 'Identity Reply' });
  await expect(reply).toContainText('F0 7E 10 06 02 00 20 33 00 00 00 00 00 00 00 00 F7');
  await expect(reply).toContainText('This profile has no Identity Reply to compare with');
  expect(await received(page)).toContain('F0 7E 7F 06 01 F7');
  expect(errors).toEqual([]);
});

test('goal 2: play every voice and every note row of the TR-8S on the simulated device', async ({ page }) => {
  const errors = pageErrors(page);
  const notes = guideRows('Roland/TR-8S.triggers.csv');
  expect(notes).toHaveLength(22);
  const ext = JSON.parse(readFileSync('profiles/extensions/Roland/TR-8S.mtdevice', 'utf8')) as { voices: Record<string, { trigger: string }> };
  const voiceNotes = Object.values(ext.voices).map((v) => Number(notes.find((n) => `${n.section}/${n.sound_name}` === v.trigger)!.note_number_default_value));
  expect(voiceNotes).toHaveLength(22);

  await page.goto(`/profiles/${SIM}#/device/tr8s`);
  const sec = page.locator('#sec-test');
  await expect(sec.getByLabel('Channel')).toHaveValue('10');
  await pickOutput(page, 'TR-8S, silent (simulated)');

  const voices = page.getByRole('table', { name: 'Voices' }).getByRole('button', { name: /^Play / });
  await expect(voices).toHaveCount(voiceNotes.length);
  for (let i = 0; i < voiceNotes.length; i++) await voices.nth(i).click();
  // Channel 10: Note On 99, Note Off 89.
  const on = (n: number) => hex([0x99, n, 100]);
  const off = (n: number) => hex([0x89, n, 0]);
  await expect.poll(async () => (await received(page)).filter((m) => m.startsWith('99')).sort()).toEqual(voiceNotes.map(on).sort());

  const before = (await received(page)).filter((m) => m.startsWith('99')).length;
  const triggers = page.locator('#sec-triggers');
  for (const n of notes) await triggers.getByRole('group', { name: n.section, exact: true }).getByRole('button', { name: `Play ${n.sound_name}`, exact: true }).click();
  await expect.poll(async () => (await received(page)).filter((m) => m.startsWith('99')).slice(before)).toEqual(notes.map((n) => on(Number(n.note_number_default_value))));
  // Every note played ends.
  const all = [...voiceNotes, ...notes.map((n) => Number(n.note_number_default_value))];
  await expect.poll(async () => (await received(page)).filter((m) => m.startsWith('89')).sort()).toEqual(all.map(off).sort());
  expect(errors).toEqual([]);
});

// ---- goal 3 ----

/** TB-3 RQ1 for the Patch block (00 20 00 00, size 21H); Roland checksum 128 − (20H + 21H) = 3FH. */
const RQ1 = [0xf0, 0x41, 0x10, 0x00, 0x00, 0x7b, 0x11, 0x00, 0x20, 0x00, 0x00, 0x00, 0x00, 0x00, 0x21, 0x3f, 0xf7];
/** A DT1 to Patch Distortion: a write by the TB-3's recipe, which raw mode refuses. */
const DT1 = [0xf0, 0x41, 0x10, 0x00, 0x00, 0x7b, 0x12, 0x00, 0x20, 0x10, 0x00, 0x00, 0x50, 0xf7];
/** A 4096-byte non-commercial (7D) SysEx message with a counting payload; no device answers it. */
const big = (g: number) => [0xf0, 0x7d, ...Array.from({ length: 4093 }, (_, j) => (g * 31 + j) & 0x7f), 0xf7];

test('goal 3: read the TB-3 over SysEx, then send 100 KB of raw SysEx and read 100 replies', async ({ page }) => {
  test.slow();
  const errors = pageErrors(page);
  // 124 exchanges each end after a second of quiet: at 100× real time they take about 1.3 s.
  await page.goto('/profiles/?simspeed=100#/device/tb3');
  await pickOutput(page, 'TB-3, silent (simulated)');
  const sbx = page.locator('#sec-sandbox');

  // The recipe read: one DT1 of 46 bytes, checksum right.
  await expect(sbx.locator('#sbx-request')).toHaveText(hex(RQ1));
  await sbx.getByRole('button', { name: 'Send request' }).click();
  await expect(sbx.getByRole('status', { name: 'Recipe answer' })).toHaveText('Fits the recipe · 1 message · no problems');
  await expect(sbx.locator('#sbx-recipe-answer').getByRole('group', { name: 'Message 1' })).toContainText('46 bytes');

  // 25 groups of four RQ1s, each group but the last followed by a 4096-byte message: 100 + 24 = 124 messages,
  // 100 × 17 + 24 × 4096 = 100,004 bytes. Stray bytes and a write sit among them and are not sent.
  const messages: number[][] = [];
  const parts: string[] = [];
  for (let g = 0; g < 25; g++) {
    for (let i = 0; i < 4; i++) messages.push(RQ1), parts.push(hex(RQ1));
    if (g < 24) messages.push(big(g)), parts.push(hex(big(g)));
    if (g === 0) parts.push('12 34', hex(DT1));
  }
  expect(messages).toHaveLength(124);
  expect(messages.reduce((n, m) => n + m.length, 0)).toBe(100_004);
  // One fill inserts the text with one input event per line; the sandbox parses once, when they settle.
  await timed('100 KB inserted and parsed', async () => {
    await sbx.getByLabel('Messages to send (hex)').fill(parts.join('\n'));
    await expect(sbx.locator('#sbx-raw-parse')).toContainText('124 SysEx messages to send');
  });
  await expect(sbx.locator('#sbx-stray')).toContainText('12 34');
  await expect(sbx.getByText(`Write message, not sent: ${hex(DT1)}`)).toBeVisible();

  const answer = sbx.locator('#sbx-raw-answer');
  await timed('124 exchanges (virtual time)', async () => {
    await sbx.getByRole('button', { name: 'Send', exact: true }).click();
    // The page answers while the exchanges run or right after them: the summary is drawn either way.
    await expect(sbx.getByRole('status', { name: 'Raw answer' })).toHaveText(/^(Waiting for replies, until the line is quiet for a second…|124 messages sent · 100 replies)$/);
    await expect(sbx.getByRole('status', { name: 'Raw answer' })).toHaveText('124 messages sent · 100 replies');
  });

  // Every message reached the device in order, after the recipe's request; the write never did.
  const got = await received(page);
  expect(got).toEqual([hex(RQ1), ...messages.map(hex)]);
  expect(got.filter((m) => m.startsWith('F0 41 10 00 00 7B 12'))).toEqual([]);

  // Boundaries: one answer per message sent, each RQ1's a single 46-byte reply, each big message's none.
  await expect(answer.locator('.answer[role=group]')).toHaveCount(124);
  const first = answer.getByRole('group', { name: 'Answer to message 1', exact: true });
  await expect(first).toContainText(`Sent ${hex(RQ1)}`);
  await expect(first.getByRole('group', { name: 'Message 1' })).toContainText('46 bytes');
  await expect(first.locator('td').first()).toHaveText('F0 41 10 00 00 7B 12 00 20 00 00 00 00 00 00 00');
  await expect(answer.getByRole('group', { name: 'Answer to message 5', exact: true })).toContainText('No answer');

  // The drawing cap: 100 × 46 = 4600 reply bytes, the first 4096 drawn. 89 replies fill 4094 bytes, the 90th RQ1
  // (message 112) gets 2, the rest none: 504 not drawn.
  await expect(answer.locator('.sbx-hidden')).toHaveAttribute('data-hidden', '504');
  await expect(answer.locator('span.b')).toHaveCount(4096);
  const cut = answer.getByRole('group', { name: 'Answer to message 112', exact: true });
  await expect(cut).toContainText('first 2 bytes drawn');
  await expect(cut.locator('span.b')).toHaveCount(2);
  await expect(answer.getByRole('group', { name: 'Answer to message 113', exact: true }).locator('span.b')).toHaveCount(0);

  // Still responsive: Send is back, and the textarea takes a new message.
  await expect(sbx.getByRole('button', { name: 'Send', exact: true })).toBeEnabled();
  await sbx.getByLabel('Messages to send (hex)').fill('F0 7E 7F 06 01 F7');
  await expect(sbx.locator('#sbx-raw-parse')).toContainText('1 SysEx message to send');
  expect(errors).toEqual([]);
});

// ---- goals 4 and 5: a large device of the user's own gear ----

const MAKER = 'Acme';
const REPO = 'https://github.com/pencilresearch/midi';
const COMMIT = '3f9e2c41d7a85b06e1c4f2a9d8b7e6c5a4f3e2d1';
const CC_SECTIONS = ['Oscillator 1', 'Oscillator 2', 'Oscillator 3', 'Mixer', 'Filter', 'Filter envelope', 'Amp envelope', 'LFO 1', 'LFO 2', 'Arpeggiator', 'Effects', 'Performance', 'Global'];
const CC_PARAMS = ['Level', 'Tune', 'Fine tune', 'Shape', 'Depth', 'Rate', 'Attack', 'Decay', 'Sustain', 'Release', 'Amount', 'Mode'];
const NRPN_SECTIONS = ['Mod matrix', 'Sequencer', 'Wavetable', 'Effects 2', 'Voice'];
const NRPN_PARAMS = ['Source', 'Destination', 'Amount', 'Curve', 'Offset', 'Smooth'];
const DRUMS = ['Kick', 'Snare', 'Closed hat', 'Open hat', 'Tom', 'Clap', 'Rim', 'Cymbal'];
/** CCs a synth leaves to MIDI itself: data entry (6, 38), bank select LSB (32), increment/decrement, NRPN and RPN (96–101). */
const RESERVED_CC = new Set([6, 32, 38, 96, 97, 98, 99, 100, 101]);

/**
 * A synth of the user's own, as MIDI Guide would list it: 110 CC rows (CC 1–119 without the reserved ones) in 13
 * sections, 450 NRPN rows (parameters 0/0 to 3/65) in 5 sections, and a 128-pad drum kit on channel 10. Some fields
 * hold commas and quotes, so the CSV quotes them. `variant` changes the defaults, so several devices differ.
 */
function makeDevice(model: string, variant: number) {
  const base = { manufacturer: MAKER, device: model };
  const empty = Object.fromEntries(CC_COLUMNS.map((c) => [c, ''])) as CcRow;
  const controls: CcRow[] = [];
  const ccs = Array.from({ length: 119 }, (_, i) => i + 1).filter((c) => !RESERVED_CC.has(c));
  const seen = new Map<string, number>();
  ccs.forEach((cc, i) => {
    const section = CC_SECTIONS[Math.floor((i * CC_SECTIONS.length) / ccs.length)];
    const j = seen.get(section) ?? 0;
    seen.set(section, j + 1);
    const param = `${CC_PARAMS[j % CC_PARAMS.length]}${j >= CC_PARAMS.length ? ` ${Math.floor(j / CC_PARAMS.length) + 1}` : ''}`;
    const sw = i % 7 === 0;
    const centred = !sw && i % 11 === 5;
    controls.push({
      ...empty,
      ...base,
      section,
      parameter_name: param,
      parameter_description: i % 10 === 3 ? `Sets the ${param.toLowerCase()}, in steps` : i % 25 === 7 ? `The "${param}" control` : '',
      cc_msb: String(cc),
      cc_min_value: '0',
      cc_max_value: sw ? '1' : '127',
      cc_default_value: sw ? '0' : centred ? '64' : variant ? String((i * 7 + variant * 13) % 128) : '',
      orientation: centred ? 'centered' : '0-based',
      notes: i % 13 === 4 ? `Depends on the ${section} mode, CC ${cc === 1 ? 2 : cc - 1}` : '',
      usage: sw ? '0: Off; 1: On' : '',
    });
  });
  for (let k = 0; k < 450; k++) {
    const j = k % 90;
    const p = NRPN_PARAMS[j % NRPN_PARAMS.length];
    const wide = p === 'Amount';
    controls.push({
      ...empty,
      ...base,
      section: NRPN_SECTIONS[Math.floor(k / 90)],
      parameter_name: `${p} ${Math.floor(j / NRPN_PARAMS.length) + 1}`,
      nrpn_msb: String(Math.floor(k / 128)),
      nrpn_lsb: String(k % 128),
      nrpn_min_value: '0',
      nrpn_max_value: wide ? '16383' : '127',
      nrpn_default_value: wide ? '8192' : variant ? String((k + variant) % 128) : '',
      orientation: wide ? 'centered' : '0-based',
      usage: p === 'Source' ? '0: Off; 1: LFO 1; 2: LFO 2; 3: Amp envelope; 4: Velocity' : '',
    });
  }
  const notes: NoteRow[] = Array.from({ length: 128 }, (_, n) => ({
    ...base,
    section: n < 64 ? 'Kit A' : 'Kit B',
    sound_name: `Pad ${(n % 64) + 1} ${DRUMS[n % DRUMS.length]}`,
    sound_description: n % 16 === 0 ? 'Choke group 1, with the next pad' : '',
    midi_channel: '10',
    note_number_min_value: String(n),
    note_number_max_value: String(n),
    note_number_default_value: String(n),
    comments: n % 32 === 5 ? 'Layered, two samples' : '',
    velocity_usage: n % 2 ? 'Velocity sets the level' : '',
  }));
  return { model, label: `${MAKER} ${model}`, controls, notes, ccCsv: writeCsv(CC_COLUMNS, controls), notesCsv: writeCsv(NOTE_COLUMNS, notes) };
}
type Generated = ReturnType<typeof makeDevice>;

/*
 * While the editor of a 560-row device is on the page (about 25,000 elements, most of them labelled inputs), the
 * tests find things by CSS and text, not by role or label: Playwright works out role and label queries by computing
 * accessible names in the page's own main thread, which on this DOM took seconds per poll and held the app's own
 * work up (CPU profiles of stalled runs: 37–41 s of 44–50 s in Playwright's getTextAlternativeInternal).
 */
// The page's own heading comes first; the shared storage view adds its own h2 below it on My devices.
const pageTitle = (page: Page) => page.locator('main h2').first();
const navMine = (page: Page) => page.getByRole('navigation', { name: 'Profiles pages' }).getByRole('link', { name: 'My devices' });
const editorRows = (page: Page, table: 'CC rows' | 'Note rows') => page.locator(`table[aria-label="${table}"] tbody tr`);
const editorField = (page: Page, label: string) => page.locator(`input[aria-label="${label}"]`);

/** Starts a My device from the generated CSV pair, as MIDI Guide rows at a given commit; ends in its editor. */
async function importDevice(page: Page, d: Generated): Promise<void> {
  await page.goto('/profiles/#/mine');
  await expect(pageTitle(page)).toHaveText('My devices');
  await page.getByLabel('Start from').selectOption({ label: 'A MIDI Guide CSV file' });
  await page.getByLabel('MIDI Guide CSV files').setInputFiles([
    { name: `${d.model}.csv`, mimeType: 'text/csv', buffer: Buffer.from(d.ccCsv) },
    { name: `${d.model}.triggers.csv`, mimeType: 'text/csv', buffer: Buffer.from(d.notesCsv) },
  ]);
  await page.getByRole('group', { name: 'Where do the CC and note rows come from?' }).getByLabel('MIDI Guide').check();
  await page.getByLabel('MIDI Guide repository (optional)').fill(REPO);
  await page.getByLabel('Commit (optional)').fill(COMMIT);
  await timed(`${d.label} imported, editor drawn`, async () => {
    await page.getByRole('button', { name: 'Start', exact: true }).click();
    await expect(pageTitle(page)).toHaveText(`Edit ${d.label}`);
    await expect(editorRows(page, 'CC rows')).toHaveCount(d.controls.length);
  });
  await expect(editorRows(page, 'Note rows')).toHaveCount(d.notes.length);
}

/** Opens a My device's page from the list and waits for all its rows. */
async function openMine(page: Page, label: string, controls: number, notes: number): Promise<void> {
  await navMine(page).click();
  await expect(pageTitle(page)).toHaveText('My devices');
  await timed(`${label} page drawn`, async () => {
    await page.getByRole('table', { name: 'My devices' }).getByRole('link', { name: label, exact: true }).click();
    await expect(pageTitle(page)).toHaveText(label);
    await expect(page.locator('#sec-controls tbody tr')).toHaveCount(controls);
    await expect(page.locator('#sec-triggers tbody tr')).toHaveCount(notes);
  });
}

async function downloadText(page: Page, button: string): Promise<{ name: string; text: string }> {
  const [d] = await Promise.all([page.waitForEvent('download'), page.locator('#sec-contribute').getByRole('button', { name: button }).click()]);
  return { name: d.suggestedFilename(), text: readFileSync((await d.path())!, 'utf8') };
}

test('goal 4: import a 560-row CSV and a 128-row note map, edit, save, reopen after a reload', async ({ page }) => {
  test.slow();
  const errors = pageErrors(page);
  const d = makeDevice('Polymorph 61', 0);
  expect(d.controls).toHaveLength(560);
  expect(sectionCounts(d.controls)).toHaveLength(18);
  await importDevice(page, d);

  // Remove CC row 2, then rename the new rows 1 and 559 (the last) and give row 2 a default.
  await page.locator('button[aria-label="Remove cc row 2"]').click();
  await expect(editorRows(page, 'CC rows')).toHaveCount(559);
  await editorField(page, 'Parameter name, row 1').fill('Osc 1 level');
  await editorField(page, 'Parameter name, row 559').fill('Voice smooth (edited)');
  await editorField(page, 'CC default, row 2').fill('99');
  await timed('559 rows checked and saved', async () => {
    await page.locator('form[aria-label="Edit device"] button[type=submit]', { hasText: 'Save' }).click();
    await expect(page.getByRole('contentinfo').getByRole('status')).toHaveText('Saved.');
  });

  // What was saved survives a reload of the whole page.
  await page.reload();
  await expect(pageTitle(page)).toHaveText(`Edit ${d.label}`);
  await expect(editorField(page, 'Parameter name, row 1')).toHaveValue('Osc 1 level');
  await expect(editorField(page, 'CC default, row 2')).toHaveValue('99');
  await expect(editorField(page, 'Parameter name, row 559')).toHaveValue('Voice smooth (edited)');

  // The device page: one group per section, the removed row gone from its section, the edits in place.
  const edited = [d.controls[0], ...d.controls.slice(2)];
  await openMine(page, d.label, edited.length, d.notes.length);
  // The sliders show once an output is chosen.
  await pickOutput(page, 'Polymorph 61, silent (simulated)');
  const controls = page.locator('#sec-controls');
  const sections = sectionCounts(edited);
  await expect(controls.locator('[role=group]')).toHaveCount(18);
  for (const [s, n] of sections) await expect(controls.getByRole('group', { name: s, exact: true }).locator('tbody tr')).toHaveCount(n);
  const osc1 = controls.getByRole('group', { name: 'Oscillator 1', exact: true });
  await expect(osc1.getByRole('row').filter({ has: page.getByRole('cell', { name: 'Osc 1 level', exact: true }) }).getByRole('cell').nth(1)).toHaveText('CC 1');
  // Row 2 was CC 2 (Tune); row 2 is now CC 3, and its slider starts at the new default.
  await expect(osc1.getByRole('slider', { name: `${d.controls[2].parameter_name} value`, exact: true })).toHaveValue('99');
  const voice = controls.getByRole('group', { name: 'Voice', exact: true });
  // The last NRPN row: parameter 449 = 3/65.
  await expect(voice.getByRole('row').filter({ has: page.getByRole('cell', { name: 'Voice smooth (edited)', exact: true }) }).getByRole('cell').nth(1)).toHaveText('NRPN 3/65');
  const kits = page.locator('#sec-triggers');
  await expect(kits.getByRole('group', { name: 'Kit A', exact: true }).locator('tbody tr')).toHaveCount(64);
  await expect(kits.getByRole('group', { name: 'Kit B', exact: true }).locator('tbody tr')).toHaveCount(64);
  expect(errors).toEqual([]);
});

test('goal 5: contribute a large device: CSVs byte for byte, .mtdevice and a ZIP with its attribution', async ({ page }) => {
  test.slow();
  const errors = pageErrors(page);
  const d = makeDevice('Polymorph 61', 0);
  await importDevice(page, d);
  await openMine(page, d.label, d.controls.length, d.notes.length);
  const csv = await downloadText(page, 'CC rows (.csv)');
  expect(csv.name).toBe(`${d.model}.csv`);
  expect(csv.text).toBe(d.ccCsv);
  const trig = await downloadText(page, 'Note rows (.triggers.csv)');
  expect(trig.name).toBe(`${d.model}.triggers.csv`);
  expect(trig.text).toBe(d.notesCsv);
  const ext = await downloadText(page, 'Extension (.mtdevice)');
  expect(ext.name).toBe(`${d.model}.mtdevice`);
  const json = JSON.parse(ext.text);
  expect(json).toMatchObject({ app: 'miditools', kind: 'device-extension', schemaVersion: 1, identity: { manufacturer: MAKER, model: d.model } });
  const credit = { work: 'MIDI Guide', licence: 'CC BY-SA 4.0', source: `${REPO}/tree/${COMMIT}` };
  expect(JSON.parse(json.notes.find((n: string) => n.startsWith('Attribution: ')).replace(/^Attribution: /, ''))).toEqual([expect.objectContaining(credit)]);

  const [zipped] = await Promise.all([page.waitForEvent('download'), page.locator('#sec-contribute').getByRole('button', { name: 'All files with attribution (.zip)' }).click()]);
  expect(zipped.suggestedFilename()).toBe(`${d.model} contribution.zip`);
  const zip = await JSZip.loadAsync(readFileSync((await zipped.path())!));
  const stem = `${MAKER}/${d.model}`;
  expect(Object.keys(zip.files).filter((n) => !zip.files[n].dir).sort()).toEqual(
    [`${stem}.csv`, `${stem}.triggers.csv`, `${stem}.mtdevice`, `${stem} ATTRIBUTION.txt`, `${stem} ATTRIBUTION.json`, 'LICENSE-midi-guide.txt'].sort(),
  );
  expect(await zip.file(`${stem}.csv`)!.async('string')).toBe(d.ccCsv);
  expect(await zip.file(`${stem}.triggers.csv`)!.async('string')).toBe(d.notesCsv);
  expect(await zip.file('LICENSE-midi-guide.txt')!.async('string')).toBe(readFileSync(`${GUIDE}/LICENSE`, 'utf8'));
  expect(JSON.parse(await zip.file(`${stem} ATTRIBUTION.json`)!.async('string'))).toEqual([expect.objectContaining(credit)]);
  const text = await zip.file(`${stem} ATTRIBUTION.txt`)!.async('string');
  expect(text).toContain('MIDI Guide');
  expect(text).toContain(`${REPO}/tree/${COMMIT}`);
  expect(errors).toEqual([]);
});

/** Export, then All my devices (.zip), in the My devices tool bar (ui-conventions §8.7 #8). */
async function exportAllMyDevices(page: Page): Promise<void> {
  await page.locator('.mt-shell-toolbar').getByRole('button', { name: 'Export' }).click();
  await page.getByRole('menu', { name: 'Export' }).getByRole('menuitem', { name: 'All my devices (.zip)' }).click();
}

/** All my devices from the My devices page, as a ZIP. */
async function exportAll(page: Page): Promise<{ bytes: Buffer; zip: JSZip }> {
  const [all] = await Promise.all([page.waitForEvent('download'), exportAllMyDevices(page)]);
  expect(all.suggestedFilename()).toBe('My devices.zip');
  const bytes = readFileSync((await all.path())!);
  return { bytes, zip: await JSZip.loadAsync(bytes) };
}

/** Every device's CSVs in My devices.zip equal what was imported, byte for byte; one record each; one licence text. */
async function expectAllDevices(zip: JSZip, devs: Generated[]): Promise<void> {
  for (const x of devs) {
    expect(await zip.file(`${MAKER}/${x.model}.csv`)!.async('string')).toBe(x.ccCsv);
    expect(await zip.file(`${MAKER}/${x.model}.triggers.csv`)!.async('string')).toBe(x.notesCsv);
  }
  expect(Object.keys(zip.files).filter((n) => /^My devices records\/.+\.json$/.test(n))).toHaveLength(devs.length);
  expect(Object.keys(zip.files).filter((n) => n.endsWith('LICENSE-midi-guide.txt'))).toEqual(['LICENSE-midi-guide.txt']);
}

test('goal 5: Export, then All my devices, with three large devices, restored in a fresh browser as they were', async ({ page, browser }) => {
  test.slow();
  const errors = pageErrors(page);
  const devs = [makeDevice('Polymorph 61', 0), makeDevice('Polymorph 49', 1), makeDevice('Polymorph Rack', 2)];
  for (const d of devs) await importDevice(page, d);
  await navMine(page).click();
  await expect(pageTitle(page)).toHaveText('My devices');
  await expect(page.getByRole('table', { name: 'My devices' }).locator('tbody tr')).toHaveCount(3);
  const first = await timed('All my devices, 3 devices', () => exportAll(page));
  await expectAllDevices(first.zip, devs);

  // A fresh browser has none of them; the ZIP brings all three back, and they export as they were imported.
  const fresh = await browser.newContext({ baseURL: test.info().project.use.baseURL });
  try {
    const other = await fresh.newPage();
    const otherErrors = pageErrors(other);
    await other.goto('/profiles/#/mine');
    await expect(other.getByRole('heading', { name: 'No devices of your own yet' })).toBeVisible();
    await other.getByLabel('Start from').selectOption({ label: 'Exported files (.zip, or a .mtdevice with its CSVs)' });
    await other.getByLabel('Exported files').setInputFiles({ name: 'My devices.zip', mimeType: 'application/zip', buffer: first.bytes });
    await expect(other.getByText('These files hold saved devices: they are restored as they were, with their own credits.')).toBeVisible();
    await timed('3 devices restored', async () => {
      await other.getByRole('button', { name: 'Start', exact: true }).click();
      await expect(other.getByRole('contentinfo').getByRole('status')).toHaveText('3 of 3 devices restored.');
    });
    const list = other.getByRole('table', { name: 'My devices' });
    for (const x of devs) await expect(list.getByRole('link', { name: x.label, exact: true })).toBeVisible();
    await expectAllDevices((await exportAll(other)).zip, devs);
    await openMine(other, devs[2].label, devs[2].controls.length, devs[2].notes.length);
    expect(otherErrors).toEqual([]);
  } finally {
    await fresh.close();
  }
  expect(errors).toEqual([]);
});
