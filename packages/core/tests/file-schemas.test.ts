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
