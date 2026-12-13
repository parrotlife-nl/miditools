/**
 * Build-time resolving (Profiles proposal §6): every device in profiles/ → one resolved JSON, plus index.json, for
 * /data/profiles/<version>/. Shared by the Vite plugin (build and dev server) and the tests, so CI checks exactly what ships.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ATTRIBUTION_NOTE, EXTENSIONS_ATTRIBUTION, generalMidi, MIDI_GUIDE_NOTICE, PROFILES_VERSION, resolveProfile, UPSTREAM_TODO_FILE, validateUpstreamTodo } from '../packages/core/src/profiles/index';
export { PROFILES_PATH } from '../packages/core/src/profiles/index';
import type { DeviceProfile, MidiGuidePin, ProfileIndex, VerificationStatus } from '../packages/core/src/profiles/index';

const read = (p: string) => readFileSync(p, 'utf8');
const json = (p: string): unknown => JSON.parse(read(p));

/** Relative paths of files with `ext` under `dir`, as manufacturer/device (without the extension). */
function devices(dir: string, ext: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((m) => m.isDirectory())
    .flatMap((m) => readdirSync(join(dir, m.name)).filter((f) => f.endsWith(ext) && !f.endsWith('.triggers.csv')).map((f) => `${m.name}/${f.slice(0, -ext.length)}`))
    .sort();
}

/** Resolves every profile in `root` (the profiles/ folder); General MIDI first. Throws on the first device that fails. */
export function resolveAll(root: string): DeviceProfile[] {
  const source = json(join(root, 'midi-guide/source.json')) as { repository: string; commit: string };
  const guide = devices(join(root, 'midi-guide'), '.csv');
  const exts = devices(join(root, 'extensions'), '.mtdevice');
  const overrides = devices(join(root, 'overrides'), '.mtdevice');
  const paths = [...new Set([...guide, ...exts])].sort();
  // An override corrects a base; one for a device that has none would be dropped without a word.
  const orphans = overrides.filter((o) => !paths.includes(o));
  if (orphans.length) throw new Error(`Overrides without a MIDI Guide file or extension: ${orphans.join(', ')}`);
  // The Attribution line is an export convention; a repository file's credit comes from the resolver.
  const reserved = [...exts.map((p) => `extensions/${p}`), ...overrides.map((p) => `overrides/${p}`)].filter((f) =>
    ((json(join(root, `${f}.mtdevice`)) as { notes?: string[] }).notes ?? []).some((n) => n.startsWith(ATTRIBUTION_NOTE)),
  );
  if (reserved.length) throw new Error(`Notes starting with "${ATTRIBUTION_NOTE}" are reserved for exported files: ${reserved.join(', ')}`);
  const out = [generalMidi()];
  for (const path of paths) {
    const csv = join(root, 'midi-guide', `${path}.csv`);
    const triggers = join(root, 'midi-guide', `${path}.triggers.csv`);
    const pin: MidiGuidePin = { repository: source.repository, commit: source.commit, path };
    const extension = exts.includes(path) ? json(join(root, 'extensions', `${path}.mtdevice`)) : undefined;
    const own = overrides.includes(path) ? [json(join(root, 'overrides', `${path}.mtdevice`))] : [];
    out.push(
      resolveProfile({
        controlsCsv: existsSync(csv) ? read(csv) : undefined,
        triggersCsv: existsSync(triggers) ? read(triggers) : undefined,
        pin,
        extension,
        overrides: own,
        // Credited only where Miditools data was used, so a MIDI Guide-only profile names MIDI Guide alone.
        attribution: extension !== undefined || own.length ? [EXTENSIONS_ATTRIBUTION] : [],
      }),
    );
  }
  const ids = out.map((p) => p.id);
  const dup = ids.filter((id, i) => ids.indexOf(id) !== i);
  if (dup.length) throw new Error(`Duplicate profile ids: ${dup.join(', ')}`);
  return out;
}

const STATUSES: VerificationStatus[] = ['hardware', 'documentation', 'community', 'untested'];

/** Statuses a profile's facts carry, strongest first. MIDI Guide rows count as community data even without a source line. */
function verification(p: DeviceProfile): VerificationStatus[] {
  const has = new Set(p.sources.map((s) => s.status));
  if (p.base.midi_guide) has.add('community');
  return STATUSES.filter((s) => has.has(s));
}

export function profileIndex(profiles: DeviceProfile[]): ProfileIndex {
  return {
    app: 'miditools',
    kind: 'device-profile-index',
    schemaVersion: 1,
    version: PROFILES_VERSION,
    profiles: profiles.map((p) => ({
      id: p.id,
      manufacturer: p.manufacturer,
      model: p.model,
      ...(p.engine?.device_type ? { device_type: p.engine.device_type } : {}),
      file: `${p.id}.json`,
      known: {
        notes: p.triggers.length > 0 || Object.values(p.voices).some((v) => v.note !== null),
        controls: p.controls.length > 0,
        voices: Object.keys(p.voices).length > 0,
        engine: !!p.engine,
        sequencer: !!p.sequencer,
        storage: !!p.storage,
        timing: !!p.timing,
      },
      todo: p.notes.filter((n) => n.startsWith('TODO')).length,
      ...(verification(p).length ? { verification: verification(p) } : {}),
    })),
    // Each work once, however many profiles draw on it.
    attribution: [...new Map(profiles.flatMap((p) => p.attribution).map((a) => [`${a.work} ${a.source}`, a])).values()],
  };
}

/** File name under /data/profiles/<version>/ → JSON text. */
export function publishedFiles(root: string): Map<string, string> {
  const profiles = resolveAll(root);
  const files = new Map<string, string>();
  for (const p of profiles) files.set(`${p.id}.json`, JSON.stringify(p));
  files.set('index.json', JSON.stringify(profileIndex(profiles)));
  files.set(MIDI_GUIDE_NOTICE, read(join(root, 'midi-guide', 'LICENSE')));
  // Validated here so a bad list fails the build rather than Contribute in the browser.
  files.set(UPSTREAM_TODO_FILE, JSON.stringify(validateUpstreamTodo(json(join(root, UPSTREAM_TODO_FILE)), `profiles/${UPSTREAM_TODO_FILE}`)));
  return files;
}
