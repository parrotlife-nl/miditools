import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import { build, type Rolldown } from 'vite';

// The real shell, bundled and mounted with page.setContent: the spec needs no server. Expected sizes are DESIGN.md's,
// worked out by hand: app bar 40 + tool bar 44 + notice 32 + status 28 = 144, plus their four 1px borders = 148, so a
// 680px window leaves 532 for the main area; without the notice 40 + 44 + 28 + 3 = 115, leaving 565.
const src = (p: string) => fileURLToPath(new URL(`../packages/ui/src/${p}`, import.meta.url));

let script: string | null = null;
async function bundle(): Promise<string> {
  if (script) return script;
  const out = await build({
    configFile: false,
    logLevel: 'silent',
    build: { write: false, minify: false, lib: { entry: src('shell.ts'), formats: ['iife'], name: 'MtShell', fileName: 'shell' } },
  });
  const outputs = (Array.isArray(out) ? out : [out]) as Rolldown.RolldownOutput[];
  const chunk = outputs.flatMap((o) => o.output).find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('shell bundle produced no script');
  return (script = chunk.code);
}

// Importing shell.ts types would pull its CSS import into this Node-only project; the options are checked at runtime.
type Shell = {
  notice: HTMLElement;
  main: HTMLElement;
  setKeys(k: [string, string][]): void;
  setCollapsed(s: string, c: boolean): void;
  setContext(p: unknown[]): void;
  setPanel(side: string, o: { title: string; id?: string } | null): void;
};
type Bundled = { MtShell: { mountAppShell: (host: HTMLElement, opts: object) => Shell } };

async function mount(page: Page, size: { width: number; height: number }, opts: { notice?: boolean | 'empty' | 'hidden' } = {}) {
  await page.setViewportSize(size);
  // Pages with the shell load base.css too (its focus ring is the shell's).
  const css = ['tokens.css', 'base.css', 'shell.css'].map((f) => readFileSync(src(f), 'utf8')).join('\n');
  // The body keeps the browser's default 8px margin: the shell must hold the window without any rule on body.
  await page.setContent(`<!doctype html><html><head><style>${css}</style></head><body><div id="host"></div></body></html>`);
  await page.addScriptTag({ content: await bundle() });
  await page.evaluate((notice) => {
    const { mountAppShell } = (window as unknown as Bundled).MtShell;
    const s = mountAppShell(document.getElementById('host')!, {
      tool: 'score',
      main: { name: 'Score' },
      toolbar: true,
      midi: true,
      help: () => {},
      left: { title: 'Voices', id: 'channels' },
      right: { title: 'Selection', id: 'inspector' },
    });
    if (notice === true) s.notice.append(Object.assign(document.createElement('div'), { textContent: 'Clock lost.' }));
    if (notice === 'empty') s.notice.append(document.createElement('div'));
    if (notice === 'hidden') s.notice.append(Object.assign(document.createElement('div'), { textContent: 'Clock lost.', hidden: true }));
    s.main.append(Object.assign(document.createElement('div'), { style: 'height: 3000px', textContent: 'paper' }));
    s.setKeys([['Space', 'play'], ['R', 'record']]);
    (window as unknown as { shell: Shell }).shell = s;
  }, opts.notice ?? false);
}

const box = async (page: Page, sel: string) => (await page.locator(sel).first().boundingBox())!;

test.describe('ui app shell', () => {
  test('at 1280 × 680 the frame is 148px with a notice, the main area 532px', async ({ page }) => {
    await mount(page, { width: 1280, height: 680 }, { notice: true });
    const main = await box(page, '#main');
    expect(main.y).toBe(40 + 1 + 44 + 1 + 32 + 1);
    expect(main.height).toBe(532);
    expect(680 - main.height).toBe(148);
  });

  test('at 1280 × 680 without a notice the frame is 115px, the main area 565px', async ({ page }) => {
    await mount(page, { width: 1280, height: 680 });
    expect(await page.locator('.mt-shell-notice').isVisible()).toBe(false);
    const main = await box(page, '#main');
    expect(main.y).toBe(86);
    expect(main.height).toBe(565);
    expect((await box(page, '#status')).y).toBe(651);
  });

  test('panels are 240 and 280 wide, a collapsed one a 28px strip with a vertical title', async ({ page }) => {
    await mount(page, { width: 1280, height: 680 });
    expect((await box(page, '#channels')).width).toBe(240);
    expect((await box(page, '#inspector')).width).toBe(280);
    expect((await box(page, '#main')).width).toBe(1280 - 240 - 280);
    await page.keyboard.press('[');
    expect((await box(page, '#channels')).width).toBe(28);
    expect(await page.getByRole('button', { name: 'Show Voices' }).evaluate((b) => getComputedStyle(b.firstElementChild!).writingMode)).toBe('vertical-rl');
    await page.getByRole('button', { name: 'Hide Selection' }).click();
    expect((await box(page, '#inspector')).width).toBe(28);
    expect((await box(page, '#main')).width).toBe(1280 - 28 - 28);
    await page.getByRole('button', { name: 'Show Voices' }).click();
    expect((await box(page, '#channels')).width).toBe(240);
  });

  test('only the main area and the panels scroll', async ({ page }) => {
    await mount(page, { width: 1280, height: 680 });
    const sizes = await page.evaluate(() => {
      const main = document.getElementById('main')!;
      return { page: document.scrollingElement!.scrollHeight, main: [main.scrollHeight > main.clientHeight, getComputedStyle(main).overflowY] };
    });
    expect(sizes).toEqual({ page: 680, main: [true, 'auto'] });
    expect(await page.locator('.mt-shell-panel-body').first().evaluate((b) => getComputedStyle(b).overflowY)).toBe('auto');
  });

  test('below 1100px the columns become tabs and the tagline goes', async ({ page }) => {
    await mount(page, { width: 1280, height: 680 });
    await expect(page.locator('.mt-shell-tagline')).toBeVisible();
    await expect(page.getByRole('tablist')).toBeHidden();
    await page.setViewportSize({ width: 1024, height: 768 });
    await expect(page.getByRole('tab')).toHaveText(['Voices', 'Score', 'Selection']);
    await expect(page.locator('.mt-shell-tagline')).toBeHidden();
    expect((await box(page, '#main')).width).toBe(1024);
    await expect(page.locator('#channels')).toBeHidden();
    await page.getByRole('tab', { name: 'Voices' }).click();
    await expect(page.locator('#main')).toBeHidden();
    expect((await box(page, '#channels')).width).toBe(1024);
    // The key hints stay down to 1000px.
    await expect(page.locator('.mt-shell-keys')).toBeVisible();
  });

  test('below 1000px the key hints go', async ({ page }) => {
    await mount(page, { width: 1000, height: 680 });
    await expect(page.locator('.mt-shell-keys')).toBeVisible();
    await page.setViewportSize({ width: 999, height: 680 });
    await expect(page.locator('.mt-shell-keys')).toBeHidden();
    await expect(page.locator('#status-message')).toBeAttached();
  });

  test('numbers in the status context are in --font-num, the words in --font-ui', async ({ page }) => {
    await mount(page, { width: 1280, height: 680 });
    await page.evaluate(() => (window as unknown as { shell: Shell }).shell.setContext(['Input: Demo sequencer', [{ num: '3' }, ' bars']]));
    const fonts = await page.evaluate(() => [
      getComputedStyle(document.querySelector('.mt-shell-context .mt-shell-num')!).fontFamily,
      getComputedStyle(document.querySelector('.mt-shell-context')!).fontFamily,
    ]);
    expect(fonts[0]).toMatch(/^ui-monospace,/);
    expect(fonts[1]).toMatch(/^system-ui,/);
  });

  for (const kind of ['empty', 'hidden'] as const) {
    test(`a notice slot holding only an ${kind} element takes no space`, async ({ page }) => {
      await mount(page, { width: 1280, height: 680 }, { notice: kind });
      expect((await box(page, '#notice'))!.height).toBe(0);
      expect((await box(page, '#main')).height).toBe(565);
    });
  }

  test('below 1100px main and the panels stay landmarks inside the tab panels', async ({ page }) => {
    await mount(page, { width: 1024, height: 768 });
    await expect(page.getByRole('main', { name: 'Score' })).toBeVisible();
    await expect(page.getByRole('tabpanel', { name: 'Score' })).toBeVisible();
    await page.getByRole('tab', { name: 'Voices' }).click();
    await expect(page.getByRole('complementary', { name: 'Voices' })).toBeVisible();
    await expect(page.getByRole('main')).toBeHidden();
    await page.getByRole('tab', { name: 'Selection' }).click();
    await expect(page.getByRole('complementary', { name: 'Selection' })).toBeVisible();
  });

  test('the focus ring is base.css\'s: shell.css defines none, and the strip draws it inside the panel', async ({ page }) => {
    expect(readFileSync(src('shell.css'), 'utf8')).not.toMatch(/focus-visible|outline:\s*2px/);
    await mount(page, { width: 1280, height: 680 });
    await page.keyboard.press('[');
    await page.getByRole('button', { name: 'Show Voices' }).focus();
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Tab');
    const ring = await page.getByRole('button', { name: 'Show Voices' }).evaluate((b) => {
      const cs = getComputedStyle(b);
      return [document.activeElement === b, cs.outlineStyle, cs.outlineWidth, cs.outlineColor, cs.outlineOffset];
    });
    // --focus #7aa7ff; inside a scroll area (.mt-scroll) the offset is -2px.
    expect(ring).toEqual([true, 'solid', '2px', 'rgb(122, 167, 255)', '-2px']);
  });

  test('bars use the frame colour and the tokens', async ({ page }) => {
    await mount(page, { width: 1280, height: 680 });
    const look = await page.evaluate(() =>
      ['.mt-shell-appbar', '.mt-shell-toolbar', '.mt-shell-status', '#main'].map((s) => getComputedStyle(document.querySelector(s)!).backgroundColor),
    );
    // --frame-1 #1f2124 and --frame-0 #17181a.
    expect(look).toEqual(['rgb(31, 33, 36)', 'rgb(31, 33, 36)', 'rgb(31, 33, 36)', 'rgb(23, 24, 26)']);
    expect(await page.locator('.mt-shell-status').evaluate((e) => getComputedStyle(e).fontSize)).toBe('12px');
  });

  test('a page without its left panel gives main the 240px, and the panel comes back at 240', async ({ page }) => {
    await mount(page, { width: 1280, height: 680 });
    await page.evaluate(() => (window as unknown as { shell: Shell }).shell.setPanel('left', null));
    await expect(page.locator('#channels')).toHaveCount(0);
    const main = await box(page, '#main');
    expect(main.x).toBe(0);
    expect(main.width).toBe(1280 - 280);
    // No strip is left behind, and [ does nothing.
    await page.keyboard.press('[');
    expect((await box(page, '#main')).width).toBe(1280 - 280);
    await page.evaluate(() => (window as unknown as { shell: Shell }).shell.setPanel('left', { title: 'Sections', id: 'side' }));
    expect((await box(page, '#side')).width).toBe(240);
    expect((await box(page, '#main')).width).toBe(1280 - 240 - 280);
    await page.setViewportSize({ width: 1024, height: 768 });
    await expect(page.getByRole('tab')).toHaveText(['Sections', 'Score', 'Selection']);
  });

  test('the tool switcher menu sizes to its one-liners: at most 360px, no line over two rows', async ({ page }) => {
    await mount(page, { width: 1024, height: 768 });
    await page.locator('.mt-shell-switch').click();
    const menu = page.locator('.mt-shell-menu');
    await expect(menu).toBeVisible();
    const { width } = (await menu.boundingBox())!;
    // DESIGN.md caps a popover at 360px, border included; a menu sized to its anchor (the tool name) is under 100px.
    expect(width).toBeGreaterThan(240);
    expect(width).toBeLessThanOrEqual(360);
    const rows = await page.locator('.mt-shell-menu-line').evaluateAll((els) =>
      els.map((e) => {
        // One client rect per line box the text wraps onto.
        const r = document.createRange();
        r.selectNodeContents(e);
        return new Set([...r.getClientRects()].map((c) => Math.round(c.top))).size;
      }),
    );
    expect(rows).toHaveLength(7);
    for (const r of rows) expect(r).toBeLessThanOrEqual(2);
  });

  test('the skip link, from the keyboard, focuses the main area and leaves the address alone', async ({ page }) => {
    await mount(page, { width: 1280, height: 680 });
    const before = page.url();
    await page.keyboard.press('Tab');
    await expect(page.getByRole('link', { name: 'Skip to Score' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.locator('#main')).toBeFocused();
    expect(page.url()).toBe(before);
  });
});
