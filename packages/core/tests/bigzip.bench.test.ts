/**
 * Speed of hashBlob (SHA-256 and CRC-32 together) over 512 MiB, in MB/s. Skipped in `npm test` and verify, since
 * time on a busy machine varies; run it on a quiet one with BENCH=1 (PowerShell: $env:BENCH=1; npx vitest run
 * packages/core/tests/bigzip.bench.test.ts). Below 100 MB/s a 2 GB backup takes over 20 s to hash.
 */
import { expect, test } from 'vitest';
import { hashBlob } from '@miditools/core';

test.skipIf(!process.env.BENCH)('hashBlob over 512 MiB in 1 MiB chunks', async () => {
  const MiB = 2 ** 20;
  const chunk = Uint8Array.from({ length: MiB }, (_, i) => (i * 131 + (i >> 10)) & 255);
  let left = 512;
  const blob = {
    stream: () =>
      new ReadableStream<Uint8Array>({
        pull(ctrl) {
          if (left-- > 0) ctrl.enqueue(chunk);
          else ctrl.close();
        },
      }),
  } as unknown as Blob;
  const t0 = performance.now();
  const d = await hashBlob(blob);
  const s = (performance.now() - t0) / 1000;
  console.log(`hashBlob: ${((512 * MiB) / 1e6 / s).toFixed(0)} MB/s (${s.toFixed(2)} s for 512 MiB)`);
  expect(d.size).toBe(512 * MiB);
}, 120_000);
