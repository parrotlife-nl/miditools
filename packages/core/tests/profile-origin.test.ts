import { describe, expect, test } from 'vitest';
import { generalMidi, midiGuideAttribution, resolveProfile, schemaProblems, type ProfileInputs } from '../src/profiles/index';

// A stripped-down device, built here so the expected origins can be worked out by hand.
const CONTROLS =
  'manufacturer,device,section,parameter_name,parameter_description,cc_msb,cc_lsb,cc_min_value,cc_max_value,cc_default_value,nrpn_msb,nrpn_lsb,nrpn_min_value,nrpn_max_value,nrpn_default_value,orientation,notes,usage\n' +
  'Acme,Box,,Cutoff,,74,,0,127,,,,,,,0-based,,\n' +
  'Acme,Box,,Resonance,,71,,0,127,,,,,,,0-based,,\n' +
  'Acme,Box,Amp,Level,,7,,0,127,,,,,,,0-based,,\n';
const TRIGGERS =
  'manufacturer,device,section,sound_name,sound_description,midi_channel,note_number_min_value,note_number_max_value,note_number_default_value,comments,velocity_usage\n' +
  'Acme,Box,,Kick,,10,36,36,36,,\n' +
  'Acme,Box,,Snare,,10,38,38,38,,\n';
const PIN = { repository: 'https://github.com/pencilresearch/midi', commit: 'a'.repeat(40), path: 'Acme/Box' };
const EXTENSION = {
  app: 'miditools',
  kind: 'device-extension',
  schemaVersion: 1,
  identity: { id: 'box', manufacturer: 'Acme', model: 'Box' },
  voices: { kick: { trigger: 'Kick' } },
};
const OVERRIDE = {
  app: 'miditools',
  kind: 'device-override',
  schemaVersion: 1,
  upstream: 'https://github.com/pencilresearch/midi/pull/2',
  identity: { id: 'box', manufacturer: 'Acme', model: 'Box' },
  // Replaces Resonance (same section and name), adds Drive.
  controls: [{ parameter_name: 'Resonance', cc_msb: 72 }, { parameter_name: 'Drive', cc_msb: 12 }],
  // Replaces Snare.
  triggers: [{ sound_name: 'Snare', midi_channel: 10, note_number_default_value: 40 }],
};

const origins = (rows: { origin: string }[], name: (r: never) => string) => rows.map((r) => `${name(r as never)}:${r.origin}`);

describe('row origin and layers', () => {
  test('MIDI Guide rows, override-replaced rows and override-added rows each say where they come from', () => {
    const p = resolveProfile({ controlsCsv: CONTROLS, triggersCsv: TRIGGERS, pin: PIN, extension: EXTENSION, overrides: [OVERRIDE], attribution: [] });
    expect(origins(p.controls, (r: { parameter_name: string }) => r.parameter_name)).toEqual([
      'Cutoff:midi_guide',
      'Resonance:override',
      'Level:midi_guide',
      'Drive:override',
    ]);
    expect(p.controls[1]).toEqual({ parameter_name: 'Resonance', cc_msb: 72, origin: 'override' });
    expect(origins(p.triggers, (r: { sound_name: string }) => r.sound_name)).toEqual(['Kick:midi_guide', 'Snare:override']);
    expect(p.layers).toEqual({ midi_guide: true, extension: true, overrides: 1 });
  });

  test('a profile without an extension or overrides has extension false and no overrides', () => {
    const p = resolveProfile({ controlsCsv: CONTROLS, pin: PIN });
    expect(p.layers).toEqual({ midi_guide: true, extension: false, overrides: 0 });
    expect(p.controls.map((r) => r.origin)).toEqual(['midi_guide', 'midi_guide', 'midi_guide']);
    expect(p.triggers).toEqual([]);
  });

  test('two overrides count as two; an extension alone has no MIDI Guide layer and no rows', () => {
    const second = { ...OVERRIDE, upstream: 'https://github.com/pencilresearch/midi/pull/3', controls: [{ parameter_name: 'Cutoff', cc_msb: 75 }], triggers: [] };
    const both = resolveProfile({ controlsCsv: CONTROLS, triggersCsv: TRIGGERS, pin: PIN, overrides: [OVERRIDE, second], attribution: [] });
    expect(both.layers).toEqual({ midi_guide: true, extension: false, overrides: 2 });
    expect(both.controls[0]).toEqual({ parameter_name: 'Cutoff', cc_msb: 75, origin: 'override' });

    const extOnly = resolveProfile({ extension: { ...EXTENSION, voices: { kick: { note: 36 } } }, attribution: [] });
    expect(extOnly.layers).toEqual({ midi_guide: false, extension: true, overrides: 0 });
    expect(extOnly.controls).toEqual([]);
  });

  test('General MIDI is Miditools data: every row is extension, no MIDI Guide layer', () => {
    const gm = generalMidi();
    expect(gm.layers).toEqual({ midi_guide: false, extension: true, overrides: 0 });
    expect(new Set([...gm.controls, ...gm.triggers].map((r) => r.origin))).toEqual(new Set(['extension']));
  });

  test("the user's own CSV (pin null) is extension data: no MIDI Guide base, layer or credit; overrides still say override", () => {
    const p = resolveProfile({ controlsCsv: CONTROLS, triggersCsv: TRIGGERS, pin: null, extension: EXTENSION, overrides: [OVERRIDE], attribution: [] });
    expect(origins(p.controls, (r: { parameter_name: string }) => r.parameter_name)).toEqual([
      'Cutoff:extension',
      'Resonance:override',
      'Level:extension',
      'Drive:override',
    ]);
    expect(origins(p.triggers, (r: { sound_name: string }) => r.sound_name)).toEqual(['Kick:extension', 'Snare:override']);
    expect(p.base).toEqual({ midi_guide: null, overrides: ['https://github.com/pencilresearch/midi/pull/2'] });
    expect(p.layers).toEqual({ midi_guide: false, extension: true, overrides: 1 });
    expect(p.attribution).toEqual([]);

    const alone = resolveProfile({ controlsCsv: CONTROLS, pin: null });
    expect(alone.controls.map((r) => r.origin)).toEqual(['extension', 'extension', 'extension']);
    expect(alone.base.midi_guide).toBeNull();
    expect(alone.layers).toEqual({ midi_guide: false, extension: false, overrides: 0 });
    expect(alone.attribution).toEqual([]);
  });

  test('a CSV with a pin still credits MIDI Guide', () => {
    const p = resolveProfile({ controlsCsv: CONTROLS, pin: PIN });
    expect(p.base.midi_guide).toEqual(PIN);
    expect(p.attribution).toEqual([midiGuideAttribution(PIN)]);
    expect(p.attribution[0].source).toBe('https://github.com/pencilresearch/midi/tree/' + 'a'.repeat(40));
  });

  test('the schema refuses a resolved row without origin, an unknown origin, and a profile without layers', () => {
    const p = resolveProfile({ controlsCsv: CONTROLS, triggersCsv: TRIGGERS, pin: PIN, extension: EXTENSION, attribution: [] });
    expect(schemaProblems(p, 'device-profile.schema.json')).toEqual([]);
    const { origin: _c, ...control } = p.controls[0];
    expect(schemaProblems({ ...p, controls: [control] }, 'device-profile.schema.json')).toEqual(['/controls[0]: missing origin']);
    const { origin: _t, ...trigger } = p.triggers[0];
    expect(schemaProblems({ ...p, triggers: [trigger] }, 'device-profile.schema.json')).toEqual(['/triggers[0]: missing origin']);
    expect(schemaProblems({ ...p, controls: [{ ...control, origin: 'csv' }] }, 'device-profile.schema.json')).toEqual([
      '/controls[0]/origin: must be one of "midi_guide", "override", "extension"',
    ]);
    const { layers: _l, ...noLayers } = p;
    expect(schemaProblems(noLayers, 'device-profile.schema.json')).toEqual(['(root): missing layers']);
  });
});

describe('attribution', () => {
  // Whose extension it is only the caller knows: here a user's own notes on the device.
  const OWN = {
    work: 'Box notes',
    creator: 'A Box owner',
    licence: 'CC0 1.0',
    licence_url: 'https://creativecommons.org/publicdomain/zero/1.0/',
    source: 'https://example.com/box-notes',
    changes: 'None.',
  };
  const GUIDE_CREDIT = {
    work: 'MIDI Guide',
    creator: 'Pencil Research and contributors',
    licence: 'CC BY-SA 4.0',
    licence_url: 'https://creativecommons.org/licenses/by-sa/4.0/',
    source: 'https://github.com/pencilresearch/midi/tree/' + 'a'.repeat(40),
    changes: 'CSV rows converted to JSON and combined with Miditools device extensions; rows replaced by overrides are listed in base.overrides.',
    notice: 'LICENSE-midi-guide.txt',
  };

  test("the caller's attribution follows the MIDI Guide credit from the pin, and stands alone with pin null", () => {
    const pinned = resolveProfile({ controlsCsv: CONTROLS, triggersCsv: TRIGGERS, pin: PIN, extension: EXTENSION, attribution: [OWN] });
    expect(pinned.attribution).toEqual([GUIDE_CREDIT, OWN]);
    const own = resolveProfile({ controlsCsv: CONTROLS, triggersCsv: TRIGGERS, pin: null, extension: EXTENSION, overrides: [OVERRIDE], attribution: [OWN] });
    expect(own.attribution).toEqual([OWN]);
  });

  test('an extension or overrides without attribution are refused; pin null with neither credits nobody', () => {
    expect(() => resolveProfile({ controlsCsv: CONTROLS, triggersCsv: TRIGGERS, pin: PIN, extension: EXTENSION } as unknown as ProfileInputs)).toThrow(/need attribution/);
    expect(() => resolveProfile({ controlsCsv: CONTROLS, triggersCsv: TRIGGERS, pin: PIN, overrides: [OVERRIDE] } as unknown as ProfileInputs)).toThrow(/need attribution/);
    expect(resolveProfile({ controlsCsv: CONTROLS, pin: null }).attribution).toEqual([]);
  });
});
