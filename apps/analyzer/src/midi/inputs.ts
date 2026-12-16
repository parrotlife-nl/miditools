/**
 * Several MIDI inputs at once (proposal §6.1) on core's port interface: one hub lists the browser's ports plus the
 * simulated demo sequencer, and every selected port gets a listener. Port ids sent to the engine are the device's
 * port name (Core spec §4.1: devices are recognised by name), and `demo` for the simulated sequencer.
 */
import { DemoSequencer, MidiHub, type MidiInputPort, type MidiStatus } from '@miditools/core';

export const DEMO = 'demo';

export interface PortInfo {
  /** Port id for the engine (`demo` or the port name). */
  id: string;
  /** Hub port id, used to find the port again. */
  midiId: string;
  name: string;
  demo: boolean;
  selected: boolean;
  /** A selected port that went away stays listed as disconnected; it rejoins when it comes back. */
  connected: boolean;
  /** performance.now() of the last message from this port, 0 = none yet. */
  lastMessage: number;
}

export type InputListener = (port: string, t: number, bytes: number[]) => void;

/** Engine port id for a port name: `:` separates port and channel in a voice id, so it cannot appear. */
export const portId = (name: string) => name.replace(/:/g, ' ').trim() || 'MIDI';

interface Selection {
  name: string;
  midiId: string;
  lastMessage: number;
  /** The port the listener is on and how to remove it; null while unplugged. */
  port: MidiInputPort | null;
  off: (() => void) | null;
}

export class Inputs {
  private hub = new MidiHub();
  private demo = new DemoSequencer();
  private selected = new Map<string, Selection>();
  onMessage: InputListener = () => {};
  onChange: () => void = () => {};

  constructor() {
    this.hub.add(this.demo);
    this.hub.onStatusChange(() => this.onChange());
    this.hub.onStateChange(() => this.reattach());
  }

  get status(): MidiStatus {
    return this.hub.status;
  }

  get error(): string {
    return this.hub.error;
  }

  /** Ask for MIDI access (needs a user gesture the first time). The demo works without it. */
  async request(): Promise<MidiStatus> {
    return this.hub.request();
  }

  /** Connect without a prompt when the browser already granted MIDI access to this site. */
  async requestIfGranted(): Promise<MidiStatus> {
    return this.hub.requestIfGranted();
  }

  private idOf(p: MidiInputPort): string {
    return p === this.demo ? DEMO : portId(p.name);
  }

  private find(id: string): MidiInputPort | undefined {
    return this.hub.inputs().find((p) => p.state === 'connected' && this.idOf(p) === id);
  }

  ports(): PortInfo[] {
    const out: PortInfo[] = [];
    const seen = new Set<string>();
    for (const p of this.hub.inputs()) {
      if (p.state !== 'connected') continue;
      const id = this.idOf(p);
      if (seen.has(id)) continue;
      seen.add(id);
      const sel = this.selected.get(id);
      out.push({ id, midiId: p.id, name: p.name, demo: p === this.demo, selected: !!sel, connected: true, lastMessage: sel?.lastMessage ?? 0 });
    }
    // Selected ports that are no longer offered: unplugged.
    for (const [id, sel] of this.selected) {
      if (seen.has(id)) continue;
      out.push({ id, midiId: sel.midiId, name: sel.name, demo: false, selected: true, connected: false, lastMessage: sel.lastMessage });
    }
    return out;
  }

  isSelected(id: string): boolean {
    return this.selected.has(id);
  }

  get selectedIds(): string[] {
    return [...this.selected.keys()];
  }

  async setSelected(id: string, on: boolean): Promise<void> {
    if (!on) {
      this.selected.get(id)?.off?.();
      if (id === DEMO) this.demo.stop();
      this.selected.delete(id);
      this.onChange();
      return;
    }
    if (this.selected.has(id)) return;
    const port = this.find(id);
    if (!port) return;
    const sel: Selection = { name: port.name, midiId: port.id, lastMessage: 0, port: null, off: null };
    this.selected.set(id, sel);
    this.attach(id, sel, port);
    // A selected demo plays straight away, like a hardware sequencer that is already running.
    if (port === this.demo) this.demo.start();
    this.onChange();
  }

  private attach(id: string, sel: Selection, port: MidiInputPort) {
    sel.port = port;
    sel.midiId = port.id;
    sel.off = port.addListener((msg) => {
      if (msg.data[0] === 0xfe) return; // active sensing carries nothing to analyse
      sel.lastMessage = performance.now();
      // The message's own timestamp, never the time the listener runs (Core spec §4.2).
      this.onMessage(id, msg.timeStamp, Array.from(msg.data));
    });
  }

  /** After a port appears or goes: unplugged selections lose their listener, returning ones get it back. */
  private reattach() {
    for (const [id, sel] of this.selected) {
      if (sel.port && sel.port.state !== 'connected') {
        sel.off?.();
        sel.off = null;
        sel.port = null;
      } else if (!sel.port) {
        const back = this.find(id);
        if (back) this.attach(id, sel, back);
      }
    }
    this.onChange();
  }

  /** Restart the demo sequencer from bar 1 (it sends Start), as pressing play on it would. */
  restartDemo(): void {
    if (this.selected.has(DEMO)) this.demo.start();
  }

  /** Every selected port that is not plugged in. */
  unplugged(): PortInfo[] {
    return this.ports().filter((p) => p.selected && !p.connected);
  }

  /** Real (non-demo) ports offered by the browser. */
  devices(): PortInfo[] {
    return this.ports().filter((p) => !p.demo && p.connected);
  }
}
