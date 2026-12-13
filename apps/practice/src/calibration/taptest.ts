/**
 * The tap test (proposal §9.6): 16 clicks through the current output, the player taps along on any key or pad, and the
 * median offset of tap to click is the audio output latency. The pairing and the median are pure; TapTest runs the
 * clicks on the page clock and listens to the chosen input.
 */
import type { MidiInputPort, TimerClock } from '@miditools/core';

export const TAP_CLICKS = 16;
/** Fewer taps than this measure the player's luck, not the output: nothing is saved. */
export const TAP_MIN_TAPS = 8;
/** Click rate of the test. A click every 600 ms leaves room for a late Bluetooth output and an early tap. */
export const TAP_BPM = 100;
export const TAP_INTERVAL_MS = 60000 / TAP_BPM;
/**
 * A tap up to this much before a click belongs to that click (a player tapping ahead of what they hear); any later
 * tap belongs to the last click before it. So a latency between −150 and +450 ms is measured.
 */
export const TAP_EARLY_MS = 150;
/** Time from pressing Start to the first click, so the player hears where the beat is from the start. */
export const TAP_LEAD_MS = 600;
/** The result waits this long after the last click's window, so a tap stamped just inside it has surely arrived. */
export const TAP_GRACE_MS = 50;

/** The median; for an even count the mean of the middle two. Null for no values. */
export function median(xs: readonly number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/**
 * Per click, the offset of its first tap (tap − click, ms), or null when it got none: a click owns the taps from
 * `early` before it to `early` before the next click's time (the next click, or `interval` after the last). Taps need
 * not be sorted.
 */
export function tapOffsets(clicks: readonly number[], taps: readonly number[], early = TAP_EARLY_MS, interval = TAP_INTERVAL_MS): (number | null)[] {
  const out: (number | null)[] = clicks.map(() => null);
  for (const t of [...taps].sort((a, b) => a - b)) {
    let k = -1;
    for (let i = 0; i < clicks.length && clicks[i] - early <= t; i++) k = i;
    if (k >= 0 && out[k] === null && t - clicks[k] < interval - early) out[k] = t - clicks[k];
  }
  return out;
}

export interface TapResult {
  /** Per click: tap − click, ms, or null without a tap. */
  offsets: (number | null)[];
  /** Clicks that got a tap. */
  tapped: number;
  /** The median offset, ms: the latency to save. Null when refused. */
  latencyMs: number | null;
  /** Why nothing is saved, in plain words; null when the latency can be saved. */
  refused: string | null;
}

export function tapResult(clicks: readonly number[], taps: readonly number[]): TapResult {
  const offsets = tapOffsets(clicks, taps);
  const got = offsets.filter((o): o is number => o !== null);
  if (got.length < TAP_MIN_TAPS) {
    return { offsets, tapped: got.length, latencyMs: null, refused: `Only ${got.length} of ${clicks.length} clicks got a tap; at least ${TAP_MIN_TAPS} are needed. Nothing was saved: tap along again.` };
  }
  const m = median(got)!;
  // An output can't play a click before it is sent: a median before the clicks means taps on the wrong click.
  if (m < 0) {
    return { offsets, tapped: got.length, latencyMs: null, refused: `Your taps came ${Math.round(-m)} ms before the clicks: more likely taps on the wrong click than a delay. Nothing was saved: tap on each click as you hear it.` };
  }
  return { offsets, tapped: got.length, latencyMs: m, refused: null };
}

/** Click times of a test starting at `start`. */
export const clickTimes = (start: number): number[] => Array.from({ length: TAP_CLICKS }, (_, i) => start + TAP_LEAD_MS + i * TAP_INTERVAL_MS);

export interface TapTestOptions {
  clock: TimerClock;
  input: MidiInputPort | null;
  /** Plays one click at clock time `t` (the first of each four accented); also given every click of a simulated tapper. */
  click: (t: number, accent: boolean) => void;
  /** A tap arrived (for the count on screen). */
  onTap?: (n: number) => void;
  onDone: (r: TapResult) => void;
}

/** One run of the tap test. Clicks are handed to the output up front; the result comes after the last click's window. */
export class TapTest {
  readonly clicks: number[];
  private taps: number[] = [];
  private stopListening: (() => void) | null = null;
  private cancelTimer: (() => void) | null = null;
  running = true;

  constructor(private opts: TapTestOptions) {
    const now = opts.clock.now();
    this.clicks = clickTimes(now);
    this.clicks.forEach((t, i) => opts.click(t, i % 4 === 0));
    // Note-ons only, by the message's own timestamp (Core spec §4.1); any key or pad counts.
    this.stopListening =
      opts.input?.addListener((m) => {
        const d = m.data;
        if ((d[0] & 0xf0) !== 0x90 || d[2] === 0) return;
        this.taps.push(m.timeStamp);
        opts.onTap?.(this.taps.length);
      }) ?? null;
    const end = this.clicks[this.clicks.length - 1] + TAP_INTERVAL_MS - TAP_EARLY_MS + TAP_GRACE_MS;
    this.cancelTimer = opts.clock.at(end, () => this.finish());
  }

  private finish() {
    this.halt();
    this.opts.onDone(tapResult(this.clicks, this.taps));
  }

  private halt() {
    this.running = false;
    this.stopListening?.();
    this.stopListening = null;
    this.cancelTimer?.();
    this.cancelTimer = null;
  }

  /** Stop without a result. Clicks already handed to the output may still sound. */
  cancel() {
    this.halt();
  }
}
