/**
 * Large runs are analysed in a worker, small ones inline, with the same results either way (Timing §14). The worker
 * boundary is emulated with structuredClone and the same transfer lists, around the real handler of worker.ts.
 */
import { describe, expect, test, vi } from 'vitest';
import {
  inlineAnalyser,
  packRaw,
  packResult,
  rawSamples,
  unpackRaw,
  unpackResult,
  workerAnalyser,
  type AnalyseReply,
  type AnalyseRequest,
} from '../src/analysis/analyser';
import { handleRequest } from '../src/analysis/handler';
import { analyse, type AnalyseContext } from '../src/analysis/index';
import type { ClockRaw, PingRaw, RawData, TestId } from '../src/types';
import { CASES } from './cases/cases';

/** What postMessage does to a message: a structured clone, with the listed buffers moved instead of copied. */
const post = <T>(message: T, transfer: ArrayBuffer[]): T => structuredClone(message, { transfer });

/** The page side posts a packed request; the real handler answers on a later task, as the worker does. */
class BoundaryWorker {
  onmessage: ((e: MessageEvent<AnalyseReply>) => void) | null = null;
  onerror: ((e: ErrorEvent) => void) | null = null;
  received = 0;
  terminated = false;
  constructor(private mode: 'real' | 'crashes' = 'real') {}
  postMessage(req: AnalyseRequest, transfer: ArrayBuffer[]): void {
    const arrived = post(req, transfer);
    this.received++;
    setTimeout(() => {
      if (this.mode === 'crashes') return this.onerror?.({ message: 'worker script failed' } as ErrorEvent);
      const { reply, transfer: back } = handleRequest(arrived);
      this.onmessage?.({ data: post(reply, back) } as MessageEvent<AnalyseReply>);
    });
  }
  terminate(): void {
    this.terminated = true;
  }
}

/** A clean 120 BPM clock: 48 pulses a second. */
const clock = (n: number): ClockRaw => ({ kind: 'clock', pulses: Array.from({ length: n }, (_, i) => 1000 + (i * 500) / 24 + Math.sin(i) * 0.05), transport: [{ t: 990, type: 'start' }] });
const ctx: AnalyseContext = { settings: { length: 'default', bpm: 120 }, floor: { inputMs: 0.01, outputMs: 0.01 }, stoppedEarly: false };

/** One simulated case per raw kind; the round trip loses pings, so null return times cross the boundary too. */
const KINDS: [string, TestId][] = [
  ['clock-two-dropped', 'clock-stability'],
  ['loopback-loses-under-load', 'round-trip'],
  ['follower-6ms-late', 'clock-follow'],
  ['drift-3ms-per-minute', 'drift'],
];
const caseRaw = async (name: string): Promise<RawData> => (await CASES.find((c) => c.name === name)!.run()).raw!;

/**
 * Each test runs whole simulated cases on a virtual clock: up to 8.5 s alone, 30–39 s while other sessions' runs load
 * the machine (past vitest's 30 s default). Two minutes fits that work.
 */
const CASE_TIMEOUT_MS = 120_000;

describe('packing for the worker', { timeout: CASE_TIMEOUT_MS }, () => {
  test('counts samples per raw kind', () => {
    const pings: PingRaw = { kind: 'pings', pings: [{ sent: 0, note: 60, velocity: 1, returned: 2 }], loadPerSecond: 0, unmatched: 0 };
    expect(rawSamples(clock(5))).toBe(5);
    expect(rawSamples(pings)).toBe(1);
    expect(rawSamples({ kind: 'follow', clockSent: [1, 2], startSent: 0, notes: [3], noteEvery: '16th' })).toBe(3);
    expect(rawSamples({ kind: 'drift', a: [1], b: [2, 3], mode: 'timing' })).toBe(3);
  });

  test.each(KINDS)('raw data of %s survives packing, transfer and unpacking unchanged', async (name) => {
    const raw = await caseRaw(name);
    const packed = packRaw(raw);
    const arrived = post(packed, packed.columns.map((c) => c.buffer));
    // Transferred, not copied: the sender's buffers are detached.
    expect(packed.columns.every((c) => c.byteLength === 0)).toBe(true);
    expect(unpackRaw(arrived)).toEqual(raw);
  });

  test('a result packs its long arrays and pairs into transferable buffers and comes back equal', () => {
    const out = analyse('clock-stability', clock(2000), ctx)!;
    const { value, buffers } = packResult(out);
    expect(buffers.length).toBeGreaterThanOrEqual(2);
    expect(unpackResult(post(value, buffers))).toEqual(out);
    // Short arrays stay as they are.
    expect(packResult({ a: [1, 2], p: [[1, 2]] }).buffers).toEqual([]);
  });
});

describe('the worker’s handler', { timeout: CASE_TIMEOUT_MS }, () => {
  test.each(KINDS)('%s: the handler across the boundary gives what inline analysis gives', async (name, testId) => {
    const raw = await caseRaw(name);
    const packed = packRaw(raw);
    const req = post<AnalyseRequest>({ id: 7, test: testId, packed, ctx }, packed.columns.map((c) => c.buffer));
    const { reply, transfer } = handleRequest(req);
    const back = post(reply, transfer);
    expect(back.id).toBe(7);
    expect('out' in back && unpackResult(back.out)).toEqual(analyse(testId, raw, ctx));
  });

  test('an analysis that throws comes back as an error reply', () => {
    const packed = packRaw(clock(10));
    const { reply } = handleRequest({ id: 3, test: 'clock-stability', packed, ctx: undefined as unknown as AnalyseContext });
    expect(reply).toMatchObject({ id: 3, error: expect.any(String) });
  });
});

describe('workerAnalyser', () => {
  test('a small run is analysed inline; no worker is made', async () => {
    const make = vi.fn(() => new BoundaryWorker() as unknown as Worker);
    const a = workerAnalyser(make, 1000);
    expect(await a('clock-stability', clock(999), ctx)).toEqual(await inlineAnalyser('clock-stability', clock(999), ctx));
    expect(make).not.toHaveBeenCalled();
  });

  test('large runs go to one worker and come back the same as inline', async () => {
    const w = new BoundaryWorker();
    const make = vi.fn(() => w as unknown as Worker);
    const a = workerAnalyser(make, 1000);
    const [x, y] = await Promise.all([a('clock-stability', clock(1000), ctx), a('own-clock', clock(1200), ctx)]);
    expect(make).toHaveBeenCalledTimes(1);
    expect(w.received).toBe(2);
    expect(x).toEqual(analyse('clock-stability', clock(1000), ctx));
    expect(y).toEqual(analyse('own-clock', clock(1200), ctx));
  });

  test('the caller’s raw data is left intact after its copy was transferred', async () => {
    const raw = clock(1000);
    await workerAnalyser(() => new BoundaryWorker() as unknown as Worker, 10)('clock-stability', raw, ctx);
    expect(raw).toEqual(clock(1000));
  });

  test('an analysis error in the worker rejects that run', async () => {
    const a = workerAnalyser(() => new BoundaryWorker() as unknown as Worker, 10);
    await expect(a('clock-stability', clock(20), undefined as unknown as AnalyseContext)).rejects.toThrow();
  });

  test('a worker that cannot run is dropped: pending and later runs are analysed inline', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const w = new BoundaryWorker('crashes');
    const make = vi.fn(() => w as unknown as Worker);
    const a = workerAnalyser(make, 10);
    expect(await a('clock-stability', clock(20), ctx)).toEqual(analyse('clock-stability', clock(20), ctx));
    expect(w.terminated).toBe(true);
    expect(await a('clock-stability', clock(30), ctx)).toEqual(analyse('clock-stability', clock(30), ctx));
    expect(make).toHaveBeenCalledTimes(1);
    expect(err).toHaveBeenCalledTimes(1);
    err.mockRestore();
  });

  test('a worker that cannot be made: the run is analysed inline', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const a = workerAnalyser(() => {
      throw new Error('no workers here');
    }, 10);
    expect(await a('clock-stability', clock(20), ctx)).toEqual(analyse('clock-stability', clock(20), ctx));
    err.mockRestore();
  });
});
