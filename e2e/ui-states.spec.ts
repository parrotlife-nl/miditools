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
  MtStates: { stateCard: (c: object) => { el: HTMLElement }; showNotice: (slot: HTMLElement, n: object) => Bar };
  shell: Shell;
  bar: Bar | undefined;
};

async function mount(page: Page) {
  await page.setViewportSize({ width: 1280, height: 680 });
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

  test('the warn card has the accent border', async ({ page }) => {
    await mount(page);
    await page.evaluate(() => {
      const w = window as unknown as Win;
      w.shell.main.append(w.MtStates.stateCard({ heading: 'Web MIDI is not available in this browser', lines: ['Use Chrome.'], variant: 'warn' }).el);
    });
    expect(await style(page, '.mt-state', ['border-top-color'])).toEqual({ 'border-top-color': 'rgb(229, 72, 77)' });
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

  test('a long sentence stays on one line', async ({ page }) => {
    await mount(page);
    await page.evaluate(() => {
      const w = window as unknown as Win;
      w.MtStates.showNotice(w.shell.notice, { id: 'long', kind: 'problem', state: 'Clock lost.', text: 'Tempo is estimated from the notes until it comes back. '.repeat(10) });
    });
    expect((await box(page, '.mt-notice')).height).toBe(32);
    expect((await box(page, '#main')).height).toBe(532);
  });
});
