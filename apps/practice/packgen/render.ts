/**
 * The pack generator (Practice proposal §11.2): renders every built-in pack, deterministically, as the files of
 * apps/practice/packs/<id>/: a pack.mtpack and the exercises' MIDI files. Practice never imports this; it reads the
 * rendered files. Run `node apps/practice/packgen/run.mjs` to write them; the tests check the committed files equal a
 * fresh render.
 */
import { PACK_FILE, PACK_KIND, PACK_SCHEMA_VERSION, type PackFile } from '../src/packs/pack';
import { drumsPack } from './drums';
import { keysPack, type Rendered } from './keys';
import { timingPack } from './timing';

/** Written into every pack: a fixed date keeps the render byte-identical. */
export const CREATED = '2026-12-13';

interface PackDef {
  id: string;
  title: string;
  description: string;
  exercises: () => Rendered[];
}

export const PACKS: PackDef[] = [
  {
    id: 'keys',
    title: 'Keys',
    description: 'Scales and modes in all 12 keys, arpeggios with their inversions, short melodies, and basslines per style over a drum backing.',
    exercises: keysPack,
  },
  {
    id: 'drums',
    title: 'Drums',
    description: 'Grooves per style and difficulty (four on the floor, breakbeat, half-time, shuffle, Afro and Latin basics) and fills, on General MIDI drums.',
    exercises: drumsPack,
  },
  {
    id: 'timing',
    title: 'Timing drills',
    description: '8ths, off-beats, 16ths, triplets and accents against the click, for keys or for pads.',
    exercises: timingPack,
  },
];

/** The pack file's text: the envelope and fields one per line, then one exercise per line, so diffs stay readable. */
export function packText(pack: PackFile): string {
  const { exercises, ...head } = pack;
  const lines = Object.entries(head).map(([k, v]) => `  ${JSON.stringify(k)}: ${JSON.stringify(v)},`);
  return `{\n${lines.join('\n')}\n  "exercises": [\n${exercises.map((e) => `    ${JSON.stringify(e)}`).join(',\n')}\n  ]\n}\n`;
}

/** Every file of every pack: path under apps/practice/packs/ → contents. */
export function renderPacks(): Map<string, Uint8Array | string> {
  const out = new Map<string, Uint8Array | string>();
  for (const def of PACKS) {
    const rendered = def.exercises();
    const pack: PackFile = {
      app: 'miditools',
      kind: PACK_KIND,
      schemaVersion: PACK_SCHEMA_VERSION,
      created: CREATED,
      id: def.id,
      title: def.title,
      description: def.description,
      licence: 'CC0-1.0',
      exercises: rendered.map((r) => r.exercise),
    };
    out.set(`${def.id}/${PACK_FILE}`, packText(pack));
    for (const r of rendered) {
      const path = `${def.id}/${r.exercise.file}`;
      if (out.has(path)) throw new Error(`two exercises write ${path}`);
      out.set(path, r.midi);
    }
  }
  return out;
}
