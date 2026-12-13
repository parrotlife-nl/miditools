import { describe, expect, test } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ProfileError, generalMidi, sourcePathProblems, validateExtension, validateProfile, type ProfileProblem } from '@miditools/core';

const ROOT = decodeURIComponent(new URL('../../..', import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, '$1').replace(/\/$/, '');
const PROFILES = join(ROOT, 'profiles');

const extension = (sources: unknown[]) => ({
  app: 'miditools',
  kind: 'device-extension',
  schemaVersion: 1,
  identity: { id: 'test', manufacturer: 'Test', model: 'Test' },
  sources,
});

const problemsOf = (fn: () => unknown): ProfileProblem[] => {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(ProfileError);
    return (e as ProfileError).problems;
  }
  return [];
};

describe('sourcePathProblems', () => {
  test.each([
    ['top-level section', 'timing'],
    ['top-level row list', 'controls'],
    ['nested property', 'engine.polyphony'],
    ['property behind a $ref into the extension schema', 'identity.sysex_manufacturer_id'],
    ['map key under voices', 'voices.kick'],
    ['property of a voice', 'voices.kick.note'],
    ['map key under engine.cc_types', 'engine.cc_types.VCO 1 wave'],
    ['property of a cc type', 'engine.cc_types.Cutoff.positions'],
    ['array item property', 'storage.routes.level'],
    ['storage recipe map key with its item type', 'storage.routes.sysex_storage_recipes.sound'],
    ['property inside a storage recipe', 'storage.routes.sysex_storage_recipes.sound.checksum.from'],
    ['array item property of a list of objects', 'programs.name'],
    ['property behind anyOf', 'base.midi_guide.commit'],
  ])('%s: %s is valid', (_, path) => {
    expect(sourcePathProblems(path)).toEqual([]);
  });

  test.each([
    ['unknown section', 'velocity_response', /a profile has no section velocity_response/],
    ['unknown nested property', 'engine.polyfony', /engine has no property or key polyfony/],
    ['past a leaf', 'engine.polyphony.max', /engine\.polyphony has no property or key max/],
    ['key outside the map key rule', 'voices.Kick', /voices has no property or key Kick/],
    ['item type that does not exist', 'storage.routes.sysex_storage_recipes.patch', /storage\.routes\.sysex_storage_recipes has no property or key patch/],
    ['extension-only voice property', 'voices.kick.trigger', /voices\.kick has no property or key trigger/],
    ['empty segment', 'engine..polyphony', /empty segment/],
  ])('%s: %s is refused', (_, path, message) => {
    const problems = sourcePathProblems(path);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(message);
  });
});

describe('sources in files', () => {
  test('an extension with valid paths and a detail is accepted', () => {
    expect(() => validateExtension(extension([{ about: ['engine.polyphony', 'timing'], detail: 'p. 3', source: 'Manual', status: 'documentation' }]))).not.toThrow();
  });

  test('an unknown path is refused with the source it sits in', () => {
    const problems = problemsOf(() => validateExtension(extension([
      { about: ['timing'], source: 'Manual', status: 'documentation' },
      { about: ['engine', 'engine.polyfony'], source: 'Manual', status: 'documentation' },
    ])));
    expect(problems).toEqual([{ path: 'sources[1].about', message: 'sources[1].about: "engine.polyfony": engine has no property or key polyfony' }]);
  });

  test('an about given as free text is refused', () => {
    const problems = problemsOf(() => validateExtension(extension([{ about: 'voices (notes)', source: 'Forum', status: 'untested' }])));
    expect(problems).toEqual([{ path: 'sources[0].about', message: '/sources[0]/about: expected array, got string' }]);
  });

  test('an empty about and a path that is not dotted are refused by the schema', () => {
    expect(problemsOf(() => validateExtension(extension([{ about: [], source: 'x', status: 'untested' }]))).map((p) => p.message).join('\n')).toMatch(/fewer than 1 items/);
    expect(problemsOf(() => validateExtension(extension([{ about: ['engine, timing'], source: 'x', status: 'untested' }]))).map((p) => p.message).join('\n')).toMatch(/does not match/);
  });

  test('a resolved profile with an unknown path is refused', () => {
    const gm = generalMidi();
    const problems = problemsOf(() => validateProfile({ ...gm, sources: [{ about: ['drum_map'], source: 'x', status: 'documentation' }] }));
    expect(problems).toEqual([{ path: 'sources[0].about', message: 'sources[0].about: "drum_map": a profile has no section drum_map' }]);
  });

  test('every repository extension, override and General MIDI has only valid paths', () => {
    const files = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : e.name.endsWith('.mtdevice') ? [join(dir, e.name)] : []));
    const all = [...files(join(PROFILES, 'extensions')), ...files(join(PROFILES, 'overrides'))];
    expect(all.length).toBeGreaterThan(0);
    for (const f of all) {
      const ext = validateExtension(JSON.parse(readFileSync(f, 'utf8')));
      for (const s of ext.sources ?? []) for (const p of s.about) expect(sourcePathProblems(p), `${f}: ${p}`).toEqual([]);
    }
    for (const s of generalMidi().sources) for (const p of s.about) expect(sourcePathProblems(p), p).toEqual([]);
  });
});
