/** My devices: starting a device four ways, CSV import problems, saving and validating, versions, delete, rename. */
import { beforeEach, describe, expect, test } from 'vitest';
import { EXTENSIONS_ATTRIBUTION, generalMidi, isVocabularyVoice, midiGuideAttribution, ProfileError, storeGet, storePut } from '@miditools/core';
import type { DeviceProfile } from '@miditools/core';
import { installFakeIndexedDB } from '../../../tests/fake-indexeddb';
import {
  deleteMyDevice,
  deviceProblems,
  deviceRows,
  extensionFromProfile,
  fromBuiltIn,
  fromCsvFiles,
  fromGeneralMidi,
  fromSimilar,
  listMyDevices,
  loadMyDevice,
  MyDeviceVersionError,
  newKey,
  problemField,
  renameMyDevice,
  resolveMyDevice,
  saveMyDevice,
  withRows,
  type MyDevice,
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
    expect(p.attribution.map((a) => a.work)).toEqual(['MIDI Guide', 'Miditools device extensions']);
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
    // Nothing credits a MIDI Guide copy the rows never came from.
    expect(p.attribution.map((a) => a.work)).toEqual(['Miditools device extensions']);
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
    const r = fromCsvFiles([{ name: 'Box Two.triggers.csv', text: trig }, { name: 'Box Two.csv', text: csv }], START);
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
    const r = fromCsvFiles(files, START);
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
  test('core’s problems are tied to their fields', () => {
    expect(problemField('/controls[2]/cc_msb: above 127')).toBe('controls.2.cc_msb');
    expect(problemField('/triggers[0]: missing sound_name')).toBe('triggers.0');
    expect(problemField('/identity/id: "Box" does not match ^[a-z][a-z0-9]{0,15}$')).toBe('identity.id');
    expect(problemField('voice kick: control "Gone" matches 0 MIDI Guide rows, needs exactly 1')).toBe('voices.kick');
    expect(problemField('sources[1].about: "x": a profile has no section x')).toBe('sources.1');
    expect(problemField('/engine/polyphony: below 1')).toBe('engine.polyphony');
    expect(problemField('engine.note_range: low above high')).toBe('engine.note_range');
    expect(problemField('Something else')).toBeNull();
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
    await storePut('profiles', 'mine:dold', JSON.stringify({ app: 'miditools', kind: 'profiles-my-device', schemaVersion: 2, key: 'dold' }));
    await storePut('profiles', 'mine:djunk', '{not json');
    const list = await listMyDevices();
    expect(list.devices).toEqual([]);
    expect(list.refused).toEqual([
      { key: 'djunk', reason: 'Saved by another version of Profiles (My devices format version unknown (not readable)); this version reads version 1 only, so it is not opened.' },
      { key: 'dold', reason: 'Saved by another version of Profiles (My devices format version 2); this version reads version 1 only, so it is not opened.' },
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

describe('an extension from a resolved profile', () => {
  test('a voice whose note two rows play keeps its number; one with a name of its own keeps it', () => {
    const p = builtIn();
    p.triggers.push({ sound_name: 'Kick 2', midi_channel: 10, note_number_default_value: 36, origin: 'midi_guide' });
    expect(extensionFromProfile(p).voices?.kick).toEqual({ trigger: 'Kick', controls: ['Kick/Level'] });
    p.voices.kick.name = 'Boom';
    expect(extensionFromProfile(p).voices?.kick).toEqual({ name: 'Boom', note: 36, controls: ['Kick/Level'] });
  });
});
