/** Designed states (Core spec §7, Timing §12) and per-test device hints, each saying what to check. */
import type { RunState } from '../runners/api';
import type { TestId } from '../types';

export interface StateMessage {
  title: string;
  /** What to check, in order. */
  checks: string[];
}

export type PortProblem = 'unsupported' | 'denied' | 'no-devices' | 'port-busy' | 'mixed-ports' | 'missing-port';

export const PORT_STATES: Readonly<Record<PortProblem, StateMessage>> = {
  unsupported: {
    title: 'Web MIDI is not available in this browser',
    checks: [
      'Safari and iOS have no Web MIDI. Open this page in Chrome, Edge or Firefox to test real devices.',
      'The simulated ports keep working here, so you can try every test.',
    ],
  },
  denied: {
    title: 'MIDI permission was denied',
    checks: [
      'Allow MIDI for this site: click the icon left of the address bar and set MIDI devices to Allow.',
      'Then press “Use MIDI devices” again.',
    ],
  },
  'no-devices': {
    title: 'No MIDI devices found',
    checks: [
      'Check that the interface or device is connected by USB and switched on.',
      'Unplug and plug it back in; the port list updates by itself.',
      'The simulated ports work without hardware.',
    ],
  },
  'port-busy': {
    title: 'The port is busy',
    checks: [
      'Windows lets only one app open a MIDI port. Close your DAW or other MIDI software that uses this port.',
      'Then press Start again.',
    ],
  },
  'mixed-ports': {
    title: 'Simulated and real ports in one run',
    checks: ['Choose only simulated ports or only real ports for this test.'],
  },
  'missing-port': {
    title: 'Choose the ports first',
    checks: ['Pick the ports shown in the wiring diagram in the tool bar.'],
  },
};

export const RUN_STATES: Readonly<Record<RunState, StateMessage>> = {
  'no-clock': {
    title: 'No clock received yet',
    checks: [
      'Is the device set to send MIDI clock (often called Clock Out or Sync Out)?',
      'Is its transport running? Some devices send clock only while playing.',
      'Is the cable from the device’s MIDI out to the chosen input?',
    ],
  },
  'nothing-coming-in': {
    title: 'Nothing coming in',
    checks: [
      'Is the device sending notes to its MIDI out (not only to its internal sounds)?',
      'Is the chosen input the port the device is connected to?',
      'For clock follow: is the device set to follow external clock, and is its pattern playing?',
    ],
  },
  'loopback-not-connected': {
    title: 'Nothing came back',
    checks: [
      'Connect a cable from the interface’s MIDI out to its MIDI in, or turn on MIDI thru on the device in the chain.',
      'Check that output and input are the two ends of that cable.',
    ],
  },
  'wrong-port': {
    title: 'Notes are coming back on another port',
    checks: ['Choose as input the port the cable or device is actually connected to.'],
  },
};

export const HIDDEN_STATE: StateMessage = {
  title: 'The tab was hidden during this run',
  checks: ['Background tabs are throttled, so the timing of this run is not valid. Run again and keep this tab visible.'],
};

/** The generic hint per test; a device profile adds lines for that device (hints.ts). */
export const DEVICE_HINTS: Readonly<Record<TestId, string>> = {
  'self-test': 'Needs a loopback: a MIDI cable from your interface’s MIDI out to its own MIDI in. Without one, try the demo loopback to see how it works.',
  'clock-stability': 'Set the device to send MIDI clock and start its transport. Enter the tempo set on the device to also measure tempo accuracy.',
  'clock-follow': 'Set the device to follow external clock (sync in: MIDI or USB) and play a pattern with a note on every 16th (or every beat) sent to its MIDI out.',
  'round-trip': 'Use a loopback cable on your interface, or a device with MIDI thru or soft thru switched on in the chain.',
  drift: 'Both devices play a note on every beat to their MIDI out. With channels, set A and B to different MIDI channels and merge them into one input.',
  'own-clock': 'Needs the same loopback as the self-test. Shows whether this browser and interface are steady enough to be the clock for clock follow and drift.',
};

export const DEVICE_HINTS_NOTE = 'Choose your device’s port: when it has a device profile, hints for that device appear here.';
