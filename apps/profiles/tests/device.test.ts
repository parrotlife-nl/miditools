// @vitest-environment jsdom
/** The device page's verification summary, provenance line, section order and missing-section text, rendered from small hand-made profiles. */
import { describe, expect, test } from 'vitest';
import { EXTENSIONS_ATTRIBUTION } from '@miditools/core';
import type { DeviceProfile, VerificationStatus } from '@miditools/core';
import { devicePage, listStatusChip, midiGuideFileUrl, provenanceLine, SECTION_NAV, STATUS_LEGEND, verificationSummaryPanel } from '../src/device';
import { overallStatus, profileStatuses, verificationSummary } from '../src/provenance';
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

  test('a source covering one fact is listed with its own scope, its detail in brackets, next to the section status', () => {
    const el = provenanceLine(profile(), 'engine');
    expect(statuses(el)).toEqual(['Checked on hardware']);
    const items = [...el.querySelectorAll('.srcs li')].map((li) => li.textContent);
    expect(items).toEqual(['Engine: CC types (VCO 1 wave positions) — Checked by ear on the unit Checked on hardware']);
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

  test('the Sources table names sections as the page does; a source naming a repository file links to it on GitHub', () => {
    const page = devicePage(
      profile({
        sources: [
          { about: ['controls', 'engine.polyphony'], source: 'MIDI Guide (profiles/midi-guide/source.json)', status: 'community' },
          { about: ['identity.sysex_model_id'], source: 'Acme Box Two manual, p. 4', status: 'documentation' },
        ],
      }),
    );
    const rows = [...page.querySelectorAll('#sec-sources table tbody tr')].map((tr) => [...tr.querySelectorAll('td')].map((td) => td.textContent));
    expect(rows).toEqual([
      ['CCs and NRPNs; Engine: polyphony', 'MIDI Guide', 'Community data, not checked'],
      ['Identity: SysEx model id', 'Acme Box Two manual, p. 4', 'From documentation'],
    ]);
    const URL = 'https://github.com/parrotlife-nl/miditools/blob/main/profiles/midi-guide/source.json';
    const link = (a: Element | null) => a && [a.tagName, a.textContent, a.getAttribute('href'), a.getAttribute('rel'), a.getAttribute('aria-label'), a.getAttribute('title')];
    const cells = [...page.querySelectorAll('#sec-sources table tbody tr td:nth-child(2)')];
    expect(link(cells[0].querySelector('a'))).toEqual(['A', 'MIDI Guide', URL, 'noopener', 'MIDI Guide, file profiles/midi-guide/source.json', 'profiles/midi-guide/source.json']);
    // A source naming no repository file is plain text.
    expect(cells[1].querySelector('a')).toBeNull();
    // The line under a section heading and the summary link the same way.
    expect(page.querySelector('#sec-engine .srcs li')!.textContent).toBe('CCs and NRPNs; Engine: polyphony — MIDI Guide Community data, not checked');
    expect(link(page.querySelector('#sec-engine .srcs a'))).toEqual(['A', 'MIDI Guide', URL, 'noopener', 'MIDI Guide, file profiles/midi-guide/source.json', 'profiles/midi-guide/source.json']);
    expect(link(page.querySelector('.vsum li[data-section="engine"] .vsum-src a'))).toEqual(['A', 'MIDI Guide', URL, 'noopener', 'MIDI Guide, file profiles/midi-guide/source.json', 'profiles/midi-guide/source.json']);
  });

  test('the Sources table’s About shows a source’s detail in brackets, as the line under a section heading does', () => {
    const page = devicePage(profile({ sources: [{ about: ['engine.cc_types'], detail: 'VCO 1 wave positions', source: 'Checked by ear on the unit', status: 'hardware' }] }));
    expect(page.querySelector('#sec-sources table tbody tr td')!.textContent).toBe('Engine: CC types (VCO 1 wave positions)');
  });

  test('the MIDI Guide link points at the device CSV at the pinned commit', () => {
    expect(midiGuideFileUrl(PIN)).toBe('https://github.com/pencilresearch/midi/blob/abc1234def/Acme/Box%20Two.csv');
  });
});

describe('overall status', () => {
  test.each([
    [[], null],
    [['untested'], null],
    [['hardware'], 'hardware'],
    [['hardware', 'untested'], 'hardware'],
    [['hardware', 'documentation'], 'documentation'],
    [['community', 'hardware'], 'community'],
    [['documentation', 'community', 'untested'], 'community'],
    [['hardware', 'documentation', 'community', 'untested'], 'community'],
  ] as [VerificationStatus[], VerificationStatus | null][])('%j → %s', (statuses, expected) => {
    expect(overallStatus(statuses)).toBe(expected);
  });

  test('the profile feeds it as the index does: its sources, plus community for MIDI Guide rows', () => {
    expect(profileStatuses(profile())).toEqual(['hardware', 'community']);
    expect(profileStatuses(profile({ base: { midi_guide: null, overrides: [] } }))).toEqual(['hardware']);
  });
});

describe('verification summary', () => {
  const IDENTITY_DOC = { about: ['identity.sysex_model_id'], source: 'Acme Box Two manual, p. 4', status: 'documentation' as const };
  const ENGINE_HW = { about: ['engine.cc_types'], detail: 'VCO 1 wave positions', source: 'Checked by ear on the unit', status: 'hardware' as const };
  const STORAGE_UNTESTED = { about: ['storage'], source: 'A forum post', status: 'untested' as const };
  const NO_GUIDE = { midi_guide: null, overrides: [] };

  /** Each line as the page reads it: section, statuses, sources. */
  const lines = (el: HTMLElement) => [...el.querySelectorAll('.vsum-list li')].map((li) => [...li.children].map((c) => c.textContent).join(' | '));
  const overall = (el: HTMLElement) => el.querySelector('.vsum-overall')!.textContent;

  test('overall is the least checked source; MIDI Guide rows make it community data', () => {
    const p = profile({ sources: [IDENTITY_DOC, ENGINE_HW] });
    expect(verificationSummary(p, ['identity', 'controls', 'engine', 'timing']).overall).toBe('community');
    const el = verificationSummaryPanel(p);
    expect(overall(el)).toBe('Overall: Community data, not checked · How this is checked');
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

  test('a summary line shows each source once by its text and file; the same text naming another file is shown again', () => {
    const p = profile({
      sources: [
        { about: ['engine.polyphony'], source: 'MIDI Guide (profiles/midi-guide/source.json)', status: 'documentation' },
        { about: ['engine.note_range'], source: 'MIDI Guide (profiles/midi-guide/source.json)', status: 'documentation' },
        // Written differently, shown the same: one entry.
        { about: ['engine.device_type'], source: 'MIDI Guide  (profiles/midi-guide/source.json)', status: 'documentation' },
        { about: ['engine.clock_sync'], source: 'MIDI Guide (profiles/midi-guide/other.json)', status: 'documentation' },
        { about: ['engine.cc_types'], source: 'Checked by ear on the unit', status: 'hardware' },
      ],
    });
    const src = [...verificationSummaryPanel(p).querySelectorAll('li[data-section="engine"] .vsum-src .src')].map((s) => [s.textContent, s.getAttribute('href')]);
    expect(src).toEqual([
      ['MIDI Guide', 'https://github.com/parrotlife-nl/miditools/blob/main/profiles/midi-guide/source.json'],
      ['MIDI Guide', 'https://github.com/parrotlife-nl/miditools/blob/main/profiles/midi-guide/other.json'],
      ['Checked by ear on the unit', null],
    ]);
  });

  test('untested sources and sections without a source keep their own chips but do not set the overall status', () => {
    const p = profile({ base: NO_GUIDE, controls: [], storage: { routes: [] }, sources: [ENGINE_HW, STORAGE_UNTESTED] });
    const el = verificationSummaryPanel(p);
    expect(overall(el)).toBe('Overall: Checked on hardware · How this is checked');
    const l = lines(el);
    expect(l[0]).toBe('Identity | No source given | Miditools extension');
    expect(l[7]).toBe('Storage | Untested | A forum post');
  });

  test('a device with only untested sources has no overall status: it says no source is given', () => {
    const p = profile({ base: NO_GUIDE, controls: [], engine: undefined, storage: { routes: [] }, sources: [STORAGE_UNTESTED] });
    expect(verificationSummary(p, ['identity', 'storage']).overall).toBeNull();
    expect(overall(verificationSummaryPanel(p))).toBe('Overall: No source given · How this is checked');
  });

  test('a section with sources of different strength lists each status, strongest first, and every source once', () => {
    const p = profile({ sources: [IDENTITY_DOC, { about: ['engine'], source: 'Acme Box Two manual, p. 4', status: 'documentation' }, ENGINE_HW] });
    const engine = lines(verificationSummaryPanel(p))[5];
    expect(engine).toBe('Engine | Checked on hardware | From documentation | Acme Box Two manual, p. 4; Checked by ear on the unit');
  });

  test('a My device: its own data is untested where no source speaks, MIDI Guide rows are community', () => {
    const p = profile({
      sources: [{ about: ['engine'], source: 'My ears', status: 'hardware' }],
      base: { midi_guide: PIN, overrides: [] },
      attribution: [],
    });
    const el = verificationSummaryPanel(p, true);
    expect(overall(el)).toBe('Overall: Community data, not checked · How this is checked');
    expect(lines(el)).toEqual([
      'Identity | Untested | My device',
      'Voices | Nothing yet',
      'CCs and NRPNs | Community data, not checked | My device',
      'Note map | Nothing yet',
      'Programs | Nothing yet',
      'Engine | Checked on hardware | My ears',
      'Sequencer | Nothing yet',
      'Storage | Nothing yet',
      'Timing | Nothing yet',
    ]);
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

describe('the list: one status chip per device and its legend', () => {
  // Hand-made index entries; only `verification` matters to the chip.
  const chip = (verification?: VerificationStatus[]) => {
    const el = listStatusChip(verification ? { verification } : {});
    return [el.textContent, el.dataset.status, el.classList.contains('chip')];
  };

  test('each status alone gives its own chip', () => {
    expect(chip(['hardware'])).toEqual(['Checked on hardware', 'hardware', false]);
    expect(chip(['documentation'])).toEqual(['From documentation', 'documentation', false]);
    expect(chip(['community'])).toEqual(['Community data, not checked', 'community', true]);
  });

  test('untested only, or no status at all, gives No source given', () => {
    expect(chip(['untested'])).toEqual(['No source given', 'none', true]);
    expect(chip([])).toEqual(['No source given', 'none', true]);
    expect(chip()).toEqual(['No source given', 'none', true]);
  });

  test('a MIDI Guide device with documented and hardware-checked extension facts is community data', () => {
    expect(chip(['hardware', 'documentation', 'community', 'untested'])).toEqual(['Community data, not checked', 'community', true]);
    expect(chip(['hardware', 'documentation', 'untested'])).toEqual(['From documentation', 'documentation', false]);
  });

  test('the list chip and the device page summary say the same for the same profile', () => {
    const NO_GUIDE = { midi_guide: null, overrides: [] };
    const HW = { about: ['engine'], source: 'Checked on the unit', status: 'hardware' as const };
    const DOC = { about: ['identity'], source: 'Acme Box Two manual, p. 4', status: 'documentation' as const };
    const UNTESTED = { about: ['storage'], source: 'A forum post', status: 'untested' as const };
    const cases: [string, DeviceProfile, string][] = [
      ['MIDI Guide rows and a hardware source', profile({ sources: [HW] }), 'Community data, not checked'],
      ['untested sources only', profile({ base: NO_GUIDE, controls: [], sources: [UNTESTED] }), 'No source given'],
      ['hardware and documentation, no MIDI Guide', profile({ base: NO_GUIDE, controls: [], sources: [HW, DOC, UNTESTED] }), 'From documentation'],
      ['hardware only, no MIDI Guide', profile({ base: NO_GUIDE, controls: [], sources: [HW] }), 'Checked on hardware'],
    ];
    for (const [name, p, expected] of cases) {
      const page = verificationSummaryPanel(p).querySelector('.vsum-overall .status')!.textContent;
      const list = listStatusChip({ verification: profileStatuses(p) }).textContent;
      expect([name, page, list]).toEqual([name, expected, expected]);
    }
  });

  test('the legend says what the checked statuses mean', () => {
    expect(STATUS_LEGEND).toBe('Checked on hardware: someone played it on the device. From documentation: taken from the maker’s manual. Community data: from MIDI Guide, not checked yet.');
  });
});
