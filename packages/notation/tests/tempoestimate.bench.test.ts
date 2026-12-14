/**
 * Wall-clock cost of estimating the tempo of five minutes of steady 16ths: under 300 ms. Skipped in `npm test` and
 * verify, since time on a busy machine varies (tempoestimate.test.ts counts the work instead); run it on a quiet one
 * with BENCH=1 (PowerShell: $env:BENCH=1; npx vitest run packages/notation/tests/tempoestimate.bench.test.ts).
 */
import { expect, test } from 'vitest';
import type { RawRecording } from '@miditools/core';
import { estimateTempo } from '../src/transcribe/tempoestimate';

test.skipIf(!process.env.BENCH)('five minutes of steady 16ths at 140 are estimated in under 300 ms', () => {
  // 2800 16ths at 140 BPM (107.1 ms apart) from 1000 ms, accents on the beats and a low note on each downbeat.
  const sixteenth = 60000 / 140 / 4;
  const events = Array.from({ length: 175 * 16 }, (_, i) => {
    const t = 1000 + i * sixteenth;
    const p = i % 16 === 0 ? 40 : 60 + (i % 5);
    return [{ t, bytes: [0x90, p, i % 4 === 0 ? 105 : 70] }, { t: t + sixteenth * 1.6, bytes: [0x80, p, 0] }];
  })
    .flat()
    .sort((a, b) => a.t - b.t);
  const raw: RawRecording = { source: 'live', events, timing: { clock: false } };
  const t0 = performance.now();
  const e = estimateTempo(raw, { count: 4, unit: 4 })!;
  const ms = performance.now() - t0;
  console.log(`tempo estimate ${ms.toFixed(1)} ms`);
  expect(Math.abs(e.bpm - 140)).toBeLessThan(0.5);
  expect(ms).toBeLessThan(300);
});
