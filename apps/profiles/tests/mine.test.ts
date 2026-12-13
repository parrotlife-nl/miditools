/** My devices: starting a device four ways, CSV import problems, saving and validating, versions, delete, rename. */
import { beforeEach, describe, expect, test } from 'vitest';
import { EXTENSIONS_ATTRIBUTION, generalMidi, isVocabularyVoice, midiGuideAttribution, ProfileError, storeGet, storePut } from '@miditools/core';
import type { DeviceProfile } from '@miditools/core';
import { installFakeIndexedDB } from '../../../tests/fake-indexeddb';
import {
  deleteMyDevice,
  deviceProblems,
  deviceRows,
  fromBuiltIn,
  fromFiles,
  importNeeds,
  myDeviceAttribution,
  recordFile,
  restoreRecords,
  saveEdit,
  fromGeneralMidi,
  fromSimilar,
  listMyDevices,
  loadMyDevice,
  MyDeviceVersionError,
  newKey,
  fieldOf,
  renameMyDevice,
  resolveMyDevice,
  rowsOrigin,
  saveMyDevice,
  withRows,
  type ExtensionFrom,
  type MyDevice,
  type RowsFrom,
} from '../src/mine';
import { parseRoute, mineHref, mineEditHref } from '../src/route';

const PIN = { repository: 'https://github.com/pencilresearch/midi', commit: 'a'.repeat(40), path: 'Acme/Box Two' };
const START = { key: 'dtest', now: new Date('2026-12-01T10:00:00Z') };

/** A small built-in profile as the build would publish it: two CC rows, two note rows, voices on both. */
function builtIn(): DeviceProfile {
  return {
    app: 'miditools',
    kind: 'device-profile',
    schemaVersion: 1,
    id: 'boxtwo',
    manufacturer: 'Acme',
    model: 'Box Two',
    identity: { id: 'boxtwo', manufacturer: 'Acme', model: 'Box Two', sysex_manufacturer_id: [0x41] },
    controls: [
      { section: 'Kick', parameter_name: 'Level', cc_msb: 20, cc_min_value: 0, cc_max_value: 127, origin: 'midi_guide' },
      { section: 'Snare', parameter_name: 'Level', cc_msb: 21, origin: 'midi_guide' },
    ],
    triggers: [
      { sound_name: 'Kick', midi_channel: 10, note_number_default_value: 36, origin: 'midi_guide' },
      { sound_name: 'Snare', midi_channel: 10, note_number_default_value: 38, origin: 'midi_guide' },
    ],
    voices: {
      kick: { name: 'Kick', note: 36, channel: 10, controls: [{ name: 'Level', cc: 20 }] },
      snare: { name: 'Snappy snare', note: 38, channel: 10, controls: [{ name: 'Level', cc: 21 }] },
      clap: { name: 'Clap', note: 39, controls: [] },
    },
    engine: { device_type: 'drum_machine', polyphony: 4, cc_types: { 'Kick/Level': { type: 'level' } } },
    sources: [{ about: ['engine.polyphony'], source: 'Manual p. 3', status: 'documentation' }],
    notes: ['TODO: velocity response'],
    base: { midi_guide: PIN, overrides: [] },
    layers: { midi_guide: true, extension: true, overrides: 0 },
    attribution: [midiGuideAttribution(PIN), EXTENSIONS_ATTRIBUTION],
  };
}

const CSV_HEADER = 'manufacturer,device,section,parameter_name,parameter_description,cc_msb,cc_lsb,cc_min_value,cc_max_value,cc_default_value,nrpn_msb,nrpn_lsb,nrpn_min_value,nrpn_max_value,nrpn_default_value,orientation,notes,usage';
const TRIG_HEADER = 'manufacturer,device,section,sound_name,sound_description,midi_channel,note_number_min_value,note_number_max_value,note_number_default_value,comments,velocity_usage';

beforeEach(() => {
  installFakeIndexedDB();
});

describe('starting a device', () => {
  test('(a) a copy of a device in the list keeps its rows, pin, voices, sources and notes', () => {
    const d = fromBuiltIn(builtIn(), START);
    expect(d.pin).toEqual(PIN);
    expect(d.label).toBe('Acme Box Two');
    expect(d.started).toMatch(/^Copy of Acme Box Two \(profile data /);
    // Voices point at their note rows (exactly one plays each note on its channel), controls by section/name (the name repeats).
    expect(d.extension.voices).toEqual({
      kick: { trigger: 'Kick', controls: ['Kick/Level'] },
      snare: { name: 'Snappy snare', trigger: 'Snare', controls: ['Snare/Level'] },
      clap: { name: 'Clap', note: 39 },
    });
    const p = resolveMyDevice(d);
    expect(p.voices).toEqual(builtIn().voices);
    expect(p.controls).toEqual(builtIn().controls);
    expect(p.engine).toEqual(builtIn().engine);
    expect(p.sources).toEqual(builtIn().sources);
    expect(p.notes).toEqual(['TODO: velocity response']);
    expect(p.base.midi_guide).toEqual(PIN);
    // What the list device credited, unchanged while the copy is as it started.
    expect(p.attribution).toEqual([midiGuideAttribution(PIN), EXTENSIONS_ATTRIBUTION]);
  });

  test('(b) General MIDI under a new name: its rows and voices, the user’s own, untested', () => {
    const d = fromGeneralMidi({ manufacturer: 'Acme', model: 'GM Box' }, START);
    expect(d.pin).toBeNull();
    expect(d.extension.identity).toEqual({ id: 'gmbox', manufacturer: 'Acme', model: 'GM Box' });
    expect(d.extension.sources).toEqual([{ about: ['controls', 'triggers', 'voices', 'engine'], source: 'Started from General MIDI Level 1', status: 'untested' }]);
    expect(d.extension.notes).toBeUndefined();
    const p = resolveMyDevice(d);
    expect(p.voices.kick).toEqual({ name: 'Kick', note: 36, channel: 10, controls: [] });
    expect(p.controls.length).toBe(generalMidi().controls.length);
    expect(p.triggers.length).toBe(generalMidi().triggers.length);
    expect(p.base.midi_guide).toBeNull();
    expect(p.layers.midi_guide).toBe(false);
    expect(new Set(p.controls.map((r) => r.origin))).toEqual(new Set(['extension']));
    // General MIDI is CC0 and the rest is the user's own: nothing to credit.
    expect(p.attribution).toEqual([]);
    // CSV columns carry the new maker and model.
    expect(d.controlsCsv.split('\n')[1]).toMatch(/^Acme,GM Box,/);
  });

  test('(c) a similar device: its extension by note number, no rows, no CC types, sources or notes', () => {
    const d = fromSimilar(builtIn(), { manufacturer: 'Acme', model: 'Box Three' }, START);
    expect(d.controlsCsv).toBe('');
    expect(d.triggersCsv).toBe('');
    expect(d.extension.voices).toEqual({ kick: { name: 'Kick', note: 36 }, snare: { name: 'Snappy snare', note: 38 }, clap: { name: 'Clap', note: 39 } });
    expect(d.extension.engine).toEqual({ device_type: 'drum_machine', polyphony: 4 });
    expect(d.extension.notes).toBeUndefined();
    expect(d.extension.sources).toEqual([{ about: ['voices', 'engine'], source: expect.stringMatching(/^Extension copied from Acme Box Two/), status: 'untested' }]);
    expect(resolveMyDevice(d).voices.kick).toEqual({ name: 'Kick', note: 36, controls: [] });
  });

  test('(d) MIDI Guide CSV files: CCs and notes told apart by their header', () => {
    const csv = `${CSV_HEADER}\nAcme,Box Two,Filter,Cutoff,,74,,0,127,,,,,,,0-based,,\nAcme,Box Two,Filter,"Res, Q",,71,,,,,,,,,,,,\n`;
    const trig = `${TRIG_HEADER}\r\nAcme,Box Two,,Kick,,10,36,36,36,,\r\n`;
    const r = fromFiles([{ name: 'Box Two.triggers.csv', text: trig }, { name: 'Box Two.csv', text: csv }], { rows: { from: 'own' }, extension: null }, START);
    if (!('device' in r)) throw new Error(JSON.stringify(r.problems));
    const d = r.device;
    expect(d.extension.identity).toEqual({ id: 'boxtwo', manufacturer: 'Acme', model: 'Box Two' });
    expect(d.started).toBe('Imported from Box Two.csv and Box Two.triggers.csv');
    expect(d.extension.sources).toEqual([{ about: ['controls', 'triggers'], source: 'Imported from Box Two.csv and Box Two.triggers.csv', status: 'untested' }]);
    expect(deviceRows(d)).toEqual({
      controls: [
        { section: 'Filter', parameter_name: 'Cutoff', cc_msb: 74, cc_min_value: 0, cc_max_value: 127, orientation: '0-based' },
        { section: 'Filter', parameter_name: 'Res, Q', cc_msb: 71 },
      ],
      triggers: [{ sound_name: 'Kick', midi_channel: 10, note_number_min_value: 36, note_number_max_value: 36, note_number_default_value: 36 }],
    });
    expect(resolveMyDevice(d).base.midi_guide).toBeNull();
  });
});

describe('CSV import problems', () => {
  const problems = (files: { name: string; text: string }[]) => {
    const r = fromFiles(files, { rows: { from: 'own' }, extension: null }, START);
    if ('device' in r) throw new Error('expected problems');
    return r.problems;
  };

  test('no file, a wrong header, a number that is not whole', () => {
    expect(problems([])).toEqual([{ file: null, message: 'No file chosen.' }]);
    expect(problems([{ name: 'x.csv', text: 'name,cc\nCutoff,74\n' }])).toEqual([{ file: 'x.csv', message: expect.stringMatching(/^Not a MIDI Guide CC CSV: the header must be manufacturer,device,/) }]);
    expect(problems([{ name: 'x.csv', text: `${CSV_HEADER}\nAcme,Box,,Cutoff,,7.5,,,,,,,,,,,,\n` }])).toEqual([{ file: 'x.csv', message: 'MIDI Guide CC CSV row 2: cc_msb is not a whole number (7.5)' }]);
  });

  test('a value the schema refuses is said with its CSV row', () => {
    expect(problems([{ name: 'x.csv', text: `${CSV_HEADER}\nAcme,Box,,Cutoff,,74,,,,,,,,,,,,\nAcme,Box,,Drive,,300,,,,,,,,,,,,\n` }])).toEqual([{ file: 'x.csv', message: 'CSV row 3, cc_msb: above 127' }]);
  });

  test('no rows, no device name, two devices, two CC files', () => {
    expect(problems([{ name: 'x.csv', text: `${CSV_HEADER}\n` }])).toEqual([
      { file: 'x.csv', message: expect.stringMatching(/^The manufacturer and device columns are empty/) },
      { file: 'x.csv', message: 'The file has a header but no rows.' },
    ]);
    expect(
      problems([
        { name: 'a.csv', text: `${CSV_HEADER}\nAcme,Box,,Cutoff,,74,,,,,,,,,,,,\n` },
        { name: 'b.triggers.csv', text: `${TRIG_HEADER}\nAcme,Other,,Kick,,10,,,36,,\n` },
      ]),
    ).toEqual([{ file: 'b.triggers.csv', message: 'This file is for Acme Other, a.csv for Acme Box.' }]);
    expect(
      problems([
        { name: 'a.csv', text: `${CSV_HEADER}\nAcme,Box,,Cutoff,,74,,,,,,,,,,,,\n` },
        { name: 'b.csv', text: `${CSV_HEADER}\nAcme,Box,,Res,,71,,,,,,,,,,,,\n` },
      ]),
    ).toEqual([{ file: 'b.csv', message: 'a second CC CSV (a.csv is one already)' }]);
  });
});

describe('validating', () => {
  test('core’s problem paths name the form fields', () => {
    expect(fieldOf('controls[2].cc_msb')).toBe('controls.2.cc_msb');
    expect(fieldOf('voices.kick.controls[0]')).toBe('voices.kick.controls.0');
    expect(fieldOf('engine.cc_types.VCO 1 wave')).toBe('engine.cc_types.VCO 1 wave');
    expect(fieldOf(null)).toBeNull();
  });

  test('each problem of a device carries the field of its path', () => {
    const d = fromBuiltIn(builtIn(), START);
    const rows = deviceRows(d);
    const badRow = withRows(d, { ...rows, controls: [{ ...rows.controls[0], cc_msb: 300 }, rows.controls[1]] });
    expect(deviceProblems(badRow, isVocabularyVoice)).toEqual([
      { field: 'controls.0.cc_msb', message: '/controls[0]/cc_msb: above 127' },
      // The kick voice takes its CC from that row.
      { field: 'voices.kick.controls.0.cc', message: '/voices/kick/controls[0]/cc: above 127' },
    ]);
    const badEngine = { ...d, extension: { ...d.extension, engine: { ...d.extension.engine, polyphony: 0 } } };
    expect(deviceProblems(badEngine, isVocabularyVoice)).toEqual([{ field: 'engine.polyphony', message: '/engine/polyphony: below 1' }]);
    const gone = withRows(d, { ...rows, controls: rows.controls.slice(1) });
    expect(deviceProblems(gone, isVocabularyVoice).map((p) => p.field)).toEqual(['voices.kick.controls.0', 'engine.cc_types.Kick/Level']);
  });

  test('a removed row a voice points at, a bad id, a voice id outside the vocabulary', () => {
    const d = fromBuiltIn(builtIn(), START);
    const rows = deviceRows(d);
    const broken = withRows({ ...d, extension: { ...d.extension, identity: { ...d.extension.identity, id: 'Box' }, voices: { ...d.extension.voices, kick_drum: { note: 35 } } } }, { ...rows, controls: rows.controls.slice(1) });
    const found = deviceProblems(broken, isVocabularyVoice);
    expect(found).toContainEqual({ field: 'voices.kick_drum', message: 'voice kick_drum: not a voice id of the vocabulary' });
    expect(found.map((p) => p.field)).toContain('identity.id');
    expect(deviceProblems(d, isVocabularyVoice)).toEqual([]);
  });
});

describe('storage', () => {
  const device = (key: string, at: string): MyDevice => fromBuiltIn(builtIn(), { key, now: new Date(at) });

  test('save, list newest first, load, rename, delete', async () => {
    await saveMyDevice(device('done', '2026-01-01T00:00:00Z'), new Date('2026-01-01T00:00:00Z'));
    await saveMyDevice(device('dtwo', '2026-01-02T00:00:00Z'), new Date('2026-01-02T00:00:00Z'));
    expect((await listMyDevices()).devices.map((d) => d.key)).toEqual(['dtwo', 'done']);
    expect((await loadMyDevice('done'))?.modified).toBe('2026-01-01T00:00:00.000Z');
    await renameMyDevice('done', '  Studio box ', new Date('2026-01-03T00:00:00Z'));
    expect((await loadMyDevice('done'))?.label).toBe('Studio box');
    expect((await listMyDevices()).devices.map((d) => d.key)).toEqual(['done', 'dtwo']);
    await deleteMyDevice('done');
    expect(await loadMyDevice('done')).toBeUndefined();
    expect((await listMyDevices()).devices.map((d) => d.key)).toEqual(['dtwo']);
  });

  test('a device that does not resolve is not stored', async () => {
    const d = device('dbad', '2026-01-01T00:00:00Z');
    const bad = withRows(d, { controls: [], triggers: deviceRows(d).triggers });
    await expect(saveMyDevice(bad)).rejects.toBeInstanceOf(ProfileError);
    expect(await storeGet('profiles', 'mine:dbad')).toBeUndefined();
  });

  test('a record of another schema version is refused with a notice, and can be deleted', async () => {
    await storePut('profiles', 'mine:dold', JSON.stringify({ app: 'miditools', kind: 'profiles-my-device', schemaVersion: 3, key: 'dold' }));
    await storePut('profiles', 'mine:djunk', '{not json');
    const list = await listMyDevices();
    expect(list.devices).toEqual([]);
    expect(list.refused).toEqual([
      { key: 'djunk', reason: 'Saved by another version of Profiles (My devices format version unknown (not readable)); this version reads version 2 only, so it is not opened.', text: '{not json' },
      {
        key: 'dold',
        reason: 'Saved by another version of Profiles (My devices format version 3); this version reads version 2 only, so it is not opened.',
        // As stored, to download unconverted.
        text: '{"app":"miditools","kind":"profiles-my-device","schemaVersion":3,"key":"dold"}',
      },
    ]);
    await expect(loadMyDevice('dold')).rejects.toBeInstanceOf(MyDeviceVersionError);
    await deleteMyDevice('dold');
    expect((await listMyDevices()).refused.map((r) => r.key)).toEqual(['djunk']);
  });

  test('storage that refuses (a private window) rejects, so the page can say so', async () => {
    const real = globalThis.indexedDB;
    (globalThis as { indexedDB: unknown }).indexedDB = {
      open() {
        const req: { onerror?: () => void; error: Error } = { error: new Error('The user denied permission to access the database.') };
        queueMicrotask(() => req.onerror?.());
        return req;
      },
    };
    try {
      await expect(listMyDevices()).rejects.toThrow('denied permission');
    } finally {
      (globalThis as { indexedDB: unknown }).indexedDB = real;
    }
  });
});

describe('keys and routes', () => {
  test('a key is lower-case letters and digits, and My devices have their own routes', () => {
    expect(newKey(0, () => 0)).toBe('d00000');
    expect(newKey(36 ** 3, () => 0.5)).toBe('d1000i000');
    expect(parseRoute('#/mine')).toEqual({ page: 'mine' });
    expect(parseRoute('#/mine/')).toEqual({ page: 'mine' });
    expect(parseRoute(mineHref('dabc'))).toEqual({ page: 'mine-device', key: 'dabc' });
    expect(parseRoute(mineEditHref('dabc'))).toEqual({ page: 'mine-edit', key: 'dabc' });
    // A built-in id and a My device key never share a route.
    expect(parseRoute('#/device/dabc')).toEqual({ page: 'device', id: 'dabc' });
  });
});

describe('attribution of a My device, from its record', () => {
  const BY_SA = { licence: 'CC BY-SA 4.0', licence_url: 'https://creativecommons.org/licenses/by-sa/4.0/' };
  const GUIDE = { work: 'MIDI Guide', creator: 'Pencil Research and contributors', ...BY_SA, notice: 'LICENSE-midi-guide.txt' };
  const EXT = { work: 'Miditools device extensions', creator: 'Miditools contributors', ...BY_SA, source: 'https://github.com/parrotlife-nl/miditools/tree/main/profiles' };
  const CSV1 = `${CSV_HEADER}\nAcme,Box Two,Filter,Cutoff,,74,,,,,,,,,,,,\n`;
  const imported = (rows: RowsFrom) => {
    const r = fromFiles([{ name: 'Box Two.csv', text: CSV1 }], { rows, extension: null }, START);
    if (!('device' in r)) throw new Error(JSON.stringify(r.problems));
    return r.device;
  };

  test('a copy of a list device: what it credited, and once changed, when', async () => {
    const d = fromBuiltIn(builtIn(), START);
    expect(resolveMyDevice(d).attribution).toEqual([
      { ...GUIDE, source: `https://github.com/pencilresearch/midi/tree/${'a'.repeat(40)}`, changes: 'CSV rows converted to JSON and combined with Miditools device extensions; rows replaced by overrides are listed in base.overrides.' },
      { ...EXT, changes: 'Resolved into one file per device.' },
    ]);
    // A save that changes only the name is no change to the data.
    const renamed = await saveEdit(d, { ...d, label: 'Mine' }, new Date('2026-12-05T08:00:00Z'));
    expect(renamed.changed).toBeNull();
    const edited = await saveEdit(d, withRows(d, { ...deviceRows(d), controls: deviceRows(d).controls.map((r, i) => (i === 0 ? { ...r, cc_max_value: 100 } : r)) }), new Date('2026-12-07T08:00:00Z'));
    // Rows changed, extension not: only MIDI Guide's credit gets the date; the rows are the user's now.
    expect(edited.rowsChanged).toBe('2026-12-07T08:00:00.000Z');
    expect(edited.changed).toBeNull();
    expect(edited.pin).toEqual(PIN);
    const rowsEdited = resolveMyDevice(edited);
    expect(rowsEdited.attribution).toEqual([
      {
        ...GUIDE,
        source: `https://github.com/pencilresearch/midi/tree/${'a'.repeat(40)}`,
        changes: 'CSV rows converted to JSON and combined with Miditools device extensions; rows replaced by overrides are listed in base.overrides; changed in My devices on 2026-12-07',
      },
      { ...EXT, changes: 'Resolved into one file per device.' },
    ]);
    expect(rowsEdited.base.midi_guide).toBeNull();
    expect(rowsEdited.controls[0].origin).toBe('extension');
    // Extension changed, rows not: the pin stays, only the extensions credit gets the date.
    const extEdited = await saveEdit(d, { ...d, extension: { ...d.extension, notes: ['Mine.'] } }, new Date('2026-12-08T08:00:00Z'));
    expect(extEdited.rowsChanged).toBeNull();
    const p = resolveMyDevice(extEdited);
    expect(p.attribution).toEqual([
      { ...GUIDE, source: `https://github.com/pencilresearch/midi/tree/${'a'.repeat(40)}`, changes: 'CSV rows converted to JSON and combined with Miditools device extensions; rows replaced by overrides are listed in base.overrides.' },
      { ...EXT, changes: 'Resolved into one file per device; changed in My devices on 2026-12-08' },
    ]);
    expect(p.base.midi_guide).toEqual(PIN);
    expect(p.controls[0].origin).toBe('midi_guide');
  });

  test('a similar device: Miditools device extensions, naming the device it came from', () => {
    const d = fromSimilar(builtIn(), { manufacturer: 'Acme', model: 'Box Three' }, START);
    expect(resolveMyDevice(d).attribution).toEqual([{ ...EXT, changes: 'Adapted from Acme Box Two' }]);
    expect(myDeviceAttribution({ ...d, changed: '2026-12-09T23:00:00.000Z' })).toEqual([{ ...EXT, changes: 'Adapted from Acme Box Two; changed in My devices on 2026-12-09' }]);
  });

  test('General MIDI and own data credit nothing', () => {
    expect(resolveMyDevice(fromGeneralMidi({ manufacturer: 'Acme', model: 'GM Box' }, START)).attribution).toEqual([]);
    const own = imported({ from: 'own' });
    expect(own.pin).toBeNull();
    expect(resolveMyDevice(own).attribution).toEqual([]);
    expect(resolveMyDevice(own).base.midi_guide).toBeNull();
  });

  test('MIDI Guide rows: the version the user gave, else version unknown', () => {
    expect(resolveMyDevice(imported({ from: 'midi-guide' })).attribution).toEqual([{ ...GUIDE, source: 'version unknown', changes: 'Imported into My devices on 2026-12-01' }]);
    expect(resolveMyDevice(imported({ from: 'midi-guide', repository: 'https://github.com/pencilresearch/midi' })).attribution).toEqual([
      { ...GUIDE, source: 'https://github.com/pencilresearch/midi (version unknown)', changes: 'Imported into My devices on 2026-12-01' },
    ]);
    const pinned = imported({ from: 'midi-guide', repository: 'https://github.com/pencilresearch/midi', commit: 'b'.repeat(40) });
    expect(pinned.pin).toEqual({ repository: 'https://github.com/pencilresearch/midi', commit: 'b'.repeat(40), path: 'Acme/Box Two' });
    const p = resolveMyDevice(pinned);
    // A full pin: core credits that copy.
    expect(p.attribution).toEqual([{ ...GUIDE, source: `https://github.com/pencilresearch/midi/tree/${'b'.repeat(40)}`, changes: 'CSV rows converted to JSON and combined with Miditools device extensions; rows replaced by overrides are listed in base.overrides.' }]);
    expect(p.controls[0].origin).toBe('midi_guide');
  });

  test('CSV rows without an answer to where they come from are not imported', () => {
    const r = fromFiles([{ name: 'Box Two.csv', text: CSV1 }], { rows: null, extension: null }, START);
    expect(r).toEqual({ problems: [{ file: null, message: 'Say where the CC and note rows come from: MIDI Guide, or your own data.' }] });
  });
});

describe('where the rows come from, for the device page', () => {
  const CSV2 = `${CSV_HEADER}\nAcme,Box Two,Filter,Cutoff,,74,,,,,,,,,,,,\n`;
  const imported = (rows: RowsFrom) => {
    const r = fromFiles([{ name: 'Box Two.csv', text: CSV2 }], { rows, extension: null }, START);
    if (!('device' in r)) throw new Error(JSON.stringify(r.problems));
    return r.device;
  };

  test('a copy: its MIDI Guide copy, and the date once its rows are changed here', async () => {
    const d = fromBuiltIn(builtIn(), START);
    expect(rowsOrigin(d)).toEqual({ kind: 'midi-guide', pin: PIN, changed: null });
    const edited = await saveEdit(d, withRows(d, { ...deviceRows(d), controls: deviceRows(d).controls.map((r, i) => (i === 0 ? { ...r, cc_max_value: 100 } : r)) }), new Date('2026-12-07T08:00:00Z'));
    expect(rowsOrigin(edited)).toEqual({ kind: 'midi-guide', pin: PIN, changed: '2026-12-07T08:00:00.000Z' });
  });

  test('imported MIDI Guide rows: pinned, or the version as far as known', () => {
    expect(rowsOrigin(imported({ from: 'midi-guide' }))).toEqual({ kind: 'midi-guide-unpinned', source: 'version unknown', changed: null });
    expect(rowsOrigin(imported({ from: 'midi-guide', repository: 'https://github.com/pencilresearch/midi' }))).toEqual({ kind: 'midi-guide-unpinned', source: 'https://github.com/pencilresearch/midi (version unknown)', changed: null });
    expect(rowsOrigin(imported({ from: 'midi-guide', repository: 'https://github.com/pencilresearch/midi', commit: 'c'.repeat(40) }))).toEqual({
      kind: 'midi-guide',
      pin: { repository: 'https://github.com/pencilresearch/midi', commit: 'c'.repeat(40), path: 'Acme/Box Two' },
      changed: null,
    });
  });

  test('General MIDI and own data are the user’s own rows; a similar device has none yet', () => {
    expect(rowsOrigin(fromGeneralMidi({ manufacturer: 'Acme', model: 'GM Box' }, START))).toEqual({ kind: 'own' });
    expect(rowsOrigin(imported({ from: 'own' }))).toEqual({ kind: 'own' });
    expect(rowsOrigin(fromSimilar(builtIn(), { manufacturer: 'Acme', model: 'Box Three' }, START))).toEqual({ kind: 'none' });
  });
});

describe('import of exported files', () => {
  test('a CSV with rows for two devices is reported, not merged', () => {
    const r = fromFiles([{ name: 'two.csv', text: `${CSV_HEADER}\nAcme,Box,,Cutoff,,74,,,,,,,,,,,,\nAcme,Other,,Res,,71,,,,,,,,,,,,\n` }], { rows: { from: 'own' }, extension: null }, START);
    expect(r).toEqual({ problems: [{ file: 'two.csv', message: 'rows for more than one device (Acme Box, Acme Other); a MIDI Guide CSV holds one device' }] });
  });

  test('a .mtdevice with its Attribution line and its CSVs makes the same device again, with the same credits', () => {
    const d = fromBuiltIn(builtIn(), START);
    const credits = [
      { work: 'MIDI Guide', creator: 'Pencil Research and contributors', licence: 'CC BY-SA 4.0', licence_url: 'https://creativecommons.org/licenses/by-sa/4.0/', source: `https://github.com/pencilresearch/midi/tree/${'a'.repeat(40)}`, changes: 'CSV rows converted to JSON and combined with Miditools device extensions; rows replaced by overrides are listed in base.overrides.', notice: 'LICENSE-midi-guide.txt' },
      { work: 'Miditools device extensions', creator: 'Miditools contributors', licence: 'CC BY-SA 4.0', licence_url: 'https://creativecommons.org/licenses/by-sa/4.0/', source: 'https://github.com/parrotlife-nl/miditools/tree/main/profiles', changes: 'Resolved into one file per device.' },
    ];
    const ext = { ...d.extension, notes: [...(d.extension.notes ?? []), `Attribution: ${JSON.stringify(credits)}`] };
    const files = [
      { name: 'Box Two.csv', text: d.controlsCsv },
      { name: 'Box Two.triggers.csv', text: d.triggersCsv },
      { name: 'Box Two.mtdevice', text: JSON.stringify({ ...ext, created: '2026-12-02T00:00:00Z' }) },
    ];
    // The credits answer both questions.
    expect(importNeeds(files)).toEqual({ records: false, rows: false, extension: false });
    const r = fromFiles(files, { rows: null, extension: null }, { key: 'dnew', now: START.now });
    if (!('device' in r)) throw new Error(JSON.stringify(r.problems));
    expect(r.device.extension.notes).toEqual(['TODO: velocity response']);
    expect(resolveMyDevice(r.device).attribution).toEqual(credits);
    const a = resolveMyDevice(d);
    const b = resolveMyDevice(r.device);
    expect(b.controls).toEqual(a.controls);
    expect(b.triggers).toEqual(a.triggers);
    expect(b.voices).toEqual(a.voices);
    expect(b.engine).toEqual(a.engine);
    expect(b.base).toEqual(a.base);
  });

  test('a bare .mtdevice without credits: where it comes from is asked, and decides its credit', () => {
    const d = fromSimilar(builtIn(), { manufacturer: 'Acme', model: 'Box Three' }, START);
    const files = [{ name: 'Box Three.mtdevice', text: JSON.stringify(d.extension) }];
    expect(importNeeds(files)).toEqual({ records: false, rows: false, extension: true });
    expect(fromFiles(files, { rows: null, extension: null }, START)).toEqual({ problems: [{ file: 'Box Three.mtdevice', message: 'Say where the extension comes from: Miditools device extensions, or your own data.' }] });
    const from = (extension: ExtensionFrom) => {
      const r = fromFiles(files, { rows: null, extension }, START);
      if (!('device' in r)) throw new Error(JSON.stringify(r.problems));
      return resolveMyDevice(r.device).attribution;
    };
    expect(from({ from: 'miditools' })).toEqual([
      { work: 'Miditools device extensions', creator: 'Miditools contributors', licence: 'CC BY-SA 4.0', licence_url: 'https://creativecommons.org/licenses/by-sa/4.0/', source: 'https://github.com/parrotlife-nl/miditools/tree/main/profiles', changes: 'Imported into My devices on 2026-12-01' },
    ]);
    expect(from({ from: 'own' })).toEqual([]);
  });

  test('an Attribution line that can’t be read is a problem, not lost credits', () => {
    const d = fromSimilar(builtIn(), { manufacturer: 'Acme', model: 'Box Three' }, START);
    const files = [{ name: 'Box Three.mtdevice', text: JSON.stringify({ ...d.extension, notes: ['Attribution: MIDI Guide, by someone'] }) }];
    expect(fromFiles(files, { rows: null, extension: { from: 'own' } }, START)).toEqual({ problems: [{ file: 'Box Three.mtdevice', message: 'its Attribution line can’t be read, so the credits would be lost' }] });
  });

  test('a ZIP with records asks nothing', () => {
    expect(importNeeds([{ name: 'My devices records/d1.json', text: '{}' }, { name: 'Acme/Box.csv', text: '' }, { name: 'Acme/Box.mtdevice', text: '{}' }])).toEqual({ records: true, rows: false, extension: false });
  });

  test('Export all records restore the same resolved profile; a taken key gets a new one; another version is refused', () => {
    const d = fromSimilar(builtIn(), { manufacturer: 'Acme', model: 'Box Three' }, START);
    const file = recordFile(d);
    expect(file.name).toBe('My devices records/dtest.json');
    const back = restoreRecords([{ name: file.name, text: file.data }], new Set(['dtest']), () => 'dfresh');
    expect(back.problems).toEqual([]);
    expect(back.devices.map((x) => x.key)).toEqual(['dfresh']);
    expect(resolveMyDevice(back.devices[0])).toEqual(resolveMyDevice(d));
    const old = restoreRecords([{ name: file.name, text: JSON.stringify({ ...d, schemaVersion: 3 }) }], new Set(), () => 'dx');
    expect(old.devices).toEqual([]);
    expect(old.problems).toEqual([{ file: 'My devices records/dtest.json', message: expect.stringMatching(/format version 3/) }]);
  });
});
