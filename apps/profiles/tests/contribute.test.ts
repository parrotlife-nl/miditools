/** Contribute: MIDI Guide CSV round trip, .mtdevice export, attribution, the missing-facts checklist, upstream TODOs. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { controlsCsvOf, EXTENSIONS_ATTRIBUTION, extensionFromProfile, midiGuideAttribution, parseCsvRecords, PROFILES_VERSION, triggersCsvOf, unzipFiles, validateExtension } from '@miditools/core';
import type { DeviceProfile } from '@miditools/core';
import { resolveAll } from '../../../scripts/profiles';
import { contributionFiles, contributionZip, missingFacts, mtdeviceText, upstreamCorrections } from '../src/contribute';
import { fromBuiltIn, fromFiles, importNeeds, resolveMyDevice } from '../src/mine';

const ROOT = join(__dirname, '../../../profiles');
const PIN = { repository: 'https://github.com/pencilresearch/midi', commit: 'b'.repeat(40), path: 'Acme/Box' };

describe('MIDI Guide CSV round trip (Profiles proposal §12), every pinned CSV', () => {
  const built = resolveAll(ROOT).filter((p) => p.base.midi_guide);
  const files = built.flatMap((p) =>
    (
      [
        ['.csv', controlsCsvOf],
        ['.triggers.csv', triggersCsvOf],
      ] as const
    ).flatMap(([ext, write]) => {
      let text: string;
      try {
        text = readFileSync(join(ROOT, 'midi-guide', `${p.base.midi_guide!.path}${ext}`), 'utf8');
      } catch {
        return [];
      }
      return [{ name: `${p.base.midi_guide!.path}${ext}`, p, text, write }];
    }),
  );

  test('the pinned copy has CSVs to check', () => {
    expect(files.length).toBeGreaterThanOrEqual(13);
  });

  test.each(files.map((f) => [f.name, f] as const))('%s → resolved → CSV gives identical rows and bytes (line endings aside)', (_n, f) => {
    const out = f.write(f.p)!;
    expect(parseCsvRecords(out)).toEqual(parseCsvRecords(f.text).filter((r) => r.some((x) => x !== '')));
    // MIDI Guide keeps some files with CRLF; the writer uses LF.
    expect(out).toBe(f.text.replace(/\r\n/g, '\n'));
  });

  test.each(built.map((p) => [p.id, p] as const))('%s copied to My devices resolves to the same profile', (_id, p) => {
    const mine = resolveMyDevice(fromBuiltIn(p, { key: 'dcopy', now: new Date('2026-12-01T00:00:00Z') }));
    expect(mine).toEqual(p);
  });
});

/** A small hand-made profile: rows from a MIDI Guide pin, an extension with gaps, TODO lines in three places. */
function profile(extra: Partial<DeviceProfile> = {}): DeviceProfile {
  return {
    app: 'miditools',
    kind: 'device-profile',
    schemaVersion: 1,
    id: 'box',
    manufacturer: 'Acme',
    model: 'Box',
    identity: { id: 'box', manufacturer: 'Acme', model: 'Box', sysex_manufacturer_id: [0x41] },
    controls: [{ parameter_name: 'Cutoff', cc_msb: 74, origin: 'midi_guide' }],
    triggers: [],
    voices: { bass: { name: 'Bass', note: null, controls: [] } },
    engine: { device_type: 'synth', polyphony: 1 },
    timing: { hints: ['TODO: menu path for clock in'] },
    storage: { routes: [{ type: 'sysex', items: ['program'], level: 'read', notes: ['TODO: dump recipes'] }] },
    sources: [{ about: ['engine'], source: 'Manual', status: 'documentation' }],
    notes: ['Plain note.', 'TODO(upstream): MIDI Guide has CC 33 where the manual says 0x21.', 'TODO: note range'],
    base: { midi_guide: PIN, overrides: [] },
    layers: { midi_guide: true, extension: true, overrides: 0 },
    attribution: [midiGuideAttribution(PIN), EXTENSIONS_ATTRIBUTION],
    ...extra,
  };
}

describe('exports', () => {
  const now = new Date('2026-12-02T09:30:00Z');

  test('.mtdevice: the envelope with created, valid against core’s schema', () => {
    const ext = extensionFromProfile(profile());
    const text = mtdeviceText(ext, now);
    const parsed = JSON.parse(text);
    expect(Object.keys(parsed).slice(0, 4)).toEqual(['app', 'kind', 'schemaVersion', 'created']);
    expect(parsed).toMatchObject({ app: 'miditools', kind: 'device-extension', schemaVersion: 1, created: '2026-12-02T09:30:00.000Z' });
    expect(validateExtension(parsed)).toBeTruthy();
    expect(parsed.identity).toEqual({ id: 'box', manufacturer: 'Acme', model: 'Box', sysex_manufacturer_id: [65] });
  });

  test('the files of one contribution: CSV parts it has, the extension, the attribution', () => {
    const files = contributionFiles(profile(), extensionFromProfile(profile()), now);
    expect(files.map((f) => f.name)).toEqual(['Acme/Box.csv', 'Acme/Box.mtdevice', 'Acme/Box ATTRIBUTION.txt', 'Acme/Box ATTRIBUTION.json', 'Acme/Box UPSTREAM-TODO.txt']);
    expect(JSON.parse(files[3].data as string)).toEqual(profile().attribution);
    expect(files[4].data).toBe('TODO(upstream): MIDI Guide has CC 33 where the manual says 0x21. (notes)\n');
    expect(files[0].data).toBe('manufacturer,device,section,parameter_name,parameter_description,cc_msb,cc_lsb,cc_min_value,cc_max_value,cc_default_value,nrpn_msb,nrpn_lsb,nrpn_min_value,nrpn_max_value,nrpn_default_value,orientation,notes,usage\nAcme,Box,,Cutoff,,74,,,,,,,,,,,,\n');
    expect(files[2].data).toContain('CC BY-SA 4.0');
    expect(triggersCsvOf(profile())).toBeNull();
    // Nothing credited, no upstream line: neither file.
    expect(contributionFiles(profile({ attribution: [], notes: [] }), extensionFromProfile(profile({ notes: [] })), now).map((f) => f.name)).toEqual(['Acme/Box.csv', 'Acme/Box.mtdevice']);
  });

  test('a bare .mtdevice says its attribution in one notes line; without credit it has none', () => {
    const ext = extensionFromProfile(profile());
    const notes = JSON.parse(mtdeviceText(ext, now, profile().attribution)).notes as string[];
    expect(notes.filter((n) => n.startsWith('Attribution: '))).toEqual([
      `Attribution: [{"work":"MIDI Guide","creator":"Pencil Research and contributors","licence":"CC BY-SA 4.0","licence_url":"https://creativecommons.org/licenses/by-sa/4.0/","source":"https://github.com/pencilresearch/midi/tree/${'b'.repeat(40)}","changes":"CSV rows converted to JSON and combined with Miditools device extensions; rows replaced by overrides are listed in base.overrides.","notice":"LICENSE-midi-guide.txt"},{"work":"Miditools device extensions","creator":"Miditools contributors","licence":"CC BY-SA 4.0","licence_url":"https://creativecommons.org/licenses/by-sa/4.0/","source":"https://github.com/parrotlife-nl/miditools/tree/main/profiles","changes":"Resolved into one file per device."}]`,
    ]);
    expect(JSON.parse(mtdeviceText(ext, now, [])).notes.some((n: string) => n.startsWith('Attribution: '))).toBe(false);
  });

  test('a contribution ZIP imported again keeps its credits, without asking', async () => {
    const copy = fromBuiltIn(profile(), { key: 'dsrc', now: new Date('2026-12-01T00:00:00Z') });
    const p = resolveMyDevice(copy);
    const blob = await contributionZip(contributionFiles(p, copy.extension, now), p.attribution, async () => 'LICENCE TEXT');
    const entries = (await unzipFiles(new Uint8Array(await blob.arrayBuffer()))).map((f) => ({ name: f.name, text: new TextDecoder().decode(f.bytes) }));
    const kept = entries.filter((e) => /\.(csv|mtdevice)$/i.test(e.name) || e.name.endsWith('ATTRIBUTION.json'));
    expect(importNeeds(kept)).toEqual({ records: false, rows: false, extension: false });
    const r = fromFiles(kept, { rows: null, extension: null }, { key: 'dback', now: new Date('2026-12-03T00:00:00Z') });
    if (!('device' in r)) throw new Error(JSON.stringify(r.problems));
    const back = resolveMyDevice(r.device);
    expect(back.attribution).toEqual([
      {
        work: 'MIDI Guide',
        creator: 'Pencil Research and contributors',
        licence: 'CC BY-SA 4.0',
        licence_url: 'https://creativecommons.org/licenses/by-sa/4.0/',
        source: `https://github.com/pencilresearch/midi/tree/${'b'.repeat(40)}`,
        changes: 'CSV rows converted to JSON and combined with Miditools device extensions; rows replaced by overrides are listed in base.overrides.',
        notice: 'LICENSE-midi-guide.txt',
      },
      { work: 'Miditools device extensions', creator: 'Miditools contributors', licence: 'CC BY-SA 4.0', licence_url: 'https://creativecommons.org/licenses/by-sa/4.0/', source: 'https://github.com/parrotlife-nl/miditools/tree/main/profiles', changes: 'Resolved into one file per device.' },
    ]);
    expect(back.base.midi_guide).toEqual(PIN);
    expect(back.controls).toEqual(p.controls);
  });

  test('the ZIP carries MIDI Guide’s licence text, fetched from beside the profiles, once, only when MIDI Guide is credited', async () => {
    const asked: string[] = [];
    const get = async (url: string) => (asked.push(url), 'LICENCE TEXT');
    const names = async (blob: Blob) => (await unzipFiles(new Uint8Array(await blob.arrayBuffer()))).map((f) => f.name);
    const files = contributionFiles(profile(), extensionFromProfile(profile()), now);
    expect(await names(await contributionZip(files, [...profile().attribution, ...profile().attribution], get))).toEqual([...files.map((f) => f.name), 'LICENSE-midi-guide.txt']);
    expect(asked).toEqual([`/data/profiles/${PROFILES_VERSION}/LICENSE-midi-guide.txt`]);
    expect(await names(await contributionZip(files, [EXTENSIONS_ATTRIBUTION], get))).toEqual(files.map((f) => f.name));
    expect(asked).toHaveLength(1);
    await expect(contributionZip(files, profile().attribution, async () => Promise.reject(new Error('offline')))).rejects.toThrow('offline');
  });
});

describe('what is missing', () => {
  test('known upstream corrections are exactly the lines marked TODO(upstream):', () => {
    expect(upstreamCorrections(profile())).toEqual([{ where: 'notes', text: 'TODO(upstream): MIDI Guide has CC 33 where the manual says 0x21.' }]);
    // Words alone never make a line an upstream correction.
    expect(upstreamCorrections(profile({ notes: ['TODO: send the portamento rows upstream', 'MIDI Guide is wrong here'], storage: undefined, timing: undefined }))).toEqual([]);
    expect(upstreamCorrections(profile({ notes: [], storage: undefined, timing: { hints: ['TODO(upstream): clock CC 99 missing'] } }))).toEqual([{ where: 'timing hints', text: 'TODO(upstream): clock CC 99 missing' }]);
  });

  test('the checklist: SysEx identity, engine fields, unsourced sections, each TODO line', () => {
    expect(missingFacts(profile()).map((m) => m.text)).toEqual([
      'Identity: SysEx model id',
      'Identity: Identity Reply pattern',
      'Engine: pitch mode, note range, clock sync, velocity response',
      'No source for: identity, voices, storage, timing',
      'To do (notes): MIDI Guide has CC 33 where the manual says 0x21.',
      'To do (notes): note range',
      'To do (storage route 1): dump recipes',
      'To do (timing hints): menu path for clock in',
    ]);
  });

  test('an empty device misses voices, CCs, engine and sources; the user’s own rows need a source', () => {
    const bare = profile({
      identity: { id: 'box', manufacturer: 'Acme', model: 'Box' },
      voices: {},
      engine: undefined,
      storage: undefined,
      timing: undefined,
      sources: [],
      notes: [],
      triggers: [{ sound_name: 'Kick', note_number_default_value: 36, origin: 'extension' }],
      controls: [],
      base: { midi_guide: null, overrides: [] },
    });
    expect(missingFacts(bare).map((m) => m.id)).toEqual(['identity.sysex_manufacturer_id', 'identity.sysex_model_id', 'identity.identity_reply', 'voices', 'controls', 'engine', 'sources', 'unsourced']);
    expect(missingFacts(bare).find((m) => m.id === 'unsourced')?.text).toBe('No source for: triggers');
  });
});
