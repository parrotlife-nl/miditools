/**
 * Fixture convention (Core spec §5.5) for every file under tests/fixtures/, plus Score's transcription checked
 * against the expected values of the score cases.
 */
import { describe, expect, test } from 'vitest';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { env } from 'node:process';
import { parseMidi } from 'midi-file';
import { scoreCases } from './fixtures/build';
import { file, run } from './helpers';
import { chordText } from '@miditools/core';
import type { TranscriptionSettings } from '@miditools/notation';

const ROOT = decodeURIComponent(new URL('./fixtures', import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, '$1');
const join = (...parts: string[]) => parts.join('/');
/** Files in tests/fixtures/ that are not cases: helpers and docs. raw/ (top level only) holds live logs, which are JSON but not SMF cases. */
const NOT_CASES = new Set(['build.ts', 'README.md', 'expected.schema.json', 'practice/CONVENTIONS.md']);

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name).slice(ROOT.length + 1)],
  );
}

const all = walk(ROOT).filter((f) => !NOT_CASES.has(f));
const rawLogs = all.filter((f) => f.startsWith('raw/'));
const files = all.filter((f) => !f.startsWith('raw/'));
const has = new Set(files);
const isPerformance = (f: string) => /\.(take|expected|input\d+)\.mid$/.test(f);
const inputs = files.filter((f) => f.endsWith('.mid') && !isPerformance(f));
const base = (f: string) => f.replace(/(\.take|\.expected|\.input\d+)?\.mid$|\.expected\.json$/, '');

type Schema = Record<string, unknown>;
const schema = JSON.parse(readFileSync(join(ROOT, 'expected.schema.json'), 'utf8')) as Schema;

/** Just the JSON Schema keywords expected.schema.json uses; an unknown keyword fails so the two can't drift apart. */
function validate(v: unknown, s: Schema, path = '$'): string[] {
  const KNOWN = ['$schema', '$id', '$defs', '$ref', 'title', 'description', 'type', 'required', 'properties', 'additionalProperties', 'minProperties', 'anyOf', 'not', 'pattern', 'minLength', 'minimum', 'maximum', 'items', 'enum'];
  const unknown = Object.keys(s).filter((k) => !KNOWN.includes(k));
  if (unknown.length) return [`${path}: validator does not know ${unknown.join(', ')}`];
  if (typeof s.$ref === 'string') return validate(v, (schema.$defs as Record<string, Schema>)[s.$ref.replace('#/$defs/', '')], path);
  const errs: string[] = [];
  const typeOf = (x: unknown) => (x === null ? 'null' : Array.isArray(x) ? 'array' : Number.isInteger(x) ? 'integer' : typeof x);
  if (s.type) {
    const types = ([] as string[]).concat(s.type as string | string[]);
    const t = typeOf(v);
    if (!types.includes(t) && !(t === 'integer' && types.includes('number'))) return [`${path}: expected ${types.join('|')}, got ${t}`];
  }
  if (typeof v === 'string') {
    if (typeof s.minLength === 'number' && v.length < s.minLength) errs.push(`${path}: shorter than ${s.minLength}`);
    if (typeof s.pattern === 'string' && !new RegExp(s.pattern).test(v)) errs.push(`${path}: does not match ${s.pattern}`);
  }
  if (typeof v === 'number' && typeof s.minimum === 'number' && v < s.minimum) errs.push(`${path}: below ${s.minimum}`);
  if (typeof v === 'number' && typeof s.maximum === 'number' && v > s.maximum) errs.push(`${path}: above ${s.maximum}`);
  if (Array.isArray(s.enum) && !s.enum.includes(v)) errs.push(`${path}: not one of ${s.enum.join(', ')}`);
  if (Array.isArray(v) && s.items) v.forEach((x, i) => errs.push(...validate(x, s.items as Schema, `${path}[${i}]`)));
  if (v && typeof v === 'object' && !Array.isArray(v)) {
    const o = v as Record<string, unknown>;
    for (const k of (s.required as string[] | undefined) ?? []) if (!(k in o)) errs.push(`${path}: missing ${k}`);
    if (typeof s.minProperties === 'number' && Object.keys(o).length < s.minProperties) errs.push(`${path}: fewer than ${s.minProperties} properties`);
    const props = (s.properties as Record<string, Schema> | undefined) ?? {};
    for (const [k, x] of Object.entries(o)) {
      if (props[k]) errs.push(...validate(x, props[k], `${path}.${k}`));
      else if (s.additionalProperties === false) errs.push(`${path}: unexpected ${k}`);
      else if (s.additionalProperties && typeof s.additionalProperties === 'object') errs.push(...validate(x, s.additionalProperties as Schema, `${path}.${k}`));
    }
  }
  if (s.anyOf && !(s.anyOf as Schema[]).some((sub) => validate(v, sub, path).length === 0)) errs.push(`${path}: matches none of anyOf`);
  if (s.not && validate(v, s.not as Schema, path).length === 0) errs.push(`${path}: matches a forbidden form`);
  return errs;
}

/** Rules JSON Schema can't express (comparing two properties): an empty range or a section ending before it starts. */
function crossFieldErrors(exp: Record<string, unknown>): string[] {
  const errs: string[] = [];
  for (const [k, v] of Object.entries(exp)) {
    const r = v as { min?: unknown; max?: unknown };
    if (typeof r?.min === 'number' && typeof r?.max === 'number' && r.min > r.max) errs.push(`${k}: min > max`);
  }
  for (const sec of (exp.sections as { from: number; to: number }[] | undefined) ?? []) if (sec.from > sec.to) errs.push(`sections: from ${sec.from} > to ${sec.to}`);
  return errs;
}

const readExpected = (f: string) => JSON.parse(readFileSync(join(ROOT, f), 'utf8')) as { case: string; expect: Record<string, unknown> };

describe('fixture convention (Core spec §5.5)', () => {
  test('there are cases', () => expect(inputs.length).toBeGreaterThan(0));
  test('only case files sit in tests/fixtures/', () => {
    expect(files.filter((f) => !/\.(mid|expected\.json)$/.test(f))).toEqual([]);
  });
  test.each(inputs)('%s has an expected.json and parses as SMF', (f) => {
    expect(has.has(`${base(f)}.expected.json`)).toBe(true);
    const m = parseMidi(readFileSync(join(ROOT, f)));
    expect(m.tracks.length).toBeGreaterThan(0);
  });
  test.each(files.filter(isPerformance))('%s has its input .mid and parses as SMF', (f) => {
    expect(has.has(`${base(f)}.mid`)).toBe(true);
    expect(parseMidi(readFileSync(join(ROOT, f))).tracks.length).toBeGreaterThan(0);
  });
  test.each(rawLogs)('%s is a JSON live log', (f) => {
    expect(f).toMatch(/^raw\/[^/]+\.json$/);
    expect(() => JSON.parse(readFileSync(join(ROOT, f), 'utf8'))).not.toThrow();
  });
  test.each(files.filter((f) => f.endsWith('.expected.json')))('%s validates and names its case', (f) => {
    const doc = readExpected(f);
    expect(validate(doc, schema)).toEqual([]);
    expect(crossFieldErrors(doc.expect)).toEqual([]);
    expect(doc.case).toBe(base(f).split('/').pop());
    expect(has.has(`${base(f)}.mid`)).toBe(true);
  });
  test('cross-field rules catch empty ranges and backwards sections', () => {
    expect(crossFieldErrors({ a: { min: 3, max: 1 } })).toEqual(['a: min > max']);
    expect(crossFieldErrors({ sections: [{ from: 1, to: 8 }, { from: 9, to: 4 }] })).toEqual(['sections: from 9 > to 4']);
    expect(crossFieldErrors({ a: { min: 1, max: 1 }, sections: [{ from: 2, to: 2 }] })).toEqual([]);
  });
  test('the validator rejects malformed documents', () => {
    expect(validate({ case: 'x', description: 'd', source: 'generated', expect: { a: { value: 1 } } }, schema)).not.toEqual([]);
    expect(validate({ case: 'x', description: 'd', source: 'generated', expect: { a: { min: 1, tolerance: 2 } } }, schema)).not.toEqual([]);
    expect(validate({ case: 'X Y', description: 'd', source: 'generated', expect: { a: 1 } }, schema)).not.toEqual([]);
    expect(validate({ case: 'x', description: 'd', source: 'generated', expect: {} }, schema)).not.toEqual([]);
    expect(validate({ case: 'x', description: 'd', source: 'generated', expect: { a: { min: 1 }, b: { tonic: 'C' }, c: [1] } }, schema)).toEqual([]);
  });
  test('the validator knows the shared MIDAS keys (#9)', () => {
    const doc = (expect: Record<string, unknown>) => ({ case: 'x', description: 'd', source: 'midas#249', expect });
    const ok = doc({
      swing_grid: { hats: '16th', bass: '8th' },
      meter: '7/8',
      meter_grouping: [2, 2, 3],
      sections: [{ from: 1, to: 8, key: { tonic: 'D', mode: 'dorian' } }],
      chords: [{ bar: 1, beat: 1, symbol: 'Am7', numeral: 'i7' }, { bar: 2, beat: 3, symbol: 'C/E', numeral: 'III6' }, { bar: 3, beat: 1, symbol: 'Bdim', numeral: 'viio' }, { bar: 3, beat: 3, symbol: 'Bm7b5', numeral: 'vii7b5' }, { bar: 4, beat: 3, symbol: 'Bdim7', numeral: 'viio7' }, { bar: 5, beat: 1, symbol: 'C/G', numeral: 'I64' }, { bar: 5, beat: 3, symbol: 'G7/B', numeral: 'V65' }, { bar: 6, beat: 1, symbol: 'G7/D', numeral: 'V43' }, { bar: 6, beat: 3, symbol: 'G7/F', numeral: 'V42' }, { bar: 7, beat: 1, symbol: 'G/F', numeral: 'V2' }, { bar: 4, beat: 1, symbol: 'Bb', numeral: 'bVII' }],
      ghost_velocity_lt: 40,
      accent_velocity_gte: 100,
      ghosts: { snare: 6 },
      accents: { snare: { value: 4, tolerance: 0 } },
      offset_ms: { value: -10, tolerance: 2 },
    });
    expect(validate(ok, schema)).toEqual([]);
    for (const bad of [{ swing_grid: '32nd' }, { meter_grouping: [2, 0] }, { sections: [{ from: 1 }] }, { chords: [{ bar: 1, beat: 1, symbol: 'A♭m' }] }, { chords: [{ bar: 1, beat: 1, symbol: 'Am', numeral: 'im' }] }, { ghost_velocity_lt: 200 }])
      expect(validate(doc(bad), schema), JSON.stringify(bad)).not.toEqual([]);
  });
});

// Set FIXTURES_WRITE=1 to rewrite the score .mid files from tests/fixtures/build.ts after changing a builder.
describe('score fixtures match their builders', () => {
  test.each(Object.keys(scoreCases))('score/%s.mid', (name) => {
    const bytes = scoreCases[name]();
    const path = join(ROOT, 'score', `${name}.mid`);
    if (env.FIXTURES_WRITE) writeFileSync(path, bytes);
    expect(new Uint8Array(readFileSync(path))).toEqual(bytes);
  });
  test('every score .mid has a builder', () => {
    expect(inputs.filter((f) => f.startsWith('score/')).map((f) => base(f).slice(6)).sort()).toEqual(Object.keys(scoreCases).sort());
  });
});

const MAJOR_TONICS: Record<number, string> = { [-7]: 'Cb', [-6]: 'Gb', [-5]: 'Db', [-4]: 'Ab', [-3]: 'Eb', [-2]: 'Bb', [-1]: 'F', 0: 'C', 1: 'G', 2: 'D', 3: 'A', 4: 'E', 5: 'B', 6: 'F#', 7: 'C#' };
const MINOR_TONICS: Record<number, string> = { [-7]: 'Ab', [-6]: 'Eb', [-5]: 'Bb', [-4]: 'F', [-3]: 'C', [-2]: 'G', [-1]: 'D', 0: 'A', 1: 'E', 2: 'B', 3: 'F#', 4: 'C#', 5: 'G#', 6: 'D#', 7: 'A#' };

function matches(want: unknown, got: unknown): boolean {
  if (want && typeof want === 'object' && !Array.isArray(want)) {
    const w = want as Record<string, number>;
    if ('tolerance' in w) return typeof got === 'number' && Math.abs(got - w.value) <= w.tolerance;
    if ('min' in w || 'max' in w) return typeof got === 'number' && got >= (w.min ?? -Infinity) && got <= (w.max ?? Infinity);
  }
  return canonical(want) === canonical(got);
}

/** Key order is not meaningful in expected values ({tonic, mode} equals {mode, tonic}). */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`).join(',')}}`;
  return JSON.stringify(v ?? null);
}

describe('Score transcription against score/*.expected.json', () => {
  const cases = files.filter((f) => f.startsWith('score/') && f.endsWith('.expected.json'));
  test.each(cases)('%s', (f) => {
    const doc = readExpected(f);
    const bytes = new Uint8Array(readFileSync(join(ROOT, `${base(f)}.mid`)));
    const raw = file(bytes);
    // Same settings the app applies when a MIDI file is opened: meter and tempo from the file's start.
    const patch: Partial<TranscriptionSettings> = {};
    const m0 = raw.timing.meterMap?.find((m) => m.at === 0);
    if (m0) patch.meter = m0.meter;
    const t0 = raw.timing.tempoMap?.[0];
    if (t0) patch.bpm = Math.round(t0.bpm * 10) / 10;
    const { score } = run(raw, patch);
    const m = score.measures[0];
    const actual: Record<string, () => unknown> = {
      tempo_bpm: () => m.tempo,
      meter: () => `${m.meter.count}/${m.meter.unit}`,
      bars: () => score.measures.length,
      key: () => m.key && { tonic: (m.key.mode === 'minor' ? MINOR_TONICS : MAJOR_TONICS)[m.key.fifths], mode: m.key.mode },
      notes_total: () => parseMidi(bytes).tracks.flat().filter((e) => e.type === 'noteOn' && e.velocity > 0).length,
      // Straight is 50: the long note's share of a swung pair.
      swing_pct: () => Math.round((score.meta.swing ?? 0.5) * 1000) / 10,
      grid: () => m.grid,
      clefs: () => score.parts.map((p) => p.staves[0].clefs[0].clef),
      chords: () =>
        score.harmony.map((h) => ({ bar: h.measure + 1, beat: 1 + (h.at.n / h.at.d) * score.measures[h.measure].meter.unit, symbol: chordText(h.symbol, 'standard') })),
    };
    const mismatches: string[] = [];
    for (const [k, want] of Object.entries(doc.expect)) {
      if (!actual[k]) mismatches.push(`${k}: Score has no reading for this key`);
      else if (!matches(want, actual[k]())) mismatches.push(`${k}: want ${JSON.stringify(want)}, got ${JSON.stringify(actual[k]())}`);
    }
    expect(mismatches).toEqual([]);
  });
});
