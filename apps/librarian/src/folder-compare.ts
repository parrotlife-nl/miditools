/**
 * Compare two backups of one card or drive folder (Librarian proposal §16, user goal 2), file by file by path and by
 * the SHA-256 of each file. Paths are matched by nameKey: ignoring case, as FAT cards do, and Unicode NFC, since macOS
 * may give a name decomposed where the card holds it composed.
 */
import { nameKey } from './layout';
import type { BackupManifest } from './mtlib';

/**
 * not-read: a backup could not read the file (it is in its failedFiles), so nothing is known about it there; a file
 * neither backup could read is still listed, as not read in both.
 */
export type FileChange = 'same' | 'changed' | 'added' | 'removed' | 'not-read';

export interface FileComparison {
  /** The newer backup's spelling when both have it. */
  path: string;
  change: FileChange;
  /** Bytes in the older backup; absent when it lacks the file. */
  sizeBefore?: number;
  sizeAfter?: number;
  /** For not-read: which backup could not read it. */
  missingIn?: 'older' | 'newer' | 'both';
}

type Side = Pick<BackupManifest, 'files' | 'failedFiles'>;

/** Every file in either backup, sorted by path. */
export function compareFolders(older: Side, newer: Side): FileComparison[] {
  const key = nameKey;
  const a = new Map((older.files ?? []).map((f) => [key(f.path), f]));
  const b = new Map((newer.files ?? []).map((f) => [key(f.path), f]));
  const failedA = new Set((older.failedFiles ?? []).map((f) => key(f.path)));
  const failedB = new Map((newer.failedFiles ?? []).map((f) => [key(f.path), f.path]));
  const out: FileComparison[] = [];
  for (const [k, x] of a) {
    const y = b.get(k);
    if (y) out.push({ path: y.path, change: x.sha256 === y.sha256 && x.size === y.size ? 'same' : 'changed', sizeBefore: x.size, sizeAfter: y.size });
    else if (failedB.has(k)) out.push({ path: x.path, change: 'not-read', missingIn: 'newer', sizeBefore: x.size });
    else out.push({ path: x.path, change: 'removed', sizeBefore: x.size });
  }
  for (const [k, y] of b) {
    if (a.has(k)) continue;
    if (failedA.has(k)) out.push({ path: y.path, change: 'not-read', missingIn: 'older', sizeAfter: y.size });
    else out.push({ path: y.path, change: 'added', sizeAfter: y.size });
  }
  for (const [k, path] of failedB) if (failedA.has(k) && !a.has(k) && !b.has(k)) out.push({ path, change: 'not-read', missingIn: 'both' });
  return out.sort((x, y) => x.path.localeCompare(y.path));
}

export function fileChangeCounts(rows: readonly FileComparison[]): Record<FileChange, number> {
  const n: Record<FileChange, number> = { same: 0, changed: 0, added: 0, removed: 0, 'not-read': 0 };
  for (const r of rows) n[r.change]++;
  return n;
}

/** The counts line of a card compare: "3 changed, 2 added, 1 removed, 0 not read in one, 293 the same". */
export function fileCountsText(rows: readonly FileComparison[]): string {
  const n = fileChangeCounts(rows);
  const both = rows.filter((r) => r.change === 'not-read' && r.missingIn === 'both').length;
  return `${n.changed} changed, ${n.added} added, ${n.removed} removed, ${n['not-read'] - both} not read in one${both ? `, ${both} not read in either` : ''}, ${n.same} the same`;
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
