/**
 * A simulated device that only listens (Practice): it keeps every message the tool sends to it, each with its
 * scheduled time, so tests check what was sent and when without timer jitter.
 */
import { simulatedId, SimulatedOutput, type SimulatedPortOptions } from './port';

/** A received message; `t` is the time the tool asked for (send's timestamp), or the send time when it gave none. */
export interface Received {
  t: number;
  data: number[];
}

export interface Receiver {
  /** The tool sends here. */
  output: SimulatedOutput;
  /** Everything received so far, in delivery order. A future-timestamped message appears once the clock reaches it. */
  received: Received[];
  /** Forget what was received. */
  clear(): void;
}

export function createReceiver(options: SimulatedPortOptions = {}): Receiver {
  const received: Received[] = [];
  const output = new SimulatedOutput(
    { ...options, id: options.id ?? simulatedId('receiver'), name: options.name ?? 'Demo receiver (simulated)' },
    (data, t) => received.push({ t, data: [...data] }),
  );
  return {
    output,
    received,
    clear() {
      received.length = 0;
    },
  };
}
