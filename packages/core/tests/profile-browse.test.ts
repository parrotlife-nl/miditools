import { describe, expect, test } from 'vitest';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findByIdentity, generalMidi, identityReply, IDENTITY_REQUEST, matchIdentity, ProfileError, searchProfiles, validateExtension, validateProfileIndex } from '@miditools/core';
import type { DeviceProfile, ProfileIndexEntry } from '@miditools/core';
import { profileIndex, resolveAll } from '../../../scripts/profiles';

const ROOT = decodeURIComponent(new URL('../../..', import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, '$1').replace(/\/$/, '');
const PROFILES = join(ROOT, 'profiles');
const all = resolveAll(PROFILES);
const index = profileIndex(all);

describe('matchIdentity', () => {
  // Roland's id is 41; the bytes after it are made up for the test, not any device's.
  const reply = [0xf0, 0x7e, 0x10, 0x06, 0x02, 0x41, 0x5a, 0x03, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0xf7];

  test('exact bytes, in either case', () => {
    expect(matchIdentity(reply, 'F0 7E 10 06 02 41 5A 03 00 00 00 01 00 00 F7')).toBe(true);
    expect(matchIdentity(Uint8Array.from(reply), 'f0 7e 10 06 02 41 5a 03 00 00 00 01 00 00 f7')).toBe(true);
  });

  test('xx matches one byte, .. any run including none', () => {
    expect(matchIdentity(reply, 'F0 7E xx 06 02 41 5A 03 00 00 xx xx xx xx F7')).toBe(true);
    expect(matchIdentity(reply, 'F0 7E xx 06 02 41 5A 03 .. F7')).toBe(true);
    expect(matchIdentity(reply, 'F0 .. 41 .. F7')).toBe(true);
    expect(matchIdentity(reply, 'F0 7E 10 06 02 41 5A 03 00 00 00 01 00 00 .. F7')).toBe(true);
    expect(matchIdentity(reply, 'F0 7E xx 06 02 41 5A 04 .. F7')).toBe(false);
  });

  test('a reply of another length does not match', () => {
    expect(matchIdentity(reply.slice(0, -2).concat(0xf7), 'F0 7E xx 06 02 41 5A 03 00 00 xx xx xx xx F7')).toBe(false);
    expect(matchIdentity([...reply.slice(0, -1), 0x00, 0xf7], 'F0 7E xx 06 02 41 5A 03 00 00 xx xx xx xx F7')).toBe(false);
  });

  test('another manufacturer does not match', () => {
    const korg = [...reply];
    korg[5] = 0x42;
    expect(matchIdentity(korg, 'F0 7E xx 06 02 41 .. F7')).toBe(false);
  });

  test('a malformed pattern throws', () => {
    expect(() => matchIdentity(reply, 'F0 7E zz F7')).toThrow(ProfileError);
  });

  test('round trip with the simulated SysEx device', () => {
    const id = { manufacturer: [0x7d], family: 1, model: 1, version: [0, 1, 0, 0] };
    const answer = identityReply(0x10, id);
    expect(matchIdentity(answer, 'F0 7E xx 06 02 7D 01 00 01 00 .. F7')).toBe(true);
    expect(matchIdentity(answer, 'F0 7E xx 06 02 7D 01 00 02 00 .. F7')).toBe(false);
    expect(matchIdentity(IDENTITY_REQUEST, 'F0 7E xx 06 02 7D .. F7')).toBe(false);
    const sim: DeviceProfile = { ...generalMidi(), id: 'sim', identity: { id: 'sim', manufacturer: 'Sim', model: 'Sim', identity_reply: 'F0 7E xx 06 02 7D 01 00 01 00 .. F7' } };
    expect(findByIdentity([generalMidi(), ...all, sim], answer)?.id).toBe('sim');
    expect(findByIdentity(all, answer)).toBeNull();
  });
});

describe('index verification status', () => {
  const entry = (id: string) => index.profiles.find((p) => p.id === id)!;

  test('derived from the sources, strongest first, and valid against the schema', () => {
    expect(validateProfileIndex(JSON.parse(JSON.stringify(index)))).toEqual(index);
    expect(index.profiles.length).toBe(all.length);
    expect(entry('tr8s').verification).toEqual(['hardware', 'documentation', 'community', 'untested']);
    expect(entry('virus').verification).toEqual(['documentation', 'community', 'untested']);
    expect(entry('gm').verification).toEqual(['documentation']);
  });

  test('MIDI Guide rows without a source line count as community', () => {
    const bare = { ...all.find((p) => p.id === 'tb3')!, sources: [] };
    expect(profileIndex([bare]).profiles[0].verification).toEqual(['community']);
    const none = { ...generalMidi(), sources: [] };
    expect(profileIndex([none]).profiles[0]).not.toHaveProperty('verification');
  });

  test('an unknown status is refused', () => {
    const bad = { ...index, profiles: [{ ...index.profiles[0], verification: ['rumour'] }] };
    expect(() => validateProfileIndex(bad)).toThrow(ProfileError);
  });
});

describe('searchProfiles', () => {
  const ids = (r: ProfileIndexEntry[]) => r.map((e) => e.id);
  const none = { notes: false, controls: false, voices: false, engine: false, sequencer: false, storage: false, timing: false };
  const entry = (id: string, manufacturer: string, model: string, rest: Partial<ProfileIndexEntry> = {}): ProfileIndexEntry => ({
    id, manufacturer, model, file: `${id}.json`, todo: 0, ...rest, known: { ...none, ...rest.known },
  });
  // A small index written for the test, in a deliberate order that search must keep.
  const own = {
    ...index,
    profiles: [
      entry('tb3', 'Roland', 'TB-3', { device_type: 'synth', verification: ['hardware'], known: { ...none, controls: true } }),
      entry('tr8', 'Roland', 'TR-8', { device_type: 'drum_machine', verification: ['documentation', 'community'], known: { ...none, notes: true, timing: true } }),
      entry('tr8s', 'Roland', 'TR-8S', { device_type: 'drum_machine', verification: ['hardware', 'community'], known: { ...none, notes: true, storage: true, timing: true } }),
      entry('volcafm', 'KORG', 'volca fm', { device_type: 'synth', verification: ['community'] }),
      entry('xd', 'KORG', 'minilogue xd', { device_type: 'synth', verification: ['hardware', 'documentation'], known: { ...none, notes: true, storage: true } }),
      entry('gm', 'General MIDI', 'General MIDI'),
    ],
  };

  test('maker or model text, case and punctuation ignored', () => {
    expect(ids(searchProfiles(own, 'roland'))).toEqual(['tb3', 'tr8', 'tr8s']);
    expect(ids(searchProfiles(own, 'tr8s'))).toEqual(['tr8s']);
    expect(ids(searchProfiles(own, 'Roland TR-8'))).toEqual(['tr8', 'tr8s']);
    expect(ids(searchProfiles(own, 'MINILOGUE'))).toEqual(['xd']);
    expect(searchProfiles(own, 'nothing like it')).toEqual([]);
    expect(ids(searchProfiles(own.profiles, ''))).toEqual(['tb3', 'tr8', 'tr8s', 'volcafm', 'xd', 'gm']);
  });

  test('filters: maker, device type, verification, what is known', () => {
    expect(ids(searchProfiles(own, '', { manufacturer: 'korg' }))).toEqual(['volcafm', 'xd']);
    expect(ids(searchProfiles(own, '', { device_type: 'drum_machine' }))).toEqual(['tr8', 'tr8s']);
    expect(ids(searchProfiles(own, '', { device_type: ['drum_machine', 'synth'] }))).toEqual(['tb3', 'tr8', 'tr8s', 'volcafm', 'xd']);
    expect(ids(searchProfiles(own, '', { verification: 'hardware' }))).toEqual(['tb3', 'tr8s', 'xd']);
    expect(ids(searchProfiles(own, '', { known: ['storage', 'timing'] }))).toEqual(['tr8s']);
    expect(ids(searchProfiles(own, 'roland', { verification: 'hardware', known: ['notes'] }))).toEqual(['tr8s']);
  });

  test('works on the repository index too: every entry is found by its own model', () => {
    for (const e of index.profiles) expect(ids(searchProfiles(index, e.model)), e.id).toContain(e.id);
  });
});

describe('profiles/overrides', () => {
  const tmp = () => {
    const dir = mkdtempSync(join(tmpdir(), 'mt-profiles-'));
    for (const f of ['midi-guide', 'extensions']) cpSync(join(PROFILES, f), join(dir, f), { recursive: true });
    return dir;
  };
  const override = (id: string, model: string) => ({
    app: 'miditools',
    kind: 'device-override',
    schemaVersion: 1,
    upstream: 'https://github.com/pencilresearch/midi/pull/1',
    identity: { id, manufacturer: 'Roland', model },
    controls: [{ parameter_name: 'Added in test', cc_msb: 3 }],
  });

  test('every override in the repository validates', () => {
    const dir = join(PROFILES, 'overrides');
    const found = existsSync(dir)
      ? readdirSync(dir, { withFileTypes: true }).filter((m) => m.isDirectory()).flatMap((m) => readdirSync(join(dir, m.name)).filter((f) => f.endsWith('.mtdevice')).map((f) => join(m.name, f)))
      : [];
    for (const f of found) expect(validateExtension(JSON.parse(readFileSync(join(dir, f), 'utf8')), f).kind).toBe('device-override');
  });

  test('an override file is applied to its device by the build', () => {
    const dir = tmp();
    try {
      mkdirSync(join(dir, 'overrides/Roland'), { recursive: true });
      writeFileSync(join(dir, 'overrides/Roland/TB-3.mtdevice'), new TextEncoder().encode(JSON.stringify(override('tb3', 'TB-3'))));
      const tb3 = resolveAll(dir).find((p) => p.id === 'tb3')!;
      expect(tb3.base.overrides).toEqual(['https://github.com/pencilresearch/midi/pull/1']);
      expect(tb3.controls.at(-1)).toEqual({ parameter_name: 'Added in test', cc_msb: 3, origin: 'override' });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('an extension or override in the repository may not carry the export-only Attribution line', () => {
    const line = 'Attribution: [{"work":"MIDI Guide"}]';
    const dir = tmp();
    try {
      const path = join(dir, 'extensions/Roland/TB-3.mtdevice');
      const ext = JSON.parse(readFileSync(path, 'utf8'));
      writeFileSync(path, new TextEncoder().encode(JSON.stringify({ ...ext, notes: [...(ext.notes ?? []), line] })));
      expect(() => resolveAll(dir)).toThrow(/"Attribution: ".*: extensions\/Roland\/TB-3$/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    const dir2 = tmp();
    try {
      mkdirSync(join(dir2, 'overrides/Roland'), { recursive: true });
      writeFileSync(join(dir2, 'overrides/Roland/TB-3.mtdevice'), new TextEncoder().encode(JSON.stringify({ ...override('tb3', 'TB-3'), notes: [line] })));
      expect(() => resolveAll(dir2)).toThrow(/"Attribution: ".*: overrides\/Roland\/TB-3$/);
    } finally {
      rmSync(dir2, { recursive: true, force: true });
    }
  });

  test('an override for a device without base data fails the build', () => {
    const dir = tmp();
    try {
      mkdirSync(join(dir, 'overrides/Roland'), { recursive: true });
      writeFileSync(join(dir, 'overrides/Roland/TR-909.mtdevice'), new TextEncoder().encode(JSON.stringify(override('tr909', 'TR-909'))));
      expect(() => resolveAll(dir)).toThrow(/Overrides without a MIDI Guide file or extension: Roland\/TR-909/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
