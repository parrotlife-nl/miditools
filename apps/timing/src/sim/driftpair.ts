/**
 * Two simulated devices that each play a note every beat (Timing §6.4). The clock they run on is chosen with
 * `mode`, as the user would set up the real devices:
 * - 'timing': both follow the clock Timing sends to `output`;
 * - 'device-a': A runs on its internal clock and sends it to B, which follows;
 * - 'free-run': both run on their internal clocks, each with its own tempo error.
 * A plays on channel 1, B on channel 2; each on its own input port, and both merged on a third (a MIDI merge).
 * Local, built on core's simulated ports: core's follower and free runner have no merged port, no mode switch
 * between runs, and no device that is clock master to another.
 */
import { performanceClock, sampler, seededRandom, simulatedId, SimulatedInput, SimulatedOutput, type Distribution, type SimulatedPortOptions } from '@miditools/core';

export type DriftMode = 'timing' | 'device-a' | 'free-run';

export interface DriftDeviceOptions {
  /** Offset of each note from its beat, ms (constant delay plus spread). */
  offset?: Distribution;
  /** Internal clock tempo error, ppm (positive = slow); used when the device runs on its own clock. */
  tempoErrorPpm?: number;
}

export interface DriftPairOptions extends SimulatedPortOptions {
  mode?: DriftMode;
  /** Tempo of the internal clocks. Default 120. */
  bpm?: number;
  a?: DriftDeviceOptions;
  b?: DriftDeviceOptions;
  /** In free-run, B starts this many ms after A (the devices were never synced). Default 37. */
  freeRunPhaseMs?: number;
  seed?: number;
}

export interface DriftPair {
  /** Timing's clock goes here (mode 'timing'). */
  output: SimulatedOutput;
  inputA: SimulatedInput;
  inputB: SimulatedInput;
  /** A and B merged on one port, A on channel 1 and B on channel 2. */
  merged: SimulatedInput;
  mode: DriftMode;
  bpm: number;
}

const NOTE_A = 36;
const NOTE_B = 38;

/** An input that tells the pair when someone starts or stops listening, so internal clocks run only then. */
class WatchedInput extends SimulatedInput {
  constructor(
    options: ConstructorParameters<typeof SimulatedInput>[0],
    private onActive: () => void,
    private onIdle: () => void,
  ) {
    super(options);
  }
  protected active() {
    this.onActive();
  }
  protected idle() {
    this.onIdle();
  }
}

export function createDriftPair(options: DriftPairOptions = {}): DriftPair {
  const clock = options.clock ?? performanceClock;
  const base = options.id ?? simulatedId('drift');
  const name = options.name ?? 'Drift pair';
  const rng = seededRandom(options.seed ?? 1);
  const drawA = sampler(options.a?.offset ?? 0, rng);
  const drawB = sampler(options.b?.offset ?? 0, rng);
  let listening = 0;
  let gen = 0;

  const onActive = () => {
    if (listening++ === 0 && pair.mode !== 'timing') startInternal();
  };
  const onIdle = () => {
    if (--listening === 0) gen++;
  };
  // Port names per UI conventions §3.6: `<name> <part> (simulated)`.
  const mk = (suffix: string, label: string) =>
    new WatchedInput({ ...options, id: `${base}-${suffix}`, name: `${name} ${label} (simulated)`, clock }, onActive, onIdle);
  const inputA = mk('a', 'A');
  const inputB = mk('b', 'B');
  const merged = mk('ab', 'A+B merged');

  const play = (who: 'a' | 'b', beatAt: number) => {
    const on = beatAt + (who === 'a' ? drawA() : drawB());
    const data = who === 'a' ? [0x90, NOTE_A, 100] : [0x91, NOTE_B, 100];
    const off = who === 'a' ? [0x80, NOTE_A, 0] : [0x81, NOTE_B, 0];
    for (const port of [who === 'a' ? inputA : inputB, merged]) {
      port.emitAt(on, data);
      port.emitAt(on + 20, off);
    }
  };

  /** A device's internal clock: a beat every 60000 / bpm ms stretched by its tempo error, from `t0`. */
  const internal = (g: number, t0: number, ppm: number, onBeat: (t: number) => void) => {
    const beatMs = (60000 / pair.bpm) * (1 + ppm / 1e6);
    let k = 0;
    const tick = () => {
      if (g !== gen) return;
      onBeat(t0 + k * beatMs);
      k++;
      clock.at(t0 + k * beatMs, tick);
    };
    clock.at(t0, tick);
  };

  function startInternal() {
    const g = ++gen;
    const t0 = clock.now() + 100;
    if (pair.mode === 'device-a') {
      // B follows A's clock: same beats, only B's own offset differs.
      internal(g, t0, options.a?.tempoErrorPpm ?? 0, (t) => {
        play('a', t);
        play('b', t);
      });
    } else {
      internal(g, t0, options.a?.tempoErrorPpm ?? 0, (t) => play('a', t));
      internal(g, t0 + (options.freeRunPhaseMs ?? 37), options.b?.tempoErrorPpm ?? 0, (t) => play('b', t));
    }
  }

  let running = false;
  let pulse = 0;
  const output = new SimulatedOutput({ ...options, id: `${base}-out`, name: `${name} clock in (simulated)`, clock }, (data, t) => {
    if (pair.mode !== 'timing') return;
    switch (data[0]) {
      case 0xfa:
        running = true;
        pulse = 0;
        break;
      case 0xfb:
        running = true;
        break;
      case 0xfc:
        running = false;
        break;
      case 0xf8:
        if (running) {
          if (pulse % 24 === 0) {
            play('a', t);
            play('b', t);
          }
          pulse++;
        }
        break;
    }
  });

  const pair: DriftPair = { output, inputA, inputB, merged, mode: options.mode ?? 'timing', bpm: options.bpm ?? 120 };
  return pair;
}
