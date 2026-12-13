/** Browse filters and the device page's groupings, on small hand-made profiles (never the live data). */
import { describe, expect, test } from 'vitest';
import type { DeviceProfile, ProfileIndexEntry } from '@miditools/core';
import { browse, controlAddress, controlGroups, controlRange, deviceName, deviceTypes, EMPTY_BROWSE, hexBytes, statusesPresent, triggerGroups, triggerNotes, voicesForControl } from '../src/model';
import { parseRoute, deviceHref } from '../src/route';

const none = { notes: false, controls: false, voices: false, engine: false, sequencer: false, storage: false, timing: false };
const entry = (id: string, manufacturer: string, model: string, extra: Partial<ProfileIndexEntry> = {}): ProfileIndexEntry => ({
  id,
  manufacturer,
  model,
  file: `${id}.json`,
  known: { ...none, ...extra.known },
  todo: 0,
  ...extra,
});

const INDEX: ProfileIndexEntry[] = [
  entry('gm', 'General MIDI', 'General MIDI', { device_type: 'synth', known: { ...none, notes: true, controls: true, engine: true }, verification: ['documentation'] }),
  entry('tr8s', 'Roland', 'TR-8S', { device_type: 'drum_machine', known: { ...none, notes: true, controls: true, voices: true, storage: true, timing: true }, verification: ['hardware', 'documentation', 'community', 'untested'] }),
  entry('tb3', 'Roland', 'TB-3', { device_type: 'synth', known: { ...none, controls: true, timing: true }, verification: ['community'] }),
  entry('mbase11', 'Jomox', 'MBase 11', { device_type: 'drum_machine', known: { ...none, controls: true, voices: true }, verification: ['documentation', 'community'] }),
  entry('mystery', 'Acme', 'Box'),
];
const ids = (xs: ProfileIndexEntry[]) => xs.map((x) => x.id);

describe('browse', () => {
  test('an empty state lists every device in index order', () => {
    expect(ids(browse(INDEX, EMPTY_BROWSE))).toEqual(['gm', 'tr8s', 'tb3', 'mbase11', 'mystery']);
  });
  test('search by model ignores case and punctuation', () => {
    expect(ids(browse(INDEX, { ...EMPTY_BROWSE, query: 'tr8s' }))).toEqual(['tr8s']);
  });
  test('search by maker', () => {
    expect(ids(browse(INDEX, { ...EMPTY_BROWSE, query: 'roland' }))).toEqual(['tr8s', 'tb3']);
  });
  test('type filter', () => {
    expect(ids(browse(INDEX, { ...EMPTY_BROWSE, type: 'drum_machine' }))).toEqual(['tr8s', 'mbase11']);
  });
  test('known filters must all hold', () => {
    expect(ids(browse(INDEX, { ...EMPTY_BROWSE, known: ['controls', 'voices'] }))).toEqual(['tr8s', 'mbase11']);
    expect(ids(browse(INDEX, { ...EMPTY_BROWSE, known: ['controls', 'timing'] }))).toEqual(['tr8s', 'tb3']);
  });
  test('verification filter keeps devices with at least one fact at that status', () => {
    expect(ids(browse(INDEX, { ...EMPTY_BROWSE, verification: 'hardware' }))).toEqual(['tr8s']);
    expect(ids(browse(INDEX, { ...EMPTY_BROWSE, verification: 'community' }))).toEqual(['tr8s', 'tb3', 'mbase11']);
  });
  test('search and filters combine; nothing left is an empty list', () => {
    expect(ids(browse(INDEX, { ...EMPTY_BROWSE, query: 'roland', type: 'drum_machine' }))).toEqual(['tr8s']);
    expect(browse(INDEX, { ...EMPTY_BROWSE, query: 'roland', type: 'sampler' })).toEqual([]);
  });
  test('filter options come from the data: types and statuses present, with counts', () => {
    expect(deviceTypes(INDEX)).toEqual([['drum_machine', 2], ['synth', 2]]);
    expect(statusesPresent(INDEX)).toEqual([['hardware', 1], ['documentation', 3], ['community', 3], ['untested', 1]]);
  });
});

/** A drum machine with sectionless CCs (like the TR-8S), one shared control, an NRPN and a sectioned synth part. */
function profile(): DeviceProfile {
  return {
    app: 'miditools',
    kind: 'device-profile',
    schemaVersion: 1,
    id: 'test',
    manufacturer: 'Acme',
    model: 'Box',
    identity: { id: 'test', manufacturer: 'Acme', model: 'Box' },
    controls: [
      { parameter_name: 'BD Tune', cc_msb: 20, cc_min_value: 0, cc_max_value: 127, origin: 'midi_guide' },
      { parameter_name: 'SD Tune', cc_msb: 25, origin: 'midi_guide' },
      { section: 'Filter', parameter_name: 'Cutoff', cc_msb: 74, cc_lsb: 106, cc_min_value: 0, cc_max_value: 127, origin: 'midi_guide' },
      { parameter_name: 'Master Level', cc_msb: 7, origin: 'midi_guide' },
      { section: 'Filter', parameter_name: 'Resonance', nrpn_msb: 1, nrpn_lsb: 5, nrpn_min_value: 0, nrpn_max_value: 255, origin: 'midi_guide' },
      { section: 'Amp', parameter_name: 'BD Tune', cc_msb: 90, origin: 'midi_guide' },
    ],
    triggers: [
      { section: 'Default note map', sound_name: 'Bass drum', note_number_min_value: 36, note_number_max_value: 36, note_number_default_value: 36, origin: 'midi_guide' },
      { sound_name: 'Toms', note_number_min_value: 41, note_number_max_value: 45, origin: 'midi_guide' },
      { section: 'Default note map', sound_name: 'Snare drum', note_number_default_value: 38, origin: 'midi_guide' },
    ],
    voices: {
      kick_alt: { name: 'Bass drum (alt)', note: 35, controls: [{ name: 'BD Tune', cc: 20 }] },
      kick: { name: 'Bass drum', note: 36, controls: [{ name: 'BD Tune', cc: 20 }] },
      snare: { name: 'Snare drum', note: 38, controls: [{ name: 'SD Tune', cc: 25 }] },
      bass: { name: 'Bass', note: null, controls: [{ name: 'Resonance', nrpn: [1, 5] }] },
    },
    sources: [],
    notes: [],
    base: { midi_guide: { repository: 'https://github.com/pencilresearch/midi', commit: '0123456789abcdef0123456789abcdef01234567', path: 'Acme/Box' }, overrides: [] },
    layers: { midi_guide: true, extension: false, overrides: 0 },
    attribution: [],
  };
}

describe('device page groupings', () => {
  test('voices of a control: matched by name and CC, primary voices before _alt', () => {
    const p = profile();
    expect(voicesForControl(p, p.controls[0])).toEqual(['kick', 'kick_alt']);
    // Same name, other CC: a different control.
    expect(voicesForControl(p, p.controls[5])).toEqual([]);
    expect(voicesForControl(p, p.controls[4])).toEqual(['bass']);
    expect(voicesForControl(p, p.controls[3])).toEqual([]);
  });

  test('controls group by section, sectionless rows by their primary voice, the rest last without a title', () => {
    const groups = controlGroups(profile()).map((g) => [g.title, g.by, g.rows.map((r) => r.row.parameter_name)]);
    expect(groups).toEqual([
      ['Bass drum', 'voice', ['BD Tune']],
      ['Snare drum', 'voice', ['SD Tune']],
      ['Filter', 'section', ['Cutoff', 'Resonance']],
      ['Amp', 'section', ['BD Tune']],
      [null, 'none', ['Master Level']],
    ]);
  });

  test('a row keeps the voices that use it', () => {
    const filter = controlGroups(profile()).find((g) => g.title === 'Filter')!;
    expect(filter.rows.map((r) => r.voices)).toEqual([[], ['bass']]);
  });

  test('a profile without controls has no groups', () => {
    expect(controlGroups({ ...profile(), controls: [] })).toEqual([]);
  });

  test('note rows group by section in first-seen order', () => {
    expect(triggerGroups(profile()).map((g) => [g.title, g.rows.map((r) => r.sound_name)])).toEqual([
      ['Default note map', ['Bass drum', 'Snare drum']],
      [null, ['Toms']],
    ]);
  });

  test('written forms of notes, messages, ranges and bytes', () => {
    const p = profile();
    expect(p.triggers.map(triggerNotes)).toEqual(['36', '41–45', '38']);
    expect(p.controls.map(controlAddress)).toEqual(['CC 20', 'CC 25', 'CC 74/106', 'CC 7', 'NRPN 1/5', 'CC 90']);
    expect(p.controls.map(controlRange)).toEqual(['0–127', '', '0–127', '', '0–255', '']);
    expect(hexBytes([0x41, 0x00, 0x7f])).toBe('41 00 7F');
    expect(deviceName('Roland', 'TR-8S')).toBe('Roland TR-8S');
    expect(deviceName('General MIDI', 'General MIDI Level 1')).toBe('General MIDI Level 1');
  });
});

describe('routes', () => {
  test('a device link round-trips, anything else is Browse', () => {
    expect(deviceHref('tr8s')).toBe('#/device/tr8s');
    expect(parseRoute('#/device/tr8s')).toEqual({ page: 'device', id: 'tr8s' });
    expect(parseRoute('#/device/tr8s/')).toEqual({ page: 'device', id: 'tr8s' });
    expect(parseRoute('#/device/no%20such')).toEqual({ page: 'device', id: 'no such' });
    expect(parseRoute('')).toEqual({ page: 'browse' });
    expect(parseRoute('#/')).toEqual({ page: 'browse' });
    expect(parseRoute('#/device/')).toEqual({ page: 'browse' });
    // A broken escape must not throw: the id is looked up as typed and comes back unknown.
    expect(parseRoute('#/device/100%')).toEqual({ page: 'device', id: '100%' });
  });
});
