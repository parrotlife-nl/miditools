/**
 * A simulated receiver on an output port (Practice proposal §17): records backing notes, click and clock with
 * their times. A message sent for later is recorded when the clock reaches it, so `output.clear()` drops it.
 *
 * Written as if it lived in @miditools/core's simulated/ (proposed to Core); same names and signatures.
 */
import { SimulatedOutput, simulatedId, type SimulatedPortOptions } from '@miditools/core';

export interface Received {
  /** The time the tool asked for, or the time it was sent when none was given, ms. */
  t: number;
  data: number[];
}

export interface Receiver {
  output: SimulatedOutput;
  received: Received[];
  clear(): void;
}

export function createReceiver(o: SimulatedPortOptions = {}): Receiver {
  const received: Received[] = [];
  const output = new SimulatedOutput({ ...o, id: o.id ?? simulatedId('receiver'), name: o.name ?? 'Receiver (simulated)' }, (data, t) => {
    received.push({ t, data: [...data] });
  });
  return {
    output,
    received,
    clear: () => {
      received.length = 0;
    },
  };
}
