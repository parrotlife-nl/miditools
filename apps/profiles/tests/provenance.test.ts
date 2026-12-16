/** Where each section of a profile comes from, on small hand-made profiles (never the live data). */
import { describe, expect, test } from 'vitest';
import { EXTENSIONS_ATTRIBUTION } from '@miditools/core';
import type { DeviceProfile } from '@miditools/core';
import { profileSectionSources, repositoryFileUrl, sectionHasData, sectionProvenance, sourceAbout, sourceText } from '../src/provenance';

const PIN = { repository: 'https://github.com/pencilresearch/midi', commit: 'abc1234def', path: 'Acme/Box' };

function profile(extra: Partial<DeviceProfile> = {}): DeviceProfile {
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
    voices: {},
    sources: [],
    notes: [],
    base: { midi_guide: PIN, overrides: [] },
    layers: { midi_guide: true, extension: false, overrides: 0 },
    attribution: [],
    ...extra,
  };
}

/** The same device with an extension: engine, timing and storage, and a source line for each. */
const extended = (extra: Partial<DeviceProfile> = {}) =>
  profile({
    engine: { device_type: 'synth', polyphony: 4 },
    timing: { hints: ['Turn off Auto Power Off.'] },
    storage: { routes: [{ type: 'sysex', items: ['program'], level: 'read' }] },
    sources: [
      { about: ['controls'], source: 'MIDI Guide', status: 'community' },
      { about: ['engine', 'timing'], source: 'Owner manual', status: 'documentation' },
      { about: ['engine.clock_sync', 'timing.follow_clock'], source: 'Checked on the unit', status: 'hardware' },
      { about: ['storage'], source: 'Librarian proposal', status: 'untested' },
      { about: ['voices'], detail: 'notes', source: 'Forum post', status: 'untested' },
    ],
    attribution: [EXTENSIONS_ATTRIBUTION],
    ...extra,
  });

describe('sources per section', () => {
  test('a source belongs to every section its paths start with', () => {
    const p = extended();
    expect(profileSectionSources(p, 'timing').map((s) => s.source)).toEqual(['Owner manual', 'Checked on the unit']);
    expect(profileSectionSources(p, 'engine').map((s) => s.source)).toEqual(['Owner manual', 'Checked on the unit']);
    expect(profileSectionSources(p, 'voices').map((s) => s.source)).toEqual(['Forum post']);
    expect(profileSectionSources(p, 'sequencer')).toEqual([]);
  });

  test('a section path alone and a deeper path both count; a detail never does', () => {
    const p = profile({ sources: [{ about: ['controls', 'engine.velocity_response'], detail: 'scales up to this timing level', source: 'x', status: 'community' }] });
    expect(profileSectionSources(p, 'engine')).toHaveLength(1);
    expect(profileSectionSources(p, 'controls')).toHaveLength(1);
    expect(profileSectionSources(p, 'timing')).toEqual([]);
  });

  test('shown as the page names its paths, then its detail in brackets', () => {
    expect(sourceAbout({ about: ['engine.cc_types'], detail: 'VCO 1 wave positions', source: 'x', status: 'hardware' })).toBe('Engine: CC types (VCO 1 wave positions)');
    expect(sourceAbout({ about: ['engine', 'timing'], source: 'x', status: 'hardware' })).toBe('Engine; Timing');
    expect(sourceAbout({ about: ['voices', 'engine.polyphony', 'engine.cc_types.VCO 1 wave'], source: 'x', status: 'hardware' })).toBe('Voices; Engine: polyphony; Engine: CC types, VCO 1 wave');
  });

  test('a repository file named in brackets at the end of a source is split off', () => {
    expect(sourceText('MIDI Guide (profiles/midi-guide/source.json)')).toEqual({ text: 'MIDI Guide', file: 'profiles/midi-guide/source.json' });
    expect(sourceText('MIDI Guide commit 215c64e (profiles/midi-guide/source.json)')).toEqual({ text: 'MIDI Guide commit 215c64e', file: 'profiles/midi-guide/source.json' });
    // Brackets that are not a repository file stay in the text.
    expect(sourceText('Maker manual (static.roland.com/assets/x.pdf)')).toEqual({ text: 'Maker manual (static.roland.com/assets/x.pdf)' });
    expect(sourceText('Firmware note (v1/v2.0)')).toEqual({ text: 'Firmware note (v1/v2.0)' });
    expect(sourceText('Access Virus TI manual (16-part multi mode)')).toEqual({ text: 'Access Virus TI manual (16-part multi mode)' });
    expect(sourceText('Guidebook, PDF p. 157 moving a song (SONG100.XML and folder SONG100)')).toEqual({ text: 'Guidebook, PDF p. 157 moving a song (SONG100.XML and folder SONG100)' });
  });

  test('a repository file links to the Miditools repository on its default branch', () => {
    expect(repositoryFileUrl('profiles/midi-guide/source.json')).toBe('https://github.com/parrotlife-nl/miditools/blob/main/profiles/midi-guide/source.json');
    expect(repositoryFileUrl('profiles/extensions/Acme Box.json')).toBe('https://github.com/parrotlife-nl/miditools/blob/main/profiles/extensions/Acme%20Box.json');
  });
});

describe('section provenance', () => {
  test('MIDI Guide rows without a source line count as community data', () => {
    expect(sectionProvenance(profile(), 'controls')).toEqual({ origin: 'midi_guide', overrides: [], sources: [], statuses: ['community'] });
  });

  test('MIDI Guide rows stay community data even when a stronger source speaks about them', () => {
    const p = profile({ sources: [{ about: ['controls'], source: 'Checked on the unit', status: 'hardware' }] });
    expect(sectionProvenance(p, 'controls').statuses).toEqual(['hardware', 'community']);
  });

  test('extension sections take the statuses of their sources, strongest first', () => {
    const p = extended();
    expect(sectionProvenance(p, 'timing')).toMatchObject({ origin: 'extension', statuses: ['hardware', 'documentation'] });
    expect(sectionProvenance(p, 'storage')).toMatchObject({ origin: 'extension', statuses: ['untested'] });
  });

  test('a section with no data comes from nowhere and claims no status, but keeps its sources to list', () => {
    const p = extended();
    expect(sectionProvenance(p, 'voices')).toEqual({ origin: 'none', overrides: [], sources: [{ about: ['voices'], detail: 'notes', source: 'Forum post', status: 'untested' }], statuses: [] });
    expect(sectionProvenance(p, 'sequencer')).toEqual({ origin: 'none', overrides: [], sources: [], statuses: [] });
  });

  test('an extension section without a source line has no status', () => {
    const p = extended({ sources: [] });
    expect(sectionProvenance(p, 'engine')).toEqual({ origin: 'extension', overrides: [], sources: [], statuses: [] });
  });

  test('overrides correct MIDI Guide rows; another section only when one of its sources names an override', () => {
    const pr = 'https://github.com/pencilresearch/midi/pull/1';
    const p = extended({ controls: [{ parameter_name: 'Cutoff', cc_msb: 74, origin: 'override' }], layers: { midi_guide: true, extension: true, overrides: 1 }, base: { midi_guide: PIN, overrides: [pr] } });
    expect(sectionProvenance(p, 'controls').overrides).toEqual([pr]);
    expect(sectionProvenance(p, 'engine').overrides).toEqual([]);
    expect(sectionProvenance(p, 'sequencer').overrides).toEqual([]);
    const named = extended({ controls: [{ parameter_name: 'Cutoff', cc_msb: 74, origin: 'override' }], layers: { midi_guide: true, extension: true, overrides: 1 }, base: { midi_guide: PIN, overrides: [pr] }, sources: [{ about: ['engine.polyphony'], source: 'Override of the extension, owner manual p. 3', status: 'documentation' }] });
    expect(sectionProvenance(named, 'engine').overrides).toEqual([pr]);
  });

  test('identity: from the extension when there is one, else MIDI Guide names, which count as community data', () => {
    expect(sectionProvenance(extended(), 'identity')).toMatchObject({ origin: 'extension', statuses: [] });
    expect(sectionProvenance(profile(), 'identity')).toMatchObject({ origin: 'midi_guide', statuses: ['community'] });
  });

  test('identity with overrides only: the attribution is there, but the identity is MIDI Guide names', () => {
    const pr = 'https://github.com/pencilresearch/midi/pull/1';
    const overridesOnly = profile({ controls: [{ parameter_name: 'Cutoff', cc_msb: 74, origin: 'override' }], layers: { midi_guide: true, extension: false, overrides: 1 }, base: { midi_guide: PIN, overrides: [pr] }, attribution: [EXTENSIONS_ATTRIBUTION] });
    expect(sectionProvenance(overridesOnly, 'identity').origin).toBe('midi_guide');
    const withExt = profile({ controls: [{ parameter_name: 'Cutoff', cc_msb: 74, origin: 'override' }], layers: { midi_guide: true, extension: true, overrides: 1 }, base: { midi_guide: PIN, overrides: [pr] }, attribution: [EXTENSIONS_ATTRIBUTION], identity: { id: 'box', manufacturer: 'Acme', model: 'Box', sysex_manufacturer_id: [0x41] } });
    expect(sectionProvenance(withExt, 'identity').origin).toBe('extension');
  });

  test('rows without a MIDI Guide file came from an override', () => {
    expect(sectionProvenance(profile({ controls: [{ parameter_name: 'Cutoff', cc_msb: 74, origin: 'override' }], layers: { midi_guide: false, extension: false, overrides: 1 }, base: { midi_guide: null, overrides: ['https://example.org/pr/2'] } }), 'controls').origin).toBe('override');
  });

  test('what the built-in profile has is General MIDI; what it lacks comes from nowhere', () => {
    const gm = profile({
      id: 'gm',
      manufacturer: 'General MIDI',
      model: 'General MIDI Level 1',
      identity: { id: 'gm', manufacturer: 'General MIDI', model: 'General MIDI Level 1' },
      controls: [{ parameter_name: 'Cutoff', cc_msb: 74, origin: 'extension' }],
      triggers: [{ section: 'GM drum map', sound_name: 'Acoustic Bass Drum', midi_channel: 10, note_number_min_value: 35, origin: 'extension' }],
      layers: { midi_guide: false, extension: true, overrides: 0 },
      voices: { kick: { name: 'Acoustic Bass Drum', note: 35, controls: [] } },
      engine: { device_type: 'synth', polyphony: 24 },
      sources: [{ about: ['programs', 'voices', 'triggers', 'engine.polyphony'], detail: 'the drum map', source: 'GM Level 1', status: 'documentation' }],
      base: { midi_guide: null, overrides: [] },
    });
    expect(sectionProvenance(gm, 'controls')).toEqual({ origin: 'general_midi', overrides: [], sources: [], statuses: [] });
    expect(sectionProvenance(gm, 'voices')).toMatchObject({ origin: 'general_midi', statuses: ['documentation'] });
    expect(sectionProvenance(gm, 'triggers')).toMatchObject({ origin: 'general_midi', statuses: ['documentation'] });
    expect(sectionProvenance(gm, 'engine').origin).toBe('general_midi');
    expect(sectionProvenance(gm, 'storage').origin).toBe('none');
  });

  test('which sections hold data', () => {
    const p = extended();
    expect((['identity', 'voices', 'controls', 'triggers', 'programs', 'engine', 'sequencer', 'storage', 'timing'] as const).filter((s) => sectionHasData(p, s))).toEqual([
      'identity',
      'controls',
      'engine',
      'storage',
      'timing',
    ]);
  });
});
