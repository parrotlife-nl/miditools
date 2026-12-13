import { describe, expect, test } from 'vitest';
import { locatedSchemaProblems, ProfileError, resolveProfile, schemaProblems, validateExtension, type ProfileProblem } from '@miditools/core';

const extension = (more: Record<string, unknown> = {}) => ({
  app: 'miditools',
  kind: 'device-extension',
  schemaVersion: 1,
  identity: { id: 'test', manufacturer: 'Test', model: 'Device' },
  ...more,
});

const refusal = (fn: () => unknown): ProfileError => {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(ProfileError);
    return e as ProfileError;
  }
  throw new Error('not refused');
};

describe('ProfileError problems carry the JSON path of their place', () => {
  // Problems come in the schema's property order: voices before engine.
  test('schema problems at nested paths, and the message joins their messages under the first line', () => {
    const e = refusal(() => validateExtension(extension({ engine: { polyphony: 0 }, voices: { kick: { note: 200 } } })));
    expect(e.problems).toEqual([
      { path: 'voices.kick.note', message: '/voices/kick/note: above 127' },
      { path: 'engine.polyphony', message: '/engine/polyphony: below 1' },
    ]);
    expect(e.message).toBe('Device extension does not match device-extension.schema.json\n  /voices/kick/note: above 127\n  /engine/polyphony: below 1');
  });

  test('schemaProblems gives the messages of locatedSchemaProblems; a problem with the root has path null', () => {
    const value = { ...extension(), surprise: true };
    expect(locatedSchemaProblems(value, 'device-extension.schema.json')).toEqual([{ path: null, message: '(root): unknown key surprise' }]);
    expect(schemaProblems(value, 'device-extension.schema.json')).toEqual(['(root): unknown key surprise']);
  });

  test('a source path problem sits at sources[1].about', () => {
    const e = refusal(() => validateExtension(extension({
      sources: [
        { about: ['timing'], source: 'Manual', status: 'documentation' },
        { about: ['engine.polyfony'], source: 'Manual', status: 'documentation' },
      ],
    })));
    expect(e.problems).toEqual([{ path: 'sources[1].about', message: 'sources[1].about: "engine.polyfony": engine has no property or key polyfony' }]);
  });

  test('a storage recipe problem points at the template it is about', () => {
    const recipe = {
      request: 'F0 42 {channel+0x30} 00 01 51 1C {slot:2:lsb} F7',
      response: 'F0 42 {channel+0x30} 00 01 51 4C {slot:2:lsb} {data} F7',
      checksum: { type: 'sum7', from: 6 },
    };
    const e = refusal(() => validateExtension(extension({ storage: { routes: [{ type: 'sysex', items: ['sound'], level: 'keep', sysex_storage_recipes: { sound: recipe } }] } })));
    expect(e.problems).toEqual([{
      path: 'storage.routes[0].sysex_storage_recipes.sound.response',
      message: 'storage.routes[0].sysex_storage_recipes.sound: checksum is given but the response has no {checksum}',
    }]);
  });

  test('broken voice references and a cc type for no row; a map key with spaces stays as it is', () => {
    const ext = extension({
      voices: { kick: { trigger: 'Kick' }, snare: { note: 38, controls: ['Snare Tune'] } },
      engine: { cc_types: { 'VCO 1 wave': { type: 'switch' } } },
    });
    const e = refusal(() => resolveProfile({ extension: ext, attribution: [] }));
    const want: ProfileProblem[] = [
      { path: 'voices.kick.trigger', message: 'voice kick: trigger "Kick" matches 0 MIDI Guide note rows, needs exactly 1' },
      { path: 'voices.snare.controls[0]', message: 'voice snare: control "Snare Tune" matches 0 MIDI Guide rows, needs exactly 1' },
      { path: 'engine.cc_types.VCO 1 wave', message: 'engine.cc_types: "VCO 1 wave" matches 0 MIDI Guide rows, needs exactly 1' },
    ];
    expect(e.problems).toEqual(want);
    expect(e.message).toBe(
      'Profile test does not resolve\n' +
      '  voice kick: trigger "Kick" matches 0 MIDI Guide note rows, needs exactly 1\n' +
      '  voice snare: control "Snare Tune" matches 0 MIDI Guide rows, needs exactly 1\n' +
      '  engine.cc_types: "VCO 1 wave" matches 0 MIDI Guide rows, needs exactly 1',
    );
  });

  test('a file of another kind or schema version is one problem with the whole file: path null', () => {
    const kind = refusal(() => validateExtension(extension({ kind: 'vocabulary' })));
    expect(kind.message).toBe('Device extension is a vocabulary file, expected device-extension or device-override');
    expect(kind.problems).toEqual([{ path: null, message: 'Device extension is a vocabulary file, expected device-extension or device-override' }]);
    const version = refusal(() => validateExtension(extension({ schemaVersion: 2 })));
    expect(version.problems).toEqual([{ path: null, message: 'Device extension uses device-extension schema version 2; this version of Miditools reads version 1 only' }]);
  });

  test('inputs that disagree with each other belong to no one place: path null', () => {
    const override = { ...extension({ kind: 'device-override', upstream: 'https://github.com/pencilresearch/midi/pull/1' }), identity: { id: 'other', manufacturer: 'Test', model: 'Device' } };
    const e = refusal(() => resolveProfile({ extension: extension(), overrides: [override], attribution: [] }));
    expect(e.problems).toEqual([{ path: null, message: 'override for other applied to test' }]);
  });
});
