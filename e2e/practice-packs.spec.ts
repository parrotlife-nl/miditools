import { expect, test } from '@playwright/test';

// The page clock runs 20× real time with the simulated player (?simspeed), so a take never waits on real time.
const URL = '/practice/?simspeed=20';

test('open a pack, filter, pick an exercise and play the demo take to a score', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(URL);
  await page.getByRole('button', { name: 'Open pack…' }).click();
  await expect(page.getByRole('heading', { name: 'Packs' })).toBeVisible();
  await expect(page.locator('.pack-problem')).toHaveCount(0);
  // All three packs: 166 + 17 + 10 exercises.
  await expect(page.locator('#pack-exercises caption')).toHaveText('193 exercises');

  await page.getByLabel('Pack', { exact: true }).selectOption({ label: 'Keys' });
  await page.getByLabel('Tag').selectOption('bassline');
  await expect(page.locator('#pack-exercises caption')).toHaveText('5 exercises');
  await page.getByLabel('Difficulty').selectOption('2');
  await expect(page.locator('#pack-exercises tbody tr')).toHaveCount(2);
  await page.getByLabel('Key').selectOption({ label: 'A' });
  // House and disco are difficulty 2 basslines in A (minor and Dorian).
  await expect(page.locator('#pack-exercises tbody tr')).toHaveCount(2);
  await page.getByRole('button', { name: 'House bass: off-beat 8ths' }).click();

  await expect(page.locator('#panel')).toBeHidden();
  await expect(page.locator('.ptitle')).toHaveText('House bass: off-beat 8ths');
  // The bass plays, the drums back it; Notes + timing at the start tempo (the file is written at it: 100 %).
  await expect(page.getByRole('radiogroup', { name: 'Bass' }).getByLabel('Play')).toBeChecked();
  await expect(page.getByRole('radiogroup', { name: 'Drums' }).getByLabel('Backing')).toBeChecked();
  await expect(page.getByLabel('Mode')).toHaveValue('notes');
  await expect(page.locator('#tempo')).toHaveValue('100');
  await expect(page.locator('#partbar')).toContainText('100 BPM');

  await page.getByLabel('Input', { exact: true }).selectOption({ label: 'Player (simulated)' });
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
  await page.locator('#packs-btn').focus();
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
  await page.keyboard.press('Space');
  await expect(page.getByRole('complementary', { name: 'Take' }).locator('#take-score')).toHaveText(/^\d+$/);
  expect(errors).toEqual([]);
});

test('a timing drill opens in Timing mode with the pads part on the drum channel', async ({ page }) => {
  await page.goto(URL);
  await page.getByRole('button', { name: 'Open pack…' }).click();
  await page.getByLabel('Pack', { exact: true }).selectOption({ label: 'Timing drills' });
  await page.getByLabel('Tag').selectOption('pads');
  await expect(page.locator('#pack-exercises caption')).toHaveText('5 exercises');
  await page.getByRole('button', { name: 'Off-beat 8ths: only the "and" (pads)' }).click();
  await expect(page.getByLabel('Mode')).toHaveValue('timing');
  await expect(page.locator('#partbar')).toContainText('16 notes');
});
