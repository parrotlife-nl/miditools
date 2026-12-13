// @vitest-environment jsdom
/** The device page's provenance line and missing-section text, rendered from small hand-made profiles. */
import { describe, expect, test } from 'vitest';
import { EXTENSIONS_ATTRIBUTION } from '@miditools/core';
import type { DeviceProfile } from '@miditools/core';
import { devicePage, midiGuideFileUrl, provenanceLine } from '../src/device';

const PIN = { repository: 'https://github.com/pencilresearch/midi', commit: 'abc1234def', path: 'Acme/Box Two' };

function profile(extra: Partial<DeviceProfile> = {}): DeviceProfile {
  return {
    app: 'miditools',
    kind: 'device-profile',
    schemaVersion: 1,
    id: 'box',
    manufacturer: 'Acme',
    model: 'Box Two',
    identity: { id: 'box', manufacturer: 'Acme', model: 'Box Two' },
    controls: [{ parameter_name: 'Cutoff', cc_msb: 74, origin: 'midi_guide' }],
    triggers: [],
    voices: {},
    engine: { polyphony: 4, velocity_response: 'loudness' },
    sources: [{ about: ['engine.cc_types'], detail: 'VCO 1 wave positions', source: 'Checked by ear on the unit', status: 'hardware' }],
    notes: [],
    base: { midi_guide: PIN, overrides: [] },
    layers: { midi_guide: true, extension: true, overrides: 0 },
    attribution: [EXTENSIONS_ATTRIBUTION],
    ...extra,
  };
}

const statuses = (el: HTMLElement) => [...el.querySelectorAll('.prov .status')].map((s) => s.textContent);

describe('provenance line', () => {
  test('an extension section without a source says "No source given"', () => {
    const el = provenanceLine(profile({ sources: [] }), 'engine');
    expect(el.querySelector('.origin')!.textContent).toBe('Miditools extension');
    expect(statuses(el)).toEqual(['No source given']);
    expect(el.querySelector('.srcs')).toBeNull();
  });

  test('a source covering one fact is listed with its own scope next to the section status', () => {
    const el = provenanceLine(profile(), 'engine');
    expect(statuses(el)).toEqual(['Checked on hardware']);
    const items = [...el.querySelectorAll('.srcs li')].map((li) => li.textContent);
    expect(items).toEqual(['engine.cc_types — VCO 1 wave positions: Checked by ear on the unit Checked on hardware']);
  });

  test('MIDI Guide rows are community data', () => {
    expect(statuses(provenanceLine(profile(), 'controls'))).toEqual(['Community data, not checked']);
  });

  test('an empty section shows no status at all', () => {
    const el = provenanceLine(profile(), 'timing');
    expect(el.querySelector('.origin')!.textContent).toBe('Nothing yet');
    expect(statuses(el)).toEqual([]);
  });
});

describe('device page', () => {
  test('a missing section stays on the page and says what is missing', () => {
    const page = devicePage(profile());
    const timing = page.querySelector('#sec-timing')!;
    expect(timing.querySelector('h2')!.textContent).toBe('Timing');
    expect(timing.querySelector('.empty-sec')!.textContent).toBe('No timing hints yet: how to make it follow clock and send its notes out is not written down.');
  });

  test('velocity response in words', () => {
    const engine = devicePage(profile()).querySelector('#sec-engine')!;
    expect(engine.textContent).toContain('Loudness');
  });

  test('the MIDI Guide link points at the device CSV at the pinned commit', () => {
    expect(midiGuideFileUrl(PIN)).toBe('https://github.com/pencilresearch/midi/blob/abc1234def/Acme/Box%20Two.csv');
  });
});
