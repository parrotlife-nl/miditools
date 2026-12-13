/**
 * The "Test on the device" section of a device page (Profiles proposal §7, §10): pick the ports and channel, play
 * notes and move CCs from the page's own tables, send an Identity Request, panic. Everything that sends uses the
 * accent colour. Browsing needs none of this: without Web MIDI the section says so and the page works as before.
 */
import { formatBytes } from '@miditools/core';
import type { DeviceProfile, MidiGuideControl, MidiHub, SysexDevice, TickSource, TimerClock } from '@miditools/core';
import { h, noteName } from '@miditools/ui';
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
  /** Default performance.now(); tests pass a VirtualClock. */
  clock?: TimerClock;
  ticks?: TickSource;
}

export class TestPanel implements TestHooks {
  readonly section: HTMLElement;
  /** The stand-in device offered with the real ports; tests read what it received from `sim.requests`. */
  readonly sim: SysexDevice;
  private tester: DeviceTester | null = null;
  private outId = '';
  private inId = '';
  private channel: number;
  private page: HTMLElement | null = null;
  private controls = h('div', { class: 'test-ctl' });
  private result = h('div', { class: 'test-result', role: 'status', 'aria-live': 'polite', 'aria-label': 'Identity Reply' });
  private sent = h('ol', { class: 'sent', 'aria-label': 'Sent' });
  private lines: SentLine[] = [];
  private unsub: (() => void)[] = [];
  private disposed = false;

  constructor(
    private readonly hub: MidiHub,
    private readonly p: DeviceProfile,
    private readonly options: TestPanelOptions = {},
  ) {
    this.channel = defaultChannel(p);
    this.sim = simulatedDevice(p, options.clock);
    hub.add(this.sim.output);
    hub.add(this.sim.input);
    this.unsub.push(
      hub.onStateChange(() => this.render()),
      hub.onStatusChange(() => this.render()),
    );
    this.section = h(
      'section',
      { class: 'sec test', id: 'sec-test', 'aria-labelledby': 'sec-test-h' },
      h('h2', { id: 'sec-test-h', tabindex: -1 }, 'Test on the device'),
      h('p', { class: 'dim' }, 'Play notes and move CCs on the device itself, to check this profile by ear. Choose an output, then use the Play buttons and sliders in the tables below.'),
      this.controls,
      this.result,
      h('h3', {}, 'Sent'),
      this.sent,
    );
    this.renderSent();
    this.render();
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
  }

  private markPage(): void {
    this.page?.toggleAttribute('data-testing', !!this.tester);
  }

  /** Makes the tester for the chosen ports, or none without an output; the old one ends its notes first. */
  private connect(): void {
    const output = this.hub.output(this.outId);
    const input = this.hub.input(this.inId);
    if (this.tester && this.tester.output === output && this.tester.input === input) return;
    this.tester?.dispose();
    this.tester = output
      ? new DeviceTester({ output, input, channel: this.channel, clock: this.options.clock, ticks: this.options.ticks, onSend: (l) => this.addSent(l) })
      : null;
    this.result.replaceChildren();
    this.markPage();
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

  private midiState(): HTMLElement | null {
    const s = this.hub.status;
    const box = (title: string, lines: string[], action?: HTMLElement) =>
      h('div', { class: 'midi-state', role: 'status' }, h('h3', {}, title), ...lines.map((l) => h('p', { class: 'dim' }, l)), action ?? null);
    const ask = (label: string) => h('button', { class: 'btn', type: 'button', onclick: () => void this.hub.request() }, label);
    if (s === 'unsupported')
      return box('Testing on a device needs Chrome, Edge or Firefox', [
        'This browser has no Web MIDI, so it can’t reach your devices. Everything else on this page works here.',
        'The simulated device below still shows what each Play button and slider would send.',
      ]);
    if (s === 'denied') return box('MIDI access was refused', ['Allow MIDI for this site in the browser’s site settings, then ask again.', ...(this.hub.error ? [this.hub.error] : [])], ask('Ask again'));
    if (s === 'requesting') return box('Asking for MIDI access…', ['Answer the browser’s question to see your devices.']);
    if (s === 'idle') return box('Connect your devices', ['The browser asks once before a page may use MIDI devices.'], ask('Use MIDI devices'));
    return null;
  }

  private portSelect(id: string, label: string, ports: { id: string; name: string; kind: string }[], value: string, none: string, pick: (v: string) => void): HTMLElement {
    const hw = ports.filter((p) => p.kind !== 'simulated');
    const sim = ports.filter((p) => p.kind === 'simulated');
    const s = h(
      'select',
      { id },
      h('option', { value: '' }, none),
      hw.length ? h('optgroup', { label: 'MIDI devices' }, ...hw.map((p) => h('option', { value: p.id }, p.name))) : null,
      h('optgroup', { label: 'Simulated (no hardware)' }, ...sim.map((p) => h('option', { value: p.id }, p.name))),
    );
    s.value = value;
    s.addEventListener('change', () => pick(s.value));
    return h('div', { class: 'field' }, h('label', { for: id }, label), s);
  }

  private render(): void {
    if (this.disposed) return;
    // A port that went away (unplugged) is no longer chosen.
    if (this.outId && !this.hub.output(this.outId)) this.outId = '';
    if (this.inId && !this.hub.input(this.inId)) this.inId = '';
    this.connect();
    const focused = (document.activeElement as HTMLElement | null)?.id;
    const channel = h(
      'select',
      { id: 'test-ch' },
      ...Array.from({ length: 16 }, (_, i) => h('option', { value: String(i + 1) }, String(i + 1))),
    );
    channel.value = String(this.channel);
    channel.addEventListener('change', () => {
      this.channel = Number(channel.value);
      if (this.tester) this.tester.channel = this.channel;
    });
    const t = this.tester;
    const melodic = melodicTestNote(this.p);
    this.controls.replaceChildren(
      ...[this.midiState()].filter((x): x is HTMLElement => !!x),
      h(
        'div',
        { class: 'fields' },
        this.portSelect('test-out', 'Output', this.hub.outputs(), this.outId, 'Choose…', (v) => {
          this.outId = v;
          // The simulated device answers on its own input: pick it with its output, as a cable would.
          if (v === this.sim.output.id && !this.inId) this.inId = this.sim.input.id;
          this.render();
        }),
        this.portSelect('test-in', 'Input for replies', this.hub.inputs(), this.inId, 'None', (v) => {
          this.inId = v;
          this.render();
        }),
        h('div', { class: 'field' }, h('label', { for: 'test-ch' }, 'Channel'), channel),
      ),
      t
        ? h(
            'p',
            { class: 'actions' },
            h('button', { class: 'btn send', type: 'button', onclick: () => this.play(melodic, `Test note ${noteName(melodic)}`) }, `Play ${noteName(melodic)}`),
            h(
              'button',
              { class: 'btn send', type: 'button', disabled: !t.input, title: t.input ? null : 'Choose an input for replies first', onclick: () => void this.identify() },
              'Send Identity Request',
            ),
            h('button', { class: 'btn send', type: 'button', onclick: () => t.panic() }, 'All notes off'),
          )
        : h('p', { class: 'dim' }, 'Choose an output to play notes and move CCs. The Play buttons and sliders then appear in the tables below.'),
    );
    if (focused) document.getElementById(focused)?.focus();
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
      this.result.replaceChildren(h('p', {}, `Could not send the Identity Request: ${e instanceof Error ? e.message : String(e)}`));
      return;
    }
    if (r.state === 'cancelled' || t !== this.tester) return;
    this.result.replaceChildren(identityView(r, this.p.identity.identity_reply));
  }
}

function identityView(r: Exclude<IdentityResult, { state: 'cancelled' }>, pattern: string | undefined): HTMLElement {
  if (r.state === 'none')
    return h('div', { class: 'id-reply' }, h('h3', {}, 'No reply'), h('p', { class: 'dim' }, 'Nothing answered within a second. Check the input port, the cable back from the device, and that the device answers SysEx.'));
  const verdict =
    r.match === null
      ? h('span', { class: 'status weak', 'data-match': 'unknown' }, 'This profile has no Identity Reply to compare with')
      : r.match
        ? h('span', { class: 'status', 'data-match': 'yes' }, 'Matches this profile')
        : h('span', { class: 'status weak', 'data-match': 'no' }, 'Does not match this profile');
  return h(
    'div',
    { class: 'id-reply' },
    h('h3', {}, 'Identity Reply'),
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
