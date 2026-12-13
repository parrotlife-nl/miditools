/** The notation view's colours on the score paper reach the 4.5:1 contrast of Core §7 / DESIGN.md (WCAG formula). */
import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';

const read = (rel: string) => readFileSync(`${process.cwd()}/${rel}`, 'utf8');
const css = read('apps/practice/src/app.css');
const tokens = read('packages/ui/src/tokens.css');

/** Every `--name: value;` declaration, the app's after the tokens. */
const vars = new Map<string, string>();
for (const src of [tokens, css]) for (const m of src.matchAll(/(--[\w-]+):\s*([^;]+);/g)) vars.set(m[1], m[2].trim());

type Rgb = [number, number, number];

/** Splits at commas outside parentheses. */
function args(s: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = '';
  for (const c of s) {
    if (c === '(') depth++;
    if (c === ')') depth--;
    if (c === ',' && depth === 0) {
      out.push(cur.trim());
      cur = '';
    } else cur += c;
  }
  out.push(cur.trim());
  return out;
}

/** A colour from a hex, a var() or a `color-mix(in srgb, A, B p%)`: sRGB channels mixed linearly, as CSS does. */
function colour(v: string): Rgb {
  v = v.trim();
  const hex = /^#([0-9a-f]{6})$/i.exec(v);
  if (hex) return [0, 2, 4].map((i) => parseInt(hex[1].slice(i, i + 2), 16)) as Rgb;
  const ref = /^var\((--[\w-]+)\)$/.exec(v);
  if (ref) {
    const def = vars.get(ref[1]);
    if (def === undefined) throw new Error(`no ${ref[1]}`);
    return colour(def);
  }
  const mix = /^color-mix\((.*)\)$/.exec(v);
  if (!mix) throw new Error(`can't read colour ${v}`);
  const [space, a, bp] = args(mix[1]);
  if (space !== 'in srgb') throw new Error(`mix space ${space}`);
  const pm = /^(.*)\s+(\d+(?:\.\d+)?)%$/.exec(bp);
  if (!pm) throw new Error(`mix needs the second colour's share: ${bp}`);
  const p = Number(pm[2]) / 100;
  const ca = colour(a);
  const cb = colour(pm[1]);
  return ca.map((x, i) => x * (1 - p) + cb[i] * p) as Rgb;
}

function luminance(c: Rgb): number {
  const [r, g, b] = c.map((x) => {
    const s = x / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: Rgb, b: Rgb): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

describe('notation colours on the paper', () => {
  test('the contrast formula: black on white is 21:1, #777777 on white just under 4.5:1 (4.48)', () => {
    expect(contrast([0, 0, 0], [255, 255, 255])).toBeCloseTo(21, 5);
    expect(contrast([0x77, 0x77, 0x77], [255, 255, 255])).toBeCloseTo(4.48, 2);
  });

  test.each(['--nt-on', '--nt-close', '--nt-off', '--nt-missed', '--nt-extra'])('%s is at least 4.5:1 on the paper', (name) => {
    expect(vars.has(name)).toBe(true);
    expect(contrast(colour(`var(${name})`), colour('var(--paper)'))).toBeGreaterThanOrEqual(4.5);
  });

  test('the score and its legend use those colours, never the screen grades', () => {
    for (const rule of ['.nt-score g.nt-on', '.nt-score g.nt-close', '.nt-score g.nt-off', '.nt-score g.nt-missed', '.nt-extra', '.lg-nt-dot', '.lg-nt-diamond', '.lg-nt-ring']) {
      const body = new RegExp(`^${rule.replace(/\./g, '\\.')}\\s*\\{([^}]*)\\}`, 'm').exec(css)?.[1] ?? '';
      expect(body, rule).toMatch(/var\(--nt-/);
    }
  });
});
