import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import { build, type Rolldown } from 'vite';

// The site has no page that shows GrooveStrip on its own, so the real component is bundled here and mounted with
// page.setContent; the spec needs no server.
const src = (p: string) => fileURLToPath(new URL(`../packages/ui/src/${p}`, import.meta.url));

async function bundle(): Promise<string> {
  const out = await build({
    configFile: false,
    logLevel: 'silent',
    build: {
      write: false,
      minify: false,
      lib: { entry: src('groove.ts'), formats: ['iife'], name: 'MtGroove', fileName: 'groove' },
    },
  });
  const outputs = (Array.isArray(out) ? out : [out]) as Rolldown.RolldownOutput[];
  const chunk = outputs.flatMap((o) => o.output).find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('GrooveStrip bundle produced no script');
  return chunk.code;
}

// Importing groove.ts types would pull its CSS import into this Node-only project; the options are checked at runtime.
type Bundled = { MtGroove: { GrooveStrip: new (host: HTMLElement, opts: object) => unknown } };
type Num = { text: string | null; box: number[]; ink: number[] };
type Line = { width: number; nums: Num[] };

const WIDTH = 320;
const STEPS = 16;

/** Mounts a staggered strip in a 320 px container and returns, per number line, its width and each number's boxes. */
async function measure(page: Page, offsets: number[][]): Promise<Line[]> {
  const script = await bundle();
  const css = ['tokens.css', 'groove.css'].map((f) => readFileSync(src(f), 'utf8')).join('\n');
  await page.setContent(
    `<!doctype html><html><head><style>${css}\nbody { margin: 0; background: var(--frame-0); }</style></head>` +
      `<body><div id="host" style="width: ${WIDTH}px"></div></body></html>`,
  );
  await page.addScriptTag({ content: script });
  return page.evaluate(
    ({ steps, offsets }) => {
      const { GrooveStrip } = (window as unknown as Bundled).MtGroove;
      new GrooveStrip(document.getElementById('host')!, {
        steps,
        beats: [0, 4, 8, 12],
        rows: offsets.map((offsetMs, i) => ({
          id: `r${i}`,
          label: `Row ${i + 1}`,
          velocity: offsetMs.map(() => 100),
          offsetMs,
          hits: offsetMs.map(() => 1),
        })),
        show: 'both',
        numbers: 'staggered',
        stepLabels: null,
        table: { caption: 'Groove', rowHeader: 'Voice' },
        toleranceMs: 20,
        empty: 'No hits',
      });
      return [...document.querySelectorAll<HTMLElement>('.nums.stagger')].map((line) => ({
        width: line.getBoundingClientRect().width,
        nums: [...line.querySelectorAll<HTMLElement>('.num')].map((n) => {
          const range = document.createRange();
          range.selectNodeContents(n);
          const box = n.getBoundingClientRect();
          const text = range.getBoundingClientRect();
          return { text: n.textContent, box: [box.left, box.right], ink: [text.left, text.right] };
        }),
      }));
    },
    { steps: STEPS, offsets },
  );
}

function check(lines: Line[], rows: number) {
  // Two lines per row, eight numbers each.
  expect(lines).toHaveLength(rows * 2);
  const pairs = lines.flatMap((line) =>
    line.nums.slice(1).map((b, i) => {
      const a = line.nums[i]!;
      return { where: `${a.text} | ${b.text}`, box: b.box[0]! - a.box[1]!, text: b.ink[0]! - a.ink[1]! };
    }),
  );
  const widest = Math.max(...lines.flatMap((l) => l.nums.map((n) => n.ink[1]! - n.ink[0]!)));
  const first = lines[0]!.nums[0]!.box;
  const min = (k: 'box' | 'text') => Math.min(...pairs.map((p) => p[k])).toFixed(2);
  test.info().annotations.push({
    type: 'measured',
    description:
      `cell ${(lines[0]!.width / STEPS).toFixed(2)} px, box ${(first[1]! - first[0]!).toFixed(2)} px, ` +
      `widest text ${widest.toFixed(2)} px, min box gap ${min('box')} px, min text gap ${min('text')} px`,
  });
  for (const p of pairs) {
    expect(p.box, `box gap ${p.where}`).toBeGreaterThanOrEqual(4 - 0.01);
    expect(p.text, `text gap ${p.where}`).toBeGreaterThanOrEqual(2);
  }
  for (const line of lines) {
    expect(line.nums).toHaveLength(STEPS / 2);
    const cell = line.width / STEPS;
    for (const n of line.nums) {
      const w = n.box[1]! - n.box[0]!;
      expect(Math.abs(w - (2 * cell - 4)), `box width ${w} for ${n.text}, cell ${cell}`).toBeLessThanOrEqual(0.5);
    }
  }
}

test.describe('GrooveStrip staggered numbers at 320 px', () => {
  test.use({ baseURL: undefined });

  test('neighbours on a line keep a gap: boxes 2 cells − 4 px, text never touching', async ({ page }) => {
    // Signed ms up to two digits on every step, with the widest pair (-99 next to -99) on one line (steps 6 and 8).
    const offsets = [
      [15, 20, -18, 13, -9, -99, 15, -99, -18, 13, -9, 99, 15, 20, -18, 13],
      [-45, 13, 18, -60, 20, 15, -9, 13, 99, -13, 18, 20, -15, 9, 13, 87],
    ];
    check(await measure(page, offsets), offsets.length);
  });

  // Known gap: a three-digit number (4 characters at 12 px --font-num) is wider than its 23 px box at 320 px with the
  // 96 px name column: about 28.1 px in Windows' monospace and 28.9 px in the Linux fallback CI uses. Next to a
  // two-digit number its text keeps only 2.4 px (Windows) or 1.7 px (CI, run 49265054934), and two three-digit
  // neighbours overlap, since their centres are 27 px apart. Needs wider cells (a narrower --mt-groove-name-w or a
  // wider panel) or a different layout.
  test.fixme('three-digit numbers keep a text gap to their neighbours', async ({ page }) => {
    const offsets = [
      [15, 20, -18, 13, -9, 100, 15, 20, -18, 13, -9, 100, 15, 20, -18, 13],
      [-100, 13, 100, -18, 20, 15, -9, 100, 13, -100, 18, 20, -15, 9, 100, -13],
    ];
    check(await measure(page, offsets), offsets.length);
  });
});
