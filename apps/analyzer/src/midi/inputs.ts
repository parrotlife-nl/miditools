/**
 * Several MIDI inputs at once (proposal §6.1) on core's port interface: one hub lists the browser's ports plus the
 * simulated demo sequencer; the MIDI chip picks from it and every port in use gets a listener. Port ids sent to the
 * engine are the device's port name (Core spec §4.1: devices are recognised by name), and `demo` for the demo.
 */
import { DemoSequencer, MidiHub, type MidiInputPort } from '@miditools/core';

export const DEMO = 'demo';

export type InputListener = (port: string, t: number, bytes: number[]) => void;

/** Engine port id for a port name: `:` separates port and channel in a voice id, so it cannot appear. */
export const portId = (name: string) => name.replace(/:/g, ' ').trim() || 'MIDI';

interface InUse {
  name: string;
  port: MidiInputPort;
  off: () => void;
}

export class Inputs {
  /** The hub the MIDI chip works over: it asks for permission and offers the ports. */
  readonly hub = new MidiHub();
  readonly demo = new DemoSequencer();
  private inUse = new Map<string, InUse>();
  onMessage: InputListener = () => {};
  onChange: () => void = () => {};

  constructor() {
    this.hub.add(this.demo);
    this.hub.onStatusChange(() => this.onChange());
    this.hub.onStateChange(() => this.onChange());
  }

  private idOf(p: MidiInputPort): string {
    return p === this.demo ? DEMO : portId(p.name);
  }

  /**
   * The ports in use, as the chip reports them: new ones get a listener, the others (unticked or unplugged) lose it.
   * An unplugged port comes back through the chip, which picks it again by name.
   */
  use(ports: readonly MidiInputPort[]): void {
    const want = new Map(ports.map((p) => [this.idOf(p), p]));
    for (const [id, u] of this.inUse) {
      if (want.get(id) === u.port) continue;
      u.off();
      if (u.port === this.demo) this.demo.stop();
      this.inUse.delete(id);
    }
    for (const [id, port] of want) {
      if (this.inUse.has(id)) continue;
      const off = port.addListener((msg) => {
        if (msg.data[0] === 0xfe) return; // active sensing carries nothing to analyse
        // The message's own timestamp, never the time the listener runs (Core spec §4.2).
        this.onMessage(id, msg.timeStamp, Array.from(msg.data));
      });
      this.inUse.set(id, { name: port.name, port, off });
      // A demo picked plays straight away, like a hardware sequencer that is already running.
      if (port === this.demo) this.demo.start();
    }
  }

  isSelected(id: string): boolean {
    return this.inUse.has(id);
  }

  get selectedIds(): string[] {
    return [...this.inUse.keys()];
  }

  /** The full port name of an input in use, by engine id. */
  nameOf(id: string): string | undefined {
    return this.inUse.get(id)?.name;
  }

  /** Names of the inputs in use. */
  names(): string[] {
    return [...this.inUse.values()].map((u) => u.name);
  }

  /** Restart the demo sequencer from bar 1 (it sends Start), as pressing play on it would. */
  restartDemo(): void {
    if (this.inUse.has(DEMO)) this.demo.start();
  }

  /** How many hardware inputs the browser offers now. */
  devices(): number {
    return this.hub.inputs().filter((p) => p.kind === 'hardware' && p.state === 'connected').length;
  }
}
