/**
 * Score records from one input at a time (proposal §5.1): the chosen hardware port or the demo sequencer. The MIDI
 * chip picks it and reports unplugs; this class only listens to the port it is given.
 */
import { DemoSequencer, MidiHub } from '@miditools/core';

export type InputListener = (t: number, bytes: number[]) => void;

export class InputSelection {
  readonly demo = new DemoSequencer();
  currentId = '';
  private unsubscribe: (() => void) | null = null;

  constructor(
    readonly hub: MidiHub,
    private listener: InputListener,
  ) {
    hub.add(this.demo);
  }

  get isDemo() {
    return this.currentId === this.demo.id;
  }

  select(id: string) {
    // Leaving the demo stops it, and the listener still hears its Stop, as when a cable is pulled from a sequencer.
    if (this.isDemo && id !== this.currentId) this.demo.stop();
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.currentId = id;
    const port = this.hub.input(id);
    if (!port) return;
    this.unsubscribe = port.addListener((m) => {
      if (m.data[0] === 0xfe) return; // active sensing
      this.listener(m.timeStamp, Array.from(m.data));
    });
  }
}
