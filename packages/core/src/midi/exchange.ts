/**
 * One SysEx request and its answer (Librarian §6, Profiles' SysEx sandbox, Identity Requests): send a message, collect
 * the SysEx replies that belong to it until enough have arrived, with a timeout and pacing between requests; or, raw,
 * collect every SysEx reply until the line goes quiet.
 */
import { performanceClock, type TimerClock } from '../scheduler/clock';
import type { MidiInputPort, MidiMessage, MidiOutputPort } from './types';

/** The input the device answers on and the output it listens to. */
export interface SysexPorts {
  input: MidiInputPort;
  output: MidiOutputPort;
}

/** What every exchange takes: its place in the output port's queue, pacing, clock and cancelling. */
interface SysexTurnOptions {
  /**
   * Least time between two requests on the same output, ms. Devices drop requests that come too fast, and the pause
   * must hold across calls (a backup reads slot after slot), so it is kept per output port.
   */
  paceMs?: number;
  /** Default performance.now() and setTimeout; tests pass the simulated ports' VirtualClock. */
  clock?: TimerClock;
  /** Cancels the exchange while it is queued or waiting for its answer. */
  signal?: AbortSignal;
}

export interface SysexExchangeOptions extends SysexTurnOptions {
  /** Whether a SysEx message is (the next) part of the answer; `index` counts the parts accepted so far. Default: all. */
  accept?: (data: Uint8Array, index: number) => boolean;
  /** Parts that make up the answer. Default 1; 0 sends without waiting. */
  count?: number;
  /** Longest wait for the next part, from sending or from the last part, ms. Default 2000. */
  timeoutMs?: number;
}

/** Raw mode: every SysEx message that arrives, until the line goes quiet. */
export interface SysexCollectOptions extends SysexTurnOptions {
  until: {
    /** Ends after this long with no new SysEx message, from the last one or from sending, ms. Must be > 0. */
    quietMs: number;
    /** Ends at this long after sending, however much is still arriving, ms. Must be >= quietMs. */
    maxMs: number;
  };
}

/** One collected SysEx message; `t` is its arrival timestamp in ms after the request was sent. */
export interface TimedSysex {
  t: number;
  data: Uint8Array;
}

/** No complete answer in time; `received` holds the parts that did arrive. */
export class SysexTimeoutError extends Error {
  constructor(readonly received: MidiMessage[], readonly expected: number) {
    super(`No answer in time: ${received.length} of ${expected} SysEx message${expected === 1 ? '' : 's'} received`);
    this.name = 'SysexTimeoutError';
  }
}

interface PortState {
  /** When the last request on this output went out. */
  sent?: number;
  /** The exchange in progress or queued last; the next one starts after it settles. */
  tail: Promise<unknown>;
}

const ports = new WeakMap<MidiOutputPort, PortState>();

const abortError = (signal: AbortSignal): Error =>
  signal.reason instanceof Error ? signal.reason : new DOMException('The SysEx exchange was aborted', 'AbortError');

const isSysex = (msg: MidiMessage) => msg.data[0] === 0xf0;

interface TurnContext {
  clock: TimerClock;
  /** When the request went out; set just before `sent` runs. */
  sentAt: number;
  finish(err?: Error): void;
  /** A timer that setting again replaces; every timer is cancelled when the exchange ends. */
  timer(): (t: number, fn: () => void) => void;
}

/** What one kind of exchange does with its turn on the port. */
interface Turn<T> {
  listen: boolean;
  /** Every input message while listening and not yet finished. */
  message(msg: MidiMessage): void;
  /** Right after send() returned, unless a reply that came during send() already finished the exchange. */
  sent(): void;
  result(): T;
}

/**
 * Waits for the output port's turn and its pacing, listens, sends, and lets `make`'s turn decide when it is done.
 * The listener attaches before send(), so a reply that arrives while send() is still running (a device answering at
 * once, a send that takes time) counts like any later one. Every path removes the listener and the timers.
 */
function takeTurn<T>(io: SysexPorts, request: ArrayLike<number>, options: SysexTurnOptions, make: (ctx: TurnContext) => Turn<T>): Promise<T> {
  const clock = options.clock ?? performanceClock;
  const { signal } = options;
  const data = Uint8Array.from(request);
  let state = ports.get(io.output);
  if (!state) ports.set(io.output, (state = { tail: Promise.resolve() }));
  const port = state;

  const run = () =>
    new Promise<T>((resolve, reject) => {
      const cancels: (() => void)[] = [];
      let unlisten = () => {};
      let done = false;
      const finish = (err?: Error) => {
        if (done) return;
        done = true;
        for (const cancel of cancels) cancel();
        unlisten();
        signal?.removeEventListener('abort', onAbort);
        if (err) reject(err);
        else resolve(turn.result());
      };
      const timer = () => {
        let cancel = () => {};
        cancels.push(() => cancel());
        return (t: number, fn: () => void) => {
          cancel();
          cancel = clock.at(t, fn);
        };
      };
      const ctx: TurnContext = { clock, sentAt: NaN, finish, timer };
      const turn = make(ctx);
      const onAbort = () => finish(abortError(signal!));
      if (signal?.aborted) return onAbort();
      signal?.addEventListener('abort', onAbort);
      const due = Math.max(clock.now(), port.sent === undefined ? -Infinity : port.sent + (options.paceMs ?? 0));
      timer()(due, () => {
        if (done) return;
        if (turn.listen) {
          unlisten = io.input.addListener((msg) => {
            if (!done) turn.message(msg);
          });
        }
        port.sent = ctx.sentAt = clock.now();
        try {
          io.output.send(data);
        } catch (err) {
          finish(err as Error);
          return;
        }
        if (!done) turn.sent();
      });
    });

  const result = port.tail.then(run, run);
  port.tail = result.catch(() => undefined);
  return result;
}

/**
 * Raw mode (`until`): sends `request` and resolves with every SysEx message that arrives from the moment it was sent
 * (no matching; other messages are ignored), each with its time after sending. It ends `quietMs` after the last
 * message, or after sending if none came, or at `maxMs` after sending, whichever is first. An empty list is a valid
 * answer, not an error.
 */
export function exchangeSysex(io: SysexPorts, request: ArrayLike<number>, options: SysexCollectOptions): Promise<TimedSysex[]>;
/**
 * Sends `request` and resolves with the accepted replies, in arrival order.
 */
export function exchangeSysex(io: SysexPorts, request: ArrayLike<number>, options?: SysexExchangeOptions): Promise<MidiMessage[]>;
/**
 * Exchanges on one output run one after another, in both modes: replies carry no request id, so two requests in
 * flight on one device could take each other's answers. `signal` aborts a queued or waiting exchange; an aborted one
 * never sends once it is aborted, and the queue goes on. Both modes listen from just before send(): a reply that
 * arrives while send() is still running is collected, its time counted from just before send().
 */
export function exchangeSysex(
  io: SysexPorts, request: ArrayLike<number>, options: SysexExchangeOptions | SysexCollectOptions = {},
): Promise<MidiMessage[] | TimedSysex[]> {
  if ('until' in options) return collectSysex(io, request, options);
  const count = options.count ?? 1;
  const timeoutMs = options.timeoutMs ?? 2000;
  const accept = options.accept ?? (() => true);
  return takeTurn(io, request, options, (ctx) => {
    const got: MidiMessage[] = [];
    const wait = ctx.timer();
    const arm = () => wait(ctx.clock.now() + timeoutMs, () => ctx.finish(new SysexTimeoutError(got, count)));
    return {
      listen: count > 0,
      message(msg) {
        if (!isSysex(msg) || !accept(msg.data, got.length)) return;
        got.push(msg);
        if (got.length >= count) ctx.finish();
        else arm();
      },
      sent() {
        if (count > 0) arm();
        else ctx.finish();
      },
      result: () => got,
    };
  });
}

function collectSysex(io: SysexPorts, request: ArrayLike<number>, options: SysexCollectOptions): Promise<TimedSysex[]> {
  const { quietMs, maxMs } = options.until;
  if (!(quietMs > 0)) throw new RangeError(`exchangeSysex: until.quietMs must be > 0 (got ${quietMs})`);
  if (!(maxMs >= quietMs)) throw new RangeError(`exchangeSysex: until.maxMs must be >= quietMs (got ${maxMs}, quietMs ${quietMs})`);
  return takeTurn(io, request, options, (ctx) => {
    const got: TimedSysex[] = [];
    const quiet = ctx.timer();
    const cap = ctx.timer();
    const end = () => ctx.finish();
    return {
      listen: true,
      message(msg) {
        if (!isSysex(msg)) return;
        got.push({ t: msg.timeStamp - ctx.sentAt, data: msg.data });
        quiet(ctx.clock.now() + quietMs, end);
      },
      sent() {
        cap(ctx.sentAt + maxMs, end);
        // A reply during send() already set the quiet timer, from its own arrival.
        if (!got.length) quiet(ctx.sentAt + quietMs, end);
      },
      result: () => got,
    };
  });
}
