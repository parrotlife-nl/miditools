/** Meter & bars (proposal §6.3): the bar grid in ticks. */
import type { Meter } from '../model/raw';
import { barTicks } from '../model/music';

/** A meter forced on a range of bars (0-based, inclusive). */
export interface MeterOverride {
  from: number;
  to: number;
  meter?: Meter;
}

export interface Bar {
  index: number;
  start: number;
  length: number;
  meter: Meter;
}

/**
 * The bars from tick 0 on, without end: a meter-map entry takes effect at the first bar starting at or after it
 * (within a tick); an override wins for its bars.
 */
export function* barSeries(defaultMeter: Meter, meterMap: { at: number; meter: Meter }[], overrides: MeterOverride[] = []): Generator<Bar, never> {
  let start = 0;
  let fileMeter = defaultMeter;
  const map = [...meterMap].sort((a, b) => a.at - b.at);
  let mi = 0;
  for (let i = 0; ; i++) {
    while (mi < map.length && map[mi].at <= start + 1) fileMeter = map[mi++].meter;
    let meter = fileMeter;
    for (const o of overrides) if (o.meter && i >= o.from && i <= o.to) meter = o.meter;
    const length = barTicks(meter);
    yield { index: i, start, length, meter };
    start += length;
  }
}

export function buildBars(
  endTick: number,
  defaultMeter: Meter,
  meterMap: { at: number; meter: Meter }[],
  overrides: MeterOverride[],
  minBars = 1,
): Bar[] {
  const bars: Bar[] = [];
  for (const bar of barSeries(defaultMeter, meterMap, overrides)) {
    if (bar.index >= 10000 || (bar.index >= minBars && bar.start >= endTick - 1)) break;
    bars.push(bar);
  }
  return bars;
}

export function barAt(bars: Bar[], tick: number): number {
  let lo = 0;
  let hi = bars.length - 1;
  if (tick < bars[0].start) return 0;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (bars[mid].start <= tick) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}
