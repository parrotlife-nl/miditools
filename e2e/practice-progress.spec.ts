import { mkdirSync, readFileSync } from 'node:fs';
import { expect, test, type Page, type FileChooser } from '@playwright/test';

const FIX = 'tests/fixtures/practice';
// The page clock runs 20× real time with the simulated ports (?simspeed), so neither the tap test nor a take waits on real time.
const URL = '/practice/?simspeed=20';
const SHOTS = process.env.PRACTICE_SHOTS;

type Hook = { setTake(b: number[]): void; useTapper(ms: number, offsets?: number[]): void; latency(): number | null };


/** Opens files as you would: Open… → From this computer… → the file dialog (ui-conventions §3.5). */
async function pickFile(page: Page, files: Parameters<FileChooser['setFiles']>[0]) {
  await page.locator('#open-menu').click();
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.getByRole('dialog', { name: 'Open' }).getByRole('button', { name: 'From this computer…' }).click(),
  ]);
  await chooser.setFiles(files);
}
/** Opens the MIDI chip's popover if it is closed: the calibration line and Calibrate live in its Setup part. */
async function midiPopover(page: Page) {
  const dialog = page.getByRole('dialog', { name: 'MIDI devices' });
  if (!(await dialog.isVisible())) await page.locator('.mt-shell-midi .mt-midi-chip').click();
  await expect(dialog).toBeVisible();
  return dialog;
}
async function useTake(page: Page, name: string) {
  const bytes = [...readFileSync(`${FIX}/${name}`)];
  await page.evaluate((b) => (window as unknown as { __practice: Hook }).__practice.setTake(b), bytes);
}

test('calibrate: a simulated player hearing the clicks 23 ms late gives "calibrated: 23 ms", kept for the next visit', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(URL);
  await midiPopover(page);
  await expect(page.locator('#calibration')).toHaveText('Not calibrated');
  await page.keyboard.press('Escape');
  // The player's own error per tap, in turn: its median is 0, so the median offset is the delay.
  await page.evaluate(() => (window as unknown as { __practice: Hook }).__practice.useTapper(23, [3, -1, 0, -9, 6, -4, 1, 10, -2, 0, -6, 4, -1, 8, -3, 2]));
  await expect.poll(() => page.evaluate(() => (window as unknown as { __practice: { inputId(): string } }).__practice.inputId())).toMatch(/tapper/);

  await midiPopover(page);
  await page.getByRole('button', { name: 'Calibrate', exact: true }).click();
  // Calibrate closes the popover and opens the panel.
  await expect(page.getByRole('dialog', { name: 'MIDI devices' })).toBeHidden();
  await expect(page.getByRole('heading', { name: 'Latency calibration' })).toBeVisible();
  await expect(page.locator('#tap-current')).toHaveText('Not calibrated');
  await page.locator('#tap-start').click();
  await expect(page.locator('#tap-status')).toHaveText('Saved: 23 ms, the median of 16 of 16 clicks with a tap.');
  await expect(page.locator('#calibration')).toHaveText('calibrated: 23 ms');
  await expect(page.locator('#tap-current')).toHaveText('calibrated: 23 ms');
  expect(await page.evaluate(() => (window as unknown as { __practice: Hook }).__practice.latency())).toBe(23);

  // Saved in the shared setup: there after a reload; Clear removes it.
  await page.reload();
  await midiPopover(page);
  await expect(page.locator('#calibration')).toHaveText('calibrated: 23 ms');
  await page.getByRole('button', { name: 'Calibrate', exact: true }).click();
  await page.locator('#tap-clear').click();
  await midiPopover(page);
  await expect(page.locator('#calibration')).toHaveText('Not calibrated');
  expect(errors).toEqual([]);
});

test('two takes give progress with two points and the line; exported, cleared and imported, it is back', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(URL);
  await pickFile(page, `${FIX}/scale-late.mid`);
  await expect(page.locator('.ptitle')).toHaveText('scale-late.mid');
  await page.evaluate((n) => (window as unknown as { __practice: { pickPort(n: string | null, d: string): void } }).__practice.pickPort(n, 'input'), 'Demo player (simulated)');
  const panel = page.getByRole('complementary', { name: 'Take' });

  // Take 1: every note 30 ms late (70, late); take 2: every note on time (100).
  await useTake(page, 'scale-late.take.mid');
  await page.locator('#main').click();
  await page.keyboard.press('Space');
  await expect(panel.locator('#take-score')).toHaveText('70');
  await useTake(page, 'scale-perfect.take.mid');
  await page.locator('#main').click();
  await page.keyboard.press('Space');
  await expect(panel.locator('#take-score')).toHaveText('100');

  await page.getByRole('link', { name: 'Progress', exact: true }).click();
  const line = 'Up from 70 to 100 at 100%; timing tight, no longer late.';
  await expect(page.locator('#progress-chart .pc-point')).toHaveCount(2);
  await expect(page.locator('#progress-line')).toHaveText(line);
  await expect(page.locator('#progress-table tbody tr')).toHaveCount(2);
  await expect(page.locator('#progress-best tbody tr')).toHaveCount(1);
  await expect(page.locator('#progress-best tbody tr')).toContainText('100');
  await expect(page.locator('#progress-kept li')).toHaveCount(2);

  // Kept in this browser: after a reload the same file shows the same progress.
  await page.reload();
  await pickFile(page, `${FIX}/scale-late.mid`);
  await page.getByRole('link', { name: 'Progress', exact: true }).click();
  await expect(page.locator('#progress-chart .pc-point')).toHaveCount(2);
  await expect(page.locator('#progress-line')).toHaveText(line);

  if (SHOTS) {
    mkdirSync(SHOTS, { recursive: true });
    await page.screenshot({ path: `${SHOTS}/practice-progress.png` });
  }

  // Replay of the first take (listed last): 16 notes, each 30 ms late.
  await page.locator('#progress-kept li').last().getByRole('button', { name: 'Replay' }).click();
  await expect(page.locator('#replay-offsets tbody tr')).toHaveCount(16);
  await expect(page.locator('#replay-offsets tbody tr').first()).toContainText('30 ms late');

  // Export all progress, delete it from the browser, import the file: both takes and the line are back.
  const download = page.waitForEvent('download');
  await page.locator('#export-progress').click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/^Practice progress \d{4}-\d{2}-\d{2}\.mtprogress$/);
  const bytes = readFileSync(await file.path());
  expect(JSON.parse(bytes.toString('utf8'))).toMatchObject({ app: 'miditools', kind: 'practice-progress', schemaVersion: 1 });

  await page.getByRole('button', { name: 'Delete your practice history…' }).click();
  await page.getByRole('button', { name: 'Delete your practice history now' }).click();
  await expect(page.locator('#progress-line')).toContainText('No takes of this piece yet');
  await expect(page.locator('#progress-chart')).toHaveCount(0);

  await page.locator('#import-file').setInputFiles({ name: file.suggestedFilename(), mimeType: 'application/json', buffer: bytes });
  await expect(page.locator('#progress-message')).toContainText('1 piece, 2 new takes');
  await expect(page.locator('#progress-chart .pc-point')).toHaveCount(2);
  await expect(page.locator('#progress-line')).toHaveText(line);

  // A file of another kind is refused, saying why.
  await page.locator('#import-file').setInputFiles({ name: 'run.mtprogress', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ app: 'miditools', kind: 'timing-run', schemaVersion: 1 })) });
  await expect(page.locator('#progress-message')).toContainText('another kind (timing-run)');

  // A take on the shared shelf as a MIDI file, and opened from the shelf as a part to practise (§11.2).
  // Export saves the take replayed in Progress: replay Take 1 (the oldest, listed last), then Put take on shelf.
  await page.locator('#progress-kept li').last().getByRole('button', { name: 'Replay' }).click();
  await page.locator('#export-menu').click();
  await page.getByRole('menu', { name: 'Export' }).getByRole('menuitem', { name: 'Put take on shelf' }).click();
  await expect(page.locator('#status-message')).toHaveText('“scale-late Take 1.mid” is on the shelf.');
  // The shelf is in Open… (From the shelf), not a tool bar button.
  await page.locator('#open-menu').click();
  await page.getByRole('dialog', { name: 'Open' }).getByRole('button', { name: 'Open scale-late Take 1.mid' }).click();
  await expect(page.locator('.ptitle')).toHaveText('scale-late Take 1.mid');
  await expect(page.locator('#partbar')).toContainText('16 notes');
  // Opening a part from Progress gives way to the play view.
  await expect(page.locator('#panel')).toBeHidden();
  expect(errors).toEqual([]);
});
