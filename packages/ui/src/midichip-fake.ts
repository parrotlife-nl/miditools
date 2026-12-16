/**
 * A hub for tests of the MIDI chip and the tools that use it: its permission answer and its hardware ports are driven
 * by hand, which a real MidiHub can't do without a browser. Nothing here waits on time: request() settles when the
 * test calls grant() or refuse().
 */
import type { MidiInputPort, MidiMessageListener, MidiOutputPort, MidiPort, MidiStatus, PortDirection } from '@miditools/core';
import type { MidiChipHub } from './midichip';

/** A stand-in hardware port; its state is set through the hub's unplug() and plugIn(). */
type FakePort = (MidiInputPort | MidiOutputPort) & { state: 'connected' | 'disconnected' };

export class FakeMidiHub implements MidiChipHub {
  status: MidiStatus;
  error = '';
  readonly sysex: boolean;
  /** How often request() actually asked (picking a simulated port must leave it at 0). */
  requests = 0;
  private hardware: MidiPort[] = [];
  private simulated: MidiPort[] = [];
  private answer: ((s: MidiStatus) => void) | null = null;
  private portListeners = new Set<(port: MidiPort) => void>();
  private statusListeners = new Set<(status: MidiStatus) => void>();
  private ids = 0;

  constructor(options: { status?: 'idle' | 'unsupported' | 'ready'; sysex?: boolean } = {}) {
    this.status = options.status ?? 'idle';
    this.sysex = !!options.sysex;
  }

  request(): Promise<MidiStatus> {
    if (this.status === 'unsupported' || this.status === 'requesting' || this.status === 'ready') return Promise.resolve(this.status);
    this.requests++;
    this.error = '';
    this.setStatus('requesting');
    return new Promise((resolve) => (this.answer = resolve));
  }

  /** How often requestIfGranted() was called. */
  silentRequests = 0;
  /** Set before a component calls requestIfGranted() to act as a page granted MIDI before: it grants at once. */
  grantedBefore = false;

  requestIfGranted(): Promise<MidiStatus> {
    this.silentRequests++;
    if (this.grantedBefore && this.status === 'idle') this.setStatus('ready');
    return Promise.resolve(this.status);
  }

  /** The user allows the pending request. */
  grant() {
    this.setStatus('ready');
    this.settle();
  }

  /** The browser refuses, with its error text (`SecurityError: …`; Firefox's no-device refusal names its add-on). */
  refuse(error = 'SecurityError: Permission denied') {
    this.error = error;
    this.setStatus('denied');
    this.settle();
  }

  /** A hardware port, listed once access is granted, as the browser's are. */
  device(name: string, direction: PortDirection): MidiPort {
    const base = { id: `hw-${++this.ids}`, name, manufacturer: '', kind: 'hardware' as const, state: 'connected' as const };
    const port: FakePort =
      direction === 'input'
        ? { ...base, direction, addListener: (_fn: MidiMessageListener) => () => {} }
        : { ...base, direction, send: () => {}, clear: () => true };
    this.hardware.push(port);
    if (this.status === 'ready') this.emit(port);
    return port;
  }

  /** Adds a simulated port, as MidiHub.add does. */
  add(port: MidiPort) {
    if (this.simulated.includes(port)) return;
    this.simulated.push(port);
    this.emit(port);
  }

  /** Takes a port out of the list, as MidiHub.remove does (or the browser forgetting a device). */
  remove(port: MidiPort) {
    this.hardware = this.hardware.filter((p) => p !== port);
    this.simulated = this.simulated.filter((p) => p !== port);
    this.emit(port);
  }

  /** The port stays listed, disconnected, as Web MIDI's do. */
  unplug(port: MidiPort) {
    (port as FakePort).state = 'disconnected';
    this.emit(port);
  }

  plugIn(port: MidiPort) {
    (port as FakePort).state = 'connected';
    this.emit(port);
  }

  inputs(): MidiInputPort[] {
    return this.ports().filter((p): p is MidiInputPort => p.direction === 'input');
  }

  outputs(): MidiOutputPort[] {
    return this.ports().filter((p): p is MidiOutputPort => p.direction === 'output');
  }

  onStateChange(fn: (port: MidiPort) => void): () => void {
    this.portListeners.add(fn);
    return () => this.portListeners.delete(fn);
  }

  onStatusChange(fn: (status: MidiStatus) => void): () => void {
    this.statusListeners.add(fn);
    return () => this.statusListeners.delete(fn);
  }

  /** Listeners on the hub, for tests that check a component removed its own. */
  get listeners(): number {
    return this.portListeners.size + this.statusListeners.size;
  }

  private ports(): MidiPort[] {
    return [...(this.status === 'ready' ? this.hardware : []), ...this.simulated];
  }

  private settle() {
    const a = this.answer;
    this.answer = null;
    a?.(this.status);
  }

  private emit(port: MidiPort) {
    for (const fn of this.portListeners) fn(port);
  }

  private setStatus(s: MidiStatus) {
    this.status = s;
    for (const fn of this.statusListeners) fn(s);
  }
}
