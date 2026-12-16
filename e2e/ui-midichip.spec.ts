import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import { build, type Plugin, type Rolldown } from 'vite';

// The real chip inside the real shell, bundled and mounted with page.setContent: no server. Expected looks are
// DESIGN.md's, written by hand: --data #4ea1ff = rgb(78, 161, 255); --frame-1 #1f2124 = rgb(31, 33, 36); --frame-2
// #2a2d31 = rgb(42, 45, 49); --line #383c42 = rgb(56, 60, 66); --text-dim #9aa0a8 = rgb(154, 160, 168); --r 3px;
// chip 20px high; popover at most 360px wide.
const src = (p: string) => fileURLToPath(new URL(`../packages/ui/src/${p}`, import.meta.url)).replace(/\\/g, '/');

// Vite resolves a lib entry to a path first, so the virtual entry is matched by its last segment.
const ENTRY = 'mt-midichip-entry.js';
const entry: Plugin = {
  name: 'midichip-entry',
  resolveId: (id) => (id.endsWith(ENTRY) ? `\0${ENTRY}` : null),
  load: (id) =>
    id === `\0${ENTRY}`
      ? `export { mountAppShell } from '${src('shell.ts')}';
         export { midiChip } from '${src('midichip.ts')}';
         export { FakeMidiHub } from '${src('midichip-fake.ts')}';`
      : null,
};

let script: string | null = null;
async function bundle(): Promise<string> {
  if (script) return script;
  const out = await build({
    configFile: false,
    logLevel: 'silent',
    plugins: [entry],
    build: { write: false, minify: false, lib: { entry: ENTRY, formats: ['iife'], name: 'MtChip', fileName: 'chip' } },
  });
  const outputs = (Array.isArray(out) ? out : [out]) as Rolldown.RolldownOutput[];
  const chunk = outputs.flatMap((o) => o.output).find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('midichip bundle produced no script');
  return (script = chunk.code);
}

type Hub = { device(name: string, d: 'input' | 'output'): unknown; grant(): void };
type Chip = { test: { pick(name: string): void; chipText(): string; useMidi(): Promise<string> } };
type Bundled = {
  MtChip: {
    mountAppShell: (host: HTMLElement, opts: object) => { midi: HTMLElement };
    midiChip: (slot: HTMLElement, hub: Hub, opts: object) => Chip;
    FakeMidiHub: new (opts?: object) => Hub;
  };
};

async function mount(page: Page) {
  await page.setViewportSize({ width: 1280, height: 680 });
  const css = ['tokens.css', 'base.css', 'shell.css', 'midichip.css'].map((f) => readFileSync(fileURLToPath(new URL(`../packages/ui/src/${f}`, import.meta.url)), 'utf8')).join('\n');
  await page.setContent(`<!doctype html><html><head><style>${css}</style></head><body><div id="host"></div></body></html>`);
  await page.addScriptTag({ content: await bundle() });
  await page.evaluate(() => {
    const { mountAppShell, midiChip, FakeMidiHub } = (window as unknown as Bundled).MtChip;
    const shell = mountAppShell(document.getElementById('host')!, { tool: 'score', main: { name: 'Score' }, toolbar: true, midi: true, help: () => {} });
    const hub = new FakeMidiHub();
    hub.device('MicroFreak', 'input');
    const chip = midiChip(shell.midi, hub, { inputs: 'one', worksWithoutMidi: 'The demo sequencer and MIDI files work here.' });
    Object.assign(window, { hub, chip });
  });
}

const chip = (page: Page) => page.getByRole('button', { name: /^MIDI: / });
const dialog = (page: Page) => page.getByRole('dialog', { name: 'MIDI devices' });

test.describe('ui MIDI chip', () => {
  test('the chip is a 20px --frame-2 chip in the app bar; connected, its dot is --data', async ({ page }) => {
    await mount(page);
    const c = chip(page);
    await expect(c).toHaveText('No MIDI device▾');
    expect(await page.locator('.mt-shell-appbar .mt-midi-chip').count()).toBe(1);
    const look = await c.evaluate((el) => {
      const s = getComputedStyle(el);
      return { height: el.getBoundingClientRect().height, bg: s.backgroundColor, radius: s.borderTopLeftRadius };
    });
    expect(look).toEqual({ height: 20, bg: 'rgb(42, 45, 49)', radius: '3px' });
    expect(await page.locator('.mt-midi-dot').isVisible()).toBe(false);

    await page.evaluate(async () => {
      const w = window as unknown as { hub: Hub; chip: Chip };
      const asked = w.chip.test.useMidi();
      w.hub.grant();
      await asked;
      w.chip.test.pick('MicroFreak');
    });
    await expect(c).toHaveAccessibleName('MIDI: MicroFreak');
    const dot = page.locator('.mt-midi-dot');
    await expect(dot).toBeVisible();
    expect(await dot.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe('rgb(78, 161, 255)');
  });

  test('the popover: --frame-1, 1px --line border, --r, at most 360px wide, inside the window', async ({ page }) => {
    await mount(page);
    await chip(page).click();
    const d = dialog(page);
    await expect(d).toBeVisible();
    await expect(d.getByRole('heading', { name: 'Connect your devices' })).toBeVisible();
    await expect(d.getByRole('button', { name: 'Use MIDI devices' })).toBeVisible();
    const look = await d.evaluate((el) => {
      const s = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      return {
        bg: s.backgroundColor, border: `${s.borderTopWidth} ${s.borderTopStyle} ${s.borderTopColor}`, radius: s.borderTopLeftRadius,
        maxWidth: s.maxWidth, width: r.width, left: r.left, right: r.right,
      };
    });
    expect(look.bg).toBe('rgb(31, 33, 36)');
    expect(look.border).toBe('1px solid rgb(56, 60, 66)');
    expect(look.radius).toBe('3px');
    expect(look.maxWidth).toBe('360px');
    // The lines are longer than 360px, so it is exactly as wide as it may be.
    expect(look.width).toBe(360);
    expect(look.left).toBeGreaterThanOrEqual(0);
    expect(look.right).toBeLessThanOrEqual(1280);
  });

  test('keyboard: Enter and Space open it, Escape closes it and focus is back on the chip', async ({ page }) => {
    await mount(page);
    const c = chip(page);
    await c.focus();
    await page.keyboard.press('Enter');
    await expect(dialog(page)).toBeVisible();
    await expect(c).toHaveAttribute('aria-expanded', 'true');
    await expect(dialog(page)).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(dialog(page).getByRole('combobox', { name: 'Input' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(dialog(page)).toBeHidden();
    await expect(c).toBeFocused();
    await expect(c).toHaveAttribute('aria-expanded', 'false');

    await page.keyboard.press(' ');
    await expect(dialog(page)).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(c).toBeFocused();
  });

  test('hovering the chip shows a --text-dim border and keeps the --frame-2 background', async ({ page }) => {
    await mount(page);
    await chip(page).hover();
    const look = await chip(page).evaluate((el) => {
      const s = getComputedStyle(el);
      return { border: `${s.borderTopWidth} ${s.borderTopStyle} ${s.borderTopColor}`, bg: s.backgroundColor, height: el.getBoundingClientRect().height };
    });
    expect(look).toEqual({ border: '1px solid rgb(154, 160, 168)', bg: 'rgb(42, 45, 49)', height: 20 });
  });

  test('pressing Use MIDI devices by keyboard: Asking… keeps focus, the popover stays open', async ({ page }) => {
    await mount(page);
    await chip(page).click();
    const use = dialog(page).getByRole('button', { name: 'Use MIDI devices' });
    await use.focus();
    await page.keyboard.press('Enter');
    const asking = dialog(page).getByRole('button', { name: 'Asking…' });
    await expect(asking).toHaveAttribute('aria-disabled', 'true');
    // Let Chromium run its focus fix-up for elements that became unfocusable.
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    await expect(asking).toBeFocused();
    await expect(dialog(page)).toBeVisible();
  });

  test('a press outside closes it', async ({ page }) => {
    await mount(page);
    await chip(page).click();
    await expect(dialog(page)).toBeVisible();
    await page.mouse.click(640, 400);
    await expect(dialog(page)).toBeHidden();
  });
});
