import { mkdirSync, readFileSync } from 'node:fs';
import { expect, test, type Page, type FileChooser } from '@playwright/test';
import { smf, type N } from '../tests/fixtures/build';

const FIX = 'tests/fixtures/practice';
// The page clock runs 20× real time with the simulated player (?simspeed), so a take never waits on real time.
const URL = '/practice/?simspeed=20';
const SHOT_DIR = process.env.PRACTICE_SHOTS;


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

async function open(page: Page, name: string) {
  await pickFile(page, `${FIX}/${name}`);
  await expect(page.locator('.ptitle')).toHaveText(name);
}

async function useTake(page: Page, name: string) {
  const bytes = [...readFileSync(`${FIX}/${name}`)];
  await page.evaluate((b) => (window as unknown as { __practice: { setTake(b: number[]): void } }).__practice.setTake(b), bytes);
}

const graded = (page: Page, grade: string) => page.locator(`#notation .nt-mark[data-grade="${grade}"]`);

test('V switches between falling notes and notation of scale-late; the toggle shows which', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(URL);
  await open(page, 'scale-late.mid');
  await expect(page.locator('#falling')).toBeVisible();
  await expect(page.locator('#notation')).toBeHidden();
  await page.locator('#main').click();
  await page.keyboard.press('v');
  const nt = page.locator('#notation');
  await expect(nt).toBeVisible();
  await expect(page.locator('#falling')).toBeHidden();
  await expect(page.locator('#view-notation')).toHaveAttribute('aria-pressed', 'true');
  // B3 to C6: one treble staff; 16 written notes, none graded before a take; the cursor at the start.
  await expect(nt).toHaveAttribute('data-staff', 'single');
  await expect(nt.locator('svg.nt-score g.measure').first().locator(':scope > g.staff')).toHaveCount(1);
  await expect(nt.locator('.nt-mark')).toHaveCount(16);
  await expect(graded(page, 'pending')).toHaveCount(16);
  await expect(nt.locator('#nt-cursor')).toBeAttached();
  await page.keyboard.press('V');
  await expect(page.locator('#falling')).toBeVisible();
  await expect(nt).toBeHidden();
  await expect(page.locator('#view-notation')).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('#view-falling')).toHaveAttribute('aria-pressed', 'true');
  // The View buttons do what V does.
  await page.locator('#view-notation').click();
  await expect(nt).toBeVisible();
  await expect(page.locator('#view-notation')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#view-falling')).toHaveAttribute('aria-pressed', 'false');
  await page.locator('#view-falling').click();
  await expect(page.locator('#falling')).toBeVisible();
  await expect(nt).toBeHidden();
  expect(errors).toEqual([]);
});

test('a take of scale-late on the score: all 16 Close with late ticks, re-coloured at each strictness', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const want = JSON.parse(readFileSync(`${FIX}/scale-late.expected.json`, 'utf8')).expect;
  await page.goto(URL);
  await open(page, 'scale-late.mid');
  await page.evaluate((n) => (window as unknown as { __practice: { pickPort(n: string | null, d: string): void } }).__practice.pickPort(n, 'input'), 'Demo player (simulated)');
  await useTake(page, 'scale-late.take.mid');
  await page.locator('#main').click();
  await page.keyboard.press('v');
  await expect(page.locator('#notation')).toBeVisible();
  await page.keyboard.press('Space');
  // Judged: the Take panel shows the score.
  await expect(page.getByRole('complementary', { name: 'Take' }).locator('#take-score')).toBeVisible();
  const nt = page.locator('#notation');
  // expected.json: 16 close, every note 30 ms late.
  expect(want.close).toBe(16);
  await expect(graded(page, 'close')).toHaveCount(want.close);
  await expect(nt.locator('.nt-mark[data-tick="late"]')).toHaveCount(16);
  await expect(nt.locator('.nt-mark[data-tick="early"]')).toHaveCount(0);
  await expect(nt.locator('svg.nt-score g.nt-close')).toHaveCount(16);
  await expect(nt.locator('.nt-extra')).toHaveCount(0);

  if (SHOT_DIR) {
    mkdirSync(SHOT_DIR, { recursive: true });
    await page.screenshot({ path: `${SHOT_DIR}/practice-notation.png` });
  }

  // Relaxed (×1.5): On up to 30 ms, so 30 ms late is On, with no tick. Strict (×0.6): Close up to 27 ms, so Off.
  await settings(page);
  await page.getByLabel('Strictness').selectOption('relaxed');
  await expect(graded(page, 'on')).toHaveCount(16);
  await expect(nt.locator('.nt-mark[data-tick]')).toHaveCount(0);
  await expect(nt.locator('svg.nt-score g.nt-on')).toHaveCount(16);
  await settings(page);
  await page.getByLabel('Strictness').selectOption('strict');
  await expect(graded(page, 'off')).toHaveCount(16);
  await expect(nt.locator('.nt-mark[data-tick="late"]')).toHaveCount(16);
  await settings(page);
  await page.getByLabel('Strictness').selectOption('normal');
  await expect(graded(page, 'close')).toHaveCount(16);
  expect(errors).toEqual([]);
});

test('drums get a drum staff; the take shows its miss and its wrong note', async ({ page }) => {
  const want = JSON.parse(readFileSync(`${FIX}/drum-groove-flams-crosstalk.expected.json`, 'utf8')).expect;
  await page.goto(URL);
  await open(page, 'drum-groove-flams-crosstalk.mid');
  await page.evaluate((n) => (window as unknown as { __practice: { pickPort(n: string | null, d: string): void } }).__practice.pickPort(n, 'input'), 'Demo player (simulated)');
  await useTake(page, 'drum-groove-flams-crosstalk.take.mid');
  await page.locator('#main').click();
  await page.keyboard.press('v');
  const nt = page.locator('#notation');
  await expect(nt).toHaveAttribute('data-staff', 'drum');
  // 16 hats, 4 kicks and 4 snares written: each flam's grace hit shares its snare's written note.
  await expect(nt.locator('.nt-mark')).toHaveCount(24);
  await page.keyboard.press('Space');
  // Judged: the Take panel shows the score.
  await expect(page.getByRole('complementary', { name: 'Take' }).locator('#take-score')).toBeVisible();
  // expected.json: one hat missed, one stray kick as an extra, the rest On.
  expect([want.missed, want.extras, want.close, want.off]).toEqual([1, 1, 0, 0]);
  await expect(graded(page, 'missed')).toHaveCount(1);
  await expect(graded(page, 'on')).toHaveCount(23);
  await expect(nt.locator('.nt-extra')).toHaveCount(1);

  // Another file: its score carries no wrong-note heads from the take before.
  await open(page, 'scale-perfect.mid');
  await page.locator('#view-notation').click();
  await expect(nt).toHaveAttribute('data-staff', 'single');
  await expect(nt.locator('.nt-mark')).toHaveCount(16);
  await expect(nt.locator('.nt-extra')).toHaveCount(0);
});

test('notation chosen during a take is written out when the take stops; falling notes show until then', async ({ page }) => {
  // 400 eighths at 120 BPM (100 s of piece): the take runs until Stop.
  const notes: N[] = Array.from({ length: 400 }, (_, i) => ({ ch: 0, p: 60 + (i % 8), on: i * 240, len: 200 }));
  await page.goto(URL);
  await pickFile(page, { name: 'long-take.mid', mimeType: 'audio/midi', buffer: Buffer.from(smf(notes)) });
  await expect(page.locator('.ptitle')).toHaveText('long-take.mid');
  await page.locator('#main').click();
  await page.keyboard.press('Space');
  await expect(page.locator('#play')).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('v');
  await expect(page.locator('#view-notation')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#notation-why')).toHaveText('The score is written out when you stop; falling notes show until then.');
  await expect(page.locator('#falling')).toBeVisible();
  await expect(page.locator('#notation')).toBeHidden();
  await expect(page.locator('#notation svg.nt-score')).toHaveCount(0);
  await page.keyboard.press('Space');
  await expect(page.locator('#play')).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('#notation')).toBeVisible();
  await expect(page.locator('#notation .nt-mark')).toHaveCount(400);
  await expect(page.locator('#notation-why')).toBeHidden();
});

test('the view is remembered with the piece', async ({ page }) => {
  await page.goto(URL);
  await open(page, 'scale-perfect.mid');
  await page.locator('#view-notation').click();
  await expect(page.locator('#notation')).toBeVisible();
  await page.goto(URL);
  await expect(page.locator('#view-notation')).toHaveAttribute('aria-pressed', 'false');
  await open(page, 'scale-perfect.mid');
  await expect(page.locator('#view-notation')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#notation')).toBeVisible();
});

test('a part too large to write out falls back to falling notes and says why', async ({ page }) => {
  // 2001 sixteenths: one more than the notation view writes out.
  const notes: N[] = Array.from({ length: 2001 }, (_, i) => ({ ch: 0, p: 60 + (i % 12), on: i * 120, len: 100 }));
  await page.goto(URL);
  await pickFile(page, { name: 'long.mid', mimeType: 'audio/midi', buffer: Buffer.from(smf(notes)) });
  await expect(page.locator('.ptitle')).toHaveText('long.mid');
  await page.locator('#main').click();
  await page.keyboard.press('v');
  await expect(page.locator('#notation-why')).toHaveText('Notation can’t show this part. This part has 2001 notes; the notation view writes out parts of up to 2000. Falling notes show it instead.');
  await expect(page.locator('#falling')).toBeVisible();
  await expect(page.locator('#notation')).toBeHidden();
  await expect(page.locator('#view-notation')).toHaveAttribute('aria-pressed', 'true');
});

test('during a take the cursor moves on and is kept a third from the left as the score scrolls', async ({ page }) => {
  // 12 bars of eighths at 120 BPM: wider than the view, so the score has to scroll.
  const notes: N[] = Array.from({ length: 96 }, (_, i) => ({ ch: 0, p: 60 + (i % 8), on: i * 240, len: 200 }));
  await page.goto('/practice/?simspeed=5');
  await pickFile(page, { name: 'twelve.mid', mimeType: 'audio/midi', buffer: Buffer.from(smf(notes)) });
  await page.locator('#main').click();
  await page.keyboard.press('v');
  await expect(page.locator('#notation .nt-mark')).toHaveCount(96);
  const at = () =>
    page.evaluate(() => {
      const s = document.querySelector('#notation .nt-scroll') as HTMLElement;
      return { x: Number(document.getElementById('nt-cursor')!.getAttribute('x1')), left: s.scrollLeft, width: s.clientWidth };
    });
  const start = await at();
  await page.keyboard.press('Space');
  await expect.poll(async () => (await at()).left, { timeout: 15_000 }).toBeGreaterThan(0);
  const mid = await at();
  expect(mid.x).toBeGreaterThan(start.x);
  // Once scrolled, the cursor is a third of the view's width from its left edge.
  expect(Math.abs(mid.x - mid.left - mid.width / 3)).toBeLessThanOrEqual(1);
});

test('after a take the score stays scrolled where it ended; Home scrolls it back to the start', async ({ page }) => {
  // 12 bars of eighths at 120 BPM: wider than the view, so the take scrolls the score.
  const notes: N[] = Array.from({ length: 96 }, (_, i) => ({ ch: 0, p: 60 + (i % 8), on: i * 240, len: 200 }));
  await page.goto(URL);
  await pickFile(page, { name: 'twelve.mid', mimeType: 'audio/midi', buffer: Buffer.from(smf(notes)) });
  await page.locator('#main').click();
  await page.keyboard.press('v');
  await expect(page.locator('#notation .nt-mark')).toHaveCount(96);
  const at = () =>
    page.evaluate(() => {
      const s = document.querySelector('#notation .nt-scroll') as HTMLElement;
      return { x: Number(document.getElementById('nt-cursor')!.getAttribute('x1')), left: s.scrollLeft };
    });
  const start = await at();
  expect(start.left).toBe(0);
  await page.keyboard.press('Space');
  await expect(page.locator('#play')).toHaveAttribute('aria-pressed', 'true');
  // The take plays to its end on its own.
  await expect(page.locator('#play')).toHaveAttribute('aria-pressed', 'false', { timeout: 15_000 });
  const after = await at();
  expect(after.left).toBeGreaterThan(0);
  // The cursor is back at the start, but the score is still scrolled to the end until Home.
  expect(after.x).toBe(start.x);
  await page.keyboard.press('Home');
  await expect.poll(async () => (await at()).left).toBe(0);
  expect((await at()).x).toBe(start.x);
});
