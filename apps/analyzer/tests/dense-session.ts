/** A dense session at 120 BPM (4 beats of 500 ms a bar), for the speed test and the snapshot benchmark. */
import type { EngineInput } from '../src/engine';

export const BEAT_MS = 500;
/** Where a session of this many bars ends. */
export const endMs = (bars: number) => bars * 4 * BEAT_MS;

/** Deterministic noise in [-1, 1). */
function noise(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2 ** 31 - 1;
  };
}

/** Clock, 16th hats, kick on the beat, snare on 2 and 4, an 8th bassline and a 4-bar chord cycle, sorted by time. */
export function denseSession(bars: number): EngineInput[] {
  const rnd = noise(7);
  const events: EngineInput[] = [{ port: 'seq', t: 0, bytes: [0xfa] }];
  for (let i = 0; i <= bars * 96; i++) events.push({ port: 'seq', t: (i * BEAT_MS) / 24, bytes: [0xf8] });
  const chords = [[48, 52, 55], [53, 57, 60], [55, 59, 62], [57, 60, 64]];
  for (let b = 0; b < bars; b++) {
    const t0 = b * 4 * BEAT_MS;
    for (let s = 0; s < 16; s++) {
      const t = t0 + (s * BEAT_MS) / 4 + 3 * rnd();
      events.push({ port: 'seq', t, bytes: [0x99, 42, 70 + (s % 4 === 0 ? 30 : 0)] }, { port: 'seq', t: t + 30, bytes: [0x89, 42, 0] });
      if (s % 4 === 0) events.push({ port: 'seq', t, bytes: [0x99, 36, 110] }, { port: 'seq', t: t + 30, bytes: [0x89, 36, 0] });
      if (s % 8 === 4) events.push({ port: 'seq', t, bytes: [0x99, 38, 100] }, { port: 'seq', t: t + 30, bytes: [0x89, 38, 0] });
      if (s % 2 === 0) events.push({ port: 'seq', t: t + 5, bytes: [0x92, 36 + (s % 3), 90] }, { port: 'seq', t: t + 200, bytes: [0x82, 36 + (s % 3), 0] });
    }
    for (const p of chords[b % 4]) events.push({ port: 'seq', t: t0, bytes: [0x90, p, 80] }, { port: 'seq', t: t0 + 4 * BEAT_MS - 10, bytes: [0x80, p, 0] });
  }
  return events.sort((a, b) => a.t - b.t);
}
