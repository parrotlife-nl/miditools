/**
 * The .mtprogress file against its schema (profiles/schemas/mtprogress.schema.json), checked by core's validator. One
 * exported file holds every kind of kept take: a plain take, a loop pass, a take against the grid and a Wait take,
 * each with the bars written as Practice writes them.
 */
import { locatedSchemaProblems, schemaProblems } from '@miditools/core';
import { describe, expect, test } from 'vitest';
import type { ExpectedNote } from '../src/judge';
import { parseProgress, progressFile } from '../src/progress/exports';
import type { FullTake, TakeMeta, TakeSummary } from '../src/progress/record';

const problems = (v: unknown) => schemaProblems(v, 'mtprogress.schema.json');
/** Where the problems are, as core's dotted paths, so the tests don't depend on core's message wording. */
const paths = (v: unknown) => locatedSchemaProblems(v, 'mtprogress.schema.json').map((p) => p.path ?? '');
const under = (v: unknown, at: string) => paths(v).some((p) => p === at || p.startsWith(at + '.') || p.startsWith(at + '['));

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
    expect(problems(JSON.parse(exported()))).toEqual([]);
  });

  test('the validator finds a key the schema doesn’t allow, and a missing one', () => {
    const v = JSON.parse(exported());
    v.takes[0].take.data.extra = 1;
    delete v.takes[1].take.data.played;
    const found = problems(v);
    expect(found).toHaveLength(2);
    expect(found[0]).toContain('/takes[0]/take/data');
    expect(found[1]).toContain('/takes[1]/take/data');
    expect(found[1]).toContain('played');
  });

  test('damaged bars fail the schema and are refused on import, each with its reason', () => {
    const cases: unknown[] = [
      { first: 0, starts: [0], end: null },
      { first: 1, starts: [0, 'x'], end: null },
      { first: 1, starts: [0], end: 'soon' },
      { first: 1.5, starts: [0], end: null },
      { first: 1, end: null },
      [0, 2000],
    ];
    for (const bars of cases) {
      const v = JSON.parse(exported());
      v.takes[0].take.data.bars = bars;
      expect(under(v, 'takes[0].take.data'), JSON.stringify(bars)).toBe(true);
      expect(() => parseProgress(JSON.stringify(v)), JSON.stringify(bars)).toThrow('damaged');
    }
    const missing = JSON.parse(exported());
    delete missing.takes[0].take.data.bars;
    expect(paths(missing)).toEqual(['takes[0].take.data']);
    expect(() => parseProgress(JSON.stringify(missing))).toThrow('damaged');
  });

  test('settings name their view: falling notes or notation; any other is refused on import', () => {
    const v = JSON.parse(exported());
    v.settings[0].view = 'notation';
    expect(parseProgress(JSON.stringify(v)).settings[0].view).toBe('notation');
    v.settings[0].view = 'sideways';
    expect(paths(v)).toEqual(['settings[0].view']);
    expect(() => parseProgress(JSON.stringify(v))).toThrow('damaged');
  });

  test('an export with view "notation" passes the schema, and another view does not', () => {
    const v = JSON.parse(exported());
    v.settings[0].view = 'notation';
    expect(problems(v)).toEqual([]);
    v.settings[0].view = 'sideways';
    expect(problems(v).length).toBeGreaterThan(0);
  });
});
