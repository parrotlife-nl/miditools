import { readFileSync } from 'node:fs';
import { expect, test, type Page, type FileChooser } from '@playwright/test';

// The page clock runs 20× real time with the simulated player (?simspeed), so a take never waits on real time.
const URL = '/practice/?simspeed=20';
const FIX = 'tests/fixtures/practice';

type Hook = { exercisesOpened(): Promise<void> };
const opened = (page: Page) => page.evaluate(() => (window as unknown as { __practice: Hook }).__practice.exercisesOpened());

/** Opens the Packs panel, narrows it to one pack and chooses an exercise by its title. */

/** Opens files as you would: Open… → From this computer… → the file dialog (ui-conventions §3.5). */
async function pickFile(page: Page, files: Parameters<FileChooser['setFiles']>[0]) {
  await page.locator('#open-menu').click();
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.getByRole('dialog', { name: 'Open' }).getByRole('button', { name: 'From this computer…' }).click(),
  ]);
  await chooser.setFiles(files);
}
/** Opens the Packs panel: Open… → Exercise packs… (ui-conventions §8.3 #1). */
async function openPacks(page: Page) {
  await page.locator('#open-menu').click();
  await page.getByRole('dialog', { name: 'Open' }).getByRole('button', { name: 'Exercise packs…' }).click();
}

async function choose(page: Page, pack: string, title: string) {
  await openPacks(page);
  await page.getByLabel('Pack', { exact: true }).selectOption({ label: pack });
  await page.getByRole('button', { name: title, exact: true }).click();
}

async function setTempo(page: Page, pct: number) {
  const tempo = page.locator('#tempo');
  await tempo.fill(String(pct));
  await tempo.dispatchEvent('change');
  await expect(tempo).toHaveValue(String(pct));
}

/** Holds every request for files matching `glob` until the returned function is called. */
async function hold(page: Page, glob: string): Promise<() => void> {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  await page.route(glob, async (route) => {
    await gate;
    await route.continue();
  });
  return release;
}

test('open a pack, filter, pick an exercise and play the demo take to a score', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(URL);
  await openPacks(page);
  await expect(page.getByRole('heading', { name: 'Packs' })).toBeVisible();
  await expect(page.locator('.pack-problem')).toHaveCount(0);
  // All three packs: 166 + 17 + 10 exercises.
  await expect(page.locator('#pack-exercises caption')).toHaveText('193 exercises');

  await page.getByLabel('Pack', { exact: true }).selectOption({ label: 'Keys' });
  await page.getByLabel('Tag').selectOption('bassline');
  await expect(page.locator('#pack-exercises caption')).toHaveText('5 exercises');
  await page.getByLabel('Difficulty').selectOption('2');
  await expect(page.locator('#pack-exercises tbody tr')).toHaveCount(2);
  await page.getByLabel('Key', { exact: true }).selectOption({ label: 'A' });
  // House and disco are difficulty 2 basslines in A (minor and Dorian).
  await expect(page.locator('#pack-exercises tbody tr')).toHaveCount(2);
  await page.getByRole('button', { name: 'House bass: off-beat 8ths' }).click();

  await expect(page.locator('#panel')).toBeHidden();
  await expect(page.locator('.ptitle')).toHaveText('House bass: off-beat 8ths');
  // The bass plays, the drums back it; Notes and timing at the start tempo (the file is written at it: 100 %).
  await expect(page.getByRole('group', { name: 'Bass' }).getByRole('button', { name: 'Play', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('group', { name: 'Drums' }).getByRole('button', { name: 'Backing', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#mode-notes')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#tempo')).toHaveValue('100');
  await expect(page.locator('#partbar')).toContainText('100 BPM');

  await page.evaluate((n) => (window as unknown as { __practice: { pickPort(n: string | null, d: string): void } }).__practice.pickPort(n, 'input'), 'Demo player (simulated)');
  await page.locator('#main').click();
  await page.keyboard.press('Space');
  const panel = page.getByRole('complementary', { name: 'Take' });
  await expect(panel).toBeVisible();
  await expect(panel.locator('#take-score')).toHaveText(/^\d+$/);
  // The demo plays every note of the part once: 4 bars × 4 off-beats.
  await expect(panel.locator('#take-notes')).toHaveText('100%');
  expect(errors).toEqual([]);
});

test('keyboard only: open the packs, reach an exercise with Tab, open it with Enter and play it with Space', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(URL);
  await page.locator('#open-menu').focus();
  await page.keyboard.press('Enter');
  // The Open… menu: its first row is From this computer…, Exercise packs… is the extra row after it.
  await page.getByRole('dialog', { name: 'Open' }).getByRole('button', { name: 'Exercise packs…' }).focus();
  await page.keyboard.press('Enter');
  // The keyboard lands on the first filter.
  await expect(page.locator('#pack-filter')).toBeFocused();
  // Pack, difficulty, key, tag, then the first exercise in the table.
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  const first = page.locator('#pack-exercises tbody tr').first().getByRole('button');
  await expect(first).toBeFocused();
  // Packs are listed by folder: drums, keys, timing.
  await expect(first).toHaveText('Four on the floor: kick and off-beat hat');
  await page.keyboard.press('Enter');

  await expect(page.locator('.ptitle')).toHaveText('Four on the floor: kick and off-beat hat');
  // 4 bars of a kick on each beat and an open hat on each off-beat: 32 notes.
  await expect(page.locator('#partbar')).toContainText('32 notes');
  // The exercise is ready: the keyboard is on Play, not lost on the page.
  await expect(page.locator('#play')).toBeFocused();
  await page.keyboard.press('Space');
  await expect(page.getByRole('complementary', { name: 'Take' }).locator('#take-score')).toHaveText(/^\d+$/);
  expect(errors).toEqual([]);
});

test('a timing drill opens in Groove mode with the pads part on the drum channel', async ({ page }) => {
  await page.goto(URL);
  await openPacks(page);
  await page.getByLabel('Pack', { exact: true }).selectOption({ label: 'Timing drills' });
  await page.getByLabel('Tag').selectOption('pads');
  await expect(page.locator('#pack-exercises caption')).toHaveText('5 exercises');
  await page.getByRole('button', { name: 'Off-beat 8ths: only the "and" (pads)' }).click();
  await expect(page.locator('#mode-timing')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#partbar')).toContainText('16 notes');
});

test('opening an exercise sets its start tempo, whatever the tempo was', async ({ page }) => {
  await page.goto(URL);
  await setTempo(page, 60);
  await choose(page, 'Keys', 'House bass: off-beat 8ths');
  await expect(page.locator('.ptitle')).toHaveText('House bass: off-beat 8ths');
  // The file is written at the start tempo, 100 BPM: 100 %.
  await expect(page.locator('#tempo')).toHaveValue('100');
});

test('a file at another tempo than the start tempo opens at the % that plays the start tempo', async ({ page }) => {
  // The house bassline's file served as a 125 BPM file with its part on track 1, channel 1: start 100 BPM is 80 %.
  const bytes = readFileSync(`${FIX}/scale-late.mid`);
  await page.route('**/house-*.mid', (route) => route.fulfill({ status: 200, contentType: 'audio/midi', body: bytes }));
  await page.goto(URL);
  await choose(page, 'Keys', 'House bass: off-beat 8ths');
  await expect(page.locator('.ptitle')).toHaveText('House bass: off-beat 8ths');
  await expect(page.locator('#partbar')).toContainText('125 BPM');
  await expect(page.locator('#tempo')).toHaveValue('80');
});

test('a part chosen for an exercise wins when it is opened again', async ({ page }) => {
  await page.goto(URL);
  await choose(page, 'Keys', 'House bass: off-beat 8ths');
  const drums = page.getByRole('group', { name: 'Drums' });
  await expect(drums.getByRole('button', { name: 'Backing', exact: true })).toHaveAttribute('aria-pressed', 'true');
  // The role is chosen as a person does with the keyboard: focus its button, press Space.
  await drums.getByRole('button', { name: 'Play', exact: true }).focus();
  await page.keyboard.press('Space');
  await expect(drums.getByRole('button', { name: 'Play', exact: true })).toHaveAttribute('aria-pressed', 'true');
  // Another exercise in between, then the house bassline again.
  await choose(page, 'Keys', 'Disco bass: octaves');
  await expect(page.locator('.ptitle')).toHaveText('Disco bass: octaves');
  await expect(page.getByRole('group', { name: 'Drums' }).getByRole('button', { name: 'Backing', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await choose(page, 'Keys', 'House bass: off-beat 8ths');
  await expect(page.locator('.ptitle')).toHaveText('House bass: off-beat 8ths');
  await expect(page.getByRole('group', { name: 'Drums' }).getByRole('button', { name: 'Play', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('group', { name: 'Bass' }).getByRole('button', { name: 'Play', exact: true })).toHaveAttribute('aria-pressed', 'true');
});

test('a file opened while an exercise still loads stays open, with its own mode and tempo', async ({ page }) => {
  await page.goto(URL);
  const release = await hold(page, '**/off-beats-*.mid');
  await setTempo(page, 60);
  // A timing drill (Groove mode, 100 %) is chosen; its file is held back.
  await openPacks(page);
  await page.getByLabel('Pack', { exact: true }).selectOption({ label: 'Timing drills' });
  await page.getByRole('button', { name: 'Off-beat 8ths: only the "and" (keys)', exact: true }).click();
  await pickFile(page, `${FIX}/scale-late.mid`);
  await expect(page.locator('.ptitle')).toHaveText('scale-late.mid');
  release();
  await opened(page);
  await expect(page.locator('.ptitle')).toHaveText('scale-late.mid');
  await expect(page.locator('#mode-notes')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#tempo')).toHaveValue('60');
});

test('of two exercises chosen in turn, the later one stays open', async ({ page }) => {
  await page.goto(URL);
  const release = await hold(page, '**/off-beats-*.mid');
  await openPacks(page);
  await page.getByLabel('Pack', { exact: true }).selectOption({ label: 'Timing drills' });
  await page.getByRole('button', { name: 'Off-beat 8ths: only the "and" (keys)', exact: true }).click();
  // The held drill leaves the panel open: a second choice, a Keys exercise in Notes and timing.
  await page.getByLabel('Pack', { exact: true }).selectOption({ label: 'Keys' });
  await page.getByRole('button', { name: 'D major scale', exact: true }).click();
  await expect(page.locator('.ptitle')).toHaveText('D major scale');
  release();
  await opened(page);
  await expect(page.locator('.ptitle')).toHaveText('D major scale');
  await expect(page.locator('#mode-notes')).toHaveAttribute('aria-pressed', 'true');
});

test('Done closes the panel and gives the keyboard back to Open…', async ({ page }) => {
  await page.goto(URL);
  await openPacks(page);
  await page.locator('#packs-done').click();
  await expect(page.locator('#panel')).toBeHidden();
  await expect(page.locator('#open-menu')).toBeFocused();
});

test('at 1024x768 the Packs panel uses the free height: at least 8 exercise rows are visible', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  await page.goto(URL);
  await openPacks(page);
  await expect(page.locator('#pack-exercises tbody tr').first()).toBeVisible();
  // A row counts when its whole box lies inside the panel's visible area, whichever element scrolls.
  const visible = await page.evaluate(() => {
    const panel = document.querySelector('#panel')!.getBoundingClientRect();
    let top = panel.top;
    let bottom = panel.bottom;
    for (let el: Element | null = document.querySelector('#pack-exercises'); el && el.id !== 'panel'; el = el.parentElement) {
      const o = getComputedStyle(el).overflowY;
      if (o === 'auto' || o === 'scroll') {
        const r = el.getBoundingClientRect();
        top = Math.max(top, r.top);
        bottom = Math.min(bottom, r.bottom);
      }
    }
    return [...document.querySelectorAll('#pack-exercises tbody tr')].filter((tr) => {
      const r = tr.getBoundingClientRect();
      return r.top >= top - 0.5 && r.bottom <= bottom + 0.5;
    }).length;
  });
  expect(visible).toBeGreaterThanOrEqual(8);
});
