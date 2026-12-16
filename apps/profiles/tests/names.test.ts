/** `sources[].about` paths named as the device page names its sections and fields; the expected names are written by hand. */
import { describe, expect, test } from 'vitest';
import { pathName } from '../src/names';

describe('path names', () => {
  test('a whole section reads as its heading', () => {
    expect(pathName('identity')).toBe('Identity');
    expect(pathName('voices')).toBe('Voices');
    expect(pathName('controls')).toBe('CCs and NRPNs');
    expect(pathName('triggers')).toBe('Note map');
    expect(pathName('programs')).toBe('Programs');
    expect(pathName('engine')).toBe('Engine');
    expect(pathName('sequencer')).toBe('Sequencer');
    expect(pathName('storage')).toBe('Storage');
    expect(pathName('timing')).toBe('Timing');
    expect(pathName('notes')).toBe('Notes');
  });

  test('a field reads as Section: its label, lower case unless the label is an abbreviation or a name', () => {
    expect(pathName('engine.polyphony')).toBe('Engine: polyphony');
    expect(pathName('engine.multitimbral_parts')).toBe('Engine: multitimbral parts');
    expect(pathName('engine.note_range')).toBe('Engine: note range');
    expect(pathName('engine.clock_sync')).toBe('Engine: clock sync');
    expect(pathName('engine.velocity_response')).toBe('Engine: velocity');
    expect(pathName('engine.cc_types')).toBe('Engine: CC types');
    expect(pathName('identity.sysex_manufacturer_id')).toBe('Identity: SysEx maker id');
    expect(pathName('identity.sysex_model_id')).toBe('Identity: SysEx model id');
    expect(pathName('identity.identity_reply')).toBe('Identity: Identity Reply');
    expect(pathName('timing.follow_clock')).toBe('Timing: follow clock');
    expect(pathName('storage.item_types')).toBe('Storage: item types');
    expect(pathName('sequencer.pattern_steps')).toBe('Sequencer: pattern length');
  });

  test('storage routes and their recipes read as their headings do', () => {
    expect(pathName('storage.routes')).toBe('Storage: routes');
    expect(pathName('storage.routes.level')).toBe('Storage: routes, level');
    expect(pathName('storage.routes.sysex_storage_recipes')).toBe('Storage: routes, storage recipes');
    expect(pathName('storage.routes.file_storage_recipes')).toBe('Storage: routes, storage recipes');
  });

  test('a map key stays as it is written', () => {
    expect(pathName('engine.cc_types.VCO 1 wave')).toBe('Engine: CC types, VCO 1 wave');
    expect(pathName('storage.routes.sysex_storage_recipes.sound')).toBe('Storage: routes, storage recipes, sound');
  });

  test('a segment the page has no word for is shown as written, after the named part', () => {
    expect(pathName('storage.routes.type')).toBe('Storage: routes, type');
    expect(pathName('storage.routes.notes')).toBe('Storage: routes, notes');
  });

  test('a path outside every section stays as it is', () => {
    expect(pathName('wiring.din_sync')).toBe('wiring.din_sync');
  });
});
