/**
 * What the device screen says when a backup run ends, without the DOM: a title, lines in musician words, and whether
 * anything is worth saving. Counts are per item type ("62 of 64 programs, 2 of 2 kits"), never in one type's words.
 */
import type { BackupResult } from './backup';
import { typeWord, type SlotRef } from './slots';

export interface RunSummary {
  title: string;
  lines: string[];
  /** Something was read: the run is saved, as a partial backup when it lacks slots. */
  save: boolean;
}

const typesOf = (refs: readonly SlotRef[]) => [...new Set(refs.map((r) => r.type))];

/** "64 programs, 1 kit". */
export function tally(refs: readonly SlotRef[]): string {
  return typesOf(refs)
    .map((t) => {
      const n = refs.filter((r) => r.type === t).length;
      return `${n} ${typeWord(t, n)}`;
    })
    .join(', ');
}

/** "62 of 64 programs, 0 of 2 kits", per type of `all`. */
export function partOf(some: readonly SlotRef[], all: readonly SlotRef[]): string {
  return typesOf(all)
    .map((t) => {
      const n = all.filter((r) => r.type === t).length;
      return `${some.filter((r) => r.type === t).length} of ${n} ${typeWord(t, n)}`;
    })
    .join(', ');
}

/**
 * `slots`: every slot the run was asked to read. `unplugged`: the run was stopped because the device went away.
 * `channel`: the MIDI channel the requests carried, for a device whose SysEx carries one.
 */
export function runSummary(r: BackupResult, slots: readonly SlotRef[], label: (s: SlotRef) => string, opts: { unplugged?: boolean; checklist?: readonly string[]; channel?: number } = {}): RunSummary {
  // The profile's "before you start" steps are what usually stops a device from sending dumps.
  const checklist = opts.checklist?.length ? [`Check on the device: ${opts.checklist.join(' ')}`] : [];
  const channel = opts.channel === undefined ? [] : [channelHint(opts.channel)];
  const save = r.done.length > 0;
  const failedLine = r.failed.length ? [`Could not be read: ${r.failed.map((f) => `${label(f)} (${f.reason})`).join(', ')}. Tick them and use Back up selected to try again.`] : [];
  const partial = save ? [`${partOf(r.done, slots)} read and saved in the library as a partial backup.`] : ['Nothing was read, so nothing was saved.'];
  if (opts.unplugged) return { title: 'Device unplugged', lines: ['The device was disconnected during the backup, so it stopped. Plug it back in to try again.', ...partial, ...failedLine], save };
  if (r.end === 'stopped') return { title: 'Backup stopped halfway', lines: [...partial, ...failedLine], save };
  if (r.end === 'not-answering')
    return r.answersIdentity
      ? {
          title: 'The device answers but sends no dumps',
          lines: [
            'It answered its Identity Request, so it is connected, but it sent nothing for the slots asked for. Check that it allows SysEx dumps, that memory protect is off, and that its device id is the one the profile expects.',
            ...channel,
            ...checklist,
            ...partial,
          ],
          save,
        }
      : {
          title: 'The device is not answering',
          lines: ['Check that MIDI goes both ways (your out to its in, its out to your in), that SysEx receive is on, and that its device id is the one the profile expects.', ...channel, ...checklist, ...partial, ...failedLine],
          save,
        };
  if (!save)
    return {
      title: 'Nothing could be read',
      lines: [`None of the ${tally(slots)} could be read, so nothing was saved.`, 'Check that the device allows SysEx dumps, that memory protect is off, and that its device id is the one the profile expects.', ...channel, ...checklist, ...failedLine],
      save,
    };
  if (r.failed.length) return { title: `${partOf(r.done, slots)} backed up`, lines: ['Saved in the library as a partial backup.', ...failedLine], save };
  return { title: `${tally(r.done)} backed up`, lines: ['Saved in the library.'], save };
}

/** For a device whose SysEx carries a channel: it ignores requests on another one, so it looks silent. */
export const channelHint = (channel: number) => `Check that the device’s MIDI channel is ${channel}.`;
