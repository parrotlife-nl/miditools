/** A resolved profile taken apart again: rows, CSV, extension (validates and resolves back), attribution text, TODO lines. */
import { describe, expect, test } from 'vitest';
import {
  attributionText,
  controlsCsvOf,
  EXTENSIONS_ATTRIBUTION,
  extensionFromProfile,
  midiGuideAttribution,
  profileRows,
  profileTodos,
  resolveProfile,
  todoLines,
  triggersCsvOf,
  validateExtension,
} from '@miditools/core';
import type { DeviceProfile } from '@miditools/core';

const PIN = { repository: 'https://github.com/pencilresearch/midi', commit: 'a'.repeat(40), path: 'Acme/Box Two' };

/** A small profile as the build would publish it: two CC rows sharing a name, two note rows, voices on both, one voice by note only. */
function boxTwo(): DeviceProfile {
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

/** A synth with TODO lines in every place todoLines looks, and lines that are not TODO next to them. */
function synth(extra: Partial<DeviceProfile> = {}): DeviceProfile {
  return {
    app: 'miditools',
    kind: 'device-profile',
    schemaVersion: 1,
    id: 'box',
    manufacturer: 'Acme',
    model: 'Box',
    identity: { id: 'box', manufacturer: 'Acme', model: 'Box' },
    controls: [{ parameter_name: 'Cutoff', cc_msb: 74, origin: 'midi_guide' }],
    triggers: [],
    voices: { bass: { name: 'Bass', note: null, controls: [] } },
    engine: { device_type: 'synth', polyphony: 1 },
    timing: { hints: ['Clock in on DIN.', 'TODO: menu path for clock in'] },
    storage: {
      routes: [
        {
          type: 'sysex',
          items: ['program'],
          level: 'read',
          notes: ['TODO: dump recipes', 'Bank A only.'],
          sysex_storage_recipes: { program: { request: 'F0 7D 01 {slot} F7', response: 'F0 7D 02 {slot} {data} F7', notes: ['TODO: checksum unknown'] } },
        },
        { type: 'files', items: ['pattern'], level: 'keep', file_storage_recipes: { pattern: { folder: 'BOX', file: 'PTN{slot+1:2}.PRM', notes: ['TODO: name offset'] } } },
      ],
    },
    sources: [{ about: ['engine'], source: 'Manual', status: 'documentation' }],
    notes: ['Plain note.', 'TODO: MIDI Guide has CC 33 where the manual says 0x21', 'TODO: note range'],
    base: { midi_guide: PIN, overrides: [] },
    layers: { midi_guide: true, extension: true, overrides: 0 },
    attribution: [midiGuideAttribution(PIN), EXTENSIONS_ATTRIBUTION],
    ...extra,
  };
}

describe('profileRows', () => {
  test('rows without origin, in order', () => {
    expect(profileRows(boxTwo())).toEqual({
      controls: [
        { section: 'Kick', parameter_name: 'Level', cc_msb: 20, cc_min_value: 0, cc_max_value: 127 },
        { section: 'Snare', parameter_name: 'Level', cc_msb: 21 },
      ],
      triggers: [
        { sound_name: 'Kick', midi_channel: 10, note_number_default_value: 36 },
        { sound_name: 'Snare', midi_channel: 10, note_number_default_value: 38 },
      ],
    });
  });
});

describe('CSV of a profile', () => {
  test('CC rows as MIDI Guide <Device>.csv under the profile’s maker and model', () => {
    expect(controlsCsvOf(synth())).toBe(
      'manufacturer,device,section,parameter_name,parameter_description,cc_msb,cc_lsb,cc_min_value,cc_max_value,cc_default_value,nrpn_msb,nrpn_lsb,nrpn_min_value,nrpn_max_value,nrpn_default_value,orientation,notes,usage\n' +
        'Acme,Box,,Cutoff,,74,,,,,,,,,,,,\n',
    );
  });

  test('note rows as MIDI Guide <Device>.triggers.csv', () => {
    expect(triggersCsvOf(boxTwo())).toBe(
      'manufacturer,device,section,sound_name,sound_description,midi_channel,note_number_min_value,note_number_max_value,note_number_default_value,comments,velocity_usage\n' +
        'Acme,Box Two,,Kick,,10,,,36,,\n' +
        'Acme,Box Two,,Snare,,10,,,38,,\n',
    );
  });

  test('null when the profile has no rows of that kind', () => {
    expect(triggersCsvOf(synth())).toBeNull();
    expect(controlsCsvOf(synth({ controls: [] }))).toBeNull();
  });
});

describe('extensionFromProfile', () => {
  test('voices by note row and control reference (section/name where the name repeats), sections, sources and notes kept', () => {
    expect(extensionFromProfile(boxTwo())).toEqual({
      app: 'miditools',
      kind: 'device-extension',
      schemaVersion: 1,
      identity: { id: 'boxtwo', manufacturer: 'Acme', model: 'Box Two', sysex_manufacturer_id: [0x41] },
      voices: {
        kick: { trigger: 'Kick', controls: ['Kick/Level'] },
        snare: { name: 'Snappy snare', trigger: 'Snare', controls: ['Snare/Level'] },
        clap: { name: 'Clap', note: 39 },
      },
      engine: { device_type: 'drum_machine', polyphony: 4, cc_types: { 'Kick/Level': { type: 'level' } } },
      sources: [{ about: ['engine.polyphony'], source: 'Manual p. 3', status: 'documentation' }],
      notes: ['TODO: velocity response'],
    });
  });

  test('a voice without a note and sections the profile lacks are left out', () => {
    const ext = extensionFromProfile(synth());
    expect(ext.voices).toEqual({ bass: { name: 'Bass' } });
    expect(ext.sequencer).toBeUndefined();
  });

  test('it validates against the extension schema', () => {
    expect(() => validateExtension(extensionFromProfile(boxTwo()))).not.toThrow();
    expect(() => validateExtension(extensionFromProfile(synth()))).not.toThrow();
  });

  test('with the CSV of the profile and its pin it resolves back to the same profile', () => {
    for (const p of [boxTwo(), synth()]) {
      const back = resolveProfile({ controlsCsv: controlsCsvOf(p) ?? undefined, triggersCsv: triggersCsvOf(p) ?? undefined, pin: PIN, extension: extensionFromProfile(p), attribution: [EXTENSIONS_ATTRIBUTION] });
      expect(back).toEqual(p);
    }
  });

  test('it does not share objects with the profile', () => {
    const p = boxTwo();
    const ext = extensionFromProfile(p);
    ext.engine!.polyphony = 8;
    ext.sources![0].source = 'changed';
    ext.notes!.push('more');
    expect(p.engine!.polyphony).toBe(4);
    expect(p.sources[0].source).toBe('Manual p. 3');
    expect(p.notes).toEqual(['TODO: velocity response']);
  });
});

describe('attributionText', () => {
  test('one block per work, MIDI Guide credited with its pin and licence text', () => {
    const text = attributionText(synth().attribution);
    expect(text).toContain('MIDI Guide\nCreator: Pencil Research and contributors\nLicence: CC BY-SA 4.0 (https://creativecommons.org/licenses/by-sa/4.0/)\n');
    expect(text).toContain(`Source: https://github.com/pencilresearch/midi/tree/${'a'.repeat(40)}\n`);
    expect(text).toContain('Licence text: LICENSE-midi-guide.txt\n\nMiditools device extensions\nCreator: Miditools contributors\nLicence: CC BY-SA 4.0');
    expect(text.endsWith('\n')).toBe(true);
  });

  test('a hand-made list: fields in order, no licence-text line without a notice', () => {
    expect(attributionText([{ work: 'W', creator: 'C', licence: 'L', licence_url: 'https://l', source: 'S', changes: 'none' }])).toBe(
      'W\nCreator: C\nLicence: L (https://l)\nSource: S\nChanges: none\n',
    );
    expect(attributionText([])).toBe('\n');
  });
});

describe('todoLines', () => {
  test('TODO lines from notes, storage routes, their recipes and timing hints, each with where it is', () => {
    expect(todoLines(synth())).toEqual([
      { where: 'notes', text: 'TODO: MIDI Guide has CC 33 where the manual says 0x21' },
      { where: 'notes', text: 'TODO: note range' },
      { where: 'storage route 1', text: 'TODO: dump recipes' },
      { where: 'storage route 1, program storage recipe', text: 'TODO: checksum unknown' },
      { where: 'storage route 2, pattern storage recipe', text: 'TODO: name offset' },
      { where: 'timing hints', text: 'TODO: menu path for clock in' },
    ]);
  });

  test('profileTodos stays the top-level notes only', () => {
    expect(profileTodos(synth())).toEqual(['TODO: MIDI Guide has CC 33 where the manual says 0x21', 'TODO: note range']);
  });

  test('none when no line starts with TODO', () => {
    expect(todoLines(synth({ notes: ['A TODO in the middle'], storage: undefined, timing: undefined }))).toEqual([]);
  });
});
