/**
 * The Restore screen (Librarian proposal §9, §11): pick the sounds of a backup and where each goes, check what will
 * change (the device is read first: that read is the safety backup), confirm, then write with progress, a Stop button
 * and a result that says what was written and verified, written but not verified, and not written.
 */
import { PROFILES_VERSION } from '@miditools/core';
import type { DeviceProfile } from '@miditools/core';
import { h, unpluggedNotice } from '@miditools/ui';
import { deviceChannel, usesChannel } from './channel';
import { labelFor, resultHeading, state, type Ctx, type Device } from './common';
import { DEMO_PROFILE } from './demo';
import { loadBackup, OLD_CARD_TEXT, saveBackup } from './library';
import type { Backup } from './mtlib';
import {
  backupSources,
  commitRestore,
  firmwareUnchecked,
  planProblems,
  prepareRestore,
  restorableTypes,
  SAFETY_TAG,
  untestedRecipe,
  type DryRunRow,
  type Prepared,
  type RestoreOutcome,
  type RestoreSource,
} from './restore';
import { channelHint, tally } from './summary';
import { slotKey, slotsOf, typeWord, type ReadableType, type SlotRef } from './slots';

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const when = (iso: string) => new Date(iso).toLocaleString();

interface Row {
  source: RestoreSource;
  box: HTMLInputElement;
  target: HTMLSelectElement;
}

export class RestoreView {
  readonly el = h('div', { class: 'page restore' });
  private dev: Device | null = null;
  private profile: DeviceProfile | null = null;
  private types: ReadableType[] = [];
  private backup: Backup | null = null;
  private rows: Row[] = [];
  private all: HTMLInputElement | null = null;
  private stop: AbortController | null = null;
  private prepared: Prepared | null = null;
  private disposed = false;
  private unplugged = false;
  /** The MIDI channel the device's SysEx carries, as picked on its screen; undefined when its recipes have none. */
  private channel: number | undefined;
  private unlisten: () => void = () => {};
  private readonly check = h('button', { class: 'btn', type: 'button', onclick: () => void this.dryRun() }, 'Check what will change');
  private readonly stopBtn = h('button', { class: 'btn', type: 'button', hidden: true, 'data-key': 'escape', onclick: () => this.stop?.abort() }, 'Stop');
  private readonly problems = h('div', { role: 'alert' });
  private readonly progress = h('div', { class: 'progress', role: 'status', 'aria-live': 'polite' });
  private readonly dry = h('section', { class: 'dry-run' });
  private readonly result = h('div', { class: 'result', tabindex: -1 });

  constructor(
    private readonly ctx: Ctx,
    private readonly backupId: string,
    private readonly deviceKey?: string,
  ) {}

  private label = (r: SlotRef) => `${typeWord(r.type)} ${labelFor(this.profile, r)}`;

  async init(): Promise<void> {
    const back = h('a', { class: 'back', href: `#/backup/${encodeURIComponent(this.backupId)}` }, '← Backup');
    const loaded = await loadBackup(this.backupId);
    if (this.disposed) return;
    if (!('backup' in loaded)) {
      this.el.replaceChildren(h('a', { class: 'back', href: '#/library' }, '← Library'), state('This backup can’t be opened', [loaded.problem === 'missing' ? 'It is no longer in the library.' : loaded.problem === 'old-card' ? OLD_CARD_TEXT : 'Its record in this browser’s storage can’t be read.'], { level: 2 }));
      return;
    }
    const b = (this.backup = loaded.backup);
    const m = b.manifest;
    const model = `${m.device.manufacturer} ${m.device.model}`;
    const fits = (d: Device) => d.state === 'found' && !!d.ports && d.profile?.id === m.device.profile;
    const d = this.ctx.devices().find((x) => x.key === this.deviceKey && fits(x)) ?? this.ctx.devices().find(fits) ?? null;
    if (!d) {
      this.el.replaceChildren(back, h('h2', {}, `Restore · ${model}`), state(`Connect the ${model} to restore`, ['A restore writes into the device, so it must be connected both ways (MIDI in and out) and recognised on the Devices screen.'], { link: h('a', { class: 'btn', href: '#/' }, 'Devices') }));
      return;
    }
    this.dev = d;
    this.profile = d.profile;
    this.types = restorableTypes(d.profile!);
    if (m.route !== 'sysex' || !this.types.length) {
      this.el.replaceChildren(back, h('h2', {}, `Restore · ${d.name}`), state('This device can’t be restored from here', ['Its profile has no recipe to write sounds back over SysEx, so the Librarian can only back it up.']));
      return;
    }
    const { sources, unusable } = await backupSources(b, this.types);
    this.channel = usesChannel(this.types) ? await deviceChannel(d) : undefined;
    if (this.disposed) return;
    this.unlisten = this.ctx.onPortsChange(() => this.checkPlugged());
    const slotOptions = (t: SlotRef['type']) => slotsOf(this.types.find((x) => x.type === t)!);
    this.rows = sources.map((source) => {
      const box = h('input', { type: 'checkbox', checked: true, 'aria-label': `Restore ${this.label(source)}`, onchange: () => this.changed() });
      const target = h(
        'select',
        { 'aria-label': `Where ${this.label(source)} goes`, onchange: () => this.changed() },
        slotOptions(source.type).map((s) => h('option', { value: slotKey(s), selected: slotKey(s) === slotKey(source) }, labelFor(this.profile, s))),
      );
      return { source, box, target };
    });
    const all = (this.all = h('input', { type: 'checkbox', checked: true, 'aria-label': 'Restore all', onchange: () => (this.rows.forEach((r) => (r.box.checked = all.checked)), this.changed()) }));
    this.el.replaceChildren(
      back,
      h('h2', {}, `Restore · ${d.name}`),
      h('p', { class: 'dim' }, `From the backup of ${when(m.created)}${m.note ? ` · ${m.note}` : ''}${m.tags.length ? ` · tags: ${m.tags.join(', ')}` : ''}`),
      ...(this.channel !== undefined ? [h('p', { class: 'channel-used' }, `Uses MIDI channel ${this.channel}, set on the device screen.`)] : []),
      h('p', {}, 'Tick what to restore. Each goes back to its own slot unless you pick another. Nothing is written until you have seen what will change and confirmed.'),
      ...(unusable.length ? [state('Some slots of this backup can’t be restored', unusable.map((u) => `${this.label(u)}: ${u.reason}.`))] : []),
      h(
        'table',
        { class: 'grid', 'aria-label': 'Sounds to restore' },
        h('thead', {}, h('tr', {}, h('th', {}, all), h('th', {}, 'From the backup'), h('th', {}, 'Name'), h('th', {}, 'Into slot'))),
        h(
          'tbody',
          {},
          this.rows.map((r) => h('tr', {}, h('td', {}, r.box), h('td', { class: 'num' }, this.label(r.source)), h('td', {}, r.source.name ?? '—'), h('td', {}, r.target))),
        ),
      ),
      h('div', { class: 'actions' }, this.check, this.stopBtn),
      this.problems,
      this.progress,
      this.dry,
      this.result,
    );
    this.changed();
  }

  /** Esc (ui-conventions §5.1) stops a running restore, as Stop does. */
  escape(): (() => void) | null {
    const stop = this.stop;
    return stop ? () => stop.abort() : null;
  }

  dispose(): void {
    this.disposed = true;
    this.unlisten();
    if (this.stop) this.ctx.blockLeaving(null);
    this.stop?.abort();
  }

  private checkPlugged(): void {
    if (this.unplugged || !this.dev || this.ctx.isConnected(this.dev)) return;
    this.unplugged = true;
    this.unlisten();
    if (this.stop) this.stop.abort();
    else {
      this.dry.replaceChildren();
      this.result.replaceChildren(state('Device unplugged', ['The device is no longer connected, so nothing can be restored. Plug it back in and open it again from the Devices screen.']));
      // Nothing was running, so nothing moves focus here: the notice line says it (ui-conventions §3.7).
      this.ctx.notify(unpluggedNotice(this.dev.name, 'Plug it back in and open it again from the Devices screen.'), this.dev);
    }
    this.setBusy(false);
  }

  private entries() {
    return this.rows
      .filter((r) => r.box.checked)
      .map((r) => {
        const [type, bank, slot] = r.target.value.split(':');
        return { source: r.source, target: { type: type as SlotRef['type'], slot: Number(slot), ...(bank !== '-' ? { bank: Number(bank) } : {}) } };
      });
  }

  /** Any change to what goes where throws the dry run away: it must be checked again. */
  private changed(): void {
    this.prepared = null;
    this.dry.replaceChildren();
    const entries = this.entries();
    const problems = planProblems(entries, this.types, this.label);
    this.problems.replaceChildren(...(problems.length ? [state('This can’t be restored as picked', problems)] : []));
    this.check.disabled = !entries.length || problems.length > 0 || !!this.stop || this.unplugged;
  }

  private setBusy(busy: boolean): void {
    this.stopBtn.hidden = !busy;
    this.check.disabled = busy || this.unplugged || !this.entries().length;
    if (this.all) this.all.disabled = busy;
    for (const r of this.rows) {
      r.box.disabled = busy;
      r.target.disabled = busy;
    }
    for (const el of this.dry.querySelectorAll<HTMLInputElement | HTMLButtonElement>('input, button')) el.disabled = busy || this.unplugged;
    if (!busy) this.syncWrite();
  }

  private focus(el: HTMLElement): void {
    if (this.disposed) return;
    const heading = resultHeading(el);
    heading?.setAttribute('tabindex', '-1');
    (heading ?? el).focus();
  }

  /** Step 1: read the device (the safety backup) and show what will change. */
  private async dryRun(): Promise<void> {
    const d = this.dev!;
    const p = this.profile!;
    if (this.stop || !d.ports) return;
    const entries = this.entries();
    const untested = untestedRecipe(p, [...new Set(entries.map((e) => e.target.type))]);
    const stop = (this.stop = new AbortController());
    this.result.replaceChildren();
    this.dry.replaceChildren();
    this.setBusy(true);
    this.stopBtn.focus();
    const line = h('span', {}, '');
    const bar = h('progress', { max: 1, value: 0 });
    this.progress.replaceChildren(line, bar);
    let prepared: Prepared;
    try {
      prepared = await prepareRestore(d.ports, this.types, entries, {
        untested,
        deviceId: d.deviceId,
        channel: this.channel,
        clock: this.ctx.clock,
        timeoutMs: this.ctx.replyTimeoutMs(),
        signal: stop.signal,
        askIdentity: !!p.identity.identity_reply,
        onProgress: (x) => {
          bar.max = x.total;
          bar.value = x.index + (x.state === 'done' || x.state === 'failed' ? 1 : 0);
          line.textContent = `Backing up ${typeWord(x.ref.type)} ${labelFor(p, x.ref)} first · ${x.index + 1} of ${x.total}`;
        },
      });
    } catch (e) {
      this.stop = null;
      this.progress.replaceChildren();
      this.setBusy(false);
      this.result.replaceChildren(state('The device could not be read', [message(e), 'Nothing was written.']));
      this.focus(this.result);
      return;
    }
    this.stop = null;
    this.progress.replaceChildren();
    if (this.disposed) return;
    this.prepared = prepared;
    this.showDryRun(prepared);
    this.setBusy(false);
    this.focus(this.dry);
  }

  private showDryRun(pr: Prepared): void {
    const d = this.dev!;
    const p = this.profile!;
    if (pr.end === 'stopped') {
      this.dry.replaceChildren(state(this.unplugged ? 'Device unplugged' : 'Checking stopped', ['Nothing was written.']));
      return;
    }
    if (pr.end === 'blocked') {
      const n = pr.blocked.length;
      this.dry.replaceChildren(
        state('The restore can’t start', [
          `The device did not give up ${pr.blocked.map((b) => `${this.label(b)} (${b.reason})`).join(', ')}, so ${n === 1 ? 'that slot' : 'those slots'} can’t be backed up first. A restore never writes a slot without a backup of it.`,
          'Nothing was written. Check that the device is connected both ways and allows SysEx dumps, then check again.',
          ...(this.channel !== undefined ? [channelHint(this.channel)] : []),
        ]),
      );
      return;
    }
    const changes = pr.dryRun.filter((r) => r.change === 'change');
    const same = pr.dryRun.filter((r) => r.change === 'same');
    const moved = (r: DryRunRow) => slotKey(r.source) !== slotKey(r.target);
    const coverTypes = [...new Set(pr.cover.map((c) => c.type))];
    const safetyLine = pr.untested
      ? `Before writing, every ${coverTypes.map((t) => typeWord(t)).join(' and every ')} on the device (${pr.cover.length} slots) is saved in the library, tagged “${SAFETY_TAG}”.`
      : `Before writing, the slots below are saved in the library as they are now, tagged “${SAFETY_TAG}”.`;
    const parts: HTMLElement[] = [h('h3', {}, 'What will change')];
    if (changes.length) {
      parts.push(
        h(
          'table',
          { class: 'grid', 'aria-label': 'Slots that will change' },
          h('thead', {}, h('tr', {}, h('th', {}, 'Slot'), h('th', {}, 'On the device now'), h('th', {}, 'After the restore'))),
          h(
            'tbody',
            {},
            changes.map((r) =>
              h('tr', {}, h('td', { class: 'num' }, this.label(r.target)), h('td', {}, r.now.name ?? '(no name)'), h('td', {}, `${r.source.name ?? '(no name)'}${moved(r) ? ` (from ${labelFor(p, r.source)})` : ''}`)),
            ),
          ),
        ),
      );
    }
    if (same.length) parts.push(h('p', { class: 'dim same' }, `${same.length} slot${same.length === 1 ? '' : 's'} already hold${same.length === 1 ? 's' : ''} the same sound and ${same.length === 1 ? 'is' : 'are'} left alone: ${same.map((r) => labelFor(p, r.target)).join(', ')}.`));
    if (!changes.length) {
      parts.push(state('Nothing to restore', ['Every slot picked already holds the sound from the backup. Nothing will be written.']));
      this.dry.replaceChildren(...parts);
      return;
    }
    parts.push(h('p', {}, safetyLine));
    const extra: HTMLElement[] = [];
    if (pr.untested) {
      extra.push(
        h(
          'label',
          { class: 'confirm-extra' },
          h('input', { type: 'checkbox', onchange: () => this.syncWrite() }),
          ' This device’s restore recipe has not been checked on hardware, so a write could land in the wrong slot. Every slot is backed up first and each write is read back. Restore anyway.',
        ),
      );
    }
    if (firmwareUnchecked(p, d.firmware)) {
      extra.push(
        h(
          'label',
          { class: 'confirm-extra' },
          h('input', { type: 'checkbox', onchange: () => this.syncWrite() }),
          p.identity.firmware?.trim()
            ? ` The device reports firmware ${d.firmware}; its profile was checked with: ${p.identity.firmware}. Restore anyway.`
            : ` The device reports firmware ${d.firmware}; this profile names no firmware it was checked with. Restore anyway.`,
        ),
      );
    }
    const n = changes.length;
    const write = h('button', { class: 'btn write', type: 'button', onclick: () => void this.commit() }, `Restore ${n} ${typeWord(changes[0]!.target.type, n)}`);
    parts.push(...extra, h('div', { class: 'actions' }, write));
    this.dry.replaceChildren(...parts);
    this.syncWrite();
  }

  /** The write button is on only when every extra confirmation is ticked. */
  private syncWrite(): void {
    const write = this.dry.querySelector<HTMLButtonElement>('button.write');
    if (!write) return;
    const boxes = [...this.dry.querySelectorAll<HTMLInputElement>('.confirm-extra input')];
    write.disabled = !!this.stop || this.unplugged || !boxes.every((b) => b.checked);
  }

  /** Step 2: save the safety backup, write, read back. */
  private async commit(): Promise<void> {
    const d = this.dev!;
    const p = this.profile!;
    const pr = this.prepared;
    if (this.stop || !pr || pr.end !== 'ready' || !d.ports) return;
    const stop = (this.stop = new AbortController());
    this.ctx.blockLeaving('A restore is running: stop it first.');
    this.setBusy(true);
    this.stopBtn.focus();
    const line = h('span', {}, '');
    const bar = h('progress', { max: 1, value: 0 });
    this.progress.replaceChildren(line, bar);
    const m = this.backup!.manifest;
    let out: RestoreOutcome;
    try {
      out = await commitRestore(d.ports, this.types, pr, {
        save: (b) => saveBackup(b),
        device: { profile: p.id, manufacturer: p.manufacturer, model: p.model, ...(d.firmware ? { firmware: d.firmware } : {}), ...(p.id === DEMO_PROFILE.id ? {} : { profileVersion: PROFILES_VERSION }) },
        created: new Date().toISOString(),
        note: `Made before restoring from the backup of ${when(m.created)}.`,
        deviceId: d.deviceId,
        channel: this.channel,
        clock: this.ctx.clock,
        timeoutMs: this.ctx.replyTimeoutMs(),
        signal: stop.signal,
        onProgress: (x) => {
          bar.max = x.total;
          bar.value = x.index + (x.state === 'verified' || x.state === 'unverified' ? 1 : 0);
          const what = this.label(x.row.target);
          const verb = x.state === 'writing' ? 'Writing' : x.state === 'retrying' ? 'Writing again' : x.state === 'checking' ? 'Reading back' : 'Done with';
          line.textContent = `${verb} ${what} · ${x.index + 1} of ${x.total}`;
        },
      });
    } catch (e) {
      this.stop = null;
      this.ctx.blockLeaving(null);
      this.progress.replaceChildren();
      this.setBusy(false);
      this.result.replaceChildren(state('The restore could not run', [message(e)]));
      this.focus(this.result);
      return;
    }
    this.stop = null;
    this.ctx.blockLeaving(null);
    this.progress.replaceChildren();
    // Written once is enough to make this dry run stale.
    this.prepared = null;
    this.dry.replaceChildren();
    this.setBusy(false);
    if (this.disposed) return;
    this.showResult(out);
    this.focus(this.result);
    if (out.safetyId) this.result.append(this.ctx.exportReminder());
  }

  private showResult(out: RestoreOutcome): void {
    const list = (rows: { target: SlotRef }[]) => rows.map((r) => this.label(r.target)).join(', ');
    const lines: string[] = [];
    if (out.verified.length) lines.push(`Written and verified: ${list(out.verified)}.`);
    if (out.unverified.length) lines.push(`Written but not verified: ${out.unverified.map((u) => `${this.label(u.row.target)} (${u.reason})`).join(', ')}.`);
    if (out.notWritten.length) lines.push(`Not written: ${list(out.notWritten)}.`);
    if (out.unchanged.length) lines.push(`Left alone, already the same: ${list(out.unchanged)}.`);
    const safety = out.safetyId ? h('a', { class: 'btn', href: `#/backup/${encodeURIComponent(out.safetyId)}` }, 'Open the backup made before') : undefined;
    const safetyLine = `The device as it was just before is in the library, tagged “${SAFETY_TAG}”: restore from it to put things back.`;
    let title: string;
    if (out.end === 'not-saved') {
      title = 'The backup before restoring could not be saved';
      lines.unshift('This browser refused to store it (private window, or storage full), so nothing was written.', ...(out.saveError ? [out.saveError] : []));
    } else if (out.end === 'failed' && out.error) {
      title = `Restore stopped at ${this.label(out.failedAt!.row.target)}: the MIDI port refused it`;
      lines.unshift(`${this.label(out.failedAt!.row.target)}: ${out.failedAt!.reason}. Check that the device is still connected.`);
      lines.push(safetyLine);
    } else if (out.end === 'failed') {
      title = `Restore stopped: ${this.label(out.failedAt!.row.target)} did not verify`;
      lines.unshift(`${this.label(out.failedAt!.row.target)} could not be verified after two tries: ${out.failedAt!.reason}. The restore stopped there.`);
      lines.push(safetyLine);
    } else if (out.end === 'stopped') {
      title = this.unplugged ? 'Device unplugged' : 'Restore stopped';
      if (this.unplugged) lines.unshift('The device was disconnected during the restore, so it stopped.');
      lines.push(safetyLine);
    } else if (out.unverified.length) {
      title = `${tally(out.verified.map((r) => r.target).concat(out.unverified.map((u) => u.row.target)))} written`;
      lines.push(safetyLine);
    } else {
      title = `${tally(out.verified.map((r) => r.target))} restored and verified`;
      lines.push(safetyLine);
    }
    this.result.replaceChildren(state(title, lines, { link: safety }));
  }
}
