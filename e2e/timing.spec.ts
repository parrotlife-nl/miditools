import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import JSZip from 'jszip';

test('the start page links to Timing', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('link', { name: 'Timing' }).click();
  await expect(page).toHaveURL(/\/timing\/$/);
  await expect(page).toHaveTitle('Timing · Miditools');
  // Timing links back to the start page.
  await page.locator('#status').getByRole('link', { name: 'Miditools' }).click();
  await expect(page).toHaveURL(/\/$/);
});

// Simulated ports need no Web MIDI permission; ?simspeed runs them faster than real time.
test('self-test and clock stability on simulated ports', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/timing/?simspeed=20');
  await expect(page.locator('#precision')).toContainText('±');

  // Self-test through the simulated loopback.
  await expect(page.getByRole('button', { name: /Self-test/ })).toHaveAttribute('aria-current', 'true');
  // A first visit without a cable: the device hint offers the demo loopback, which sets both pickers and focuses Start.
  await page.getByRole('button', { name: 'Try the demo loopback' }).click();
  await expect(page.getByLabel('Input', { exact: true }).locator('option:checked')).toHaveText('Loopback (simulated)');
  await expect(page.getByLabel('Output', { exact: true }).locator('option:checked')).toHaveText('Loopback (simulated)');
  await expect(page.getByRole('button', { name: 'Start' })).toBeFocused();
  await expect(page.getByRole('button', { name: 'Try the demo loopback' })).toHaveCount(0);
  await expect(page.locator('.wiring-list')).toContainText('Timing out (Loopback (simulated))');
  // At ?simspeed=20 a run lasts a second or two of real time: under load it can end before Stop is ever seen, so
  // the tests check what a run leaves behind (its verdict), not the button that is shown while it runs.
  await page.getByRole('button', { name: 'Start' }).click();
  const card = page.getByRole('region', { name: 'Report card' });
  await expect(card.locator('.verdict-word')).toContainText('±', { timeout: 45_000 });
  await expect(card).toContainText('Input precision');
  // The self-test result replaces the load-time floor, and the test list shows it.
  await expect(page.locator('#precision')).toContainText('in ±');
  await expect(page.getByRole('button', { name: /Self-test/ })).toContainText('±');

  // Clock stability from the simulated master, started with Space.
  await page.getByRole('button', { name: /Clock stability/ }).click();
  await page.getByLabel('Input', { exact: true }).selectOption({ label: 'Clock master (simulated)' });
  await page.getByLabel('Length').selectOption('quick');
  await page.locator('#panel h2').click();
  await page.keyboard.press('Space');
  await expect(card.locator('.verdict-word')).toHaveText(/Tight|Acceptable|Loose|Short|or /, { timeout: 45_000 });
  await expect(card).toContainText('Phase jitter P99');
  await expect(page.getByRole('button', { name: /Clock stability/ })).toContainText(/Tight|Acceptable|Loose|Short|Can’t tell/);

  // The chart has a table alternative behind Details.
  await card.getByText('Details').click();
  await expect(card.locator('table.data').first()).toBeVisible();
  await expect(card.locator('.details')).toContainText('Tempo per 10 s window');
  await expect(card.locator('.details')).toContainText(/Start, Stop and Continue|No Start, Stop or Continue/);

  // Every run of the setup in one .zip (GitHub refuses .mtrun attachments): the self-test and the clock run.
  await page.locator('#export-menu summary').click();
  const [zipped] = await Promise.all([page.waitForEvent('download'), page.locator('#export-zip').click()]);
  expect(zipped.suggestedFilename()).toMatch(/^Timing My setup 2 runs\.zip$/);
  const zip = await JSZip.loadAsync(readFileSync(await zipped.path()));
  const names = Object.keys(zip.files).sort();
  expect(names).toHaveLength(2);
  expect(names.every((n) => n.endsWith('.mtrun'))).toBe(true);
  expect(JSON.parse(await zip.file(names[0]!)!.async('string'))).toMatchObject({ app: 'miditools', kind: 'timing-run' });

  // The setup's description is the user's own words and is kept.
  await page.locator('#setup-description').fill('Scarlett 18i8, 1 m DIN cables, no hub');
  await page.locator('#setup-description').blur();
  // The save is async: reload only once it is done, or the reload can win the race.
  await expect(page.locator('#status')).toContainText('Saved the description');

  // Runs are kept per setup: after a reload the last verdict is still there.
  await page.reload();
  await expect(page.getByRole('button', { name: /Clock stability/ })).toContainText(/Tight|Acceptable|Loose|Short|Can’t tell/);
  await expect(page.locator('#setup-description')).toHaveValue('Scarlett 18i8, 1 m DIN cables, no hub');
  expect(errors).toEqual([]);
});

test('a run with the tab hidden is marked invalid', async ({ page }) => {
  await page.goto('/timing/?simspeed=20');
  await page.getByRole('button', { name: /Clock stability/ }).click();
  await page.getByLabel('Input', { exact: true }).selectOption({ label: 'Clock master (simulated)' });
  // A long run (30 s of real time at 20×) is still going when the tab is hidden and Stop is pressed, even under load.
  await page.getByLabel('Length').selectOption('long');
  await page.getByRole('button', { name: 'Start' }).click();
  await expect(page.getByRole('button', { name: 'Stop' })).toBeVisible();
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect(page.locator('#panel')).toContainText('The tab was hidden during this run');
  await page.getByRole('button', { name: 'Stop' }).click();
  const card = page.getByRole('region', { name: 'Report card' });
  await expect(card).toContainText('The tab was hidden during this run');
  await expect(card).toContainText('Stopped early');
  await expect(page.getByRole('button', { name: /Clock stability/ })).toContainText('(invalid)');
});

test('round trips on two setups: compare, export .mtrun and import it back', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/timing/?simspeed=20');
  const card = page.getByRole('region', { name: 'Report card' });
  const verdict = /Tight|Acceptable|Loose|Short|or /;

  // Setup 1: round trip through the simulated loopback.
  await page.getByRole('button', { name: /Round-trip latency/ }).click();
  await page.getByLabel('Input', { exact: true }).selectOption({ label: 'Loopback (simulated)' });
  await page.getByLabel('Output', { exact: true }).selectOption({ label: 'Loopback (simulated)' });
  await page.getByLabel('Length').selectOption('quick');
  await page.getByRole('button', { name: 'Start' }).click();
  await expect(card.locator('.verdict-word')).toHaveText(verdict, { timeout: 45_000 });

  // Setup 2, named, same test again.
  await page.locator('#setup-new').click();
  await page.locator('#setup-name').fill('Through the hub');
  await page.locator('#setup-name').press('Enter');
  await expect(card).toContainText('No round-trip latency run for this setup yet');
  await page.getByRole('button', { name: 'Start' }).click();
  await expect(card.locator('.verdict-word')).toHaveText(verdict, { timeout: 45_000 });

  // Compare from the report card: the run list opens with this run picked; pick the other one.
  await card.getByRole('button', { name: 'Compare', exact: true }).click();
  const rows = page.locator('.runs-table tbody tr');
  await expect(rows).toHaveCount(2);
  for (const box of await rows.locator('input[type="checkbox"]').all()) await box.check();
  await page.locator('#compare-picked').click();
  const compare = page.getByRole('region', { name: 'Compare' });
  await expect(compare.locator('.compare-line')).toContainText(/Through the hub|My setup/);
  await expect(compare.locator('table.compare-table thead')).toContainText('A · My setup');
  await expect(compare.locator('table.compare-table thead')).toContainText('B · Through the hub');
  // Compare stands alone: no report card of an earlier run next to or below it.
  await expect(page.locator('#report')).toBeHidden();

  // Export the comparison from the top bar.
  await page.locator('#export-menu summary').click();
  const [file] = await Promise.all([page.waitForEvent('download'), page.locator('#export-mtrun').click()]);
  expect(file.suggestedFilename()).toMatch(/^Timing Round-trip latency compare 2 runs .*\.mtrun$/);
  const path = await file.path();

  // Delete one of the two runs, then import the file: it comes back and the comparison opens again.
  await compare.getByRole('button', { name: 'Back to runs' }).click();
  await rows.first().getByRole('button', { name: /^Delete/ }).click();
  await page.getByRole('button', { name: 'Delete for good' }).click();
  await expect(rows).toHaveCount(1);
  await page.locator('#import-file').setInputFiles(path);
  await expect(page.locator('#flash')).toContainText('Imported 2 runs (1 already here)');
  await expect(compare.locator('.compare-line')).toBeVisible();
  await page.locator('#nav-runs').click();
  await expect(rows).toHaveCount(2);
  await expect(page.getByRole('region', { name: 'Storage' })).toContainText('in 2 runs');

  // A long run (25,000 pings) is analysed in the analysis worker, not on the page.
  const doc = JSON.parse(readFileSync(path, 'utf8'));
  const one = doc.runs[0];
  const pings = Array.from({ length: 25_000 }, (_, i) => ({ ...one.raw.pings[i % one.raw.pings.length], sent: 1000 + i * 50 }));
  pings.forEach((p) => (p.returned = p.returned === null ? null : p.sent + 2 + (p.returned % 1)));
  const big = { app: 'miditools', kind: 'timing-run', schemaVersion: 1, created: doc.created, run: { ...one, id: 'long-run', raw: { ...one.raw, pings } } };
  const workers: string[] = [];
  page.on('worker', (w) => workers.push(w.url()));
  await page.locator('#import-file').setInputFiles({ name: 'long.mtrun', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(big)) });
  await expect(page.locator('#flash')).toContainText('Imported 1 run');
  expect(workers.length).toBe(1);
  await page.locator('#nav-runs').click();
  await expect(rows).toHaveCount(3);

  // A file that is not an .mtrun is refused with a clear message.
  await page.locator('#import-file').setInputFiles({ name: 'other.mtrun', mimeType: 'application/json', buffer: Buffer.from('{"app":"miditools","kind":"timing-run","schemaVersion":9}') });
  await expect(page.locator('#flash')).toContainText('format version 9');
  expect(errors).toEqual([]);
});
