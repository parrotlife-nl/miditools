/**
 * ZIP archives too large to hold in memory (Core spec §4.7), such as a 2 GB card backup. Writing lays out headers
 * around the original Blobs and Files, which the browser references rather than copies; reading slices the archive
 * and never loads it whole. Entries are written stored (method 0); stored and deflated entries are read. No ZIP64:
 * every entry and the archive stay under 4 GiB, with at most 65,534 entries (0xFFFF and 0xFFFFFFFF are ZIP64's
 * markers, so they are never written and are refused on reading).
 */
import { unsafeZipName, type ZipLimits } from './zip';

// ---------------------------------------------------------------------------------------------------------------
// Digests

/** SHA-256 (lowercase hex), CRC-32 and byte count of one file, from a single read. */
export interface Digest {
  sha256: string;
  crc32: number;
  size: number;
}

const CRC_TABLE = (() => {
  // Slicing-by-4: four tables let the loop take four bytes per step.
  const t = new Uint32Array(4 * 256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  for (let n = 0; n < 256; n++) {
    let c = t[n]!;
    for (let s = 1; s < 4; s++) {
      c = t[c & 0xff]! ^ (c >>> 8);
      t[s * 256 + n] = c >>> 0;
    }
  }
  return t;
})();

/** Incremental CRC-32 (the ZIP polynomial). */
export class Crc32 {
  private c = 0xffffffff;

  update(d: Uint8Array): void {
    const t = CRC_TABLE;
    let c = this.c;
    let i = 0;
    const n4 = d.length & ~3;
    for (; i < n4; i += 4) {
      c ^= d[i]! | (d[i + 1]! << 8) | (d[i + 2]! << 16) | (d[i + 3]! << 24);
      c = t[768 + (c & 0xff)]! ^ t[512 + ((c >>> 8) & 0xff)]! ^ t[256 + ((c >>> 16) & 0xff)]! ^ t[c >>> 24]!;
    }
    for (; i < d.length; i++) c = t[(c ^ d[i]!) & 0xff]! ^ (c >>> 8);
    this.c = c;
  }

  get value(): number {
    return (this.c ^ 0xffffffff) >>> 0;
  }
}

const K = new Int32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98,
  0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
  0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8,
  0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819,
  0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
  0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7,
  0xc67178f2,
]);

/**
 * Incremental SHA-256. WebCrypto only hashes a whole buffer at once, which a 2 GB file can't be, so it is computed
 * here.
 */
export class Sha256 {
  private h = new Int32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
  private w = new Int32Array(64);
  private buf = new Uint8Array(64);
  private bufLen = 0;
  private bytes = 0;

  update(d: Uint8Array): void {
    this.bytes += d.length;
    let i = 0;
    if (this.bufLen) {
      const take = Math.min(64 - this.bufLen, d.length);
      this.buf.set(d.subarray(0, take), this.bufLen);
      this.bufLen += take;
      i = take;
      if (this.bufLen < 64) return;
      this.block(this.buf, 0);
      this.bufLen = 0;
    }
    for (; i + 64 <= d.length; i += 64) this.block(d, i);
    if (i < d.length) {
      this.buf.set(d.subarray(i), 0);
      this.bufLen = d.length - i;
    }
  }

  /** Lowercase hex; the hash can't be updated afterwards. */
  hex(): string {
    const bits = this.bytes * 8;
    const pad = new Uint8Array((this.bufLen < 56 ? 64 : 128) - this.bufLen);
    pad[0] = 0x80;
    const v = new DataView(pad.buffer);
    // The length is 64 bits; bytes * 8 stays exact in a double far beyond any file.
    v.setUint32(pad.length - 8, Math.floor(bits / 0x100000000));
    v.setUint32(pad.length - 4, bits >>> 0);
    this.update(pad);
    let s = '';
    for (const x of this.h) s += (x >>> 0).toString(16).padStart(8, '0');
    return s;
  }

  private block(d: Uint8Array, p: number): void {
    const w = this.w;
    for (let j = 0; j < 16; j++, p += 4) w[j] = (d[p]! << 24) | (d[p + 1]! << 16) | (d[p + 2]! << 8) | d[p + 3]!;
    for (let j = 16; j < 64; j++) {
      const a = w[j - 15]!;
      const b = w[j - 2]!;
      const s0 = ((a >>> 7) | (a << 25)) ^ ((a >>> 18) | (a << 14)) ^ (a >>> 3);
      const s1 = ((b >>> 17) | (b << 15)) ^ ((b >>> 19) | (b << 13)) ^ (b >>> 10);
      w[j] = (w[j - 16]! + s0 + w[j - 7]! + s1) | 0;
    }
    const h = this.h;
    let a = h[0]!, b = h[1]!, c = h[2]!, e0 = h[3]!, e = h[4]!, f = h[5]!, g = h[6]!, hh = h[7]!;
    for (let j = 0; j < 64; j++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const t1 = (hh + S1 + ((e & f) ^ (~e & g)) + K[j]! + w[j]!) | 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const t2 = (S0 + ((a & b) ^ (a & c) ^ (b & c))) | 0;
      hh = g;
      g = f;
      f = e;
      e = (e0 + t1) | 0;
      e0 = c;
      c = b;
      b = a;
      a = (t1 + t2) | 0;
    }
    h[0] = (h[0]! + a) | 0;
    h[1] = (h[1]! + b) | 0;
    h[2] = (h[2]! + c) | 0;
    h[3] = (h[3]! + e0) | 0;
    h[4] = (h[4]! + e) | 0;
    h[5] = (h[5]! + f) | 0;
    h[6] = (h[6]! + g) | 0;
    h[7] = (h[7]! + hh) | 0;
  }
}

/**
 * Largest blob hashBlob hashes with WebCrypto, holding its bytes once. WebCrypto can't hash in parts, so a larger
 * blob goes through the JS SHA-256, which streams but runs several times slower (about 60 MB/s against hundreds).
 * Card samples are mostly well under this.
 */
export const NATIVE_HASH_MAX = 64 * 1024 * 1024;

type ReadOptions = { signal?: AbortSignal; onBytes?: (n: number) => void };

/**
 * Reads a Blob once as a stream, handing each chunk to `use`. `onBytes` gets each chunk's byte count; when `signal`
 * aborts, the read is cancelled and the promise rejects with the signal's reason.
 */
async function readBlob(blob: Blob, o: ReadOptions, use: (chunk: Uint8Array) => void): Promise<void> {
  const { signal, onBytes } = o;
  signal?.throwIfAborted();
  const reader = blob.stream().getReader();
  // A read that is waiting when the signal fires ends at once instead of after the next chunk.
  const onAbort = () => void reader.cancel(signal!.reason).catch(() => {});
  signal?.addEventListener('abort', onAbort);
  try {
    for (;;) {
      const r = await reader.read();
      signal?.throwIfAborted();
      if (r.done) return;
      use(r.value);
      onBytes?.(r.value.length);
      signal?.throwIfAborted();
    }
  } catch (e) {
    await reader.cancel(e).catch(() => {});
    throw e;
  } finally {
    signal?.removeEventListener('abort', onAbort);
  }
}

/**
 * SHA-256 and CRC-32 of a Blob or File, read once as a stream, chunk by chunk; up to NATIVE_HASH_MAX bytes the chunks
 * are kept and hashed with WebCrypto at the end. `onBytes` gets each chunk's byte count (sum them for progress
 * across files). When `signal` aborts, the read is cancelled and the promise rejects
 * with the signal's reason (an `AbortError` by default).
 */
export async function hashBlob(blob: Blob, o: ReadOptions = {}): Promise<Digest> {
  const native = blob.size <= NATIVE_HASH_MAX && typeof crypto !== 'undefined' && !!crypto.subtle;
  const sha = native ? null : new Sha256();
  const chunks: Uint8Array[] = [];
  const crc = new Crc32();
  let size = 0;
  await readBlob(blob, o, (c) => {
    if (sha) sha.update(c);
    else chunks.push(c);
    crc.update(c);
    size += c.length;
  });
  if (sha) return { sha256: sha.hex(), crc32: crc.value, size };
  const all = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) all.set(c, (at += c.length) - c.length);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', all));
  o.signal?.throwIfAborted();
  return { sha256: [...digest].map((b) => b.toString(16).padStart(2, '0')).join(''), crc32: crc.value, size };
}

/**
 * CRC-32 (the ZIP polynomial) of a Blob or File, as an unsigned number, from one streamed read: for when the SHA-256
 * of hashBlob isn't needed, such as a ZIP entry's CRC. `signal` and `onBytes` work as in hashBlob.
 */
export async function crc32Blob(blob: Blob, o: ReadOptions = {}): Promise<number> {
  const crc = new Crc32();
  await readBlob(blob, o, (c) => crc.update(c));
  return crc.value;
}

// ---------------------------------------------------------------------------------------------------------------
// Writing

/**
 * Groups of paths equal but for case, each in input order, groups by first appearance; only groups of two or more.
 * FAT cards, Windows and macOS compare names without case, so such paths would overwrite each other when unpacked.
 */
export function caseClashes(paths: readonly string[]): string[][] {
  const groups = new Map<string, string[]>();
  for (const p of paths) {
    const k = p.toLowerCase();
    const g = groups.get(k);
    if (g) g.push(p);
    else groups.set(k, [p]);
  }
  return [...groups.values()].filter((g) => g.length > 1);
}

/** The paths `zipBlob` refused: each unsafe path with why, and each group differing only in case. */
export class ZipPathError extends Error {
  constructor(
    readonly problems: { path: string; why: string }[],
    readonly clashes: string[][],
  ) {
    const parts = [
      ...problems.map((p) => `the name "${p.path}" ${p.why}`),
      ...clashes.map((g) => `${g.map((p) => `"${p}"`).join(', ')} differ only in case`),
    ];
    super(`This ZIP file can't be made: ${parts.join('; ')}.`);
    this.name = 'ZipPathError';
  }
}

export interface ZipEntryIn {
  /** "/"-separated, relative, e.g. `raw/files/ROLAND/TR-8S/PTN01.PRM`. */
  path: string;
  data: Blob | Uint8Array;
  /** From `hashBlob(data)`; its size must be the data's. */
  digest: Digest;
  /** ms since the epoch; by default the File's `lastModified`, else 1980-01-01 (ZIP's earliest date). */
  modified?: number;
}

/** No ZIP64: 0xFFFF and 0xFFFFFFFF mark ZIP64 values, so the largest plain count and offset are one less. */
const MAX_PLAIN_ENTRIES = 0xfffe;
const MAX_PLAIN_U32 = 0xfffffffe;
const SIG_LOCAL = 0x04034b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_END = 0x06054b50;
const SIG_ZIP64_LOCATOR = 0x07064b50;
const FLAG_ENCRYPTED = 0x0001;
const FLAG_UTF8 = 0x0800;
const VERSION = 20;
const DOS_1980 = { time: 0, date: (1 << 5) | 1 };

const cantMake = (why: string) => new Error(`This ZIP file can't be made: ${why}.`);
const mb = (bytes: number) => Math.round(bytes / 1048576);

/** DOS date and time in local time, as ZIP stores them; clamped to 1980–2107. */
function dosTime(ms: number | undefined): { time: number; date: number } {
  if (ms === undefined || !Number.isFinite(ms)) return DOS_1980;
  const d = new Date(ms);
  const y = d.getFullYear();
  if (y < 1980) return DOS_1980;
  if (y > 2107) return { time: (23 << 11) | (59 << 5) | 29, date: (127 << 9) | (12 << 5) | 31 };
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1),
    date: ((y - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}

const sizeOf = (data: Blob | Uint8Array) => (data instanceof Uint8Array ? data.byteLength : data.size);

/**
 * The archive's parts in order: header, data, header, data, …, central directory, end record. The data parts are
 * the entries' own objects. Kept out of the package index; tests lay out archives too large for a real Blob with it.
 */
const NAME_BYTES = new TextEncoder();

export function zipParts(entries: readonly ZipEntryIn[], limits: ZipLimits): (Uint8Array | Blob)[] {
  if (entries.length > limits.maxEntries) throw cantMake(`it would hold ${entries.length} files, more than the ${limits.maxEntries} allowed`);
  if (entries.length > MAX_PLAIN_ENTRIES) throw cantMake(`it would hold ${entries.length} files, more than the ${MAX_PLAIN_ENTRIES} a ZIP file without ZIP64 can hold`);
  const problems: { path: string; why: string }[] = [];
  for (const e of entries) {
    // The name's length field is 16 bits: a longer name would wrap and corrupt the archive.
    const long = NAME_BYTES.encode(e.path).length > 0xffff ? `is longer than the ${0xffff} bytes a ZIP name can hold` : null;
    const why = unsafeZipName(e.path) ?? (e.path.endsWith('/') ? 'names a folder' : long);
    if (why) problems.push({ path: e.path, why });
  }
  const clashes = caseClashes(entries.map((e) => e.path));
  if (problems.length || clashes.length) throw new ZipPathError(problems, clashes);
  let total = 0;
  for (const e of entries) {
    const size = sizeOf(e.data);
    if (size !== e.digest.size) throw cantMake(`"${e.path}" is ${size} bytes but its digest says ${e.digest.size}`);
    if (size > MAX_PLAIN_U32) throw cantMake(`"${e.path}" is 4 GiB or more, more than a ZIP file without ZIP64 can hold`);
    total += size;
  }
  if (total > limits.maxBytes) throw cantMake(`its files hold more than ${mb(limits.maxBytes)} MB`);

  const enc = new TextEncoder();
  const parts: (Uint8Array | Blob)[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const e of entries) {
    const name = enc.encode(e.path);
    const size = e.digest.size;
    const modified = e.modified ?? (typeof File !== 'undefined' && e.data instanceof File ? e.data.lastModified : undefined);
    const { time, date } = dosTime(modified);
    if (offset > MAX_PLAIN_U32) throw cantMake('it would be 4 GiB or more, more than a ZIP file without ZIP64 can be');
    const local = new Uint8Array(30 + name.length);
    const l = new DataView(local.buffer);
    l.setUint32(0, SIG_LOCAL, true);
    l.setUint16(4, VERSION, true);
    l.setUint16(6, FLAG_UTF8, true);
    l.setUint16(8, 0, true);
    l.setUint16(10, time, true);
    l.setUint16(12, date, true);
    l.setUint32(14, e.digest.crc32 >>> 0, true);
    l.setUint32(18, size, true);
    l.setUint32(22, size, true);
    l.setUint16(26, name.length, true);
    l.setUint16(28, 0, true);
    local.set(name, 30);
    const cen = new Uint8Array(46 + name.length);
    const c = new DataView(cen.buffer);
    c.setUint32(0, SIG_CENTRAL, true);
    c.setUint16(4, VERSION, true);
    c.setUint16(6, VERSION, true);
    c.setUint16(8, FLAG_UTF8, true);
    c.setUint16(10, 0, true);
    c.setUint16(12, time, true);
    c.setUint16(14, date, true);
    c.setUint32(16, e.digest.crc32 >>> 0, true);
    c.setUint32(20, size, true);
    c.setUint32(24, size, true);
    c.setUint16(28, name.length, true);
    c.setUint32(42, offset, true);
    cen.set(name, 46);
    parts.push(local, e.data);
    central.push(cen);
    offset += local.length + size;
  }
  const cdSize = central.reduce((n, c) => n + c.length, 0);
  if (offset + cdSize > MAX_PLAIN_U32) throw cantMake('it would be 4 GiB or more, more than a ZIP file without ZIP64 can be');
  const end = new Uint8Array(22);
  const v = new DataView(end.buffer);
  v.setUint32(0, SIG_END, true);
  v.setUint16(8, entries.length, true);
  v.setUint16(10, entries.length, true);
  v.setUint32(12, cdSize, true);
  v.setUint32(16, offset, true);
  parts.push(...central, end);
  return parts;
}

/**
 * A ZIP of the entries, stored (not compressed), names in UTF-8. Synchronous and reads nothing: the Blob references
 * each entry's data, so a File is read only when the archive is saved or downloaded. Throws a `ZipPathError` for
 * unsafe paths and paths differing only in case (all of them at once), and an Error for a digest whose size isn't
 * the data's, more than `limits`, an entry or archive of 4 GiB or more, or more than 65,534 entries.
 */
export function zipBlob(entries: readonly ZipEntryIn[], limits: ZipLimits): Blob {
  return new Blob(zipParts(entries, limits) as BlobPart[], { type: 'application/zip' });
}

// ---------------------------------------------------------------------------------------------------------------
// Reading

export interface ZipEntryOut {
  path: string;
  /** Unpacked bytes, as the central directory declares. */
  size: number;
  method: 'stored' | 'deflated';
  crc32: number;
}

export interface ZipReader {
  /** Central directory order, folders left out. */
  readonly entries: readonly ZipEntryOut[];
  /**
   * Stored: a slice of the archive, not read and so not checked against its CRC-32; hash it (as the Librarian does
   * against its manifest) or use `stream`. Deflated: inflated and checked, like `stream`.
   */
  blob(e: ZipEntryOut): Promise<Blob>;
  /**
   * The entry's bytes. Errors when their CRC-32 or count differ from the central directory's, or when the bytes
   * streamed from this reader so far pass `limits.maxBytes`.
   */
  stream(e: ZipEntryOut): ReadableStream<Uint8Array>;
  /** UTF-8 text, checked like `stream`. */
  text(e: ZipEntryOut): Promise<string>;
}

const notZip = (why: string) => new Error(`This ZIP file can't be opened: ${why}.`);
const ZIP64 = 'it uses ZIP64 (made by another tool for very large archives), which this page cannot read';
const CUT = 'it is cut short, or is not a ZIP file';
/** Most bytes read at once: a run of local headers, or a part of the file list. */
const HEADER_READ = 4 * 1048576;

async function bytesAt(zip: Blob, start: number, end: number): Promise<DataView> {
  if (start < 0 || end > zip.size || end < start) throw notZip(CUT);
  return new DataView(await zip.slice(start, end).arrayBuffer());
}

/** Offsets and sizes are unsigned 32-bit: a 3 GiB archive has offsets past 2^31. */
const u32 = (v: DataView, at: number) => v.getUint32(at, true);
const u16 = (v: DataView, at: number) => v.getUint16(at, true);

/**
 * Opens a ZIP for reading through `zip.slice(…)` only; the archive is never read whole. Refuses ZIP64, encrypted
 * entries, methods other than stored and deflated, unsafe names (see unsafeZipName), more than `limits` entries or
 * declared unpacked bytes, an entry whose local header is missing, and a cut-short archive. Only `size` and
 * `slice(…).arrayBuffer()` / `slice(…).stream()` of `zip` are used.
 */
export async function openZip(zip: Blob, limits: ZipLimits): Promise<ZipReader> {
  const size = zip.size;
  if (size < 22) throw notZip(CUT);
  const tailStart = Math.max(0, size - (0xffff + 22));
  const tail = await bytesAt(zip, tailStart, size);
  let endAt = -1;
  for (let i = tail.byteLength - 22; i >= 0; i--) {
    if (u32(tail, i) === SIG_END && i + 22 + u16(tail, i + 20) <= tail.byteLength) {
      endAt = i;
      break;
    }
  }
  if (endAt < 0) throw notZip(CUT);
  const endPos = tailStart + endAt;
  if (endPos >= 20) {
    const loc = endAt >= 20 ? new DataView(tail.buffer, tail.byteOffset + endAt - 20, 20) : await bytesAt(zip, endPos - 20, endPos);
    if (u32(loc, 0) === SIG_ZIP64_LOCATOR) throw notZip(ZIP64);
  }
  const count = u16(tail, endAt + 10);
  const cdSize = u32(tail, endAt + 12);
  const cdOffset = u32(tail, endAt + 16);
  if (u16(tail, endAt + 8) === 0xffff || count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) throw notZip(ZIP64);
  if (u16(tail, endAt + 4) !== 0 || u16(tail, endAt + 6) !== 0 || u16(tail, endAt + 8) !== count) throw notZip('it is split across several files');
  if (cdOffset + cdSize > endPos) throw notZip(CUT);
  // Both checked before the file list is read, so a damaged end record can't make the page load gigabytes. Folder
  // entries count here too; zipBlob writes none.
  if (count > limits.maxEntries) throw notZip(`it holds ${count} entries, more than the ${limits.maxEntries} allowed`);
  if (cdSize > count * (46 + 3 * 0xffff)) throw notZip('its file list is damaged');
  // The file list is read in parts of up to HEADER_READ bytes: one entry is at most 46 + 3 × 65,535 bytes, so a part
  // always holds a whole entry, and a damaged list that claims gigabytes is never asked for in one read.
  const cdEnd = cdOffset + cdSize;
  let win: DataView = new DataView(new ArrayBuffer(0));
  let winStart = cdOffset;
  let pos = cdOffset;
  /** The offset in `win` of the `n` bytes at `pos`, reading the next part when they aren't all there yet. */
  const need = async (n: number): Promise<number> => {
    if (pos + n > cdEnd) throw notZip('its file list is damaged');
    if (pos + n > winStart + win.byteLength) {
      win = await bytesAt(zip, pos, Math.min(cdEnd, pos + Math.max(n, HEADER_READ)));
      winStart = pos;
    }
    return pos - winStart;
  };

  const dec = new TextDecoder();
  type Entry = ZipEntryOut & { localOffset: number; csize: number; start: number };
  const all: Entry[] = [];
  for (let k = 0; k < count; k++) {
    let q = await need(46);
    if (u32(win, q) !== SIG_CENTRAL) throw notZip('its file list is damaged');
    const nameLen = u16(win, q + 28);
    const length = 46 + nameLen + u16(win, q + 30) + u16(win, q + 32);
    q = await need(length);
    const flags = u16(win, q + 8);
    const method = u16(win, q + 10);
    const crc32 = u32(win, q + 16);
    const csize = u32(win, q + 20);
    const usize = u32(win, q + 24);
    const localOffset = u32(win, q + 42);
    // Names are read as UTF-8 whether or not flag bit 11 says so; ASCII names, the usual case otherwise, read the same.
    const path = dec.decode(new Uint8Array(win.buffer, win.byteOffset + q + 46, nameLen));
    pos += length;
    if (csize === 0xffffffff || usize === 0xffffffff || localOffset === 0xffffffff) throw notZip(ZIP64);
    const why = unsafeZipName(path);
    if (why) throw notZip(`the name "${path}" ${why}`);
    if (path.endsWith('/')) continue;
    if (flags & FLAG_ENCRYPTED) throw notZip(`"${path}" is encrypted`);
    if (method !== 0 && method !== 8) throw notZip(`"${path}" is compressed with method ${method}; only stored and deflated files can be read`);
    if (method === 0 && csize !== usize) throw notZip(`"${path}" is damaged: its stored and unpacked sizes differ`);
    all.push({ path, size: usize, method: method === 0 ? 'stored' : 'deflated', crc32, localOffset, csize, start: 0 });
  }
  if (all.length > limits.maxEntries) throw notZip(`it holds ${all.length} files, more than the ${limits.maxEntries} allowed`);
  const tooBig = () => notZip(`its files unpack to more than ${mb(limits.maxBytes)} MB`);
  if (all.reduce((n, e) => n + e.size, 0) > limits.maxBytes) throw tooBig();

  // Each local header is read for its own name and extra lengths, which may differ from the central directory's.
  // Headers close together are read in one slice, so thousands of small files cost a few reads, not thousands.
  const byOffset = [...all].sort((a, b) => a.localOffset - b.localOffset);
  for (let i = 0; i < byOffset.length; ) {
    const first = byOffset[i]!.localOffset;
    let j = i + 1;
    while (j < byOffset.length && byOffset[j]!.localOffset + 30 - first <= HEADER_READ) j++;
    const group = byOffset.slice(i, j);
    i = j;
    const last = group[group.length - 1]!;
    if (last.localOffset + 30 > cdOffset) throw notZip(`"${last.path}" is missing`);
    const h = await bytesAt(zip, first, last.localOffset + 30);
    for (const e of group) {
      const at = e.localOffset - first;
      if (u32(h, at) !== SIG_LOCAL) throw notZip(`"${e.path}" is missing`);
      e.start = e.localOffset + 30 + u16(h, at + 26) + u16(h, at + 28);
      if (e.start + e.csize > cdOffset) throw notZip(CUT);
    }
  }

  const inner = new Map<ZipEntryOut, Entry>();
  const entries = all.map((e) => {
    const out: ZipEntryOut = Object.freeze({ path: e.path, size: e.size, method: e.method, crc32: e.crc32 });
    inner.set(out, e);
    return out;
  });
  const find = (e: ZipEntryOut) => {
    const x = inner.get(e);
    if (!x) throw new Error(`"${e.path}" is not an entry of this ZIP file.`);
    return x;
  };
  let streamed = 0;

  const stream = (e: ZipEntryOut): ReadableStream<Uint8Array> => {
    const x = find(e);
    let src = zip.slice(x.start, x.start + x.csize).stream() as ReadableStream<Uint8Array>;
    if (x.method === 'deflated') src = src.pipeThrough(new DecompressionStream('deflate-raw') as unknown as ReadableWritablePair<Uint8Array, Uint8Array>);
    const reader = src.getReader();
    const crc = new Crc32();
    let n = 0;
    const fail = (ctrl: ReadableStreamDefaultController<Uint8Array>, err: Error) => {
      ctrl.error(err);
      void reader.cancel(err).catch(() => {});
    };
    return new ReadableStream<Uint8Array>({
      async pull(ctrl) {
        let r: ReadableStreamReadResult<Uint8Array>;
        try {
          r = await reader.read();
        } catch (err) {
          ctrl.error(notZip(`"${x.path}" is damaged (${(err as Error).message})`));
          return;
        }
        if (r.done) {
          if (n !== x.size) ctrl.error(notZip(`"${x.path}" is damaged: it unpacks to ${n} bytes, not the ${x.size} its file list says`));
          else if (crc.value !== x.crc32) ctrl.error(notZip(`"${x.path}" is damaged: its CRC-32 doesn't match`));
          else ctrl.close();
          return;
        }
        n += r.value.length;
        streamed += r.value.length;
        if (n > x.size) return fail(ctrl, notZip(`"${x.path}" is damaged: it unpacks to more than the ${x.size} bytes its file list says`));
        if (streamed > limits.maxBytes) return fail(ctrl, tooBig());
        crc.update(r.value);
        ctrl.enqueue(r.value);
      },
      cancel(reason) {
        return reader.cancel(reason);
      },
    });
  };

  const collect = async (e: ZipEntryOut): Promise<Uint8Array[]> => {
    const chunks: Uint8Array[] = [];
    const r = stream(e).getReader();
    for (;;) {
      const c = await r.read();
      if (c.done) return chunks;
      chunks.push(c.value);
    }
  };

  return {
    entries,
    stream,
    async blob(e) {
      const x = find(e);
      if (x.method === 'stored') return zip.slice(x.start, x.start + x.size);
      return new Blob((await collect(e)) as BlobPart[]);
    },
    async text(e) {
      const chunks = await collect(e);
      const all = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
      let at = 0;
      for (const c of chunks) {
        all.set(c, at);
        at += c.length;
      }
      return new TextDecoder().decode(all);
    },
  };
}
