import { mkdirSync, readFileSync } from 'node:fs';
import { expect, test, type Page, type FileChooser } from '@playwright/test';

const FIX = 'tests/fixtures/practice';
// The page clock runs 20× real time with the simulated player (?simspeed), so a take never waits on real time.
const URL = '/practice/?simspeed=20';
const SHOTS = process.env.PRACTICE_SHOTS;


/** Opens files as you would: Open… → From this computer… → the file dialog (ui-conventions §3.5). */
async function pickFile(page: Page, files: Parameters<FileChooser['setFiles']>[0]) {
  await page.locator('#open-menu').click();
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.getByRole('dialog', { name: 'Open' }).getByRole('button', { name: 'From this computer…' }).click(),
  ]);
  await chooser.setFiles(files);
}
async function open(page: Page, name: string) {
  await pickFile(page, `${FIX}/${name}`);
  await expect(page.locator('.ptitle')).toHaveText(name);
}

/** Opens the ⚙ popover if it is closed (ui-conventions §8.3 #1): Strictness, Grid, Speed trainer and Clock live there. */
async function settings(page: Page) {
  const dialog = page.getByRole('dialog', { name: 'Practice settings' });
  if (!(await dialog.isVisible())) await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await expect(dialog).toBeVisible();
  return dialog;
}

/** Opens the MIDI chip's popover if it is closed: the calibration line lives in its Setup part. */
async function midiPopover(page: Page) {
  const dialog = page.getByRole('dialog', { name: 'MIDI devices' });
  if (!(await dialog.isVisible())) await page.locator('.mt-shell-midi .mt-midi-chip').click();
  await expect(dialog).toBeVisible();
  return dialog;
}

async function useTake(page: Page, name: string) {
  const bytes = [...readFileSync(`${FIX}/${name}`)];
  await page.evaluate((b) => (window as unknown as { __practice: { setTake(b: number[]): void } }).__practice.setTake(b), bytes);
}

test('the page loads with its designed states', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(URL);
  await expect(page).toHaveTitle('Practice · Miditools');
  // No file yet: the start card says what to do (ui-conventions §3.8); Play is disabled.
  const start = (await page.evaluate(() => (window as unknown as { __practice: { startCard(): unknown } }).__practice.startCard())) as {
    heading: string;
    steps: string[];
    buttons: { label: string; primary: boolean }[];
    link: string;
    note: string;
  };
  expect(start.heading).toBe('Open a part to practise.');
  expect(start.steps).toHaveLength(3);
  // Step 1 names the ways in that are on the page: Open… and its items; the note names the drop.
  expect(start.steps[0]).toBe('Open a part with Open… (a MIDI file from this computer or the shelf, or an exercise from Exercise packs…), or choose Groove to play against the grid.');
  expect(start.link).toBe('Use your own device');
  expect(start.note).toBe('You can also drop a .mid file anywhere on this page.');
  expect(start.buttons.map((b) => [b.label, b.primary])).toEqual([
    ['Try a demo exercise', true],
    ['Open a MIDI file…', false],
  ]);
  await expect(page.locator('#start').getByRole('heading', { name: 'Open a part to practise.' })).toBeVisible();
  // Numbered: the steps are an ordered list.
  await expect(page.locator('#start ol').getByRole('listitem')).toHaveCount(3);
  await expect(page.locator('#play')).toBeDisabled();
  // No latency calibration stored: the warning shows in the top bar.
  await midiPopover(page);
  await expect(page.locator('#calibration')).toHaveText('Not calibrated');
  await page.keyboard.press('Escape');
  // No MIDI access asked for yet: the MIDI chip in the app bar shows the demo player in use (ui-conventions §3.2),
  // and no notice repeats it.
  const chip = () => page.evaluate(() => (window as unknown as { __practice: { chip(): { state: string; text: string; open: boolean } } }).__practice.chip());
  await expect.poll(async () => (await chip()).state).toBe('demo');
  expect((await chip()).text).toContain('Demo player');
  await expect(page.locator('#notice')).toBeEmpty();
  await expect.poll(() => page.evaluate(() => (window as unknown as { __practice: { inputId(): string } }).__practice.inputId())).toMatch(/sim-player/);
  expect(errors).toEqual([]);
});

test('a take of scale-late through the simulated player gives the fixture’s score and verdict', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const want = JSON.parse(readFileSync(`${FIX}/scale-late.expected.json`, 'utf8')).expect;
  await page.goto(URL);
  await open(page, 'scale-late.mid');
  // One track with notes: it is the part you play.
  const row = page.getByRole('group', { name: 'Keys' });
  await expect(row.getByRole('button', { name: 'Play', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#partbar')).toContainText('125 BPM');
  await page.evaluate((n) => (window as unknown as { __practice: { pickPort(n: string | null, d: string): void } }).__practice.pickPort(n, 'input'), 'Demo player (simulated)');
  await useTake(page, 'scale-late.take.mid');

  await page.locator('#main').click();
  await page.keyboard.press('Space');
  const panel = page.getByRole('complementary', { name: 'Take' });
  await expect(panel).toBeVisible();
  // expected.json: score 70, notes 100 %, verdict tight, push/pull +30 ms (late).
  await expect(panel.locator('#take-score')).toHaveText(String(Math.round(want.score.value)));
  await expect(panel.locator('#take-notes')).toHaveText(`${Math.round(want.notes_pct.value)}%`);
  await expect(panel.locator('#take-verdict')).toHaveAttribute('data-verdict', want.verdict);
  await expect(panel.locator('#take-verdict')).toHaveText('Tight');
  await expect(panel.locator('#take-explanation')).not.toBeEmpty();
  await expect(panel.locator('#take-pushpull')).toHaveText(`${want.push_pull_ms.value} ms behind`);
  await expect(panel).toContainText(`${want.on} On · ${want.close} Close · ${want.off} Off · ${want.missed} missed · ${want.extras} extra`);
  // Two bars, each 8 notes 30 ms late: both name "late"; single bars because the piece is short.
  await expect(panel.locator('#take-worst .worst-line')).toHaveText(['bar 1: late', 'bar 2: late']);
  await expect(panel.locator('table.data tbody tr')).toHaveCount(1);
  await expect(panel.locator('table.data tbody tr')).toContainText('Keys');
  // A keys part in Notes and timing: no groove strip (in Notes and timing it is for drum parts only, §6.1, §10).
  await expect(panel.locator('#take-groove')).toHaveCount(0);
  expect(await page.evaluate(() => (window as unknown as { __practice: { groove(): unknown } }).__practice.groove())).toBeNull();
  // The overview strip has one bar per bar of the piece, coloured after the take.
  await expect(page.locator('.ov-bar.judged')).toHaveCount(2);
  await expect(page.locator('.ov-bar').first()).toHaveAttribute('aria-label', 'Bar 1: 70');
  // No text under 12px (ui-conventions §4): the strip's bar numbers and the legend's miss mark.
  await expect(page.locator('.ov-num').first()).toHaveCSS('font-size', '12px');
  expect(await page.locator('.lg-missed').first().evaluate((e) => getComputedStyle(e, '::after').fontSize)).toBe('12px');

  // Strictness re-judges the same take: at Relaxed (×1.5) 30 ms is On (≤ 30), so the score is 100.
  await settings(page);
  await page.getByLabel('Strictness').selectOption('relaxed');
  await expect(panel.locator('#take-score')).toHaveText('100');
  await settings(page);
  await page.getByLabel('Strictness').selectOption('normal');
  await expect(panel.locator('#take-score')).toHaveText('70');
  // ⚙ closed, so its popover doesn't cover the part bar.
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'Practice settings' })).toBeHidden();
  // Pressing the role the track already has changes nothing: the take stays judged.
  await row.getByRole('button', { name: 'Play', exact: true }).click();
  await expect(panel.locator('#take-score')).toHaveText('70');

  // The look of the controls comes from the shared base CSS (@miditools/ui/base.css): a transport button is 36px wide,
  // a pressed segment has the --line fill.
  await expect(page.locator('#play')).toHaveCSS('width', '36px');
  const fill = await row.getByRole('button', { name: 'Play', exact: true }).evaluate((b) => {
    const probe = document.createElement('div');
    probe.style.background = 'var(--line)';
    document.body.append(probe);
    const want = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return [getComputedStyle(b).backgroundColor, want];
  });
  expect(fill[0]).toBe(fill[1]);

  if (SHOTS) {
    mkdirSync(SHOTS, { recursive: true });
    await page.screenshot({ path: `${SHOTS}/practice-after-take.png` });
  }
  expect(errors).toEqual([]);
});

test('Play with no input in use opens the MIDI popover instead of starting a take', async ({ page }) => {
  await page.goto(URL);
  await open(page, 'scale-late.mid');
  await page.evaluate(() => (window as unknown as { __practice: { pickPort(n: string | null, d: string): void } }).__practice.pickPort(null, 'input'));
  await page.locator('#main').click();
  await page.keyboard.press('Space');
  await expect.poll(() => page.evaluate(() => (window as unknown as { __practice: { chip(): { open: boolean } } }).__practice.chip().open)).toBe(true);
  expect(await page.evaluate(() => (window as unknown as { __practice: { running(): boolean } }).__practice.running())).toBe(false);
});

test('the start card: the demo exercise opens with the demo player; Open a MIDI file… opens the file dialog; Use your own device opens the MIDI popover', async ({ page }) => {
  await page.goto(URL);
  const card = page.locator('#start');
  // Open a MIDI file…: straight to the file dialog, without the Open… menu.
  const chooser = page.waitForEvent('filechooser');
  await card.getByRole('button', { name: 'Open a MIDI file…' }).click();
  await chooser;
  await expect(page.getByRole('dialog', { name: 'Open' })).toBeHidden();
  // Use your own device: the MIDI popover.
  await card.getByRole('button', { name: 'Use your own device' }).click();
  await expect.poll(() => page.evaluate(() => (window as unknown as { __practice: { chip(): { open: boolean } } }).__practice.chip().open)).toBe(true);
  await page.keyboard.press('Escape');
  // Try a demo exercise: the first exercise of the first pack (Drums), its drum part to play, the demo player as input.
  await card.getByRole('button', { name: 'Try a demo exercise' }).click();
  await expect(page.locator('.ptitle')).toHaveText('Four on the floor: kick and off-beat hat');
  await expect(card).toBeHidden();
  await expect.poll(() => page.evaluate(() => (window as unknown as { __practice: { inputId(): string } }).__practice.inputId())).toMatch(/sim-player/);
  await expect(page.locator('#mode-notes')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#play')).toBeEnabled();
  await expect(page.locator('#play')).toBeFocused();
});

test('a part without notes on the chosen track, and Enter restarting a take', async ({ page }) => {
  await page.goto(URL);
  await open(page, 'scale-late.mid');
  await page.getByRole('group', { name: 'Keys' }).getByText('Mute').click();
  await expect(page.locator('#view-state')).toContainText('No notes to play on the chosen track');
  await expect(page.locator('#play')).toBeDisabled();
  await page.getByRole('group', { name: 'Keys' }).getByText('Play').click();
  await expect(page.locator('#view-state')).toBeHidden();

  await useTake(page, 'scale-late.take.mid');
  // At 20× a take is over in well under a second of real time, so a slow machine can judge it before a polled
  // assertion sees it running. Start and restart in one task instead: the first take is surely still running.
  const restart = await page.evaluate(() => {
    const hook = (window as unknown as { __practice: { running(): boolean; summary(): unknown; started(): number } }).__practice;
    const enter = () => document.getElementById('main')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true }));
    const before = hook.started();
    enter();
    const first = hook.running();
    // Enter again drops the running take, unjudged, and starts a new one: one more take started, not the same one running on.
    enter();
    return { first, second: hook.running(), judged: hook.summary() !== null, started: hook.started() - before };
  });
  expect(restart).toEqual({ first: true, second: true, judged: false, started: 2 });
  // The new take still ends with a judged take.
  await expect(page.locator('#take-score')).toHaveText('70');
});

test('drums on channel 10 get lanes and a per-voice table with General MIDI names', async ({ page }) => {
  await page.goto(URL);
  await open(page, 'drum-groove-flams-crosstalk.mid');
  await expect(page.locator('#partbar')).toContainText('drums');
  await page.locator('#main').click();
  // The demo take: every note of the part, a little behind.
  await page.keyboard.press('Space');
  const panel = page.getByRole('complementary', { name: 'Take' });
  await expect(panel.locator('table.data caption')).toHaveText('Per voice');
  // Kick 36, snare 38, closed hat 42: one row each, named from the General MIDI profile.
  const gm = JSON.parse(readFileSync('profiles/general-midi/general-midi.json', 'utf8'));
  const names = [36, 38, 42].map((n) => (Object.values(gm.voices) as { name: string; note: number }[]).find((v) => v.note === n)!.name);
  await expect(panel.locator('table.data tbody th')).toHaveText(names);
  await expect(panel.locator('#take-notes')).toHaveText('100%');
});

test('keyboard focus on a groove strip zone stays when the take is judged again', async ({ page }) => {
  await page.goto(URL);
  await open(page, 'drum-groove-flams-crosstalk.mid');
  await page.locator('#main').click();
  await page.keyboard.press('Space');
  const strip = page.locator('#take-groove-strip');
  await expect(strip).toBeVisible();
  // Strictness lives in the ⚙ popover, which takes the keyboard while open: it is opened once and closed again, so
  // the select stays in the page and the strip gets the keyboard back.
  await settings(page);
  await page.keyboard.press('Escape');
  // The strip's one zone in the tab order, then one step on (the strip's roving keys), so focus is not just the tab stop.
  await strip.locator('.zone[tabindex="0"]').focus();
  await page.keyboard.press('ArrowRight');
  const focusedKey = () => page.evaluate(() => (document.activeElement instanceof SVGElement && document.activeElement.closest('#take-groove-strip') ? (document.activeElement.dataset.key ?? null) : null));
  const key = await focusedKey();
  expect(key).not.toBeNull();
  await strip.evaluate((el) => ((el as unknown as { mark: boolean }).mark = true));
  // Strictness changes without moving focus (as a render from a hub status change would): the take is judged again.
  for (const s of ['strict', 'relaxed']) {
    await page.locator('#strictness').evaluate((el, v) => {
      (el as HTMLSelectElement).value = v;
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }, s);
    await expect(page.locator('#strictness')).toHaveValue(s);
    expect(await focusedKey()).toBe(key);
    await expect(strip).toHaveCount(1);
    await expect(page.locator('#take-groove')).toHaveCount(1);
    // The same strip, updated, not a new one.
    expect(await strip.evaluate((el) => (el as unknown as { mark?: boolean }).mark === true)).toBe(true);
  }
});

test('a keys part in Groove mode gets one groove strip row for the whole part; Notes and timing gets none', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  type Groove = { steps: number; beats: number[]; rows: { id: string; label: string; offsetMs: (number | null)[]; hits: (number | null)[] | null }[]; hasZone(row: string, step: number): boolean } | null;
  const groove = () =>
    page.evaluate(() => {
      const g = (window as unknown as { __practice: { groove(): Groove } }).__practice.groove();
      return g && { steps: g.steps, beats: g.beats, rows: g.rows, zones: g.rows.map((r) => Array.from({ length: g.steps }, (_, i) => g.hasZone(r.id, i))) };
    });
  await page.goto(URL);
  await open(page, 'chords-spread.mid');
  await expect(page.getByRole('group', { name: 'Keys' }).getByRole('button', { name: 'Play', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.locator('#mode-timing').click();
  await page.evaluate((n) => (window as unknown as { __practice: { pickPort(n: string | null, d: string): void } }).__practice.pickPort(n, 'input'), 'Demo player (simulated)');
  await useTake(page, 'chords-spread.take.mid');
  await page.locator('#main').click();
  await page.keyboard.press('Space');
  const panel = page.getByRole('complementary', { name: 'Take' });
  await expect(panel.locator('#take-groove-strip')).toBeVisible();
  // chords-spread (fixtures.build.ts): 4/4 at 125 BPM, four 4-note half-note chords at 0, 960, 1920, 2880 ms = bar 1
  // beats 1 and 3, bar 2 beats 1 and 3. On 16ths and triplets alike (4 against 4): 16ths, 16 steps, beats 1, 5, 9, 13.
  // One row, the track's name. Step 1 (chords 1 and 3): offsets 0, 8, 16, 24, 30, 30, 30, 30, sum 168 / 8 = +21,
  // 8 hits. Step 9 (chords 2 and 4): −12, −4, 4, 12, −20, 0, 20, 40, sum 40 / 8 = +5, 8 hits. Not calibrated: no latency.
  const g = await groove();
  expect(g).not.toBeNull();
  expect(g!.steps).toBe(16);
  expect(g!.beats).toEqual([0, 4, 8, 12]);
  expect(g!.rows.map((r) => r.label)).toEqual(['Keys']);
  const want = Array.from({ length: 16 }, (_, i) => ({ 0: 21, 8: 5 })[i] ?? null);
  expect(g!.rows[0].offsetMs).toEqual(want);
  expect(g!.rows[0].hits).toEqual(want.map((x) => (x === null ? null : 8)));
  expect(g!.zones[0]).toEqual(want.map((x) => x !== null));

  // Notes and timing: changing the mode drops the take, and a new take of the keys part has no strip.
  await page.locator('#mode-notes').click();
  await expect(panel.locator('#take-groove')).toHaveCount(0);
  await useTake(page, 'chords-spread.take.mid');
  await page.locator('#main').click();
  await page.keyboard.press('Space');
  await expect(panel.locator('#take-score')).toHaveText('89');
  await expect(panel.locator('#take-groove')).toHaveCount(0);
  expect(await groove()).toBeNull();
  expect(errors).toEqual([]);
});

test('a part of two keys tracks in Groove mode: one groove strip row named after both', async ({ page }) => {
  test.slow();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(URL);
  // goal1-bass (apps/practice/tests/goals.build.ts): tracks Drums, Keys, Bass, Lead in that order, 112 bars.
  await open(page, 'goal1-bass.mid');
  const row = (name: string) => page.getByRole('group', { name, exact: true });
  await row('Bass').getByText('Play', { exact: true }).click();
  await row('Drums').getByText('Mute', { exact: true }).click();
  await row('Lead').getByText('Mute', { exact: true }).click();
  await expect(row('Keys').getByRole('button', { name: 'Play', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(row('Bass').getByRole('button', { name: 'Play', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.locator('#mode-timing').click();
  await page.evaluate((n) => (window as unknown as { __practice: { pickPort(n: string | null, d: string): void } }).__practice.pickPort(n, 'input'), 'Demo player (simulated)');
  // The demo take plays both parts.
  await page.locator('#main').click();
  await page.keyboard.press('Space');
  await expect(page.locator('#play')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#play')).toHaveAttribute('aria-pressed', 'false', { timeout: 90_000 });
  const panel = page.getByRole('complementary', { name: 'Take' });
  await expect(panel.locator('#take-groove-strip')).toBeVisible();
  // One row for the whole part, its tracks' names in file order joined with " + ".
  const labels = await page.evaluate(() => (window as unknown as { __practice: { groove(): { rows: { label: string }[] } | null } }).__practice.groove()?.rows.map((r) => r.label));
  expect(labels).toEqual(['Keys + Bass']);
  expect(errors).toEqual([]);
});

test('unplugging the input mid-take stops it without judging', async ({ page }) => {
  await page.goto(URL);
  await open(page, 'scale-late.mid');
  // Start and pull the cable in one task, so the take is surely running on the accelerated clock.
  await page.evaluate(() => {
    document.getElementById('main')!.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true }));
    const hook = (window as unknown as { __practice: { running(): boolean; unplugPlayer(): void } }).__practice;
    if (!hook.running()) throw new Error('the take did not start');
    hook.unplugPlayer();
  });
  await expect(page.locator('#notice')).toContainText('Demo player (simulated) was unplugged during the take');
  await expect(page.locator('#play')).toHaveAttribute('aria-pressed', 'false');
  // Not judged: the Take panel still has no take.
  const panel = page.getByRole('complementary', { name: 'Take' });
  await expect(panel.locator('#take-score')).toHaveCount(0);
  await expect(panel).toContainText('No take yet.');
  // Plugged back in, the chip picks it again and Enter plays the take.
  await page.evaluate(() => (window as unknown as { __practice: { replugPlayer(): void } }).__practice.replugPlayer());
  await expect.poll(() => page.evaluate(() => (window as unknown as { __practice: { inputId(): string } }).__practice.inputId())).toMatch(/sim-player/);
  await page.locator('#main').click();
  await page.keyboard.press('Enter');
  await expect(page.locator('#play')).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Space');
});

test('Space and Enter on a focused control do that control’s action, not the take’s', async ({ page }) => {
  await page.goto(URL);
  await open(page, 'scale-late.mid');
  const running = () => page.evaluate(() => (window as unknown as { __practice: { running(): boolean } }).__practice.running());
  for (const key of ['Enter', 'Space']) {
    await page.locator('#open-menu').focus();
    await page.keyboard.press(key);
    await expect(page.getByRole('dialog', { name: 'Open' })).toBeVisible();
    expect(await running()).toBe(false);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog', { name: 'Open' })).toBeHidden();
  }
  await page.locator('#metronome').focus();
  await page.keyboard.press('Space');
  await expect(page.locator('#metronome')).toHaveAttribute('aria-pressed', 'false');
  expect(await running()).toBe(false);
  await page.locator('#metronome').focus();
  await page.keyboard.press('Space');
  await expect(page.locator('#metronome')).toHaveAttribute('aria-pressed', 'true');
  expect(await running()).toBe(false);
  // On a transport button Space is play / stop (ui-conventions §5.4): on Loop it starts a take and leaves the loop off.
  const started = () => page.evaluate(() => (window as unknown as { __practice: { started(): number } }).__practice.started());
  await page.locator('#loop').focus();
  await page.keyboard.press('Space');
  expect(await started()).toBe(1);
  await expect(page.locator('#loop')).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('#play')).toHaveAttribute('aria-pressed', 'false');
});

test('the Progress link’s hash opens the page on Progress', async ({ page }) => {
  await page.goto(`${URL}#progress`);
  await expect(page.getByRole('link', { name: 'Progress', exact: true })).toHaveAttribute('aria-current', 'page');
  await expect(page.locator('#panel')).toBeVisible();
  await expect(page.locator('#panel h2').first()).toHaveText(/^Progress/);
  // Back to Practise: the hash goes, so a reload opens Practise.
  await page.getByRole('link', { name: 'Practise', exact: true }).click();
  await expect(page.locator('#panel')).toBeHidden();
  expect(new globalThis.URL(page.url()).hash).toBe('');
});

test('a click on Progress puts #progress in the URL: a reload keeps Progress, Back returns to Practise', async ({ page }) => {
  await page.goto(URL);
  const progress = page.getByRole('link', { name: 'Progress', exact: true });
  await progress.click();
  await expect(page.locator('#panel')).toBeVisible();
  expect(new globalThis.URL(page.url()).hash).toBe('#progress');
  await page.reload();
  await expect(page.locator('#panel')).toBeVisible();
  await expect(progress).toHaveAttribute('aria-current', 'page');
  await page.goBack();
  await expect(page.locator('#panel')).toBeHidden();
  await expect(page.getByRole('link', { name: 'Practise', exact: true })).toHaveAttribute('aria-current', 'page');
  expect(new globalThis.URL(page.url()).hash).toBe('');
});

test('Progress follows #progress only: closed from inside it, the keyboard goes to its link; a hash typed during a take is undone; the skip link keeps it open', async ({ page }) => {
  await page.goto(URL);
  await open(page, 'scale-late.mid');
  const progress = page.getByRole('link', { name: 'Progress', exact: true });
  await progress.click();
  await expect(page.locator('#export-progress')).toBeVisible();
  // Space with the keyboard in the panel starts a take, which shows the falling notes: the keyboard goes to the link.
  const closed = await page.evaluate(() => {
    document.getElementById('export-progress')!.focus();
    const key = (k: string, code: string) => document.getElementById('main')!.dispatchEvent(new KeyboardEvent('keydown', { key: k, code, bubbles: true }));
    key(' ', 'Space');
    const r = { panelHidden: document.getElementById('panel')!.hidden, focus: document.activeElement?.id };
    key('Escape', 'Escape');
    return r;
  });
  expect(closed).toEqual({ panelHidden: true, focus: 'nav-progress' });
  await expect(page.locator('#play')).toHaveAttribute('aria-pressed', 'false');

  // A loop runs until stopped: #progress typed during it is undone, and the page stays on Practise.
  await page.locator('#main').click();
  await page.keyboard.press('l');
  await expect(page.locator('#loop')).toHaveAttribute('aria-pressed', 'true');
  const typed = await page.evaluate(async () => {
    const hook = (window as unknown as { __practice: { running(): boolean } }).__practice;
    const key = (k: string, code: string) => document.getElementById('main')!.dispatchEvent(new KeyboardEvent('keydown', { key: k, code, bubbles: true }));
    key(' ', 'Space');
    location.hash = '#progress';
    await new Promise((r) => window.addEventListener('hashchange', r, { once: true }));
    await new Promise((r) => setTimeout(r, 0));
    const r = { running: hook.running(), hash: location.hash, panelHidden: document.getElementById('panel')!.hidden };
    key('Escape', 'Escape');
    return r;
  });
  expect(typed).toEqual({ running: true, hash: '', panelHidden: true });
  await expect(page.locator('#play')).toHaveAttribute('aria-pressed', 'false');

  // The shell's skip link focuses the main area and leaves the address as it is: Progress stays open and current.
  await progress.click();
  await expect(page.locator('#panel')).toBeVisible();
  await page.getByRole('link', { name: 'Skip to Practice' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('#main')).toBeFocused();
  expect(await page.evaluate(() => location.hash)).toBe('#progress');
  await expect(page.locator('#panel')).toBeVisible();
  await expect(progress).toHaveAttribute('aria-current', 'page');
});

test('single-key shortcuts work with a button or select focused, not in the Speed field (ui-conventions §5.4)', async ({ page }) => {
  await page.goto(URL);
  await open(page, 'scale-late.mid');
  const loop = page.locator('#loop');
  const metronome = page.locator('#metronome');
  await expect(loop).toHaveAttribute('aria-pressed', 'false');
  await expect(metronome).toHaveAttribute('aria-pressed', 'true');
  // A focused button: L turns the loop on, the button keeps the keyboard.
  await metronome.focus();
  await page.keyboard.press('l');
  await expect(loop).toHaveAttribute('aria-pressed', 'true');
  await expect(metronome).toBeFocused();
  // A focused select in the tool bar (Count-in; Strictness is inside the ⚙ dialog, whose keys are its own): K turns
  // the metronome off, the select's value stays (1 bar is the default).
  await page.locator('#count-in').focus();
  await page.keyboard.press('k');
  await expect(metronome).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('#count-in')).toHaveValue('1');
  // The Speed field takes keys as typing: L there leaves the loop on.
  await page.locator('#tempo').focus();
  await page.keyboard.press('l');
  await expect(loop).toHaveAttribute('aria-pressed', 'true');
});

test('keyboard focus stays on the control being changed', async ({ page }) => {
  await page.goto(URL);
  await open(page, 'scale-late.mid');
  await settings(page);
  await page.locator('#strictness').focus();
  // Chromium changes a closed select's value with the arrow keys.
  await page.keyboard.press('ArrowDown');
  await expect(page.locator('#strictness')).toHaveValue('strict');
  await expect(page.locator('#strictness')).toBeFocused();
  await page.getByRole('group', { name: 'Keys' }).getByRole('button', { name: 'Mute', exact: true }).focus();
  await page.keyboard.press('Space');
  await expect(page.getByRole('group', { name: 'Keys' }).getByRole('button', { name: 'Mute', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('group', { name: 'Keys' }).getByRole('button', { name: 'Mute', exact: true })).toBeFocused();
});

test('with backing and click on a MIDI output, no audio latency applies and no calibration warning shows', async ({ page }) => {
  await page.goto(URL);
  await expect(page.locator('#calibration')).toHaveText('Not calibrated');
  await page.evaluate(() => (window as unknown as { __practice: { addOutput(): void } }).__practice.addOutput());
  await page.evaluate((n) => (window as unknown as { __practice: { pickPort(n: string | null, d: string): void } }).__practice.pickPort(n, 'output'), 'Demo receiver (simulated)');
  await expect(page.locator('#calibration')).toBeHidden();
});

test('every figure in the take panel has its one-line explanation', async ({ page }) => {
  await page.goto(URL);
  await open(page, 'scale-late.mid');
  await useTake(page, 'scale-late.take.mid');
  await page.locator('#main').click();
  await page.keyboard.press('Space');
  const panel = page.getByRole('complementary', { name: 'Take' });
  for (const id of ['#take-score-why', '#take-notes-why', '#take-explanation', '#take-pushpull-why']) await expect(panel.locator(id)).not.toBeEmpty();
});

type Hook = {
  passes(): { n: number; tempoPct: number; score: number | null; missed: number; extras: number }[];
  wait(): { advanced: number; done: boolean; wrong: number; score: number | null; notesPct: number | null } | null;
  tempo(): number;
  running(): boolean;
  started(): number;
  restAt(): number;
  summary(): { score: number | null } | null;
};
const hook = <T>(page: Page, f: (h: Hook) => T) => page.evaluate(`(${f.toString()})(window.__practice)`) as Promise<T>;

test('a two-bar loop of loop-speed-trainer with the speed trainer: each pass judged at its tempo, as expected.json', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const want = JSON.parse(readFileSync(`${FIX}/loop-speed-trainer.expected.json`, 'utf8')).expect;
  await page.goto(URL);
  await open(page, 'loop-speed-trainer.mid');
  await useTake(page, 'loop-speed-trainer.take.mid');
  // Drag across both bars of the overview strip.
  const bars = page.locator('.ov-bar');
  await expect(bars).toHaveCount(2);
  const a = (await bars.nth(0).boundingBox())!;
  const b = (await bars.nth(1).boundingBox())!;
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 5 });
  await page.mouse.up();
  await expect(page.locator('#loop')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#loop-range')).toHaveText('bars 1–2');
  await expect(page.locator('.ov-bar[data-loop]')).toHaveCount(2);
  // L toggles the loop; the range stays.
  await page.locator('#main').click();
  await page.keyboard.press('l');
  await expect(page.locator('#loop')).toHaveAttribute('aria-pressed', 'false');
  await settings(page);
  await expect(page.locator('#trainer')).toBeDisabled();
  await expect(page.locator('#trainer-why')).toHaveText('Needs Loop on.');
  // Keys typed inside the open ⚙ dialog are the dialog's: close it, then L.
  await page.keyboard.press('Escape');
  await page.keyboard.press('l');
  await expect(page.locator('#loop')).toHaveAttribute('aria-pressed', 'true');
  await settings(page);
  await page.locator('#trainer').check();
  await page.locator('#tempo').fill('80');
  await page.locator('#tempo').press('Tab');
  await expect(page.locator('#tempo')).toHaveValue('80');

  await page.locator('#main').click();
  await page.keyboard.press('Space');
  // A playhead runs along the strip while the loop plays.
  await expect(page.locator('.ov-head')).toBeVisible();
  await expect.poll(() => hook(page, (h) => h.passes().length), { timeout: 30_000 }).toBeGreaterThanOrEqual(4);
  const passes = (await hook(page, (h) => h.passes())).slice(0, 4);
  expect(passes.map((p) => p.tempoPct)).toEqual(want.tempo_pcts);
  passes.forEach((p, i) => expect(Math.abs(p.score! - want[`score_pass${i + 1}`].value)).toBeLessThanOrEqual(want[`score_pass${i + 1}`].tolerance));
  // The take panel lists the passes as they end, while the loop goes on.
  const panel = page.getByRole('complementary', { name: 'Take' });
  const rows = panel.locator('#take-passes tbody tr');
  for (const [i, text] of ['1 80% 100', '2 85% 88', '3 85% 93', '4 90% 100'].entries()) await expect(rows.nth(i)).toHaveText(text.split(' ').join(''));
  await expect(page.locator('#tempo')).toHaveValue(String(want.next_tempo_pct));
  if (SHOTS) {
    mkdirSync(SHOTS, { recursive: true });
    await page.screenshot({ path: `${SHOTS}/practice-aids.png` });
  }
  // The take ends after four passes: the fifth, at 95 %, and every later one have nothing played. They are named,
  // not scored, and the fourth stays on screen; with no score the tempo stays. At 20× a silent pass lasts about
  // 200 ms, so which one is named by the time this is read depends on the machine's load: any from the fifth on.
  await expect(panel.locator('#take-silent')).toHaveText(/^Nothing played in pass ([5-9]|[1-9]\d+)\.$/);
  await expect(panel.locator('#take-head')).toHaveText('Pass 4');
  await page.keyboard.press('Space');
  await expect(page.locator('#play')).toHaveAttribute('aria-pressed', 'false');
  expect(await hook(page, (h) => h.passes().length)).toBe(4);
  await expect(rows).toHaveCount(4);
  // After the loop the panel keeps the last pass played, at its tempo; the strip keeps its colours.
  await expect(panel.locator('#take-head')).toHaveText('Pass 4');
  await expect(panel.locator('#take-tempo')).toHaveText('90%');
  await expect(page.locator('#tempo')).toHaveValue('95');
  await expect(page.locator('.ov-bar.judged')).toHaveCount(2);
  await expect(page.locator('.ov-head')).toBeHidden();
  expect(errors).toEqual([]);
});

test('the demo player in a loop with the speed trainer: the passes after a tempo step are played at their tempo', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(URL);
  await open(page, 'loop-speed-trainer.mid');
  // No take file: the simulated player plays the demo.
  await page.locator('#main').click();
  await page.keyboard.press('l');
  await expect(page.locator('#loop')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#loop-range')).toHaveText('bars 1–2');
  await settings(page);
  await page.locator('#trainer').check();
  await page.locator('#tempo').fill('80');
  await page.locator('#tempo').press('Tab');
  await page.locator('#main').click();
  await page.keyboard.press('Space');
  // The demo's offsets for its first 6 × 15 notes all lie within the Close window (transport-demo.test.ts checks
  // the seed): every note matched, nothing extra, score ≥ 70 in every pass, at every tempo. Pass 1
  // scores 90 (10 On, 5 Close), so pass 2 is the first at a new tempo (85 %); transport-demo.test.ts has the sequence.
  const check = async (n: number) => {
    await expect.poll(() => hook(page, (h) => h.passes().length), { timeout: 30_000 }).toBeGreaterThanOrEqual(n);
    for (const p of (await hook(page, (h) => h.passes())).slice(0, n)) {
      expect([p.n, p.missed, p.extras]).toEqual([p.n, 0, 0]);
      expect(p.score!).toBeGreaterThanOrEqual(70);
    }
  };
  await check(4);
  await check(6);
  await page.keyboard.press('Space');
  expect((await hook(page, (h) => h.passes())).slice(0, 6).some((p) => p.tempoPct > 80)).toBe(true);
  expect(errors).toEqual([]);
});

test('a view update that throws during a loop: a notice, the passes go on, and the next take clears it', async ({ page }) => {
  await page.goto(URL);
  await open(page, 'loop-speed-trainer.mid');
  await page.locator('#main').click();
  await page.keyboard.press('l');
  await expect(page.locator('#loop')).toHaveAttribute('aria-pressed', 'true');
  await page.evaluate(() => (window as unknown as { __practice: { failNextViewUpdate(): void } }).__practice.failNextViewUpdate());
  await page.keyboard.press('Space');
  // The first pass decision's view update throws; the loop plays on and later passes are judged.
  await expect.poll(() => hook(page, (h) => h.passes().length), { timeout: 30_000 }).toBeGreaterThanOrEqual(2);
  await expect(page.locator('#notice')).toContainText('The page could not be updated during the take');
  await page.keyboard.press('Space');
  await expect(page.locator('#play')).toHaveAttribute('aria-pressed', 'false');
  // The next take starts without it.
  await page.keyboard.press('Space');
  await expect(page.locator('#play')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#notice')).not.toContainText('The page could not be updated during the take');
  await page.keyboard.press('Space');
});

test('the strip chooses bars with the keyboard, and Loop these bars loops a worst bar', async ({ page }) => {
  await page.goto(URL);
  await open(page, 'scale-late.mid');
  await page.locator('#overview').focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('#loop-range')).toHaveText('bar 1');
  await page.keyboard.press('Shift+ArrowRight');
  await expect(page.locator('#loop-range')).toHaveText('bars 1–2');
  // Shift+Home and Shift+End grow the range from bar 1 to the first and the last bar (scale-late has 2).
  await page.keyboard.press('Shift+Home');
  await expect(page.locator('#loop-range')).toHaveText('bar 1');
  await page.keyboard.press('Shift+End');
  await expect(page.locator('#loop-range')).toHaveText('bars 1–2');
  await expect(page.locator('#overview')).toBeFocused();
  // The anchor the range grows from is marked on bar 1, and named.
  await expect(page.locator('.ov-bar[data-bar="1"] .ov-anchor')).toHaveCount(1);
  await expect(page.locator('#overview')).toHaveAttribute('aria-label', /Looping: bars 1–2\. Shift extends from bar 1\./);
  // L off: the bars stay chosen, not looping.
  await page.keyboard.press('l');
  await expect(page.locator('#overview')).not.toHaveClass(/looping/);
  await expect(page.locator('#overview')).toHaveAttribute('aria-label', /Chosen, not looping: bars 1–2\./);
  await page.keyboard.press('l');
  await page.keyboard.press('Escape');
  await expect(page.locator('#loop')).toHaveAttribute('aria-pressed', 'false');

  await useTake(page, 'scale-late.take.mid');
  await page.locator('#main').click();
  await page.keyboard.press('Space');
  const panel = page.getByRole('complementary', { name: 'Take' });
  await expect(panel.locator('#take-worst li')).toHaveCount(2);
  await panel.getByRole('button', { name: 'Loop bar 2' }).click();
  await expect(page.locator('#loop')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#loop-range')).toHaveText('bar 2');
  await expect.poll(() => hook(page, (h) => h.running())).toBe(true);
  await page.locator('#main').click();
  await page.keyboard.press('Space');
  await expect(page.locator('#play')).toHaveAttribute('aria-pressed', 'false');
});

test('a wait-mode take of wait-mode scores notes only, as expected.json', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const want = JSON.parse(readFileSync(`${FIX}/wait-mode.expected.json`, 'utf8')).expect;
  await page.goto(URL);
  await open(page, 'wait-mode.mid');
  // Wait mode is for Notes and timing only: in Groove mode it is off, with the reason.
  await page.locator('#mode-timing').click();
  await expect(page.locator('#mode-timing')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#wait')).toBeDisabled();
  await expect(page.locator('#wait-why')).toHaveText('Wait needs Notes and timing: Groove mode judges only when you play.');
  await page.locator('#mode-notes').click();
  await expect(page.locator('#mode-notes')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#mode-timing')).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('#wait-why')).toBeHidden();
  // With backing on a MIDI output, the Clock box says as text why it is off in wait mode.
  await page.evaluate(() => (window as unknown as { __practice: { addOutput(): void } }).__practice.addOutput());
  await page.evaluate((n) => (window as unknown as { __practice: { pickPort(n: string | null, d: string): void } }).__practice.pickPort(n, 'output'), 'Demo receiver (simulated)');
  await settings(page);
  await expect(page.locator('#send-clock')).toBeEnabled();
  await page.locator('#wait').click();
  await expect(page.locator('#wait')).toHaveAttribute('aria-pressed', 'true');
  await settings(page);
  await expect(page.locator('#send-clock')).toBeDisabled();
  await expect(page.locator('#send-clock-why')).toHaveText('No clock in wait mode: playback waits for you.');
  await expect(page.locator('#send-clock')).toHaveAttribute('aria-describedby', 'send-clock-why');
  await page.locator('#wait').click();
  await expect(page.locator('#wait')).toHaveAttribute('aria-pressed', 'false');
  await settings(page);
  await expect(page.locator('#send-clock-why')).toHaveText('Sends MIDI clock and Start/Stop on the output, so a drum machine or sequencer follows.');
  // Clock belongs to the output it was turned on for: unplugged (with the input too) and plugged back, it is still on.
  await page.locator('#send-clock').check();
  const port = (f: string, arg?: unknown) => page.evaluate(`window.__practice.${f}(${arg === undefined ? '' : JSON.stringify(arg)})`);
  await port('plugOutput', false);
  await port('unplugPlayer');
  await expect(page.locator('#send-clock')).toBeDisabled();
  await port('plugOutput', true);
  await port('replugPlayer');
  await expect(page.locator('#send-clock')).toBeEnabled();
  await expect(page.locator('#send-clock')).toBeChecked();
  // Another output turns it off.
  await port('addOutput', 'Second receiver (simulated)');
  await page.evaluate(() => (window as unknown as { __practice: { pickPort(n: string | null, d: string): void } }).__practice.pickPort('Second receiver (simulated)', 'output'));
  await expect(page.locator('#send-clock')).toBeEnabled();
  await expect(page.locator('#send-clock')).not.toBeChecked();
  await page.evaluate(() => (window as unknown as { __practice: { pickPort(n: string | null, d: string): void } }).__practice.pickPort(null, 'output'));
  await useTake(page, 'wait-mode.take.mid');
  await page.locator('#main').click();
  await page.keyboard.press('w');
  await expect(page.locator('#wait')).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Space');
  const panel = page.getByRole('complementary', { name: 'Take' });
  await expect(panel.locator('#take-score')).toHaveText(String(Math.round(want.score.value)));
  const w = (await hook(page, (h) => h.wait()))!;
  expect([w.advanced, w.done, w.wrong]).toEqual([want.advanced, want.done, want.wrong]);
  expect(Math.abs(w.score! - want.score.value)).toBeLessThanOrEqual(want.score.tolerance);
  expect(Math.abs(w.notesPct! - want.notes_pct.value)).toBeLessThanOrEqual(want.notes_pct.tolerance);
  await expect(panel.locator('#take-notes')).toHaveText(`${Math.round(want.notes_pct.value)}%`);
  await expect(panel.locator('#take-wrong')).toHaveText(String(want.wrong));
  await expect(panel.locator('#take-wait')).toContainText('timing is not judged');
  // No timing verdict in wait mode.
  await expect(panel.locator('#take-verdict')).toHaveCount(0);
  await expect(panel.locator('#take-pushpull')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('speed % with the + and − keys: 5 % steps from 25 to 120, with its BPM, shown in the take panel', async ({ page }) => {
  await page.goto(URL);
  await open(page, 'scale-late.mid');
  await page.locator('#main').click();
  for (let i = 0; i < 3; i++) await page.keyboard.press('-');
  await expect(page.locator('#tempo')).toHaveValue('85');
  // scale-late.mid is at 125 BPM: 85 % is 106.25 → 106 BPM, 90 % is 112.5 → 113 BPM.
  await expect(page.locator('#speed-bpm')).toHaveText('85% · 106 BPM');
  await expect(page.getByLabel('Speed (% of the file’s tempo)')).toHaveValue('85');
  await page.keyboard.press('+');
  await expect(page.locator('#tempo')).toHaveValue('90');
  await expect(page.locator('#speed-bpm')).toHaveText('90% · 113 BPM');
  for (let i = 0; i < 10; i++) await page.keyboard.press('+');
  await expect(page.locator('#tempo')).toHaveValue('120');
  for (let i = 0; i < 25; i++) await page.keyboard.press('-');
  await expect(page.locator('#tempo')).toHaveValue('25');
  expect(await hook(page, (h) => h.tempo())).toBe(25);
  // A focused select is not a field: + still steps the speed (ui-conventions §5.4), and Count-in keeps its value.
  // (Count-in, a select left in the tool bar: keys typed inside the ⚙ dialog are the dialog's.)
  await page.locator('#count-in').focus();
  await page.keyboard.press('+');
  await expect(page.locator('#tempo')).toHaveValue('30');
  await expect(page.locator('#count-in')).toHaveValue('1');
  await page.locator('#main').click();
  for (let i = 0; i < 12; i++) await page.keyboard.press('+');
  await expect(page.locator('#tempo')).toHaveValue('90');
  // The demo take at 90 %: the panel names the tempo.
  await page.keyboard.press('Space');
  await expect(page.getByRole('complementary', { name: 'Take' }).locator('#take-tempo')).toHaveText('90%');
});

test('K turns the metronome on and off when no take runs; the keys say so in their tooltips', async ({ page }) => {
  await page.goto(URL);
  await open(page, 'scale-late.mid');
  const metronome = page.locator('#metronome');
  await expect(page.getByTitle('Metronome (K)')).toHaveAttribute('aria-keyshortcuts', 'K');
  await expect(page.locator('#loop')).toHaveAttribute('title', /^Loop \(L\): /);
  await expect(page.locator('#wait')).toHaveAttribute('title', /^Wait \(W\): /);
  await expect(metronome).toHaveAttribute('aria-pressed', 'true');
  await page.locator('#main').click();
  await page.keyboard.press('k');
  await expect(metronome).toHaveAttribute('aria-pressed', 'false');
  await page.keyboard.press('K');
  await expect(metronome).toHaveAttribute('aria-pressed', 'true');
  // In the tempo field single keys are typing, not shortcuts.
  await page.locator('#tempo').focus();
  for (const key of ['k', 'l', 'Home']) await page.keyboard.press(key);
  await expect(metronome).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#loop')).toHaveAttribute('aria-pressed', 'false');
  // With Ctrl held K is not the metronome.
  await page.locator('#main').click();
  await page.keyboard.press('Control+k');
  await expect(metronome).toHaveAttribute('aria-pressed', 'true');
  // During a take (a loop, so it runs until stopped) the metronome is locked, and K leaves it.
  await page.keyboard.press('l');
  await page.keyboard.press('Space');
  await expect.poll(() => hook(page, (h) => h.running())).toBe(true);
  await expect(metronome).toBeDisabled();
  await page.keyboard.press('k');
  await expect(metronome).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Space');
  await expect(page.locator('#play')).toHaveAttribute('aria-pressed', 'false');
  await page.keyboard.press('k');
  await expect(metronome).toHaveAttribute('aria-pressed', 'false');
});

test('Home takes the falling notes back to where the next take starts; on the strip it is the strip’s own', async ({ page }) => {
  await page.goto(URL);
  // scale-late: 125 BPM in 4/4, so a bar is 4 × 480 = 1920 ms and bar 2 starts at 1920 ms.
  await open(page, 'scale-late.mid');
  const restAt = () => hook(page, (h) => h.restAt());
  await page.locator('#overview').focus();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('#loop-range')).toHaveText('bar 2');
  // On the strip Home chooses bar 1, as before.
  await page.keyboard.press('Home');
  await expect(page.locator('#loop-range')).toHaveText('bar 1');
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('#loop-range')).toHaveText('bar 2');
  // No take yet: the views rest at bar 1; Home moves them to the loop's first bar, where the next take starts.
  await page.locator('#main').click();
  expect(await restAt()).toBe(0);
  await page.keyboard.press('Home');
  expect(await restAt()).toBe(1920);
  // A take of the bar 2 loop: afterwards the views rest where it started.
  await page.keyboard.press('Space');
  await expect.poll(() => hook(page, (h) => h.running())).toBe(true);
  const started = await hook(page, (h) => h.started());
  // While a take runs Home does nothing: the take goes on, not restarted.
  await page.keyboard.press('Home');
  expect(await hook(page, (h) => h.running())).toBe(true);
  expect(await hook(page, (h) => h.started())).toBe(started);
  await page.keyboard.press('Space');
  await expect(page.locator('#play')).toHaveAttribute('aria-pressed', 'false');
  expect(await restAt()).toBe(1920);
  // Loop off: the next take starts at bar 1, but the views still show where the last one started until Home.
  await page.keyboard.press('l');
  await expect(page.locator('#loop')).toHaveAttribute('aria-pressed', 'false');
  expect(await restAt()).toBe(1920);
  await page.keyboard.press('Home');
  expect(await restAt()).toBe(0);
  // Loop on again: the next take starts at bar 2 again, where the views already are after the take.
  await page.keyboard.press('l');
  expect(await restAt()).toBe(1920);
  await page.keyboard.press('Home');
  expect(await restAt()).toBe(1920);
});

test('Home leaves a judged take alone: a strictness change after it re-judges the take as before', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(URL);
  await open(page, 'scale-late.mid');
  await useTake(page, 'scale-late.take.mid');
  await page.locator('#main').click();
  await page.keyboard.press('Space');
  const panel = page.getByRole('complementary', { name: 'Take' });
  await expect(panel.locator('#take-score')).toHaveText('70');
  // Bar 2 chosen: the next take starts elsewhere than this one did, so Home moves the views.
  await page.locator('#overview').focus();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('#loop-range')).toHaveText('bar 2');
  await page.locator('#main').click();
  await page.keyboard.press('Home');
  expect(await hook(page, (h) => h.restAt())).toBe(1920);
  // Strict and back to Normal: the same take judged again, so the same score as before Home.
  await settings(page);
  await page.locator('#strictness').selectOption('strict');
  await settings(page);
  await page.locator('#strictness').selectOption('normal');
  await expect(panel.locator('#take-score')).toHaveText('70');
  expect(await hook(page, (h) => h.summary()?.score)).toBe(70);
  expect(errors).toEqual([]);
});

test('Home after a loop keeps its passes through a strictness change', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(URL);
  await open(page, 'scale-late.mid');
  await page.locator('#overview').focus();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('#loop-range')).toHaveText('bar 2');
  await page.locator('#main').click();
  await page.keyboard.press('Space');
  await expect.poll(() => hook(page, (h) => h.passes().length), { timeout: 30_000 }).toBeGreaterThanOrEqual(2);
  await page.keyboard.press('Space');
  await expect(page.locator('#play')).toHaveAttribute('aria-pressed', 'false');
  const passes = (await hook(page, (h) => h.passes())).length;
  await expect(page.locator('#take-passes')).toBeVisible();
  // Loop off: the next take starts at bar 1, the loop started at bar 2.
  await page.keyboard.press('l');
  await page.keyboard.press('Home');
  expect(await hook(page, (h) => h.restAt())).toBe(0);
  await settings(page);
  await page.locator('#strictness').selectOption('strict');
  expect((await hook(page, (h) => h.passes())).length).toBe(passes);
  await expect(page.locator('#take-passes')).toBeVisible();
  expect(errors).toEqual([]);
});

test('W after Home: Wait turns the loop off, so the views go back to where the last take started', async ({ page }) => {
  await page.goto(URL);
  // scale-late: bar 2 starts at 1920 ms (125 BPM, 4/4).
  await open(page, 'scale-late.mid');
  await page.locator('#overview').focus();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('#loop-range')).toHaveText('bar 2');
  await page.locator('#main').click();
  await page.keyboard.press('Home');
  expect(await hook(page, (h) => h.restAt())).toBe(1920);
  await page.keyboard.press('w');
  await expect(page.locator('#wait')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#loop')).toHaveAttribute('aria-pressed', 'false');
  // No take yet: the next one, in wait mode, starts at bar 1.
  expect(await hook(page, (h) => h.restAt())).toBe(0);
});

type ShellHook = { collapsed(side: 'left' | 'right'): boolean };
const shellHook = (page: Page) => page.evaluate(() => (window as unknown as { __practice: { shell(): ShellHook } }).__practice.shell().collapsed('right'));

test('Practice sits in the shared shell: tool switcher, ] for the Take panel, status bar context and keys', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(URL);
  // App bar: Miditools / Practice, the switcher a menu button that lists Practice as the current tool.
  await expect(page.getByRole('link', { name: 'Miditools', exact: true })).toHaveAttribute('href', '/');
  const switcher = page.getByRole('button', { name: 'Practice', exact: true });
  await expect(switcher).toHaveAttribute('aria-haspopup', 'menu');
  await switcher.click();
  const menu = page.getByRole('menu', { name: 'Miditools tools' });
  await expect(menu.locator('[aria-current="page"]')).toContainText('Practice');
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();

  // No song: the status bar names the input; one key alone is no hint (2–4, ui-conventions §2.6), so it offers only
  // the key overlay. The Take panel says what will show there.
  const status = page.locator('#status');
  await expect(status).toContainText('Input: Demo player (simulated)');
  await expect(status).toContainText('? keys');
  await expect(status).not.toContainText('K metronome');
  await expect(status).not.toContainText('Space play');
  // Groove mode plays against the grid without a file, so Space plays there.
  await page.locator('#mode-timing').click();
  await expect(status).toContainText('Space play');
  await expect(status).toContainText('Enter restart');
  await expect(status).toContainText('K metronome');
  await page.locator('#mode-notes').click();
  await expect(status).not.toContainText('Space play');
  const panel = page.getByRole('complementary', { name: 'Take' });
  await expect(panel).toContainText('No take yet. Press Play: each take’s score, timing and worst bars show here.');

  // ? opens the key overlay with Practice's own keys (§5.2) beside the shared ones; Esc closes it.
  await page.locator('#main').click();
  await page.keyboard.press('?');
  const overlay = page.getByRole('dialog', { name: 'Keys' });
  await expect(overlay).toBeVisible();
  for (const words of ['Restart the take', 'Speed up / down 5 %', 'Wait for me on / off', 'Notation / falling notes', 'Choose a bar (overview strip)', 'Choose more bars (overview strip)'])
    await expect(overlay).toContainText(words);
  await page.keyboard.press('Escape');
  await expect(overlay).toBeHidden();
  // The linked controls carry their key in the title and in aria-keyshortcuts (§4).
  await expect(page.locator('#play')).toHaveAttribute('title', 'Play / stop (Space)');
  await expect(page.locator('#play')).toHaveAttribute('aria-keyshortcuts', 'Space');
  await expect(page.locator('#metronome')).toHaveAttribute('title', 'Metronome (K)');
  await expect(page.locator('#wait')).toHaveAttribute('aria-keyshortcuts', 'W');

  // ] hides the Take panel and shows it again; the panel keeps its id.
  await page.locator('#main').click();
  await page.keyboard.press(']');
  await expect(page.locator('#take')).toHaveAttribute('data-collapsed', '');
  expect(await shellHook(page)).toBe(true);
  await page.keyboard.press(']');
  await expect(page.locator('#take')).not.toHaveAttribute('data-collapsed');
  expect(await shellHook(page)).toBe(false);

  // A song open: its bars join the context, and the keys are the idle ones; scale-late has 2 bars.
  await open(page, 'scale-late.mid');
  await expect(status).toContainText('Input: Demo player (simulated) · 2 bars');
  await expect(status).toContainText('Space play');
  await expect(status).toContainText('L loop');
  await expect(status).toContainText('W wait');
  // Keys typed in the open tool menu stay there: L turns no loop on, Space on its current item starts no take.
  // L first: once a take runs, Practice ignores L, so after Space it could not show anything.
  await switcher.click();
  await expect(menu).toBeVisible();
  await page.keyboard.press('l');
  await page.keyboard.press('Space');
  expect(await page.evaluate(() => (window as unknown as { __practice: { started(): number } }).__practice.started())).toBe(0);
  await expect(page.locator('#play')).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('#loop')).toHaveAttribute('aria-pressed', 'false');
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  // While a take runs the hints are its own: read in the same task that starts it, so it surely still runs.
  const running = await page.evaluate(() => {
    const hook = (window as unknown as { __practice: { running(): boolean } }).__practice;
    const space = () => document.getElementById('main')!.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true }));
    space();
    const r = { running: hook.running(), status: document.getElementById('status')!.textContent };
    space();
    return r;
  });
  expect(running.running).toBe(true);
  expect(running.status).toContain('Space stop');
  expect(running.status).toContain('Enter restart');
  expect(running.status).not.toContain('Space play');
  await expect(page.locator('#play')).toHaveAttribute('aria-pressed', 'false');

  // The tool bar in ui-conventions §2.3's group order: the transport (Play, Stop, Loop) first, then Speed, the
  // practice aids, Practice's own controls, and after the spacer the rest. Each child by its id, else its aria-label,
  // else the id of the control inside it, else its class.
  const bar = await page.evaluate(() =>
    [...document.getElementById('play')!.closest('.transport')!.parentElement!.children].flatMap((el) => (el.classList.contains('transport') ? [...el.children] : [el])).map((el) => el.id || el.getAttribute('aria-label') || el.querySelector('[id]')?.id || el.className),
  );
  expect(bar).toEqual([
    'play', 'stop', 'loop', 'sep',
    'tempo', 'sep',
    'metronome', 'count-in', 'sep',
    'Mode', 'wait', 'View',
  ]);
  // After the spacer: Open…, Export and ⚙ (Settings), nothing else; Shelf, Open pack…, Calibrate, Clock, Strictness and the
  // trainer moved into those popovers and the MIDI popover.
  const rest = await page.evaluate(() => {
    const bar = document.getElementById('play')!.closest('.transport')!.parentElement!.parentElement!;
    return [...bar.children].map((el) => (el.classList.contains('toolbar-menus') ? [...el.querySelectorAll('button[aria-controls]')].map((b) => b.id || b.getAttribute('aria-label') || b.getAttribute('title')) : el.className));
  });
  expect(rest).toEqual(['toolbar-left', 'spacer', ['open-menu', 'export-menu', 'Settings']]);
  await expect(page.locator('#play')).toHaveAttribute('aria-label', 'Play');
  await expect(page.locator('#stop')).toHaveAttribute('aria-label', 'Stop');
  await expect(page.locator('#loop')).toHaveAttribute('aria-label', 'Loop');
  await expect(page.locator('#play')).toHaveAttribute('title', 'Play / stop (Space)');
  await expect(page.locator('#stop')).toHaveAttribute('title', 'Stop (Esc)');
  await expect(page.locator('#stop')).toBeDisabled();
  await expect(page.getByRole('group', { name: 'Mode' }).getByRole('button')).toHaveText(['Notes and timing', 'Groove']);
  await expect(page.getByRole('group', { name: 'View' }).getByRole('button')).toHaveText(['Falling notes', 'Notation']);

  // Stop, and Esc on the page, on a focused button and on the overview strip, each stop a running take (§5.1: the
  // strip's Esc clears its bars only while no take runs). Space or Esc on a focused Stop stops the take and leaves the
  // keyboard on Play. A held Space (a repeat) starts nothing. Started and stopped in one task, so the take surely runs.
  const stops = await page.evaluate(() => {
    const hook = (window as unknown as { __practice: { running(): boolean; started(): number } }).__practice;
    const key = (el: Element, k: string, code: string, repeat = false) => el.dispatchEvent(new KeyboardEvent('keydown', { key: k, code, repeat, bubbles: true }));
    const main = document.getElementById('main')!;
    const stop = () => document.getElementById('stop') as HTMLButtonElement;
    const before = hook.started();
    const out: Record<string, boolean | string | undefined> = {};
    key(main, ' ', 'Space');
    out.started = hook.running();
    out.stopEnabled = !stop().disabled;
    out.playPressed = document.getElementById('play')!.getAttribute('aria-pressed') === 'true';
    stop().click();
    out.afterStop = hook.running();
    out.stopDisabled = stop().disabled;
    key(main, ' ', 'Space');
    key(document.getElementById('overview')!, 'Escape', 'Escape');
    out.afterStripEsc = hook.running();
    key(main, ' ', 'Space');
    key(main, 'Escape', 'Escape');
    out.afterEsc = hook.running();
    key(main, ' ', 'Space');
    key(document.getElementById('play')!, 'Escape', 'Escape');
    out.afterButtonEsc = hook.running();
    key(main, ' ', 'Space');
    stop().focus();
    key(stop(), ' ', 'Space');
    out.afterStopSpace = hook.running();
    out.focusAfterStopSpace = document.activeElement?.id;
    key(main, ' ', 'Space');
    stop().focus();
    key(stop(), 'Escape', 'Escape');
    out.afterStopEsc = hook.running();
    out.focusAfterStopEsc = document.activeElement?.id;
    const held = hook.started();
    key(main, ' ', 'Space', true);
    out.heldStarts = hook.started() !== held;
    return { ...out, takes: hook.started() - before };
  });
  expect(stops).toEqual({
    started: true, stopEnabled: true, playPressed: true, afterStop: false, stopDisabled: true, afterStripEsc: false, afterEsc: false, afterButtonEsc: false,
    afterStopSpace: false, focusAfterStopSpace: 'play', afterStopEsc: false, focusAfterStopEsc: 'play', heldStarts: false, takes: 6,
  });
  await expect(page.locator('#play')).toHaveAttribute('aria-pressed', 'false');

  // The app bar's view nav: Practise is current; Progress shows the Progress panel and becomes current, Practise
  // goes back. During a take Progress is disabled and a click on it leaves the page as it is.
  const practise = page.getByRole('link', { name: 'Practise', exact: true });
  const progress = page.getByRole('link', { name: 'Progress', exact: true });
  await expect(practise).toHaveAttribute('aria-current', 'page');
  await expect(progress).not.toHaveAttribute('aria-current');
  await progress.click();
  await expect(progress).toHaveAttribute('aria-current', 'page');
  await expect(practise).not.toHaveAttribute('aria-current');
  await expect(page.locator('#panel')).toBeVisible();
  await expect(page.locator('#panel h2').first()).toHaveText(/^Progress/);
  await practise.click();
  await expect(practise).toHaveAttribute('aria-current', 'page');
  await expect(progress).not.toHaveAttribute('aria-current');
  await expect(page.locator('#panel')).toBeHidden();
  const duringTake = await page.evaluate(() => {
    const hook = (window as unknown as { __practice: { running(): boolean } }).__practice;
    const key = (k: string, code: string) => document.getElementById('main')!.dispatchEvent(new KeyboardEvent('keydown', { key: k, code, bubbles: true }));
    key(' ', 'Space');
    const link = document.getElementById('nav-progress')!;
    const r = { running: hook.running(), disabled: link.getAttribute('aria-disabled') };
    link.click();
    const after = { panelHidden: document.getElementById('panel')!.hidden, current: link.getAttribute('aria-current'), hash: location.hash };
    key('Escape', 'Escape');
    return { ...r, ...after };
  });
  expect(duringTake).toEqual({ running: true, disabled: 'true', panelHidden: true, current: null, hash: '' });
  await expect(page.locator('#play')).toHaveAttribute('aria-pressed', 'false');
  await expect(progress).not.toHaveAttribute('aria-disabled');
  await useTake(page, 'scale-late.take.mid');
  await page.locator('#main').click();
  await page.keyboard.press('Space');
  // The whole take, not the one stopped early above.
  await expect(panel.locator('#take-score')).toHaveText('70');
  await expect(panel.locator('#take-head')).toHaveCount(0);
  await expect(panel).not.toContainText('No take yet');
  if (SHOTS) {
    mkdirSync(SHOTS, { recursive: true });
    await page.screenshot({ path: `${SHOTS}/practice-shell.png` });
  }
});

// ui-conventions §8.3 #1, §3.5: Open… (with the packs as its extra row), ⚙ with Practice's settings, calibration in
// the MIDI popover, and a drop anywhere on the main area.
test('Open… lists From this computer… and Exercise packs…; Exercise packs… opens the Packs panel; Ctrl/Cmd+O opens Open…; there is no Shelf button', async ({ page }) => {
  await page.goto(URL);
  await expect(page.getByRole('button', { name: 'Shelf', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Open file…' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Open pack…' })).toHaveCount(0);
  await page.locator('#open-menu').click();
  const dialog = page.getByRole('dialog', { name: 'Open' });
  await expect(dialog.getByRole('button', { name: 'From this computer…' })).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Exercise packs…' })).toBeVisible();
  await expect(dialog.getByRole('heading', { name: 'From the shelf' })).toBeVisible();
  await dialog.getByRole('button', { name: 'Exercise packs…' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator('#panel')).toBeVisible();
  await expect(page.locator('#pack-filter')).toBeVisible();
  await page.locator('#packs-done').click();
  await expect(page.locator('#panel')).toBeHidden();
  await expect(page.locator('#open-menu')).toBeFocused();
  // Ctrl/Cmd+O from the page opens the same menu.
  await page.locator('#main').click();
  await page.keyboard.press('ControlOrMeta+o');
  await expect(dialog).toBeVisible();
});

test('⚙ shows Strictness, Speed trainer and Clock (and Grid in Groove) with the reasons for what is off', async ({ page }) => {
  await page.goto(URL);
  const dialog = await settings(page);
  await expect(dialog.locator('label')).toHaveText(['Strictness', 'Speed trainer', 'Clock']);
  // Browser sound is the default output: no MIDI clock to send. Loop is off: nothing to train on.
  await expect(page.locator('#send-clock')).toBeDisabled();
  await expect(page.locator('#send-clock-why')).toHaveText('Needs a MIDI output: choose one in the MIDI popover.');
  await expect(page.locator('#trainer')).toBeDisabled();
  await expect(page.locator('#trainer-why')).toHaveText('Needs Loop on.');
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  // Groove without a file adds the Grid, after Strictness.
  await page.locator('#mode-timing').click();
  await settings(page);
  await expect(dialog.locator('label')).toHaveText(['Strictness', 'Grid', 'Speed trainer', 'Clock']);
  await expect(page.locator('#subdivision')).toBeEnabled();
});

test('the MIDI popover shows Not calibrated, and Calibrate opens the calibration panel', async ({ page }) => {
  await page.goto(URL);
  const dialog = await midiPopover(page);
  await expect(dialog.locator('#calibration')).toHaveText('Not calibrated');
  await dialog.getByRole('button', { name: 'Calibrate', exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('heading', { name: 'Latency calibration' })).toBeVisible();
});

test('a .mid dropped on the main area opens it; a .txt is refused in the status bar', async ({ page }) => {
  await page.goto(URL);
  const bytes = [...readFileSync(`${FIX}/scale-late.mid`)];
  const drop = (name: string, data: number[]) =>
    page.evaluate(([n, d]) => {
      const dt = new DataTransfer();
      dt.items.add(new File([new Uint8Array(d as number[])], n as string));
      const main = document.getElementById('main')!;
      for (const type of ['dragenter', 'drop']) main.dispatchEvent(new DragEvent(type, { dataTransfer: dt, bubbles: true, cancelable: true }));
    }, [name, data] as const);
  await drop('notes.txt', [0x68, 0x69]);
  await expect(page.locator('#status-message')).toHaveText('Error: Practice opens .mid and .midi files.');
  await expect(page.locator('.ptitle')).toHaveCount(0);
  await drop('scale-late.mid', bytes);
  await expect(page.locator('.ptitle')).toHaveText('scale-late.mid');
  // During a take a drop waits: the take goes on and the part stays. Loop on keeps the take running on the fast clock.
  await page.locator('#main').click();
  await page.keyboard.press('l');
  await expect(page.locator('#loop')).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Space');
  await expect(page.locator('#play')).toHaveAttribute('aria-pressed', 'true');
  await drop('again.mid', bytes);
  await expect(page.locator('#status-message')).toHaveText('Not during a take.');
  await expect(page.locator('#play')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.ptitle')).toHaveText('scale-late.mid');
  await page.keyboard.press('Space');
});

test('during a take Ctrl/Cmd+O is the page’s (not the browser’s Open dialog), and ⚙ says why its settings wait', async ({ page }) => {
  await page.goto(URL);
  await pickFile(page, `${FIX}/scale-late.mid`);
  await expect(page.locator('.ptitle')).toHaveText('scale-late.mid');
  // Loop on keeps the take running on the fast clock while the test looks at it.
  await page.locator('#main').click();
  await page.keyboard.press('l');
  await expect(page.locator('#loop')).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Space');
  await expect(page.locator('#play')).toHaveAttribute('aria-pressed', 'true');
  // The key's default (the browser's own Open dialog) is prevented even while Open… waits.
  const prevented = await page.evaluate(() => {
    const mac = navigator.platform.startsWith('Mac');
    const ev = new KeyboardEvent('keydown', { key: 'o', code: 'KeyO', ctrlKey: !mac, metaKey: mac, bubbles: true, cancelable: true });
    document.getElementById('main')!.dispatchEvent(ev);
    return ev.defaultPrevented;
  });
  expect(prevented).toBe(true);
  await expect(page.locator('#status-message')).toHaveText('Not during a take.');
  await expect(page.getByRole('dialog', { name: 'Open' })).toBeHidden();
  const dialog = await settings(page);
  for (const id of ['strictness', 'trainer', 'send-clock']) {
    await expect(dialog.locator(`#${id}`)).toBeDisabled();
    await expect(dialog.locator(`#${id}-why`)).toHaveText('Not during a take.');
  }
  await page.keyboard.press('Escape');
  await page.locator('#main').click();
  await page.keyboard.press('Space');
  await expect(page.locator('#play')).toHaveAttribute('aria-pressed', 'false');
});

test('Export: the take as MIDI, CSV and JSON and on the shelf; disabled with a why before a take and during one', async ({ page }) => {
  await page.goto(URL);
  const exportBtn = page.locator('#export-menu');
  const menu = page.getByRole('menu', { name: 'Export' });
  const items = ['Take as MIDI file', 'Take as CSV', 'Take as JSON', 'Put take on shelf'];
  // No take yet: every item is there, disabled, saying why.
  await exportBtn.click();
  await expect(menu.getByRole('menuitem')).toHaveText(items);
  for (const label of items) {
    const item = menu.getByRole('menuitem', { name: label });
    await expect(item).toHaveAttribute('aria-disabled', 'true');
    await expect(item).toHaveAttribute('title', 'No take yet: play one first.');
  }
  await page.keyboard.press('Escape');
  await pickFile(page, `${FIX}/scale-late.mid`);
  await useTake(page, 'scale-late.take.mid');
  await page.locator('#main').click();
  await page.keyboard.press('Space');
  await expect(page.getByRole('complementary', { name: 'Take' }).locator('#take-score')).toBeVisible();
  // After the take: each file is named after the piece and the take, as Progress lists it.
  for (const [label, name] of [['Take as MIDI file', 'scale-late Take 1.mid'], ['Take as CSV', 'scale-late Take 1.csv'], ['Take as JSON', 'scale-late Take 1.json']]) {
    await exportBtn.click();
    const download = page.waitForEvent('download');
    await menu.getByRole('menuitem', { name: label }).click();
    expect((await download).suggestedFilename()).toBe(name);
  }
  await exportBtn.click();
  await menu.getByRole('menuitem', { name: 'Put take on shelf' }).click();
  await expect(page.locator('#status-message')).toHaveText('“scale-late Take 1.mid” is on the shelf.');
  // A second take: Export saves it, the latest, and its note says so.
  await page.locator('#main').click();
  await page.keyboard.press('Space');
  await expect(page.locator('#nav-progress')).toBeVisible();
  const note = page.locator('.mt-menu-note');
  await expect.poll(async () => {
    await exportBtn.click();
    const text = await note.textContent();
    await page.keyboard.press('Escape');
    return text;
  }).toBe('Take 2');
  await exportBtn.click();
  const second = page.waitForEvent('download');
  await menu.getByRole('menuitem', { name: 'Take as MIDI file' }).click();
  expect((await second).suggestedFilename()).toBe('scale-late Take 2.mid');
  // Replayed in Progress, Take 1 is the one saved; back at Practise, the latest again.
  await page.locator('#nav-progress').click();
  await page.locator('#progress-kept li').last().getByRole('button', { name: 'Replay' }).click();
  await exportBtn.click();
  await expect(note).toHaveText('Take 1, replayed in Progress');
  await page.keyboard.press('Escape');
  await page.locator('#nav-practise').click();
  await exportBtn.click();
  await expect(note).toHaveText('Take 2');
  await page.keyboard.press('Escape');
  // During a take (Loop keeps it running on the fast clock) the items wait.
  await page.locator('#main').click();
  await page.keyboard.press('l');
  await page.keyboard.press('Space');
  await expect(page.locator('#play')).toHaveAttribute('aria-pressed', 'true');
  await exportBtn.click();
  await expect(menu.getByRole('menuitem', { name: 'Take as MIDI file' })).toHaveAttribute('title', 'Not during a take.');
  await page.keyboard.press('Escape');
  await page.locator('#main').click();
  await page.keyboard.press('Space');
});
