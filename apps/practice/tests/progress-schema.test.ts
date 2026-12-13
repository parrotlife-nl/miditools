/**
 * The .mtprogress file against its schema (profiles/schemas/mtprogress.schema.json). Core's schema checker doesn't
 * know this schema yet, so this walks it here: types, const and enum, required keys, and every key a closed object
 * (additionalProperties: false) doesn't list. One exported file holds every kind of kept take: a plain take, a loop
 * pass, a take against the grid and a Wait take, each with the bars written as Practice writes them.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import type { ExpectedNote } from '../src/judge';
import { parseProgress, progressFile } from '../src/progress/exports';
import type { FullTake, TakeMeta, TakeSummary } from '../src/progress/record';

type Schema = Record<string, unknown>;
const SCHEMA_URL = new URL('../../../profiles/schemas/mtprogress.schema.json', import.meta.url);
const SCHEMA = JSON.parse(readFileSync(decodeURIComponent(SCHEMA_URL.pathname).replace(/^\/([A-Za-z]:)/, '$1'), 'utf8')) as Schema;

const typeOf = (v: unknown) => (v === null ? 'null' : Array.isArray(v) ? 'array' : Number.isInteger(v) ? 'integer' : typeof v);
const isType = (v: unknown, t: string) => typeOf(v) === t || (t === 'number' && typeOf(v) === 'integer');

function resolve(ref: string): Schema {
  if (!ref.startsWith('#/')) throw new Error(`only local refs: ${ref}`);
  return ref
    .slice(2)
    .split('/')
    .reduce<Schema>((s, k) => s[k] as Schema, SCHEMA);
}

/** Every place `v` breaks `s`, with its path. */
function problems(v: unknown, s: Schema, at = '$'): string[] {
  if (s.$ref) return problems(v, resolve(s.$ref as string), at);
  const out: string[] = [];
  if (s.type !== undefined) {
    const types = ([] as string[]).concat(s.type as string | string[]);
    if (!types.some((t) => isType(v, t))) return [`${at}: ${typeOf(v)} is not ${types.join(' or ')}`];
  }
  if ('const' in s && v !== s.const) out.push(`${at}: not ${JSON.stringify(s.const)}`);
  if (s.enum && !(s.enum as unknown[]).includes(v)) out.push(`${at}: ${JSON.stringify(v)} is not one of ${JSON.stringify(s.enum)}`);
  if (typeof v === 'number' && typeof s.minimum === 'number' && v < s.minimum) out.push(`${at}: ${v} < ${s.minimum}`);
  if (typeof v === 'number' && typeof s.maximum === 'number' && v > s.maximum) out.push(`${at}: ${v} > ${s.maximum}`);
  if (Array.isArray(v) && s.items) v.forEach((x, i) => out.push(...problems(x, s.items as Schema, `${at}[${i}]`)));
  if (typeOf(v) === 'object') {
    const o = v as Record<string, unknown>;
    const props = (s.properties ?? {}) as Record<string, Schema>;
    for (const k of (s.required ?? []) as string[]) if (!(k in o)) out.push(`${at}: missing ${k}`);
    for (const [k, x] of Object.entries(o)) {
      if (k in props) out.push(...problems(x, props[k], `${at}.${k}`));
      else if (s.additionalProperties === false) out.push(`${at}: ${k} is not allowed`);
      else if (typeof s.additionalProperties === 'object') out.push(...problems(x, s.additionalProperties as Schema, `${at}.${k}`));
    }
  }
  if (s.anyOf) {
    const each = (s.anyOf as Schema[]).map((b) => problems(v, b, at));
    if (!each.some((p) => !p.length)) out.push(`${at}: matches none of anyOf (${each.map((p) => p.join(', ')).join(' | ')})`);
  }
  return out;
}

const META: TakeMeta = { id: 'plain', date: '2026-12-01T10:00:00.000Z', mode: 'notes', wait: false, strictness: 'normal', tempoPct: 100, pass: null, partial: false };
const EXPECTED: ExpectedNote[] = [
  { id: 0, t: 0, key: 60, bar: 1, beatPos: 1, track: 0 },
  { id: 1, t: 500, key: 62, bar: 1, beatPos: 2, track: 0 },
];
const PLAYED = { played: [{ t: 30, key: 60, velocity: 100 }], releases: [{ t: 280, key: 60 }], latencyMs: 20, precisionFloorMs: 0 };
const FOUR: [number, number][] = [
  [4, 4],
  [4, 4],
];

/** Two bars at 120 BPM in 4/4: bars at 0 and 2000 ms, the piece ends at 4000. */
const PLAIN: FullTake = {
  ...META,
  drums: false,
  meters: FOUR,
  data: { input: { kind: 'part', expected: EXPECTED, barStarts: [0, 2000], from: -Infinity, to: Infinity, until: null }, bars: { first: 1, starts: [0, 2000], end: 4000 }, ...PLAYED },
};
/** Pass 2 of a loop of bars 2–3, stopped at 3000 ms: bar 1 lies before the pass, so its start is -Infinity. */
const LOOP: FullTake = {
  ...META,
  id: 'loop',
  pass: 2,
  partial: true,
  drums: false,
  meters: [...FOUR, [3, 4]],
  data: {
    input: { kind: 'part', expected: EXPECTED, barStarts: [-Infinity, 0, 2000], from: -50, to: 3500, until: 3000 },
    bars: { first: 2, starts: [0, 2000], end: 3500 },
    ...PLAYED,
  },
};
const GRID: FullTake = { ...META, id: 'grid', mode: 'timing', drums: true, meters: [], data: { input: { kind: 'grid', subdivision: '16th', bpm: 90 }, bars: null, ...PLAYED } };
const WAIT: FullTake = { ...META, id: 'wait', wait: true, drums: false, meters: FOUR, data: { input: { kind: 'wait', expected: EXPECTED, chords: 2 }, bars: null, ...PLAYED } };

const summary = (t: FullTake, over: Partial<TakeSummary>): TakeSummary => {
  const { data: _d, drums: _r, meters: _m, ...meta } = t;
  return { ...meta, score: 80, notesPct: 100, pushPullMs: 4, spreadMs: 9, verdict: 'tight', bars: [{ bar: 1, score: 80, missed: 0 }], groupBy: 'track', groups: [{ name: 'Piano', notes: 2, pushPullMs: 4, spreadMs: 9 }], ...over };
};
const HASH = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
const PIECE = `${HASH}|0:0`;

function exported(): string {
  return progressFile(
    {
      pieces: [
        { key: PIECE, name: 'scale.mid', takes: [summary(PLAIN, {}), summary(LOOP, {}), summary(WAIT, { score: null, pushPullMs: null, spreadMs: null, verdict: null })] },
        { key: 'grid|16th', name: 'Grid, 16ths', takes: [summary(GRID, { groupBy: 'voice', verdict: 'short' })] },
      ],
      takes: [PLAIN, LOOP, WAIT].map((take) => ({ piece: PIECE, take })).concat([{ piece: 'grid|16th', take: GRID }]),
      settings: [{ file: HASH, roles: { '0:0': 'play', '1:9': 'backing' }, view: 'falling', strictness: 'strict' }],
    },
    '2026-12-13T10:00:00.000Z',
  );
}

describe('.mtprogress against its schema', () => {
  test('an export with every kind of take has only keys and values the schema allows', () => {
    expect(problems(JSON.parse(exported()), SCHEMA)).toEqual([]);
  });

  test('the walk itself finds a key the schema doesn’t allow, and a missing one', () => {
    const v = JSON.parse(exported());
    v.takes[0].take.data.extra = 1;
    delete v.takes[1].take.data.played;
    expect(problems(v, SCHEMA)).toEqual(['$.takes[0].take.data: extra is not allowed', '$.takes[1].take.data: missing played']);
  });

  test('damaged bars fail the schema and are refused on import, each with its reason', () => {
    const cases: [bars: unknown, reason: string][] = [
      [{ first: 0, starts: [0], end: null }, 'takes[0] has damaged bars'],
      [{ first: 1, starts: [0, 'x'], end: null }, 'takes[0] has damaged bars'],
      [{ first: 1, starts: [0], end: 'soon' }, 'takes[0] has damaged bars'],
      [{ first: 1.5, starts: [0], end: null }, 'takes[0] has damaged bars'],
      [{ first: 1, end: null }, 'takes[0] has damaged bars'],
      [[0, 2000], 'takes[0] has damaged bars'],
    ];
    for (const [bars, reason] of cases) {
      const v = JSON.parse(exported());
      v.takes[0].take.data.bars = bars;
      expect(problems(v, SCHEMA).length, JSON.stringify(bars)).toBeGreaterThan(0);
      expect(() => parseProgress(JSON.stringify(v)), JSON.stringify(bars)).toThrow(reason);
    }
    const missing = JSON.parse(exported());
    delete missing.takes[0].take.data.bars;
    expect(problems(missing, SCHEMA)).toEqual(['$.takes[0].take.data: missing bars']);
    expect(() => parseProgress(JSON.stringify(missing))).toThrow('takes[0] has damaged bars');
  });

  test('settings name their view: falling notes or notation; any other is refused on import', () => {
    const v = JSON.parse(exported());
    v.settings[0].view = 'notation';
    expect(parseProgress(JSON.stringify(v)).settings[0].view).toBe('notation');
    v.settings[0].view = 'sideways';
    expect(() => parseProgress(JSON.stringify(v))).toThrow('settings[0] is damaged');
  });

  test('an export with view "notation" passes the schema, and another view does not', () => {
    const v = JSON.parse(exported());
    v.settings[0].view = 'notation';
    expect(problems(v, SCHEMA)).toEqual([]);
    v.settings[0].view = 'sideways';
    expect(problems(v, SCHEMA).length).toBeGreaterThan(0);
  });
});
