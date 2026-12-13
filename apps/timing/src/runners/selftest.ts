/**
 * Precision self-test (Timing §7). Part 1: a burst of messages for the input timestamps (through the loopback when
 * an output is given, otherwise whatever arrives on the input). Part 2, only when the burst came back: Timing's own
 * clock through the loopback for 30 s, which gives the output scheduling jitter and the own-clock result.
 */
import { clockJitter, seededRandom } from '@miditools/core';
import { classifyPulses } from '../analysis/clock';
import { inputPrecision, outputScheduling } from '../analysis/selftest';
import type { SelfTestResult } from '../types';
import type { Runner, RunState } from './api';
import { ownClockSession } from './clock';
import { analysed, decimate, fmtMs, LEAD_MS, timedRun } from './common';

const BURST = 64;
/** Burst messages ~3 ms apart with a random fraction, so their stamps can show any grid the input has. */
const BURST_GAP_MS = 3;
/** Listen this long for the burst (or, without an output, for anything on the input). */
const BURST_WINDOW_MS = 1500;
const LISTEN_ONLY_MS = 2000;
const OWN_CLOCK_MS = 30_000;
/** Fewer burst messages back than this: no loopback, skip the own-clock part. */
const MIN_BACK = 5;

export const SELF_TEST_MS = LEAD_MS + BURST_WINDOW_MS + LEAD_MS + OWN_CLOCK_MS;

export const selfTestRunner: Runner = (ctx) =>
  timedRun(ctx, 'self-test', (control) => {
    const { input, output, clock } = ctx;
    const stamps: number[] = [];
    let collecting = true;
    const off = input?.addListener((m) => {
      if (collecting) stamps.push(m.timeStamp);
    });
    const scheduler = output && input ? ctx.scheduler : null;
    if (scheduler && output) {
      const rng = seededRandom(0x5e1f);
      let t = control.t0 + LEAD_MS;
      for (let i = 0; i < BURST; i++) {
        scheduler.send(output, [0x9f, i, 1], t);
        t += BURST_GAP_MS + rng.next();
      }
    }
    let session: ReturnType<typeof ownClockSession> | null = null;
    const burstEnd = control.t0 + LEAD_MS + (scheduler ? BURST_WINDOW_MS : LISTEN_ONLY_MS);
    const cancelPhase = clock.at(burstEnd, () => {
      collecting = false;
      off?.();
      // Clears the output of anything of the burst still queued.
      scheduler?.stop();
      if (!output || !input || stamps.length < MIN_BACK) {
        control.end();
        return;
      }
      // The own clock gets its full 30 s from when it starts: after a stall (a throttled tab, an accelerated clock
      // catching up) this callback can run past the run's planned end.
      const start = clock.now() + LEAD_MS;
      session = ownClockSession(ctx, start);
      control.setTotal(start + OWN_CLOCK_MS - control.t0);
    });
    return {
      totalMs: output && input ? SELF_TEST_MS : LEAD_MS + LISTEN_ONLY_MS,
      progress(elapsed) {
        const numbers: [string, string][] = [['Input timestamps', String(stamps.length)]];
        const pulses = session?.raw.pulses ?? [];
        if (session) numbers.push(['Own clock pulses', String(pulses.length)]);
        const out = pulses.length >= 3 ? outputScheduling(pulses) : null;
        if (out) numbers.push(['Output jitter P99', fmtMs(out.p99Ms)]);
        let state: RunState | undefined;
        if (!input) state = 'nothing-coming-in';
        else if (stamps.length === 0 && elapsed >= LEAD_MS + 1000) state = output ? 'loopback-not-connected' : 'nothing-coming-in';
        // Chart: the own clock's phase residuals once it runs; before that, the gaps between burst timestamps.
        let points: [number, number][] = [];
        const c = pulses.length >= 3 ? classifyPulses(pulses) : null;
        if (c && c.times.length >= 3) {
          const cj = clockJitter(c.times, c.pulseNumbers);
          points = decimate(c.times.map((t, i) => [t - control.t0, cj.residuals[i]!]));
        } else {
          points = stamps.slice(1).map((t, i) => [t - control.t0, t - stamps[i]!]);
        }
        return { samples: stamps.length + pulses.length, numbers, chart: { kind: 'offset', points }, state };
      },
      cleanup() {
        cancelPhase();
        off?.();
        scheduler?.stop();
        (session as ReturnType<typeof ownClockSession> | null)?.stop();
      },
      async finish(stoppedEarly) {
        const input = inputPrecision(stamps);
        const result: SelfTestResult = { test: 'self-test', input };
        const s = session as ReturnType<typeof ownClockSession> | null;
        if (!s) return { raw: null, result, judgement: null };
        const output = outputScheduling(s.raw.pulses);
        if (output) result.output = output;
        // Timing's own clock is judged against the input floor this self-test just measured.
        const own = await analysed(ctx, 'own-clock', s.raw, { stoppedEarly, floor: { inputMs: input.floorMs } });
        if (own.result.test === 'own-clock') result.ownClock = own.result;
        return { raw: s.raw, result, judgement: own.judgement };
      },
    };
  });
