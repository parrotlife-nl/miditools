/**
 * Practice fixtures (proposal §17): each case's builder matches its files, and each `<case>.take.mid` played live
 * through the simulated player on a virtual clock and judged gives the values of `<case>.expected.json`.
 */
import { VirtualClock, createPlayer } from '@miditools/core';
import { describe, expect, test } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import { env } from 'node:process';
import { barStarts, expectedNotes, playedFromMessages, takeEvents, tempoMapOf } from '../src/files';
import {
  calibrate,
  chordSpreads,
  chordsOf,
  judge,
  judgeGrid,
  judgeWait,
  loopPass,
  nextTempoPct,
  passCutoff,
  perKey,
  sliceTake,
  worstBars,
  type TakeResult,
} from '../src/judge';
import { practiceCases, type PracticeCase } from './fixtures.build';

const DIR = decodeURIComponent(new URL('../../../tests/fixtures/practice', import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, '$1');
const read = (f: string) => new Uint8Array(readFileSync(`${DIR}/${f}`));
const json = (o: unknown) => new TextEncoder().encode(`${JSON.stringify(o, null, 2)}\n`);

/** Where the take starts on the performance clock: anywhere but 0, so nothing depends on it. */
const ORIGIN = 5000;

/** Plays the take through the simulated player on a virtual clock; returns what arrived, on the take's timeline. */
function playLive(c: PracticeCase, take: Uint8Array) {
  const clock = new VirtualClock(0);
  const player = createPlayer({ ...c.player, clock });
  const got: { t: number; data: number[] }[] = [];
  const off = player.addListener((m) => got.push({ t: m.timeStamp - ORIGIN, data: [...m.data] }));
  const events = takeEvents(take);
  player.play(events, ORIGIN);
  clock.advanceTo(ORIGIN + Math.max(...events.map((e) => e.t)) + 1000);
  off();
  return playedFromMessages(got);
}

type Want = { value: number; tolerance: number } | unknown;
function check(actual: Record<string, unknown>, want: Record<string, Want>, path = ''): string[] {
  const errs: string[] = [];
  for (const [k, w] of Object.entries(want)) {
    const got = actual[k];
    const at = path + k;
    if (w && typeof w === 'object' && !Array.isArray(w) && 'tolerance' in w) {
      const { value, tolerance } = w as { value: number; tolerance: number };
      if (typeof got !== 'number' || Math.abs(got - value) > tolerance) errs.push(`${at}: want ${value} ± ${tolerance}, got ${got}`);
    } else if (w && typeof w === 'object' && !Array.isArray(w)) {
      errs.push(...check((got ?? {}) as Record<string, unknown>, w as Record<string, Want>, `${at}.`));
    } else if (JSON.stringify(got) !== JSON.stringify(w)) errs.push(`${at}: want ${JSON.stringify(w)}, got ${JSON.stringify(got)}`);
  }
  return errs;
}

function readings(r: TakeResult, part: 'keys' | 'drums'): Record<string, unknown> {
  const s = r.summary;
  const keys = perKey(r);
  const byKey = (f: (k: (typeof keys)[number]) => number | null) => Object.fromEntries(keys.map((k) => [String(k.key), f(k)]));
  return {
    on: s.grades.on,
    close: s.grades.close,
    off: s.grades.off,
    missed: s.grades.missed,
    extras: s.extras,
    filtered: s.filtered,
    score: s.score,
    notes_pct: s.notesPct,
    push_pull_ms: s.pushPullMs,
    spread_ms: s.spreadMs,
    verdict: s.verdict?.verdict,
    chord_spreads_ms: chordSpreads(r, part).map((c) => c.spreadMs),
    push_pull_by_key: byKey((k) => k.pushPullMs),
    spread_by_key: byKey((k) => k.spreadMs),
    velocity_by_key: byKey((k) => k.meanVelocity),
    worst_bar: worstBars(r, 1)[0]?.from ?? null,
  };
}

function run(c: PracticeCase, input: Uint8Array, take: Uint8Array): Record<string, unknown> {
  const played = playLive(c, take);
  const m = c.mode;
  // The simulated player has exact timestamps and no latency.
  const opts = { precisionFloorMs: 0, drums: m.kind === 'part' && !!m.drums };
  switch (m.kind) {
    case 'part':
      return readings(judge(expectedNotes(input), calibrate(played, 0), { ...opts, barStarts: barStarts(input) }), m.drums ? 'drums' : 'keys');
    case 'grid':
      return readings(judgeGrid(calibrate(played, 0), { ...opts, subdivision: m.subdivision, tempoMap: tempoMapOf(input) }), 'drums');
    case 'wait': {
      const w = judgeWait(chordsOf(expectedNotes(input)), played, { drums: false, strictness: 'normal', part: expectedNotes(input) });
      return { advanced: w.advanced, done: w.done, wrong: w.wrong, notes_pct: w.notesPct, score: w.score };
    }
    case 'loop': {
      const loop = { expected: expectedNotes(input), barStarts: barStarts(input) };
      const take = calibrate(played, 0);
      const out: Record<string, unknown> = { tempo_pcts: [], missed: 0, extras: 0 };
      let pct = m.startPct;
      let origin = 0;
      let from = -Infinity;
      for (let k = 0; k < m.passes; k++) {
        const pass = loopPass(loop, m.loopMs, pct, origin);
        const to = k === m.passes - 1 ? Infinity : passCutoff(pass);
        const r = judge(pass.expected, sliceTake(take, from, to), { ...opts, barStarts: pass.barStarts });
        (out.tempo_pcts as number[]).push(pct);
        out[`score_pass${k + 1}`] = r.summary.score;
        out.missed = (out.missed as number) + r.summary.grades.missed;
        out.extras = (out.extras as number) + r.summary.extras;
        pct = nextTempoPct(pct, r.summary.score);
        origin = pass.end;
        from = to;
      }
      out.next_tempo_pct = pct;
      return out;
    }
  }
}

describe.each(Object.entries(practiceCases))('practice/%s', (name, c) => {
  const input = c.input();
  const take = c.take();
  const doc = { case: name, description: c.description, source: 'generated', expect: c.expect };

  test('files match the builder', () => {
    if (env.FIXTURES_WRITE) {
      writeFileSync(`${DIR}/${name}.mid`, input);
      writeFileSync(`${DIR}/${name}.take.mid`, take);
      writeFileSync(`${DIR}/${name}.expected.json`, json(doc));
    }
    expect(read(`${name}.mid`)).toEqual(input);
    expect(read(`${name}.take.mid`)).toEqual(take);
    expect(JSON.parse(readFileSync(`${DIR}/${name}.expected.json`, 'utf8'))).toEqual(doc);
  });

  test('the take, played live through the simulated player, gives the expected values', () => {
    const want = JSON.parse(readFileSync(`${DIR}/${name}.expected.json`, 'utf8')).expect as Record<string, Want>;
    expect(check(run(c, read(`${name}.mid`), read(`${name}.take.mid`)), want)).toEqual([]);
  });
});
