/**
 * The backup file (Librarian proposal §10, Core spec §5.2): a ZIP `.mtlib` with manifest.json, carrying the shared
 * envelope, and raw/<type>-<slot>.syx per slot, the messages exactly as the device sent them. Each slot's SHA-256 is
 * of its unpacked data, so two dumps of the same sound packed differently still compare as the same. A card or drive
 * folder (route files) has no slots: its files go under raw/files/ at their path from the picked folder.
 */
import { crc32Blob, hashBlob, openZip, ProfileError, safeName, validateFile, zipBlob, type Digest, type ZipEntryIn, type ZipLimits, type ZipReader } from '@miditools/core';

/**
 * Entries a .mtlib may hold: a card backup keeps every file of an SD card or drive (sample folders run to thousands),
 * so core's default of 1000 is too low here.
 */
export const MTLIB_MAX_ENTRIES = 20000;
/**
 * Bytes a .mtlib's files may hold: core's ZIP files have no ZIP64, so an archive and every file in it stay under
 * 4 GiB (0xFFFFFFFF marks ZIP64, so 0xFFFFFFFE is the most).
 */
export const MTLIB_MAX_BYTES = 0xfffffffe;
export const MTLIB_ZIP_LIMITS: ZipLimits = { maxEntries: MTLIB_MAX_ENTRIES, maxBytes: MTLIB_MAX_BYTES };
import type { StorageItemType, StorageRouteType } from '@miditools/core';
import type { BackedUpSlot, FailedSlot } from './backup';
import { slotStem } from './slots';
import { nameKey } from './layout';

export const MTLIB_KIND = 'device-backup';
export const MTLIB_SCHEMA_VERSION = 1;

export interface BackupDevice {
  /** Profile id. */
  profile: string;
  manufacturer: string;
  model: string;
  /** As the device reported it in its Identity Reply. */
  firmware?: string;
  /** The published profile data version the recipes came from; absent for a built-in profile. */
  profileVersion?: string;
}

export interface ManifestItem {
  type: StorageItemType;
  /** 0-based. */
  slot: number;
  /** 0-based. */
  bank?: number;
  name: string | null;
  /** Bytes of unpacked data. */
  size: number;
  /** SHA-256 of the unpacked data, lowercase hex. */
  sha256: string;
  /** Path of the raw messages in the ZIP. */
  file: string;
}

/**
 * A file kept exactly as it came in (a .syx sent to a receive-only device), beside the items read from it. The items
 * stay the source for browsing and compare; the original is what is sent again, byte for byte.
 */
export interface ManifestOriginal {
  /** raw/originals/<name>.syx */
  file: string;
  /** SHA-256 of the file, lowercase hex. */
  sha256: string;
  /** Bytes. */
  size: number;
}

export interface ManifestFailed {
  type: StorageItemType;
  slot: number;
  bank?: number;
  reason: string;
}

/** One file of a card or drive folder. */
export interface ManifestFile {
  /** "/"-separated from the picked folder's root (see pathProblem). */
  path: string;
  /** Bytes. */
  size: number;
  /** SHA-256 of the file, lowercase hex. */
  sha256: string;
  /** raw/files/ + path. */
  file: string;
}

/** A file of the folder the browser could not read, or a subfolder it could not list (see FOLDER_NOT_LISTED). */
export interface ManifestFailedFile {
  path: string;
  reason: string;
}

/**
 * Why a file was left out of a card backup: unsafe-name, its path can't be kept (see pathProblem); case-clash, another
 * file kept has the same name but for case or Unicode form, which a memory card can't hold side by side.
 */
export type SkipReason = 'unsafe-name' | 'case-clash';

/** A file of the folder left out of the backup. Its path is for display only: never extracted, never written to. */
export interface ManifestSkippedFile {
  /** As the browser gave it, made displayable (see skippedPath). */
  path: string;
  reason: SkipReason;
}

export interface BackupManifest {
  app: 'miditools';
  kind: typeof MTLIB_KIND;
  schemaVersion: typeof MTLIB_SCHEMA_VERSION;
  /** ISO time the backup was made. */
  created: string;
  device: BackupDevice;
  route: StorageRouteType;
  note: string;
  tags: string[];
  items: ManifestItem[];
  /** Slots the backup could not read; present only when there were any, so a partial backup says so. */
  failed?: ManifestFailed[];
  /** Files kept as they came in; present only when there are any. */
  originals?: ManifestOriginal[];
  /** Route files: the picked folder's name. */
  folder?: string;
  /** Route files: every file read from the folder. */
  files?: ManifestFile[];
  /** Route files: files that could not be read; present only when there were any. */
  failedFiles?: ManifestFailedFile[];
  /** Route files: files left out of the backup; present only when there were any. */
  skippedFiles?: ManifestSkippedFile[];
}

/**
 * How a failed entry's reason starts when it is a subfolder the browser could not list, kept under its path without a
 * trailing "/" (mtlib.schema.json's paths have none): none of its files is in the backup, and compare counts every file
 * under it as not read.
 */
export const FOLDER_NOT_LISTED = 'a folder that could not be listed';

/** Whether a failed entry is a subfolder the browser could not list. */
export const isUnlistedFolder = (f: ManifestFailedFile) => f.reason.startsWith(FOLDER_NOT_LISTED + ':');

/**
 * The reasons the Librarian's first card backups (#275) gave a file whose name matched another's but for case: they
 * listed it among the files not read, under a path that repeats one before it, as a clash, or as stopped when Stop
 * came first (#275 checked Stop before the clash). Backups made since leave a clash out before reading, so only #275
 * gives such a repeat; it is refused, saying so.
 */
const EARLIER_REPEAT_REASONS = new Set(['another file here has the same name but for upper and lower case, which a memory card can’t tell apart', 'not read: the backup was stopped first']);

export const EARLIER_CASE_CLASH_TEXT =
  'This backup was made by an earlier version of the Librarian, which listed a file whose name differs from another’s only in capitals as not read. This version can’t open it: make the backup again from the card.';

/** Where a card file is kept in the ZIP. */
export const FILES_DIR = 'raw/files/';

/**
 * Why a path can't be a card file's path, or null: it must be "/"-separated from the folder's root, with no leading or
 * trailing "/", no empty, "." or ".." segment and no backslash, so it can never land outside a folder it is copied to,
 * and no control character (U+0000–U+001F, U+007F), which no card file system can hold.
 */
export function pathProblem(path: string): string | null {
  if (!path) return 'it is empty';
  if (path.includes('\\')) return 'it has a backslash';
  if (path.startsWith('/')) return 'it starts with /';
  if (path.endsWith('/')) return 'it ends with /';
  if (/[\u0000-\u001f\u007f]/.test(path)) return 'it has a control character';
  const segs = path.split('/');
  if (segs.includes('')) return 'it has an empty folder name';
  if (segs.some((s) => s === '.' || s === '..')) return 'it has a . or .. folder';
  return null;
}

/** A card file as a Blob (the picked File, or a slice of a stored or imported archive), never read whole. */
export interface CardFile {
  data: Blob;
  /** From hashBlob, or the archive's CRC-32 with the manifest's SHA-256: what zipBlob needs to lay it out unread. */
  digest: Digest;
}

/** One backup: its manifest and the raw files it names. */
export interface Backup {
  manifest: BackupManifest;
  /** ZIP path → bytes of slots and kept originals, e.g. raw/program-3.syx (small, read whole). */
  raw: Map<string, Uint8Array>;
  /** ZIP path → a card file (raw/files/<path>); empty but for a card backup. */
  cards: Map<string, CardFile>;
}

/** A file that is not a backup this Librarian can read; the message says why, for the musician. */
export class MtlibError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MtlibError';
  }
}

/** A backup refused for EARLIER_CASE_CLASH_TEXT: not damaged, but made in a way this version no longer reads. */
export class EarlierBackupError extends MtlibError {
  constructor() {
    super(EARLIER_CASE_CLASH_TEXT);
    this.name = 'EarlierBackupError';
  }
}

export async function sha256Hex(data: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', data as Uint8Array<ArrayBuffer>);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

export interface NewBackup {
  created: string;
  device: BackupDevice;
  route: StorageRouteType;
  done: readonly BackedUpSlot[];
  failed: readonly FailedSlot[];
  note?: string;
  tags?: string[];
  /** Files to keep as they came in: a name (any path dropped) and the bytes. */
  originals?: { name: string; data: Uint8Array }[];
}

/** Where an original is kept: raw/originals/<name>.syx, the name without folders, ending in .syx. */
export function originalPath(name: string, taken: ReadonlySet<string> = new Set()): string {
  const base = (name.split(/[\\/]/).pop() || 'file').replace(/\.syx$/i, '') || 'file';
  let path = `raw/originals/${base}.syx`;
  for (let n = 2; taken.has(path); n++) path = `raw/originals/${base} (${n}).syx`;
  return path;
}

const ref = <T extends { type: StorageItemType; slot: number; bank?: number }>(r: T) => ({ type: r.type, slot: r.slot, ...(r.bank !== undefined ? { bank: r.bank } : {}) });

/** The backup of a run: one raw file and manifest entry per slot read, the failed slots listed with why. */
export async function makeBackup(b: NewBackup): Promise<Backup> {
  const raw = new Map<string, Uint8Array>();
  const items: ManifestItem[] = [];
  for (const s of b.done) {
    const file = `raw/${slotStem(s)}.syx`;
    raw.set(file, s.raw);
    items.push({ ...ref(s), name: s.name, size: s.data.length, sha256: await sha256Hex(s.data), file });
  }
  const originals: ManifestOriginal[] = [];
  for (const o of b.originals ?? []) {
    const file = originalPath(o.name, new Set(originals.map((x) => x.file)));
    raw.set(file, o.data);
    originals.push({ file, sha256: await sha256Hex(o.data), size: o.data.length });
  }
  const manifest: BackupManifest = {
    app: 'miditools',
    kind: MTLIB_KIND,
    schemaVersion: MTLIB_SCHEMA_VERSION,
    created: b.created,
    device: b.device,
    route: b.route,
    note: b.note ?? '',
    tags: b.tags ?? [],
    items,
    ...(b.failed.length ? { failed: b.failed.map((f) => ({ ...ref(f), reason: f.reason })) } : {}),
    ...(originals.length ? { originals } : {}),
  };
  return { manifest, raw, cards: new Map() };
}

/** A small file as a stored entry: its bytes as a Blob, hashed for the ZIP's checksum. */
async function smallEntry(path: string, bytes: Uint8Array): Promise<ZipEntryIn> {
  const data = new Blob([bytes as BlobPart]);
  return { path, data, digest: await hashBlob(data) };
}

/**
 * The .mtlib ZIP of a backup, files stored (not compressed). Card files are referenced, not read: the archive is laid
 * out around their Blobs, so a backup of gigabytes costs no memory until the browser saves or downloads it.
 */
export async function writeMtlib(b: Backup): Promise<Blob> {
  const entries = [await smallEntry('manifest.json', new TextEncoder().encode(JSON.stringify(b.manifest, null, 2)))];
  for (const [path, bytes] of b.raw) entries.push(await smallEntry(path, bytes));
  return zipBlob([...entries, ...[...b.cards].map(([path, f]) => ({ path, data: f.data, digest: f.digest }))], MTLIB_ZIP_LIMITS);
}

/** A backup's .mtlib file name: device and the minute it was made. */
export const mtlibFileName = (b: Backup) =>
  `${safeName(`${b.manifest.device.manufacturer} ${b.manifest.device.model} ${b.manifest.created.slice(0, 16).replace('T', ' ').replace(':', '-')}`)}.mtlib`;

/** One download of Export all: a ZIP of .mtlib files, or one .mtlib as it is when it is the part's only one. */
export interface BundlePart {
  name: string;
  files: { path: string; data: Blob }[];
  /** The part's one .mtlib is downloaded as it is, neither hashed nor wrapped. */
  alone: boolean;
}

const nameBytes = (s: string) => new TextEncoder().encode(s).length;

/**
 * Export all, planned from the sizes before anything is read: every backup as its own .mtlib (laid out around its
 * files, not read), in as few ZIPs as keep each under core's limits (MTLIB_MAX_BYTES with the ZIP's headers, 76 bytes
 * and the name twice per file and 22 at the end; MTLIB_MAX_ENTRIES), in the library's order. Several parts are named
 * "Librarian backups, part 1 of 3.zip" and so on; a part of one .mtlib is that file, "Librarian backups, part 2 of 3 -
 * <its name>.mtlib" (its own name when it is the only part). Two backups of one device made in one minute share a name, and a
 * ZIP holds one file per name (ignoring case): the later ones get " (2)", " (3)".
 */
export async function planBundle(backups: readonly Backup[], maxBytes = MTLIB_MAX_BYTES): Promise<BundlePart[]> {
  const files: { path: string; data: Blob }[] = [];
  const taken = new Set<string>();
  for (const b of backups) {
    const base = mtlibFileName(b).slice(0, -'.mtlib'.length);
    let path = `${base}.mtlib`;
    for (let n = 2; taken.has(path.toLowerCase()); n++) path = `${base} (${n}).mtlib`;
    taken.add(path.toLowerCase());
    files.push({ path, data: await writeMtlib(b) });
  }
  const groups: { files: typeof files }[] = [];
  let open: { files: typeof files; bytes: number } | null = null;
  for (const f of files) {
    const cost = f.data.size + 76 + 2 * nameBytes(f.path);
    if (22 + cost > maxBytes) {
      groups.push({ files: [f] });
      open = null;
      continue;
    }
    if (!open || open.bytes + cost > maxBytes || open.files.length >= MTLIB_MAX_ENTRIES) {
      open = { files: [], bytes: 22 };
      groups.push({ files: open.files });
    }
    open.files.push(f);
    open.bytes += cost;
  }
  // A part of one .mtlib is that file as it is: a ZIP around it would cost a hash of all of it and add nothing.
  const n = groups.length;
  return groups.map((g, i) => {
    const alone = g.files.length === 1;
    const own = g.files[0]!.path;
    const name = n === 1 ? (alone ? own : 'Librarian backups.zip') : alone ? `Librarian backups, part ${i + 1} of ${n} - ${own}` : `Librarian backups, part ${i + 1} of ${n}.zip`;
    return { files: g.files, alone, name };
  });
}

/**
 * The download of one part. A ZIP needs each .mtlib's CRC-32: each is streamed once through crc32Blob, `onBytes`
 * getting the bytes as they go. zipBlob reads only the digest's CRC-32 and size; no SHA-256 is worked out, so it is
 * left empty.
 */
export async function bundlePartBlob(part: BundlePart, onBytes?: (n: number) => void): Promise<Blob> {
  if (part.alone) return part.files[0]!.data;
  const entries: ZipEntryIn[] = [];
  for (const f of part.files) entries.push({ ...f, digest: { sha256: '', crc32: await crc32Blob(f.data, { onBytes }), size: f.data.size } });
  return zipBlob(entries, { maxEntries: MTLIB_MAX_ENTRIES, maxBytes: MTLIB_MAX_BYTES });
}

/**
 * The card files of a .mtlib as Blobs (slices of the archive when stored, unread), for a manifest already checked: each must
 * be in the archive with the manifest's size. `verify` hashes each against the manifest (an import); a stored record
 * the Librarian wrote itself is taken as it is.
 */
export async function cardFilesOf(reader: ZipReader, manifest: BackupManifest, verify: boolean): Promise<Map<string, CardFile>> {
  const byName = new Map(reader.entries.map((e) => [e.path, e]));
  const out = new Map<string, CardFile>();
  for (const f of manifest.files ?? []) {
    const e = byName.get(f.file);
    if (!e) throw new MtlibError(`This backup is missing ${f.file}.`);
    const data = await reader.blob(e);
    if (e.size !== f.size || data.size !== f.size) throw new MtlibError(`${f.file} in this backup is not the file its manifest describes: its size or fingerprint differs.`);
    let digest: Digest = { sha256: f.sha256, crc32: e.crc32, size: f.size };
    if (verify) {
      digest = await hashBlob(data);
      if (digest.sha256 !== f.sha256 || digest.crc32 !== e.crc32) throw new MtlibError(`${f.file} in this backup is not the file its manifest describes: its size or fingerprint differs.`);
    }
    out.set(f.file, { data, digest });
  }
  return out;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * Checks a manifest: the envelope first, in the Librarian's words (another kind or schema version is refused, never
 * converted: Core spec §4.7), then core's mtlib.schema.json, then what the schema can't say: a created that parses as
 * a date, one entry per slot, one entry per file (items and kept originals); for a card, its files (read, failed and
 * skipped) only on a card backup, each read one kept at raw/files/ + its path, no path twice ignoring case among the
 * read and failed ones (skipped ones are left out of that check: a case clash matches a kept name by definition). Files in the ZIP and the hashes of
 * originals and card files are checked by readMtlib.
 */
export function checkManifest(v: unknown): BackupManifest {
  if (!isObj(v) || v.app !== 'miditools') throw new MtlibError('This is not a Miditools file.');
  if (v.kind !== MTLIB_KIND) throw new MtlibError(`This Miditools file is a ${String(v.kind)}, not a device backup.`);
  if (v.schemaVersion !== MTLIB_SCHEMA_VERSION) {
    throw new MtlibError(`This backup has format version ${String(v.schemaVersion)}; this Librarian reads version ${MTLIB_SCHEMA_VERSION} only.`);
  }
  const bad = (what: string): never => {
    throw new MtlibError(`This backup's manifest is damaged: ${what}.`);
  };
  try {
    validateFile(v, 'mtlib.schema.json', [MTLIB_KIND], 'This backup');
  } catch (e) {
    if (!(e instanceof ProfileError)) throw e;
    bad(e.problems.map((p) => p.message).join('; '));
  }
  const m = v as unknown as BackupManifest;
  if (Number.isNaN(Date.parse(m.created))) bad('its date can’t be read');
  // Two entries for one slot leave no way to tell which one the device held; two for one file, which bytes are whose.
  const seenSlot = new Set<string>();
  const seenFile = new Set<string>();
  m.items.forEach((it, i) => {
    const key = `${it.type}:${it.bank ?? '-'}:${it.slot}`;
    if (seenSlot.has(key)) bad(`slot entry ${i + 1} repeats a slot listed before it`);
    seenSlot.add(key);
    if (seenFile.has(it.file)) bad(`slot entry ${i + 1} names a file listed before it (${it.file})`);
    seenFile.add(it.file);
  });
  const seenOriginal = new Set<string>();
  (m.originals ?? []).forEach((o, i) => {
    if (seenOriginal.has(o.file)) bad(`kept original ${i + 1} names a file listed before it (${o.file})`);
    seenOriginal.add(o.file);
  });
  if (m.route === 'files') {
    if (!m.files) bad('a card backup without its list of files');
    if (m.items.length) bad('a card backup with slots');
  } else if (m.files || m.failedFiles || m.skippedFiles || m.folder !== undefined) bad('files of a card in a backup that is not of a card');
  // FAT cards keep one file for two names that differ only in case, and compare matches by nameKey (also Unicode
  // NFC), so such a pair can't be put back and compare would show only one of them. Read and failed files share one
  // set of names; skipped ones are not in it, since a case clash is a skipped name matching a kept one.
  const seenPath = new Set<string>();
  (m.files ?? []).forEach((f, i) => {
    const why = pathProblem(f.path);
    if (why) bad(`file ${i + 1} has a path that can't be used (${why})`);
    if (f.file !== FILES_DIR + f.path) bad(`file ${i + 1} is not kept at ${FILES_DIR}${f.path}`);
    const key = nameKey(f.path);
    if (seenPath.has(key)) bad(`file ${i + 1} repeats a path listed before it, ignoring case and Unicode form (${f.path})`);
    seenPath.add(key);
  });
  (m.failedFiles ?? []).forEach((f, i) => {
    const key = nameKey(f.path);
    if (seenPath.has(key) && EARLIER_REPEAT_REASONS.has(f.reason)) throw new EarlierBackupError();
    if (seenPath.has(key)) bad(`file not read ${i + 1} repeats a path listed before it, ignoring case and Unicode form (${f.path})`);
    seenPath.add(key);
  });
  return m;
}

/**
 * Reads a .mtlib. Refuses another kind or version, a manifest naming a raw file the ZIP lacks, and a kept original or
 * card file whose bytes are not the ones its manifest describes.
 */
export async function readMtlib(data: Blob | Uint8Array): Promise<Backup> {
  const zip = data instanceof Uint8Array ? new Blob([data as BlobPart]) : data;
  const reader = await openZip(zip, MTLIB_ZIP_LIMITS);
  const byName = new Map(reader.entries.map((e) => [e.path, e]));
  const entry = byName.get('manifest.json');
  if (!entry) throw new MtlibError('This file has no manifest.json, so it is not a Miditools backup.');
  let json: unknown;
  try {
    json = JSON.parse(await reader.text(entry));
  } catch {
    throw new MtlibError('This backup\'s manifest.json is not readable JSON.');
  }
  const manifest = checkManifest(json);
  const raw = new Map<string, Uint8Array>();
  const bytesOf = async (file: string) => {
    const e = byName.get(file);
    if (!e) throw new MtlibError(`This backup is missing ${file}.`);
    return new Uint8Array(await (await reader.blob(e)).arrayBuffer());
  };
  for (const it of manifest.items) raw.set(it.file, await bytesOf(it.file));
  for (const o of manifest.originals ?? []) {
    const bytes = await bytesOf(o.file);
    if (bytes.length !== o.size || (await sha256Hex(bytes)) !== o.sha256) throw new MtlibError(`${o.file} in this backup is not the file its manifest describes: its size or fingerprint differs.`);
    raw.set(o.file, bytes);
  }
  return { manifest, raw, cards: await cardFilesOf(reader, manifest, true) };
}
