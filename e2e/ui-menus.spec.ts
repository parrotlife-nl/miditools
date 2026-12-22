import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import { build, type Plugin, type Rolldown } from 'vite';

// The real Open…, Export and ⚙ popovers and the drop target inside the real shell, bundled and mounted with
// page.setContent: no server. Expected looks are DESIGN.md's, written by hand: --frame-1 #1f2124 = rgb(31, 33, 36);
// --line #383c42 = rgb(56, 60, 66); --focus #7aa7ff = rgb(122, 167, 255); --r 3px; popover at most 360px wide; drop
// target a dashed 2px --focus outline round the main area. Words are ui-conventions §3.5 and §7.
const src = (p: string) => fileURLToPath(new URL(`../packages/ui/src/${p}`, import.meta.url)).replace(/\\/g, '/');

const ENTRY = 'mt-menus-entry.js';
const entry: Plugin = {
  name: 'menus-entry',
  resolveId: (id) => (id.endsWith(ENTRY) ? `\0${ENTRY}` : null),
  load: (id) =>
    id === `\0${ENTRY}`
      ? `export { mountAppShell } from '${src('shell.ts')}';
         export { openMenu, exportMenu, settingsPopover } from '${src('menus.ts')}';
         export { acceptDrop } from '${src('drop.ts')}';
         export { registerKeys } from '${src('keys.ts')}';
         export { shelfPut } from '${src('../../core/src/shelf/index.ts')}';`
      : null,
};

let script: string | null = null;
async function bundle(): Promise<string> {
  if (script) return script;
  const out = await build({
    configFile: false,
    logLevel: 'silent',
    plugins: [entry],
    build: { write: false, minify: false, lib: { entry: ENTRY, formats: ['iife'], name: 'MtMenus', fileName: 'menus' } },
  });
  const outputs = (Array.isArray(out) ? out : [out]) as Rolldown.RolldownOutput[];
  const chunk = outputs.flatMap((o) => o.output).find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('menus bundle produced no script');
  return (script = chunk.code);
}

type Fn = (...a: never[]) => unknown;
type Bundled = { MtMenus: Record<'mountAppShell' | 'openMenu' | 'exportMenu' | 'settingsPopover' | 'acceptDrop' | 'registerKeys' | 'shelfPut', Fn> };

const LONG_NOTE = 'Columns: time in ms from the start, the interval to the previous clock, its deviation from the mean, and the port it came in on.';

// A page on a secure origin of its own (routed: no server answers it), so the shelf has IndexedDB and crypto.randomUUID,
// which about:blank lacks.
const ORIGIN = 'http://localhost/ui-menus-test/';

async function mount(page: Page, o: { width?: number; shelfFiles?: number } = {}) {
  await page.setViewportSize({ width: o.width ?? 1280, height: 680 });
  const css = ['tokens.css', 'base.css', 'shell.css', 'menus.css'].map((f) => readFileSync(fileURLToPath(new URL(`../packages/ui/src/${f}`, import.meta.url)), 'utf8')).join('\n');
  const html = `<!doctype html><html><head><style>${css}</style></head><body><div id="host"></div></body></html>`;
  await page.route(ORIGIN, (route) => route.fulfill({ contentType: 'text/html', body: html }));
  await page.goto(ORIGIN);
  await page.addScriptTag({ content: await bundle() });
  if (o.shelfFiles) {
    await page.evaluate(async (n) => {
      const put = (window as unknown as Bundled).MtMenus.shelfPut as unknown as (x: object) => Promise<unknown>;
      const smf = new Uint8Array([0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 0, 0, 1, 0x01, 0xe0, 0x4d, 0x54, 0x72, 0x6b, 0, 0, 0, 4, 0x00, 0xff, 0x2f, 0x00]);
      for (let i = 1; i <= n; i++) await put({ name: `take-${String(i).padStart(2, '0')}.mid`, source: 'score', data: smf });
    }, o.shelfFiles);
  }
  await page.evaluate(([note, shelf]) => {
    const m = (window as unknown as Bundled).MtMenus as unknown as Record<string, (...a: unknown[]) => unknown>;
    type Shell = { toolbar: HTMLElement; main: HTMLElement; say(t: string, e?: boolean): void };
    const shell = m.mountAppShell!(document.getElementById('host')!, { tool: 'score', main: { name: 'Score' }, toolbar: true, help: () => {} }) as Shell;
    const opened: string[] = [];
    let opening: (name: string) => void = () => {};
    // Resolves with the next file opened, so a test awaits it instead of polling.
    const nextOpen = () => new Promise<string>((done) => (opening = done));
    const spacer = document.createElement('div');
    spacer.className = 'spacer';
    shell.toolbar.append(spacer);
    const files = { tool: 'score', types: ['.mid', '.midi'], say: shell.say, onOpen: (f: File) => {
      opened.push(f.name);
      opening(f.name);
    } };
    const open = m.openMenu!(shell.toolbar, { ...files, shelf }) as { open(): void; button: HTMLElement };
    // The tool's wiring of §5.1's open key (README).
    const keys = m.registerKeys!({ tool: 'score', shell, keys: [{ id: 'open', shared: 'open', run: () => open.open() }] }) as { link(id: string, el: HTMLElement): void };
    keys.link('open', open.button);
    m.exportMenu!(shell.toolbar, {
      say: shell.say,
      items: () => [
        { label: 'Score as PDF…', run: () => {} },
        { label: 'Take as MIDI file', run: () => {}, note },
        { label: 'Put take on shelf', put: () => null },
      ],
    });
    m.settingsPopover!(shell.toolbar, { tool: 'score', say: shell.say, items: () => [{ kind: 'action', label: 'New', run: () => {} }] });
    m.acceptDrop!(shell.main, files);
    Object.assign(window, { opened, nextOpen });
  }, [LONG_NOTE, !!o.shelfFiles] as const);
}

const exportButton = (page: Page) => page.getByRole('button', { name: 'Export', exact: true });
const exportPanel = (page: Page) => page.getByRole('menu', { name: 'Export' });

/** Dispatches a real DragEvent with a DataTransfer holding one file, on the main area. */
async function drag(page: Page, type: 'dragenter' | 'dragover' | 'drop', name: string) {
  await page.evaluate(
    ([t, n]) => {
      const dt = new DataTransfer();
      dt.items.add(new File([new Uint8Array([0x4d, 0x54, 0x68, 0x64])], n!));
      document.querySelector('main')!.dispatchEvent(new DragEvent(t!, { bubbles: true, cancelable: true, dataTransfer: dt }));
    },
    [type, name],
  );
}

test.describe('ui menus', () => {
  test('the Export popover: --frame-1, 1px --line border, --r, at most 360px wide, inside the window, at the tool bar’s right end', async ({ page }) => {
    await mount(page);
    await exportButton(page).click();
    await expect(exportPanel(page)).toBeVisible();
    const look = await exportPanel(page).evaluate((menu) => {
      const el = menu.closest('.mt-menu-pop')!;
      const s = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      return { bg: s.backgroundColor, border: `${s.borderTopWidth} ${s.borderTopStyle} ${s.borderTopColor}`, radius: s.borderTopLeftRadius, width: r.width, right: r.right };
    });
    expect(look.bg).toBe('rgb(31, 33, 36)');
    expect(look.border).toBe('1px solid rgb(56, 60, 66)');
    expect(look.radius).toBe('3px');
    expect(look.width).toBeLessThanOrEqual(360);
    // The long note wraps rather than widening the popover past 360px.
    expect(look.width).toBeGreaterThan(300);
    expect(look.right).toBeLessThanOrEqual(1280);
    await expect(exportPanel(page).getByRole('menuitem')).toHaveText(['Score as PDF…', 'Take as MIDI file', 'Put take on shelf']);
    await expect(exportPanel(page).getByRole('separator')).toHaveCount(1);
  });

  test('the Open… and ⚙ popovers have the same look', async ({ page }) => {
    await mount(page);
    for (const [button, panel] of [['Open…', 'Open'], ['Settings', 'Score settings']] as const) {
      await page.getByRole('button', { name: button, exact: true }).click();
      const look = await page.getByRole('dialog', { name: panel }).evaluate((el) => {
        const s = getComputedStyle(el);
        return [s.backgroundColor, `${s.borderTopWidth} ${s.borderTopStyle} ${s.borderTopColor}`, s.borderTopLeftRadius];
      });
      expect(look).toEqual(['rgb(31, 33, 36)', '1px solid rgb(56, 60, 66)', '3px']);
    }
  });

  test('keyboard: Enter opens Export at its first item, ↓ moves, Escape closes with focus back on Export', async ({ page }) => {
    await mount(page);
    await exportButton(page).focus();
    await page.keyboard.press('Enter');
    await expect(exportButton(page)).toHaveAttribute('aria-expanded', 'true');
    await expect(exportPanel(page).getByRole('menuitem', { name: 'Score as PDF…' })).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(exportPanel(page).getByRole('menuitem', { name: 'Take as MIDI file' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(exportPanel(page)).toBeHidden();
    await expect(exportButton(page)).toBeFocused();
    await expect(exportButton(page)).toHaveAttribute('aria-expanded', 'false');
  });

  test('keyboard: Ctrl+O (registered with registerKeys) opens Open…; Escape closes it with focus on Open…', async ({ page }) => {
    await mount(page);
    await expect(page.getByRole('button', { name: 'Open…' })).toHaveAttribute('title', 'Open… (Ctrl+O)');
    await page.keyboard.press('Control+O');
    const dialog = page.getByRole('dialog', { name: 'Open' });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'From this computer…' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(page.getByRole('button', { name: 'Open…' })).toBeFocused();
  });

  test('From this computer… closes the popover and opens the file dialog for the types the tool reads', async ({ page }) => {
    await mount(page);
    await page.getByRole('button', { name: 'Open…' }).click();
    const chooser = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: 'From this computer…' }).click();
    const fc = await chooser;
    await expect(page.getByRole('dialog', { name: 'Open' })).toBeHidden();
    expect(await fc.element().getAttribute('accept')).toBe('.mid,.midi');
    const next = page.evaluate(() => (window as unknown as { nextOpen(): Promise<string> }).nextOpen());
    await fc.setFiles({ name: 'take.mid', mimeType: 'audio/midi', buffer: Buffer.from([0x4d, 0x54, 0x68, 0x64]) });
    expect(await next).toBe('take.mid');
  });

  test('with 14 files on the shelf the Open popover scrolls: the last row can be reached, the shell does not move', async ({ page }) => {
    await mount(page, { shelfFiles: 14 });
    await page.getByRole('button', { name: 'Open…' }).click();
    const dialog = page.getByRole('dialog', { name: 'Open' });
    await expect(dialog.locator('.mt-shelf-row')).toHaveCount(14);
    const last = dialog.locator('.mt-shelf-row').last().locator('[data-act="open"]');
    const name = (await last.getAttribute('aria-label'))!.replace(/^Open /, '');
    const box = await dialog.evaluate((el) => ({ bottom: el.getBoundingClientRect().bottom, scrolls: el.scrollHeight > el.clientHeight, overflow: getComputedStyle(el).overflowY }));
    // Inside the window with --s2 (8px) to spare, and taller inside than shown.
    expect(box.bottom).toBeLessThanOrEqual(680 - 8);
    expect(box.scrolls).toBe(true);
    expect(box.overflow).toBe('auto');
    await last.scrollIntoViewIfNeeded();
    const after = await page.evaluate(() => {
      const row = [...document.querySelectorAll('.mt-shelf-row')].at(-1)!.getBoundingClientRect();
      const pop = document.querySelector('[role="dialog"][aria-label="Open"]')!.getBoundingClientRect();
      return { inside: row.top >= pop.top && row.bottom <= pop.bottom, shell: document.querySelector('.mt-shell')!.scrollTop, page: document.scrollingElement!.scrollTop };
    });
    expect(after).toEqual({ inside: true, shell: 0, page: 0 });
    const next = page.evaluate(() => (window as unknown as { nextOpen(): Promise<string> }).nextOpen());
    await last.click();
    expect(await next).toBe(name);
  });

  test('in a narrow window a right-aligned popover keeps inside the window on the left', async ({ page }) => {
    await mount(page, { width: 400 });
    await exportButton(page).click();
    const r = await exportPanel(page).evaluate((menu) => menu.closest('.mt-menu-pop')!.getBoundingClientRect().toJSON() as DOMRect);
    // --s2 (8px) from the left edge; the long note keeps it as wide as it may be.
    expect(r.left).toBe(8);
    expect(r.right).toBeLessThanOrEqual(400 - 8);
  });

  test('a window made narrow while the popover is open places it inside again', async ({ page }) => {
    await mount(page);
    await exportButton(page).click();
    await page.setViewportSize({ width: 400, height: 680 });
    // A resize event runs the placing again: --s2 (8px) from the left edge.
    const r = await exportPanel(page).evaluate(async (menu) => {
      await new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok)));
      return menu.closest('.mt-menu-pop')!.getBoundingClientRect().toJSON() as DOMRect;
    });
    expect(r.left).toBe(8);
  });

  test('a file dragged over the page outlines the main area; dropping it opens it', async ({ page }) => {
    await mount(page);
    await drag(page, 'dragenter', 'song.mid');
    const line = page.getByText('Drop to open .mid and .midi files');
    await expect(line).toBeVisible();
    const fit = await page.evaluate(() => {
      const o = document.querySelector('.mt-drop')!;
      const s = getComputedStyle(o);
      const a = o.getBoundingClientRect();
      const b = document.querySelector('main')!.getBoundingClientRect();
      return { outline: `${s.outlineWidth} ${s.outlineStyle} ${s.outlineColor}`, same: [a.x - b.x, a.y - b.y, a.width - b.width, a.height - b.height] };
    });
    expect(fit).toEqual({ outline: '2px dashed rgb(122, 167, 255)', same: [0, 0, 0, 0] });
    await drag(page, 'drop', 'song.mid');
    await expect(line).toBeHidden();
    expect(await page.evaluate(() => (window as unknown as { opened: string[] }).opened)).toEqual(['song.mid']);
  });

  test('a dropped file the tool can’t read: the status bar says what it opens', async ({ page }) => {
    await mount(page);
    await drag(page, 'dragenter', 'photo.png');
    await drag(page, 'drop', 'photo.png');
    await expect(page.locator('#status-message')).toHaveText('Error: Score opens .mid and .midi files.');
    await expect(page.locator('#status-message')).toHaveAttribute('data-error', '');
  });
});
