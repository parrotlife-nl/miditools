import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';

test('browse, search, open a device and read where its facts come from', async ({ page }) => {
  await page.goto('/profiles/');
  await expect(page).toHaveTitle('Profiles · Miditools');
  const devices = page.getByRole('table', { name: 'Devices' });
  await expect(devices.getByRole('link', { name: 'General MIDI Level 1' })).toBeVisible();

  // The legend above the list, and the table's description, so a screen reader hears it with the table.
  const legend = 'Checked on hardware: someone played it on the device. From documentation: taken from the maker’s manual. Community data: from MIDI Guide, not checked yet.';
  await expect(page.getByText(legend, { exact: true })).toBeVisible();
  await expect(devices).toHaveAccessibleDescription(legend);
  // The filter keeps a device with any fact of a status, so its choices say "has"; the counts depend on the data, so only the words are checked.
  const choices = (await page.getByLabel('Verification').locator('option').allTextContents()).map((t) => t.replace(/ \(\d+\)$/, ''));
  expect(choices).toEqual(['Any status', 'Has facts checked on hardware', 'Has facts from documentation', 'Has community data, not checked', 'Has untested facts']);
  // One chip per device, its overall status. By hand from the pinned files: General MIDI's sources are all documentation;
  // the TR-8S has a MIDI Guide CSV, so community data is its least checked status.
  const chips = (name: string) => devices.getByRole('row').filter({ has: page.getByRole('link', { name, exact: true }) }).locator('td.stat .status');
  await expect(chips('General MIDI Level 1')).toHaveText(['From documentation']);
  await expect(chips('Roland TR-8S')).toHaveText(['Community data, not checked']);

  await page.getByRole('searchbox', { name: 'Search' }).fill('tr8s');
  await expect(devices.getByRole('row')).toHaveCount(2); // header + TR-8S
  await devices.getByRole('link', { name: 'Roland TR-8S' }).click();
  await expect(page).toHaveURL(/\/profiles\/#\/device\/tr8s$/);
  await expect(page.getByRole('heading', { level: 2, name: 'Roland TR-8S' })).toBeVisible();

  // A voice with its note.
  const voices = page.getByRole('table', { name: 'Voices' });
  const kick = voices.getByRole('row').filter({ has: page.getByRole('cell', { name: 'kick', exact: true }) });
  await expect(kick.getByRole('cell').nth(0)).toHaveText('Bass drum');
  await expect(kick.getByRole('cell').nth(2)).toHaveText('36 (C2)');

  // MIDI Guide has no sections for the TR-8S's CCs, so they sit under the voice that uses them.
  const controls = page.locator('#sec-controls');
  await expect(controls.locator('.prov .origin')).toHaveText('MIDI Guide');
  await expect(controls.getByText('Community data, not checked').first()).toBeVisible();
  const bd = controls.getByRole('group', { name: 'Bass drum' });
  await expect(bd.getByRole('row').filter({ hasText: 'BD Tune' }).getByRole('cell').nth(1)).toHaveText('CC 20');

  // The summary under the title: MIDI Guide rows make the TR-8S community data overall; untested Storage and an Identity
  // without a source keep their own chips but don't set it.
  const summary = page.getByRole('region', { name: 'Verification summary' });
  await expect(summary.locator('.vsum-overall .status')).toHaveText('Community data, not checked');
  await expect(summary.locator('li[data-section="identity"]')).toContainText('No source given');
  await expect(summary.locator('li[data-section="triggers"] .status')).toHaveText('Community data, not checked');
  await expect(summary.locator('li[data-section="storage"] .status')).toHaveText('Untested');

  // Sources, each with its verification status.
  const sources = page.getByRole('table', { name: 'Sources' });
  await expect(sources.getByRole('row').filter({ hasText: 'MIDAS, checked on the unit' })).toContainText('Checked on hardware');
  await expect(sources.getByRole('row').filter({ hasText: 'Librarian proposal' })).toContainText('Untested');
  // About names sections as the page does; the MIDI Guide source links to the repository file it names.
  await expect(sources.getByRole('row').filter({ hasText: 'MIDAS, checked on the unit' }).getByRole('cell').first()).toHaveText('Engine: clock sync; Timing');
  await expect(sources.getByRole('row').filter({ hasText: 'tr8s.json' }).getByRole('cell').first()).toHaveText('Voices; Engine: polyphony; Engine: CC types; Engine: velocity');
  const guideRow = sources.getByRole('row').filter({ hasText: 'CCs and NRPNs; Note map' });
  await expect(guideRow.getByRole('cell').nth(1)).toHaveText('MIDI Guide');
  await expect(guideRow.getByRole('link', { name: 'MIDI Guide, file profiles/midi-guide/source.json', exact: true })).toHaveAttribute(
    'href',
    'https://github.com/parrotlife-nl/miditools/blob/main/profiles/midi-guide/source.json',
  );
  await expect(guideRow.getByRole('link')).toHaveAttribute('title', 'profiles/midi-guide/source.json');
  await expect(page.locator('#sec-engine .srcs')).toContainText('Engine: clock sync; Timing — MIDAS, checked on the unit');
  // The TR-8S extension has no identity reply yet: the page says so instead of leaving it out.
  await expect(page.locator('#sec-identity')).toContainText('Not known');

  // Back to the list keeps the search.
  await page.getByRole('link', { name: '← All devices' }).click();
  await expect(page.getByRole('searchbox', { name: 'Search' })).toHaveValue('tr8s');
});

test('the device page opens with its verification summary; Test on the device and the SysEx sandbox come before Contribute', async ({ page }) => {
  await page.goto('/profiles/#/device/tb3');
  await expect(page.getByRole('heading', { level: 2, name: 'Roland TB-3' })).toBeVisible();

  // TB-3: MIDI Guide CCs are community data, the least checked of its sources; its untested storage route doesn't count.
  const summary = page.getByRole('region', { name: 'Verification summary' });
  await expect(summary.locator('.vsum-overall')).toHaveText('Overall: Community data, not checked · How this is checked');
  const lines = await summary.locator('li').evaluateAll((lis) => lis.map((li) => [li.querySelector('.link')!.textContent, ...[...li.querySelectorAll('.status')].map((c) => c.textContent)]));
  expect(lines).toEqual([
    ['Identity', 'From documentation'],
    ['Voices', 'From documentation'],
    ['CCs and NRPNs', 'Community data, not checked'],
    ['Note map'],
    ['Programs'],
    ['Engine', 'Checked on hardware', 'From documentation'],
    ['Sequencer', 'From documentation'],
    ['Storage', 'From documentation', 'Untested'],
    ['Timing', 'Checked on hardware'],
  ]);

  // The summary comes before every table; the test panel and the sandbox after Notes, before Contribute.
  const order = await page.locator('article.device > *').evaluateAll((els) => els.map((e) => e.id || e.getAttribute('aria-label') || e.tagName.toLowerCase()));
  expect(order).toEqual(['header', 'Verification summary', 'sec-identity', 'sec-voices', 'sec-controls', 'sec-triggers', 'sec-programs', 'sec-engine', 'sec-sequencer', 'sec-storage', 'sec-timing', 'sec-sources', 'sec-notes', 'sec-test', 'sec-sandbox', 'sec-contribute']);
  await expect(page.getByRole('complementary', { name: 'Sections' }).getByRole('list').getByRole('button')).toHaveText(['Identity', 'Voices', 'CCs and NRPNs', 'Note map', 'Programs', 'Engine', 'Sequencer', 'Storage', 'Timing', 'Sources', 'Notes', 'Test on the device', 'SysEx sandbox', 'Contribute']);

  // How this is checked goes to Sources, which starts with what each status means; a section's name goes to that
  // section; the device link stays as it is.
  await summary.getByRole('button', { name: 'How this is checked' }).click();
  await expect(page.getByRole('heading', { level: 3, name: 'Sources', exact: true })).toBeFocused();
  await expect(page.locator('#sec-sources .legend')).toContainText('Checked on hardware: someone played it on the device. From documentation: taken from the maker’s manual. Community data: from MIDI Guide, not checked yet.');
  await summary.getByRole('button', { name: 'Storage', exact: true }).click();
  await expect(page.locator('#sec-storage-h')).toBeFocused();
  await expect(page).toHaveURL(/\/profiles\/#\/device\/tb3$/);
  await page.getByRole('complementary', { name: 'Sections' }).getByRole('button', { name: 'SysEx sandbox' }).click();
  await expect(page.locator('#sec-sandbox-h')).toBeFocused();
});

test('a focused source link in the summary keeps its whole focus ring inside its line, which cuts long sources short', async ({ page }) => {
  await page.goto('/profiles/#/device/tr8s');
  const src = page.getByRole('region', { name: 'Verification summary' }).locator('li[data-section="controls"] .vsum-src');
  const link = src.getByRole('link', { name: 'MIDI Guide, file profiles/midi-guide/source.json', exact: true });
  // Reached by the keyboard, so :focus-visible applies.
  await link.focus();
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Tab');
  await expect(link).toBeFocused();
  const ring = await link.evaluate((a) => {
    const cs = getComputedStyle(a);
    return { style: cs.outlineStyle, width: parseFloat(cs.outlineWidth), offset: parseFloat(cs.outlineOffset) };
  });
  expect(ring.style).not.toBe('none');
  expect(ring.width).toBeGreaterThan(0);
  const box = (await link.boundingBox())!;
  const clip = (await src.boundingBox())!;
  // The ring is drawn width + offset outside the link's box on every side.
  const out = ring.width + ring.offset;
  expect(box.x - out).toBeGreaterThanOrEqual(clip.x - 0.5);
  expect(box.y - out).toBeGreaterThanOrEqual(clip.y - 0.5);
  expect(box.x + box.width + out).toBeLessThanOrEqual(clip.x + clip.width + 0.5);
  expect(box.y + box.height + out).toBeLessThanOrEqual(clip.y + clip.height + 0.5);
});

test('on a narrow window a summary line wraps and its source keeps room on its own line', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto('/profiles/#/device/tb3');
  const engine = page.getByRole('region', { name: 'Verification summary' }).locator('li[data-section="engine"]');
  const line = await engine.boundingBox();
  const name = await engine.getByRole('button', { name: 'Engine' }).boundingBox();
  const src = await engine.locator('.vsum-src').boundingBox();
  // Below the name and the chips, as wide as the line itself.
  expect(src!.y).toBeGreaterThan(name!.y + name!.height - 1);
  expect(src!.width).toBeGreaterThan(line!.width - 1);
});

test('CCs are grouped under their MIDI Guide section', async ({ page }) => {
  await page.goto('/profiles/#/device/xd');
  await expect(page.getByRole('heading', { level: 2, name: 'KORG minilogue xd' })).toBeVisible();
  const eg = page.locator('#sec-controls').getByRole('group', { name: 'EG' });
  await expect(eg.getByRole('heading')).toHaveText('EG · section');
  await expect(eg.getByRole('row').filter({ hasText: 'EG attack' }).getByRole('cell').nth(1)).toHaveText('CC 20');
});

test('Contribute lists the devices not in MIDI Guide yet, with where their chart is', async ({ page }) => {
  const todo = JSON.parse(readFileSync(new URL('../profiles/upstream-todo.json', import.meta.url), 'utf8')) as { devices: { manufacturer: string; model: string; chart: { manual: string; edition?: string; pages?: string } }[] };
  const first = todo.devices.find((d) => d.chart.edition && d.chart.pages);
  const noChart = todo.devices.find((d) => !d.chart.pages);
  expect(first).toBeDefined();
  expect(noChart).toBeDefined();

  await page.goto('/profiles/#/device/xd');
  const list = page.locator('#sec-contribute').getByRole('list', { name: 'Not in MIDI Guide yet' });
  const entry = list.getByRole('listitem').filter({ hasText: `${first!.manufacturer} ${first!.model}: ` });
  await expect(entry).toHaveCount(1);
  for (const part of [first!.chart.manual, `(${first!.chart.edition})`, `PDF pages ${first!.chart.pages}`]) await expect(entry).toContainText(part);
  const without = list.getByRole('listitem').filter({ hasText: `${noChart!.manufacturer} ${noChart!.model}: ` });
  await expect(without).toContainText(noChart!.chart.manual);
  await expect(without).toContainText('this manual has no MIDI chart');
  await expect(without).not.toContainText('PDF pages');
});

test('an unknown device id shows the designed state', async ({ page }) => {
  await page.goto('/profiles/#/device/nosuchdevice');
  await expect(page.getByRole('heading', { name: 'No device with this id' })).toBeVisible();
  await expect(page.getByText('nosuchdevice')).toBeVisible();
  // A page to go to is a real link (middle-click, open in a new tab) among the card's actions, styled as a button.
  const card = page.getByRole('region', { name: 'No device with this id' });
  await expect(card.locator('a.btn')).toHaveText(['All devices', 'Open General MIDI']);
  await expect(card.getByRole('link', { name: 'All devices', exact: true })).toHaveAttribute('href', '#/');
  await expect(card.getByRole('link', { name: 'Open General MIDI' })).toHaveAttribute('href', '#/device/gm');
  await card.getByRole('link', { name: 'Open General MIDI' }).click();
  await expect(page.getByRole('heading', { level: 2, name: 'General MIDI Level 1' })).toBeVisible();
  await expect(page.locator('#sec-controls')).toContainText('General MIDI');
});

test('no search results and a failed device list have designed states', async ({ page }) => {
  await page.goto('/profiles/');
  await page.getByRole('searchbox', { name: 'Search' }).fill('zzzz');
  // In place of the list, under the page's h2 (Devices): level 3.
  await expect(page.getByRole('main').getByRole('heading', { level: 3, name: 'No devices match' })).toBeVisible();
  await expect(page.getByRole('main')).toContainText('Nothing in the list matches “zzzz” with these filters.');
  // The same card while the search changes.
  await page.getByRole('searchbox', { name: 'Search' }).fill('zzzzy');
  await expect(page.getByRole('main')).toContainText('Nothing in the list matches “zzzzy” with these filters.');
  await expect(page.getByRole('heading', { name: 'No devices match' })).toHaveCount(1);
  const noMatch = page.getByRole('region', { name: 'No devices match' });
  await expect(noMatch.getByRole('link', { name: 'Open General MIDI' })).toHaveAttribute('href', '#/device/gm');
  await noMatch.getByRole('button', { name: 'Clear search and filters' }).click();
  await expect(page.getByRole('table', { name: 'Devices' })).toBeVisible();

  await page.route('**/data/profiles/*/index.json', (r) => r.fulfill({ status: 500, body: '' }));
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Could not load the device list' })).toBeVisible();
  // Try again that fails again: focus goes to the card's heading (ui-conventions §4), not to the page.
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByRole('heading', { level: 2, name: 'Could not load the device list' })).toBeFocused();
  await page.unroute('**/data/profiles/*/index.json');
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByRole('table', { name: 'Devices' })).toBeVisible();
});

test('a Contribute Try again that fails with the same error is announced again', async ({ page }) => {
  await page.route('**/upstream-todo*', (r) => r.fulfill({ status: 500, body: '' }));
  await page.goto('/profiles/#/device/tb3');
  const notice = page.locator('#notice');
  const said = 'Not in MIDI Guide yet: the list could not be loaded.';
  await expect(notice).toContainText(said);
  // The polite live region reads what is put in it: count the notice's text arriving anew in the shell's slot.
  await page.evaluate((text) => {
    const w = window as unknown as { arrived: number };
    w.arrived = 0;
    new MutationObserver((records) => {
      for (const r of records) for (const n of r.addedNodes) if (n.textContent?.includes(text)) w.arrived++;
    }).observe(document.getElementById('notice')!, { childList: true, subtree: true });
  }, said);
  await notice.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByText('Loading the list again…')).toBeHidden();
  await expect.poll(() => page.evaluate(() => (window as unknown as { arrived: number }).arrived)).toBeGreaterThan(0);
  await expect(notice).toContainText(said);
});

test('a broken escape in the device id still shows the unknown-device state', async ({ page }) => {
  await page.goto('/profiles/#/device/100%');
  await expect(page.getByRole('heading', { name: 'No device with this id' })).toBeVisible();
});

/** What the simulated device of the current or last device page received, as hex (the app's test hook). */
const received = (page: import('@playwright/test').Page) => page.evaluate(() => (window as unknown as { miditools: { simulatedReceived(): string[] } }).miditools.simulatedReceived());

type ChipHook = { state(): string; panel(): string; heading(): string | null; button(): string | null; options(d: 'input'): { label: string; picked: boolean }[] };
/** The current device page's MIDI chip, read through its test hook; null on pages without a chip. */
const chipHook = (page: Page) =>
  page.evaluate(() => {
    const c = (window as unknown as { miditools: { midiChip(): ChipHook | null } }).miditools.midiChip();
    return c && { state: c.state(), panel: c.panel(), heading: c.heading(), button: c.button(), replies: c.options('input').filter((o) => o.picked).map((o) => o.label) };
  });

/** Picks an output in the MIDI chip's popover, as the user would, and closes the popover. */
async function pickOutput(page: Page, label: string) {
  await page.getByRole('button', { name: /^MIDI: / }).click();
  await page.getByRole('dialog', { name: 'MIDI devices' }).getByLabel('Output', { exact: true }).selectOption({ label });
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'MIDI devices' })).toBeHidden();
}

test('test on the device: play a note, move a CC, send an Identity Request to the simulated device', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/profiles/#/device/tb3');
  await expect(page.getByRole('heading', { level: 2, name: 'Roland TB-3' })).toBeVisible();
  const sec = page.locator('#sec-test');
  await expect(sec.getByRole('heading', { name: 'Test on the device' })).toBeVisible();
  // No Play buttons or sliders until an output is chosen.
  await expect(page.getByRole('button', { name: 'Play Bass (C4)' })).toBeHidden();

  await pickOutput(page, 'TB-3, silent (simulated)');
  // The simulated device's own input is picked for replies with it.
  await expect.poll(async () => (await chipHook(page))?.replies).toEqual(['TB-3, silent (simulated)']);
  await sec.getByLabel('Channel').selectOption('3');

  // The bass voice is melodic: it plays middle C (60 = 3C) on channel 3, Note Off 300 ms later.
  await page.getByRole('button', { name: 'Play Bass (C4)' }).click();
  await expect.poll(() => received(page)).toEqual(['92 3C 64', '82 3C 00']);
  await expect(sec.getByRole('list', { name: 'Sent' })).toContainText('Bass (C4) · channel 3 · velocity 100 · 300 ms');

  // Cutoff is CC 74 (4A) on the TB-3; 100 = 64.
  await page.locator('#sec-controls').getByRole('group', { name: 'Filter' }).getByRole('slider', { name: 'Cutoff value' }).fill('100');
  await expect.poll(() => received(page)).toContain('B2 4A 64');

  await sec.getByRole('button', { name: 'Send Identity Request' }).click();
  const reply = sec.getByRole('status', { name: 'Identity Reply' });
  await expect(reply).toContainText('F0 7E 10 06 02 41 00 02 00 00 00 00 00 00 F7');
  await expect(reply).toContainText('Matches this profile');
  expect(await received(page)).toContain('F0 7E 7F 06 01 F7');

  await sec.getByRole('button', { name: 'All notes off' }).click();
  await expect.poll(async () => (await received(page)).slice(-2)).toEqual(['B2 78 00', 'B2 7B 00']);

  // Leaving while a note sounds still ends it: the Note Off reaches the device (the hook keeps the last page's device).
  await page.getByRole('button', { name: 'Play Bass (C4)' }).click();
  await page.getByRole('link', { name: '← All devices' }).click();
  await expect(page.getByRole('searchbox', { name: 'Search' })).toBeVisible();
  await expect.poll(async () => (await received(page)).slice(-2)).toEqual(['92 3C 64', '82 3C 00']);
  expect(errors).toEqual([]);
});

// Headless Chromium answers the MIDI permission prompt with a refusal, so any ask shows as refused: a chip that never
// reads refused never asked.
test('the MIDI chip: browsing never asks; refused shows in the chip and a notice, each with Ask again', async ({ page }) => {
  const chip = page.getByRole('button', { name: /^MIDI: / });
  const pop = page.getByRole('dialog', { name: 'MIDI devices' });
  const notice = page.locator('#notice .mt-notice');

  // The device list has no chip (ui-conventions §2.2); a device page has one, and neither asks.
  await page.goto('/profiles/');
  await expect(page.getByRole('table', { name: 'Devices' }).getByRole('link', { name: 'Roland TB-3' })).toBeVisible();
  await expect(chip).toBeHidden();
  await page.goto('/profiles/#/device/tb3');
  await expect(chip).toHaveAccessibleName('MIDI: No MIDI device');
  await chip.click();
  await expect(pop.getByRole('heading', { name: 'Connect your devices' })).toBeVisible();
  await expect(pop).toContainText('Profiles asks for SysEx too, so this page can send an Identity Request.');
  await expect(pop).toContainText('Firefox asks you to add a site-permission add-on for MIDI, and asks again for SysEx.');
  // The simulated device needs no permission.
  await pop.getByLabel('Output', { exact: true }).selectOption({ label: 'TB-3, silent (simulated)' });
  await expect(chip).toHaveAccessibleName('MIDI: TB-3, silent');
  await expect(notice).toHaveCount(0);

  // Only Use MIDI devices asks. Refused: the chip, the popover and the notice say so, each with Ask again.
  await pop.getByRole('button', { name: 'Use MIDI devices' }).click();
  await expect(chip).toHaveAccessibleName('MIDI: MIDI refused');
  expect(await chipHook(page)).toEqual({ state: 'refused', panel: 'refused', heading: 'MIDI access was refused', button: 'Ask again', replies: ['TB-3, silent (simulated)'] });
  await expect(notice).toHaveAttribute('data-notice-id', 'midi-refused');
  await expect(notice).toContainText('MIDI access was refused.');
  await expect(notice).toContainText('Allow MIDI devices for this site with the icon left of the address bar, then press Ask again.');
  await expect(page.locator('#sec-test [role="status"] h4')).toHaveCount(0);

  // The simulated device still plays while MIDI is refused.
  await page.keyboard.press('Escape');
  await expect(pop).toBeHidden();
  await page.getByRole('button', { name: 'Play Bass (C4)' }).click();
  await expect.poll(async () => (await received(page)).some((m) => /^9[0-9A-F] 3C 64$/.test(m))).toBe(true);

  // Still refused, Ask again from the popover is refused again.
  await chip.click();
  await pop.getByRole('button', { name: 'Ask again' }).click();
  await expect(chip).toHaveAccessibleName('MIDI: MIDI refused');
  await page.keyboard.press('Escape');
  await expect(pop).toBeHidden();

  // Back to the list: no chip, no notice.
  await page.getByRole('navigation', { name: 'Profiles pages' }).getByRole('link', { name: 'All devices' }).click();
  await expect(chip).toBeHidden();
  await expect(notice).toHaveCount(0);
});

// Known gap: on CI's Linux Chromium a permission granted after a refusal does not reach the page, so the second ask is
// refused again and the chip stays `MIDI refused` (run 51139135959, both tries). It passes on Windows Chromium. Only
// Core may name the Web MIDI API, so the test can't count the asks instead; it needs a way to make the ask succeed on CI.
test.fixme('once MIDI is allowed, the notice’s Ask again asks again and the refusal goes', async ({ page, context }) => {
  const chip = page.getByRole('button', { name: /^MIDI: / });
  const pop = page.getByRole('dialog', { name: 'MIDI devices' });
  const notice = page.locator('#notice .mt-notice');
  await page.goto('/profiles/#/device/tb3');
  await chip.click();
  await pop.getByRole('button', { name: 'Use MIDI devices' }).click();
  await expect(chip).toHaveAccessibleName('MIDI: MIDI refused');
  await page.keyboard.press('Escape');
  await expect(pop).toBeHidden();
  await context.grantPermissions(['midi', 'midi-sysex']);
  await notice.getByRole('button', { name: 'Ask again' }).click();
  await expect(chip).not.toHaveAccessibleName('MIDI: MIDI refused');
  await expect(notice).toHaveCount(0);
});

test('Send Identity Request with an output and no input opens the MIDI popover, as Score’s Record does', async ({ page }) => {
  await page.goto('/profiles/#/device/tb3');
  await pickOutput(page, 'TB-3, silent (simulated)');
  const chip = page.getByRole('button', { name: /^MIDI: / });
  const pop = page.getByRole('dialog', { name: 'MIDI devices' });
  // The simulated device's input came with its output; take it away.
  await chip.click();
  await pop.getByLabel('Input for replies').selectOption('');
  await page.keyboard.press('Escape');
  await expect(pop).toBeHidden();

  const identify = page.locator('#sec-test').getByRole('button', { name: 'Send Identity Request' });
  await expect(identify).toBeEnabled();
  await expect(identify).not.toHaveAttribute('title');
  await identify.click();
  await expect(pop).toBeVisible();
  // Nothing was sent: no Identity Request reached the simulated device.
  expect(await received(page)).toEqual([]);
});

test('test on the device: a drum machine starts on its MIDI Guide channel', async ({ page }) => {
  await page.goto('/profiles/#/device/tr8s');
  const sec = page.locator('#sec-test');
  await expect(sec.getByLabel('Channel')).toHaveValue('10');
  await pickOutput(page, 'TR-8S, silent (simulated)');
  await page.getByRole('table', { name: 'Voices' }).getByRole('button', { name: 'Play Bass drum', exact: true }).click();
  await expect.poll(() => received(page)).toContain('99 24 64');
  // The TR-8S profile has no Identity Reply yet: the reply is shown, without a verdict.
  await sec.getByRole('button', { name: 'Send Identity Request' }).click();
  await expect(sec.getByRole('status', { name: 'Identity Reply' })).toContainText('This profile has no Identity Reply to compare with');
});

test('SysEx sandbox: read the TB-3 Patch block with its recipe, then send a raw Identity Request', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/profiles/#/device/tb3');
  await pickOutput(page, 'TB-3, silent (simulated)');
  const sbx = page.locator('#sec-sandbox');
  await expect(sbx.getByRole('heading', { name: 'SysEx sandbox' })).toBeVisible();
  await expect(sbx).toContainText('Demo data');

  // RQ1 for address 00 20 00 00, size 00 00 00 21; Roland checksum over 00 20 00 00 00 00 00 21: 128 - 41H = 3FH.
  await expect(sbx.locator('#sbx-request')).toHaveText('F0 41 10 00 00 7B 11 00 20 00 00 00 00 00 21 3F F7');
  await sbx.getByRole('button', { name: 'Send request' }).click();
  await expect(sbx.getByRole('status', { name: 'Recipe answer' })).toHaveText('Fits the recipe · 1 message · no problems');
  const answer = sbx.locator('#sbx-recipe-answer');
  await expect(answer).toContainText('Checksum right');
  // The TB-3's Patch block is the sound being played: no slot in the request and no name in the address map.
  await expect(answer.locator('#sbx-name')).toHaveText('This recipe has no name location');
  // DT1 of 33 simulated zero bytes; checksum over 00 20 00 00 and the zeros: 128 - 20H = 60H.
  const msg = answer.getByRole('group', { name: 'Message 1' });
  await expect(msg).toContainText('46 bytes');
  // Rows of 16 at offsets 0, 16 and 32; the last holds data bytes 21–32, the checksum and F7.
  await expect(msg.locator('th')).toHaveText(['0', '16', '32']);
  await expect(msg.locator('td').first()).toHaveText('F0 41 10 00 00 7B 12 00 20 00 00 00 00 00 00 00');
  await expect(msg.locator('td').last()).toHaveText('00 00 00 00 00 00 00 00 00 00 00 00 60 F7');
  expect(await received(page)).toContain('F0 41 10 00 00 7B 11 00 20 00 00 00 00 00 21 3F F7');
  await expect(sbx.getByRole('switch', { name: 'Write mode' })).toBeDisabled();

  await sbx.getByLabel('Messages to send (hex)').fill('F0 7E 7F 06 01 F7');
  await sbx.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(sbx.getByRole('status', { name: 'Raw answer' })).toHaveText('1 message sent · 1 reply');
  await expect(sbx.locator('#sbx-raw-answer')).toContainText('F0 7E 10 06 02 41 00 02 00 00 00 00 00 00 F7');

  // A DT1 to Patch Distortion (00 20 10 00) starts like the recipe's write: refused, and Send has nothing to send.
  await sbx.getByLabel('Messages to send (hex)').fill('F0 41 10 00 00 7B 12 00 20 10 00 00 50 F7');
  await expect(sbx.getByText('Write message, not sent: F0 41 10 00 00 7B 12 00 20 10 00 00 50 F7')).toBeVisible();
  await expect(sbx.getByRole('button', { name: 'Send', exact: true })).toBeDisabled();
  // No write message (DT1 is 12H at byte 6) ever reached the device.
  expect((await received(page)).filter((m) => m.startsWith('F0 41 10 00 00 7B 12'))).toEqual([]);
  expect(errors).toEqual([]);
});

test('SysEx sandbox: a device without SysEx storage recipes says so', async ({ page }) => {
  await page.goto('/profiles/#/device/deluge');
  const sbx = page.locator('#sec-sandbox');
  await expect(sbx.getByRole('heading', { name: 'No SysEx storage recipes for this device' })).toBeVisible();
  await expect(sbx).toContainText('files on a card or drive');
  await expect(sbx.getByLabel('Messages to send (hex)')).toBeVisible();
});

/** A small synthetic MIDI Guide CSV, written for this test. */
const CSV_HEADER = 'manufacturer,device,section,parameter_name,parameter_description,cc_msb,cc_lsb,cc_min_value,cc_max_value,cc_default_value,nrpn_msb,nrpn_lsb,nrpn_min_value,nrpn_max_value,nrpn_default_value,orientation,notes,usage';
const BOX_CSV = `${CSV_HEADER}\nAcme,Box Two,Filter,Cutoff,,74,,0,127,,,,,,,,,\nAcme,Box Two,Filter,Resonance,,71,,0,127,,,,,,,,,\n`;

test('My devices: import a CSV, edit a CC name, open its page, export CSV and .mtdevice, delete it', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/profiles/');
  await page.getByRole('navigation', { name: 'Profiles pages' }).getByRole('link', { name: 'My devices' }).click();
  await expect(page).toHaveURL(/#\/mine$/);
  await expect(page.getByRole('heading', { level: 2, name: 'My devices' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'No devices of your own yet' })).toBeVisible();
  await expect(page.getByText('Kept in this browser only.')).toBeVisible();

  await page.getByLabel('Start from').selectOption({ label: 'A MIDI Guide CSV file' });
  await page.getByLabel('MIDI Guide CSV files').setInputFiles({ name: 'Box Two.csv', mimeType: 'text/csv', buffer: Buffer.from(BOX_CSV) });
  // Where the rows come from decides the credit: unanswered, nothing is imported.
  await page.getByRole('button', { name: 'Start', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Say where the CC and note rows come from');
  await page.getByRole('group', { name: 'Where do the CC and note rows come from?' }).getByLabel('MIDI Guide').check();
  await page.getByRole('button', { name: 'Start', exact: true }).click();
  await expect(page).toHaveURL(/#\/mine\/d[a-z0-9]+\/edit$/);
  await expect(page.getByRole('heading', { level: 2, name: 'Edit Acme Box Two' })).toBeVisible();

  await page.getByLabel('Parameter name, row 1').fill('Filter cutoff');
  // Leaving with unsaved changes asks first, inline, and keeps the editor's address.
  const editUrl = page.url();
  await page.getByRole('navigation', { name: 'Profiles pages' }).getByRole('link', { name: 'My devices' }).click();
  // A state card under the editor's h2: a region named by its h3 heading, which takes focus.
  const unsaved = page.getByRole('region', { name: 'Unsaved changes' });
  await expect(unsaved.getByRole('heading', { level: 3, name: 'Unsaved changes' })).toBeFocused();
  await expect(unsaved).toContainText('This device has changes that are not saved.');
  expect(page.url()).toBe(editUrl);
  await unsaved.getByRole('button', { name: 'Stay and keep editing' }).click();
  await expect(unsaved).toBeHidden();
  await expect(page.getByLabel('Parameter name, row 1')).toHaveValue('Filter cutoff');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  // What happened and needs nothing is the status bar's message (ui-conventions §3.7), not a line by the button.
  await expect(page.getByRole('contentinfo').getByRole('status')).toHaveText('Saved.');
  await expect(page.getByRole('main').getByText('Saved.', { exact: true })).toHaveCount(0);

  await page.getByRole('navigation', { name: 'Profiles pages' }).getByRole('link', { name: 'My devices' }).click();
  const mine = page.getByRole('table', { name: 'My devices' });
  const row = mine.getByRole('row').filter({ hasText: 'Acme Box Two' });
  await expect(row).toContainText('Imported from Box Two.csv');
  await row.getByRole('link', { name: 'Acme Box Two', exact: true }).click();
  await expect(page).toHaveURL(/#\/mine\/d[a-z0-9]+$/);
  await expect(page.getByRole('heading', { level: 2, name: 'Acme Box Two' })).toBeVisible();
  await expect(page.locator('.dhead')).toContainText('My device');
  // A My device page has the Sections panel, with the way back in it rather than in the main area.
  await expect(page.getByRole('complementary', { name: 'Sections' }).getByRole('link', { name: '← My devices' })).toBeVisible();
  await expect(page.getByRole('main').getByRole('link', { name: '← My devices' })).toHaveCount(0);
  const filter = page.locator('#sec-controls').getByRole('group', { name: 'Filter' });
  await expect(filter.getByRole('row').filter({ hasText: 'Filter cutoff' }).getByRole('cell').nth(1)).toHaveText('CC 74');
  await expect(page.locator('#sec-controls')).toContainText('Untested');

  const contribute = page.locator('#sec-contribute');
  const [csv] = await Promise.all([page.waitForEvent('download'), contribute.getByRole('button', { name: 'CC rows (.csv)' }).click()]);
  expect(csv.suggestedFilename()).toBe('Box Two.csv');
  await expect(page.getByRole('contentinfo').getByRole('status')).toHaveText('Saved Box Two.csv.');
  expect(readFileSync((await csv.path())!, 'utf8')).toBe(`${CSV_HEADER}\nAcme,Box Two,Filter,Filter cutoff,,74,,0,127,,,,,,,,,\nAcme,Box Two,Filter,Resonance,,71,,0,127,,,,,,,,,\n`);
  await expect(contribute.getByRole('button', { name: 'Note rows (.triggers.csv)' })).toBeDisabled();

  const [ext] = await Promise.all([page.waitForEvent('download'), contribute.getByRole('button', { name: 'Extension (.mtdevice)' }).click()]);
  expect(ext.suggestedFilename()).toBe('Box Two.mtdevice');
  const json = JSON.parse(readFileSync((await ext.path())!, 'utf8'));
  expect(json).toMatchObject({
    app: 'miditools',
    kind: 'device-extension',
    schemaVersion: 1,
    identity: { id: 'boxtwo', manufacturer: 'Acme', model: 'Box Two' },
    sources: [{ about: ['controls'], source: 'Imported from Box Two.csv', status: 'untested' }],
  });
  expect(json.created).toMatch(/^\d{4}-\d\d-\d\d/);
  expect(json.notes).toHaveLength(1);
  expect(JSON.parse(json.notes[0].replace(/^Attribution: /, ''))).toEqual([expect.objectContaining({ work: 'MIDI Guide', licence: 'CC BY-SA 4.0', source: 'version unknown' })]);
  await expect(contribute.getByLabel('Attribution')).toContainText('CC BY-SA 4.0');
  await expect(contribute.getByLabel('Attribution')).toContainText('Source: version unknown');
  await expect(contribute.getByRole('list', { name: 'What’s missing' })).toContainText('Identity: SysEx manufacturer id');

  await page.getByRole('link', { name: '← My devices' }).click();
  const [all] = await Promise.all([page.waitForEvent('download'), exportAllMyDevices(page)]);
  expect(all.suggestedFilename()).toBe('My devices.zip');
  await expect(page.getByRole('contentinfo').getByRole('status')).toHaveText('Saved My devices.zip.');
  await expect(page.getByRole('main').getByText('Saved My devices.zip.', { exact: true })).toHaveCount(0);
  const zip = readFileSync((await all.path())!);
  await row.getByRole('button', { name: 'Delete Acme Box Two' }).click();
  await row.getByRole('group', { name: 'Confirm delete' }).getByRole('button', { name: 'Delete Acme Box Two' }).click();
  await expect(page.getByRole('heading', { name: 'No devices of your own yet' })).toBeVisible();
  await expect(page.getByRole('heading', { level: 2, name: 'My devices' })).toBeFocused();
  await expect(page.getByRole('contentinfo').getByRole('status')).toHaveText('Deleted Acme Box Two.');

  // The ZIP restores the device as it was.
  await page.getByLabel('Start from').selectOption({ label: 'Exported files (.zip, or a .mtdevice with its CSVs)' });
  await page.getByLabel('Exported files').setInputFiles({ name: 'My devices.zip', mimeType: 'application/zip', buffer: zip });
  // Records restore with their own credits: the import's questions don't apply.
  await expect(page.getByText('These files hold saved devices: they are restored as they were, with their own credits.')).toBeVisible();
  await expect(page.getByRole('group', { name: 'Where do the CC and note rows come from?' })).toBeHidden();
  await page.getByRole('button', { name: 'Start', exact: true }).click();
  await expect(page.getByRole('contentinfo').getByRole('status')).toHaveText('1 of 1 device restored.');
  await expect(row).toContainText('Imported from Box Two.csv');
  await row.getByRole('link', { name: 'Acme Box Two', exact: true }).click();
  await expect(page.locator('#sec-controls').getByRole('group', { name: 'Filter' }).getByRole('row').filter({ hasText: 'Filter cutoff' })).toBeVisible();
  await expect(page.locator('#sec-contribute').getByLabel('Attribution')).toContainText('Imported into My devices on 20');
  await expect(page.locator('#sec-contribute').getByLabel('Attribution')).toContainText('; changed in My devices on 20');
  await page.getByRole('link', { name: '← My devices' }).click();
  await row.getByRole('button', { name: 'Delete Acme Box Two' }).click();
  await row.getByRole('group', { name: 'Confirm delete' }).getByRole('button', { name: 'Delete Acme Box Two' }).click();
  await expect(page.getByRole('heading', { name: 'No devices of your own yet' })).toBeVisible();
  expect(errors).toEqual([]);
});

test('My devices: a file that is not MIDI Guide CSV shows what is wrong and saves nothing', async ({ page }) => {
  await page.goto('/profiles/#/mine');
  await page.getByLabel('MIDI Guide CSV files').setInputFiles({ name: 'notes.csv', mimeType: 'text/csv', buffer: Buffer.from('name,cc\nCutoff,74\n') });
  await page.getByRole('button', { name: 'Start', exact: true }).click();
  const alert = page.getByRole('alert').filter({ hasText: 'These files can’t be imported' });
  await expect(alert).toContainText('notes.csv: Not a MIDI Guide CC CSV');
  await expect(page.getByRole('heading', { name: 'No devices of your own yet' })).toBeVisible();
});

/** Export, then All my devices (.zip), in the My devices tool bar (ui-conventions §8.7 #8). */
async function exportAllMyDevices(page: Page): Promise<void> {
  await page.locator('.mt-shell-toolbar').getByRole('button', { name: 'Export' }).click();
  await page.getByRole('menu', { name: 'Export' }).getByRole('menuitem', { name: 'All my devices (.zip)' }).click();
}

type ExportItems = { miditools: { exportMenu: { test: { items(): { label: string; disabled: boolean; why: string | null; note: string | null }[] } } } };

test('My devices tool bar: Export alone; All my devices says why it is disabled, then saves My devices.zip', async ({ page }) => {
  const toolbar = page.locator('.mt-shell-toolbar');
  // All devices and device pages have no tool bar (ui-conventions §2.3, §8.7 #8).
  await page.goto('/profiles/');
  await expect(page.getByRole('table', { name: 'Devices' })).toBeVisible();
  await expect(toolbar).toBeHidden();
  await page.getByRole('link', { name: 'Roland TB-3', exact: true }).click();
  await expect(page.getByRole('complementary', { name: 'Sections' })).toBeVisible();
  await expect(toolbar).toBeHidden();

  await page.getByRole('navigation', { name: 'Profiles pages' }).getByRole('link', { name: 'My devices' }).click();
  await expect(page.getByRole('heading', { name: 'No devices of your own yet' })).toBeVisible();
  await expect(toolbar).toBeVisible();
  await expect(toolbar.getByRole('button')).toHaveText(['Export']);
  await expect(page.getByRole('button', { name: 'Export all (.zip)' })).toHaveCount(0);
  expect(await page.evaluate(() => (window as unknown as ExportItems).miditools.exportMenu.test.items())).toEqual([
    { label: 'All my devices (.zip)', disabled: true, why: 'No devices of your own yet: start one below.', note: null },
  ]);
  await toolbar.getByRole('button', { name: 'Export' }).click();
  const item = page.getByRole('menu', { name: 'Export' }).getByRole('menuitem', { name: 'All my devices (.zip)' });
  await expect(item).toHaveAttribute('aria-disabled', 'true');
  await expect(item).toHaveAttribute('title', 'No devices of your own yet: start one below.');
  await page.keyboard.press('Escape');

  await page.getByLabel('Start from').selectOption({ label: 'A MIDI Guide CSV file' });
  await page.getByLabel('MIDI Guide CSV files').setInputFiles({ name: 'Box Two.csv', mimeType: 'text/csv', buffer: Buffer.from(BOX_CSV) });
  await page.getByRole('group', { name: 'Where do the CC and note rows come from?' }).getByLabel('My own data').check();
  await page.getByRole('button', { name: 'Start', exact: true }).click();
  await expect(page).toHaveURL(/#\/mine\/.+\/edit$/);
  // The editor is not the My devices page: no tool bar.
  await expect(toolbar).toBeHidden();
  await page.goto('/profiles/#/mine');
  await expect(page.getByRole('table', { name: 'My devices' }).locator('tbody tr')).toHaveCount(1);
  const [all] = await Promise.all([page.waitForEvent('download'), exportAllMyDevices(page)]);
  expect(all.suggestedFilename()).toBe('My devices.zip');
  await expect(page.getByRole('contentinfo').getByRole('status')).toHaveText('Saved My devices.zip.');
  await expect(toolbar.getByRole('button', { name: 'Export' })).toBeFocused();
});

test('My devices with browser storage refused: the designed state, and no tool bar', async ({ page }) => {
  // A private window or blocked site data: opening the browser's database fails.
  await page.addInitScript(() => {
    IDBFactory.prototype.open = () => {
      throw new DOMException('The operation is insecure.', 'SecurityError');
    };
  });
  await page.goto('/profiles/#/mine');
  await expect(page.getByRole('heading', { name: 'Browser storage is not available' })).toBeVisible();
  const card = page.getByRole('region', { name: 'Browser storage is not available' });
  await expect(card.getByRole('button', { name: 'Try again' })).toBeVisible();
  await expect(card.getByRole('link', { name: 'All devices', exact: true })).toHaveAttribute('href', '#/');
  await expect(page.locator('.mt-shell-toolbar')).toBeHidden();
  expect(await page.evaluate(() => (window as unknown as ExportItems).miditools.exportMenu.test.items())).toEqual([]);
});

test('keys: / focuses Search, Esc clears it, a second Esc leaves it; / types normally inside a field', async ({ page }) => {
  await page.goto('/profiles/');
  const devices = page.getByRole('table', { name: 'Devices' });
  await expect(devices.getByRole('link', { name: 'General MIDI Level 1' })).toBeVisible();
  const search = page.getByLabel('Search');
  await expect(search).toHaveAttribute('aria-keyshortcuts', '/');
  await expect(search).toHaveAttribute('title', 'Search (/)');

  await page.locator('body').focus();
  await page.keyboard.press('/');
  await expect(search).toBeFocused();
  // The key focuses the field; it isn't typed into it.
  await expect(search).toHaveValue('');

  await page.keyboard.type('tr-8s');
  await expect(page.getByText('1 of 13 devices')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(search).toHaveValue('');
  await expect(search).toBeFocused();
  await expect(page.getByText('13 of 13 devices')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(search).not.toBeFocused();

  // Typing "/" in a field is text, not the shortcut.
  await search.focus();
  await page.keyboard.type('a/b');
  await expect(search).toHaveValue('a/b');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await expect(search).not.toBeFocused();

  // With a modifier the key is not the shortcut.
  await page.keyboard.press('Control+/');
  await expect(search).not.toBeFocused();

  // A checkbox is not a text field: "/" on a Known filter still goes to Search, and leaves the box as it was.
  const box = page.getByRole('checkbox').first();
  await box.focus();
  await page.keyboard.press('/');
  await expect(search).toBeFocused();
  await expect(box).not.toBeChecked();
});

test('? opens the key overlay: the shared Esc and the shell keys under Everywhere, / under Profiles; ? closes it again', async ({ page }) => {
  type Row = { column: string; keys: string[]; action: string };
  type Hook = { miditools: { keys: { test: { rows(): Row[]; isOpen(): boolean; hasStart(): boolean } } } };
  await page.goto('/profiles/');
  await expect(page.getByRole('table', { name: 'Devices' }).getByRole('link', { name: 'General MIDI Level 1' })).toBeVisible();
  await page.locator('body').focus();
  await page.keyboard.press('?');
  const overlay = page.getByRole('dialog', { name: 'Keys' });
  await expect(overlay).toBeVisible();
  const rows = await page.evaluate(() => (window as unknown as Hook).miditools.keys.test.rows());
  expect(rows).toEqual([
    { column: 'Everywhere', keys: ['Esc'], action: 'Close the open popover' },
    { column: 'Everywhere', keys: ['?'], action: 'Show these keys' },
    { column: 'Everywhere', keys: ['['], action: 'Hide / show the left panel' },
    { column: 'Profiles', keys: ['/'], action: 'Search' },
  ]);
  // Profiles has no start card: the list is the start.
  expect(await page.evaluate(() => (window as unknown as Hook).miditools.keys.test.hasStart())).toBe(false);
  await page.keyboard.press('?');
  await expect(overlay).toBeHidden();
  // The app bar's ? button opens the same overlay.
  await page.getByRole('button', { name: 'Keys and help' }).click();
  await expect(overlay).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(overlay).toBeHidden();

  // On a device page Esc is the shared line, never Search's.
  await page.goto('/profiles/#/device/tb3');
  await expect(page.getByRole('complementary', { name: 'Sections' })).toBeVisible();
  await page.getByRole('button', { name: 'Keys and help' }).click();
  await expect(overlay).toBeVisible();
  const deviceRows = await page.evaluate(() => (window as unknown as Hook).miditools.keys.test.rows());
  expect(deviceRows.filter((r) => r.keys.includes('Esc'))).toEqual([{ column: 'Everywhere', keys: ['Esc'], action: 'Close the open popover' }]);
  await expect(overlay).toContainText('Close the open popover');
  await expect(overlay).not.toContainText('Clear the search');
});

test('the ? overlay lists / Search only where Search is: on All devices, not on a device page', async ({ page }) => {
  type Row = { column: string; keys: string[]; action: string };
  type Hook = { miditools: { keys: { test: { rows(): Row[] } } } };
  const rows = () => page.evaluate(() => (window as unknown as Hook).miditools.keys.test.rows());
  const overlay = page.getByRole('dialog', { name: 'Keys' });

  await page.goto('/profiles/#/device/tb3');
  await expect(page.getByRole('complementary', { name: 'Sections' })).toBeVisible();
  await page.getByRole('button', { name: 'Keys and help' }).click();
  await expect(overlay).toBeVisible();
  // Only Profiles' own rows are asserted: the shared rows' words are Core's.
  expect((await rows()).filter((r) => r.column === 'Profiles')).toEqual([]);
  await expect(overlay).not.toContainText('Search');
  await page.keyboard.press('Escape');
  await expect(overlay).toBeHidden();

  await page.getByRole('navigation', { name: 'Profiles pages' }).getByRole('link', { name: 'All devices' }).click();
  await expect(page.getByRole('searchbox', { name: 'Search' })).toBeVisible();
  await page.getByRole('button', { name: 'Keys and help' }).click();
  await expect(overlay).toBeVisible();
  expect(await rows()).toContainEqual({ column: 'Profiles', keys: ['/'], action: 'Search' });
  await expect(overlay).toContainText('Search');
});

test('the shared base look: a weak status is the shared chip, a strong one the shared badge, Start the primary button, Send a plain button', async ({ page }) => {
  // Expected values by hand from packages/ui/src/tokens.css and base.css: --frame-2 #2a2d31, --line #383c42, --text #e6e7e9,
  // --s1 4px, --font-num; .chip 20px high on --frame-2 without a border; .badge in --font-num with a 1px --line border and
  // padding 0 --s1; .btn --control-h (28px) high with a --line border; .btn.primary border --text and weight 600.
  await page.goto('/profiles/');
  const devices = page.getByRole('table', { name: 'Devices' });
  const chip = (name: string) => devices.getByRole('row').filter({ has: page.getByRole('link', { name, exact: true }) }).locator('td.stat .status');
  const weak = chip('Roland TR-8S');
  await expect(weak).toHaveText('Community data, not checked');
  await expect(weak).toHaveCSS('background-color', 'rgb(42, 45, 49)');
  await expect(weak).toHaveCSS('border-top-style', 'none');
  await expect(weak).toHaveCSS('height', '20px');
  await expect(weak).toHaveCSS('color', 'rgb(230, 231, 233)');
  const strong = chip('General MIDI Level 1');
  await expect(strong).toHaveText('From documentation');
  await expect(strong).toHaveCSS('border-top-style', 'solid');
  await expect(strong).toHaveCSS('border-top-width', '1px');
  await expect(strong).toHaveCSS('border-top-color', 'rgb(56, 60, 66)');
  await expect(strong).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await expect(strong).toHaveCSS('padding-left', '4px');
  await expect(strong).toHaveCSS('font-family', 'ui-monospace, "Cascadia Mono", "SF Mono", Menlo, Consolas, monospace');

  // A request to the device stores nothing on it: a plain button, no accent.
  await page.goto('/profiles/#/device/tb3');
  const send = page.locator('#sbx-send');
  await expect(send).toHaveText('Send');
  await expect(send).toHaveCSS('border-top-color', 'rgb(56, 60, 66)');
  await expect(send).toHaveCSS('height', '28px');
  // A CC slider's value is --data (#4ea1ff), not --accent: sending a CC stores nothing on the device.
  await pickOutput(page, 'TB-3, silent (simulated)');
  const cutoff = page.locator('#sec-controls').getByRole('group', { name: 'Filter', exact: true }).getByRole('slider', { name: 'Cutoff value', exact: true });
  await expect(cutoff).toHaveCSS('accent-color', 'rgb(78, 161, 255)');

  await page.getByRole('navigation', { name: 'Profiles pages' }).getByRole('link', { name: 'My devices' }).click();
  const start = page.getByRole('button', { name: 'Start', exact: true });
  await expect(start).toHaveCSS('font-weight', '600');
  await expect(start).toHaveCSS('border-top-color', 'rgb(230, 231, 233)');
  await expect(start).toHaveCSS('height', '28px');
});

type WithShell = { miditools: { shell: { test: { status(): { text: string; error: boolean }; collapsed(side: 'left' | 'right'): boolean; tab(): string | null } } } };
/** Presses a key through the key registry's test hook, on the body; the id of the key that ran, or null. */
const pressKey = (page: Page, chord: string) =>
  page.evaluate((c) => (window as unknown as { miditools: { keys: { test: { press(c: string, t?: EventTarget): string | null } } } }).miditools.keys.test.press(c, document.body), chord);
const shellStatus = (page: Page) => page.evaluate(() => (window as unknown as WithShell).miditools.shell.test.status());

test('every page has one h1, the app bar’s tool name; the page’s own heading is h2', async ({ page }) => {
  const onlyH1 = async (heading: string | RegExp) => {
    await expect(page.getByRole('main').getByRole('heading', { level: 2, name: heading })).toBeAttached();
    await expect(page.locator('h1')).toHaveCount(1);
    // The caret is aria-hidden: the heading's name is the tool's.
    await expect(page.getByRole('heading', { level: 1 })).toHaveAccessibleName('Profiles');
  };
  await page.goto('/profiles/');
  await expect(page.getByRole('table', { name: 'Devices' })).toBeVisible();
  await onlyH1('Devices');
  await page.getByRole('link', { name: 'Roland TB-3', exact: true }).click();
  await onlyH1('Roland TB-3');
  await page.getByRole('button', { name: 'Change it in My devices' }).click();
  await expect(page).toHaveURL(/#\/mine\/d[a-z0-9]+\/edit$/);
  await onlyH1(/^Edit /);
  await page.goto('/profiles/#/mine');
  await onlyH1('My devices');
  await page.goto('/profiles/#/device/nosuchdevice');
  await onlyH1('No device with this id');
  await page.route('**/data/profiles/*/index.json', (r) => r.fulfill({ status: 500, body: '' }));
  await page.goto('/profiles/');
  await onlyH1('Could not load the device list');
});

test('the shared app shell: views, the Filters and Sections panel, and the status bar on each page', async ({ page }) => {
  const status = page.getByRole('contentinfo');
  const views = page.getByRole('navigation', { name: 'Profiles pages' });
  await page.goto('/profiles/');
  await expect(views.getByRole('link')).toHaveText(['All devices', 'My devices']);
  await expect(views.getByRole('link', { name: 'All devices' })).toHaveAttribute('aria-current', 'page');
  await expect(status).toContainText('13 of 13 devices');
  // The repository's release version (package.json), the profile data version.
  await expect(status).toContainText('Profile data 0.2.0');
  expect(await pressKey(page, '/')).toBe('search');
  await page.getByLabel('Search').blur();
  // The list has one key of its own (/), so the hints are `? keys` alone (ui-conventions §2.6).
  const hints = page.locator('#status .mt-shell-key');
  await expect(hints).toHaveText(['? keys']);

  // [ hides the Filters panel; / opens it again to focus Search.
  const filters = page.getByRole('complementary', { name: 'Filters' });
  await page.locator('body').focus();
  await page.keyboard.press('[');
  await expect(filters.getByRole('searchbox', { name: 'Search' })).toBeHidden();
  expect(await page.evaluate(() => (window as unknown as WithShell).miditools.shell.test.collapsed('left'))).toBe(true);
  await page.keyboard.press('/');
  await expect(filters.getByRole('searchbox', { name: 'Search' })).toBeFocused();
  expect(await page.evaluate(() => (window as unknown as WithShell).miditools.shell.test.collapsed('left'))).toBe(false);

  await page.getByRole('link', { name: 'Roland TB-3', exact: true }).click();
  await expect(page.getByRole('complementary', { name: 'Sections' })).toBeVisible();
  // A device page is below the views: neither is current.
  await expect(views.locator('[aria-current]')).toHaveCount(0);
  await expect(status).toContainText('Roland TB-3');
  await expect(hints).toHaveText(['? keys']);
  // / is the list's alone: on a device page no key runs.
  expect(await pressKey(page, '/')).toBeNull();

  await views.getByRole('link', { name: 'My devices' }).click();
  await expect(views.getByRole('link', { name: 'My devices' })).toHaveAttribute('aria-current', 'page');
  await expect(status).toContainText('0 devices of your own');
  // Its left panel would hold only the way back, so it has none (PM ruling in #149).
  await expect(page.getByRole('complementary')).toHaveCount(0);
  await expect(hints).toHaveText(['? keys']);

  await page.goto('/profiles/#/device/nosuchdevice');
  await expect(status).toContainText('Unknown device');
  expect(await shellStatus(page)).toEqual({ text: '', error: false });

  await page.route('**/data/profiles/*/index.json', (r) => r.fulfill({ status: 500, body: '' }));
  await page.goto('/profiles/');
  await expect(page.getByRole('heading', { name: 'Could not load the device list' })).toBeVisible();
  expect(await shellStatus(page)).toEqual({ text: 'Error: Could not load the device list', error: true });
  await page.unroute('**/data/profiles/*/index.json');
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByRole('table', { name: 'Devices' })).toBeVisible();
  expect(await shellStatus(page)).toEqual({ text: '', error: false });
});

test('below 1100px the panel is a tab; a section link shows the device page again', async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 800 });
  await page.goto('/profiles/#/device/tb3');
  await expect(page.getByRole('heading', { level: 2, name: 'Roland TB-3' })).toBeVisible();
  const tab = () => page.evaluate(() => (window as unknown as WithShell).miditools.shell.test.tab());
  expect(await tab()).toBe('main');
  await page.getByRole('tab', { name: 'Sections' }).click();
  expect(await tab()).toBe('left');
  await page.getByRole('complementary', { name: 'Sections' }).getByRole('button', { name: 'Sources' }).click();
  expect(await tab()).toBe('main');
  await expect(page.getByRole('heading', { level: 3, name: 'Sources', exact: true })).toBeFocused();
});

test('the skip link jumps to the main area and keeps the page and its address', async ({ page }) => {
  await page.goto('/profiles/#/device/tb3');
  const heading = page.getByRole('heading', { level: 2, name: 'Roland TB-3' });
  await expect(heading).toBeVisible();
  // The page focuses its main area on load, so Tab would start after it: focus the skip link as the first Tab from the top does.
  const skip = page.getByRole('link', { name: 'Skip to Profiles' });
  await skip.focus();
  await expect(skip).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('main')).toBeFocused();
  await expect(heading).toBeVisible();
  expect(new URL(page.url()).hash).toBe('#/device/tb3');
  await expect(page.getByRole('table', { name: 'Devices' })).toHaveCount(0);
});

// PM ruling in #149: a page whose left panel would hold only a back link has no left panel; the link is at the top of
// the main area. The list and a device page keep theirs.
test('My devices, the editor and the state pages have no left panel; their back link opens the main area', async ({ page }) => {
  const side = page.getByRole('complementary');
  const main = page.getByRole('main');
  await page.goto('/profiles/#/mine');
  await expect(page.getByRole('heading', { level: 2, name: 'My devices' })).toBeVisible();
  await expect(side).toHaveCount(0);
  await expect(main.getByRole('link', { name: '← All devices' })).toBeVisible();
  // No panel, so the overlay lists no [ key either.
  type Hook = { miditools: { keys: { test: { rows(): { keys: string[] }[] } } } };
  await page.locator('body').focus();
  await page.keyboard.press('?');
  await expect(page.getByRole('dialog', { name: 'Keys' })).toBeVisible();
  const keys = (await page.evaluate(() => (window as unknown as Hook).miditools.keys.test.rows())).flatMap((r) => r.keys);
  expect(keys).toContain('?');
  expect(keys).not.toContain('[');
  await page.keyboard.press('?');

  await page.goto('/profiles/#/mine/nosuchkey/edit');
  await expect(page.getByRole('heading', { name: 'No device of yours with this key' })).toBeVisible();
  await expect(side).toHaveCount(0);
  await expect(main.getByRole('link', { name: '← My devices' })).toBeVisible();

  await page.goto('/profiles/#/device/nosuchdevice');
  await expect(page.getByRole('heading', { name: 'No device with this id' })).toBeVisible();
  await expect(side).toHaveCount(0);
  await main.getByRole('link', { name: '← All devices' }).click();
  await expect(page.getByRole('complementary', { name: 'Filters' }).getByRole('searchbox', { name: 'Search' })).toBeVisible();

  await page.getByRole('link', { name: 'Roland TB-3', exact: true }).click();
  const sections = page.getByRole('complementary', { name: 'Sections' });
  await expect(sections.getByRole('link', { name: '← All devices' })).toBeVisible();
  await expect(main.getByRole('link', { name: '← All devices' })).toHaveCount(0);

  // A device that fails to load: its error card has no Sections beside it, and Try again brings them back.
  await page.route('**/data/profiles/*/tb3.json', (r) => r.fulfill({ status: 500, body: '' }));
  // A reload, as the page is already on this address and has the profile in memory.
  await page.reload();
  await expect(main.getByRole('button', { name: 'Try again' })).toBeVisible();
  await expect(side).toHaveCount(0);
  await expect(main.getByRole('link', { name: '← All devices' })).toBeVisible();
  await page.unroute('**/data/profiles/*/tb3.json');
  await main.getByRole('button', { name: 'Try again' }).click();
  await expect(sections.getByRole('link', { name: '← All devices' })).toBeVisible();
  await expect(main.getByRole('link', { name: '← All devices' })).toHaveCount(0);

  // Below 1100px a page with no left panel has no tab for one.
  await page.setViewportSize({ width: 900, height: 800 });
  await page.goto('/profiles/#/mine');
  await expect(page.getByRole('heading', { level: 2, name: 'My devices' })).toBeVisible();
  await expect(page.getByRole('tab')).toHaveCount(0);
  await expect(main.getByRole('link', { name: '← All devices' })).toBeVisible();
});
