import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import JSZip from 'jszip';
import { build, type Rolldown } from 'vite';

// No page uses bigzip yet, so the module is bundled here and run in a blank page; the spec needs no server.
const src = fileURLToPath(new URL('../packages/core/src/files/bigzip.ts', import.meta.url));

async function bundle(): Promise<string> {
  const out = await build({
    configFile: false,
    logLevel: 'silent',
    build: {
      write: false,
      minify: false,
      lib: { entry: src, formats: ['iife'], name: 'MtBigzip', fileName: 'bigzip' },
    },
  });
  const outputs = (Array.isArray(out) ? out : [out]) as Rolldown.RolldownOutput[];
  const chunk = outputs.flatMap((o) => o.output).find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('bigzip bundle produced no script');
  return chunk.code;
}

type Api = Pick<typeof import('@miditools/core'), 'hashBlob' | 'zipBlob' | 'openZip'>;
const pattern = (n: number, seed: number) => Array.from({ length: n }, (_, i) => (i * seed + (i >> 9)) & 255);

test.describe('bigzip in the browser', () => {
  test.use({ baseURL: undefined });

  test('a zipBlob of real Files downloads and reads back with openZip', async ({ page }) => {
    const a = pattern(300_000, 7);
    const b = pattern(1234, 13);
    await page.setContent('<!doctype html><html><body><input type="file" id="in"></body></html>');
    await page.addScriptTag({ content: await bundle() });

    // Two real Files, hashed, zipped and offered as a download.
    const download = page.waitForEvent('download');
    const digests = await page.evaluate(
      async ({ a, b }) => {
        const { hashBlob, zipBlob } = (window as unknown as { MtBigzip: Api }).MtBigzip;
        const files = [
          { path: 'raw/files/ROLAND/TR-8S/KIT01.WAV', file: new File([new Uint8Array(a)], 'KIT01.WAV', { lastModified: Date.UTC(2024, 0, 1) }) },
          { path: 'raw/files/notes.txt', file: new File([new Uint8Array(b)], 'notes.txt') },
        ];
        let progress = 0;
        const entries = [];
        for (const f of files) entries.push({ path: f.path, data: f.file, digest: await hashBlob(f.file, { onBytes: (n) => (progress += n) }) });
        const zip = zipBlob(entries, { maxEntries: 10, maxBytes: 1 << 20 });
        const link = document.createElement('a');
        link.href = URL.createObjectURL(zip);
        link.download = 'backup.mtlib';
        document.body.append(link);
        link.click();
        return { progress, digests: entries.map((e) => e.digest) };
      },
      { a, b },
    );
    expect(digests.progress).toBe(301_234);
    expect(digests.digests.map((d) => d.size)).toEqual([300_000, 1234]);
    const sha = (x: number[]) => createHash('sha256').update(Uint8Array.from(x)).digest('hex');
    expect(digests.digests.map((d) => d.sha256)).toEqual([sha(a), sha(b)]);

    const path = await (await download).path();
    const saved = readFileSync(path);
    const j = await JSZip.loadAsync(saved);
    expect([...(await j.file('raw/files/ROLAND/TR-8S/KIT01.WAV')!.async('uint8array'))]).toEqual(a);
    expect([...(await j.file('raw/files/notes.txt')!.async('uint8array'))]).toEqual(b);

    // The downloaded file, picked again, is read with openZip.
    await page.setInputFiles('#in', path);
    const back = await page.evaluate(async () => {
      const { hashBlob, openZip } = (window as unknown as { MtBigzip: Api }).MtBigzip;
      const file = (document.getElementById('in') as HTMLInputElement).files![0]!;
      const r = await openZip(file, { maxEntries: 10, maxBytes: 1 << 20 });
      const out = [];
      for (const e of r.entries) {
        const blob = await r.blob(e);
        const streamed = new Uint8Array(await new Response(r.stream(e)).arrayBuffer());
        out.push({ ...e, bytes: [...new Uint8Array(await blob.arrayBuffer())], streamed: [...streamed], sha256: (await hashBlob(blob)).sha256 });
      }
      return out;
    });
    expect(back.map((e) => [e.path, e.size, e.method])).toEqual([
      ['raw/files/ROLAND/TR-8S/KIT01.WAV', 300_000, 'stored'],
      ['raw/files/notes.txt', 1234, 'stored'],
    ]);
    expect(back[0]!.bytes).toEqual(a);
    expect(back[0]!.streamed).toEqual(a);
    expect(back[1]!.bytes).toEqual(b);
    expect(back[1]!.streamed).toEqual(b);
    expect(back.map((e) => e.sha256)).toEqual(digests.digests.map((d) => d.sha256));
    expect(back.map((e) => e.crc32)).toEqual(digests.digests.map((d) => d.crc32));
  });
});
