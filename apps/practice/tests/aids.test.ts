/** Wait mode, speed trainer, tempo range and loop passes (proposal §8, §9.4). */
import { describe, expect, test } from 'vitest';
import {
  atTempo,
  calibrate,
  chordsOf,
  clampTempoPct,
  judge,
  judgeWait,
  loopPass,
  nextTempoPct,
  passCutoff,
  sliceTake,
  startWait,
  waitStep,
  type ExpectedNote,
  type PlayedNote,
} from '../src/judge';

const exs = (list: [number, number][]): ExpectedNote[] => list.map(([t, key], id) => ({ id, t, key, bar: 1 }));
const pl = (t: number, key: number): PlayedNote => ({ t, key, velocity: 90 });

const keys = (part: ExpectedNote[]) => ({ drums: false, strictness: 'normal' as const, part });

describe('wait mode', () => {
  const part = exs([[0, 60], [480, 64], [480, 67], [960, 65]]);
  const chords = chordsOf(part);

  test('groups notes at the same time into chords', () => {
    expect(chords.map((c) => c.notes.map((n) => n.key))).toEqual([[60], [64, 67], [65]]);
    expect(chordsOf(exs([[0, 60], [5, 64], [20, 67]]), 10).map((c) => c.notes.length)).toEqual([2, 1]);
  });

  test('advances only when every note of the chord is played; wrong notes do not advance', () => {
    let s = startWait();
    const step = (key: number) => {
      const r = waitStep(chords, s, pl(0, key));
      s = r.state;
      return r.event.kind;
    };
    expect(step(60)).toBe('advance');
    expect(step(65)).toBe('wrong');
    expect(step(64)).toBe('partial');
    expect(step(64)).toBe('repeat');
    expect(s.index).toBe(1);
    expect(step(67)).toBe('advance');
    expect(step(65)).toBe('advance');
    expect(step(65)).toBe('done');
    expect(s.wrong.map((n) => n.key)).toEqual([65]);
  });

  test('a unison doubled in a chord is one note to play', () => {
    // {60, 60, 64} at 0: pressing 60 and 64 completes it, 2 of 2 notes, 100 %.
    const unison = exs([[0, 60], [0, 60], [0, 64]]);
    const r = judgeWait(chordsOf(unison), [pl(0, 60), pl(10, 64)], keys(unison));
    expect([r.advanced, r.done, r.expected, r.notesPct, r.score]).toEqual([1, true, 2, 100, 100]);
  });

  test('scores notes only: 100 × played / (expected + wrong), timing ignored', () => {
    // 4 expected; played all, very late, plus one wrong: 100 × 4 / 5 = 80.
    const r = judgeWait(chords, [pl(5000, 60), pl(6000, 61), pl(7000, 67), pl(7100, 64), pl(9000, 65)], keys(part));
    expect([r.advanced, r.done, r.wrong, r.notesPct, r.score]).toEqual([3, true, 1, 100, 80]);
    // Stopped before the end: 2 of 4 notes, nothing wrong.
    const stopped = judgeWait(chords, [pl(0, 60), pl(10, 64)], keys(part));
    expect([stopped.advanced, stopped.done, stopped.notesPct, stopped.score]).toEqual([1, false, 50, 50]);
  });
});

describe('wait mode drops what the pad filters drop (§9.3)', () => {
  // Kick 36, snare 38, hat 42. Normal strictness: the Close window is 45 ms; the retrigger window 8 ms.
  const hit = (t: number, key: number, velocity: number): PlayedNote => ({ t, key, velocity });
  const wait = (part: ExpectedNote[], played: PlayedNote[], drums = true, strictness: 'normal' | 'strict' = 'normal') =>
    judgeWait(chordsOf(part), played, { drums, strictness, part });
  const kinds = (r: ReturnType<typeof judgeWait>) => r.events.map((e) => e.kind);
  const KICK_SNARE = exs([[0, 36], [480, 38]]);

  test("crosstalk from a kick cannot play the next chord's snare", () => {
    // Kick 100 at 0 completes chord 1; snare 30 at 4 is 4 ms after a kept kick at 30 % of it; placed at chord 1 (0 ms)
    // + 4 = 4 ms on the part, 476 ms from the written snare (> 45): crosstalk, dropped. The snare is still awaited.
    const r = wait(KICK_SNARE, [hit(0, 36, 100), hit(4, 38, 30)]);
    expect([r.advanced, r.done, r.wrong, r.state.index]).toEqual([1, false, 0, 1]);
    expect(kinds(r)).toEqual(['advance', 'filtered']);
    // Crosstalk onto a voice the part never plays (hat 20 at 3) is dropped too, not wrong.
    expect(wait(KICK_SNARE, [hit(0, 36, 100), hit(3, 42, 20)]).wrong).toBe(0);
    // The written snare played later still advances: 2 of 2, 100.
    const ok = wait(KICK_SNARE, [hit(0, 36, 100), hit(4, 38, 30), hit(2000, 38, 90)]);
    expect([ok.advanced, ok.done, ok.wrong, ok.score]).toEqual([2, true, 0, 100]);
  });

  test('a ghost snare written with the kick is kept and plays its part of the chord', () => {
    // Chord 1 is kick + snare at 0: the snare 30 at 4 is placed at 4, the written snare at 0 is within 45: kept.
    const r = wait(exs([[0, 36], [0, 38], [480, 38]]), [hit(0, 36, 100), hit(4, 38, 30)]);
    expect([r.advanced, r.wrong, r.state.index]).toEqual([1, 0, 1]);
    expect(kinds(r)).toEqual(['partial', 'advance']);
  });

  test("the Close window is measured on the part's timeline, at the take's strictness", () => {
    // Snare written 40 ms after the kick (its own chord); the kick played late at 5000, the snare 30 at 5004 sits at
    // 0 + 4 = 4 on the part: 36 ms from the written snare. Kept at Normal (45 ms), dropped at Strict (27 ms).
    const part = exs([[0, 36], [40, 38]]);
    const played = [hit(5000, 36, 100), hit(5004, 38, 30)];
    expect(wait(part, played).advanced).toBe(2);
    expect(wait(part, played, true, 'strict').advanced).toBe(1);
  });

  test('a loud second hit (> 50 %) or one more than 8 ms later is a real note', () => {
    // 51 > 50 % of 100: kept, plays the next snare as today.
    expect(wait(KICK_SNARE, [hit(0, 36, 100), hit(4, 38, 51)]).advanced).toBe(2);
    // Exactly 50 % at exactly 8 ms: crosstalk (both bounds inclusive).
    expect(wait(KICK_SNARE, [hit(0, 36, 100), hit(8, 38, 50)]).advanced).toBe(1);
    // 9 ms after the kick: past the window, kept.
    expect(wait(KICK_SNARE, [hit(0, 36, 100), hit(9, 38, 30)]).advanced).toBe(2);
  });

  test('a double trigger on one pad cannot play the next note of that pad', () => {
    // Kick at 0 and at 480; the second kick hit 5 ms after the first (≤ 8) is a double trigger: dropped.
    const r = wait(exs([[0, 36], [480, 36]]), [hit(0, 36, 100), hit(5, 36, 100)]);
    expect([r.advanced, r.wrong]).toEqual([1, 0]);
    expect(kinds(r)).toEqual(['advance', 'filtered']);
    // 9 ms after: a real second hit, as today.
    expect(wait(exs([[0, 36], [480, 36]]), [hit(0, 36, 100), hit(9, 36, 100)]).advanced).toBe(2);
  });

  test('a keys part has no crosstalk rule: a soft note right after another is played', () => {
    // 60 at 0, 64 at 480; 64 at 30 % of 60's velocity 4 ms later still plays the next chord.
    const r = wait(exs([[0, 60], [480, 64]]), [hit(0, 60, 100), hit(4, 64, 30)], false);
    expect([r.advanced, r.done, r.wrong]).toEqual([2, true, 0]);
  });
});

describe('speed trainer and tempo', () => {
  test('a pass scoring at least 90 raises the tempo 5 points, up to 100', () => {
    expect(nextTempoPct(70, 90)).toBe(75);
    expect(nextTempoPct(70, 89.99)).toBe(70);
    expect(nextTempoPct(97, 100)).toBe(100);
    expect(nextTempoPct(100, 100)).toBe(100);
    expect(nextTempoPct(110, 100)).toBe(110);
    expect(nextTempoPct(70, null)).toBe(70);
  });

  test('tempo stays within 25–120 %', () => {
    expect(clampTempoPct(10)).toBe(25);
    expect(clampTempoPct(25)).toBe(25);
    expect(clampTempoPct(120)).toBe(120);
    expect(clampTempoPct(150)).toBe(120);
    expect(() => clampTempoPct(NaN)).toThrow(RangeError);
  });

  test('windows stay in ms at a slower tempo', () => {
    // At 50 % the note at 500 moves to 1000; a 30 ms late note is close, as at 100 %.
    const e = atTempo(exs([[0, 60], [500, 62]]), 50);
    expect(e.map((n) => n.t)).toEqual([0, 1000]);
    expect(judge(e, calibrate([pl(0, 60), pl(1030, 62)], 0), { drums: false, precisionFloorMs: 0, barStarts: [0] }).notes.map((n) => n.grade)).toEqual(['on', 'close']);
  });

  test('loop passes: each pass its own take, split halfway between passes', () => {
    // Loop of 2 notes at 0 and 1000, 2000 ms long. At 80 %: 0, 1250; ends at 2500. Cutoff (1250 + 2500 + 0) / 2 = 1875.
    const loop = { expected: exs([[0, 60], [1000, 62]]), barStarts: [0] };
    const p1 = loopPass(loop, 2000, 80, 0);
    expect([p1.expected.map((n) => n.t), p1.end, passCutoff(p1)]).toEqual([[0, 1250], 2500, 1875]);
    // An early first note of pass 2 (2490) and a late last note of pass 1 (1280) stay in their own pass.
    const take = calibrate([pl(0, 60), pl(1280, 62), pl(2490, 60)], 0);
    const r1 = judge(p1.expected, sliceTake(take, -Infinity, passCutoff(p1)), { drums: false, precisionFloorMs: 0, barStarts: p1.barStarts });
    expect(r1.notes.map((n) => n.offsetMs)).toEqual([0, 30]);
    const p2 = loopPass(loop, 2000, nextTempoPct(80, r1.summary.score), p1.end);
    expect(p2.tempoPct).toBe(80); // credit 1.7 / 2 = 85 < 90
    expect(p2.barStarts).toEqual([2500]);
    expect(judge(p2.expected, sliceTake(take, passCutoff(p1), Infinity), { drums: false, precisionFloorMs: 0, barStarts: p2.barStarts }).notes[0].offsetMs).toBe(-10);
  });
});
