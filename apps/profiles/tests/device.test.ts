// @vitest-environment jsdom
/** The device page's verification summary, provenance line, section order and missing-section text, rendered from small hand-made profiles. */
import { describe, expect, test } from 'vitest';
import { EXTENSIONS_ATTRIBUTION } from '@miditools/core';
import type { DeviceProfile } from '@miditools/core';
import { devicePage, midiGuideFileUrl, provenanceLine, SECTION_NAV, verificationSummaryPanel } from '../src/device';
import { verificationSummary } from '../src/provenance';
import type { TestHooks } from '../src/test-panel';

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

describe('verification summary', () => {
  const IDENTITY_DOC = { about: ['identity.sysex_model_id'], source: 'Acme Box Two manual, p. 4', status: 'documentation' as const };
  const ENGINE_HW = { about: ['engine.cc_types'], detail: 'VCO 1 wave positions', source: 'Checked by ear on the unit', status: 'hardware' as const };

  /** Each line as the page reads it: section, statuses, sources. */
  const lines = (el: HTMLElement) => [...el.querySelectorAll('.vsum-list li')].map((li) => [...li.children].map((c) => c.textContent).join(' | '));

  test('overall is the weakest section with data; MIDI Guide rows make it community data', () => {
    const p = profile({ sources: [IDENTITY_DOC, ENGINE_HW] });
    expect(verificationSummary(p, ['identity', 'controls', 'engine', 'timing']).overall).toBe('community');
    const el = verificationSummaryPanel(p);
    expect(el.querySelector('.vsum-overall')!.textContent).toBe('Overall, as its least checked section: Community data, not checked How this is checked');
    expect(lines(el)).toEqual([
      'Identity | From documentation | Acme Box Two manual, p. 4',
      'Voices | Nothing yet',
      'CCs and NRPNs | Community data, not checked | MIDI Guide',
      'Note map | Nothing yet',
      'Programs | Nothing yet',
      'Engine | Checked on hardware | Checked by ear on the unit',
      'Sequencer | Nothing yet',
      'Storage | Nothing yet',
      'Timing | Nothing yet',
    ]);
  });

  test('a section with data but no source makes the device untested', () => {
    const el = verificationSummaryPanel(profile());
    expect(el.querySelector('.vsum-overall .status')!.textContent).toBe('Untested');
    expect(lines(el)[0]).toBe('Identity | No source given | Miditools extension');
  });

  test('a device checked on hardware everywhere it has data is checked on hardware', () => {
    const p = profile({ controls: [], sources: [{ ...IDENTITY_DOC, status: 'hardware' }, ENGINE_HW] });
    expect(verificationSummary(p, ['identity', 'voices', 'controls', 'engine', 'storage']).overall).toBe('hardware');
  });

  test('a section with sources of different strength lists each status, strongest first, and every source once', () => {
    const p = profile({ sources: [IDENTITY_DOC, { about: ['engine'], source: 'Acme Box Two manual, p. 4', status: 'documentation' }, ENGINE_HW] });
    const engine = lines(verificationSummaryPanel(p))[5];
    expect(engine).toBe('Engine | Checked on hardware | From documentation | Acme Box Two manual, p. 4; Checked by ear on the unit');
  });
});

describe('device page order', () => {
  const part = (id: string) => {
    const el = document.createElement('section');
    el.id = `sec-${id}`;
    return el;
  };

  test('summary under the title, then the data sections, Sources and Notes; Test on the device and the SysEx sandbox before Contribute', () => {
    const test: TestHooks = { section: part('test'), play: () => undefined, control: () => undefined, bind: () => undefined };
    const page = devicePage(profile(), { test, sandbox: { section: part('sandbox') }, contribute: part('contribute') });
    const order = [...page.children].map((c) => c.id || c.getAttribute('aria-label') || c.tagName.toLowerCase());
    expect(order).toEqual([
      'header',
      'Verification summary',
      'sec-identity',
      'sec-voices',
      'sec-controls',
      'sec-triggers',
      'sec-programs',
      'sec-engine',
      'sec-sequencer',
      'sec-storage',
      'sec-timing',
      'sec-sources',
      'sec-notes',
      'sec-test',
      'sec-sandbox',
      'sec-contribute',
    ]);
  });

  test('the section nav follows the page', () => {
    expect(SECTION_NAV.map(([, label]) => label)).toEqual([
      'Identity',
      'Voices',
      'CCs and NRPNs',
      'Note map',
      'Programs',
      'Engine',
      'Sequencer',
      'Storage',
      'Timing',
      'Sources',
      'Notes',
      'Test on the device',
      'SysEx sandbox',
      'Contribute',
    ]);
  });
});
