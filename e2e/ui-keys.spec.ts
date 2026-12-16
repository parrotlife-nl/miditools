import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import { build, type Plugin, type Rolldown } from 'vite';

// The real key registry and overlay inside the real shell, bundled and mounted with page.setContent: no server.
// Expected looks are DESIGN.md's, worked out by hand: --frame-1 #1f2124 = rgb(31, 33, 36); --line #383c42 =
// rgb(56, 60, 66); --r 3px; --fs-title 15px, weight 600; kbd in --font-num with 1px --line border and padding 0 --s1
// (4px). The overlay sits --s1 (4px) under the 40px app bar, --s2 (8px) from the right edge; its two columns are
// --panel-right (280px) with an --s6 (32px) gap, inside --s4 (16px) padding and a 1px border: 280 + 32 + 280 + 2 × 16
// + 2 = 626px wide.
const src = (p: string) => fileURLToPath(new URL(`../packages/ui/src/${p}`, import.meta.url)).replace(/\\/g, '/');

// Vite resolves a lib entry to a path first, so the virtual entry is matched by its last segment.
const ENTRY = 'mt-keys-entry.js';
const entry: Plugin = {
  name: 'keys-entry',
  resolveId: (id) => (id.endsWith(ENTRY) ? `\0${ENTRY}` : null),
  load: (id) =>
    id === `\0${ENTRY}`
      ? `export { mountAppShell } from '${src('shell.ts')}';
         export { registerKeys } from '${src('keys.ts')}';`
      : null,
};

let script: string | null = null;
async function bundle(): Promise<string> {
  if (script) return script;
  const out = await build({
    configFile: false,
    logLevel: 'silent',
    plugins: [entry],
    build: { write: false, minify: false, lib: { entry: ENTRY, formats: ['iife'], name: 'MtKeys', fileName: 'keys' } },
  });
  const outputs = (Array.isArray(out) ? out : [out]) as Rolldown.RolldownOutput[];
  const chunk = outputs.flatMap((o) => o.output).find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('keys bundle produced no script');
  return (script = chunk.code);
}

// Importing the package's types would pull its CSS imports into this Node-only project; checked at runtime instead.
type Bundled = {
  MtKeys: {
    mountAppShell: (host: HTMLElement, opts: object) => { toolbar: HTMLElement; main: HTMLElement };
    registerKeys: (opts: object) => { toggleOverlay(): void };
  };
};
type Win = { ran: string[] };

async function mount(page: Page) {
  await page.setViewportSize({ width: 1280, height: 680 });
  const css = ['tokens.css', 'base.css', 'shell.css', 'keys.css'].map((f) => readFileSync(src(f), 'utf8')).join('\n');
  await page.setContent(`<!doctype html><html><head><style>${css}</style></head><body><div id="host"></div></body></html>`);
  await page.addScriptTag({ content: await bundle() });
  await page.evaluate(() => {
    const { mountAppShell, registerKeys } = (window as unknown as Bundled).MtKeys;
    const ran: string[] = [];
    (window as unknown as Win).ran = ran;
    let keys: { toggleOverlay(): void } | null = null;
    const shell = mountAppShell(document.getElementById('host')!, {
      tool: 'score',
      main: { name: 'Score' },
      toolbar: true,
      left: { title: 'Voices', id: 'channels' },
      right: { title: 'Selection', id: 'inspector' },
      help: () => keys?.toggleOverlay(),
    });
    const record = Object.assign(document.createElement('button'), { className: 'btn', textContent: 'Record' });
    const title = Object.assign(document.createElement('input'), { type: 'text' });
    title.setAttribute('aria-label', 'Title');
    shell.toolbar.append(record);
    shell.main.append(title);
    keys = registerKeys({
      tool: 'score',
      shell,
      keys: [
        { id: 'play', shared: 'play', run: () => ran.push('play') },
        { id: 'record', shared: 'record', run: () => ran.push('record'), controls: [record] },
        { id: 'tie', key: 'T', label: 'Tie', run: () => ran.push('tie') },
      ],
      start: () => ran.push('start'),
    });
  });
}

test.describe('ui keys and shortcut overlay', () => {
  test('? opens the overlay with focus inside; Escape closes it and gives focus back', async ({ page }) => {
    await mount(page);
    const record = page.getByRole('button', { name: 'Record', exact: true });
    await expect(record).toHaveAttribute('title', 'Record (R)');
    await expect(record).toHaveAttribute('aria-keyshortcuts', 'R');
    await record.focus();
    await page.keyboard.press('?');
    const dialog = page.getByRole('dialog', { name: 'Keys' });
    await expect(dialog).toBeVisible();
    expect(await dialog.evaluate((d) => d.contains(document.activeElement))).toBe(true);
    await expect(dialog.getByRole('heading', { level: 3 })).toHaveText(['Everywhere', 'Score']);
    await page.keyboard.press('r');
    expect(await page.evaluate(() => (window as unknown as Win).ran)).toEqual([]);
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(record).toBeFocused();
    // The app bar's ? button opens it too, and pressing it again closes it.
    const help = page.getByRole('button', { name: 'Keys and help' });
    await help.click();
    await expect(dialog).toBeVisible();
    await help.click();
    await expect(dialog).toBeHidden();
    await page.keyboard.press('r');
    expect(await page.evaluate(() => (window as unknown as Win).ran)).toEqual(['record']);
  });

  test('looks as DESIGN.md says', async ({ page }) => {
    await mount(page);
    await page.getByRole('button', { name: 'Keys and help' }).click();
    const dialog = page.getByRole('dialog', { name: 'Keys' });
    const look = await dialog.evaluate((d) => {
      const s = getComputedStyle(d);
      const kbd = getComputedStyle(d.querySelector('kbd')!);
      const title = getComputedStyle(d.querySelector('h2')!);
      const r = d.getBoundingClientRect();
      return {
        bg: s.backgroundColor, border: s.borderTopColor, borderWidth: s.borderTopWidth, radius: s.borderTopLeftRadius,
        top: r.top, right: innerWidth - r.right, width: r.width,
        cols: [...d.querySelectorAll('.mt-keys-col')].map((c) => c.getBoundingClientRect().width),
        titleSize: title.fontSize, titleWeight: title.fontWeight,
        kbdBorder: kbd.borderTopColor, kbdBorderWidth: kbd.borderTopWidth, kbdRadius: kbd.borderTopLeftRadius,
        kbdPad: [kbd.paddingTop, kbd.paddingRight, kbd.paddingBottom, kbd.paddingLeft], kbdFont: kbd.fontFamily,
      };
    });
    expect(look).toEqual({
      bg: 'rgb(31, 33, 36)', border: 'rgb(56, 60, 66)', borderWidth: '1px', radius: '3px',
      top: 44, right: 8, width: 626,
      cols: [280, 280],
      titleSize: '15px', titleWeight: '600',
      kbdBorder: 'rgb(56, 60, 66)', kbdBorderWidth: '1px', kbdRadius: '3px',
      kbdPad: ['0px', '4px', '0px', '4px'], kbdFont: expect.stringMatching(/^ui-monospace/),
    });
    // Score's column of this stripped-down tool, and the last line.
    await expect(dialog.locator('.mt-keys-col').nth(1).locator('dd')).toHaveText(['Tie']);
    await dialog.getByRole('button', { name: 'Getting started' }).click();
    await expect(dialog).toBeHidden();
    expect(await page.evaluate(() => (window as unknown as Win).ran)).toEqual(['start']);
  });

  test('a key typed in an input does nothing', async ({ page }) => {
    await mount(page);
    const field = page.getByLabel('Title');
    await field.focus();
    await page.keyboard.type('rt ?');
    await expect(field).toHaveValue('rt ?');
    await expect(page.getByRole('dialog', { name: 'Keys' })).toBeHidden();
    expect(await page.evaluate(() => (window as unknown as Win).ran)).toEqual([]);
  });
});
