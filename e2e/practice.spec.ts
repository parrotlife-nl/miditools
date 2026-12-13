import { mkdirSync, readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';

const FIX = 'tests/fixtures/practice';
// The page clock runs 20× real time with the simulated player (?simspeed), so a take never waits on real time.
const URL = '/practice/?simspeed=20';
const SHOTS = process.env.PRACTICE_SHOTS;

async function open(page: Page, name: string) {
  await page.locator('#file').setInputFiles(`${FIX}/${name}`);
  await expect(page.locator('.ptitle')).toHaveText(name);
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
  // No file yet: the main view says what to do; Play is disabled.
  await expect(page.locator('#view-state')).toContainText('Open a part to practise');
  await expect(page.getByRole('button', { name: 'Play' })).toBeDisabled();
  // No latency calibration stored: the warning shows in the top bar.
  await expect(page.locator('#calibration')).toHaveText('Not calibrated');
  // No MIDI access asked for yet: the simulated player is the input.
  await expect(page.locator('#notice')).toContainText('No MIDI device connected yet');
  await expect(page.getByLabel('Input', { exact: true })).toHaveValue(/sim-player/);
  expect(errors).toEqual([]);
});

test('a take of scale-late through the simulated player gives the fixture’s score and verdict', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const want = JSON.parse(readFileSync(`${FIX}/scale-late.expected.json`, 'utf8')).expect;
  await page.goto(URL);
  await open(page, 'scale-late.mid');
  // One track with notes: it is the part you play.
  const row = page.getByRole('radiogroup', { name: 'Keys' });
  await expect(row.getByLabel('Play')).toBeChecked();
  await expect(page.locator('#partbar')).toContainText('125 BPM');
  await page.getByLabel('Input', { exact: true }).selectOption({ label: 'Player (simulated)' });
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
  await expect(panel.locator('#take-worst li')).toHaveText(['bar 1: late', 'bar 2: late']);
  await expect(panel.locator('table.data tbody tr')).toHaveCount(1);
  await expect(panel.locator('table.data tbody tr')).toContainText('Keys');
  // The overview strip has one bar per bar of the piece, coloured after the take.
  await expect(page.locator('.ov-bar.judged')).toHaveCount(2);
  await expect(page.locator('.ov-bar').first()).toHaveAttribute('aria-label', 'Bar 1: 70');

  // Strictness re-judges the same take: at Relaxed (×1.5) 30 ms is On (≤ 30), so the score is 100.
  await page.getByLabel('Strictness').selectOption('relaxed');
  await expect(panel.locator('#take-score')).toHaveText('100');
  await page.getByLabel('Strictness').selectOption('normal');
  await expect(panel.locator('#take-score')).toHaveText('70');

  if (SHOTS) {
    mkdirSync(SHOTS, { recursive: true });
    await page.screenshot({ path: `${SHOTS}/practice-after-take.png` });
  }
  expect(errors).toEqual([]);
});

test('a part without notes on the chosen track, and Enter restarting a take', async ({ page }) => {
  await page.goto(URL);
  await open(page, 'scale-late.mid');
  await page.getByRole('radiogroup', { name: 'Keys' }).getByText('Mute').click();
  await expect(page.locator('#view-state')).toContainText('No notes to play on the chosen track');
  await expect(page.getByRole('button', { name: 'Play' })).toBeDisabled();
  await page.getByRole('radiogroup', { name: 'Keys' }).getByText('Play').click();
  await expect(page.locator('#view-state')).toBeHidden();

  await useTake(page, 'scale-late.take.mid');
  await page.locator('#main').click();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('button', { name: 'Stop' })).toBeVisible();
  // Enter again drops the running take and starts a new one; it still ends with a judged take.
  await page.keyboard.press('Enter');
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
  await expect(page.locator('#notice')).toContainText('Player (simulated) was unplugged during the take');
  await expect(page.getByRole('button', { name: 'Play' })).toBeVisible();
  await expect(page.getByRole('complementary', { name: 'Take' })).toBeHidden();
});

test('Space and Enter on a focused control do that control’s action, not the take’s', async ({ page }) => {
  await page.goto(URL);
  await open(page, 'scale-late.mid');
  const running = () => page.evaluate(() => (window as unknown as { __practice: { running(): boolean } }).__practice.running());
  for (const key of ['Enter', 'Space']) {
    await page.getByRole('button', { name: 'Open file…' }).focus();
    const chooser = page.waitForEvent('filechooser');
    await page.keyboard.press(key);
    await chooser;
    expect(await running()).toBe(false);
  }
  await page.locator('#metronome').focus();
  await page.keyboard.press('Space');
  await expect(page.locator('#metronome')).not.toBeChecked();
  expect(await running()).toBe(false);
  await page.locator('#metronome').focus();
  await page.keyboard.press('Space');
  await expect(page.locator('#metronome')).toBeChecked();
  expect(await running()).toBe(false);
});

test('keyboard focus stays on the control being changed', async ({ page }) => {
  await page.goto(URL);
  await open(page, 'scale-late.mid');
  await page.locator('#strictness').focus();
  // Chromium changes a closed select's value with the arrow keys.
  await page.keyboard.press('ArrowDown');
  await expect(page.locator('#strictness')).toHaveValue('strict');
  await expect(page.locator('#strictness')).toBeFocused();
  const backing = page.getByRole('radiogroup', { name: 'Keys' }).getByLabel('Backing');
  await backing.focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('radiogroup', { name: 'Keys' }).getByLabel('Mute')).toBeChecked();
  await expect(page.getByRole('radiogroup', { name: 'Keys' }).getByLabel('Mute')).toBeFocused();
});

test('with backing and click on a MIDI output, no audio latency applies and no calibration warning shows', async ({ page }) => {
  await page.goto(URL);
  await expect(page.locator('#calibration')).toHaveText('Not calibrated');
  await page.evaluate(() => (window as unknown as { __practice: { addOutput(): void } }).__practice.addOutput());
  await page.getByLabel('Output', { exact: true }).selectOption({ label: 'Receiver (simulated)' });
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
