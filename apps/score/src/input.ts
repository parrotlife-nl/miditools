/** Score records from one input at a time (proposal §5.1): the chosen hardware port or the demo sequencer. */
import { DemoSequencer, MidiHub, type MidiInputPort } from '@miditools/core';

export type InputListener = (t: number, bytes: number[]) => void;

export class InputSelection {
  readonly demo = new DemoSequencer();
  currentId = '';
  private unsubscribe: (() => void) | null = null;
  onUnplugged: (name: string) => void = () => {};
  /** The unplugged state ended: the chosen input came back, or another one was picked. */
  onUnpluggedEnd: () => void = () => {};
  onChange: () => void = () => {};

  constructor(
    readonly hub: MidiHub,
    private listener: InputListener,
  ) {
    hub.add(this.demo);
    hub.onStateChange((port) => {
      if (port.direction !== 'input' || port.id !== this.currentId) return;
      if (port.state === 'disconnected') return this.onUnplugged(port.name || 'MIDI device');
      this.onUnpluggedEnd();
      // Chosen while it was unplugged (a saved choice): start listening once it appears.
      if (!this.unsubscribe) this.listen();
    });
  }

  get isDemo() {
    return this.currentId === this.demo.id;
  }

  /** Real inputs only (not the demo). */
  hardware(): MidiInputPort[] {
    return this.hub.inputs().filter((p) => p.kind === 'hardware');
  }

  select(id: string) {
    // Leaving the demo stops it, and the listener still hears its Stop, as when a cable is pulled from a sequencer.
    if (this.isDemo && id !== this.currentId) this.demo.stop();
    this.unsubscribe?.();
    this.unsubscribe = null;
    if (id !== this.currentId) this.onUnpluggedEnd();
    this.currentId = id;
    this.listen();
    this.onChange();
  }

  private listen() {
    const port = this.hub.input(this.currentId);
    if (!port) return;
    this.unsubscribe = port.addListener((m) => {
      if (m.data[0] === 0xfe) return; // active sensing
      this.listener(m.timeStamp, Array.from(m.data));
    });
  }
}
