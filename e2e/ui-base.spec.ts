import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';

// The base rules on their own page: the real tokens.css and base.css, read from the package, and the markup DESIGN.md
// describes. Expected values are DESIGN.md's, worked out by hand (#383c42 is rgb(56, 60, 66), and so on).
const css = (f: string) => readFileSync(fileURLToPath(new URL(`../packages/ui/src/${f}`, import.meta.url)), 'utf8');

const BODY = `
  <button class="btn" id="btn">Open…</button>
  <button class="btn primary" id="primary">Record</button>
  <button class="btn write" id="write">Write to device</button>
  <button class="btn small" id="small">Delete…</button>
  <button class="btn" id="pressed" aria-pressed="true">Loop</button>
  <button class="btn tbtn rec" id="rec" aria-pressed="true" aria-label="Record"><svg viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"/></svg></button>
  <div class="seg" role="group" aria-label="View" id="seg"><button aria-pressed="false">Paper</button><button aria-pressed="true">Roll</button><button aria-pressed="false">Both</button></div>
  <span class="chip" id="chip">Ch 1 <button aria-label="Remove Ch 1">×</button></span>
  <span class="badge" id="badge">ok</span><span class="badge warn" id="warn">late</span>
  <div class="verdict" data-verdict="loose" id="verdict">Loose<span class="stat" id="stat">±9.1 ms</span></div>
  <kbd id="kbd">R</kbd>
  <span class="sr-only" id="sr">Recording</span>
  <div id="grades">${['on', 'close', 'off', 'missed', 'extra'].map((g) => `<i data-g="${g}" style="color: var(--grade-${g}-paper)">x</i>`).join('')}</div>`;

async function mount(page: Page, opts: { base?: boolean; before?: string } = {}) {
  const sheets = [css('tokens.css'), opts.before ?? '', opts.base === false ? '' : css('base.css')].join('\n');
  await page.setContent(`<!doctype html><html><head><style>${sheets}</style></head><body>${BODY}</body></html>`);
}

const style = (page: Page, sel: string, props: string[], pseudo?: string) =>
  page.locator(sel).first().evaluate((el, [p, ps]) => {
    const cs = getComputedStyle(el, ps as string | undefined);
    return Object.fromEntries((p as string[]).map((k) => [k, cs.getPropertyValue(k)]));
  }, [props, pseudo] as const);

test.describe('ui base CSS', () => {
  test('the tokens DESIGN.md adds are defined', async ({ page }) => {
    await mount(page);
    const vars = await page.evaluate(() => {
      const cs = getComputedStyle(document.documentElement);
      return Object.fromEntries(
        ['--appbar-h', '--toolbar-h', '--notice-h', '--status-h', '--control-h', '--control-h-sm', '--panel-left', '--panel-right', '--panel-right-wide'].map((k) => [k, cs.getPropertyValue(k).trim()]),
      );
    });
    expect(vars).toEqual({
      '--appbar-h': '40px', '--toolbar-h': '44px', '--notice-h': '32px', '--status-h': '28px', '--control-h': '28px',
      '--control-h-sm': '22px', '--panel-left': '240px', '--panel-right': '280px', '--panel-right-wide': '320px',
    });
  });

  test('every grade on paper keeps at least 4.5:1 against white', async ({ page }) => {
    await mount(page);
    // Paint each colour so color-mix comes back as plain sRGB bytes, then take the WCAG contrast against #fff.
    const ratios = await page.evaluate(() => {
      const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
      const lin = (c: number) => ((c /= 255) <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
      return Object.fromEntries(
        [...document.querySelectorAll<HTMLElement>('#grades i')].map((el) => {
          ctx.clearRect(0, 0, 1, 1);
          ctx.fillStyle = getComputedStyle(el).color;
          ctx.fillRect(0, 0, 1, 1);
          const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
          const L = 0.2126 * lin(r!) + 0.7152 * lin(g!) + 0.0722 * lin(b!);
          return [el.dataset.g!, { ratio: 1.05 / (L + 0.05), rgb: `${r},${g},${b}` }];
        }),
      );
    });
    expect(Object.keys(ratios)).toEqual(['on', 'close', 'off', 'missed', 'extra']);
    for (const [g, r] of Object.entries(ratios)) expect(r.ratio, g).toBeGreaterThanOrEqual(4.5);
    // Five different colours: an undefined token would fall back to the inherited black and pass the contrast alone.
    expect(new Set(Object.values(ratios).map((r) => r.rgb)).size).toBe(5);
  });

  test('buttons, chips, badges, verdict and keys look as DESIGN.md says', async ({ page }) => {
    await mount(page);
    expect(await style(page, '#btn', ['height', 'background-color', 'border-top-color', 'border-top-left-radius'])).toEqual({
      height: '28px', 'background-color': 'rgb(42, 45, 49)', 'border-top-color': 'rgb(56, 60, 66)', 'border-top-left-radius': '3px',
    });
    expect(await style(page, '#primary', ['border-top-color', 'font-weight'])).toEqual({ 'border-top-color': 'rgb(230, 231, 233)', 'font-weight': '600' });
    expect(await style(page, '#write', ['border-top-color'])).toEqual({ 'border-top-color': 'rgb(229, 72, 77)' });
    expect(await style(page, '#small', ['height'])).toEqual({ height: '22px' });
    expect(await style(page, '#pressed', ['background-color', 'border-top-color'])).toEqual({ 'background-color': 'rgb(56, 60, 66)', 'border-top-color': 'rgb(230, 231, 233)' });
    expect(await style(page, '#rec', ['width', 'height', 'background-color'])).toEqual({ width: '36px', height: '32px', 'background-color': 'rgb(229, 72, 77)' });
    expect(await style(page, '#rec svg', ['width', 'height'])).toEqual({ width: '16px', height: '16px' });
    // Segments share borders: only the first has a left border, and the ends carry the radius.
    const seg = await page.locator('#seg button').evaluateAll((bs) =>
      bs.map((b) => {
        const cs = getComputedStyle(b);
        const sides = [cs.borderTopColor, cs.borderRightColor, cs.borderBottomColor, cs.borderLeftColor];
        return [cs.marginLeft, cs.borderTopLeftRadius, cs.borderTopRightRadius, cs.backgroundColor, new Set(sides).size === 1 ? sides[0] : sides];
      }),
    );
    // Shared borders: each segment after the first overlaps the one before by 1px. The pressed middle one has the
    // --line fill and a --text border on all four sides.
    expect(seg).toEqual([
      ['0px', '3px', '0px', 'rgb(42, 45, 49)', 'rgb(56, 60, 66)'],
      ['-1px', '0px', '0px', 'rgb(56, 60, 66)', 'rgb(230, 231, 233)'],
      ['-1px', '0px', '3px', 'rgb(42, 45, 49)', 'rgb(56, 60, 66)'],
    ]);
    // Its left border is drawn over the first segment's right border, not under it.
    const [first, pressed] = await page.locator('#seg button').evaluateAll((bs) => bs.slice(0, 2).map((b) => b.getBoundingClientRect().right));
    const edge = await page.locator('#seg button').nth(1).boundingBox();
    expect(Math.round(edge!.x)).toBe(Math.round(first!) - 1);
    expect(pressed).toBeGreaterThan(first!);
    expect(await page.locator('#seg button').nth(1).evaluate((b) => document.elementFromPoint(b.getBoundingClientRect().left + 0.5, b.getBoundingClientRect().top + 5) === b)).toBe(true);
    expect(await style(page, '#chip', ['height', 'background-color'])).toEqual({ height: '20px', 'background-color': 'rgb(42, 45, 49)' });
    expect(await style(page, '#badge', ['border-top-width', 'border-top-color', 'font-size'])).toEqual({ 'border-top-width': '1px', 'border-top-color': 'rgb(56, 60, 66)', 'font-size': '12px' });
    expect(await style(page, '#warn', ['border-top-color'])).toEqual({ 'border-top-color': 'rgb(229, 72, 77)' });
    expect(await style(page, '#verdict', ['font-size', 'font-weight', 'color'])).toEqual({ 'font-size': '22px', 'font-weight': '600', color: 'rgb(229, 72, 77)' });
    expect(await style(page, '#stat', ['font-size', 'font-weight', 'color'])).toEqual({ 'font-size': '13px', 'font-weight': '400', color: 'rgb(154, 160, 168)' });
    const kbd = await style(page, '#kbd', ['border-top-color', 'padding-left', 'font-family']);
    expect(kbd).toMatchObject({ 'border-top-color': 'rgb(56, 60, 66)', 'padding-left': '4px' });
    expect(kbd['font-family']).toMatch(/^ui-monospace,/);
    expect(await page.locator('#sr').boundingBox()).toMatchObject({ width: 1, height: 1 });
  });

  test('a write button fills with the accent on hover', async ({ page }) => {
    await mount(page);
    await page.locator('#write').hover();
    expect(await style(page, '#write', ['background-color'])).toEqual({ 'background-color': 'rgb(229, 72, 77)' });
  });

  test('keyboard focus shows the ring', async ({ page }) => {
    await mount(page);
    await page.keyboard.press('Tab');
    expect(await page.evaluate(() => document.activeElement?.id)).toBe('btn');
    expect(await style(page, '#btn', ['outline-style', 'outline-width', 'outline-color', 'outline-offset'])).toEqual({
      'outline-style': 'solid', 'outline-width': '2px', 'outline-color': 'rgb(122, 167, 255)', 'outline-offset': '1px',
    });
  });

  test("a tool's own rule wins over the base, even one loaded before it", async ({ page }) => {
    await mount(page, { before: '.btn { height: 40px; }' });
    expect(await style(page, '#btn', ['height', 'background-color'])).toEqual({ height: '40px', 'background-color': 'rgb(42, 45, 49)' });
  });

  test('the hidden attribute hides every base control, even under a tool rule that sets display', async ({ page }) => {
    await mount(page, { before: '.toolrow { display: flex; }' });
    await page.evaluate(() => {
      document.body.insertAdjacentHTML('beforeend', `
        <button class="btn small" id="h-btn" hidden>Reopen last take</button>
        <a class="btn" id="h-link" href="#x" hidden>Open</a>
        <div class="seg" id="h-seg" hidden><button>A</button></div>
        <span class="chip" id="h-chip" hidden>Ch 1</span>
        <span class="badge" id="h-badge" hidden>ok</span>
        <div class="verdict" id="h-verdict" hidden>Tight</div>
        <div class="toolrow" id="h-tool" hidden>row</div>`);
    });
    for (const id of ['h-btn', 'h-link', 'h-seg', 'h-chip', 'h-badge', 'h-verdict', 'h-tool']) {
      expect(await style(page, `#${id}`, ['display']), id).toEqual({ display: 'none' });
    }
  });

  test('a link styled as a button has no underline, and is as high as a button: 28px (--control-h)', async ({ page }) => {
    await mount(page);
    await page.evaluate(() => document.body.insertAdjacentHTML('beforeend', '<a class="btn" id="link" href="#x">Open</a>'));
    expect(await style(page, '#link', ['text-decoration-line', 'display'])).toEqual({ 'text-decoration-line': 'none', display: 'inline-flex' });
    expect((await page.locator('#link').boundingBox())!.height).toBe(28);
  });

  test('the tokens alone restyle nothing, so tools that have not switched keep their look', async ({ page }) => {
    await mount(page, { base: false });
    const plain = await page.evaluate(() => {
      const b = document.createElement('button');
      document.body.append(b);
      return getComputedStyle(b).backgroundColor;
    });
    expect(await style(page, '#btn', ['background-color'])).toEqual({ 'background-color': plain });
  });
});
