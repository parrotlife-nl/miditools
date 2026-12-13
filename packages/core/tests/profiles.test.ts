import { describe, expect, test } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  ProfileError,
  ccName,
  closestVoice,
  ccType,
  drumVoices,
  generalMidi,
  gmNoteOfVoice,
  isVocabularyVoice,
  modePitchClasses,
  noteName,
  noteRange,
  parseChordSymbol,
  parseMidiGuideControls,
  parseMidiGuideTriggers,
  parseNumeral,
  polyphony,
  profileLoader,
  profileOrDefault,
  programName,
  PROFILES_PATH,
  PROFILES_VERSION,
  resolveProfile,
  schemaProblems,
  swingPreset,
  validateExtension,
  validateProfile,
  MIDI_GUIDE_NOTICE,
  validateProfileIndex,
  validateVocabulary,
  vocabulary,
  vocabularyMode,
  voiceForNote,
  voiceNote,
  voiceOfGmNote,
  writeMidiGuideControls,
  writeMidiGuideTriggers,
} from '@miditools/core';
import type { DeviceProfile, ProfileInputs } from '@miditools/core';
import { profileIndex, publishedFiles, resolveAll } from '../../../scripts/profiles';

const ROOT = decodeURIComponent(new URL('../../..', import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, '$1').replace(/\/$/, '');
const PROFILES = join(ROOT, 'profiles');
const read = (p: string) => readFileSync(p, 'utf8');

function files(dir: string, test: (f: string) => boolean): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    return e.isDirectory() ? files(p, test) : test(e.name) ? [p] : [];
  });
}

const all = resolveAll(PROFILES);
const byId = (id: string) => {
  const p = all.find((x) => x.id === id);
  if (!p) throw new Error(`no profile ${id}`);
  return p;
};

describe('profile files validate against their schemas', () => {
  test.each(files(join(PROFILES, 'extensions'), (f) => f.endsWith('.mtdevice')).map((p) => [p.slice(PROFILES.length + 1), p]))('%s', (_, p) => {
    expect(() => validateExtension(JSON.parse(read(p)))).not.toThrow();
  });

  test('General MIDI is a valid resolved profile with 128 programs, the drum map and the standard CCs', () => {
    const gm = generalMidi();
    expect(gm.programs).toHaveLength(128);
    expect(gm.programs!.map((p) => p.program)).toEqual([...Array(128).keys()]);
    expect(gm.triggers.map((t) => t.note_number_default_value)).toEqual([...Array(47).keys()].map((i) => 35 + i));
    expect(gm.triggers.every((t) => t.midi_channel === 10)).toBe(true);
    for (const cc of [1, 7, 10, 11, 64, 121, 123]) expect(gm.controls.some((c) => c.cc_msb === cc)).toBe(true);
  });

  test('a TODO that sends something upstream carries the TODO(upstream) marker', () => {
    for (const p of all) {
      for (const n of p.notes) if (/upstream/i.test(n) && n.startsWith('TODO')) expect(n, p.id).toMatch(/^TODO\(upstream\): /);
    }
  });

  test('every resolved profile is valid, ids are unique and short lower case', () => {
    for (const p of all) expect(schemaProblems(p, 'device-profile.schema.json'), p.id).toEqual([]);
    expect(new Set(all.map((p) => p.id)).size).toBe(all.length);
    for (const p of all) expect(p.id, p.id).toMatch(/^[a-z][a-z0-9]{0,15}$/);
    expect(all.map((p) => p.id)).toContain('gm');
  });

  test('every extension in the repository becomes one resolved profile', () => {
    const extIds = files(join(PROFILES, 'extensions'), (f) => f.endsWith('.mtdevice')).map((p) => JSON.parse(read(p)).identity.id as string);
    expect(new Set(extIds).size).toBe(extIds.length);
    const ids = new Set(all.map((p) => p.id));
    for (const id of extIds) expect(ids.has(id), id).toBe(true);
  });

  test('a vocabulary of another schema version is refused', () => {
    const v = JSON.parse(read(join(PROFILES, 'vocabulary/vocabulary.json')));
    expect(() => validateVocabulary({ ...v, schemaVersion: 1 })).toThrow(/schema version 1; this version of Miditools reads version 2 only/);
  });

  test('the vocabulary is valid', () => {
    expect(() => validateVocabulary(JSON.parse(read(join(PROFILES, 'vocabulary/vocabulary.json'))))).not.toThrow();
  });

  test('another schema version is refused with a clear message', () => {
    const ext = JSON.parse(read(join(PROFILES, 'extensions/Roland/TR-8S.mtdevice')));
    expect(() => validateExtension({ ...ext, schemaVersion: 2 })).toThrow(/schema version 2; this version of Miditools reads version 1 only/);
    expect(() => validateProfile({ ...generalMidi(), schemaVersion: 2 })).toThrow(/device-profile schema version 2/);
    expect(() => validateExtension({ ...ext, app: 'other' })).toThrow(/not a Miditools file/);
    expect(() => validateExtension({ ...ext, kind: 'vocabulary' })).toThrow(/is a vocabulary file/);
  });

  test('schema problems are reported per field', () => {
    const ext = JSON.parse(read(join(PROFILES, 'extensions/Roland/TB-3.mtdevice')));
    ext.identity.id = 'TB-3';
    ext.engine.polyphony = 0;
    ext.surprise = true;
    try {
      validateExtension(ext);
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(ProfileError);
      const problems = (e as ProfileError).problems.map((p) => p.message).join('\n');
      expect(problems).toMatch(/\/identity\/id: "TB-3" does not match/);
      expect(problems).toMatch(/\/engine\/polyphony: below 1/);
      expect(problems).toMatch(/unknown key surprise/);
    }
  });
});

describe('MIDI Guide CSV', () => {
  const csvs = files(join(PROFILES, 'midi-guide'), (f) => f.endsWith('.csv'));
  test.each(csvs.map((p) => [p.slice(PROFILES.length + 1), p]))('round trip of %s gives identical rows', (_, p) => {
    const text = read(p);
    const out = p.endsWith('.triggers.csv') ? writeMidiGuideTriggers(parseMidiGuideTriggers(text)) : writeMidiGuideControls(parseMidiGuideControls(text));
    expect(out).toBe(text.endsWith('\n') ? text : text + '\n');
  });

  test('round trip through the resolved profile', () => {
    const tr8s = byId('tr8s');
    expect(writeMidiGuideControls({ manufacturer: tr8s.manufacturer, device: tr8s.model, rows: tr8s.controls })).toBe(read(join(PROFILES, 'midi-guide/Roland/TR-8S.csv')));
    expect(writeMidiGuideTriggers({ manufacturer: tr8s.manufacturer, device: tr8s.model, rows: tr8s.triggers })).toBe(read(join(PROFILES, 'midi-guide/Roland/TR-8S.triggers.csv')));
  });

  test('quoted fields keep their commas and quotes', () => {
    const csv = 'manufacturer,device,section,parameter_name,parameter_description,cc_msb,cc_lsb,cc_min_value,cc_max_value,cc_default_value,nrpn_msb,nrpn_lsb,nrpn_min_value,nrpn_max_value,nrpn_default_value,orientation,notes,usage\nX,Y,,"A, ""b""",,7,,0,127,,,,,,,0-based,,\n';
    const f = parseMidiGuideControls(csv);
    expect(f.rows[0].parameter_name).toBe('A, "b"');
    expect(writeMidiGuideControls(f)).toBe(csv);
  });

  test('a file with another header is refused', () => {
    expect(() => parseMidiGuideControls('a,b\n1,2\n')).toThrow(/Not a MIDI Guide CC CSV/);
  });
});

describe('resolving', () => {
  const tr8sCsv = read(join(PROFILES, 'midi-guide/Roland/TR-8S.csv'));
  const tr8sTriggers = read(join(PROFILES, 'midi-guide/Roland/TR-8S.triggers.csv'));
  const pin = { repository: 'https://github.com/pencilresearch/midi', commit: '0123456789abcdef0123456789abcdef01234567', path: 'Roland/TR-8S' };
  const tr8sExt = () => JSON.parse(read(join(PROFILES, 'extensions/Roland/TR-8S.mtdevice')));

  test('voices resolve to MIDI Guide notes and controls', () => {
    const p = byId('tr8s');
    expect(p.voices.kick).toEqual({
      name: 'Bass drum',
      note: 36,
      channel: 10,
      controls: [{ name: 'BD Tune', cc: 20 }, { name: 'BD Decay', cc: 23 }, { name: 'BD Level', cc: 24 }, { name: 'BD Ctrl', cc: 96 }],
    });
    expect(p.voices.kick_alt.note).toBe(35);
    expect(p.voices.clap.controls[0]).toEqual({ name: 'HC Tune', cc: 58 });
    expect(p.base.midi_guide).toMatchObject({ repository: 'https://github.com/pencilresearch/midi', path: 'Roland/TR-8S' });
  });

  test('MIDI Guide alone gives a usable profile', () => {
    const p = resolveProfile({ controlsCsv: tr8sCsv, triggersCsv: tr8sTriggers, pin });
    expect(p.base.midi_guide).toEqual(pin);
    expect(p.layers).toEqual({ midi_guide: true, extension: false, overrides: 0 });
    expect(p.id).toBe('tr8s');
    expect(p.voices).toEqual({});
    expect(ccName(p, 20)).toBe('BD Tune');
  });

  test('CSV rows without a pin are refused: a missing pin is never read as the user\'s own rows', () => {
    // The type already demands the pin; these calls are what an untyped caller could still send.
    const noPin = { controlsCsv: tr8sCsv, triggersCsv: tr8sTriggers } as unknown as ProfileInputs;
    expect(() => resolveProfile(noPin)).toThrow(/CSV rows need a pin/);
    expect(() => resolveProfile({ triggersCsv: tr8sTriggers, pin: undefined } as unknown as ProfileInputs)).toThrow(/CSV rows need a pin/);
  });

  test('a voice pointing at a row that is not there fails with the reason', () => {
    const ext = tr8sExt();
    ext.voices.kick.trigger = 'Default note map/Kick';
    ext.voices.snare.controls = ['SD Nope'];
    ext.engine.cc_types['Nope'] = { type: 'switch' };
    expect(() => resolveProfile({ controlsCsv: tr8sCsv, triggersCsv: tr8sTriggers, pin, extension: ext, attribution: [] })).toThrow(
      /trigger "Default note map\/Kick" matches 0[\s\S]*control "SD Nope" matches 0[\s\S]*cc_types: "Nope"/,
    );
  });

  test('an ambiguous name needs its section', () => {
    const xdCsv = read(join(PROFILES, 'midi-guide/KORG/minilogue xd.csv'));
    const ext = JSON.parse(read(join(PROFILES, 'extensions/KORG/minilogue xd.mtdevice')));
    ext.voices.synth.controls = ['Voice mode depth'];
    expect(() => resolveProfile({ controlsCsv: xdCsv, pin: { ...pin, path: 'KORG/minilogue xd' }, extension: ext, attribution: [] })).toThrow(/"Voice mode depth" matches 2/);
    ext.voices.synth.controls = ['VCF/Cutoff'];
    expect(resolveProfile({ controlsCsv: xdCsv, pin: { ...pin, path: 'KORG/minilogue xd' }, extension: ext, attribution: [] }).voices.synth.controls).toEqual([{ name: 'Cutoff', cc: 43 }]);
  });

  test('an override replaces MIDI Guide rows and the extension sections, and records its upstream pull request', () => {
    const override = {
      app: 'miditools',
      kind: 'device-override',
      schemaVersion: 1,
      upstream: 'https://github.com/pencilresearch/midi/pull/1',
      identity: { id: 'tr8s', manufacturer: 'Roland', model: 'TR-8S' },
      controls: [{ parameter_name: 'BD Tune', cc_msb: 21, cc_min_value: 0, cc_max_value: 127, orientation: '0-based' }, { parameter_name: 'New One', cc_msb: 3 }],
      triggers: [{ section: 'Default note map', sound_name: 'Bass drum', midi_channel: 10, note_number_min_value: 24, note_number_max_value: 24, note_number_default_value: 24 }],
      engine: { polyphony: 12 },
    };
    const p = resolveProfile({ controlsCsv: tr8sCsv, triggersCsv: tr8sTriggers, pin, extension: tr8sExt(), overrides: [override], attribution: [] });
    expect(ccName(p, 21)).toBe('BD Tune');
    expect(ccName(p, 3)).toBe('New One');
    expect(p.voices.kick.note).toBe(24);
    expect(p.voices.kick.controls[0]).toEqual({ name: 'BD Tune', cc: 21 });
    expect(p.engine?.polyphony).toBe(12);
    expect(p.engine?.velocity_response).toBe('loudness');
    expect(p.base.overrides).toEqual(['https://github.com/pencilresearch/midi/pull/1']);
  });

  test('an override without upstream, or an extension with rows, is refused', () => {
    const ext = tr8sExt();
    expect(() => validateExtension({ ...ext, kind: 'device-override' })).toThrow(/needs upstream/);
    expect(() => validateExtension({ ...ext, controls: [{ parameter_name: 'X', cc_msb: 1 }] })).toThrow(/belong in MIDI Guide/);
  });

  test('every profile in the repository resolves and every voice id is in the vocabulary', () => {
    for (const p of all) for (const id of Object.keys(p.voices)) expect(isVocabularyVoice(id), `${p.id}:${id}`).toBe(true);
  });

  test('drum voices on the own drum machines play the General MIDI note of their vocabulary id', () => {
    for (const id of ['tr8s', 'tr8']) {
      for (const [vid, v] of drumVoices(byId(id))) if (!vid.endsWith('_alt')) expect(v.note, `${id}:${vid}`).toBe(gmNoteOfVoice(vid));
    }
  });
});

describe('lookups', () => {
  const gm = generalMidi();
  const tr8s = byId('tr8s');
  const tb3 = byId('tb3');
  const xd = byId('xd');

  test('CC names, with the General MIDI fallback', () => {
    expect(ccName(tr8s, 91)).toBe('Reverb Level');
    expect(ccName(tr8s, 7)).toBe('Channel Volume');
    expect(ccName(tr8s, 7, false)).toBeNull();
    expect(ccName(gm, 74)).toBe('Brightness');
    expect(ccName(gm, 3)).toBeNull();
  });

  test('CC types', () => {
    expect(ccType(tr8s, 20)).toEqual({ type: 'offset', centre: 64 });
    expect(ccType(tr8s, 23)).toEqual({ type: 'level' });
    expect(ccType(xd, 50)).toMatchObject({ type: 'choice', positions: { saw: [86, 127] } });
    expect(ccType(gm, 10)).toEqual({ type: 'offset', centre: 64 });
    expect(ccType(gm, 64)).toEqual({ type: 'switch' });
  });

  test('program names', () => {
    expect(programName(gm, 0)).toBe('Acoustic Grand Piano');
    expect(programName(gm, 38)).toBe('Synth Bass 1');
    expect(programName(gm, 127)).toBe('Gunshot');
    expect(programName(tr8s, 0)).toBeNull();
  });

  test('drum voice name and note, both ways', () => {
    expect(voiceNote(tr8s, 'hihat_closed')).toBe(42);
    expect(voiceForNote(tr8s, 42)).toBe('hihat_closed');
    expect(voiceForNote(tr8s, 44)).toBe('hihat_closed_alt');
    expect(noteName(tr8s, 39)).toBe('Hand clap');
    expect(voiceForNote(gm, 36)).toBe('kick');
    expect(noteName(gm, 60)).toBe('Hi Bongo');
    expect(noteName(gm, 20)).toBeNull();
    expect(voiceNote(tb3, 'bass')).toBeNull();
  });

  test('engine: range and polyphony', () => {
    expect(noteRange(tb3)).toEqual([12, 84]);
    expect(polyphony(tb3)).toBe(1);
    expect(polyphony(xd)).toBe(4);
    expect(tb3.engine?.accent_velocity).toBe(100);
    expect(noteRange(tr8s)).toEqual([0, 127]);
    expect(polyphony(byId('virus'))).toBeNull();
  });

  test('General MIDI is the default', () => {
    expect(profileOrDefault(null)).toBe(gm);
    expect(profileOrDefault(tr8s)).toBe(tr8s);
  });
});

describe('published profiles', () => {
  test('one file per profile plus the index, under the repository version', () => {
    const out = publishedFiles(PROFILES);
    expect([...out.keys()].sort()).toEqual([...all.map((p) => `${p.id}.json`), 'index.json', MIDI_GUIDE_NOTICE, 'upstream-todo.json'].sort());
    // CC BY-SA 4.0: creator, licence, link and changes travel with every file built on MIDI Guide.
    expect(out.get(MIDI_GUIDE_NOTICE)).toMatch(/Attribution-ShareAlike 4\.0/);
    for (const p of all) {
      const works = p.attribution.map((a) => a.work);
      if (p.base.midi_guide) expect(p.attribution).toContainEqual(expect.objectContaining({ work: 'MIDI Guide', creator: 'Pencil Research and contributors', licence: 'CC BY-SA 4.0', notice: MIDI_GUIDE_NOTICE }));
      expect(works.length, `${p.id} names its sources`).toBeGreaterThan(0);
    }
    expect(generalMidi().attribution[0].licence).toBe('CC0 1.0');
    expect(PROFILES_PATH).toBe(`/data/profiles/${PROFILES_VERSION}/`);
    expect(PROFILES_VERSION).toBe(JSON.parse(read(join(ROOT, 'package.json'))).version);
    const index = profileIndex(all);
    expect(validateProfileIndex(JSON.parse(out.get('index.json')!))).toEqual(index);
    expect(() => validateProfileIndex({ ...index, schemaVersion: 2 })).toThrow(/schema version 2; this version of Miditools reads version 1 only/);
    expect(() => validateProfileIndex({ ...index, profiles: [{ ...index.profiles[0], todo: -1 }] })).toThrow(ProfileError);
    expect(index.profiles.find((p) => p.id === 'tr8s')).toMatchObject({ device_type: 'drum_machine', known: { notes: true, controls: true, voices: true } });
  });

  test('the loader validates, caches and serves General MIDI without a fetch', async () => {
    const files = publishedFiles(PROFILES);
    const urls: string[] = [];
    const loader = profileLoader({
      fetch: async (url) => {
        urls.push(url);
        const body = files.get(url.slice(PROFILES_PATH.length));
        return { ok: body !== undefined, status: body ? 200 : 404, json: async () => JSON.parse(body ?? 'null') };
      },
    });
    const p: DeviceProfile = await loader.profile('tb3');
    expect(p.engine?.polyphony).toBe(1);
    await loader.profile('tb3');
    expect((await loader.profile('gm')).id).toBe('gm');
    expect(urls).toEqual([`${PROFILES_PATH}tb3.json`]);
    expect((await loader.index()).profiles.length).toBe(all.length);
    await expect(loader.profile('nope')).rejects.toThrow(/HTTP 404/);
    await expect(loader.profile('../x')).rejects.toThrow(/Not a profile id/);
  });

  test('a failed index load is not kept: the next call fetches again', async () => {
    let calls = 0;
    const loader = profileLoader({
      fetch: async () => {
        calls++;
        if (calls === 1) return { ok: false, status: 503, json: async () => null };
        return { ok: true, status: 200, json: async () => profileIndex(all) };
      },
    });
    await expect(loader.index()).rejects.toThrow(/HTTP 503/);
    expect((await loader.index()).profiles.length).toBe(all.length);
    expect(calls).toBe(2);
    // a good index is cached
    await loader.index();
    expect(calls).toBe(2);
  });
});

describe('vocabulary', () => {
  const v = vocabulary();

  test('modes with intervals and MusicXML names', () => {
    expect(vocabularyMode('dorian')?.intervals).toEqual([0, 2, 3, 5, 7, 9, 10]);
    expect(vocabularyMode('harmonic_minor')?.musicxml).toBe('minor');
    expect(vocabularyMode('minor')?.intervals).toEqual(vocabularyMode('aeolian')?.intervals);
    expect(modePitchClasses('dorian', 2)).toEqual([2, 4, 5, 7, 9, 11, 0]);
    for (const [id, m] of Object.entries(v.modes)) if (m.same_as) expect(vocabularyMode(m.same_as)?.intervals, id).toEqual(m.intervals);
  });

  test('numerals in the fixture convention', () => {
    expect(parseNumeral('bVII')).toEqual({ accidental: -1, degree: 7, upper: true, suffixes: [] });
    expect(parseNumeral('i7')).toMatchObject({ degree: 1, upper: false, suffixes: ['7'] });
    expect(parseNumeral('viio7')?.suffixes).toEqual(['o7']);
    expect(parseNumeral('vii7b5')?.suffixes).toEqual(['7', 'b5']);
    expect(parseNumeral('V/V')).toMatchObject({ degree: 5, of: { degree: 5 } });
    expect(parseNumeral('Im7')).toBeNull();
    expect(parseNumeral('VIII')).toBeNull();
  });

  test('chord suffixes and symbols', () => {
    expect(parseChordSymbol('Am7')).toEqual({ root: 'A', kind: 'm7' });
    expect(parseChordSymbol('C/E')).toEqual({ root: 'C', kind: 'maj', bass: 'E' });
    expect(parseChordSymbol('Bm7b5')).toEqual({ root: 'B', kind: 'm7b5' });
    expect(parseChordSymbol('Cxyz')).toBeNull();
  });

  test('swing presets match within the tolerance', () => {
    expect(swingPreset(50)?.id).toBe('straight');
    expect(swingPreset(57.5)?.id).toBe('medium');
    expect(swingPreset(66)?.id).toBe('triplet');
    expect(swingPreset(64.5)).toBeNull();
    // Core spec §4.5: delay 0.16 ≈ 58%.
    expect(swingPreset(((1 + 0.16) / 2) * 100)?.id).toBe('medium');
  });

  test('drum voice ids with their General MIDI notes', () => {
    expect(gmNoteOfVoice('kick')).toBe(36);
    expect(gmNoteOfVoice('kick_alt')).toBe(36);
    expect(gmNoteOfVoice('bass')).toBeNull();
    expect(voiceOfGmNote(42)).toBe('hihat_closed');
    const gm = generalMidi();
    for (const [id, d] of Object.entries(v.voices.drums)) expect(gm.voices[id]?.note, id).toBe(d.gm_note);
  });
});

describe('the vocabulary covers every fixture', () => {
  const expected = files(join(ROOT, 'tests/fixtures'), (f) => f.endsWith('.expected.json'));
  const used = { modes: new Set<string>(), voices: new Set<string>(), numerals: new Set<string>(), chords: new Set<string>(), devices: new Set<string>() };
  const pairs = new Set<string>();
  const voiceKey = (k: string) => {
    const parts = k.split(':');
    if (parts.length < 2) return;
    const [device, id] = parts.slice(-2);
    used.devices.add(device);
    used.voices.add(id);
    pairs.add(`${device}:${id}`);
  };
  const VOICE_MAPS = new Set(['voices', 'ghosts', 'accents', 'swing_grid', 'applied_ms']);
  function walk(o: unknown, parent: string): void {
    if (Array.isArray(o)) {
      if (parent === 'voices') for (const x of o) if (typeof x === 'string') voiceKey(x);
      o.forEach((x) => walk(x, parent));
      return;
    }
    if (!o || typeof o !== 'object') return;
    for (const [k, val] of Object.entries(o)) {
      if (VOICE_MAPS.has(parent)) voiceKey(k);
      if ((parent === 'key' || parent === 'key_intent') && k === 'mode') used.modes.add(val as string);
      if (parent === 'chords' && k === 'numeral') used.numerals.add(val as string);
      if (parent === 'chords' && k === 'symbol') used.chords.add(val as string);
      walk(val, parent === 'chords' && typeof val === 'object' ? 'chords' : k);
    }
  }
  for (const f of expected) walk(JSON.parse(read(f)).expect, '');

  test('the scan found what the fixtures use', () => {
    expect(used.modes.size).toBeGreaterThan(3);
    expect(used.voices).toContain('hihat_closed');
    expect(used.numerals).toContain('bVII');
  });

  test('every mode', () => {
    for (const m of used.modes) expect(vocabularyMode(m), m).toBeDefined();
  });

  test('every voice id', () => {
    for (const id of used.voices) expect(isVocabularyVoice(id), id).toBe(true);
  });

  test('every numeral', () => {
    for (const n of used.numerals) expect(parseNumeral(n), n).not.toBeNull();
  });

  test('every chord symbol', () => {
    for (const c of used.chords) expect(parseChordSymbol(c), c).not.toBeNull();
  });

  test('every device prefix is a profile id with that voice', () => {
    for (const pair of pairs) {
      const [d, id] = pair.split(':');
      expect(all.find((p) => p.id === d)?.voices[id], pair).toBeDefined();
    }
  });
});

describe('closestVoice', () => {
  const gm = generalMidi();
  const without = (...ids: string[]) => ({ ...gm, voices: Object.fromEntries(Object.entries(gm.voices).filter(([id]) => !ids.includes(id))) });

  test('a voice the device has is itself', () => {
    expect(closestVoice(gm, 'snare_electric')).toBe('snare_electric');
    expect(closestVoice(gm, 'hihat_closed')).toBe('hihat_closed');
  });

  test('closed hi-hat: pedal first, then open', () => {
    expect(closestVoice(without('hihat_closed'), 'hihat_closed')).toBe('hihat_pedal');
    expect(closestVoice(without('hihat_closed', 'hihat_pedal'), 'hihat_closed')).toBe('hihat_open');
    expect(closestVoice(without('hihat_closed', 'hihat_pedal', 'hihat_open'), 'hihat_closed')).toBeNull();
  });

  test('clap and the other snare sounds fall back to the snare', () => {
    const small = without('clap', 'snare_electric', 'rimshot');
    expect(closestVoice(small, 'clap')).toBe('snare');
    expect(closestVoice(small, 'snare_electric')).toBe('snare');
    expect(closestVoice(small, 'rimshot')).toBe('snare');
  });

  test('toms try their neighbours in order', () => {
    expect(closestVoice(without('tom_hi'), 'tom_hi')).toBe('tom_mid');
    expect(closestVoice(without('tom_hi', 'tom_mid'), 'tom_hi')).toBe('tom_low');
    expect(closestVoice(without('tom_low'), 'tom_low')).toBe('tom_floor');
    expect(closestVoice(without('tom_low', 'tom_floor'), 'tom_low')).toBe('tom_mid');
  });

  test('one hop only: a stand-in\'s own stand-ins are never tried', () => {
    // clave → rimshot; rimshot → snare must not carry a clave onto the snare.
    expect(closestVoice(without('clave', 'rimshot'), 'clave')).toBeNull();
    expect(closestVoice(without('conga_low', 'tom_low'), 'conga_low')).toBeNull();
  });

  test('an _alt voice falls back to its primary voice; unknown or unmatched gives null', () => {
    expect(closestVoice(gm, 'kick_alt')).toBe('kick');
    expect(closestVoice(without('kick'), 'kick')).toBeNull();
    expect(closestVoice(gm, 'no_such_voice')).toBeNull();
  });

  test('every stand-in names another drum voice of the same family', () => {
    // Written out by hand: the role each voice plays in a part. A stand-in keeps that role.
    const FAMILY: Record<string, string> = {
      kick: 'kick',
      snare: 'snare', snare_electric: 'snare', rimshot: 'snare', clap: 'snare', clave: 'snare', cowbell: 'snare',
      tom_floor: 'tom', tom_low: 'tom', tom_mid: 'tom', tom_hi: 'tom', conga_hi: 'tom', conga_low: 'tom',
      hihat_closed: 'hihat', hihat_pedal: 'hihat', hihat_open: 'hihat', tambourine: 'hihat', maracas: 'hihat',
      crash: 'cymbal', ride: 'cymbal', ride_bell: 'cymbal', china: 'cymbal', splash: 'cymbal',
    };
    const drums = vocabulary().voices.drums;
    for (const [id, d] of Object.entries(drums)) {
      for (const to of d.fallback ?? []) {
        expect(to, id).not.toBe(id);
        expect(drums[to], `${to} from ${id}`).toBeDefined();
        expect(FAMILY[to], `${id} → ${to}`).toBeDefined();
        expect(FAMILY[to], `${id} → ${to}`).toBe(FAMILY[id]);
      }
    }
  });

  test('the stand-ins are the decided table (Toolbox #11)', () => {
    const table = Object.fromEntries(Object.entries(vocabulary().voices.drums).flatMap(([id, d]) => (d.fallback ? [[id, d.fallback]] : [])));
    expect(table).toEqual({
      snare_electric: ['snare'], rimshot: ['snare'], clap: ['snare'],
      tom_floor: ['tom_low', 'tom_mid'], tom_low: ['tom_floor', 'tom_mid'], tom_mid: ['tom_low', 'tom_hi'], tom_hi: ['tom_mid', 'tom_low'],
      hihat_closed: ['hihat_pedal', 'hihat_open'], hihat_pedal: ['hihat_closed'],
      china: ['crash'], splash: ['crash'], ride_bell: ['ride', 'crash'], ride: ['crash'], crash: ['ride'],
      tambourine: ['hihat_open'], maracas: ['hihat_closed'],
      conga_hi: ['tom_hi'], conga_low: ['tom_low'], clave: ['rimshot'], cowbell: ['rimshot'],
    });
  });
});

describe('numerals per chord kind', () => {
  test('every suffix is built from the vocabulary numeral suffixes; minor and diminished kinds are lower case', () => {
    const v = vocabulary();
    const known = Object.keys(v.numerals.suffixes).sort((a, b) => b.length - a.length);
    const composed = (s: string): boolean => s === '' || known.some((k) => s.startsWith(k) && composed(s.slice(k.length)));
    for (const [kind, c] of Object.entries(v.chords)) {
      expect(composed(c.numeral.suffix), kind).toBe(true);
      // A minor third and no major third makes a lower-case numeral (vocabulary numerals.case).
      expect(c.numeral.case, kind).toBe(c.intervals.includes(3) && !c.intervals.includes(4) ? 'lower' : 'upper');
    }
    // Written out by hand: the numeral each kind takes, as Analyzer printed them (vii7b5, viio7, V7, IVmaj7).
    const expected: Record<string, { case: 'upper' | 'lower'; suffix: string }> = {
      maj: { case: 'upper', suffix: '' },
      min: { case: 'lower', suffix: '' },
      dim: { case: 'lower', suffix: 'o' },
      aug: { case: 'upper', suffix: '+' },
      sus2: { case: 'upper', suffix: 'sus2' },
      sus4: { case: 'upper', suffix: 'sus4' },
      '6': { case: 'upper', suffix: '6' },
      m6: { case: 'lower', suffix: '6' },
      '7': { case: 'upper', suffix: '7' },
      maj7: { case: 'upper', suffix: 'maj7' },
      m7: { case: 'lower', suffix: '7' },
      m7b5: { case: 'lower', suffix: '7b5' },
      dim7: { case: 'lower', suffix: 'o7' },
      add9: { case: 'upper', suffix: 'add9' },
      '9': { case: 'upper', suffix: '9' },
    };
    expect(Object.fromEntries(Object.entries(v.chords).map(([k, c]) => [k, c.numeral]))).toEqual(expected);
  });
});
