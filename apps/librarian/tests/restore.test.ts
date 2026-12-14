/**
 * The restore engine against core's simulated device with memory (writable), in virtual time: one slot restored into
 * another slot, the safety backup's reach (target slots for a tested recipe, every slot for an untested one), a write
 * that lands in the wrong slot, a dropped read-back, stopping halfway, and no write at all when the safety backup
 * failed or could not be saved. Expected bytes are worked out by hand from the test recipe (helpers.ts).
 */
import { describe, expect, test } from 'vitest';
import { fillStorageWrite, formatBytes, readStorageWrite, simulatedDeviceFor, VirtualClock } from '@miditools/core';
import type { DeviceProfile, MidiOutputPort, SysexDeviceOptions, SysexStorageRecipe, VerificationStatus } from '@miditools/core';
import { makeBackup, sha256Hex, type Backup } from '../src/mtlib';
import { backupSources, commitRestore, firmwareUnchecked, planProblems, prepareRestore, restorableTypes, safetySlots, SAFETY_TAG, untestedRecipe, type RestoreEntry, type RestoreProgress, type RestoreSource } from '../src/restore';
import { programs, RECIPE, SLOT2_DATA, SLOT2_DUMP, testProfile } from './helpers';

const DEVICE = { profile: 'testbox', manufacturer: 'Acme', model: 'Testbox' };
const CREATED = '2026-12-14T10:00:00.000Z';

function profileWith(status: VerificationStatus | null, slots = 8, recipe: SysexStorageRecipe = { ...RECIPE, pace_ms: 20 }): DeviceProfile {
  const p = testProfile(slots, recipe);
  return { ...p, sources: status ? [{ about: ['storage'], source: 'test', status }] : [] };
}

function setup(profile: DeviceProfile, options: Partial<SysexDeviceOptions> = {}, stored = 8) {
  const clock = new VirtualClock();
  const dev = simulatedDeviceFor(profile, { program: programs(stored) }, { clock, sysex: true, writable: true, ...options });
  const types = restorableTypes(profile);
  return { clock, dev, types, ports: { input: dev.input, output: dev.output as MidiOutputPort } };
}

/** Runs `job` in virtual time, 1 ms a step; now and then lets real tasks run too (SHA-256 is computed off the page). */
async function run<T>(clock: VirtualClock, job: Promise<T>, maxMs = 200_000): Promise<T> {
  let settled = false;
  job.then(
    () => (settled = true),
    () => (settled = true),
  );
  for (let t = 0; !settled; t++) {
    for (let i = 0; i < 20; i++) await Promise.resolve();
    if (t % 25 === 0) await new Promise((r) => setTimeout(r, 0));
    if (settled) break;
    if (t > maxMs) throw new Error(`still running after ${maxMs} ms of virtual time`);
    clock.advance(1);
  }
  return job;
}

/** The backup holding "BASS 01" (helpers' SLOT2) in slot 2: its raw dump is the hand-made SLOT2_DUMP. */
async function bassBackup(): Promise<Backup> {
  return makeBackup({ created: CREATED, device: DEVICE, route: 'sysex', done: [{ type: 'program', slot: 2, name: 'BASS 01', data: Uint8Array.from(SLOT2_DATA), raw: Uint8Array.from(SLOT2_DUMP) }], failed: [] });
}

async function bass(types: ReturnType<typeof restorableTypes>): Promise<RestoreSource> {
  const { sources, unusable } = await backupSources(await bassBackup(), types);
  expect(unusable).toEqual([]);
  return sources[0]!;
}

const to = (source: RestoreSource, slot: number): RestoreEntry => ({ source, target: { type: 'program', slot } });
const kinds = (dev: { requests: { data: Uint8Array }[] }) => dev.requests.map((r) => `${r.data[3]!.toString(16)}:${r.data[4]}`);

function saver() {
  const saved: Backup[] = [];
  return { saved, save: async (b: Backup) => (saved.push(b), `safety-${saved.length}`) };
}

describe('restore', () => {
  test('BASS 01 from slot 2 of a backup into slot 5: safety backup of slot 5, paced write, read back and checked', async () => {
    const s = setup(profileWith(null));
    const src = await bass(s.types);
    expect(Array.from(src.data)).toEqual(SLOT2_DATA);
    const prepared = await run(s.clock, prepareRestore(s.ports, s.types, [to(src, 5)], { untested: false, deviceId: 0x10, clock: s.clock }));
    expect(prepared.end).toBe('ready');
    expect(prepared.cover).toEqual([{ type: 'program', slot: 5 }]);
    expect(prepared.dryRun.map((r) => [r.target.slot, r.now.name, r.source.name, r.change])).toEqual([[5, 'PROG006', 'BASS 01', 'change']]);
    const { saved, save } = saver();
    const out = await run(s.clock, commitRestore(s.ports, s.types, prepared, { deviceId: 0x10, clock: s.clock, save, device: DEVICE, created: CREATED }));
    expect(out.end).toBe('finished');
    expect(out.verified.map((r) => r.target.slot)).toEqual([5]);
    expect([out.unverified, out.notWritten, out.unchanged]).toEqual([[], [], []]);
    expect(out.safetyId).toBe('safety-1');
    // The safety backup holds slot 5 as it was, tagged.
    expect(saved[0]!.manifest.tags).toEqual([SAFETY_TAG]);
    expect(saved[0]!.manifest.items.map((i) => [i.slot, i.name])).toEqual([[5, 'PROG006']]);
    // Read slot 5, write slot 5, read it back.
    expect(kinds(s.dev)).toEqual(['11:5', '13:5', '11:5']);
    // The write by hand: SLOT2_DUMP's packed data with 13 and slot 05; checksum 780 + 3 = 783, 783 mod 128 = 15, 128 - 15 = 113 = 71.
    expect(formatBytes(s.dev.requests[1]!.data)).toBe('F0 7D 10 13 05 00 42 41 53 53 20 30 31 12 20 00 00 7F 7F 10 20 71 F7');
    // pace_ms 20 between the safety read and the write, and between the write and the read-back.
    expect(s.dev.requests[1]!.t - s.dev.requests[0]!.t).toBeGreaterThanOrEqual(20);
    expect(s.dev.requests[2]!.t - s.dev.requests[1]!.t).toBeGreaterThanOrEqual(20);
    expect(Array.from(s.dev.memory('program', 5)!)).toEqual(SLOT2_DATA);
  });

  test('a slot that already holds the data is listed unchanged and not written', async () => {
    const s = setup(profileWith(null));
    const src = await bass(s.types);
    // Slot 2 of the device holds BASS 01 already (helpers' program(2)).
    const prepared = await run(s.clock, prepareRestore(s.ports, s.types, [to(src, 2), to(src, 4)], { untested: false, deviceId: 0x10, clock: s.clock }));
    expect(prepared.dryRun.map((r) => [r.target.slot, r.change])).toEqual([[2, 'same'], [4, 'change']]);
    const out = await run(s.clock, commitRestore(s.ports, s.types, prepared, { deviceId: 0x10, clock: s.clock, ...saver(), device: DEVICE, created: CREATED }));
    expect(out.unchanged.map((r) => r.target.slot)).toEqual([2]);
    expect(out.verified.map((r) => r.target.slot)).toEqual([4]);
    expect(kinds(s.dev)).toEqual(['11:2', '11:4', '13:4', '11:4']);
  });

  test('the safety backup covers the target slots for a tested recipe, every slot for an untested one', async () => {
    for (const [status, reads] of [[null, [0, 1, 2, 3, 4, 5, 6, 7].map((n) => `11:${n}`)], ['documentation', ['11:5']], ['hardware', ['11:5']], ['untested', [0, 1, 2, 3, 4, 5, 6, 7].map((n) => `11:${n}`)], ['community', [0, 1, 2, 3, 4, 5, 6, 7].map((n) => `11:${n}`)]] as const) {
      const p = profileWith(status);
      const s = setup(p);
      const src = await bass(s.types);
      const prepared = await run(s.clock, prepareRestore(s.ports, s.types, [to(src, 5)], { untested: untestedRecipe(p), deviceId: 0x10, clock: s.clock }));
      expect(kinds(s.dev), String(status)).toEqual(reads);
      const { saved, save } = saver();
      await run(s.clock, commitRestore(s.ports, s.types, prepared, { deviceId: 0x10, clock: s.clock, save, device: DEVICE, created: CREATED }));
      expect(saved[0]!.manifest.items).toHaveLength(reads.length);
    }
  });

  test('a recipe is untested by a storage source marked community or untested, or a TODO in its notes', () => {
    // No source speaks for the storage section at all: untested.
    expect(untestedRecipe(profileWith(null))).toBe(true);
    expect(untestedRecipe(profileWith('documentation'))).toBe(false);
    expect(untestedRecipe(profileWith('hardware'))).toBe(false);
    expect(untestedRecipe(profileWith('untested'))).toBe(true);
    expect(untestedRecipe(profileWith('community'))).toBe(true);
    // A community source about something else says nothing about the recipe.
    expect(untestedRecipe({ ...profileWith(null), sources: [{ about: ['controls'], source: 'MIDI Guide', status: 'community' }, { about: ['storage'], source: 'manual', status: 'documentation' }] })).toBe(false);
    expect(untestedRecipe({ ...profileWith(null), sources: [{ about: ['controls'], source: 'MIDI Guide', status: 'hardware' }] })).toBe(true);
    expect(untestedRecipe({ ...profileWith(null), sources: [{ about: ['storage.routes.sysex_storage_recipes.program'], source: 'x', status: 'untested' }] })).toBe(true);
    expect(untestedRecipe(profileWith('documentation', 8, { ...RECIPE, notes: ['TODO: slot numbering unchecked'] }))).toBe(true);
    expect(untestedRecipe(profileWith('documentation', 8, { ...RECIPE, notes: ['Checked on the unit.'] }))).toBe(false);
  });

  test('firmware: unchecked when the profile names none, or none of its versions is the reported one, whole', () => {
    const p = (firmware?: string) => ({ identity: { id: 'x', manufacturer: 'Acme', model: 'X', ...(firmware ? { firmware } : {}) } });
    // The profile names no firmware it was checked with: a reported one is unchecked.
    expect(firmwareUnchecked(p(), '1.0.0.0')).toBe(true);
    // Nothing reported: nothing to compare.
    expect(firmwareUnchecked(p(), undefined)).toBe(false);
    expect(firmwareUnchecked(p('Checked with 1.2.0.0'), undefined)).toBe(false);
    expect(firmwareUnchecked(p('Checked with 1.2.0.0 and 1.3.0.0'), '1.3.0.0')).toBe(false);
    expect(firmwareUnchecked(p('Checked with 1.2.0.0 and 1.3.0.0'), '2.0.0.0')).toBe(true);
    // Whole version numbers, not text inside one.
    expect(firmwareUnchecked(p('Checked with 2.10'), '2.1')).toBe(true);
    expect(firmwareUnchecked(p('Checked with 2.10'), '2.10')).toBe(false);
    expect(firmwareUnchecked(p('Checked with 12.1'), '2.1')).toBe(true);
  });

  test('without pace_ms in the recipe, 500 ms or more between the safety read, each write and its read-back', async () => {
    const s = setup(profileWith('documentation', 8, { ...RECIPE }));
    const src = await bass(s.types);
    const prepared = await run(s.clock, prepareRestore(s.ports, s.types, [to(src, 5), to(src, 6)], { untested: false, deviceId: 0x10, clock: s.clock }));
    const out = await run(s.clock, commitRestore(s.ports, s.types, prepared, { deviceId: 0x10, clock: s.clock, ...saver(), device: DEVICE, created: CREATED }));
    expect(out.verified.map((r) => r.target.slot)).toEqual([5, 6]);
    expect(kinds(s.dev)).toEqual(['11:5', '11:6', '13:5', '11:5', '13:6', '11:6']);
    const t = s.dev.requests.map((r) => r.t);
    for (const i of [2, 3, 4, 5]) expect(t[i]! - t[i - 1]!, `request ${i}`).toBeGreaterThanOrEqual(500);
  });

  test('an error from the port on the second write ends the restore with the lists and the error named', async () => {
    const s = setup(profileWith(null));
    let writes = 0;
    const broken = new Proxy(s.dev.output, {
      get(target, key) {
        if (key === 'send')
          return (data: Uint8Array, t?: number) => {
            if (data[3] === 0x13 && ++writes === 2) throw new DOMException('The port is closed', 'InvalidStateError');
            target.send(data, t);
          };
        const v = Reflect.get(target, key) as unknown;
        return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v;
      },
    });
    const ports = { input: s.dev.input, output: broken };
    const src = await bass(s.types);
    const prepared = await run(s.clock, prepareRestore(ports, s.types, [to(src, 3), to(src, 4), to(src, 5)], { untested: false, deviceId: 0x10, clock: s.clock }));
    const out = await run(s.clock, commitRestore(ports, s.types, prepared, { deviceId: 0x10, clock: s.clock, ...saver(), device: DEVICE, created: CREATED }));
    expect(out.end).toBe('failed');
    expect(out.verified.map((r) => r.target.slot)).toEqual([3]);
    expect(out.unverified).toEqual([]);
    expect(out.notWritten.map((r) => r.target.slot)).toEqual([4, 5]);
    expect(out.error).toBe('InvalidStateError: The port is closed');
    expect(out.failedAt?.row.target.slot).toBe(4);
    expect(out.failedAt?.reason).toBe('the MIDI port refused it (InvalidStateError: The port is closed)');
  });

  test('a write that went astray into a slot verified earlier moves that slot to written, not verified', async () => {
    const s = setup(profileWith(null));
    // Writes for slot 5 land in slot 4, which this run wrote and verified first, with other data.
    const mangled = new Proxy(s.dev.output, {
      get(target, key) {
        if (key === 'send')
          return (data: Uint8Array, t?: number) => {
            const w = readStorageWrite(RECIPE, data, { deviceId: 0x10 });
            target.send(w?.data && w.slot === 5 ? fillStorageWrite(RECIPE, { slot: 4, deviceId: 0x10 }, w.data) : data, t);
          };
        const v = Reflect.get(target, key) as unknown;
        return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v;
      },
    });
    const ports = { input: s.dev.input, output: mangled };
    const bassSrc = await bass(s.types);
    // Slot 4 gets helpers' program(7) ("PROG008 …"), slot 5 gets BASS 01.
    const prog8: RestoreSource = { type: 'program', slot: 7, name: 'PROG008', data: Uint8Array.from(programs(8)[7]!.data), sha256: await sha256Hex(Uint8Array.from(programs(8)[7]!.data)) };
    const prepared = await run(s.clock, prepareRestore(ports, s.types, [to(prog8, 4), to(bassSrc, 5)], { untested: false, deviceId: 0x10, clock: s.clock }));
    const out = await run(s.clock, commitRestore(ports, s.types, prepared, { deviceId: 0x10, clock: s.clock, ...saver(), device: DEVICE, created: CREATED }));
    expect(out.end).toBe('failed');
    expect(out.verified).toEqual([]);
    expect(out.unverified.map((u) => [u.row.target.slot, u.reason])).toEqual([
      [4, 'read again after a later write went astray, it no longer holds the restored data'],
      [5, 'read back, it holds different data: the write did not land in this slot'],
    ]);
    // Slot 4 was read again once at the end.
    expect(kinds(s.dev).slice(-1)).toEqual(['11:4']);
  });

  test('a write that lands in another slot fails its check twice, stops the restore and names the slot', async () => {
    const p = profileWith(null);
    const s = setup(p);
    // Every write for slot 5 reaches the device as a write for slot 6 (with a right checksum, so the device keeps it).
    const mangled = new Proxy(s.dev.output, {
      get(target, key) {
        if (key === 'send')
          return (data: Uint8Array, t?: number) => {
            const w = readStorageWrite(RECIPE, data, { deviceId: 0x10 });
            target.send(w?.data && w.slot === 5 ? fillStorageWrite(RECIPE, { slot: 6, deviceId: 0x10 }, w.data) : data, t);
          };
        const v = Reflect.get(target, key) as unknown;
        return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v;
      },
    });
    const ports = { input: s.dev.input, output: mangled };
    const src = await bass(s.types);
    const prepared = await run(s.clock, prepareRestore(ports, s.types, [to(src, 4), to(src, 5), to(src, 7)], { untested: false, deviceId: 0x10, clock: s.clock }));
    const progress: RestoreProgress[] = [];
    const out = await run(s.clock, commitRestore(ports, s.types, prepared, { deviceId: 0x10, clock: s.clock, ...saver(), device: DEVICE, created: CREATED, onProgress: (x) => progress.push(x) }));
    expect(out.end).toBe('failed');
    expect(out.verified.map((r) => r.target.slot)).toEqual([4]);
    expect(out.unverified.map((u) => [u.row.target.slot, u.reason])).toEqual([[5, 'read back, it holds different data: the write did not land in this slot']]);
    expect(out.failedAt?.row.target.slot).toBe(5);
    expect(out.notWritten.map((r) => r.target.slot)).toEqual([7]);
    // Slot 5 still holds its own program; slot 6 was overwritten.
    expect(s.dev.memory('program', 5)![0]).toBe(0x50); // "P" of PROG006
    expect(Array.from(s.dev.memory('program', 6)!)).toEqual(SLOT2_DATA);
    // Safety reads 4 5 7; slot 4 written and read; slot 5 written and read twice; slot 4 read again (still right, so
    // it stays verified); nothing for slot 7.
    expect(kinds(s.dev)).toEqual(['11:4', '11:5', '11:7', '13:4', '11:4', '13:6', '11:5', '13:6', '11:5', '11:4']);
    expect(progress.filter((x) => x.state === 'retrying').map((x) => [x.row.target.slot, x.detail])).toEqual([[5, 'read back, it holds different data: the write did not land in this slot']]);
  });

  test('a dropped read-back is retried: written again, read again, checked', async () => {
    // Requests: 0 safety read, 1 write, 2 read-back (dropped), 3 write again, 4 read-back.
    const s = setup(profileWith(null), { drop: (_, i) => i === 2 });
    const src = await bass(s.types);
    const prepared = await run(s.clock, prepareRestore(s.ports, s.types, [to(src, 5)], { untested: false, deviceId: 0x10, clock: s.clock }));
    const progress: RestoreProgress[] = [];
    const out = await run(s.clock, commitRestore(s.ports, s.types, prepared, { deviceId: 0x10, clock: s.clock, ...saver(), device: DEVICE, created: CREATED, onProgress: (x) => progress.push(x) }));
    expect(out.end).toBe('finished');
    expect(out.verified.map((r) => r.target.slot)).toEqual([5]);
    expect(kinds(s.dev)).toEqual(['11:5', '13:5', '11:5', '13:5', '11:5']);
    expect(progress.map((x) => x.state)).toEqual(['writing', 'checking', 'retrying', 'checking', 'verified']);
    expect(progress[2]!.detail).toBe('no answer when read back');
    // The second write went out after the read-back's 2000 ms timeout.
    expect(s.dev.requests[3]!.t - s.dev.requests[2]!.t).toBeGreaterThanOrEqual(2000);
  });

  test('a device that answers a write with a status message still reads back right', async () => {
    // As the minilogue xd answers a program dump with STATUS 23H: here F0 7D 10 23 F7 after every write.
    const s = setup(profileWith(null), { rules: [{ match: (r) => r[3] === 0x13, reply: 'F0 7D 10 23 F7' }] });
    const src = await bass(s.types);
    const prepared = await run(s.clock, prepareRestore(s.ports, s.types, [to(src, 5), to(src, 6)], { untested: false, deviceId: 0x10, clock: s.clock }));
    const out = await run(s.clock, commitRestore(s.ports, s.types, prepared, { deviceId: 0x10, clock: s.clock, ...saver(), device: DEVICE, created: CREATED }));
    expect(out.end).toBe('finished');
    expect(out.verified.map((r) => r.target.slot)).toEqual([5, 6]);
  });

  test('Stop after the first slot: the rest is not written; Stop while checking: written, not checked', async () => {
    for (const [at, verified, unverified, notWritten] of [
      ['verified', [3], [], [4, 5]],
      ['checking', [3], [4], [5]],
    ] as const) {
      const s = setup(profileWith(null));
      const src = await bass(s.types);
      const prepared = await run(s.clock, prepareRestore(s.ports, s.types, [to(src, 3), to(src, 4), to(src, 5)], { untested: false, deviceId: 0x10, clock: s.clock }));
      const stop = new AbortController();
      const out = await run(
        s.clock,
        commitRestore(s.ports, s.types, prepared, {
          deviceId: 0x10,
          clock: s.clock,
          ...saver(),
          device: DEVICE,
          created: CREATED,
          signal: stop.signal,
          onProgress: (x) => {
            if (x.state === at && (at === 'verified' ? x.index === 0 : x.index === 1)) stop.abort();
          },
        }),
      );
      expect(out.end).toBe('stopped');
      expect(out.verified.map((r) => r.target.slot)).toEqual(verified);
      expect(out.unverified.map((u) => u.row.target.slot)).toEqual(unverified);
      expect(out.notWritten.map((r) => r.target.slot)).toEqual(notWritten);
      if (unverified.length) expect(out.unverified[0]!.reason).toBe('the restore was stopped before it was checked');
      const writes = s.dev.requests.filter((r) => r.data[3] === 0x13).map((r) => r.data[4]);
      expect(writes).toEqual(at === 'verified' ? [3] : [3, 4]);
    }
  });

  test('a target slot the safety backup could not read blocks the restore: nothing is written', async () => {
    // 16 slots, the device holds 8: slot 10 is never answered.
    const p = profileWith(null, 16);
    const s = setup(p);
    const src = await bass(s.types);
    const prepared = await run(s.clock, prepareRestore(s.ports, s.types, [to(src, 3), to(src, 10)], { untested: false, deviceId: 0x10, clock: s.clock }));
    expect(prepared.end).toBe('blocked');
    expect(prepared.blocked).toEqual([{ type: 'program', slot: 10, reason: 'no answer' }]);
    await expect(commitRestore(s.ports, s.types, prepared, { deviceId: 0x10, clock: s.clock, ...saver(), device: DEVICE, created: CREATED })).rejects.toThrow(/safety backup/);
    expect(s.dev.requests.some((r) => r.data[3] === 0x13)).toBe(false);
  });

  test('a safety backup the library refuses to save: nothing is written', async () => {
    const s = setup(profileWith(null));
    const src = await bass(s.types);
    const prepared = await run(s.clock, prepareRestore(s.ports, s.types, [to(src, 5)], { untested: false, deviceId: 0x10, clock: s.clock }));
    const out = await run(
      s.clock,
      commitRestore(s.ports, s.types, prepared, { deviceId: 0x10, clock: s.clock, save: () => Promise.reject(new Error('QuotaExceededError')), device: DEVICE, created: CREATED }),
    );
    expect(out.end).toBe('not-saved');
    expect(out.saveError).toBe('QuotaExceededError');
    expect(out.notWritten.map((r) => r.target.slot)).toEqual([5]);
    expect(s.dev.requests.some((r) => r.data[3] === 0x13)).toBe(false);
  });

  test('a backup slot whose data does not match its fingerprint is not offered', async () => {
    const b = await bassBackup();
    b.manifest.items[0]!.sha256 = '0'.repeat(64);
    const { sources, unusable } = await backupSources(b, restorableTypes(profileWith(null)));
    expect(sources).toEqual([]);
    expect(unusable).toEqual([{ type: 'program', slot: 2, reason: 'its data in the backup does not match its fingerprint' }]);
  });

  test('plan: two items into one slot, or a slot the device does not have, are refused', async () => {
    const types = restorableTypes(profileWith(null));
    const src = await bass(types);
    const label = (r: { slot: number }) => String(r.slot + 1);
    expect(planProblems([to(src, 3), to(src, 4)], types, label)).toEqual([]);
    expect(planProblems([to(src, 3), to(src, 3)], types, label)).toEqual(['3 and 3 both go to 4; pick one.']);
    expect(planProblems([to(src, 8)], types, label)).toEqual(['9 is not a slot this device has.']);
    expect(safetySlots(types, [to(src, 6), to(src, 1)], false)).toEqual([{ type: 'program', slot: 1 }, { type: 'program', slot: 6 }]);
  });
});

describe('user goal 1, restore leg (§16)', () => {
  test.todo('a full-size minilogue xd (500 programs, live recipe) restores one changed slot through a dropped message, safety backup first, read back after: comes with the goals PR, which builds the full-size fixture');
});
