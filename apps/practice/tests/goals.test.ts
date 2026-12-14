/**
 * Material of the user-goal end-to-end tests (proposal §17): the builder matches the committed files, each case's
 * expected.json fits the material (Core spec §5.5), and each take played live through the simulated player on a
 * virtual clock and judged gives the values of its expected.json. e2e/practice-goals.spec.ts plays the same takes
 * through the page.
 */
import { VirtualClock, createPlayer, performanceSpread, verdict } from '@miditools/core';
import { describe, expect, test } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import { env } from 'node:process';
import { barStarts, expectedNotes, playedFromMessages, takeEvents } from '../src/files';
import { atTempo, calibrate, judge, loopPass, nextTempoPct, passCutoff, perBar, perKey, sliceTake, worstBars, type TakeResult } from '../src/judge';
import { loopPart } from '../src/loop';
import { BARS, DRUMS_CH, BASS_CH, TRACKS, barStartMs, goalCases, goalSong, materialProblems, type GoalCase } from './goals.build';

const DIR = decodeURIComponent(new URL('../../../tests/fixtures/practice', import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, '$1');
const read = (f: string) => new Uint8Array(readFileSync(`${DIR}/${f}`));
const json = (o: unknown) => new TextEncoder().encode(`${JSON.stringify(o, null, 2)}\n`);
const ORIGIN = 5000;

function playLive(take: Uint8Array) {
  const clock = new VirtualClock(0);
  const player = createPlayer({ clock });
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

function readings(r: TakeResult): Record<string, unknown> {
  const s = r.summary;
  const keys = perKey(r);
  const byKey = <T>(f: (k: (typeof keys)[number]) => T) => Object.fromEntries(keys.map((k) => [String(k.key), f(k)]));
  const bars = perBar(r);
  return {
    on: s.grades.on,
    close: s.grades.close,
    off: s.grades.off,
    missed: s.grades.missed,
    extras: s.extras,
    score: s.score,
    notes_pct: s.notesPct,
    push_pull_ms: s.pushPullMs,
    spread_ms: s.spreadMs,
    verdict: s.verdict?.verdict,
    bars: bars.length,
    bars_below_100: Object.fromEntries(
      bars.filter((b) => b.credit < b.expected + b.extras).map((b) => [String(b.bar), { score: (100 * b.credit) / (b.expected + b.extras), missed: b.missed }]),
    ),
    worst_ranges: worstBars(r, 4, 3).map((w) => [w.from, w.to]),
    notes_by_key: byKey((k) => k.matched),
    push_pull_by_key: byKey((k) => k.pushPullMs),
    spread_by_key: byKey((k) => k.spreadMs),
    verdict_by_key: Object.fromEntries(
      keys.map((k) => {
        const offsets = r.notes.filter((n) => n.expected.key === k.key && n.offsetMs !== null).map((n) => n.offsetMs!);
        if (!offsets.length) return [String(k.key), null];
        const sp = performanceSpread(offsets);
        return [String(k.key), verdict('performance-spread', sp.spread, { samples: sp.n, precisionFloorMs: 0 }).verdict];
      }),
    ),
  };
}

function run(c: GoalCase, song: Uint8Array, take: Uint8Array): Record<string, unknown> {
  const s = c.settings;
  const part = s.roles.Bass === 'play' ? { tracks: [TRACKS.bass], channels: [BASS_CH] } : { tracks: [TRACKS.drums], channels: [DRUMS_CH] };
  const expected = expectedNotes(song, part);
  const starts = barStarts(song);
  const played = calibrate(playLive(take), s.latency_ms);
  const opts = { precisionFloorMs: 0, drums: s.roles.Bass !== 'play' };
  if (!s.loop) {
    const k = 100 / s.tempo_pct;
    return readings(judge(atTempo(expected, s.tempo_pct), played, { ...opts, barStarts: starts.map((b) => b * k) }));
  }
  const span = { start: barStartMs(s.loop.from), end: barStartMs(s.loop.to + 1) };
  const loop = loopPart(expected, starts, { from: s.loop.from - 1, to: s.loop.to - 1 }, span);
  const n = (c.expect.tempo_pcts as number[]).length;
  const out: Record<string, unknown> = { tempo_pcts: [], missed: 0, extras: 0 };
  let pct = s.tempo_pct;
  let origin = 0;
  let from = -Infinity;
  for (let i = 0; i < n; i++) {
    const pass = loopPass(loop, s.loop.ms, pct, origin);
    const to = i === n - 1 ? Infinity : passCutoff(pass);
    const r = judge(pass.expected, sliceTake(played, from, to), { ...opts, barStarts: pass.barStarts });
    (out.tempo_pcts as number[]).push(pct);
    out[`score_pass${i + 1}`] = r.summary.score;
    out.missed = (out.missed as number) + r.summary.grades.missed;
    out.extras = (out.extras as number) + r.summary.extras;
    pct = nextTempoPct(pct, r.summary.score);
    origin = pass.end;
    from = to;
  }
  out.next_tempo_pct = pct;
  return out;
}

describe('practice user goals: the song', () => {
  test('its bars start where the two tempos put them', () => {
    const starts = barStarts(goalSong());
    expect(starts).toHaveLength(BARS);
    expect(starts.map((t) => Math.round(t * 1000) / 1000)).toEqual(Array.from({ length: BARS }, (_, i) => barStartMs(i + 1)));
  });
});

describe.each(Object.entries(goalCases))('practice/%s', (name, c) => {
  // The fixture convention wants an input per case: every goal case's is the same song. How the take is played
  // (roles, mode, tempo, latency, loop, tap test) goes with the expected values as `setup`.
  const doc = { case: name, description: c.description, source: 'generated', expect: { setup: c.settings, ...c.expect } };

  test('expected.json fits the material (Core spec §5.5)', () => {
    expect(materialProblems(c)).toEqual([]);
  });

  test('files match the builder', () => {
    const song = goalSong();
    const take = c.take();
    // Core spec §5.5: a case is only rendered once its expected.json fits the material.
    if (env.FIXTURES_WRITE && !materialProblems(c).length) {
      writeFileSync(`${DIR}/${name}.mid`, song);
      writeFileSync(`${DIR}/${name}.take.mid`, take);
      writeFileSync(`${DIR}/${name}.expected.json`, json(doc));
    }
    expect(read(`${name}.mid`)).toEqual(song);
    expect(read(`${name}.take.mid`)).toEqual(take);
    expect(JSON.parse(readFileSync(`${DIR}/${name}.expected.json`, 'utf8'))).toEqual(doc);
  });

  test('the take, played live through the simulated player, gives the expected values', () => {
    const { setup: _, ...want } = JSON.parse(readFileSync(`${DIR}/${name}.expected.json`, 'utf8')).expect as Record<string, Want>;
    expect(check(run(c, read(`${name}.mid`), read(`${name}.take.mid`)), want)).toEqual([]);
  });
});
