/**
 * ZIP files (Core spec §4.7) for sharing or downloading several files at once. JSZip (MIT) is loaded on first use,
 * so pages that never zip don't load it.
 */

export interface NamedFile {
  name: string;
  /** Text is written as UTF-8. A Blob is streamed into a folder, never read whole. */
  data: Uint8Array | string | Blob;
}

/**
 * Names made unique by " (2)", " (3)" … before the extension, compared without case, since Windows and macOS
 * folders (and the ZIPs opened there) treat "Beat.mid" and "beat.mid" as one file. `taken` holds names already in
 * use, such as the files in a target folder.
 */
export function uniqueNames(names: readonly string[], taken: Iterable<string> = []): string[] {
  const used = new Set([...taken].map((n) => n.toLowerCase()));
  return names.map((n) => {
    const dot = n.lastIndexOf('.');
    const [stem, ext] = dot > 0 ? [n.slice(0, dot), n.slice(dot)] : [n, ''];
    let name = n;
    for (let k = 2; used.has(name.toLowerCase()); k++) name = `${stem} (${k})${ext}`;
    used.add(name.toLowerCase());
    return name;
  });
}

async function jszip() {
  const { default: JSZip } = await import('jszip');
  return JSZip;
}

/** One ZIP of the files, each name made unique (see uniqueNames). */
export async function zipFiles(files: readonly NamedFile[]): Promise<Blob> {
  const JSZip = await jszip();
  const zip = new JSZip();
  const names = uniqueNames(files.map((f) => f.name));
  files.forEach((f, i) => zip.file(names[i]!, f.data));
  return zip.generateAsync({ type: 'blob', mimeType: 'application/zip', compression: 'DEFLATE' });
}

/** Most entries a ZIP may hold; more is refused, as a ZIP made to exhaust the page would be. */
export const MAX_ZIP_ENTRIES = 1000;
/** Most bytes a ZIP's files may hold once unpacked (256 MiB). */
export const MAX_ZIP_BYTES = 256 * 1024 * 1024;

export interface ZipLimits {
  maxEntries: number;
  maxBytes: number;
}

/**
 * Why an entry name can't be used, or null. A name that climbs out of the folder (`..`), starts at the root (`/`),
 * names a drive (`C:`) or uses backslashes could, once written to a folder, land outside it ("zip slip").
 */
export function unsafeZipName(name: string): string | null {
  if (name.includes('\\')) return 'uses a backslash';
  if (name.startsWith('/')) return 'starts at the root';
  if (/^[A-Za-z]:/.test(name)) return 'names a drive';
  if (name.split('/').includes('..')) return 'climbs out of its folder';
  if (!name.trim()) return 'is empty';
  return null;
}

const notZip = (why: string) => new Error(`This ZIP file can't be opened: ${why}.`);

/**
 * The files in a ZIP, in the order stored, folders left out (their files keep the folder path in the name).
 * Refuses unsafe names (see unsafeZipName) and more than `limits` entries or unpacked bytes, checked before and
 * while unpacking, so a ZIP bomb stops early.
 */
export async function unzipFiles(
  zipData: Blob | Uint8Array,
  limits: ZipLimits = { maxEntries: MAX_ZIP_ENTRIES, maxBytes: MAX_ZIP_BYTES },
): Promise<{ name: string; bytes: Uint8Array }[]> {
  const JSZip = await jszip();
  let zip;
  try {
    zip = await JSZip.loadAsync(zipData);
  } catch (e) {
    throw new Error(`This is not a ZIP file this page can read (${(e as Error).message}).`);
  }
  const entries = Object.values(zip.files).filter((f) => !f.dir);
  if (entries.length > limits.maxEntries) throw notZip(`it holds ${entries.length} files, more than the ${limits.maxEntries} allowed`);
  for (const f of entries) {
    // JSZip resolves `..` in names as it reads; the name the ZIP really stored is kept here and is the one judged.
    const stored = (f as unknown as { unsafeOriginalName?: string }).unsafeOriginalName ?? f.name;
    const why = unsafeZipName(stored);
    if (why) throw notZip(`the name "${stored}" ${why}`);
  }
  const tooBig = () => notZip(`its files unpack to more than ${Math.round(limits.maxBytes / 1048576)} MB`);
  // The sizes the ZIP declares, checked first; a ZIP can lie about them, so the real bytes are counted too.
  const declared = entries.reduce((n, f) => n + ((f as unknown as { _data?: { uncompressedSize?: number } })._data?.uncompressedSize ?? 0), 0);
  if (declared > limits.maxBytes) throw tooBig();
  const out: { name: string; bytes: Uint8Array }[] = [];
  let total = 0;
  for (const f of entries) {
    const bytes = await f.async('uint8array');
    total += bytes.length;
    if (total > limits.maxBytes) throw tooBig();
    out.push({ name: f.name, bytes });
  }
  return out;
}
