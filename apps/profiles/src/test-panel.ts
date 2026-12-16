/**
 * The "Test on the device" section of a device page (Profiles proposal §7, §10): pick the ports and channel, play
 * notes and move CCs from the page's own tables, send an Identity Request, panic. Everything that sends uses the
 * accent colour. Browsing needs none of this: without Web MIDI the section says so and the page works as before.
 */
import { formatBytes, ProfileError } from '@miditools/core';
import type { DeviceProfile, MidiGuideControl, MidiHub, MidiPort, Scheduler, SysexDevice, SysexPorts } from '@miditools/core';
import { h, noteName, noticeBar, showNotice, unpluggedNotice } from '@miditools/ui';
import { defaultChannel, DeviceTester, melodicTestNote, simulatedDevice, type IdentityResult, type SentLine } from './tester';

/** Lines kept in the Sent log, newest first. */
const SENT_LINES = 8;

/** What the device page's tables call to play a note or move a CC, and the root they show their controls in. */
export interface TestHooks {
  readonly section: HTMLElement;
  play(note: number, label: string): void;
  control(row: MidiGuideControl, value: number): void;
  /** The device page; its `data-testing` attribute shows the Play buttons and sliders once an output is chosen. */
  bind(page: HTMLElement): void;
}

export interface TestPanelOptions {
  /** The page's one scheduler (Core spec §4.2); tests pass one on a VirtualClock. */
  scheduler: Scheduler;
  /** Called after the ports in use or the channel change, for the SysEx sandbox. */
  onChange?: () => void;
  /** The shell's notice slot: a chosen port that was unplugged (ui-conventions §3.7). */
  notice: HTMLElement;
}

/** Said wherever MIDI access is asked for (Core spec §4.1). */
const PERMISSION_LINES = [
  'Profiles asks for SysEx too, so this page can send an Identity Request.',
  'Firefox asks for a site-permission add-on for Web MIDI, and again for SysEx.',
];

/** A port the user chose, remembered by name so an unplugged one can still be named. */
interface Chosen {
  id: string;
  name: string;
}

const usable = <P extends MidiPort>(p: P | null): P | null => (p && p.state === 'connected' ? p : null);

export class TestPanel implements TestHooks {
  readonly section: HTMLElement;
  /** The stand-in device offered with the real ports; tests read what it received from `sim.requests`. */
  readonly sim: SysexDevice;
  private tester: DeviceTester | null = null;
  private out: Chosen | null = null;
  private in: Chosen | null = null;
  private channel: number;
  private page: HTMLElement | null = null;
  private readonly melodic: number;
  /** Ports and status the fields were last drawn for; a hub event that changes neither redraws nothing. */
  private drawn = '';
  private state = h('div', { class: 'test-state' });
  private fields = h('div', { class: 'fields' });
  private hint = h('p', { class: 'dim' }, 'Choose an output to play notes and move CCs. The Play buttons and sliders then appear in the tables above.');
  private playBtn: HTMLButtonElement;
  private identifyBtn: HTMLButtonElement;
  private panicBtn: HTMLButtonElement;
  private actions: HTMLElement;
  private result = h('div', { class: 'test-result', role: 'status', 'aria-live': 'polite', 'aria-label': 'Identity Reply' });
  private sent = h('ol', { class: 'sent', 'aria-label': 'Sent' });
  private lines: SentLine[] = [];
  private unsub: (() => void)[] = [];
  private disposed = false;

  constructor(
    private readonly hub: MidiHub,
    private readonly p: DeviceProfile,
    private readonly options: TestPanelOptions,
  ) {
    this.channel = defaultChannel(p);
    this.melodic = melodicTestNote(p);
    this.sim = simulatedDevice(p, options.scheduler.clock);
    hub.add(this.sim.output);
    hub.add(this.sim.input);
    this.unsub.push(
      hub.onStateChange(() => this.update()),
      hub.onStatusChange(() => this.update()),
    );
    this.playBtn = h('button', { id: 'test-play', class: 'btn', type: 'button', onclick: () => this.play(this.melodic, `Test note ${noteName(this.melodic)}`) }, `Play ${noteName(this.melodic)}`);
    this.identifyBtn = h('button', { id: 'test-identify', class: 'btn', type: 'button', onclick: () => void this.identify() }, 'Send Identity Request');
    this.panicBtn = h('button', { id: 'test-panic', class: 'btn', type: 'button', onclick: () => this.tester?.panic() }, 'All notes off');
    this.actions = h('p', { class: 'actions' }, this.playBtn, this.identifyBtn, this.panicBtn);
    this.section = h(
      'section',
      { class: 'sec test', id: 'sec-test', 'aria-labelledby': 'sec-test-h' },
      h('h3', { id: 'sec-test-h', tabindex: -1 }, 'Test on the device'),
      h('p', { class: 'dim' }, 'Play notes and move CCs on the device itself, to check this profile by ear. Choose an output, then use the Play buttons and sliders in the tables above.'),
      this.state,
      this.fields,
      this.hint,
      this.actions,
      this.result,
      h('h4', {}, 'Sent'),
      this.sent,
    );
    this.renderSent();
    this.update();
  }

  bind(page: HTMLElement): void {
    this.page = page;
    this.markPage();
  }

  play(note: number, label: string): void {
    this.tester?.playNote(note, label);
  }

  control(row: MidiGuideControl, value: number): void {
    this.tester?.sendControl(row, value);
  }

  /** The output and input in use, both connected; null until both are chosen. The SysEx sandbox sends through them. */
  sysexPorts(): SysexPorts | null {
    const t = this.tester;
    return t?.input ? { output: t.output, input: t.input } : null;
  }

  /** The channel chosen for the device, 1–16. */
  get midiChannel(): number {
    return this.channel;
  }

  /** Ends held notes, stops listening and takes the simulated device off the port list. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.tester?.dispose();
    this.tester = null;
    for (const off of this.unsub) off();
    this.unsub = [];
    this.hub.remove(this.sim.output);
    this.hub.remove(this.sim.input);
    if (this.saidUnplugged) noticeBar(this.options.notice).clear('unplugged');
  }

  private markPage(): void {
    this.page?.toggleAttribute('data-testing', !!this.tester);
  }

  /** Makes the tester for the chosen ports, or none without a connected output; the old one ends its notes first. */
  private connect(): void {
    const output = usable(this.hub.output(this.out?.id ?? ''));
    const input = usable(this.hub.input(this.in?.id ?? ''));
    if (this.tester && this.tester.output === output && this.tester.input === input) return;
    if (!this.tester && !output) return;
    this.tester?.dispose();
    this.tester = output ? new DeviceTester({ output, input, channel: this.channel, scheduler: this.options.scheduler, onSend: (l) => this.addSent(l) }) : null;
    this.result.replaceChildren();
    this.markPage();
    this.options.onChange?.();
  }

  private addSent(line: SentLine): void {
    this.lines = [line, ...this.lines].slice(0, SENT_LINES);
    this.renderSent();
  }

  private renderSent(): void {
    this.sent.replaceChildren(
      ...(this.lines.length
        ? this.lines.map((l) => h('li', {}, h('span', {}, l.what), ' ', h('span', { class: 'num dim' }, l.messages.map(formatBytes).join(' · '))))
        : [h('li', { class: 'dim' }, 'Nothing sent yet.')]),
    );
  }

  /** The chosen ports that are gone or disconnected. */
  private unplugged(): Chosen[] {
    return [
      ...(this.out && !usable(this.hub.output(this.out.id)) ? [this.out] : []),
      ...(this.in && !usable(this.hub.input(this.in.id)) ? [this.in] : []),
    ];
  }

  /** A chosen port that is gone is a notice while it is gone (ui-conventions §3.7, Device unplugged). */
  private sayUnplugged(): void {
    const names = [...new Set(this.unplugged().map((c) => c.name))];
    if (!names.length) {
      if (this.saidUnplugged) noticeBar(this.options.notice).clear('unplugged');
      this.saidUnplugged = false;
      return;
    }
    const then = 'Plug it back in, or choose another port.';
    showNotice(this.options.notice, names.length === 1 ? unpluggedNotice(names[0], then) : { ...unpluggedNotice(names[0], then), state: `${names.join(' and ')} were unplugged.`, text: 'Plug them back in, or choose other ports.' });
    this.saidUnplugged = true;
  }

  private saidUnplugged = false;

  private stateBoxes(): HTMLElement[] {
    const box = (title: string, lines: string[], action?: HTMLElement) =>
      h('div', { class: 'midi-state', role: 'status' }, h('h4', {}, title), ...lines.map((l) => h('p', { class: 'dim' }, l)), action ?? null);
    const ask = (label: string) => h('button', { id: 'test-ask', class: 'btn', type: 'button', onclick: () => void this.hub.request() }, label);
    const out: HTMLElement[] = [];
    const s = this.hub.status;
    if (s === 'unsupported')
      out.push(
        box('Testing on a device needs Chrome, Edge or Firefox', [
          'This browser has no Web MIDI, so it can’t reach your devices. Everything else on this page works here.',
          'The demo device below still shows what each Play button and slider would send.',
        ]),
      );
    else if (s === 'denied')
      out.push(box('MIDI access was refused', ['Allow MIDI and SysEx for this site in the browser’s site settings, then ask again.', ...PERMISSION_LINES, ...(this.hub.error ? [this.hub.error] : [])], ask('Ask again')));
    else if (s === 'requesting') out.push(box('Asking for MIDI access…', ['Answer the browser’s question to see your devices.', ...PERMISSION_LINES]));
    else if (s === 'idle') out.push(box('Connect your devices', ['The browser asks once before a page may use MIDI devices.', ...PERMISSION_LINES], ask('Use MIDI devices')));
    return out;
  }

  private portSelect(id: string, label: string, ports: MidiPort[], chosen: Chosen | null, none: string, pick: (c: Chosen | null) => void): HTMLElement {
    const live = ports.filter((p) => p.state === 'connected');
    const hw = live.filter((p) => p.kind !== 'simulated');
    const sim = live.filter((p) => p.kind === 'simulated');
    const missing = chosen && !live.some((p) => p.id === chosen.id);
    const s = h(
      'select',
      { id },
      h('option', { value: '' }, none),
      missing ? h('option', { value: chosen.id, disabled: true }, `${chosen.name} (unplugged)`) : null,
      hw.length ? h('optgroup', { label: 'MIDI devices' }, ...hw.map((p) => h('option', { value: p.id }, p.name))) : null,
      h('optgroup', { label: 'Simulated (no hardware)' }, ...sim.map((p) => h('option', { value: p.id }, p.name))),
    );
    s.value = chosen?.id ?? '';
    s.addEventListener('change', () => {
      const port = live.find((p) => p.id === s.value);
      pick(port ? { id: port.id, name: port.name } : null);
    });
    return h('div', { class: 'field' }, h('label', { for: id }, label), s);
  }

  /** After a hub event or a pick: redraws the fields only when the ports, their states or the status changed. */
  private update(force = false): void {
    if (this.disposed) return;
    this.connect();
    const ports = [...this.hub.outputs(), ...this.hub.inputs()].map((p) => `${p.direction}:${p.id}:${p.name}:${p.state}`);
    const key = [this.hub.status, this.hub.error, ...ports].join('|');
    if (force || key !== this.drawn) {
      this.drawn = key;
      const focused = (document.activeElement as HTMLElement | null)?.id;
      this.state.replaceChildren(...this.stateBoxes());
      this.drawFields();
      if (focused) document.getElementById(focused)?.focus();
    }
    // Also after a pick of another port, which the drawn key leaves out.
    this.sayUnplugged();
    const t = this.tester;
    this.hint.hidden = !!t;
    this.actions.hidden = !t;
    this.identifyBtn.disabled = !t?.input;
    if (t?.input) this.identifyBtn.removeAttribute('title');
    else this.identifyBtn.title = 'Choose an input for replies first';
  }

  private drawFields(): void {
    const channel = h('select', { id: 'test-ch' }, ...Array.from({ length: 16 }, (_, i) => h('option', { value: String(i + 1) }, String(i + 1))));
    channel.value = String(this.channel);
    channel.addEventListener('change', () => {
      this.channel = Number(channel.value);
      if (this.tester) this.tester.channel = this.channel;
      this.options.onChange?.();
    });
    this.fields.replaceChildren(
      this.portSelect('test-out', 'Output', this.hub.outputs(), this.out, 'Choose…', (c) => {
        this.out = c;
        // The simulated device answers on its own input: pick it with its output, as a cable would.
        if (c?.id === this.sim.output.id && !this.in) this.in = { id: this.sim.input.id, name: this.sim.input.name };
        this.update(true);
      }),
      this.portSelect('test-in', 'Input for replies', this.hub.inputs(), this.in, 'None', (c) => {
        this.in = c;
        this.update(true);
      }),
      h('div', { class: 'field' }, h('label', { for: 'test-ch' }, 'Channel'), channel),
    );
  }

  private async identify(): Promise<void> {
    const t = this.tester;
    if (!t) return;
    this.result.replaceChildren(h('p', { class: 'dim' }, 'Waiting for an Identity Reply…'));
    let r: IdentityResult;
    try {
      r = await t.requestIdentity(this.p.identity.identity_reply);
    } catch (e) {
      if (t !== this.tester) return;
      this.result.replaceChildren(
        e instanceof ProfileError
          ? h('div', { class: 'id-reply' }, h('h4', {}, 'Profile problem'), h('p', {}, `The reply arrived, but this profile’s Identity Reply pattern can’t be read: ${e.message}`))
          : h('p', {}, `Could not send the Identity Request: ${e instanceof Error ? e.message : String(e)}`),
      );
      return;
    }
    if (r.state === 'cancelled' || t !== this.tester) return;
    // The simulated device answers only with what the profile gives; without identity bytes it has nothing to say.
    const nothingToSay = t.output.kind === 'simulated' && !this.p.identity.identity_reply && !this.p.identity.sysex_manufacturer_id?.length;
    // §3.6: a simulated answer says so once, where the identity is shown.
    const simulated = t.output.kind === 'simulated' ? `${this.p.manufacturer} ${this.p.model} · simulated in this page` : null;
    this.result.replaceChildren(identityView(r, this.p.identity.identity_reply, nothingToSay, simulated));
  }
}

function identityView(r: Exclude<IdentityResult, { state: 'cancelled' }>, pattern: string | undefined, nothingToSay: boolean, simulated: string | null): HTMLElement {
  if (r.state === 'none' && nothingToSay)
    return h(
      'div',
      { class: 'id-reply' },
      h('h4', {}, 'No reply'),
      h('p', { class: 'dim' }, 'This profile gives no Identity Reply pattern or SysEx manufacturer id, so the demo device has nothing to answer with. A real device may still answer.'),
    );
  if (r.state === 'none')
    return h('div', { class: 'id-reply' }, h('h4', {}, 'No reply'), h('p', { class: 'dim' }, 'Nothing answered within a second. Check the input port, the cable back from the device, and that the device answers SysEx.'));
  const verdict =
    r.match === null
      ? h('span', { class: 'status chip', 'data-match': 'unknown' }, 'This profile has no Identity Reply to compare with')
      : r.match
        ? h('span', { class: 'status badge', 'data-match': 'yes' }, 'Matches this profile')
        : h('span', { class: 'status chip', 'data-match': 'no' }, 'Does not match this profile');
  return h(
    'div',
    { class: 'id-reply' },
    h('h4', {}, 'Identity Reply'),
    simulated ? h('p', { class: 'dim' }, simulated) : null,
    h(
      'dl',
      { class: 'facts' },
      h('dt', {}, 'Reply'),
      h('dd', { class: 'num' }, formatBytes(r.reply)),
      h('dt', {}, 'Profile'),
      h('dd', { class: 'num' }, pattern ?? h('span', { class: 'dim' }, 'Not known')),
      h('dt', {}, 'Match'),
      h('dd', {}, verdict),
    ),
  );
}
