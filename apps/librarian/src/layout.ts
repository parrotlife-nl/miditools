/**
 * Does a picked folder look like the device's card (Librarian proposal §12, §15)? Musicians mix up boot modes and pick
 * the wrong level of a card, so the folders the profile's file recipes name are looked for, and what was picked is
 * explained. Only folders a recipe names are used: without recipes the layout is not known, and nothing is checked.
 */
import { matchStorageFile, type DeviceProfile, type FileStorageRecipe, type TreeFile } from '@miditools/core';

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
    if (f && !/[{*]/.test(f) && !out.some((o) => o.toLowerCase() === f.toLowerCase())) out.push(f);
  }
  return out;
}

const lower = (s: string) => s.toLowerCase();

/**
 * Where the picked folder sits against the card layout the recipes name. `paths` are from the picked folder's root,
 * `picked` its name. Case is ignored, as on FAT cards.
 */
export function checkLayout(paths: readonly string[], picked: string, recipes: readonly FileStorageRecipe[]): LayoutCheck {
  const expected = expectedFolders(recipes);
  if (!expected.length) return { kind: 'unknown' };
  const lp = paths.map(lower);
  const under = (prefix: string, f: string) => lp.some((p) => p.startsWith(lower(prefix + f + '/')));
  const split = (prefix: string) => ({ found: expected.filter((f) => under(prefix, f)), missing: expected.filter((f) => !under(prefix, f)) });

  const top = split('');
  if (top.found.length) return { kind: 'found', ...top };

  // Deeper in: the part of each path before a device folder.
  const prefixes = new Map<string, string>();
  for (let i = 0; i < paths.length; i++) {
    for (const f of expected) {
      const at = lp[i]!.indexOf('/' + lower(f) + '/');
      if (at < 0) continue;
      const prefix = paths[i]!.slice(0, at + 1);
      if (!prefixes.has(lower(prefix))) prefixes.set(lower(prefix), prefix);
    }
  }
  if (prefixes.size) {
    const [only] = [...prefixes.values()];
    if (prefixes.size === 1 && lp.every((p) => p.startsWith(lower(only!)))) return { kind: 'above', prefix: only!, ...split(only!) };
    return { kind: 'elsewhere', places: [...prefixes.values()], expected };
  }

  // The picked folder may be a device folder (or one on the way to it): its files then match a recipe once the
  // folders above it are put back in front.
  const below = new Map<string, string>();
  for (const r of recipes) {
    const segs = r.folder.replace(/^\/+|\/+$/g, '').split('/');
    segs.forEach((seg, k) => {
      if (lower(seg) !== lower(picked) || /[{*]/.test(seg)) return;
      const prefix = segs.slice(0, k + 1).join('/') + '/';
      const fits = paths.some((p) => matchStorageFile(r, prefix + p) !== null);
      if (fits && !below.has(lower(prefix))) below.set(lower(prefix), prefix);
    });
  }
  if (below.size === 1) return { kind: 'below', prefix: [...below.values()][0]!, expected };
  return { kind: 'missing', expected, empty: paths.length === 0 };
}

/** The files with their paths from the card's root, as the check found it; the same files when it changes nothing. */
export function normalise(files: readonly TreeFile[], check: LayoutCheck): TreeFile[] {
  if (check.kind === 'above') return files.map((f) => ({ path: f.path.slice(check.prefix.length), file: f.file }));
  if (check.kind === 'below') return files.map((f) => ({ path: check.prefix + f.path, file: f.file }));
  return [...files];
}
