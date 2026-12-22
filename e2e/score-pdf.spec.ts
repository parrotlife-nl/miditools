import { expect, test, type Page } from '@playwright/test';
import { inflateSync } from 'node:zlib';
import { smf } from '../tests/fixtures/build';

// Proposal §11: the PDF prints correctly on A4 and Letter. 32 bars of 4 staves give more than one page, so page
// numbers are checked too.
const long = () =>
  smf(
    [0, 1, 2, 3].flatMap((ch) => Array.from({ length: 32 * 4 }, (_, i) => ({ ch, p: 48 + ch * 7 + (i % 5), on: i * 480, len: 450 }))),
    { names: { 0: 'Bass', 1: 'Cello', 2: 'Viola', 3: 'Violin' } },
  );

type M = [number, number, number, number, number, number];
const mul = (a: M, b: M): M => [a[0] * b[0] + a[1] * b[2], a[0] * b[1] + a[1] * b[3], a[2] * b[0] + a[3] * b[2], a[2] * b[1] + a[3] * b[3], a[4] * b[0] + a[5] * b[2] + b[4], a[4] * b[1] + a[5] * b[3] + b[5]];
const at = (m: M, x: number, y: number) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];

/**
 * Where a page's content stream draws, in points from the bottom-left corner: the points of painted paths and the
 * origins of text, through the transformation matrices. Clipping paths (ended with `n`) draw nothing and are left
 * out, and so is text set in `footerSize`, the page number, which belongs in the bottom margin. `fromForms` counts
 * the points that came from form XObjects (the music glyphs), so a test can tell the glyphs were really followed.
 *
 * Only what jsPDF and svg2pdf write is handled: no T* TD ' " text operators, no image XObjects, no unescaped
 * parentheses inside strings, and text is measured at its origin, not its glyph extents.
 */
function inkBounds(pdf: Pdf, content: string, footerSize: number) {
  const b = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity, fromForms: 0 };
  const add = ([x, y]: number[]) => ((b.minX = Math.min(b.minX, x)), (b.maxX = Math.max(b.maxX, x)), (b.minY = Math.min(b.minY, y)), (b.maxY = Math.max(b.maxY, y)));
  run(pdf, content, [1, 0, 0, 1, 0, 0], footerSize, add, () => b.fromForms++);
  return b;
}

function run(pdf: Pdf, content: string, start: M, footerSize: number, add: (p: number[]) => void, onForm: () => void) {
  const tokens = content.match(/\((?:\\.|[^\\)])*\)|\[|\]|\/[^\s/[\]()<>]+|<[0-9a-fA-F\s]*>|[^\s/[\]()<>]+/g) ?? [];
  let ctm: M = start;
  let name = '';
  const stack: M[] = [];
  let tm: M = [1, 0, 0, 1, 0, 0];
  let size = 0;
  let path: number[][] = [];
  let ops: number[] = [];
  for (const t of tokens) {
    const n = Number(t);
    if (t !== '' && !Number.isNaN(n)) {
      ops.push(n);
      continue;
    }
    if (t.startsWith('/')) {
      name = t.slice(1);
      continue;
    }
    const o = ops;
    ops = [];
    switch (t) {
      case 'q': stack.push(ctm); break;
      case 'Q': ctm = stack.pop() ?? ctm; break;
      case 'cm': ctm = mul(o.slice(-6) as M, ctm); break;
      case 'm': case 'l': path.push(at(ctm, o[0], o[1])); break;
      case 'c': for (let i = 0; i < 6; i += 2) path.push(at(ctm, o[i], o[i + 1])); break;
      case 'v': case 'y': for (let i = 0; i < 4; i += 2) path.push(at(ctm, o[i], o[i + 1])); break;
      case 're': for (const [dx, dy] of [[0, 0], [o[2], 0], [0, o[3]], [o[2], o[3]]]) path.push(at(ctm, o[0] + dx, o[1] + dy)); break;
      case 'S': case 's': case 'f': case 'F': case 'f*': case 'B': case 'B*': case 'b': case 'b*': path.forEach(add); path = []; break;
      case 'n': path = []; break;
      case 'BT': tm = [1, 0, 0, 1, 0, 0]; break;
      case 'Tf': size = o[o.length - 1]; break;
      case 'Tm': tm = o.slice(-6) as M; break;
      case 'Td': tm = mul([1, 0, 0, 1, o[0], o[1]], tm); break;
      case 'Tj': case 'TJ': if (size !== footerSize) add(at(mul(tm, ctm), 0, 0)); break;
      // A form XObject (svg2pdf draws each music glyph as one): its own stream, through its matrix.
      case 'Do': {
        const form = pdf.forms.get(name);
        if (form) run(pdf, form.content, mul(form.matrix, ctm), footerSize, (p) => (add(p), onForm()), onForm);
        break;
      }
    }
  }
}

interface Pdf {
  text: string;
  /** Per page: its MediaBox in points and its content stream. */
  pages: { box: number[]; content: string }[];
  /** Form XObjects by resource name. */
  forms: Map<string, { matrix: M; content: string }>;
  /** Every content stream, pages and forms. */
  content: string;
}

/** Just enough of a PDF for these checks: jsPDF writes plain objects, one shared resource dictionary, Flate streams. */
function readPdf(bytes: Buffer): Pdf {
  const text = bytes.toString('latin1');
  const objs = new Map<string, { dict: string; content: string }>();
  for (const m of text.matchAll(/(\d+) 0 obj\s*<<([^]*?)>>\s*(stream\r?\n)?/g)) {
    let content = '';
    if (m[3]) {
      const start = m.index! + m[0].length;
      content = inflateSync(bytes.subarray(start, text.indexOf('endstream', start))).toString('latin1');
    }
    objs.set(m[1], { dict: m[2], content });
  }
  const nums = (s: string) => s.trim().split(/\s+/).map(Number);
  // In the order of the page tree's /Kids, which is the reading order.
  const kids = [.../\/Kids \[([^\]]*)\]/.exec(text)![1].matchAll(/(\d+) 0 R/g)].map((k) => objs.get(k[1])!);
  const pages = kids.map((o) => ({ box: nums(/\/MediaBox \[([^\]]+)\]/.exec(o.dict)![1]), content: objs.get(/\/Contents (\d+) 0 R/.exec(o.dict)![1])!.content }));
  const forms = new Map<string, { matrix: M; content: string }>();
  const xo = /\/XObject <<([^>]*)>>/.exec(text)?.[1] ?? '';
  for (const [, name, num] of xo.matchAll(/\/(\S+) (\d+) 0 R/g)) {
    const o = objs.get(num)!;
    forms.set(name, { matrix: nums(/\/Matrix \[([^\]]+)\]/.exec(o.dict)?.[1] ?? '1 0 0 1 0 0') as M, content: o.content });
  }
  return { text, pages, forms, content: [...objs.values()].map((o) => o.content).join('\n') };
}

async function savePdf(page: Page, size: 'A4' | 'Letter') {
  await page.locator('#inspector select').first().selectOption(size);
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Save PDF' }).click()]);
  await expect(page.locator('#status-message')).toContainText(new RegExp(`PDF saved \\((\\d+) pages, ${size}\\)`));
  expect(dl.suggestedFilename()).toBe('Quartet.pdf');
  return readPdf(Buffer.concat(await (await dl.createReadStream()).toArray()));
}

test('the PDF has A4 and Letter pages, 15 mm margins, the title and page numbers', async ({ page }) => {
  await page.goto('/score/');
  await page.locator('input[type=file]').setInputFiles({ name: 'Quartet.mid', mimeType: 'audio/midi', buffer: Buffer.from(long()) });
  await expect(page.locator('#score g.note').first()).toBeAttached({ timeout: 30_000 });
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  await page.getByRole('menu', { name: 'Export' }).getByRole('menuitem', { name: 'Score as PDF…' }).click();

  // 1 mm = 72 / 25.4 pt: A4 210 × 297 mm, Letter 8.5 × 11 in.
  const sizes = { A4: [595.28, 841.89], Letter: [612, 792] } as const;
  for (const size of ['A4', 'Letter'] as const) {
    const pdf = await savePdf(page, size);
    expect(pdf.text.startsWith('%PDF-')).toBe(true);
    expect(pdf.pages.length).toBeGreaterThan(1);
    // Everything but the page number stays inside the 15 mm margins (§5.7); 1 pt of tolerance for stroke ends.
    const margin = (15 * 72) / 25.4;
    pdf.pages.forEach(({ box: [x, y, w, h], content }, i) => {
      expect([x, y]).toEqual([0, 0]);
      expect(w).toBeCloseTo(sizes[size][0], 0);
      expect(h).toBeCloseTo(sizes[size][1], 0);
      // The page's number, in 10 pt text centred 8 mm above the bottom edge (bar numbers are text too, so the size
      // and place are what tell a page number apart).
      const num = / 10 Tf\n[^\n]*\n[^\n]*\n([\d.]+) ([\d.]+) Td\n\((\d+)\) Tj/.exec(content);
      expect(num?.[3]).toBe(String(i + 1));
      expect(Math.abs(Number(num![1]) - w / 2)).toBeLessThan(10);
      expect(Number(num![2])).toBeCloseTo((8 * 72) / 25.4, 0);
      const ink = inkBounds(pdf, content, 10);
      expect(ink.fromForms).toBeGreaterThan(100);
      expect(ink.minX).toBeGreaterThanOrEqual(margin - 1);
      expect(ink.minY).toBeGreaterThanOrEqual(margin - 1);
      expect(ink.maxX).toBeLessThanOrEqual(w - margin + 1);
      expect(ink.maxY).toBeLessThanOrEqual(h - margin + 1);
      // A full page's systems run from margin to margin (the last page's short final system may not).
      if (i < pdf.pages.length - 1) expect(ink.maxX - ink.minX).toBeGreaterThan(w - 2 * margin - 30);
    });
    expect(pdf.text).toContain('/Title (Quartet)');
    // The header carries the title.
    expect(pdf.content).toContain('(Quartet) Tj');
    // The notation is vector drawing, not an empty page: many path operations per page.
    expect((pdf.content.match(/ c\n| l\n| re\n/g) ?? []).length).toBeGreaterThan(200 * pdf.pages.length);
  }
});
