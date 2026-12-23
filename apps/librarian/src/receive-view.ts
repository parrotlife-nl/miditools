/**
 * A receive-only device's screen (Librarian proposal §6, user goal 3): open a .syx file, see it checked, confirm and
 * send it, paced. Nothing is read back, and the screen says so. What was sent is kept in the library, so the library
 * of a device without MIDI out lives on the computer; anything kept there can be sent again from here.
 */
import { PROFILES_VERSION } from '@miditools/core';
import { h, unpluggedNotice } from '@miditools/ui';
import { resultHeading, shownNotes, state, type Ctx, type Device } from './common';
import { DEMO_FM_PROFILE } from './demo';
import { isDx7VoiceRecipe } from './dx7';
import { loadBackup, saveBackup, type LibraryEntry } from './library';
import { makeBackup } from './mtlib';
import { checkSyx, keptLoadable, libraryItems, LoadError, messagesFor, receiveOnlyTypes, sendMessages, type Loadable, type ReceiveOnlyType } from './receive-only';
import { untestedRecipe } from './restore';
import { typeWord } from './slots';

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export class ReceiveView {
  readonly el = h('div', { class: 'page receive' });
  private readonly t: ReceiveOnlyType;
  private stop: AbortController | null = null;
  private disposed = false;
  private unplugged = false;
  private unlisten: () => void = () => {};
  private readonly channel = h('select', { id: 'channel', 'aria-label': 'MIDI channel' }, Array.from({ length: 16 }, (_, i) => h('option', { value: String(i + 1) }, String(i + 1))));
  private readonly file = h('input', { type: 'file', accept: '.syx', id: 'syx', class: 'sr-only' });
  private readonly stopBtn = h('button', { class: 'btn', type: 'button', hidden: true, 'data-key': 'escape', onclick: () => this.stop?.abort() }, 'Stop');
  private readonly loaded = h('section', { class: 'loaded' });
  private readonly progress = h('div', { class: 'progress', role: 'status', 'aria-live': 'polite' });
  private readonly result = h('div', { class: 'result', tabindex: -1 });
  private readonly kept = h('section', { class: 'kept' });

  constructor(
    readonly device: Device,
    private readonly ctx: Ctx,
  ) {
    this.t = receiveOnlyTypes(device.profile!)[0]!;
  }

  private get model(): string {
    return this.device.profile!.model;
  }

  async init(): Promise<void> {
    const d = this.device;
    const p = d.profile!;
    this.unlisten = this.ctx.onPortsChange(() => this.checkPlugged());
    this.file.addEventListener('change', () => void this.open());
    this.el.replaceChildren(
      h('a', { class: 'back', href: '#/' }, '← Devices'),
      h('h2', {}, d.name),
      h('p', { class: 'dim' }, `${p.manufacturer} ${p.model} · receives ${typeWord(this.t.type, 2)} only${d.simulated ? ' · simulated in this page' : ''}`),
      state('Nothing is read back from this device', [
        `The ${this.model} has no MIDI out: the Librarian can send to it, but nothing is read back, so it can’t check what the device stored and can’t back it up.`,
        'Everything you send is kept in the library on this computer, so you can send it again.',
      ]),
      ...shownNotes(this.t.route.notes).map((n) => h('p', { class: 'dim' }, n)),
      h('div', { class: 'actions' }, h('label', { for: 'channel' }, 'MIDI channel'), this.channel, h('label', { class: 'btn', for: 'syx' }, 'Open a .syx file…'), this.file, this.stopBtn),
      this.loaded,
      this.progress,
      this.result,
      this.kept,
    );
    await this.listKept();
  }

  /** Esc (ui-conventions §5.1) stops a running send, as Stop does. */
  escape(): (() => void) | null {
    const stop = this.stop;
    return stop ? () => stop.abort() : null;
  }

  dispose(): void {
    this.disposed = true;
    this.unlisten();
    this.stop?.abort();
  }

  private checkPlugged(): void {
    if (this.unplugged || this.ctx.isConnected(this.device)) return;
    this.unplugged = true;
    this.unlisten();
    if (this.stop) this.stop.abort();
    else {
      this.loaded.replaceChildren();
      this.result.replaceChildren(state('Device unplugged', ['The device is no longer connected. Plug it back in and open it again from the Devices screen.']));
      // Nothing was running, so nothing moves focus here: the notice line says it (ui-conventions §3.7).
      this.ctx.notify(unpluggedNotice(this.device.name, 'Plug it back in and open it again from the Devices screen.'), { until: this.device });
    }
  }

  private async open(): Promise<void> {
    const f = this.file.files?.[0];
    this.file.value = '';
    if (!f || this.stop) return;
    this.result.replaceChildren();
    let l: Loadable;
    try {
      l = checkSyx(this.t, new Uint8Array(await f.arrayBuffer()), f.name);
    } catch (e) {
      if (!(e instanceof LoadError)) throw e;
      this.loaded.replaceChildren(state('This file can’t be sent', [`${f.name}: ${e.message}`, 'Nothing was sent.']));
      this.focus(this.loaded);
      return;
    }
    this.offer(l, f.name, true);
  }

  /** Shows what a checked file holds and the confirm to send it; `keep` saves it to the library once sent. */
  private offer(l: Loadable, from: string, keep: boolean): void {
    if (this.disposed) return;
    const p = this.device.profile!;
    const n = l.items.length;
    const what = l.kind === 'bank' ? `A bank of ${n} ${typeWord(l.type, n)}` : `One ${typeWord(l.type)}${l.items[0]!.name ? `: ${l.items[0]!.name}` : ''}`;
    const extra = untestedRecipe(p, [l.type])
      ? h(
          'label',
          { class: 'confirm-extra' },
          h('input', { type: 'checkbox', onchange: () => sync() }),
          ` This device’s recipe has not been checked on hardware. Send anyway.`,
        )
      : null;
    const overwrite =
      l.kind === 'bank'
        ? `Sending a bank replaces the ${n} ${typeWord(l.type, n)} in the ${this.model}’s memory.`
        : `Sending one ${typeWord(l.type)} sets the one being played; storing it in a memory slot is done on the device.`;
    const send = h('button', { class: 'btn write', type: 'button', onclick: () => void this.send(l, keep) }, l.kind === 'bank' ? `Send the bank to the ${this.model}` : `Send the ${typeWord(l.type)} to the ${this.model}`);
    const sync = () => {
      send.disabled = !!this.stop || this.unplugged || !!(extra && !extra.querySelector('input')!.checked);
    };
    this.loaded.replaceChildren(
      h('h3', {}, `${what}, checked`),
      h('p', { class: 'dim' }, `${from} · the format is right and its checksum adds up.`),
      ...(n > 1 ? [h('ol', { class: 'names', 'aria-label': `${typeWord(l.type, 2)} in the file` }, l.items.map((i) => h('li', {}, i.name ?? '—')))] : []),
      h('p', {}, overwrite),
      // A DX7 message carries its channel in byte 3; what is sent follows the channel picked here.
      ...(isDx7VoiceRecipe(this.t.recipe)
        ? [h('p', { class: 'dim channel-note' }, `The copy sent to the ${this.model} carries the MIDI channel picked above, in its third byte. The file kept in the library stays exactly as it came in.`)]
        : []),
      ...(extra ? [extra] : []),
      h('div', { class: 'actions' }, send),
    );
    sync();
    this.focus(this.loaded);
  }

  private focus(el: HTMLElement): void {
    if (this.disposed) return;
    const heading = resultHeading(el);
    heading?.setAttribute('tabindex', '-1');
    (heading ?? el).focus();
  }

  private async send(l: Loadable, keep: boolean): Promise<void> {
    const out = this.device.output;
    if (this.stop || !out) return;
    const p = this.device.profile!;
    let messages: Uint8Array[];
    try {
      messages = messagesFor(this.t, l, Number(this.channel.value));
    } catch (e) {
      this.result.replaceChildren(state('This can’t be sent', [message(e)]));
      this.focus(this.result);
      return;
    }
    const stop = (this.stop = new AbortController());
    this.ctx.blockLeaving('Sending is running: stop it first.');
    for (const b of this.loaded.querySelectorAll<HTMLInputElement | HTMLButtonElement>('input, button')) b.disabled = true;
    this.stopBtn.hidden = false;
    this.stopBtn.focus();
    this.progress.replaceChildren(h('span', {}, `Sending to the ${this.model}…`));
    let r;
    try {
      r = await sendMessages(out, messages, { paceMs: this.t.recipe.pace_ms, clock: this.ctx.clock, signal: stop.signal });
    } catch (e) {
      r = null;
      this.result.replaceChildren(state('Sending failed', [message(e)]));
    }
    this.stop = null;
    this.ctx.blockLeaving(null);
    this.stopBtn.hidden = true;
    this.progress.replaceChildren();
    this.loaded.replaceChildren();
    if (!r || this.disposed) return;
    const what = l.kind === 'bank' ? `the bank of ${l.items.length} ${typeWord(l.type, l.items.length)}` : `the ${typeWord(l.type)}`;
    if (r.end === 'stopped') {
      this.result.replaceChildren(state(this.unplugged ? 'Device unplugged' : 'Sending stopped', [r.sent ? `${r.sent} of ${r.total} messages were sent.` : `Nothing was sent.`]));
      this.focus(this.result);
      return;
    }
    let keptId: string | null = null;
    let keepError = '';
    if (keep) {
      try {
        const b = await makeBackup({
          created: new Date().toISOString(),
          device: { profile: p.id, manufacturer: p.manufacturer, model: p.model, ...(p.id === DEMO_FM_PROFILE.id ? {} : { profileVersion: PROFILES_VERSION }) },
          route: 'receive_only',
          done: libraryItems(this.t, l),
          failed: [],
          originals: l.original ? [l.original] : [],
          note: l.kind === 'bank' ? `Sent as a bank of ${l.items.length}.` : 'Sent as one sound.',
        });
        keptId = await saveBackup(b);
      } catch (e) {
        keepError = message(e);
      }
    }
    if (this.disposed) return;
    this.result.replaceChildren(
      state(
        `Sent ${what}`,
        [
          `${what[0]!.toUpperCase()}${what.slice(1)} went out to the ${this.model}. Nothing is read back from a receive-only device, so the Librarian can’t check what it stored: play a few ${typeWord(l.type, 2)} on the device to hear that it arrived.`,
          ...(keep ? [keptId ? 'Kept in the library on this computer.' : `It could not be kept in the library: ${keepError}`] : []),
        ],
        { buttons: keptId ? [{ label: 'Open in the library', href: `#/backup/${encodeURIComponent(keptId)}` }] : [] },
      ),
    );
    this.focus(this.result);
    if (keptId) {
      this.result.append(this.ctx.exportReminder());
      await this.listKept();
    }
  }

  /** What was sent before to this device, from the library, newest first, each ready to send again. */
  private async listKept(): Promise<void> {
    const p = this.device.profile!;
    const mine = (await this.ctx.library().catch((): LibraryEntry[] => [])).filter((e) => e.manifest.device.profile === p.id && e.manifest.route === 'receive_only');
    if (this.disposed) return;
    this.kept.replaceChildren(
      ...(mine.length
        ? [
            h('h3', {}, 'Sent before, kept in the library'),
            h(
              'ul',
              { class: 'plain' },
              mine.map((e) => {
                const n = e.manifest.items.length;
                const label = `${new Date(e.manifest.created).toLocaleString()} · ${n} ${typeWord(e.manifest.items[0]?.type ?? this.t.type, n)}`;
                return h('li', {}, `${label} `, h('button', { class: 'btn', type: 'button', 'aria-label': `Send again: ${label}`, onclick: () => void this.again(e) }, 'Send again…'));
              }),
            ),
          ]
        : []),
    );
  }

  private async again(e: LibraryEntry): Promise<void> {
    const r = await loadBackup(e.id);
    if (!('backup' in r)) {
      this.loaded.replaceChildren(state('This library entry can’t be opened', [r.problem === 'missing' ? 'It is no longer in the library.' : 'Its record can’t be read.']));
      this.focus(this.loaded);
      return;
    }
    try {
      this.offer(await keptLoadable(this.t, r.backup), `Kept in the library on ${new Date(e.manifest.created).toLocaleString()}`, false);
    } catch (x) {
      this.loaded.replaceChildren(state('This can’t be sent', [message(x)]));
      this.focus(this.loaded);
    }
  }
}
