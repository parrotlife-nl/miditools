/**
 * The simulated ports Timing offers next to hardware (Core spec §4.1, Timing §17): one of each device a test needs,
 * so every test runs without gear. Built from core's simulated devices, all seeded and all on the clock given, so the
 * UI can run them faster than real time with an AcceleratedClock (the runner must then use the same clock). The app
 * adds the ports to its MidiHub, which lists them after the hardware ports.
 */
import {
  createClockSource,
  createFollower,
  createLoopback,
  DIN_BYTE_MS,
  type MidiInputPort,
  type MidiOutputPort,
  type MidiPortInfo,
  type TimerClock,
} from '@miditools/core';
import type { TestSettings } from '../types';
import { createDriftPair, type DriftMode } from './driftpair';

export interface SimulatedRigOptions {
  /** Tempo of the simulated master clock and of free-running devices. Default 120. */
  bpm?: number;
  seed?: number;
}

export interface SimulatedRig {
  inputs: MidiInputPort[];
  outputs: MidiOutputPort[];
  /**
   * Set the simulated devices up for a run, as a user would set up real ones: the follower plays every 16th or
   * every beat (settings.noteEvery), the drift pair runs on the clock chosen in settings.driftClock.
   */
  configure(settings: TestSettings): void;
}

/** Port names, as shown in the port pickers (UI conventions §3.6). */
export const SIMULATED_PORT_NAMES = {
  clock: 'Clock master (simulated)',
  loopback: 'Loopback (simulated)',
  follower: 'Follower (simulated)',
  driftA: 'Drift pair A (simulated)',
  driftB: 'Drift pair B (simulated)',
  driftMerged: 'Drift pair A+B merged (simulated)',
  driftClockIn: 'Drift pair clock in (simulated)',
  coarse: 'Coarse loopback, 1 ms (simulated)',
} as const;

export function createSimulatedRig(clock: TimerClock, options: SimulatedRigOptions = {}): SimulatedRig {
  const bpm = options.bpm ?? 120;
  const seed = options.seed ?? 1;
  // A decent master: 30 ppm slow, 0.15 ms phase jitter; simply running, as a device whose clock is on (runners,
  // written for hardware, never start it).
  const master = createClockSource({
    clock,
    autoStartMs: 50,
    id: 'sim-clock',
    name: SIMULATED_PORT_NAMES.clock,
    bpm,
    seed,
    tempoErrorPpm: 30,
    jitter: { kind: 'normal', mean: 0, sd: 0.15 },
  });
  // A DIN loopback through a USB interface: about 2 ms ± 0.3 ms plus wire time; a small buffer that overflows under load.
  const loopback = createLoopback({
    clock,
    id: 'sim-loopback',
    name: SIMULATED_PORT_NAMES.loopback,
    delay: { kind: 'normal', mean: 2, sd: 0.3 },
    byteMs: DIN_BYTE_MS,
    queueLimitBytes: 24,
    seed: seed + 1,
  });
  // A drum machine slaved to clock: 6 ms late, tight, its first note no earlier than 8 ms after Start, two beats to
  // settle after a tempo change.
  const follower = createFollower({
    clock,
    id: 'sim-follower',
    name: SIMULATED_PORT_NAMES.follower,
    offset: { kind: 'normal', mean: 6, sd: 0.3 },
    pulsesPerNote: 6,
    startResponseMs: 8,
    tempoLagBeats: 2,
    seed: seed + 2,
  });
  // Two devices: 1 ms and 2.5 ms late on a shared clock; free-running, B is 50 ppm slow (3 ms per minute at any tempo).
  const drift = createDriftPair({
    clock,
    id: 'sim-drift',
    name: 'Drift pair',
    bpm,
    a: { offset: { kind: 'normal', mean: 1, sd: 0.2 } },
    b: { offset: { kind: 'normal', mean: 2.5, sd: 0.3 }, tempoErrorPpm: 50 },
    seed: seed + 3,
  });
  // The same loopback as above, seen through a stack that stamps input on a 1 ms grid.
  const coarse = createLoopback({
    clock,
    id: 'sim-coarse',
    name: SIMULATED_PORT_NAMES.coarse,
    delay: { kind: 'normal', mean: 2, sd: 0.3 },
    byteMs: DIN_BYTE_MS,
    timestampGridMs: 1,
    seed: seed + 4,
  });

  return {
    inputs: [master, loopback.input, follower.input, drift.inputA, drift.inputB, drift.merged, coarse.input],
    outputs: [loopback.output, follower.output, drift.output, coarse.output],
    configure(settings) {
      follower.setPulsesPerNote(settings.noteEvery === 'beat' ? 24 : 6);
      drift.mode = (settings.driftClock ?? 'timing') satisfies DriftMode;
      drift.bpm = settings.bpm ?? bpm;
    },
  };
}

/** True for the ports of the simulated rig (and any other simulated port). */
export function isSimulated(port: MidiPortInfo): boolean {
  return port.kind === 'simulated';
}
