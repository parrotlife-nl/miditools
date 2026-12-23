import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import JSZip from 'jszip';

test('the start page links to Timing', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('link', { name: 'Timing' }).click();
  await expect(page).toHaveURL(/\/timing\/$/);
  await expect(page).toHaveTitle('Timing · Miditools');
  // Timing links back to the start page from the shared app bar.
  await page.getByRole('banner').getByRole('link', { name: 'Miditools', exact: true }).click();
  await expect(page).toHaveURL(/\/$/);
});

type ChipHook = { chipText(): string; open(): void; close(): void; isOpen(): boolean };
// The MIDI chip's supported test hook (packages/ui, midiChip), reached through Timing's window.miditools.
const chip = (page: Page) => ({
  text: () => page.evaluate(() => (window as unknown as { miditools: { chip: { test: ChipHook } } }).miditools.chip.test.chipText()),
  isOpen: () => page.evaluate(() => (window as unknown as { miditools: { chip: { test: ChipHook } } }).miditools.chip.test.isOpen()),
  open: async () => {
    await page.evaluate(() => (window as unknown as { miditools: { chip: { test: ChipHook } } }).miditools.chip.test.open());
    await expect(page.getByLabel('Setup', { exact: true })).toBeVisible();
  },
  close: async () => {
    await page.evaluate(() => (window as unknown as { miditools: { chip: { test: ChipHook } } }).miditools.chip.test.close());
    await expect(page.getByLabel('Setup', { exact: true })).toBeHidden();
  },
});

type MenuHook = { pick(label: string): Promise<void>; items(): { label: string; disabled: boolean; why: string | null; note: string | null }[]; isOpen(): boolean };
type WithMenus = { miditools: { exportMenu: { test: MenuHook }; openMenu: { test: MenuHook }; drop: { test: { drop(files: File[]): Promise<void> } } } };

/** Picks an Export item by its label through the menu's test hook (as a user's pick: the menu closes, the item runs). */
const exportPick = (page: Page, label: string) => page.evaluate((l) => (window as unknown as WithMenus).miditools.exportMenu.test.pick(l), label);

/** The Open… popover's file input, by Timing's own item label. */
const openRun = (page: Page) => page.getByLabel('Open a run (.mtrun)…');

/** Drops a file on the page through the drop target's test hook. */
const dropFile = (page: Page, name: string, text: string) =>
  page.evaluate(([n, t]) => (window as unknown as WithMenus).miditools.drop.test.drop([new File([t], n, { type: 'application/json' })]), [name, text] as const);

/** Picks a port in the tool bar (Timing keeps its pickers there, ui-conventions §8.4 #3). */
async function pickPort(page: Page, label: 'Input' | 'Output', port: string) {
  await page.getByLabel(label, { exact: true }).selectOption({ label: port });
}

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
  // Start is the shared primary button (weight 600, from base.css), one size up; Timing's own button reset must not
  // undo the shared weight.
  await expect(page.locator('#start')).toHaveCSS('font-weight', '600');
  await expect(page.locator('#start')).toHaveCSS('height', '36px');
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
  await pickPort(page, 'Input', 'Clock master (simulated)');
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
  // The CSV item says which columns it writes (Timing §5).
  const csv = (await page.evaluate(() => (window as unknown as WithMenus).miditools.exportMenu.test.items())).find((i) => i.label === 'Samples (CSV)');
  expect(csv?.note).toMatch(/^One row per sample, times in ms: /);
  const [zipped] = await Promise.all([page.waitForEvent('download'), exportPick(page, 'All runs of this setup (.zip)')]);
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
  await expect(page.locator('#status-message')).toContainText('Saved the description');

  // Runs are kept per setup: after a reload the last verdict is still there.
  await page.reload();
  await expect(page.getByRole('button', { name: /Clock stability/ })).toContainText(/Tight|Acceptable|Loose|Short|Can’t tell/);
  await expect(page.locator('#setup-description')).toHaveValue('Scarlett 18i8, 1 m DIN cables, no hub');
  expect(errors).toEqual([]);
});

test('a run with the tab hidden is marked invalid', async ({ page }) => {
  await page.goto('/timing/?simspeed=20');
  await page.getByRole('button', { name: /Clock stability/ }).click();
  await pickPort(page, 'Input', 'Clock master (simulated)');
  // A long run (30 s of real time at 20×) is still going when the tab is hidden and Stop is pressed, even under load.
  await page.getByLabel('Length').selectOption('long');
  await page.getByRole('button', { name: 'Start' }).click();
  await expect(page.getByRole('button', { name: 'Stop' })).toBeVisible();
  // ? → Getting started during a run leaves the run, its test and its live view alone.
  await page.locator('#panel').focus();
  await page.keyboard.press('?');
  await page.getByRole('dialog').getByRole('button', { name: 'Getting started' }).click();
  await expect(page.getByRole('button', { name: /Clock stability/ })).toHaveAttribute('aria-current', 'true');
  await expect(page.getByRole('button', { name: 'Stop' })).toBeVisible();
  await expect(page.locator('#start-card')).toHaveCount(0);
  // A run dropped during the run is refused in the status bar; the run, its test and its live view stay.
  await dropFile(page, 'other.mtrun', '{"app":"miditools","kind":"timing-run","schemaVersion":1}');
  await expect
    .poll(() => page.evaluate(() => (window as unknown as WithShell).miditools.shell.test.status().error))
    .toBe(true);
  await expect(page.getByRole('button', { name: /Clock stability/ })).toHaveAttribute('aria-current', 'true');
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

test('round trips on two setups: compare and export the comparison', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/timing/?simspeed=20');
  const card = page.getByRole('region', { name: 'Report card' });
  const verdict = /Tight|Acceptable|Loose|Short|or /;

  // Setup 1: round trip through the simulated loopback.
  await page.getByRole('button', { name: /Round-trip latency/ }).click();
  await pickPort(page, 'Input', 'Loopback (simulated)');
  await pickPort(page, 'Output', 'Loopback (simulated)');
  await page.getByLabel('Length').selectOption('quick');
  await page.getByRole('button', { name: 'Start' }).click();
  await expect(card.locator('.verdict-word')).toHaveText(verdict, { timeout: 45_000 });

  // Setup 2, named, same test again.
  // The setup lives in the MIDI chip's popover (ui-conventions §8.4 #1).
  await chip(page).open();
  await page.getByRole('button', { name: 'New', exact: true }).click();
  await page.getByLabel('Setup name').fill('Through the hub');
  await page.getByLabel('Setup name').press('Enter');
  await chip(page).close();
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
  // Compare stands alone: no report card of an earlier run beside it; the report panel says why.
  await expect(page.locator('#report').getByRole('region', { name: 'Report card' })).toHaveCount(0);
  await expect(page.locator('#report')).toContainText('The comparison has its own numbers');

  // Export the comparison from the tool bar.
  const [file] = await Promise.all([page.waitForEvent('download'), exportPick(page, 'Comparison (.mtrun)')]);
  expect(file.suggestedFilename()).toMatch(/^Timing Round-trip latency compare 2 runs .*\.mtrun$/);
  const exported = JSON.parse(readFileSync(await file.path(), 'utf8'));
  expect(exported).toMatchObject({ kind: 'timing-comparison' });
  expect(exported.runs.map((r: { setupName: string }) => r.setupName).sort()).toEqual(['My setup', 'Through the hub']);

  // The exported file reads back in through Open…: the same two runs, both already here, and the comparison opens again.
  // Under its download name: Playwright keeps a download under a temporary name without the extension.
  await openRun(page).setInputFiles({ name: file.suggestedFilename(), mimeType: 'application/json', buffer: readFileSync(await file.path()) });
  await expect(page.locator('#flash')).toContainText('Imported 2 runs (all already here)');
  await expect(compare.locator('table.compare-table thead')).toContainText('A · My setup');
  await expect(compare.locator('table.compare-table thead')).toContainText('B · Through the hub');

  // Back to the runs: the report panel shows the setup's report card again, not the comparison's note.
  await compare.getByRole('button', { name: 'Back to runs' }).click();
  await expect(page.locator('#report').getByRole('region', { name: 'Report card' })).toContainText('Round-trip latency');
  await expect(page.locator('#report')).not.toContainText('The comparison has its own numbers');
  expect(errors).toEqual([]);
});

/**
 * A round-trip run as an .mtrun holds it: `n` pings every 50 ms, each back after 2 to 3 ms, every 100th lost. Its
 * result is re-analysed on import, so the file's own result is a placeholder.
 */
function pingRun(id: string, setupId: string, setupName: string, n: number) {
  const pings = Array.from({ length: n }, (_, i) => ({
    sent: 1000 + i * 50,
    note: 60 + (i % 12),
    velocity: 1 + (i % 127),
    returned: i % 100 === 99 ? null : 1000 + i * 50 + 2 + ((i * 7) % 10) / 10,
  }));
  return {
    id,
    test: 'round-trip',
    settings: { length: 'quick', loadPerSecond: 0 },
    setupId,
    setupName,
    ports: { input: { id: 'in-1', name: 'Loopback (simulated)' }, output: { id: 'out-1', name: 'Loopback (simulated)' } },
    browser: 'Chrome 160',
    floor: { inputMs: 0.1 },
    date: '2026-12-15T10:00:00.000Z',
    durationMs: n * 50,
    stoppedEarly: false,
    hiddenDuringRun: false,
    raw: { kind: 'pings', pings, loadPerSecond: 0, unmatched: 0 },
    result: { test: 'round-trip' },
    judgement: null,
  };
}
const CREATED = '2026-12-15T10:00:00.000Z';

// Import on a file built here, so it does not wait for live runs (each a few seconds on a loaded machine).
test('a comparison imports, opens, and imports again after a delete without duplicates; the storage view deletes all', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/timing/?simspeed=20');
  // The page finishes starting (stored setups loaded) before a file is opened.
  await expect(page.locator('#precision')).toContainText('±');
  const rows = page.locator('.runs-table tbody tr');
  const compare = page.getByRole('region', { name: 'Compare' });
  const file = {
    app: 'miditools',
    kind: 'timing-comparison',
    schemaVersion: 1,
    created: CREATED,
    runs: [pingRun('run-direct', 'setup-direct', 'Direct', 200), pingRun('run-hub', 'setup-hub', 'Through the hub', 200)],
  };
  const upload = { name: 'compare.mtrun', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(file)) };

  await openRun(page).setInputFiles(upload);
  await expect(page.locator('#flash')).toContainText('Imported 2 runs');
  await expect(compare.locator('table.compare-table thead')).toContainText('A · Direct');
  await expect(compare.locator('table.compare-table thead')).toContainText('B · Through the hub');

  // Delete one of the two runs, then import the file again: it comes back and the comparison opens again.
  await compare.getByRole('button', { name: 'Back to runs' }).click();
  await page.locator('#runs-scope').selectOption('all');
  await expect(rows).toHaveCount(2);
  await rows.first().getByRole('button', { name: /^Delete/ }).click();
  await page.getByRole('button', { name: 'Delete for good' }).click();
  await expect(rows).toHaveCount(1);
  await openRun(page).setInputFiles(upload);
  await expect(page.locator('#flash')).toContainText('Imported 2 runs (1 already here)');
  await expect(compare.locator('.compare-line')).toBeVisible();
  await page.locator('#nav-runs').click();
  await page.locator('#runs-scope').selectOption('all');
  await expect(rows).toHaveCount(2);

  // The shared storage view (Core's wording) deletes all of Timing's runs after asking once more; Timing's own list
  // and status bar follow.
  const storage = page.getByRole('region', { name: 'Storage' });
  await expect(storage).toContainText('Delete runs older than');
  await storage.getByRole('button', { name: /Delete .*Timing/ }).click();
  // It asks first: Keep takes focus and nothing is gone yet.
  await expect(storage.getByRole('button', { name: /Keep .*Timing/ })).toBeFocused();
  await expect(rows).toHaveCount(2);
  await storage.getByRole('button', { name: /Delete .*Timing.* now/ }).click();
  await expect(rows).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Runs' })).toContainText('No runs yet.');
  await expect(page.locator('#status-message')).toContainText('Deleted your Timing runs');
  expect(errors).toEqual([]);
});

test('a long imported run is analysed in the worker; another format version is refused', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/timing/?simspeed=20');
  // The page finishes starting (stored setups loaded) before a file is opened.
  await expect(page.locator('#precision')).toContainText('±');
  const rows = page.locator('.runs-table tbody tr');

  const run = { ...pingRun('long-run', 'imported-setup', 'Imported setup', 25_000), settings: { length: 'long', loadPerSecond: 0 } };
  const file = { app: 'miditools', kind: 'timing-run', schemaVersion: 1, created: CREATED, run };
  const workers: string[] = [];
  page.on('worker', (w) => workers.push(w.url()));
  await openRun(page).setInputFiles({ name: 'long.mtrun', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(file)) });
  await expect(page.locator('#flash')).toContainText('Imported 1 run');
  // Playwright reports the worker asynchronously, so wait for the count rather than reading it once.
  await expect.poll(() => workers.length).toBe(1);
  const card = page.getByRole('region', { name: 'Report card' });
  await expect(card).toContainText('250 of 25000');
  // The run keeps its own setup, so it is listed under all setups.
  await page.locator('#nav-runs').click();
  await page.locator('#runs-scope').selectOption('all');
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText('Imported setup');

  // Dropped anywhere on the page, an .mtrun of another format version is refused with a clear message.
  await dropFile(page, 'other.mtrun', '{"app":"miditools","kind":"timing-run","schemaVersion":9}');
  await expect(page.locator('#flash')).toContainText('format version 9');
  // A dropped file that is no .mtrun is refused in the status bar, and nothing is imported.
  await dropFile(page, 'notes.txt', 'hello');
  await expect
    .poll(() => page.evaluate(() => (window as unknown as WithShell).miditools.shell.test.status().error))
    .toBe(true);
  await expect(rows).toHaveCount(1);
  expect(errors).toEqual([]);
});

type ShellHook = {
  status(): { text: string; error: boolean };
  collapsed(side: 'left' | 'right'): boolean;
  setCollapsed(side: 'left' | 'right', collapsed: boolean): void;
};
type KeysHook = { isOpen(): boolean; rows(): { column: string; keys: string[]; action: string }[] };
// The shell's and the key registry's supported test hooks (packages/ui README), reached through Timing's window.miditools.
type WithShell = { miditools: { shell: { test: ShellHook }; keys: { test: KeysHook } } };

test('Timing sits in the shared shell: tool switcher, [ and ] panels, Space still runs, status and floor', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/timing/?simspeed=20');
  await expect(page.locator('#precision')).toContainText('±');
  // App bar: Miditools / Timing, the switcher a menu that lists Timing as the current tool.
  await expect(page.getByRole('banner').getByRole('link', { name: 'Miditools', exact: true })).toHaveAttribute('href', '/');
  const switcher = page.getByRole('button', { name: 'Timing', exact: true });
  await switcher.click();
  await expect(page.getByRole('menu', { name: 'Miditools tools' }).locator('[aria-current="page"]')).toContainText('Timing');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu', { name: 'Miditools tools' })).toBeHidden();

  // The panels are Tests (left) and Report (right), with their headings; [ and ] hide them.
  await expect(page.locator('#tests').getByRole('heading', { name: 'Tests', exact: true })).toBeVisible();
  await expect(page.locator('#report').getByRole('heading', { name: 'Report', exact: true })).toBeVisible();
  await page.locator('#panel').focus();
  await page.keyboard.press('[');
  await page.keyboard.press(']');
  expect(await page.evaluate(() => {
    const t = (window as unknown as WithShell).miditools.shell.test;
    return [t.collapsed('left'), t.collapsed('right')];
  })).toEqual([true, true]);
  await page.keyboard.press('[');
  await page.keyboard.press(']');
  await expect(page.getByRole('button', { name: /Self-test/ })).toBeVisible();

  // Space on the page still starts the run, and the status bar says what happened.
  // A first visit: the start card (§3.8) under the self-test's name; Use your own device opens the MIDI popover.
  const startCard = page.locator('#start-card');
  await expect(startCard.getByRole('heading', { name: 'How tight is your setup?' })).toBeVisible();
  // Step 2 names the pickers the self-test's wiring shows: Input and Output.
  await expect(startCard).toContainText('Pick those ports as Input and Output in the tool bar.');
  // Three numbered steps, a list (§3.8), and the line that says files can be dropped.
  await expect(startCard.getByRole('list').getByRole('listitem')).toHaveCount(3);
  await expect(startCard).toContainText('You can also drop a .mtrun file anywhere on this page.');
  // It sits among the page's sections, at the column's left like the test's heading above it.
  const left = await page.evaluate(() => {
    const x = (el: Element | null) => el!.getBoundingClientRect().left;
    return { card: x(document.querySelector('#start-card')), heading: x(document.querySelector('#panel h2')) };
  });
  expect(left.card).toBe(left.heading);
  await startCard.getByRole('button', { name: 'Use your own device' }).click();
  await expect.poll(() => chip(page).isOpen()).toBe(true);
  await chip(page).close();
  // The demo loopback picks both ports: the card has done its job and goes.
  await startCard.getByRole('button', { name: 'Try the demo loopback' }).click();
  await expect(startCard).toHaveCount(0);
  // The MIDI chip (§3.2) names the input in use; the setup is in its popover, the ports stay in the tool bar.
  await expect.poll(() => chip(page).text()).toContain('Loopback');
  await expect(page.getByLabel('Setup', { exact: true })).toBeHidden();
  await expect(page.locator('.mt-shell-toolbar').getByLabel('Input', { exact: true })).toBeVisible();
  // Start carries its key, Space, from the key registry (ui-conventions §5.3).
  await expect(page.locator('#start')).toHaveAttribute('aria-keyshortcuts', 'Space');
  await expect(page.locator('#start')).toHaveAttribute('title', /Space/);
  await page.locator('#panel').focus();
  await page.keyboard.press('Space');
  await expect(page.getByRole('region', { name: 'Report card' }).locator('.verdict-word')).toContainText('±', { timeout: 45_000 });
  await expect
    .poll(() => page.evaluate(() => (window as unknown as WithShell).miditools.shell.test.status()))
    .toEqual({ text: 'Self-test finished', error: false });

  // ? opens the key overlay, which lists Timing's Space with its words; Esc closes it.
  const keys = () => page.evaluate(() => {
    const t = (window as unknown as WithShell).miditools.keys.test;
    return { open: t.isOpen(), rows: t.rows() };
  });
  await page.locator('#panel').focus();
  await page.keyboard.press('?');
  await expect.poll(async () => (await keys()).open).toBe(true);
  expect((await keys()).rows).toContainEqual(expect.objectContaining({ keys: ['Space'], action: 'Start / stop the test' }));
  // The overlay's last line brings the start card back, its heading focused (§3.8, §5.3).
  await page.getByRole('dialog').getByRole('button', { name: 'Getting started' }).click();
  await expect(startCard.getByRole('heading', { name: 'How tight is your setup?' })).toBeFocused();
  expect((await keys()).open).toBe(false);

  // Ctrl+O (Cmd+O on a Mac) opens Open… (§5.1); Esc closes it.
  await page.locator('#panel').focus();
  await page.keyboard.press('ControlOrMeta+o');
  await expect.poll(() => page.evaluate(() => (window as unknown as WithMenus).miditools.openMenu.test.isOpen())).toBe(true);
  await page.keyboard.press('Escape');
  await expect.poll(() => page.evaluate(() => (window as unknown as WithMenus).miditools.openMenu.test.isOpen())).toBe(false);

  // A second setup through the clock master: the chip follows the input, and follows a switch back to the first setup.
  await chip(page).open();
  await page.getByRole('button', { name: 'New', exact: true }).click();
  await chip(page).close();
  await pickPort(page, 'Input', 'Clock master (simulated)');
  await expect.poll(() => chip(page).text()).toContain('Clock master');
  await chip(page).open();
  await page.getByLabel('Setup', { exact: true }).selectOption({ index: 0 });
  await chip(page).close();
  await expect.poll(() => chip(page).text()).toContain('Loopback');

  // A chart follows its column's width when that changes without a window resize: here the narrow layout's tab.
  const chartFits = () =>
    page.evaluate(() => {
      const c = document.querySelector<HTMLCanvasElement>('#report canvas');
      return !!c && c.clientWidth > 0 && c.width === Math.round(c.clientWidth * (window.devicePixelRatio || 1));
    });
  await expect.poll(chartFits).toBe(true);
  await page.setViewportSize({ width: 1024, height: 768 });
  await page.getByRole('tab', { name: 'Report' }).click();
  await expect.poll(chartFits).toBe(true);

  // Printing the report card works from any tab and with the report panel collapsed: only the card is printed.
  await page.getByRole('tab', { name: 'Test', exact: true }).click();
  await page.evaluate(() => (window as unknown as WithShell).miditools.shell.test.setCollapsed('right', true));
  await page.emulateMedia({ media: 'print' });
  await page.evaluate(() => window.dispatchEvent(new Event('beforeprint')));
  await expect(page.getByRole('region', { name: 'Report card' })).toBeVisible();
  await expect(page.locator('#panel')).toBeHidden();
  await expect(page.locator('#tests')).toBeHidden();
  await page.evaluate(() => window.dispatchEvent(new Event('afterprint')));
  await page.emulateMedia({ media: 'screen' });
  expect(errors).toEqual([]);
});
