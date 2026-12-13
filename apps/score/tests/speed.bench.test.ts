/**
 * Score's acceptance bar (proposal §10, MVP): a 32-bar, 4-staff recording transcribes and renders in under 2 seconds
 * on a normal laptop. Wall-clock time on a busy machine varies, so this is skipped in `npm test` and verify; run it on
 * a quiet one with BENCH=1 (PowerShell: $env:BENCH=1; npx vitest run apps/score/tests/speed.bench.test.ts).
 */
import { expect, test } from 'vitest';
import * as F from '../../../tests/fixtures/build';
import { engraver, file, run } from '../../../tests/helpers';

/** 32 bars of bass 16ths, held keys chords, a lead in 8ths and drums: four staves, as a real band take. */
function take(): Uint8Array {
  const n: F.N[] = [];
  for (let b = 0; b < 32; b++) {
    const s = b * 1920;
    for (let i = 0; i < 16; i++) n.push({ ch: 0, p: [40, 43, 45, 47][(b + i) % 4], on: s + i * 120, len: 60, v: i % 4 ? 80 : 115 });
    [57, 60, 64].forEach((p) => n.push({ ch: 1, p: p + (b % 4), on: s, len: 1900, v: 70 }));
    for (let i = 0; i < 8; i++) n.push({ ch: 2, p: 72 + ((b * 3 + i) % 7), on: s + i * 240, len: 200, v: 90 });
    for (let i = 0; i < 8; i++) n.push({ ch: 9, p: 42, on: s + i * 240, len: 20, v: 80 });
    n.push({ ch: 9, p: 36, on: s, len: 20, v: 100 }, { ch: 9, p: 38, on: s + 960, len: 20, v: 100 });
  }
  return F.smf(n, { names: { 0: 'Bass', 1: 'Keys', 2: 'Lead', 9: 'Drums' } });
}

test.skipIf(!process.env.BENCH)('32 bars, 4 staves: transcribe + render under 2 seconds', async () => {
  const e = await engraver();
  e.render(run(file(F.drumLoop())).score, { pageSize: 'A4', view: 'page' }); // warm up the engraver
  const t0 = performance.now();
  const score = run(file(take())).score;
  const g = e.render(score, { pageSize: 'A4', view: 'page' });
  const ms = performance.now() - t0;
  expect(score.measures.length).toBe(32);
  expect(score.parts.length).toBe(4);
  console.log(`32 bars × 4 staves: ${ms.toFixed(0)} ms, ${g.pages.length} pages`);
  expect(ms).toBeLessThan(2000);
});
