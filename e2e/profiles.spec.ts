import { expect, test } from '@playwright/test';

test('browse, search, open a device and read where its facts come from', async ({ page }) => {
  await page.goto('/profiles/');
  await expect(page).toHaveTitle('Profiles · Miditools');
  const devices = page.getByRole('table', { name: 'Devices' });
  await expect(devices.getByRole('link', { name: 'General MIDI Level 1' })).toBeVisible();

  await page.getByRole('searchbox', { name: 'Search' }).fill('tr8s');
  await expect(devices.getByRole('row')).toHaveCount(2); // header + TR-8S
  await devices.getByRole('link', { name: 'Roland TR-8S' }).click();
  await expect(page).toHaveURL(/\/profiles\/#\/device\/tr8s$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Roland TR-8S' })).toBeVisible();

  // A voice with its note.
  const voices = page.getByRole('table', { name: 'Voices' });
  const kick = voices.getByRole('row').filter({ has: page.getByRole('cell', { name: 'kick', exact: true }) });
  await expect(kick.getByRole('cell').nth(0)).toHaveText('Bass drum');
  await expect(kick.getByRole('cell').nth(2)).toHaveText('36 (C2)');

  // MIDI Guide has no sections for the TR-8S's CCs, so they sit under the voice that uses them.
  const controls = page.locator('#sec-controls');
  await expect(controls.getByText('MIDI Guide', { exact: true })).toBeVisible();
  await expect(controls.getByText('Community data, not checked').first()).toBeVisible();
  const bd = controls.getByRole('group', { name: 'Bass drum' });
  await expect(bd.getByRole('row').filter({ hasText: 'BD Tune' }).getByRole('cell').nth(1)).toHaveText('CC 20');

  // Sources, each with its verification status.
  const sources = page.getByRole('table', { name: 'Sources' });
  await expect(sources.getByRole('row').filter({ hasText: 'MIDAS, checked on the unit' })).toContainText('Checked on hardware');
  await expect(sources.getByRole('row').filter({ hasText: 'Librarian proposal' })).toContainText('Untested');
  // The TR-8S extension has no identity reply yet: the page says so instead of leaving it out.
  await expect(page.locator('#sec-identity')).toContainText('Not known');

  // Back to the list keeps the search.
  await page.getByRole('link', { name: '← All devices' }).click();
  await expect(page.getByRole('searchbox', { name: 'Search' })).toHaveValue('tr8s');
});

test('CCs are grouped under their MIDI Guide section', async ({ page }) => {
  await page.goto('/profiles/#/device/xd');
  await expect(page.getByRole('heading', { level: 1, name: 'KORG minilogue xd' })).toBeVisible();
  const eg = page.locator('#sec-controls').getByRole('group', { name: 'EG' });
  await expect(eg.getByRole('heading')).toHaveText('EG · section');
  await expect(eg.getByRole('row').filter({ hasText: 'EG attack' }).getByRole('cell').nth(1)).toHaveText('CC 20');
});

test('an unknown device id shows the designed state', async ({ page }) => {
  await page.goto('/profiles/#/device/nosuchdevice');
  await expect(page.getByRole('heading', { name: 'No device with this id' })).toBeVisible();
  await expect(page.getByText('nosuchdevice')).toBeVisible();
  await page.getByRole('link', { name: 'Open General MIDI' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'General MIDI Level 1' })).toBeVisible();
  await expect(page.locator('#sec-controls')).toContainText('General MIDI');
});

test('no search results and a failed device list have designed states', async ({ page }) => {
  await page.goto('/profiles/');
  await page.getByRole('searchbox', { name: 'Search' }).fill('zzzz');
  await expect(page.getByRole('heading', { name: 'No devices match' })).toBeVisible();
  await page.getByRole('button', { name: 'Clear search and filters' }).click();
  await expect(page.getByRole('table', { name: 'Devices' })).toBeVisible();

  await page.route('**/data/profiles/*/index.json', (r) => r.fulfill({ status: 500, body: '' }));
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Could not load the device list' })).toBeVisible();
  await page.unroute('**/data/profiles/*/index.json');
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByRole('table', { name: 'Devices' })).toBeVisible();
});

test('a broken escape in the device id still shows the unknown-device state', async ({ page }) => {
  await page.goto('/profiles/#/device/100%');
  await expect(page.getByRole('heading', { name: 'No device with this id' })).toBeVisible();
});
