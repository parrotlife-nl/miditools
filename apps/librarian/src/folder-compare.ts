/**
 * Compare two backups of one card or drive folder (Librarian proposal §16, user goal 2), file by file by path and by
 * the SHA-256 of each file. Paths are matched by nameKey: ignoring case, as FAT cards do, and Unicode NFC, since macOS
 * may give a name decomposed where the card holds it composed.
 */
import { nameKey } from './layout';
import { isUnlistedFolder, type BackupManifest } from './mtlib';

/**
 * not-read: a backup could not read the file (it is in its failedFiles, or under a folder there that could not be
 * listed), so nothing is known about it there; a file neither backup could read is still listed, as not read in both.
 * left-out: a backup left the file out (its skippedFiles); listed for every such file, by its path exactly as kept,
 * since a case clash shares its nameKey with the file that was kept.
 */
export type FileChange = 'same' | 'changed' | 'added' | 'removed' | 'not-read' | 'left-out';

export interface FileComparison {
  /** The newer backup's spelling when both have it. */
  path: string;
  change: FileChange;
  /** Bytes in the older backup; absent when it lacks the file. */
  sizeBefore?: number;
  sizeAfter?: number;
  /** For not-read: which backup could not read it; for left-out: which left it out. */
  missingIn?: 'older' | 'newer' | 'both';
}

type Side = Pick<BackupManifest, 'files' | 'failedFiles' | 'skippedFiles'>;

/** Whether nothing is known about the file with nameKey `k` in a backup: it failed there, or a folder above it did. */
function notReadIn(s: Side): (k: string) => boolean {
  const failed = new Set((s.failedFiles ?? []).map((f) => nameKey(f.path)));
  const folders = (s.failedFiles ?? []).filter(isUnlistedFolder).map((f) => nameKey(f.path) + '/');
  return (k) => failed.has(k) || folders.some((f) => k.startsWith(f));
}

/** Every file in either backup, sorted by path. */
export function compareFolders(older: Side, newer: Side): FileComparison[] {
  const key = nameKey;
  const a = new Map((older.files ?? []).map((f) => [key(f.path), f]));
  const b = new Map((newer.files ?? []).map((f) => [key(f.path), f]));
  const failedA = new Set((older.failedFiles ?? []).map((f) => key(f.path)));
  const failedB = new Map((newer.failedFiles ?? []).map((f) => [key(f.path), f.path]));
  const notReadA = notReadIn(older);
  const notReadB = notReadIn(newer);
  const out: FileComparison[] = [];
  for (const [k, x] of a) {
    const y = b.get(k);
    if (y) out.push({ path: y.path, change: x.sha256 === y.sha256 && x.size === y.size ? 'same' : 'changed', sizeBefore: x.size, sizeAfter: y.size });
    else if (notReadB(k)) out.push({ path: x.path, change: 'not-read', missingIn: 'newer', sizeBefore: x.size });
    else out.push({ path: x.path, change: 'removed', sizeBefore: x.size });
  }
  for (const [k, y] of b) {
    if (a.has(k)) continue;
    if (notReadA(k)) out.push({ path: y.path, change: 'not-read', missingIn: 'older', sizeAfter: y.size });
    else out.push({ path: y.path, change: 'added', sizeAfter: y.size });
  }
  for (const [k, path] of failedB) if (failedA.has(k) && !a.has(k) && !b.has(k)) out.push({ path, change: 'not-read', missingIn: 'both' });
  const skippedA = new Set((older.skippedFiles ?? []).map((f) => f.path));
  const skippedB = new Set((newer.skippedFiles ?? []).map((f) => f.path));
  for (const path of skippedA) out.push({ path, change: 'left-out', missingIn: skippedB.has(path) ? 'both' : 'older' });
  for (const path of skippedB) if (!skippedA.has(path)) out.push({ path, change: 'left-out', missingIn: 'newer' });
  return out.sort((x, y) => x.path.localeCompare(y.path));
}

export function fileChangeCounts(rows: readonly FileComparison[]): Record<FileChange, number> {
  const n: Record<FileChange, number> = { same: 0, changed: 0, added: 0, removed: 0, 'not-read': 0, 'left-out': 0 };
  for (const r of rows) n[r.change]++;
  return n;
}

/** The counts line of a card compare: "3 changed, 2 added, 1 removed, 0 not read in one, 293 the same"; files left out are counted only when there are any. */
export function fileCountsText(rows: readonly FileComparison[]): string {
  const n = fileChangeCounts(rows);
  const both = rows.filter((r) => r.change === 'not-read' && r.missingIn === 'both').length;
  const left = n['left-out'] ? `, ${n['left-out']} left out` : '';
  return `${n.changed} changed, ${n.added} added, ${n.removed} removed, ${n['not-read'] - both} not read in one${both ? `, ${both} not read in either` : ''}${left}, ${n.same} the same`;
}

/** The folder part of a path: "ROLAND/TR-8S" for "ROLAND/TR-8S/A.PRM", "" for a file at the top. */
export const folderOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf('/')));

/** The rows by folder, folders in path order, a folder's files in path order. */
export function byFolder<T extends { path: string }>(rows: readonly T[]): [string, T[]][] {
  const groups = new Map<string, T[]>();
  for (const r of [...rows].sort((x, y) => x.path.localeCompare(y.path))) {
    const f = folderOf(r.path);
    const g = groups.get(f);
    if (g) g.push(r);
    else groups.set(f, [r]);
  }
  return [...groups].sort((x, y) => x[0].localeCompare(y[0]));
}
