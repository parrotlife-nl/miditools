/** Tools' own file formats validated by core (validateFile): each test builds its own small file. */
import { describe, expect, test } from 'vitest';
import { ProfileError, validateFile } from '../src/index';

const HASH = 'a'.repeat(64);
const progress = (settings: unknown[] = []) => ({ app: 'miditools', kind: 'practice-progress', schemaVersion: 1, created: '2026-12-13T22:00:00Z', pieces: [], takes: [], settings });
const check = (v: unknown) => validateFile(v, 'mtprogress.schema.json', ['practice-progress'], 'Practice progress');

describe('mtprogress.schema.json', () => {
  test('an empty progress file and one with settings for a piece are valid', () => {
    expect(check(progress())).toEqual(progress());
    const one = progress([{ file: HASH, roles: { '0:0': 'play', '1:9': 'backing' }, view: 'falling', strictness: 'normal' }]);
    expect(check(one)).toEqual(one);
  });

  test('another kind or schema version is refused before the schema is read', () => {
    expect(() => check({ ...progress(), kind: 'pack' })).toThrow(/Practice progress is a pack file, expected practice-progress/);
    expect(() => check({ ...progress(), schemaVersion: 2 })).toThrow(/practice-progress schema version 2; this version of Miditools reads version 1 only/);
  });

  test('a bad field is refused with its path', () => {
    let err: unknown;
    try {
      check(progress([{ file: HASH, roles: {}, view: 'falling', strictness: 'loose' }]));
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(ProfileError);
    expect((err as ProfileError).problems.map((p) => p.path)).toEqual(['settings[0].strictness']);
  });
});

const exercise = { file: 'C major.mid', title: 'C major, two octaves', key: { tonic: 'C', mode: 'major' }, difficulty: 1, tempo: { min: 60, max: 120, start: 80 }, mode: 'notes', part: { track: 1, channel: 0 }, tags: ['scale'] };
const pack = (exercises: unknown[] = [exercise]) => ({ app: 'miditools', kind: 'pack', schemaVersion: 1, created: '2026-12-14', id: 'keys', title: 'Keys', description: 'Scales.', licence: 'CC0-1.0', exercises });
const checkPack = (v: unknown) => validateFile(v, 'mtpack.schema.json', ['pack'], 'Practice pack');

describe('mtpack.schema.json', () => {
  test('a pack with a keyed exercise and a drum exercise without a key is valid', () => {
    const drums = { ...exercise, file: 'drums/rock 1.mid', key: null, mode: 'timing', part: { track: 0, channel: 9 }, tags: [] };
    const p = pack([exercise, drums]);
    expect(checkPack(p)).toEqual(p);
  });

  test('another kind or schema version is refused before the schema is read', () => {
    expect(() => checkPack({ ...pack(), kind: 'practice-progress' })).toThrow(/Practice pack is a practice-progress file, expected pack/);
    expect(() => checkPack({ ...pack(), schemaVersion: 2 })).toThrow(/pack schema version 2; this version of Miditools reads version 1 only/);
  });

  test('a file path out of the pack folder and a difficulty of 6 are refused with their paths', () => {
    let err: unknown;
    try {
      checkPack(pack([{ ...exercise, file: '../other/C major.mid' }, { ...exercise, difficulty: 6 }]));
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(ProfileError);
    expect((err as ProfileError).problems.map((p) => p.path)).toEqual(['exercises[0].file', 'exercises[1].difficulty']);
  });
});
