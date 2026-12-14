/**
 * Every manifest the Librarian writes passes core's mtlib.schema.json as it lands in the file (JSON): a backup of the
 * demo synth with banks and a failed slot, the safety backup a restore saves, and a receive-only entry with its kept
 * original. Each is made through the same calls the screens use.
 */
import { describe, expect, test } from 'vitest';
import { simulatedDeviceFor, validateFile, VirtualClock } from '@miditools/core';
import { missingSlots, runBackup } from '../src/backup';
import { DEMO_DEVICE_ID, DEMO_FM_PROFILE, DEMO_PROFILE, demoPrograms } from '../src/demo';
import { makeBackup, type Backup, type BackupManifest } from '../src/mtlib';
import { checkSyx, libraryItems, receiveOnlyTypes } from '../src/receive-only';
import { backupSources, commitRestore, prepareRestore, restorableTypes } from '../src/restore';
import { readableTypes, slotsOf } from '../src/slots';
import { drive } from './helpers';

const asWritten = (m: BackupManifest) => JSON.parse(JSON.stringify(m)) as unknown;
const valid = (m: BackupManifest) => validateFile<BackupManifest>(asWritten(m), 'mtlib.schema.json', ['device-backup'], 'This backup');

/** Runs `job` in virtual time, letting real tasks run now and then (SHA-256 is computed off the page). */
async function run<T>(clock: VirtualClock, job: Promise<T>): Promise<T> {
  let settled = false;
  job.then(
    () => (settled = true),
    () => (settled = true),
  );
  for (let t = 0; !settled && t < 500_000; t++) {
    for (let i = 0; i < 20; i++) await Promise.resolve();
    if (t % 25 === 0) await new Promise((r) => setTimeout(r, 0));
    if (!settled) clock.advance(1);
  }
  return job;
}

describe('manifests the Librarian writes pass mtlib.schema.json', () => {
  test('a backup with banks, a failed slot, firmware and profile version; then the safety backup of a restore', async () => {
    const clock = new VirtualClock();
    // A01 (bank 0, slot 0) always answers with a wrong checksum, so it fails.
    const dev = simulatedDeviceFor(DEMO_PROFILE, demoPrograms(), { clock, sysex: true, writable: true, deviceId: DEMO_DEVICE_ID, badChecksum: (r) => r[4] === 0 && r[5] === 0 });
    const ports = { input: dev.input, output: dev.output };
    const types = readableTypes(DEMO_PROFILE);
    const r = await drive(clock, runBackup(ports, types, slotsOf(types[0]!), { deviceId: DEMO_DEVICE_ID, clock }));
    expect(r.failed.map((f) => [f.bank, f.slot])).toEqual([[0, 0]]);
    const device = { profile: DEMO_PROFILE.id, manufacturer: 'Miditools', model: 'Demo synth', firmware: '0.0.0.0', profileVersion: '2026.12.14' };
    const backup = await makeBackup({ created: new Date(0).toISOString(), device, route: 'sysex', done: r.done, failed: missingSlots(r), note: 'before the gig', tags: ['gig set'] });
    expect(valid(backup.manifest).items).toHaveLength(63);

    const rtypes = restorableTypes(DEMO_PROFILE);
    const { sources } = await backupSources(backup, rtypes);
    const prepared = await run(clock, prepareRestore(ports, rtypes, [{ source: sources[1]!, target: { type: 'program', bank: 1, slot: 5 } }], { untested: true, deviceId: DEMO_DEVICE_ID, clock }));
    expect(prepared.end).toBe('ready');
    let safety: Backup | null = null;
    const out = await run(
      clock,
      commitRestore(ports, rtypes, prepared, { deviceId: DEMO_DEVICE_ID, clock, save: async (b) => ((safety = b), 'safety'), device, created: new Date(0).toISOString(), note: 'Made before restoring.' }),
    );
    expect(out.end).toBe('finished');
    // The safety backup of every slot: A01 still fails there, so it lists a failed slot with its bank.
    const m = valid(safety!.manifest);
    expect([m.tags, m.items.length, m.failed?.length]).toEqual([['before restore'], 63, 1]);
  });

  test('a receive-only entry with its kept original', async () => {
    const t = receiveOnlyTypes(DEMO_FM_PROFILE)[0]!;
    // One DX7 voice, all zero: checksum 0. F0 43 00 00 01 1B, 155 zeros, 00, F7.
    const voice = new Uint8Array(163);
    voice.set([0xf0, 0x43, 0x00, 0x00, 0x01, 0x1b]);
    voice[162] = 0xf7;
    const l = checkSyx(t, voice, 'C:\\Downloads\\init.SYX');
    const b = await makeBackup({
      created: new Date(0).toISOString(),
      device: { profile: DEMO_FM_PROFILE.id, manufacturer: 'Miditools', model: 'Demo FM' },
      route: 'receive_only',
      done: libraryItems(t, l),
      failed: [],
      originals: [l.original!],
      note: 'Sent as one sound.',
    });
    const m = valid(b.manifest);
    expect(m.originals).toEqual([{ file: 'raw/originals/init.syx', sha256: expect.stringMatching(/^[0-9a-f]{64}$/), size: 163 }]);
  });
});
