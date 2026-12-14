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

const HASH_B = 'b'.repeat(64);
const item = { type: 'program', slot: 0, name: 'Dark Pad', size: 336, sha256: HASH, file: 'raw/program-0.syx' };
const backup = (extra: Record<string, unknown> = {}) => ({
  app: 'miditools',
  kind: 'device-backup',
  schemaVersion: 1,
  created: '2026-12-14T08:00:00Z',
  device: { profile: 'xd', manufacturer: 'KORG', model: 'minilogue xd', profileVersion: '1' },
  route: 'sysex',
  note: '',
  tags: ['gig set'],
  items: [item],
  failed: [{ type: 'program', slot: 1, reason: 'no answer' }],
  ...extra,
});
const checkBackup = (v: unknown) => validateFile(v, 'mtlib.schema.json', ['device-backup'], 'Backup');
const backupPaths = (v: unknown): (string | null)[] => {
  try {
    checkBackup(v);
  } catch (e) {
    expect(e).toBeInstanceOf(ProfileError);
    return (e as ProfileError).problems.map((p) => p.path);
  }
  return [];
};

describe('mtlib.schema.json', () => {
  test('a backup with one program and one failed slot is valid', () => {
    expect(checkBackup(backup())).toEqual(backup());
  });

  test('a bank, a null name, an empty failed list and an original are valid', () => {
    const b = backup({
      items: [{ ...item, bank: 1, name: null, file: 'raw/program-1-0.syx' }],
      failed: [],
      originals: [{ file: 'raw/originals/bank A.syx', sha256: HASH_B, size: 4104 }],
    });
    expect(checkBackup(b)).toEqual(b);
  });

  test('schema version 2 is refused before the schema is read', () => {
    expect(() => checkBackup(backup({ schemaVersion: 2 }))).toThrow(/device-backup schema version 2; this version of Miditools reads version 1 only/);
  });

  test('a device without a profile, and profileVersion at the top level, are refused with their paths', () => {
    const { profile: _, ...noProfile } = backup().device;
    expect(backupPaths(backup({ device: noProfile }))).toEqual(['device']);
    expect(backupPaths(backup({ profileVersion: '1' }))).toEqual([null]);
  });

  test('an unknown top-level key and an unknown route are refused', () => {
    expect(backupPaths(backup({ comment: 'x' }))).toEqual([null]);
    expect(backupPaths(backup({ route: 'midi' }))).toEqual(['route']);
  });

  const cardFile = (path: string) => ({ path, size: 1024, sha256: HASH_B, file: `raw/files/${path}` });
  const card = (extra: Record<string, unknown> = {}) => {
    const { failed: _, ...b } = backup({ route: 'files', items: [], folder: 'TR-8S card', ...extra });
    return b;
  };

  test('a card backup: a folder tree, a file it could not read, and no items, is valid', () => {
    const b = card({
      files: [cardFile('ROLAND/TR-8S/BACKUP/x.bin'), cardFile('readme.txt'), cardFile('ROLAND/.hidden/kit 1.prm')],
      failedFiles: [{ path: 'ROLAND/TR-8S/locked.bin', reason: 'NotReadableError' }],
    });
    expect(checkBackup(b)).toEqual(b);
  });

  test('skippedFiles: names failedFiles would refuse are kept for display, with their reason', () => {
    const b = card({
      files: [cardFile('a.bin')],
      skippedFiles: [
        { path: '../x.bin', reason: 'unsafe-name' },
        { path: 'C:\\WAV\\kick.wav', reason: 'unsafe-name' },
        { path: 'A.BIN', reason: 'case-clash' },
        { path: 'x'.repeat(1024), reason: 'case-clash' },
        { path: '\u{1F600}'.repeat(1024), reason: 'case-clash' },
      ],
    });
    expect(checkBackup(b)).toEqual(b);
  });

  test('skippedFiles: an empty or over-1024-character path, a control character, an unknown reason or key are refused', () => {
    const b = card({
      files: [cardFile('a.bin')],
      skippedFiles: [
        { path: '', reason: 'unsafe-name' },
        { path: 'x'.repeat(1025), reason: 'unsafe-name' },
        { path: '\u{1F600}'.repeat(1025), reason: 'unsafe-name' },
        { path: 'a\u0000b', reason: 'unsafe-name' },
        { path: 'a\nb', reason: 'unsafe-name' },
        { path: 'a\u001fb', reason: 'unsafe-name' },
        { path: 'a\u007fb', reason: 'unsafe-name' },
        { path: 'ok.bin', reason: 'too-big' },
        { path: 'ok.bin', reason: 'unsafe-name', size: 1 },
      ],
    });
    expect(backupPaths(b)).toEqual([
      'skippedFiles[0].path', 'skippedFiles[0].path',
      'skippedFiles[1].path',
      'skippedFiles[2].path',
      'skippedFiles[3].path',
      'skippedFiles[4].path',
      'skippedFiles[5].path',
      'skippedFiles[6].path',
      'skippedFiles[7].reason',
      'skippedFiles[8]',
    ]);
  });

  test('each refused path form is refused at its path, in files and failedFiles', () => {
    const bad = ['/ROLAND/x.bin', 'ROLAND//x.bin', 'ROLAND/', './x.bin', 'ROLAND/./x.bin', 'ROLAND/../x.bin', '..', 'ROLAND\\x.bin', ''];
    const b = card({ files: bad.map((path) => ({ ...cardFile('x.bin'), path })), failedFiles: bad.map((path) => ({ path, reason: 'x' })) });
    expect(backupPaths(b)).toEqual([...bad.map((_, i) => `files[${i}].path`), ...bad.map((_, i) => `failedFiles[${i}].path`)]);
  });

  test("a card file's file must sit under raw/files/, its size and hash be well formed, and no key be unknown", () => {
    const { sha256: _, ...noHash } = cardFile('x.bin');
    const files = [
      { ...cardFile('x.bin'), file: 'raw/x.bin' },
      { ...cardFile('x.bin'), file: 'raw/files/../x.bin' },
      { ...cardFile('x.bin'), size: -1 },
      noHash,
      { ...cardFile('x.bin'), kind: 'patterns' },
    ];
    const b = card({ files });
    expect(backupPaths(b)).toEqual(['files[0].file', 'files[1].file', 'files[2].size', 'files[3]', 'files[4]']);
  });

  test('a missing tags list is refused', () => {
    const { tags: _, ...noTags } = backup();
    expect(backupPaths(noTags)).toEqual([null]);
  });

  test('bad item fields are refused with their paths', () => {
    const { name: _, ...noName } = item;
    const items = [
      { ...item, type: 'bank' },
      { ...item, slot: -1 },
      { ...item, sha256: HASH.toUpperCase() },
      { ...item, sha256: HASH.slice(1) },
      { ...item, file: 'x.syx' },
      { ...item, file: 'raw/a/b.syx' },
      noName,
    ];
    expect(backupPaths(backup({ items }))).toEqual([
      'items[0].type',
      'items[1].slot',
      'items[2].sha256',
      'items[3].sha256',
      'items[4].file',
      'items[5].file',
      'items[6]',
    ]);
  });

  test('an original outside raw/originals/ is refused with its path', () => {
    expect(backupPaths(backup({ originals: [{ file: 'raw/x.syx', sha256: HASH_B, size: 10 }] }))).toEqual(['originals[0].file']);
  });
});
