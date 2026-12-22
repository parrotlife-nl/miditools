import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import { build, type Rolldown } from 'vite';

// The real shell, state card and notice bar, bundled and mounted with page.setContent: the spec needs no server.
// Expected values are DESIGN.md's, worked out by hand: --line #383c42 is rgb(56, 60, 66), --accent #e5484d is
// rgb(229, 72, 77), --data #4ea1ff is rgb(78, 161, 255). The frame at 1280 × 680: app bar 40 + tool bar 44 + notice 32
// + status 28 + four 1px borders = 148, leaving 532 for the main area; without the notice 115, leaving 565.
const src = (p: string) => fileURLToPath(new URL(`../packages/ui/src/${p}`, import.meta.url));

const scripts = new Map<string, string>();
async function bundle(file: string, name: string): Promise<string> {
  const known = scripts.get(file);
  if (known) return known;
  const out = await build({
    configFile: false,
    logLevel: 'silent',
    build: { write: false, minify: false, lib: { entry: src(file), formats: ['iife'], name, fileName: name } },
  });
  const outputs = (Array.isArray(out) ? out : [out]) as Rolldown.RolldownOutput[];
  const chunk = outputs.flatMap((o) => o.output).find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error(`${file} bundle produced no script`);
  scripts.set(file, chunk.code);
  return chunk.code;
}

// Importing the modules' types would pull their CSS imports into this Node-only project; checked at runtime instead.
type Shell = { notice: HTMLElement; main: HTMLElement };
type Bar = { show(n: object): void; clear(id?: string): void };
type Win = {
  MtShell: { mountAppShell: (host: HTMLElement, opts: object) => Shell };
  MtStates: {
    stateCard: (c: object) => { el: HTMLElement };
    showNotice: (slot: HTMLElement, n: object) => Bar;
    noWebMidiCard: (stillWorks: string) => object;
  };
  shell: Shell;
  bar: Bar | undefined;
};

async function mount(page: Page, height = 680) {
  await page.setViewportSize({ width: 1280, height });
  const css = ['tokens.css', 'base.css', 'shell.css', 'states.css'].map((f) => readFileSync(src(f), 'utf8')).join('\n');
  await page.setContent(`<!doctype html><html><head><style>${css}</style></head><body><div id="host"></div></body></html>`);
  await page.addScriptTag({ content: await bundle('shell.ts', 'MtShell') });
  await page.addScriptTag({ content: await bundle('states.ts', 'MtStates') });
  await page.evaluate(() => {
    const w = window as unknown as Win;
    w.shell = w.MtShell.mountAppShell(document.getElementById('host')!, { tool: 'timing', main: { name: 'Report' }, toolbar: true });
  });
}

const notice = (page: Page, kind: 'problem' | 'info') =>
  page.evaluate((kind) => {
    const w = window as unknown as Win;
    w.bar = w.MtStates.showNotice(w.shell.notice, { id: kind, kind, state: kind === 'problem' ? 'Clock lost.' : 'Layout restored.', text: 'One sentence.', actions: [{ label: 'Back to live', onClick: () => {} }] });
  }, kind);

const style = (page: Page, sel: string, props: string[]) =>
  page.locator(sel).first().evaluate((el, p) => {
    const cs = getComputedStyle(el);
    return Object.fromEntries(p.map((k) => [k, cs.getPropertyValue(k)]));
  }, props);

const box = async (page: Page, sel: string) => (await page.locator(sel).first().boundingBox())!;

test.describe('ui state card and notice bar', () => {
  test('the state card: 560px wide at most, centred in the main area, 1px --line border, 15px heading', async ({ page }) => {
    await mount(page);
    await page.evaluate(() => {
      const w = window as unknown as Win;
      const card = w.MtStates.stateCard({
        heading: 'No MIDI devices found',
        lines: ['Plug one in: the list updates by itself. Or try the demo.'],
        buttons: [{ label: 'Try the demo loopback', onClick: () => {} }, { label: 'Open a run…', onClick: () => {} }],
      });
      w.shell.main.append(card.el);
    });
    expect(await style(page, '.mt-state', ['max-width', 'border-top-width', 'border-top-style', 'border-top-color', 'border-top-left-radius', 'background-color'])).toEqual({
      'max-width': '560px', 'border-top-width': '1px', 'border-top-style': 'solid', 'border-top-color': 'rgb(56, 60, 66)', 'border-top-left-radius': '3px',
      'background-color': 'rgb(31, 33, 36)',
    });
    expect(await style(page, '.mt-state h2', ['font-size', 'font-weight'])).toEqual({ 'font-size': '15px', 'font-weight': '600' });
    // No panels: the main area is the full 1280px, so a 560px card starts at (1280 − 560) / 2 = 360.
    const card = await box(page, '.mt-state');
    expect(card.width).toBe(560);
    expect(card.x).toBe(360);
    await expect(page.getByRole('region', { name: 'No MIDI devices found' })).toBeVisible();
    const buttons = page.locator('.mt-state button');
    await expect(buttons).toHaveText(['Try the demo loopback', 'Open a run…']);
    expect(await style(page, '.mt-state button.primary', ['font-weight', 'border-top-color'])).toEqual({ 'font-weight': '600', 'border-top-color': 'rgb(230, 231, 233)' });
  });

  test('placement inline: among a page’s sections the card starts at the column’s left and the host is as high as the card', async ({ page }) => {
    await mount(page);
    await page.evaluate(() => {
      const w = window as unknown as Win;
      const section = document.createElement('div');
      section.id = 'page';
      section.style.padding = '0 24px';
      const title = document.createElement('h2');
      title.textContent = 'Round trip';
      title.id = 'test-name';
      const next = document.createElement('h3');
      next.textContent = 'Wiring';
      next.id = 'wiring';
      const card = w.MtStates.stateCard({ heading: 'Choose the ports first', lines: ['Pick an input and an output.'], level: 3, placement: 'inline' });
      section.append(title, card.el, next);
      w.shell.main.append(section);
    });
    const title = await box(page, '#test-name');
    const host = await box(page, '.mt-state-host');
    const card = await box(page, '.mt-state');
    const next = await box(page, '#wiring');
    // Left-aligned with the section's heading, at its 560px width (the column is 1280 − 48 wide).
    expect(card.x).toBe(title.x);
    expect(card.width).toBe(560);
    // No full-height host: the card's own height plus --s4 (16px) before the next section.
    expect(host.height).toBe(card.height + 16);
    expect(next.y).toBeGreaterThanOrEqual(host.y + host.height);
    expect(next.y).toBeLessThan(host.y + host.height + 40);
  });

  test('a start card: numbered steps, a link action that looks like a button, the underlined text link, a dim note', async ({ page }) => {
    await mount(page);
    await page.evaluate(() => {
      const w = window as unknown as Win;
      w.shell.main.append(w.MtStates.stateCard({
        heading: 'Back up what is stored in your devices.',
        steps: ['Press Open the demo synth.', 'Press Back up.', 'Open the backup to see its sounds.'],
        buttons: [{ label: 'Open the demo synth', onClick: () => {} }, { label: 'All devices', href: '/profiles/' }],
        link: { label: 'Use your own device', onClick: () => {} },
        note: 'You can also drop a .mid file anywhere on this page.',
        role: 'status',
      }).el);
    });
    const card = page.getByRole('region', { name: 'Back up what is stored in your devices.' });
    await expect(card.getByRole('listitem')).toHaveText(['Press Open the demo synth.', 'Press Back up.', 'Open the backup to see its sounds.']);
    expect(await style(page, '.mt-state-steps', ['list-style-type'])).toEqual({ 'list-style-type': 'decimal' });
    // A real link, so middle-click and Open in new tab work; with .btn's look: 28px high (--control-h), no underline.
    const link = card.getByRole('link', { name: 'All devices' });
    await expect(link).toHaveAttribute('href', '/profiles/');
    expect((await link.boundingBox())!.height).toBe(28);
    expect((await card.getByRole('button', { name: 'Open the demo synth' }).boundingBox())!.height).toBe(28);
    expect(await style(page, '.mt-state-actions a.btn', ['text-decoration-line', 'border-top-width'])).toEqual({ 'text-decoration-line': 'none', 'border-top-width': '1px' });
    // The text link: the card's --text #e6e7e9, underlined, no border or background, 12px (--s3) under the buttons.
    expect(await style(page, '.mt-state-link', ['color', 'text-decoration-line', 'border-top-width', 'background-color', 'font-size'])).toEqual({
      color: 'rgb(230, 231, 233)', 'text-decoration-line': 'underline', 'border-top-width': '0px', 'background-color': 'rgba(0, 0, 0, 0)', 'font-size': '13px',
    });
    const actions = await box(page, '.mt-state-actions');
    const textLink = await box(page, '.mt-state-link');
    expect(textLink.y).toBe(actions.y + actions.height + 12);
    // The note: --text-dim #9aa0a8, 13px body text.
    expect(await style(page, '.mt-state-note', ['color', 'font-size'])).toEqual({ color: 'rgb(154, 160, 168)', 'font-size': '13px' });
    // role 'status': a third status region, next to the notice slot and the status bar message.
    await expect(page.getByRole('status')).toHaveCount(3);
  });

  test('a card has one look: no variant, a 1px --line border even for a problem', async ({ page }) => {
    await mount(page);
    await page.evaluate(() => {
      const w = window as unknown as Win;
      w.shell.main.append(w.MtStates.stateCard(w.MtStates.noWebMidiCard('The demo works here.')).el);
    });
    expect(await page.locator('.mt-state').getAttribute('data-variant')).toBeNull();
    expect(await style(page, '.mt-state', ['border-top-width', 'border-top-color', 'border-left-color'])).toEqual({
      'border-top-width': '1px', 'border-top-color': 'rgb(56, 60, 66)', 'border-left-color': 'rgb(56, 60, 66)',
    });
  });

  test('the card is centred both ways in the main area', async ({ page }) => {
    await mount(page);
    await page.evaluate(() => {
      const w = window as unknown as Win;
      w.shell.main.append(w.MtStates.stateCard({ heading: 'No MIDI devices found', lines: ['Plug one in.'] }).el);
    });
    // Tool bar, no notice: the main area starts at 40 + 1 + 44 + 1 = 86 and is 565 high, so its centre is at
    // 86 + 565 / 2 = 368.5; across, 1280 / 2 = 640.
    const main = await box(page, '#main');
    expect([main.y, main.height]).toEqual([86, 565]);
    const card = await box(page, '.mt-state');
    expect(card.y + card.height / 2).toBeCloseTo(368.5, 1);
    expect(card.x + card.width / 2).toBeCloseTo(640, 1);
    expect(await page.locator('#main').evaluate((m) => m.scrollHeight <= m.clientHeight)).toBe(true);
  });

  test('a card taller than the main area starts at its top and the main area scrolls', async ({ page }) => {
    // 250 − 115 = 135px of main area, less than the card with its host's 32px padding above and below.
    await mount(page, 250);
    await page.evaluate(() => {
      const w = window as unknown as Win;
      w.shell.main.append(w.MtStates.stateCard({
        heading: 'Nothing came back',
        checks: ['Connect a cable from MIDI out to MIDI in.', 'Check that output and input are the two ends of that cable.', 'Then press Start again.'],
        buttons: [{ label: 'Start again', onClick: () => {} }],
      }).el);
    });
    const main = await box(page, '#main');
    expect([main.y, main.height]).toEqual([86, 135]);
    const card = await box(page, '.mt-state');
    expect(card.height).toBeGreaterThan(135 - 64);
    // The host's top padding is --s6, 32px.
    expect(card.y).toBe(86 + 32);
    expect(await page.locator('#main').evaluate((m) => m.scrollHeight > m.clientHeight)).toBe(true);
  });

  test('a problem notice is 32px high with a 3px --accent left border; Dismiss is a 22px small button', async ({ page }) => {
    await mount(page);
    await notice(page, 'problem');
    expect((await box(page, '.mt-notice')).height).toBe(32);
    expect(await style(page, '.mt-notice', ['border-left-width', 'border-left-style', 'border-left-color', 'background-color'])).toEqual({
      'border-left-width': '3px', 'border-left-style': 'solid', 'border-left-color': 'rgb(229, 72, 77)', 'background-color': 'rgb(31, 33, 36)',
    });
    expect(await style(page, '.mt-notice strong', ['font-weight'])).toEqual({ 'font-weight': '600' });
    const dismiss = page.locator('#notice').getByRole('button', { name: 'Dismiss' });
    expect((await dismiss.boundingBox())!.height).toBe(22);
    expect((await page.locator('#notice').getByRole('button', { name: 'Back to live' }).boundingBox())!.height).toBe(22);
    await expect(page.locator('#notice')).toContainText('Clock lost. One sentence.');
  });

  test('an info notice has a 3px --data left border', async ({ page }) => {
    await mount(page);
    await notice(page, 'info');
    expect((await box(page, '.mt-notice')).height).toBe(32);
    expect(await style(page, '.mt-notice', ['border-left-width', 'border-left-color'])).toEqual({ 'border-left-width': '3px', 'border-left-color': 'rgb(78, 161, 255)' });
  });

  test('at 1280 × 680 the main area is 532px with a notice and 565px once it is cleared or dismissed', async ({ page }) => {
    await mount(page);
    await notice(page, 'problem');
    expect((await box(page, '#main')).height).toBe(532);
    await page.evaluate(() => (window as unknown as Win).bar!.clear('problem'));
    expect((await box(page, '#main')).height).toBe(565);
    await notice(page, 'info');
    expect((await box(page, '#main')).height).toBe(532);
    await page.locator('#notice').getByRole('button', { name: 'Dismiss' }).click();
    expect((await box(page, '#main')).height).toBe(565);
    await expect(page.locator('.mt-notice')).toHaveCount(0);
  });

  test('a long sentence stays on one line, cut with an ellipsis', async ({ page }) => {
    await mount(page);
    await page.evaluate(() => {
      const w = window as unknown as Win;
      w.MtStates.showNotice(w.shell.notice, { id: 'long', kind: 'problem', state: 'Clock lost.', text: 'Tempo is estimated from the notes until it comes back. '.repeat(10) });
    });
    const text = page.locator('.mt-notice-text');
    expect(await style(page, '.mt-notice-text', ['white-space', 'text-overflow'])).toEqual({ 'white-space': 'nowrap', 'text-overflow': 'ellipsis' });
    const m = await text.evaluate((el) => ({ scroll: el.scrollWidth, client: el.clientWidth, height: el.getBoundingClientRect().height }));
    expect(m.scroll).toBeGreaterThan(m.client);
    expect(m.height).toBeLessThan(32);
    expect((await box(page, '.mt-notice')).height).toBe(32);
    expect((await box(page, '#main')).height).toBe(532);
  });

  test('the empty notice slot takes no space but stays rendered, so the live region is in the accessibility tree', async ({ page }) => {
    await mount(page);
    const slot = await style(page, '#notice', ['display', 'visibility', 'height', 'border-bottom-width']);
    expect(slot.display).not.toBe('none');
    expect(slot.visibility).toBe('visible');
    expect([slot.height, slot['border-bottom-width']]).toEqual(['0px', '0px']);
    expect((await box(page, '#main')).height).toBe(565);
    // Both live regions are in the accessibility tree: the notice slot and the status bar message.
    await expect(page.getByRole('status')).toHaveCount(2);
    await notice(page, 'problem');
    expect((await box(page, '#main')).height).toBe(532);
  });
});
