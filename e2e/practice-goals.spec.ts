/**
 * Practice: one end-to-end test per user goal, each with a real-size song (CLAUDE.md, "Done for a workstream";
 * proposal §17 "User goals"):
 *   1. Open a song's MIDI file, pick the bassline, play it on my keyboard at 70 % and see which bars I got wrong.
 *   2. Play a groove on my drum machine's pads against the click and see whether I'm tight and whether I push or
 *      pull, per drum.
 *   3. Loop my worst four bars and speed them up each pass until I get them right.
 *   4. Calibrate once with the click through browser audio, come back later, and see my progress on the same piece
 *      at the same tempo.
 *
 * The song is each goal case's `.mid` in tests/fixtures/practice/ (the same file for all): 112 bars, 3 min 50 s,
 * drums, keys, bass and lead, 120 BPM with a change to 100 BPM at bar 97. The performances (`goal*.take.mid`) and their expected values (`.expected.json`,
 * worked out by hand in apps/practice/tests/goals.build.ts and checked against the judge by goals.test.ts) are the
 * fixtures; the simulated player plays them as live input. Wording asserted here is Practice's own (take panel,
 * progress line); General MIDI voice names are read from the profile.
 *
 * The page clock runs 20× real time (?simspeed), so no take waits on real time; still, a whole song at 70 % is
 * 329 s of page time, about 16 s of real time, so these tests are marked slow. Times are recorded as annotations.
 */
import { readFileSync } from 'node:fs';
import { expect, test, type Page, type FileChooser } from '@playwright/test';

const FIX = 'tests/fixtures/practice';
const URL = '/practice/?simspeed=20';
/** How long a whole-song take may run in real time before its panel shows (329 s of page time at 20× is ~16 s). */
const TAKE_TIMEOUT = 90_000;

type Tol = { value: number; tolerance: number };
type Setup = { roles: Record<string, 'play' | 'backing' | 'mute'>; tempo_pct: number; latency_ms: number; calibration?: { audio_delay_ms: number; tap_offsets: number[] } };
type Case = {
  settings: Setup;
  expect: Record<string, unknown> & {
    bars_below_100?: Record<string, { score: Tol; missed: number }>;
    worst_ranges?: [number, number][];
  };
};
/** A case's expected.json: `setup` says how its take is played, the rest what it gives. */
function load(name: string): Case {
  const { setup, ...want } = JSON.parse(readFileSync(`${FIX}/${name}.expected.json`, 'utf8')).expect;
  return { settings: setup as Setup, expect: want };
}

type Summary = { grades: { on: number; close: number; off: number; missed: number }; extras: number; score: number | null; notesPct: number | null; pushPullMs: number | null; spreadMs: number | null; verdict: { verdict: string } | null };
type Hook = {
  setTake(b: number[]): void;
  summary(): Summary | null;
  passes(): { n: number; tempoPct: number; score: number | null; missed: number; extras: number }[];
  tempo(): number;
  running(): boolean;
  useTapper(ms: number, offsets?: number[]): void;
  latency(): number | null;
  groove(): { steps: number; beats: number[]; stepLabels: string[] | null; rows: { id: string; label: string; offsetMs: (number | null)[]; hits: (number | null)[] | null }[]; hasZone(row: string, step: number): boolean } | null;
};
const hook = <T>(page: Page, f: (h: Hook) => T) => page.evaluate(`(${f.toString()})(window.__practice)`) as Promise<T>;

function pageErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  return errors;
}

/** Opens files as you would: Open… → From this computer… → the file dialog (ui-conventions §3.5). */
async function pickFile(page: Page, files: Parameters<FileChooser['setFiles']>[0]) {
  await page.locator('#open-menu').click();
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.getByRole('dialog', { name: 'Open' }).getByRole('button', { name: 'From this computer…' }).click(),
  ]);
  await chooser.setFiles(files);
}
/** Opens the ⚙ popover if it is closed (ui-conventions §8.3 #1): Strictness, Grid, Speed trainer and Clock live there. */
async function settings(page: Page) {
  const dialog = page.getByRole('dialog', { name: 'Practice settings' });
  if (!(await dialog.isVisible())) await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await expect(dialog).toBeVisible();
  return dialog;
}

/** Opens the MIDI chip's popover if it is closed: the calibration line and Calibrate live in its Setup part. */
async function midiPopover(page: Page) {
  const dialog = page.getByRole('dialog', { name: 'MIDI devices' });
  if (!(await dialog.isVisible())) await page.locator('.mt-shell-midi .mt-midi-chip').click();
  await expect(dialog).toBeVisible();
  return dialog;
}

/** Records how long a step took, for the report; not an assertion (the spec states no budget). */
async function timed<T>(what: string, step: () => Promise<T>): Promise<T> {
  const t0 = Date.now();
  const out = await step();
  test.info().annotations.push({ type: 'time', description: `${what}: ${Date.now() - t0} ms` });
  return out;
}

async function openSong(page: Page, name: string) {
  await pickFile(page, `${FIX}/${name}.mid`);
  await expect(page.locator('.ptitle')).toHaveText(`${name}.mid`);
}

const row = (page: Page, name: string) => page.getByRole('group', { name, exact: true });
const ROLE = { play: 'Play', backing: 'Backing', mute: 'Mute' } as const;

async function setRoles(page: Page, roles: Case['settings']['roles']) {
  for (const [name, role] of Object.entries(roles)) await row(page, name).getByText(ROLE[role], { exact: true }).click();
  for (const [name, role] of Object.entries(roles)) await expect(row(page, name).getByRole('button', { name: ROLE[role], exact: true })).toHaveAttribute('aria-pressed', 'true');
}

async function useTake(page: Page, name: string) {
  const bytes = [...readFileSync(`${FIX}/${name}`)];
  await page.evaluate((b) => (window as unknown as { __practice: Hook }).__practice.setTake(b), bytes);
}

async function setTempo(page: Page, pct: number) {
  await page.locator('#tempo').fill(String(pct));
  await page.locator('#tempo').press('Tab');
  await expect(page.locator('#tempo')).toHaveValue(String(pct));
}

/** Space in the main view, then wait for the take panel of a whole-song take. */
async function playTake(page: Page) {
  await page.locator('#main').click();
  await page.keyboard.press('Space');
  await expect(page.locator('#play')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#play')).toHaveAttribute('aria-pressed', 'false', { timeout: TAKE_TIMEOUT });
  const panel = page.getByRole('complementary', { name: 'Take' });
  await expect(panel.locator('#take-score')).toBeVisible();
  return panel;
}

const near = (got: number | null | undefined, want: Tol, what: string) => {
  expect(got, what).not.toBeNull();
  expect(Math.abs(got! - want.value), `${what}: ${got} vs ${want.value} ± ${want.tolerance}`).toBeLessThanOrEqual(want.tolerance);
};

/** The take's summary from the test hook against expected.json's figures. */
async function checkSummary(page: Page, want: Case['expect']) {
  const s = (await hook(page, (h) => h.summary()))!;
  expect(s).not.toBeNull();
  expect([s.grades.on, s.grades.close, s.grades.off, s.grades.missed, s.extras]).toEqual([want.on, want.close, want.off, want.missed, want.extras]);
  near(s.score, want.score as Tol, 'score');
  near(s.notesPct, want.notes_pct as Tol, 'notes %');
  near(s.pushPullMs, want.push_pull_ms as Tol, 'push/pull');
  near(s.spreadMs, want.spread_ms as Tol, 'spread');
  expect(s.verdict?.verdict).toBe(want.verdict);
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** The strip's label of every bar after a take: 100 except the bars expected.json names. */
function stripLabels(want: Case['expect']): string[] {
  const below = want.bars_below_100 ?? {};
  return Array.from({ length: want.bars as number }, (_, i) => {
    const b = below[String(i + 1)];
    if (!b) return `Bar ${i + 1}: 100`;
    return `Bar ${i + 1}: ${Math.round(b.score.value)}${b.missed ? `, ${plural(b.missed, 'miss', 'misses')}` : ''}`;
  });
}

const barLabels = (page: Page) => page.locator('.ov-bar').evaluateAll((els) => els.map((e) => e.getAttribute('aria-label')));

// ---- goal 1 ----

test('goal 1: open a song, pick the bassline, play it at 70 % and see which bars went wrong', async ({ page }) => {
  test.slow();
  const errors = pageErrors(page);
  const c = load('goal1-bass');
  const want = c.expect;
  await page.goto(URL);
  await openSong(page, 'goal1-bass');
  // Four parts; the first that isn't drums (Keys) plays by default, the rest back it.
  await expect(page.locator('#partbar .prow')).toHaveCount(4);
  await expect(row(page, 'Keys').getByRole('button', { name: 'Play', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#partbar .prow').filter({ has: row(page, 'Bass') })).toContainText('ch 2 · 868 notes');
  await expect(page.locator('#partbar .prow').filter({ has: row(page, 'Drums') })).toContainText('drums · 1344 notes');
  await expect(page.locator('#partbar')).toContainText('120 BPM');
  await expect(page.locator('.ov-bar')).toHaveCount(want.bars as number);

  await setRoles(page, c.settings.roles);
  await page.evaluate((n) => (window as unknown as { __practice: { pickPort(n: string | null, d: string): void } }).__practice.pickPort(n, 'input'), 'Demo player (simulated)');
  await useTake(page, 'goal1-bass.take.mid');
  await setTempo(page, c.settings.tempo_pct);
  const panel = await timed('whole song at 70 %', () => playTake(page));

  await checkSummary(page, want);
  // 98.69 → 99; 862 of 868 → 99 %; push/pull 0.28 ms rounds to on the beat.
  await expect(panel.locator('#take-tempo')).toHaveText('70%');
  await expect(panel.locator('#take-score')).toHaveText('99');
  await expect(panel.locator('#take-notes')).toHaveText('99%');
  await expect(panel.locator('#take-verdict')).toHaveAttribute('data-verdict', 'tight');
  await expect(panel.locator('#take-pushpull')).toHaveText('on the beat');
  await expect(panel).toContainText(`${want.on} On · ${want.close} Close · ${want.off} Off · ${want.missed} missed · ${want.extras} extra`);

  // Which bars went wrong: every bar of the strip has its score, and only bars 9, 42, 77 and 103 are below 100.
  expect(await barLabels(page)).toEqual(stripLabels(want));
  await expect(page.locator('.ov-bar.judged')).toHaveCount(want.bars as number);
  await expect(page.locator('.ov-bar[data-missed]')).toHaveCount(3);
  // The three worst ranges of four bars, worst first, each with its loop button. Bar 77's notes were all played,
  // 30 ms late, which averages 7.7 ms over the four bars: within the On window, so the line counts them rather than saying late.
  await expect(panel.locator('#take-worst .worst-line')).toHaveText(['bars 6–9: 2 misses, 2 extra notes', 'bars 39–42: 3 misses', 'bars 74–77: 8 notes Close or Off']);
  for (const [a, b] of want.worst_ranges!) await expect(panel.getByRole('button', { name: `Loop bars ${a}–${b}` })).toBeVisible();
  // One part played: one row per track, the bass, with its 862 matched notes.
  const rows = panel.locator('table.data tbody tr');
  await expect(rows).toHaveCount(1);
  await expect(rows.locator('th')).toHaveText('Bass');
  await expect(rows.locator('td').first()).toHaveText('862');
  // No groove strip for a bass part in Notes and timing: in Notes and timing it is for drum parts only.
  await expect(panel.locator('#take-groove')).toHaveCount(0);
  expect(errors).toEqual([]);
});

// ---- goal 2 ----

test('goal 2: a groove on the pads against the click: tight or not, push or pull, per drum', async ({ page }) => {
  test.slow();
  const errors = pageErrors(page);
  const c = load('goal2-drums');
  const want = c.expect;
  await page.goto(URL);
  await openSong(page, 'goal2-drums');
  await setRoles(page, c.settings.roles);
  // Groove mode with the file's groove; just the click to play against.
  await page.locator('#mode-timing').click();
  await expect(page.locator('#metronome')).toHaveAttribute('aria-pressed', 'true');
  await page.evaluate((n) => (window as unknown as { __practice: { pickPort(n: string | null, d: string): void } }).__practice.pickPort(n, 'input'), 'Demo player (simulated)');
  await useTake(page, 'goal2-drums.take.mid');
  const panel = await timed('whole song at 100 %', () => playTake(page));

  await checkSummary(page, want);
  await expect(panel.locator('#take-score')).toHaveText('100');
  await expect(panel.locator('#take-notes')).toHaveText('100%');
  await expect(panel.locator('#take-verdict')).toHaveAttribute('data-verdict', 'tight');
  // 0.67 ms overall: the kick's lean and the snare's cancel out almost entirely; per drum they don't.
  await expect(panel.locator('#take-pushpull')).toHaveText('1 ms behind');

  // Per voice, in note order: kick 36, snare 38, closed hat 42, named from the General MIDI profile.
  const gm = JSON.parse(readFileSync('profiles/general-midi/general-midi.json', 'utf8'));
  const keys = ['36', '38', '42'];
  const names = keys.map((n) => (Object.values(gm.voices) as { name: string; note: number }[]).find((v) => v.note === Number(n))!.name);
  await expect(panel.locator('table.data caption')).toHaveText('Per voice');
  const rows = panel.locator('table.data tbody tr');
  await expect(rows.locator('th')).toHaveText(names);
  const nb = want.notes_by_key as Record<string, number>;
  const pp = want.push_pull_by_key as Record<string, Tol>;
  const sp = want.spread_by_key as Record<string, Tol>;
  const vb = want.verdict_by_key as Record<string, string>;
  const words: Record<string, string> = { tight: 'Tight', acceptable: 'Acceptable', loose: 'Loose' };
  const lean = (ms: number) => (Math.round(ms) === 0 ? 'on the beat' : ms > 0 ? `${Math.round(ms)} ms behind` : `${-Math.round(ms)} ms ahead`);
  for (const [i, k] of keys.entries()) {
    // Kick 12 ms behind, snare 8 ms ahead, hats on the beat; each 2.0 ms spread, tight.
    await expect(rows.nth(i).locator('td')).toHaveText([String(nb[k]), words[vb[k]], `${sp[k].value.toFixed(1)} ms`, lean(pp[k].value)]);
  }
  // Every hit played and On: every bar 100, no worst bars.
  expect(await barLabels(page)).toEqual(stripLabels({ ...want, bars: 112 }));
  await expect(panel.locator('#take-worst li')).toHaveCount(0);

  // The groove strip: one strip per drum, 16 steps of a 16th (the groove sits on eighths, all on 16ths), beats on
  // steps 1, 5, 9, 13. From goals.build.ts's DRUM_OFFSETS, every bar alike, so each step's mean is its one offset
  // over 112 hits: kick +10 on 1 (eighth 0 = step 1) and +14 on 3 (eighth 4 = step 9); snare −6 on 2 (step 5) and
  // −10 on 4 (step 13); hat on every eighth i (step 2i + 1), +2 on even eighths (steps 1, 5, 9, 13), −2 on odd
  // (3, 7, 11, 15). Take times are rounded to 0.1 ms, so the means round to these whole ms. The other steps are empty.
  const groove = await hook(page, (h) => {
    const g = h.groove();
    return g && { steps: g.steps, beats: g.beats, stepLabels: g.stepLabels, rows: g.rows, zones: g.rows.map((r) => Array.from({ length: g.steps }, (_, i) => g.hasZone(r.id, i))) };
  });
  expect(groove).not.toBeNull();
  expect(groove!.steps).toBe(16);
  expect(groove!.beats).toEqual([0, 4, 8, 12]);
  // Steps counted as a drummer counts 16ths.
  expect(groove!.stepLabels).toEqual(['1', '1e', '1&', '1a', '2', '2e', '2&', '2a', '3', '3e', '3&', '3a', '4', '4e', '4&', '4a']);
  expect(groove!.rows.map((r) => [r.id, r.label])).toEqual(keys.map((k, i) => [k, names[i]]));
  const grooveWant: Record<string, Record<number, number>> = {
    '36': { 1: 10, 9: 14 },
    '38': { 5: -6, 13: -10 },
    '42': { 1: 2, 3: -2, 5: 2, 7: -2, 9: 2, 11: -2, 13: 2, 15: -2 },
  };
  for (const [i, k] of keys.entries()) {
    const want = Array.from({ length: 16 }, (_, s) => grooveWant[k][s + 1] ?? null);
    expect(groove!.rows[i].offsetMs, `groove of ${k}`).toEqual(want);
    // 112 bars, one hit on each of its steps a bar.
    expect(groove!.rows[i].hits, `hits of ${k}`).toEqual(want.map((x) => (x === null ? null : 112)));
    // The shared strip has a step to point at exactly where there were hits.
    expect(groove!.zones[i], `steps with hits of ${k}`).toEqual(want.map((x) => x !== null));
  }
  // On screen: the strip is shown, with a zone (`data-key="<row>|<step>"`) on each step with hits, three drums.
  const strip = panel.locator('#take-groove-strip');
  await expect(strip).toBeVisible();
  const zoneKeys = await strip.locator('.zone').evaluateAll((zs) => zs.map((z) => (z as SVGElement).dataset.key ?? ''));
  expect([...new Set(zoneKeys.map((k) => k.split('|')[0]))]).toEqual(keys);
  // Kick 2, snare 2, hat 8.
  expect(zoneKeys).toHaveLength(12);
  expect(errors).toEqual([]);
});

// ---- goal 3 ----

test('goal 3: loop the worst four bars with the speed trainer until they are right at full tempo', async ({ page }) => {
  test.slow();
  const errors = pageErrors(page);
  const worst = load('goal3-worst');
  const c = load('goal3-loop');
  const want = c.expect;
  await page.goto(URL);
  // goal3-loop.mid is the same song: its take is played on the piece already open.
  await openSong(page, 'goal3-worst');
  await setRoles(page, worst.settings.roles);
  await page.evaluate((n) => (window as unknown as { __practice: { pickPort(n: string | null, d: string): void } }).__practice.pickPort(n, 'input'), 'Demo player (simulated)');
  // The speed trainer is set with the loop on; it stays chosen while the loop is off.
  await page.locator('#main').click();
  await page.keyboard.press('l');
  await settings(page);
  await page.locator('#trainer').check();
  await page.locator('#main').click();
  await page.keyboard.press('l');
  await expect(page.locator('#loop')).toHaveAttribute('aria-pressed', 'false');
  await settings(page);
  await expect(page.locator('#trainer')).toBeChecked();
  await page.keyboard.press('Escape');

  // A whole take first, to find the worst bars.
  await useTake(page, 'goal3-worst.take.mid');
  const panel = await timed('whole song at 100 %', () => playTake(page));
  await checkSummary(page, worst.expect);
  await expect(panel.locator('#take-score')).toHaveText('99');
  expect(await barLabels(page)).toEqual(stripLabels(worst.expect));
  await expect(panel.locator('#take-worst .worst-line')).toHaveText(['bars 57–60: 8 misses', 'bars 17–20: 1 miss']);

  // Slow down to 70 % and loop the worst four bars: the button starts the loop at once.
  await setTempo(page, c.settings.tempo_pct);
  await useTake(page, 'goal3-loop.take.mid');
  const [a, b] = worst.expect.worst_ranges![0];
  await panel.getByRole('button', { name: `Loop bars ${a}–${b}` }).click();
  await expect(page.locator('#loop')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#loop-range')).toHaveText(`bars ${a}–${b}`);
  await expect(page.locator('.ov-bar[data-loop]')).toHaveCount(4);

  const tempos = want.tempo_pcts as number[];
  await timed(`${tempos.length} loop passes`, () => expect.poll(() => hook(page, (h) => h.passes().length), { timeout: TAKE_TIMEOUT }).toBeGreaterThanOrEqual(tempos.length));
  const passes = (await hook(page, (h) => h.passes())).slice(0, tempos.length);
  expect(passes.map((p) => p.tempoPct)).toEqual(tempos);
  passes.forEach((p, i) => near(p.score, want[`score_pass${i + 1}`] as Tol, `pass ${i + 1}`));
  expect(passes.reduce((s, p) => s + p.missed, 0)).toBe(want.missed);
  expect(passes.reduce((s, p) => s + p.extras, 0)).toBe(want.extras);
  // The passes as listed in the take panel: number, tempo, rounded score.
  const rows = panel.locator('#take-passes tbody tr');
  for (const [i, pct] of tempos.entries()) {
    const score = Math.round((want[`score_pass${i + 1}`] as Tol).value);
    await expect(rows.nth(i)).toHaveText(`${i + 1}${pct}%${score}`);
  }
  // Right at full tempo: the last pass scores 100 at 100 %, and the tempo stays there.
  await expect(page.locator('#tempo')).toHaveValue(String(want.next_tempo_pct));
  // Nothing more is played: later passes are named, not scored (which one by the time this is read depends on load).
  await expect(panel.locator('#take-silent')).toHaveText(/^Nothing played in pass (1\d|[2-9]\d|\d{3,})\.$/);
  await page.locator('#main').click();
  await page.keyboard.press('Space');
  await expect(page.locator('#play')).toHaveAttribute('aria-pressed', 'false');
  await expect(panel.locator('#take-head')).toHaveText(`Pass ${tempos.length}`);
  await expect(panel.locator('#take-tempo')).toHaveText('100%');
  await expect(panel.locator('#take-score')).toHaveText('100');
  expect(errors).toEqual([]);
});

// ---- goal 4 ----

test('goal 4: calibrate once through browser audio, come back later, and see progress at the same tempo', async ({ page }) => {
  test.slow();
  const errors = pageErrors(page);
  const one = load('goal4-visit1');
  const two = load('goal4-visit2');
  const cal = one.settings.calibration!;
  const lat = one.settings.latency_ms;
  await page.goto(URL);
  await midiPopover(page);
  await expect(page.locator('#calibration')).toHaveText('Not calibrated');

  // The tap test, with the click reaching the player 31 ms late through browser audio.
  await page.evaluate(([ms, offsets]) => (window as unknown as { __practice: Hook }).__practice.useTapper(ms as number, offsets as number[]), [cal.audio_delay_ms, cal.tap_offsets]);
  await page.getByRole('button', { name: 'Calibrate', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'MIDI devices' })).toBeHidden();
  await page.locator('#tap-start').click();
  await expect(page.locator('#calibration')).toHaveText(`calibrated: ${lat} ms`);
  expect(await hook(page, (h) => h.latency())).toBe(lat);

  // First visit: the bass at 80 %.
  await page.evaluate((n) => (window as unknown as { __practice: { pickPort(n: string | null, d: string): void } }).__practice.pickPort(n, 'input'), 'Demo player (simulated)');
  // Both visits open the same file (goal4-visit2.mid has the same bytes).
  await openSong(page, 'goal4-visit1');
  await setRoles(page, one.settings.roles);
  await setTempo(page, one.settings.tempo_pct);
  await useTake(page, 'goal4-visit1.take.mid');
  let panel = await timed('take 1, whole song at 80 %', () => playTake(page));
  // The 31 ms of audio delay is taken off once: what is left is the player's own 25 ms.
  await checkSummary(page, one.expect);
  await expect(panel.locator('#take-tempo')).toHaveText('80%');
  await expect(panel.locator('#take-score')).toHaveText('70');
  await expect(panel.locator('#take-pushpull')).toHaveText('25 ms behind');
  await page.getByRole('link', { name: 'Progress', exact: true }).click();
  await expect(page.locator('#progress-chart .pc-point')).toHaveCount(1);
  await expect(page.locator('#progress-line')).toHaveText('First take at 80%: 70; timing tight, late.');

  // Later: the page again, in the same browser. Calibration and the part chosen for this piece are kept.
  await page.reload();
  await midiPopover(page);
  await expect(page.locator('#calibration')).toHaveText(`calibrated: ${lat} ms`);
  await page.keyboard.press('Escape');
  expect(await hook(page, (h) => h.latency())).toBe(lat);
  await openSong(page, 'goal4-visit1');
  for (const [name, role] of Object.entries(two.settings.roles)) await expect(row(page, name).getByRole('button', { name: ROLE[role], exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.evaluate((n) => (window as unknown as { __practice: { pickPort(n: string | null, d: string): void } }).__practice.pickPort(n, 'input'), 'Demo player (simulated)');
  await setTempo(page, two.settings.tempo_pct);
  await useTake(page, 'goal4-visit2.take.mid');
  panel = await timed('take 2, whole song at 80 %', () => playTake(page));
  await checkSummary(page, two.expect);
  await expect(panel.locator('#take-score')).toHaveText('99');
  await expect(panel.locator('#take-pushpull')).toHaveText('on the beat');

  // Progress on the same piece at the same tempo: both takes, the line comparing them, one best at 80 %.
  await page.getByRole('link', { name: 'Progress', exact: true }).click();
  await expect(page.locator('#progress-chart .pc-point')).toHaveCount(2);
  await expect(page.locator('#progress-chart .pc-point[data-tempo="80"]')).toHaveCount(2);
  await expect(page.locator('#progress-line')).toHaveText('Up from 70 to 99 at 80%; timing tight, no longer late.');
  const takes = page.locator('#progress-table tbody tr');
  await expect(takes).toHaveCount(2);
  // Tempo, score, notes, timing, push/pull: 864 and 866 of 868 notes both round to 100 %.
  await expect(takes.nth(0).locator('td').nth(1)).toHaveText('80%');
  await expect(takes.nth(0).locator('td').nth(2)).toHaveText('70');
  await expect(takes.nth(0).locator('td').nth(5)).toHaveText('25 ms behind');
  await expect(takes.nth(1).locator('td').nth(1)).toHaveText('80%');
  await expect(takes.nth(1).locator('td').nth(2)).toHaveText('99');
  await expect(takes.nth(1).locator('td').nth(5)).toHaveText('on the beat');
  const best = page.locator('#progress-best tbody tr');
  await expect(best).toHaveCount(1);
  await expect(best.locator('th')).toHaveText('80%');
  await expect(best.locator('td').first()).toHaveText('99');
  await expect(best.locator('td').last()).toHaveText('2');
  expect(errors).toEqual([]);
});
