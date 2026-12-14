import { createHash } from 'node:crypto';
import { crc32 as zlibCrc32 } from 'node:zlib';
import JSZip from 'jszip';
import { describe, expect, it, vi } from 'vitest';
import { caseClashes, crc32Blob, hashBlob, NATIVE_HASH_MAX, openZip, zipBlob, ZipPathError, type Digest, type ZipEntryIn } from '@miditools/core';
import { Crc32, Sha256, zipParts } from '../src/files/bigzip';

const enc = new TextEncoder();
const LIMITS = { maxEntries: 100000, maxBytes: 2 ** 32 };
const GiB = 2 ** 30;

const nodeSha = (d: Uint8Array) => createHash('sha256').update(d).digest('hex');
const crcOf = (d: Uint8Array) => {
  const c = new Crc32();
  c.update(d);
  return c.value;
};
const bytesOf = async (b: Blob) => new Uint8Array(await b.arrayBuffer());
async function readAll(s: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  return new Uint8Array(await new Response(s).arrayBuffer());
}
/** An entry whose digest is computed by Node, not by the code under test. */
const entry = (path: string, data: Uint8Array): ZipEntryIn => ({
  path,
  data,
  digest: { sha256: nodeSha(data), crc32: zlibCrc32(data), size: data.length },
});

describe('SHA-256 and CRC-32', () => {
  const million = enc.encode('a'.repeat(1_000_000));
  const vectors: [string, Uint8Array, string][] = [
    ['empty', new Uint8Array(0), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'],
    ['abc', enc.encode('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'],
    ['448 bits', enc.encode('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq'), '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1'],
    ['a million a', million, 'cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0'],
  ];
  it.each(vectors)('NIST vector: %s', async (_, data, hex) => {
    expect(nodeSha(data)).toBe(hex);
    const d = await hashBlob(new Blob([data as BlobPart]));
    expect(d.sha256).toBe(hex);
    expect(d.size).toBe(data.length);
  });

  it.each(vectors)('NIST vector through the streaming JS SHA-256 (larger blobs): %s', (_, data, hex) => {
    const s = new Sha256();
    s.update(data);
    expect(s.hex()).toBe(hex);
  });

  it('gives the same digest whatever the chunk size', () => {
    const data = Uint8Array.from({ length: 1000 }, (_, i) => (i * 37 + 11) & 255);
    const whole = nodeSha(data);
    for (const n of [1, 63, 64, 65]) {
      const s = new Sha256();
      const c = new Crc32();
      for (let i = 0; i < data.length; i += n) {
        s.update(data.subarray(i, i + n));
        c.update(data.subarray(i, i + n));
      }
      expect(s.hex(), `chunks of ${n}`).toBe(whole);
      expect(c.value, `chunks of ${n}`).toBe(zlibCrc32(data));
    }
  });

  it('hashes up to 64 MiB with WebCrypto and anything larger with the streaming JS SHA-256, same digests', async () => {
    expect(NATIVE_HASH_MAX).toBe(64 * 1024 * 1024);
    const digest = vi.spyOn(crypto.subtle, 'digest');
    try {
      const at = new Uint8Array(NATIVE_HASH_MAX).map((_, i) => (i * 31 + 7) & 255);
      const over = new Uint8Array(NATIVE_HASH_MAX + 1);
      over.set(at);
      over[NATIVE_HASH_MAX] = 0x5a;
      const a = await hashBlob(new Blob([at as BlobPart]));
      expect(digest).toHaveBeenCalledTimes(1);
      expect(a).toEqual({ sha256: nodeSha(at), crc32: zlibCrc32(at), size: NATIVE_HASH_MAX });
      const b = await hashBlob(new Blob([over as BlobPart]));
      expect(digest).toHaveBeenCalledTimes(1);
      expect(b).toEqual({ sha256: nodeSha(over), crc32: zlibCrc32(over), size: NATIVE_HASH_MAX + 1 });
    } finally {
      digest.mockRestore();
    }
  }, 60_000);

  it('CRC-32 of "123456789" is cbf43926', async () => {
    expect(crcOf(enc.encode('123456789'))).toBe(0xcbf43926);
    expect((await hashBlob(new Blob(['123456789']))).crc32).toBe(0xcbf43926);
    expect(crcOf(enc.encode('hello'))).toBe(0x3610a686);
  });

  it('onBytes gets each chunk, summing to the size', async () => {
    const parts = [new Uint8Array(70000), new Uint8Array(5), new Uint8Array(100000)];
    let sum = 0;
    const d = await hashBlob(new Blob(parts as BlobPart[]), { onBytes: (n) => (sum += n) });
    expect(sum).toBe(170005);
    expect(d.size).toBe(170005);
    expect(d.sha256).toBe(nodeSha(new Uint8Array(170005)));
  });

  it('stops when the signal aborts mid-stream, cancelling the read', async () => {
    let cancelled = false;
    let i = 0;
    const blob = {
      stream: () =>
        new ReadableStream<Uint8Array>({
          pull(ctrl) {
            if (i++ < 100) ctrl.enqueue(new Uint8Array(1000).fill(i));
            else ctrl.close();
          },
          cancel() {
            cancelled = true;
          },
        }),
    } as unknown as Blob;
    const ctl = new AbortController();
    let calls = 0;
    const p = hashBlob(blob, {
      signal: ctl.signal,
      onBytes: () => {
        if (++calls === 2) ctl.abort();
      },
    });
    await expect(p).rejects.toMatchObject({ name: 'AbortError' });
    expect(calls).toBe(2);
    expect(cancelled).toBe(true);
  });
});

// Expected CRCs come from Python's zlib.crc32, not from this code.
describe('crc32Blob', () => {
  it('matches zlib for known strings', async () => {
    expect(await crc32Blob(new Blob([]))).toBe(0);
    expect(await crc32Blob(new Blob(['123456789']))).toBe(0xcbf43926);
    expect(await crc32Blob(new Blob(['The quick brown fox jumps over the lazy dog']))).toBe(0x414fa339);
  });

  it('matches zlib across many chunks of odd lengths', async () => {
    // Bytes i & 0xff for i below 3 MiB + 5, split at lengths that aren't multiples of 4.
    const all = new Uint8Array(3 * 1024 * 1024 + 5);
    for (let i = 0; i < all.length; i++) all[i] = i & 0xff;
    const cuts = [0, 1, 7, 70001, 1048579, 2000003, all.length];
    const parts = cuts.slice(1).map((end, k) => all.subarray(cuts[k], end));
    let sum = 0;
    expect(await crc32Blob(new Blob(parts as BlobPart[]), { onBytes: (n) => (sum += n) })).toBe(0x746b46bc);
    expect(sum).toBe(all.length);
    expect(await crc32Blob(new Blob([new Uint8Array(1000003).fill(0x61)]))).toBe(0x141a12b5);
  });

  it('equals hashBlob\'s crc32', async () => {
    const data = new Uint8Array(200001).map((_, i) => (i * 31) & 0xff);
    expect(await crc32Blob(new Blob([data]))).toBe((await hashBlob(new Blob([data]))).crc32);
  });

  it('stops when the signal aborts mid-stream, cancelling the read', async () => {
    let cancelled = false;
    let i = 0;
    const blob = {
      stream: () =>
        new ReadableStream<Uint8Array>({
          pull(ctrl) {
            if (i++ < 100) ctrl.enqueue(new Uint8Array(1000).fill(i));
            else ctrl.close();
          },
          cancel() {
            cancelled = true;
          },
        }),
    } as unknown as Blob;
    const ctl = new AbortController();
    let calls = 0;
    const p = crc32Blob(blob, {
      signal: ctl.signal,
      onBytes: () => {
        if (++calls === 2) ctl.abort();
      },
    });
    await expect(p).rejects.toMatchObject({ name: 'AbortError' });
    expect(calls).toBe(2);
    expect(cancelled).toBe(true);
  });

  it('rejects at once with an already aborted signal', async () => {
    await expect(crc32Blob(new Blob(['x']), { signal: AbortSignal.abort() })).rejects.toMatchObject({ name: 'AbortError' });
  });
});

describe('caseClashes', () => {
  it('groups paths equal but for case, in input order', () => {
    expect(caseClashes(['a', 'B', 'A', 'b', 'c', 'a'])).toEqual([['a', 'A', 'a'], ['B', 'b']]);
    expect(caseClashes(['ROLAND/TR-8S/PTN01.PRM', 'roland/tr-8s/ptn01.prm', 'ROLAND/TR-8S/PTN02.PRM'])).toEqual([
      ['ROLAND/TR-8S/PTN01.PRM', 'roland/tr-8s/ptn01.prm'],
    ]);
    expect(caseClashes(['x', 'y'])).toEqual([]);
    expect(caseClashes([])).toEqual([]);
  });

  it('zipBlob refuses a name over 65,535 UTF-8 bytes, which the 16-bit length field would wrap', () => {
    const ok = 'a'.repeat(0xffff);
    expect(() => zipBlob([entry(ok, enc.encode('x'))], LIMITS)).not.toThrow();
    // 21,846 three-byte characters are 65,538 bytes though only 21,846 characters.
    for (const path of ['a'.repeat(0x10001), '\u20ac'.repeat(21846)]) {
      let err: unknown;
      try {
        zipBlob([entry(path, enc.encode('x'))], LIMITS);
      } catch (e) {
        err = e;
      }
      expect(err).toBeInstanceOf(ZipPathError);
      expect((err as ZipPathError).problems).toEqual([{ path, why: 'is longer than the 65535 bytes a ZIP name can hold' }]);
    }
  });

  it('zipBlob throws one ZipPathError with every unsafe path and clash', () => {
    const e = new Uint8Array(0);
    let err: unknown;
    try {
      zipBlob([entry('../x', e), entry('C:y', e), entry('Kick.wav', e), entry('kick.WAV', e), entry('ok', e), entry('dir/', e)], LIMITS);
    } catch (x) {
      err = x;
    }
    expect(err).toBeInstanceOf(ZipPathError);
    const z = err as ZipPathError;
    expect(z.problems).toEqual([
      { path: '../x', why: 'climbs out of its folder' },
      { path: 'C:y', why: 'names a drive' },
      { path: 'dir/', why: 'names a folder' },
    ]);
    expect(z.clashes).toEqual([['Kick.wav', 'kick.WAV']]);
  });
});

describe('zipBlob and openZip round trip', () => {
  it('3000 files in nested folders, about 40 MB, come back byte for byte', async () => {
    const files = Array.from({ length: 3000 }, (_, i) => {
      const size = (i * 7919) % 26000;
      const data = new Uint8Array(size);
      for (let j = 0; j < size; j++) data[j] = (i * 31 + j * 7 + (j >> 8)) & 255;
      return { path: `bank${i % 7}/kit${i % 11}/sub${i % 13}/file${i}.bin`, data };
    });
    expect(files.reduce((n, f) => n + f.data.length, 0)).toBeGreaterThan(38_000_000);
    const entries: ZipEntryIn[] = [];
    for (const f of files) {
      const blob = new Blob([f.data as BlobPart]);
      entries.push({ path: f.path, data: blob, digest: await hashBlob(blob) });
    }
    for (const [i, e] of entries.entries()) {
      expect(e.digest.crc32).toBe(zlibCrc32(files[i]!.data));
      if (i % 300 === 0) expect(e.digest.sha256).toBe(nodeSha(files[i]!.data));
    }
    const zip = zipBlob(entries, { maxEntries: 3000, maxBytes: 64 * 2 ** 20 });
    expect(zip.type).toBe('application/zip');
    const r = await openZip(zip, { maxEntries: 3000, maxBytes: 64 * 2 ** 20 });
    expect(r.entries.map((e) => e.path)).toEqual(files.map((f) => f.path));
    for (const [i, e] of r.entries.entries()) {
      const f = files[i]!;
      expect(e).toEqual({ path: f.path, size: f.data.length, method: 'stored', crc32: zlibCrc32(f.data) });
      const back = await r.blob(e);
      expect(await bytesOf(back)).toEqual(f.data);
      expect((await hashBlob(back)).sha256).toBe(entries[i]!.digest.sha256);
      if (i % 100 === 0) expect(await readAll(r.stream(e))).toEqual(f.data);
    }
  }, 300_000);

  it('dates come from modified, else the File, else 1980-01-01', async () => {
    const data = enc.encode('x');
    const t = new Date(2024, 4, 17, 13, 45, 30).getTime();
    const file = new File([data as BlobPart], 'f', { lastModified: new Date(2020, 0, 2, 3, 4, 6).getTime() });
    const zip = zipBlob(
      [
        { ...entry('a', data), modified: t },
        { path: 'b', data: file, digest: entry('b', data).digest },
        entry('c', data),
      ],
      LIMITS,
    );
    // ZIP stores local time as DOS fields: time = h<<11 | m<<5 | s/2, date = (y-1980)<<9 | month<<5 | day.
    // Each local header is 30 bytes + a 1-byte name + 1 byte of data; time at +10, date at +12.
    const v = new DataView(await zip.arrayBuffer());
    const at = (k: number) => [v.getUint16(k * 32 + 10, true), v.getUint16(k * 32 + 12, true)];
    expect(at(0)).toEqual([28079, 22705]); // 2024-05-17 13:45:30
    expect(at(1)).toEqual([6275, 20514]); // 2020-01-02 03:04:06
    expect(at(2)).toEqual([0, 33]); // 1980-01-01 00:00:00
  });
});

describe('interop with JSZip', () => {
  it('a zipBlob archive opens in JSZip with the same bytes', async () => {
    const a = enc.encode('{"schema":1}');
    const b = Uint8Array.from({ length: 5000 }, (_, i) => i & 255);
    const zip = zipBlob([entry('manifest.json', a), entry('raw/files/Ünïcode ✓.bin', b)], LIMITS);
    const j = await JSZip.loadAsync(await bytesOf(zip));
    expect(await j.file('manifest.json')!.async('uint8array')).toEqual(a);
    expect(await j.file('raw/files/Ünïcode ✓.bin')!.async('uint8array')).toEqual(b);
  });

  it('a deflated JSZip archive opens with openZip', async () => {
    const text = JSON.stringify({ files: Array.from({ length: 200 }, (_, i) => ({ path: `p${i}`, size: i })) });
    const bin = Uint8Array.from({ length: 70000 }, (_, i) => (i % 13) * 7);
    const j = new JSZip();
    j.file('manifest.json', text);
    j.file('raw/files/x.bin', bin);
    const data = await j.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
    const r = await openZip(new Blob([data as BlobPart]), LIMITS);
    // JSZip adds "raw/" and "raw/files/" folder entries; they are left out.
    expect(r.entries.map((e) => [e.path, e.method, e.size])).toEqual([
      ['manifest.json', 'deflated', enc.encode(text).length],
      ['raw/files/x.bin', 'deflated', 70000],
    ]);
    expect(await r.text(r.entries[0]!)).toBe(text);
    expect(await readAll(r.stream(r.entries[1]!))).toEqual(bin);
    expect(await bytesOf(await r.blob(r.entries[1]!))).toEqual(bin);
  });
});

type VPart = Uint8Array | { size: number; fill: number };

/** A Blob stand-in over parts generated on demand, so a 3 GiB archive costs no memory. */
function virtualBlob(parts: VPart[]) {
  const starts: number[] = [];
  let size = 0;
  for (const p of parts) {
    starts.push(size);
    size += p instanceof Uint8Array ? p.length : p.size;
  }
  const bytes = (a: number, b: number) => {
    if (b - a > 64 * 2 ** 20) throw new Error(`test reads ${b - a} bytes at once`);
    const out = new Uint8Array(b - a);
    parts.forEach((p, i) => {
      const s = starts[i]!;
      const e = s + (p instanceof Uint8Array ? p.length : p.size);
      const lo = Math.max(a, s);
      const hi = Math.min(b, e);
      if (lo >= hi) return;
      if (p instanceof Uint8Array) out.set(p.subarray(lo - s, hi - s), lo - a);
      else out.fill(p.fill, lo - a, hi - a);
    });
    return out;
  };
  // Blob.slice semantics: negative positions count from the end.
  const at = (x: number) => (x < 0 ? Math.max(0, size + x) : Math.min(x, size));
  return {
    size,
    slice(a = 0, b = size) {
      const lo = at(a);
      const hi = Math.max(lo, at(b));
      return {
        size: hi - lo,
        arrayBuffer: async () => bytes(lo, hi).buffer,
        stream: () => {
          let p = lo;
          return new ReadableStream<Uint8Array>({
            pull(ctrl) {
              if (p >= hi) return ctrl.close();
              const n = Math.min(2 ** 20, hi - p);
              ctrl.enqueue(bytes(p, p + n));
              p += n;
            },
          });
        },
      };
    },
  };
}

const fakeDigest = (size: number, crc32 = 0): Digest => ({ sha256: '0'.repeat(64), crc32, size });

describe('large archives without the memory', () => {
  it('reads an entry whose local header lies past 2^31', async () => {
    const filler = { size: 3 * GiB, fill: 0x55 };
    const hello = enc.encode('hello');
    const parts = zipParts(
      [
        { path: 'filler.bin', data: filler as unknown as Blob, digest: fakeDigest(3 * GiB, 0x12345678) },
        { path: 'after/hello.txt', data: hello, digest: fakeDigest(5, 0x3610a686) },
      ],
      { maxEntries: 2, maxBytes: 4 * GiB - 1 },
    );
    const zip = virtualBlob(parts as unknown as VPart[]);
    // Local header 30 + 10, 3 GiB of data, then the second local header at 3221225512, past 2^31.
    expect(zip.size).toBe(30 + 10 + 3 * GiB + 30 + 15 + 5 + 46 + 10 + 46 + 15 + 22);
    const r = await openZip(zip as unknown as Blob, { maxEntries: 2, maxBytes: 4 * GiB - 1 });
    expect(r.entries).toEqual([
      { path: 'filler.bin', size: 3 * GiB, method: 'stored', crc32: 0x12345678 },
      { path: 'after/hello.txt', size: 5, method: 'stored', crc32: 0x3610a686 },
    ]);
    expect(await r.text(r.entries[1]!)).toBe('hello');
    expect((await r.blob(r.entries[0]!)).size).toBe(3 * GiB);
  });

  it('refuses an entry or an archive of 4 GiB or more', () => {
    const big = { size: 2 ** 32 } as unknown as Blob;
    expect(() => zipBlob([{ path: 'big', data: big, digest: fakeDigest(2 ** 32) }], { maxEntries: 1, maxBytes: 2 ** 34 })).toThrow(
      'This ZIP file can\'t be made: "big" is 4 GiB or more, more than a ZIP file without ZIP64 can hold.',
    );
    const half = { size: 2.5 * GiB } as unknown as Blob;
    expect(() =>
      zipBlob(
        [
          { path: 'a', data: half, digest: fakeDigest(2.5 * GiB) },
          { path: 'b', data: half, digest: fakeDigest(2.5 * GiB) },
        ],
        { maxEntries: 2, maxBytes: 2 ** 34 },
      ),
    ).toThrow("This ZIP file can't be made: it would be 4 GiB or more, more than a ZIP file without ZIP64 can be.");
  });

  it('takes 65,534 entries and refuses 65,535', async () => {
    const empty = new Uint8Array(0);
    const d = fakeDigest(0, 0);
    const many = (n: number) => Array.from({ length: n }, (_, i) => ({ path: `f${i}`, data: empty, digest: d }));
    const zip = zipBlob(many(65534), LIMITS);
    const r = await openZip(zip, LIMITS);
    expect(r.entries.length).toBe(65534);
    expect(r.entries[65533]!.path).toBe('f65533');
    expect(() => zipBlob(many(65535), LIMITS)).toThrow('it would hold 65535 files, more than the 65534 a ZIP file without ZIP64 can hold');
  }, 120_000);
});

describe('zipBlob refusals', () => {
  const ten = new Uint8Array(10);
  it('refuses more entries or bytes than the limits', () => {
    expect(() => zipBlob([entry('a', ten), entry('b', ten), entry('c', ten)], { maxEntries: 2, maxBytes: 1000 })).toThrow(
      "This ZIP file can't be made: it would hold 3 files, more than the 2 allowed.",
    );
    
    const meg = new Uint8Array(2 ** 20);
    expect(() => zipBlob([entry('a', meg), entry('b', meg), entry('c', meg), entry('d', ten)], { maxEntries: 4, maxBytes: 3 * 2 ** 20 + 10 })).not.toThrow();
    expect(() => zipBlob([entry('a', meg), entry('b', meg), entry('c', meg), entry('d', ten)], { maxEntries: 4, maxBytes: 3 * 2 ** 20 })).toThrow(
      "This ZIP file can't be made: its files hold more than 3 MB.",
    );
  });

  it('refuses a digest whose size is not the data\'s', () => {
    expect(() => zipBlob([{ path: 'a', data: ten, digest: fakeDigest(11) }], LIMITS)).toThrow('"a" is 10 bytes but its digest says 11');
  });
});

describe('openZip refusals', () => {
  const small = async () => bytesOf(zipBlob([entry('a.txt', enc.encode('hello world')), entry('b.txt', enc.encode('second'))], LIMITS));
  const view = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength);
  /** Central directory offset, from the end record (no comment, so 22 bytes from the end). */
  const cdAt = (b: Uint8Array) => view(b).getUint32(b.length - 22 + 16, true);
  const open = (b: Uint8Array, limits = LIMITS) => openZip(new Blob([b as BlobPart]), limits);

  it('reports a corrupted byte as a CRC failure', async () => {
    const b = await small();
    b[30 + 5 + 3] ^= 0xff; // a.txt's data begins after its 30-byte header and 5-byte name
    const r = await open(b);
    await expect(readAll(r.stream(r.entries[0]!))).rejects.toThrow(`This ZIP file can't be opened: "a.txt" is damaged: its CRC-32 doesn't match.`);
    await expect(r.text(r.entries[0]!)).rejects.toThrow('CRC-32');
    expect(await r.text(r.entries[1]!)).toBe('second');
  });

  it('a stored entry whose file list lies about its CRC or its size fails on stream()', async () => {
    const crcLie = await small();
    view(crcLie).setUint32(cdAt(crcLie) + 16, 0x01020304, true);
    let r = await open(crcLie);
    await expect(readAll(r.stream(r.entries[0]!))).rejects.toThrow(`"a.txt" is damaged: its CRC-32 doesn't match`);
    // 12 instead of 11 bytes, stored and unpacked alike: the extra byte is the next header's first, so the CRC differs.
    const sizeLie = await small();
    view(sizeLie).setUint32(cdAt(sizeLie) + 20, 12, true);
    view(sizeLie).setUint32(cdAt(sizeLie) + 24, 12, true);
    r = await open(sizeLie);
    expect(r.entries[0]!.size).toBe(12);
    await expect(readAll(r.stream(r.entries[0]!))).rejects.toThrow(`"a.txt" is damaged: its CRC-32 doesn't match`);
  });

  it('refuses an end record whose file list lies outside the file', async () => {
    const b = await small();
    view(b).setUint32(b.length - 22 + 16, b.length, true);
    await expect(open(b)).rejects.toThrow(`This ZIP file can't be opened: it is cut short, or is not a ZIP file.`);
    const c = await small();
    view(c).setUint32(c.length - 22 + 12, c.length, true);
    await expect(open(c)).rejects.toThrow('it is cut short, or is not a ZIP file');
  });

  /** A 1 GiB file of zeros ending in an end record that claims `count` entries in a 1 GiB file list at offset 0. */
  const damagedEnd = (count: number) => {
    const end = new Uint8Array(22);
    const v = view(end);
    v.setUint32(0, 0x06054b50, true);
    v.setUint16(8, count, true);
    v.setUint16(10, count, true);
    v.setUint32(12, GiB, true);
    v.setUint32(16, 0, true);
    // virtualBlob throws on any read over 64 MiB, so reading the claimed list whole fails the test.
    return virtualBlob([{ size: GiB, fill: 0 }, end]) as unknown as Blob;
  };

  it('refuses a file list too large for its entry count without reading it', async () => {
    await expect(openZip(damagedEnd(5), { maxEntries: 20000, maxBytes: 4 * GiB - 1 })).rejects.toThrow(`This ZIP file can't be opened: its file list is damaged.`);
  });

  it('reads a damaged file list that claims 20,000 entries in parts, never 64 MiB at once', async () => {
    // 20,000 × (46 + 3 × 65,535) bytes would allow a 3.9 GB list, so only reading in parts keeps this to small reads.
    await expect(openZip(damagedEnd(20000), { maxEntries: 20000, maxBytes: 4 * GiB - 1 })).rejects.toThrow(`This ZIP file can't be opened: its file list is damaged.`);
  });

  it('reads a valid file list longer than one 4 MiB part, entries crossing part boundaries', async () => {
    // 3,000 names of 1,500 bytes make a list of 3,000 × (46 + 1,500) = 4,638,000 bytes, past 4 MiB (4,194,304).
    const paths = Array.from({ length: 3000 }, (_, i) => `${String(i).padStart(4, '0')}/${'n'.repeat(1495)}`);
    const zip = zipBlob(paths.map((p, i) => entry(p, Uint8Array.of(i & 255))), LIMITS);
    const r = await openZip(zip, LIMITS);
    expect(r.entries.map((e) => e.path)).toEqual(paths);
    expect([...(await bytesOf(await r.blob(r.entries[2999]!)))]).toEqual([2999 & 255]);
  });

  it('refuses more entries than maxEntries before reading the file list', async () => {
    await expect(openZip(damagedEnd(30000), { maxEntries: 20000, maxBytes: 4 * GiB - 1 })).rejects.toThrow(`This ZIP file can't be opened: it holds 30000 entries, more than the 20000 allowed.`);
  });

  it('stops a deflated entry that unpacks to more than its declared size', async () => {
    const j = new JSZip();
    j.file('x.txt', 'a'.repeat(1000));
    const b = await j.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
    view(b).setUint32(cdAt(b) + 24, 10, true);
    const r = await open(b);
    expect(r.entries[0]!.size).toBe(10);
    await expect(readAll(r.stream(r.entries[0]!))).rejects.toThrow('"x.txt" is damaged: it unpacks to more than the 10 bytes its file list says');
  });

  it('stops when the bytes streamed pass maxBytes', async () => {
    const r = await open(await small(), { maxEntries: 2, maxBytes: 20 });
    expect(await readAll(r.stream(r.entries[0]!))).toEqual(enc.encode('hello world'));
    await expect(readAll(r.stream(r.entries[0]!))).rejects.toThrow('its files unpack to more than 0 MB');
  });

  it.each([
    ['../x', 'climbs out of its folder'],
    ['C:x', 'names a drive'],
    ['/x', 'starts at the root'],
    ['a\\b', 'uses a backslash'],
  ])('refuses the name %s', async (name, why) => {
    const placeholder = 'q'.repeat(name.length);
    const b = await bytesOf(zipBlob([entry(placeholder, enc.encode('x'))], LIMITS));
    const n = enc.encode(name);
    b.set(n, 30); // local header name
    b.set(n, cdAt(b) + 46); // central directory name
    await expect(open(b)).rejects.toThrow(`This ZIP file can't be opened: the name "${name}" ${why}.`);
  });

  it('refuses ZIP64', async () => {
    const b = await small();
    view(b).setUint32(b.length - 22 + 16, 0xffffffff, true);
    await expect(open(b)).rejects.toThrow('ZIP64');
    const c = await small();
    const locator = new Uint8Array(20);
    view(locator).setUint32(0, 0x07064b50, true);
    const withLocator = new Uint8Array([...c.subarray(0, c.length - 22), ...locator, ...c.subarray(c.length - 22)]);
    await expect(open(withLocator)).rejects.toThrow('ZIP64');
  });

  it('refuses encryption, unknown methods, a missing local header and a cut-short file', async () => {
    const enc1 = await small();
    view(enc1).setUint16(cdAt(enc1) + 8, 0x0801, true);
    await expect(open(enc1)).rejects.toThrow('"a.txt" is encrypted');
    const m12 = await small();
    view(m12).setUint16(cdAt(m12) + 10, 12, true);
    await expect(open(m12)).rejects.toThrow('"a.txt" is compressed with method 12; only stored and deflated files can be read');
    const moved = await small();
    view(moved).setUint32(cdAt(moved) + 42, 7, true);
    await expect(open(moved)).rejects.toThrow('"a.txt" is missing');
    const cut = await small();
    await expect(open(cut.subarray(0, cut.length - 10))).rejects.toThrow("This ZIP file can't be opened: it is cut short, or is not a ZIP file.");
  });

  it('refuses more entries or declared bytes than the limits', async () => {
    await expect(open(await small(), { maxEntries: 1, maxBytes: 1000 })).rejects.toThrow('it holds 2 entries, more than the 1 allowed');
    await expect(open(await small(), { maxEntries: 2, maxBytes: 16 })).rejects.toThrow('its files unpack to more than 0 MB');
  });
});
