/**
 * Wall-clock cost of a live snapshot late in a dense 60-minute session: under 20 ms on average, so the worker's
 * 100 ms budget leaves room for drawing. Skipped in `npm test` and verify, since time on a busy machine varies; run it
 * on a quiet one with BENCH=1 (PowerShell: $env:BENCH=1; npx vitest run apps/analyzer/tests/speed.bench.test.ts).
 */
import { expect, test } from 'vitest';
import { AnalysisEngine, type EngineInput } from '../src/engine';
import { denseSession, endMs } from './dense-session';

/** 60 minutes at 120 BPM. */
const BARS = 1800;
const END_MS = endMs(BARS);

test.skipIf(!process.env.BENCH)('a live snapshot in the last 2 minutes of a 60-minute session takes under 20 ms on average', () => {
  const events = denseSession(BARS);
  const engine = new AnalysisEngine({ window: 'all' });
  let i = 0;
  const times: number[] = [];
  // Input in 100 ms chunks and a snapshot after each, as the worker does; timed over the last 2 minutes.
  for (let t = 0; t <= END_MS; t += 100) {
    const chunk: EngineInput[] = [];
    while (i < events.length && events[i].t <= t) chunk.push(events[i++]);
    engine.push(chunk);
    if (t < END_MS - 120000 && t % 10000 !== 0) continue;
    const a = performance.now();
    engine.snapshot(t);
    if (t >= END_MS - 120000) times.push(performance.now() - a);
  }
  const mean = times.reduce((x, y) => x + y, 0) / times.length;
  console.log(`mean snapshot ${mean.toFixed(2)} ms over ${times.length} snapshots`);
  expect(mean).toBeLessThan(20);
}, 120000);
