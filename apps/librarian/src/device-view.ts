/**
 * A device's screen (Librarian proposal §9): its banks and slots with names, Back up everything or the ticked
 * slots, progress per slot and a Stop button. A run is saved to the library, a partial one too, saying what it lacks.
 */
import { PROFILES_VERSION } from '@miditools/core';
import { h, unpluggedNotice } from '@miditools/ui';
import { channelHelp, deviceChannel, setDeviceChannel, usesChannel } from './channel';
import { BACKUP_RUNNING, BACKUP_SAVING, labelFor, resultHeading, shownNotes, state, type Ctx, type Device } from './common';
import { missingSlots, runBackup, type BackupResult, type SlotState } from './backup';
import { runSummary } from './summary';
import { DEMO_PROFILE } from './demo';
import type { KeyScreen } from './keys';
import { saveBackup } from './library';
import { makeBackup } from './mtlib';
import { restorableTypes } from './restore';
import { readableTypes, slotKey, slotsOf, typeWord, type ReadableType, type SlotRef } from './slots';

const STATE_TEXT: Record<SlotState | 'waiting', string> = {
  waiting: 'waiting',
  reading: 'reading…',
  retrying: 'asking again…',
  done: '✓ read',
  failed: '✗ failed',
  // The slot stays failed while the device is asked whether it is still there.
  checking: '✗ failed',
};

interface SlotCell {
  ref: SlotRef;
  box: HTMLInputElement;
  name: HTMLElement;
  state: HTMLElement;
  el: HTMLElement;
}

const capital = (s: string) => s[0]!.toUpperCase() + s.slice(1);

export class DeviceView implements KeyScreen {
  readonly el = h('div', { class: 'page device' });
  private readonly types: ReadableType[];
  private cells = new Map<string, SlotCell>();
  private stop: AbortController | null = null;
  /** Set while this screen blocks leaving (Ctx.blockLeaving), so only this screen lets go of its own block. */
  private locked = false;
  /** From a backup's start to its result, the save included; Stop exists only while it reads (`stop`). */
  private busy = false;
  private disposed = false;
  /** The device went away during this screen's life. */
  private unplugged = false;
  private unlisten: () => void = () => {};
  /** Called when what the keys do here changes (a run starts or ends, Restore… opens or closes). */
  onKeysChange: () => void = () => {};
  private readonly buttons = {
    all: h('button', { class: 'btn', type: 'button', onclick: () => void this.backUp(null) }, 'Back up everything'),
    selected: h('button', { class: 'btn', type: 'button', onclick: () => void this.backUp(this.ticked()) }, 'Back up selected'),
    stop: h('button', { class: 'btn', type: 'button', hidden: true, 'data-key': 'escape', onclick: () => this.stop?.abort() }, 'Stop'),
    restore: h('button', { class: 'btn', type: 'button', 'aria-expanded': 'false', 'aria-controls': 'restore-pick', onclick: () => void this.toggleRestore() }, 'Restore…'),
  };
  /**
   * Tool-bar group 4 (ui-conventions §8.5 #8): the page puts it in the shell's tool bar. Filled once the slots are
   * drawn, emptied when there is nothing to back up from; an empty tool bar is left out.
   */
  readonly tools = h('span', { class: 'lib-bar' });
  private restorePick = h('section', { class: 'restore-pick', id: 'restore-pick', hidden: true, 'aria-label': 'Restore from a backup' });
  private progress = h('div', { class: 'progress', role: 'status', 'aria-live': 'polite' });
  private result = h('div', { class: 'result', tabindex: -1 });
  private reminder = h('div', { class: 'reminder' });
  /** For a device whose SysEx carries its MIDI channel; null when its recipes don't. */
  private channel: HTMLSelectElement | null = null;

  constructor(readonly device: Device, private readonly ctx: Ctx) {
    this.types = device.profile ? readableTypes(device.profile) : [];
  }

  async init(): Promise<void> {
    const d = this.device;
    const p = d.profile;
    const head = [h('a', { class: 'back', href: '#/' }, '← Devices'), h('h2', {}, d.name)];
    if (!p) {
      this.el.replaceChildren(...head, state('No profile can back up this device yet', ['The Librarian needs a profile with a SysEx recipe for this device. Profiles are written and tested in the Profiles tool.'], { buttons: [{ label: 'Open Profiles', href: '/profiles/' }] }));
      return;
    }
    if (!d.ports) {
      this.el.replaceChildren(...head, state('No input for this device', ['The Librarian found where to send to this device, but no input with the same name to hear its answers. Connect its MIDI out to your interface too.']));
      return;
    }
    this.unlisten = this.ctx.onPortsChange(() => this.checkPlugged());
    // Names from the latest backup of this device, until this one reads them again.
    const latest = (await this.ctx.library().catch(() => [])).find((e) => e.manifest.device.profile === p.id && e.manifest.route === 'sysex');
    // Unplugged while the library loaded: the unplugged state is already on screen; don't paint the grid over it.
    if (this.disposed || this.unplugged) return;
    const known = new Map(latest?.manifest.items.map((i) => [slotKey(i), i.name]) ?? []);
    const channel = usesChannel(this.types) ? await deviceChannel(d) : null;
    if (this.disposed || this.unplugged) return;
    if (channel !== null) {
      const select = h(
        'select',
        { id: 'channel', 'aria-describedby': 'channel-help', onchange: () => setDeviceChannel(d, Number(select.value)) },
        Array.from({ length: 16 }, (_, i) => h('option', { value: String(i + 1), selected: i + 1 === channel }, String(i + 1))),
      );
      this.channel = select;
    }
    const checklist = shownNotes(p.storage?.checklist);
    this.el.replaceChildren(
      ...head,
      h('p', { class: 'dim' }, `${p.manufacturer} ${p.model}${d.firmware ? ` · firmware ${d.firmware}` : ''}${d.simulated ? ' · simulated in this page' : ''}`),
      ...(checklist.length ? [h('section', { class: 'checklist' }, h('h3', {}, 'Before you start'), h('ul', {}, checklist.map((c) => h('li', {}, c))))] : []),
      ...(this.channel ? [h('div', { class: 'actions channel' }, h('label', { for: 'channel' }, 'MIDI channel'), this.channel, h('span', { id: 'channel-help', class: 'dim' }, channelHelp(d)))] : []),
      this.restorePick,
      this.progress,
      this.result,
      this.reminder,
      ...this.types.map((t) => this.typeSection(t, known)),
    );
    this.tools.replaceChildren(...[this.buttons.all, this.buttons.selected, restorableTypes(p).length ? this.buttons.restore : null, this.buttons.stop].filter((b): b is HTMLButtonElement => !!b));
    this.updateSelected();
    this.onKeysChange();
  }

  /** Esc (ui-conventions §5.1): closes Restore…; else stops a run (the ticks are locked while it runs); else clears the ticks. */
  escape(): (() => void) | null {
    // Unplugged while idle, the screen is replaced: a Restore… left open is no longer there to close.
    if (!this.restorePick.hidden && this.el.contains(this.restorePick)) {
      return () => {
        const inside = this.restorePick.contains(document.activeElement);
        void this.toggleRestore();
        // During a run Restore… is off, so focus goes to Stop rather than to a disabled button.
        if (inside) (this.buttons.restore.disabled ? this.buttons.stop : this.buttons.restore).focus();
      };
    }
    const stop = this.stop;
    if (stop) return () => stop.abort();
    // Saving after the read: nothing to stop, and the ticks stay locked until the result.
    if (this.busy) return null;
    const ticked = [...this.cells.values()].filter((c) => c.box.checked);
    // Unplugged while idle, the grid is gone from the screen: nothing shown to clear.
    if (!ticked.length || !this.el.contains(ticked[0]!.el)) return null;
    return () => {
      for (const c of ticked) c.box.checked = false;
      this.updateSelected();
    };
  }

  escapeHint(): string {
    return this.restorePick.hidden ? 'clear' : 'close';
  }

  /** Ctrl/Cmd+A with focus in a bank (ui-conventions §5.2): ticks all its slots that can be ticked, not the page's text. */
  selectAll(target: Element | null): (() => void) | null {
    const bank = target?.closest('fieldset.bank');
    if (!bank || !this.el.contains(bank)) return null;
    const boxes = [...bank.querySelectorAll<HTMLInputElement>('.slot input[type=checkbox]')].filter((b) => !b.disabled);
    if (!boxes.length) return null;
    return () => {
      for (const b of boxes) b.checked = true;
      this.updateSelected();
    };
  }

  /**
   * Ctrl+A and Esc while Esc has something to close or clear. With nothing ticked and Restore… closed, Ctrl+A would be
   * the one hint, and a single hint is refused (ui-conventions §2.6): none then, as during a run, where Esc alone
   * (Stop) is left.
   */
  hints(): readonly string[] {
    if (!this.cells.size || this.busy || this.unplugged || this.disposed) return [];
    return !this.restorePick.hidden || this.ticked().length ? ['select-all', 'escape'] : [];
  }

  dispose(): void {
    this.disposed = true;
    this.unlisten();
    this.unlock();
    this.stop?.abort();
  }

  private lock(message: string): void {
    // A screen that is gone must not take the app's one block from the screen that replaced it.
    if (this.disposed) return;
    this.locked = true;
    this.ctx.blockLeaving(message);
  }

  private unlock(): void {
    if (!this.locked) return;
    this.locked = false;
    this.ctx.blockLeaving(null);
  }

  /** The device was unplugged: a running backup stops (and saves what it read); an idle screen says so at once. */
  private checkPlugged(): void {
    if (this.unplugged || this.ctx.isConnected(this.device)) return;
    this.unplugged = true;
    this.unlisten();
    if (this.stop) this.stop.abort();
    else {
      this.el.replaceChildren(h('a', { class: 'back', href: '#/' }, '← Devices'), h('h2', {}, this.device.name), unpluggedState());
      this.tools.replaceChildren();
      // Nothing was running, so nothing moves focus here: the notice line says it (ui-conventions §3.7).
      this.ctx.notify(unpluggedNotice(this.device.name, 'Plug it back in and open it again from the Devices screen.'), { until: this.device });
    }
    this.onKeysChange();
  }

  private typeSection(t: ReadableType, known: Map<string, string | null>): HTMLElement {
    const slots = slotsOf(t);
    const groups = t.banks ? t.banks.map((name, bank) => ({ legend: `Bank ${name}`, slots: slots.filter((s) => s.bank === bank) })) : [{ legend: capital(typeWord(t.type, 2)), slots }];
    return h(
      'section',
      { class: 'slots' },
      h('h3', {}, `${capital(typeWord(t.type, 2))} · ${slots.length} slot${slots.length === 1 ? '' : 's'}`),
      groups.map((g) =>
        h(
          'fieldset',
          { class: 'bank' },
          h('legend', {}, g.legend),
          h('div', { class: 'slot-grid' }, g.slots.map((ref) => this.cell(ref, known.get(slotKey(ref)) ?? null))),
        ),
      ),
    );
  }

  private cell(ref: SlotRef, name: string | null): HTMLElement {
    const label = labelFor(this.device.profile, ref);
    const box = h('input', { type: 'checkbox', onchange: () => this.updateSelected() });
    const nameEl = h('span', { class: 'slot-name' }, name ?? '—');
    const stateEl = h('span', { class: 'slot-state dim' }, '');
    const el = h('label', { class: 'slot', 'data-slot': label }, box, h('span', { class: 'slot-label num' }, label), nameEl, stateEl);
    this.cells.set(slotKey(ref), { ref, box, name: nameEl, state: stateEl, el });
    return el;
  }

  /** Restore…: this device's backups, newest first, each a way into the restore screen. */
  private async toggleRestore(): Promise<void> {
    const open = this.restorePick.hidden;
    this.restorePick.hidden = !open;
    this.buttons.restore.setAttribute('aria-expanded', String(open));
    this.onKeysChange();
    if (!open) return;
    const p = this.device.profile!;
    const mine = (await this.ctx.library().catch(() => [])).filter((e) => e.manifest.device.profile === p.id && e.manifest.route === 'sysex' && e.manifest.items.length);
    if (this.disposed) return;
    const key = encodeURIComponent(this.device.key);
    this.restorePick.replaceChildren(
      h('h3', {}, 'Restore from a backup'),
      mine.length
        ? h(
            'ul',
            { class: 'plain' },
            mine.map((e) => {
              const n = e.manifest.items.length;
              const tags = e.manifest.tags.length ? ` · ${e.manifest.tags.join(', ')}` : '';
              return h('li', {}, h('a', { href: `#/restore/${encodeURIComponent(e.id)}/${key}` }, `${new Date(e.manifest.created).toLocaleString()} · ${n} ${typeWord(e.manifest.items[0]!.type, n)}${tags}`));
            }),
          )
        : h('p', { class: 'dim' }, 'There is no backup of this device in the library yet. Back it up first.'),
    );
  }

  private ticked(): SlotRef[] {
    return [...this.cells.values()].filter((c) => c.box.checked).map((c) => c.ref);
  }

  private updateSelected(): void {
    const n = this.ticked().length;
    this.buttons.selected.textContent = n ? `Back up selected (${n})` : 'Back up selected';
    this.buttons.selected.disabled = !n || this.busy || this.unplugged;
    this.onKeysChange();
  }

  /** `stoppable` false: the save, with the start buttons still off and no Stop. */
  private setRunning(running: boolean, stoppable = running): void {
    // Once the device is gone there is nothing to back up from until it is opened again.
    this.buttons.all.disabled = running || this.unplugged;
    this.buttons.restore.disabled = running || this.unplugged;
    this.buttons.stop.hidden = !stoppable;
    for (const c of this.cells.values()) c.box.disabled = running;
    if (this.channel) this.channel.disabled = running;
    this.updateSelected();
  }

  private async backUp(only: SlotRef[] | null): Promise<void> {
    const d = this.device;
    if (this.busy || !d.ports || !d.profile) return;
    const slots = only ?? this.types.flatMap(slotsOf);
    if (!slots.length) return;
    this.busy = true;
    const stop = (this.stop = new AbortController());
    // Until the result shows, saving included: leaving would drop what was read (PM ruling, #7).
    this.lock(BACKUP_RUNNING);
    try {
      this.result.replaceChildren();
      for (const c of this.cells.values()) {
        const inRun = slots.some((s) => slotKey(s) === slotKey(c.ref));
        c.state.textContent = inRun ? STATE_TEXT.waiting : '';
        c.el.dataset.state = inRun ? 'waiting' : '';
      }
      this.setRunning(true);
      this.buttons.stop.focus();
      const bar = h('progress', { max: slots.length, value: 0 });
      const line = h('span', {}, '');
      this.progress.replaceChildren(line, bar);
      let r: BackupResult;
      try {
        r = await runBackup(d.ports, this.types, slots, {
          deviceId: d.deviceId,
          channel: this.channelUsed(),
          clock: this.ctx.clock,
          timeoutMs: this.ctx.replyTimeoutMs(),
          signal: stop.signal,
          askIdentity: !!d.profile.identity.identity_reply,
          onProgress: (p) => {
            const c = this.cells.get(slotKey(p.ref));
            if (c) {
              c.state.textContent = STATE_TEXT[p.state];
              c.el.dataset.state = p.state;
              if (p.state === 'done') c.name.textContent = p.detail ?? '—';
              if (p.state === 'failed' || p.state === 'retrying') c.el.title = p.detail ?? '';
            }
            bar.value = p.index + (p.state === 'done' || p.state === 'failed' || p.state === 'checking' ? 1 : 0);
            line.textContent =
              p.state === 'checking'
                ? `No answer for three slots: checking the device… · ${p.index + 1} of ${p.total}`
                : `${p.state === 'retrying' ? 'Asking again for' : 'Reading'} ${typeWord(p.ref.type)} ${labelFor(d.profile, p.ref)} · ${p.index + 1} of ${p.total}`;
          },
        });
      } catch (e) {
        this.progress.replaceChildren();
        this.result.replaceChildren(state('The backup could not run', [e instanceof Error ? e.message : String(e)]));
        this.focusResult();
        return;
      }
      // Stop goes, and with it the message that says to use it.
      this.stop = null;
      this.setRunning(true, false);
      this.lock(BACKUP_SAVING);
      this.progress.replaceChildren();
      // Leaving the screen stops the run; what was read is still saved.
      await this.finish(r, slots);
    } finally {
      this.stop = null;
      this.busy = false;
      this.setRunning(false);
      this.unlock();
    }
  }

  /** The channel the requests carry; undefined for a device whose recipes have none. */
  private channelUsed(): number | undefined {
    return this.channel ? Number(this.channel.value) : undefined;
  }

  private focusResult(): void {
    if (this.disposed) return;
    const heading = resultHeading(this.result);
    // A heading takes focus only with a tabindex; -1 keeps it out of the Tab order.
    heading?.setAttribute('tabindex', '-1');
    (heading ?? this.result).focus();
  }

  private async finish(r: BackupResult, slots: SlotRef[]): Promise<void> {
    const d = this.device;
    const p = d.profile!;
    const sum = runSummary(r, slots, (s) => labelFor(p, s), { unplugged: this.unplugged, checklist: shownNotes(p.storage?.checklist), channel: this.channelUsed() });
    // Tick the failed slots, ready for another try.
    for (const c of this.cells.values()) c.box.checked = r.failed.some((f) => slotKey(f) === slotKey(c.ref));
    this.updateSelected();
    let saved: string | null = null;
    if (sum.save) {
      const backup = await makeBackup({
        created: new Date().toISOString(),
        device: { profile: p.id, manufacturer: p.manufacturer, model: p.model, ...(d.firmware ? { firmware: d.firmware } : {}), ...(p.id === DEMO_PROFILE.id ? {} : { profileVersion: PROFILES_VERSION }) },
        route: 'sysex',
        done: r.done,
        failed: missingSlots(r, this.unplugged ? 'not read: the device was unplugged' : undefined),
      });
      try {
        saved = await saveBackup(backup);
      } catch (e) {
        this.result.replaceChildren(state('The backup could not be saved', ['This browser refused to store it (private window, or storage full).', e instanceof Error ? e.message : String(e)]));
        this.focusResult();
        return;
      }
    }
    if (this.disposed) return;
    this.result.replaceChildren(state(sum.title, sum.lines, { buttons: saved ? [{ label: 'Open in the library', href: `#/backup/${encodeURIComponent(saved)}` }] : [] }));
    this.focusResult();
    if (saved) this.reminder.replaceChildren(this.ctx.exportReminder());
  }
}

/** The designed state for a device that is no longer connected. */
function unpluggedState(): HTMLElement {
  return state('Device unplugged', ['This device is no longer connected. Plug it back in, or pick another on the Devices screen.'], { buttons: [{ label: '← Devices', href: '#/' }] });
}
