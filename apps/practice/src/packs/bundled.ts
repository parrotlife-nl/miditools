/**
 * The packs shipped with Practice: every folder in apps/practice/packs/ with a pack.mtpack, found at build time, so
 * a new pack folder is offered after the next build without a code change. MIDI files are emitted as their own
 * files (no-inline: inlined, ~190 small files would double the page's script) and fetched when chosen.
 */
import type { PackSources } from './pack';

const packs = import.meta.glob('../../packs/*/pack.mtpack', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
const urls = import.meta.glob('../../packs/*/**/*.mid', { query: '?url&no-inline', import: 'default', eager: true }) as Record<string, string>;

async function fetchBytes(url: string): Promise<Uint8Array> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`could not fetch it (${res.status})`);
  return new Uint8Array(await res.arrayBuffer());
}

export const bundledPacks = (): PackSources => ({
  packs,
  mids: Object.fromEntries(Object.entries(urls).map(([path, url]) => [path, () => fetchBytes(url)])),
});
