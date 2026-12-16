/**
 * The packs as committed in apps/practice/packs/ (proposal §11.2): every pack file against mtpack.schema.json, every
 * exercise's MIDI file present, readable, at its start tempo and with notes in its part; the files equal a fresh
 * render of the generator; and the loader that the page uses, with broken packs beside good ones.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { locatedSchemaProblems } from '@miditools/core';
import { describe, expect, test } from 'vitest';
import { renderPacks } from '../packgen/render';
import { bundledPacks } from '../src/packs/bundled';
import { PackError, exerciseSettings, loadPacks, parsePack, startTempoPct, type PackSources } from '../src/packs/pack';
import { NO_FILTER, exerciseRoles, filterExercises, tempoText, tonicPc } from '../src/packs/view';
import { readSong } from '../src/song';

const ROOT = decodeURIComponent(new URL('../packs/', import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, '$1');
const paths = (v: unknown) => locatedSchemaProblems(v, 'mtpack.schema.json').map((p) => p.path);

function filesUnder(dir: string, base = ''): string[] {
  return readdirSync(join(dir, base)).flatMap((name) => {
    const rel = base ? `${base}/${name}` : name;
    return statSync(join(dir, rel)).isDirectory() ? filesUnder(dir, rel) : [rel];
  });
}
const FILES = filesUnder(ROOT);
const PACK_PATHS = FILES.filter((f) => f.endsWith('/pack.mtpack'));

/** The committed packs as the page gets them, read from disk instead of fetched. */
const diskSources = (): PackSources => ({
  packs: Object.fromEntries(PACK_PATHS.map((p) => [`packs/${p}`, readFileSync(join(ROOT, p), 'utf8')])),
  mids: Object.fromEntries(FILES.filter((f) => f.endsWith('.mid')).map((f) => [`packs/${f}`, async () => new Uint8Array(readFileSync(join(ROOT, f)))])),
});

describe('the committed packs', () => {
  test('three packs: keys, drums and timing', () => {
    expect(PACK_PATHS.sort()).toEqual(['drums/pack.mtpack', 'keys/pack.mtpack', 'timing/pack.mtpack']);
  });

  test('every pack file matches mtpack.schema.json', () => {
    for (const p of PACK_PATHS) expect(paths(JSON.parse(readFileSync(join(ROOT, p), 'utf8'))), p).toEqual([]);
  });

  test('the pack schema refuses a path with .., a tonic H, difficulty 6 and an unknown key', () => {
    const v = JSON.parse(readFileSync(join(ROOT, 'keys/pack.mtpack'), 'utf8'));
    v.exercises[0].file = '../x.mid';
    v.exercises[1].key.tonic = 'H';
    v.exercises[2].difficulty = 6;
    v.exercises[3].extra = 1;
    expect(paths(v)).toEqual(['exercises[0].file', 'exercises[1].key', 'exercises[2].difficulty', 'exercises[3]']);
  });

  test('exercises per pack: keys 166 (96 scales, 60 arpeggios, 5 melodies, 5 basslines), drums 17 (13 grooves, 4 fills), timing 10', () => {
    const { packs, problems } = loadPacks(diskSources());
    expect(problems).toEqual([]);
    expect(Object.fromEntries(packs.map((p) => [p.pack.id, p.pack.exercises.length]))).toEqual({ drums: 17, keys: 166, timing: 10 });
    const keys = packs.find((p) => p.pack.id === 'keys')!.pack.exercises;
    const count = (tag: string) => keys.filter((e) => e.tags.includes(tag)).length;
    expect([count('scale'), count('arpeggio'), count('melody'), count('bassline')]).toEqual([96, 60, 5, 5]);
  });

  test('every exercise: its file is there and reads, plays at its start tempo, and its part has notes; min ≤ start ≤ max', () => {
    for (const p of PACK_PATHS) {
      const folder = p.split('/')[0];
      const pack = parsePack(readFileSync(join(ROOT, p), 'utf8'), p);
      for (const e of pack.exercises) {
        const at = `${folder}/${e.file}`;
        expect(FILES, at).toContain(at);
        const song = readSong(new Uint8Array(readFileSync(join(ROOT, at))), e.title);
        expect(startTempoPct(e.tempo.start, song.tempo[0].bpm), at).toBe(100);
        expect(e.tempo.min <= e.tempo.start && e.tempo.start <= e.tempo.max, at).toBe(true);
        const row = song.rows.find((r) => r.track === e.part.track && r.channel === e.part.channel);
        expect(row?.notes ?? 0, at).toBeGreaterThan(0);
        expect(exerciseRoles(song.rows, e.part)?.[row!.id], at).toBe('play');
      }
    }
  });

  test('a bassline plays the bass and has the drums as backing', () => {
    const pack = parsePack(readFileSync(join(ROOT, 'keys/pack.mtpack'), 'utf8'), 'keys');
    const e = pack.exercises.find((x) => x.file === 'basslines/house.mid')!;
    const song = readSong(new Uint8Array(readFileSync(join(ROOT, 'keys', e.file))), e.title);
    expect(exerciseRoles(song.rows, e.part)).toEqual({ '1:0': 'play', '2:9': 'backing' });
  });

  test('the committed files equal a fresh render, byte for byte, with no file left over', () => {
    const fresh = renderPacks();
    const generated = new Set([...fresh.keys()].map((p) => p.split('/')[0]));
    const committed = FILES.filter((f) => generated.has(f.split('/')[0]));
    expect(committed.sort()).toEqual([...fresh.keys()].sort());
    for (const [path, data] of fresh) {
      const disk = readFileSync(join(ROOT, path));
      if (typeof data === 'string') expect(readFileSync(join(ROOT, path), 'utf8'), path).toBe(data);
      else expect(new Uint8Array(disk).every((b, i) => b === data[i]) && disk.length === data.length, path).toBe(true);
    }
  });

  test('the page bundles every pack and MIDI file of the folder', () => {
    const b = bundledPacks();
    expect(Object.keys(b.packs).map((p) => p.replace(/^.*packs\//, '')).sort()).toEqual(PACK_PATHS.sort());
    expect(Object.keys(b.mids).length).toBe(FILES.filter((f) => f.endsWith('.mid')).length);
    expect(loadPacks(b).problems).toEqual([]);
  });

  test('filters: D in the keys pack at difficulty 1 is the D major scale; the tag "fill" finds the 4 fills', () => {
    const { packs } = loadPacks(diskSources());
    const d = filterExercises(packs, { ...NO_FILTER, pack: 'keys', difficulty: '1', key: '2' });
    expect(d.map((l) => l.exercise.title)).toEqual(['D major scale']);
    expect(filterExercises(packs, { ...NO_FILTER, tag: 'fill' })).toHaveLength(4);
    // C# minor and Db major are one key in the filter.
    const one = filterExercises(packs, { ...NO_FILTER, key: '1', tag: 'scale' }).map((l) => l.exercise.key!.tonic);
    expect(new Set(one)).toEqual(new Set(['C#', 'Db']));
    expect(one).toHaveLength(8);
  });
});

describe('the pack loader', () => {
  const good = { app: 'miditools', kind: 'pack', schemaVersion: 1, created: '2026-12-13', id: 'mine', title: 'Mine', description: '', licence: 'CC0-1.0', exercises: [
    { file: 'a.mid', title: 'A', key: { tonic: 'Bb', mode: 'dorian' }, difficulty: 2, tempo: { min: 60, max: 120, start: 90 }, mode: 'notes', part: { track: 1, channel: 0 }, tags: ['scale'] },
  ] };
  const text = (over: Record<string, unknown>) => JSON.stringify({ ...good, ...over });
  const bytes = async () => new Uint8Array([1, 2, 3]);

  test('refuses schema version 2 and another kind, saying which', () => {
    expect(() => parsePack(text({ schemaVersion: 2 }), 'mine/pack.mtpack')).toThrow(new PackError('mine/pack.mtpack is a pack of schema version 2; this version of Practice reads version 1 only.'));
    expect(() => parsePack(text({ kind: 'practice-progress' }), 'mine/pack.mtpack')).toThrow(new PackError('mine/pack.mtpack is a Miditools file of another kind (practice-progress), not a pack.'));
    expect(() => parsePack('{', 'x')).toThrow('x is not a pack: it is not JSON.');
    expect(() => parsePack(JSON.stringify({ app: 'other' }), 'x')).toThrow('x is not a Miditools file.');
  });

  test('a damaged pack says what is wrong', () => {
    // Each refused for its own reason: the one place the schema finds wrong (null: the pack itself), then the refusal.
    const refusedAt = (over: Record<string, unknown>, at: string | null) => {
      expect(paths(JSON.parse(text(over))), JSON.stringify(over)).toEqual([at]);
      expect(() => parsePack(text(over), 'x')).toThrow('x is damaged');
    };
    refusedAt({ exercises: [{ ...good.exercises[0], file: '../a.mid' }] }, 'exercises[0].file');
    refusedAt({ id: 'Mine' }, 'id');
    refusedAt({ extra: 1 }, null);
    refusedAt({ exercises: [{ ...good.exercises[0], key: { tonic: 'H', mode: 'major' } }] }, 'exercises[0].key');
    refusedAt({ exercises: [{ ...good.exercises[0], difficulty: 6 }] }, 'exercises[0].difficulty');
  });

  test("Practice's own checks: min ≤ start ≤ max and a file listed twice, named in the message", () => {
    const e = good.exercises[0];
    expect(() => parsePack(text({ exercises: [{ ...e, tempo: { min: 100, max: 120, start: 90 } }] }), 'x')).toThrow('x is damaged: exercises[0].tempo must have min ≤ start ≤ max.');
    expect(() => parsePack(text({ exercises: [e, { ...e, title: 'B' }] }), 'x')).toThrow('x is damaged: a.mid is listed twice.');
  });

  test('a broken pack is reported and the others still load', () => {
    const { packs, problems } = loadPacks({
      packs: { 'p/good/pack.mtpack': text({}), 'p/newer/pack.mtpack': text({ id: 'newer', schemaVersion: 2 }), 'p/gap/pack.mtpack': text({ id: 'gap', exercises: [{ ...good.exercises[0], file: 'b.mid' }] }) },
      mids: { 'p/good/a.mid': bytes, 'p/gap/a.mid': bytes },
    });
    expect(packs.map((p) => p.folder)).toEqual(['good']);
    expect(problems).toEqual(['gap/pack.mtpack lists a file that is not in the pack: b.mid.', 'newer/pack.mtpack is a pack of schema version 2; this version of Practice reads version 1 only.']);
  });

  test('two packs with one id: the second is refused', () => {
    const { packs, problems } = loadPacks({ packs: { 'p/a/pack.mtpack': text({}), 'p/b/pack.mtpack': text({}) }, mids: { 'p/a/a.mid': bytes, 'p/b/a.mid': bytes } });
    expect(packs.map((p) => p.folder)).toEqual(['a']);
    expect(problems).toEqual(['b/pack.mtpack uses the id mine, which another pack has.']);
  });

  test('start tempo %: 90 BPM from a file at 120 is 75 %; tonics by pitch class', () => {
    expect(startTempoPct(90, 120)).toBe(75);
    expect(startTempoPct(80, 80)).toBe(100);
    expect([tonicPc('C'), tonicPc('C#'), tonicPc('Db'), tonicPc('Cb'), tonicPc('B'), tonicPc('E#')]).toEqual([0, 1, 1, 11, 11, 5]);
  });

  test('opening an exercise sets its mode and the tempo % of its start tempo, within 25–120 %', () => {
    const at = (start: number) => ({ mode: 'timing' as const, tempo: { min: 20, max: 300, start } });
    // 90 BPM from a file at 120 BPM: 75 %. 40 from 200 would be 20 %: the control's floor is 25 %. 150 from 100: 120 %.
    expect(exerciseSettings(at(90), 120)).toEqual({ mode: 'timing', tempoPct: 75 });
    expect(exerciseSettings(at(40), 200)).toEqual({ mode: 'timing', tempoPct: 25 });
    expect(exerciseSettings(at(150), 100)).toEqual({ mode: 'timing', tempoPct: 120 });
    expect(exerciseSettings({ mode: 'notes', tempo: { min: 60, max: 160, start: 80 } }, 80)).toEqual({ mode: 'notes', tempoPct: 100 });
  });

  test('the tempo shows as visible text: the start and the range', () => {
    expect(tempoText({ min: 60, max: 160, start: 80 })).toBe('80 BPM (60–160)');
  });

  test('an exercise whose part has no notes gets no roles', () => {
    const rows = [{ id: '0:0', track: 0, channel: 0, name: 'Tempo', drums: false, notes: 0 }, { id: '1:0', track: 1, channel: 0, name: 'Keys', drums: false, notes: 8 }];
    expect(exerciseRoles(rows, { track: 0, channel: 0 })).toBeNull();
    expect(exerciseRoles(rows, { track: 2, channel: 0 })).toBeNull();
    expect(exerciseRoles(rows, { track: 1, channel: 0 })).toEqual({ '0:0': 'mute', '1:0': 'play' });
  });
});

describe('the start card', () => {
  test.todo(
    'with no pack that could be read, the start card leaves out Try a demo exercise and Open a MIDI file… is the primary button; the bundled packs come from import.meta.glob at build time, so no e2e page can run without them, and the card is built inside the app class with no seam to pass other packs',
  );
});
