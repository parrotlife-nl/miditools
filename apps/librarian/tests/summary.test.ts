/**
 * What the device screen says at the end of a run, for every way a run ends. Texts written by hand.
 */
import { describe, expect, test } from 'vitest';
import type { BackedUpSlot, BackupResult } from '../src/backup';
import { partOf, runSummary, tally } from '../src/summary';
import type { SlotRef } from '../src/slots';

const ref = (slot: number, type: SlotRef['type'] = 'program'): SlotRef => ({ type, slot });
const read = (r: SlotRef): BackedUpSlot => ({ ...r, name: null, data: new Uint8Array(1), raw: new Uint8Array(2) });
const FOUR = [0, 1, 2, 3].map((n) => ref(n));
const label = (s: SlotRef) => `#${s.slot + 1}`;
const result = (over: Partial<BackupResult>): BackupResult => ({ done: [], failed: [], notRead: [], end: 'finished', ...over });

describe('run summary', () => {
  test('every slot read', () => {
    expect(runSummary(result({ done: FOUR.map(read) }), FOUR, label)).toEqual({ title: '4 programs backed up', lines: ['Saved in the library.'], save: true });
  });

  test('some slots failed: a partial backup, saved, naming the failed slots', () => {
    const s = runSummary(result({ done: FOUR.slice(0, 3).map(read), failed: [{ ...ref(3), reason: 'no answer' }] }), FOUR, label);
    expect(s).toEqual({
      title: '3 of 4 programs backed up',
      lines: ['Saved in the library as a partial backup.', 'Could not be read: #4 (no answer). Tick them and use Back up selected to try again.'],
      save: true,
    });
  });

  test('every slot failed: nothing is saved, and the screen says so', () => {
    const s = runSummary(result({ failed: FOUR.map((r) => ({ ...r, reason: 'no answer' })) }), FOUR, label);
    expect(s.save).toBe(false);
    expect(s.title).toBe('Nothing could be read');
    expect(s.lines[0]).toBe('None of the 4 programs could be read, so nothing was saved.');
    expect(s.lines.join(' ')).not.toContain('Saved');
  });

  test('stopped halfway, with and without anything read', () => {
    expect(runSummary(result({ end: 'stopped', done: FOUR.slice(0, 2).map(read), notRead: FOUR.slice(2) }), FOUR, label)).toEqual({
      title: 'Backup stopped halfway',
      lines: ['2 of 4 programs read and saved in the library as a partial backup.'],
      save: true,
    });
    expect(runSummary(result({ end: 'stopped', notRead: FOUR }), FOUR, label)).toEqual({ title: 'Backup stopped halfway', lines: ['Nothing was read, so nothing was saved.'], save: false });
  });

  test('not answering', () => {
    const s = runSummary(result({ end: 'not-answering', failed: FOUR.slice(0, 3).map((r) => ({ ...r, reason: 'no answer' })), notRead: FOUR.slice(3) }), FOUR, label);
    expect(s.title).toBe('The device is not answering');
    expect(s.lines[1]).toBe('Nothing was read, so nothing was saved.');
    expect(s.save).toBe(false);
  });

  test('unplugged during the run', () => {
    const s = runSummary(result({ end: 'stopped', done: [read(ref(0))], notRead: FOUR.slice(1) }), FOUR, label, { unplugged: true });
    expect(s.title).toBe('Device unplugged');
    expect(s.lines).toEqual(['The device was disconnected during the backup, so it stopped. Plug it back in to try again.', '1 of 4 programs read and saved in the library as a partial backup.']);
    expect(s.save).toBe(true);
  });

  test('counts per item type, never in one type’s words', () => {
    const all = [ref(0), ref(1), ref(0, 'kit'), ref(1, 'kit')];
    expect(tally(all)).toBe('2 programs, 2 kits');
    expect(partOf([ref(0), ref(0, 'kit')], all)).toBe('1 of 2 programs, 1 of 2 kits');
    expect(runSummary(result({ done: all.map(read) }), all, label).title).toBe('2 programs, 2 kits backed up');
    expect(tally([ref(0, 'kit')])).toBe('1 kit');
  });

  test('answers but sends no dumps: its own title, the hint and the profile’s checklist', () => {
    const s = runSummary(result({ end: 'not-answering', answersIdentity: true, failed: FOUR.slice(0, 3).map((r) => ({ ...r, reason: 'no answer' })), notRead: FOUR.slice(3) }), FOUR, label, {
      checklist: ['Set MIDI > SysEx to On.'],
    });
    expect(s.title).toBe('The device answers but sends no dumps');
    expect(s.lines).toEqual([
      'It answered its Identity Request, so it is connected, but it sent nothing for the slots asked for. Check that it allows SysEx dumps, that memory protect is off, and that its device id is the one the profile expects.',
      'Check on the device: Set MIDI > SysEx to On.',
      'Nothing was read, so nothing was saved.',
    ]);
    expect(s.save).toBe(false);
  });

  test('nothing could be read: the hint and the checklist', () => {
    const s = runSummary(result({ failed: FOUR.map((r) => ({ ...r, reason: 'no answer' })) }), FOUR, label, { checklist: ['Turn memory protect off.'] });
    expect(s.lines.slice(1, 3)).toEqual([
      'Check that the device allows SysEx dumps, that memory protect is off, and that its device id is the one the profile expects.',
      'Check on the device: Turn memory protect off.',
    ]);
  });
});
