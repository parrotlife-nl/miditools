/**
 * Does a picked folder look like the device's card (Librarian proposal §12, §15)? Musicians mix up boot modes and pick
 * the wrong level of a card, so the folders the profile's file recipes name are looked for, and what was picked is
 * explained. Only folders a recipe names are used: without recipes the layout is not known, and nothing is checked.
 */
import { type DeviceProfile, type FileStorageRecipe } from '@miditools/core';

export type LayoutCheck =
  /** The profile names no folders. */
  | { kind: 'unknown' }
  /** The device's folders are at the top of the picked folder. */
  | { kind: 'found'; found: string[]; missing: string[] }
  /** Everything picked is inside `prefix`, which holds the device's folders: paths start there. */
  | { kind: 'above'; prefix: string; found: string[]; missing: string[] }
  /** The picked folder is one of the device's own folders: paths get `prefix`, as they are on the card. */
  | { kind: 'below'; prefix: string; expected: string[] }
  /** The device's folders are deeper in, but not in one place alone: kept as picked. */
  | { kind: 'elsewhere'; places: string[]; expected: string[] }
  /** None of the device's folders is here. */
  | { kind: 'missing'; expected: string[]; empty: boolean };

/** The profile's files route recipes, by item type. */
export function fileRecipes(p: DeviceProfile | null): FileStorageRecipe[] {
  const route = p?.storage?.routes?.find((r) => r.type === 'files');
  return Object.values(route?.file_storage_recipes ?? {}).filter((r): r is FileStorageRecipe => !!r);
}

/** Whether the profile has a route that backs up a card or drive folder. */
export const hasFilesRoute = (p: DeviceProfile) => !!p.storage?.routes?.some((r) => r.type === 'files');

/** The recipe folders to look for: literal ones only (a folder with a placeholder can't be looked up by name). */
function expectedFolders(recipes: readonly FileStorageRecipe[]): string[] {
  const out: string[] = [];
  for (const r of recipes) {
    const f = r.folder.replace(/^\/+|\/+$/g, '');
    if (f && !/[{*]/.test(f) && !out.some((o) => nameKey(o) === nameKey(f))) out.push(f);
  }
  return out;
}

/** How a path or a folder name is compared: Unicode NFC, then lower case, as FAT cards ignore case. */
export const nameKey = (s: string) => s.normalize('NFC').toLowerCase();

const segments = (folder: string) => folder.replace(/^\/+|\/+$/g, '').split('/');

/**
 * Where `folder` (segments) starts in `path` (segments) with at least one more segment after it, or -1. Segments are
 * compared whole, by nameKey, never by string index: lower-casing can change a string's length ("İ" becomes two code
 * units), so an index into the lowered path would not point into the original.
 */
function folderAt(path: readonly string[], folder: readonly string[], from = 0): number {
  for (let j = from; j + folder.length < path.length; j++) if (folder.every((f, k) => nameKey(path[j + k]!) === nameKey(f))) return j;
  return -1;
}

/**
 * Where the picked folder sits against the card layout the recipes name. `paths` are from the picked folder's root,
 * `picked` its name. Case is ignored, as on FAT cards.
 */
export function checkLayout(paths: readonly string[], picked: string, recipes: readonly FileStorageRecipe[]): LayoutCheck {
  const expected = expectedFolders(recipes);
  if (!expected.length) return { kind: 'unknown' };
  const segs = paths.map((p) => p.split('/'));
  const exp = expected.map(segments);

  const top = { found: expected.filter((_, i) => segs.some((p) => folderAt(p, exp[i]!) === 0)), missing: expected.filter((_, i) => !segs.some((p) => folderAt(p, exp[i]!) === 0)) };
  if (top.found.length) return { kind: 'found', ...top };

  // Deeper in: the folders of each path before a device folder, in their own spelling.
  const prefixes = new Map<string, string[]>();
  for (const p of segs) {
    for (const f of exp) {
      const at = folderAt(p, f, 1);
      if (at < 1) continue;
      const before = p.slice(0, at);
      const k = before.map(nameKey).join('/');
      if (!prefixes.has(k)) prefixes.set(k, before);
    }
  }
  if (prefixes.size) {
    const places = [...prefixes.values()].map((b) => b.join('/') + '/');
    if (prefixes.size === 1) {
      const only = [...prefixes.values()][0]!;
      const inside = (p: readonly string[]) => p.length > only.length && only.every((s, i) => nameKey(p[i]!) === nameKey(s));
      if (segs.every(inside)) {
        const rest = segs.map((p) => p.slice(only.length));
        const found = expected.filter((_, i) => rest.some((p) => folderAt(p, exp[i]!) === 0));
        if (found.length) return { kind: 'above', prefix: places[0]!, found, missing: expected.filter((f) => !found.includes(f)) };
      }
    }
    return { kind: 'elsewhere', places, expected };
  }

  // The picked folder may be a device folder (or one on the way to it). Named as the device's folder itself, it is
  // one, whatever its files are called (the Deluge's factory presets match no numbered recipe); on the way to it, the
  // rest of the way must be there.
  const below = new Map<string, string>();
  if (paths.length) {
    for (const f of exp) {
      f.forEach((seg, k) => {
        if (nameKey(seg) !== nameKey(picked)) return;
        const rest = f.slice(k + 1);
        if (rest.length && !segs.some((p) => folderAt(p, rest) === 0)) return;
        const prefix = f.slice(0, k + 1).join('/') + '/';
        if (!below.has(nameKey(prefix))) below.set(nameKey(prefix), prefix);
      });
    }
  }
  if (below.size === 1) return { kind: 'below', prefix: [...below.values()][0]!, expected };
  return { kind: 'missing', expected, empty: paths.length === 0 };
}

/**
 * The files (or failed parts, a subfolder's path ending in "/") with their paths from the card's root, as the check
 * found it; the same entries when it changes nothing.
 */
export function normalise<T extends { path: string }>(entries: readonly T[], check: LayoutCheck): T[] {
  // By whole folders, not characters: a file's spelling of the prefix may differ from the one shown, in case.
  const drop = check.kind === 'above' ? check.prefix.split('/').length - 1 : 0;
  if (check.kind === 'above') return entries.map((f) => ({ ...f, path: f.path.split('/').slice(drop).join('/') }));
  if (check.kind === 'below') return entries.map((f) => ({ ...f, path: check.prefix + f.path }));
  return [...entries];
}
