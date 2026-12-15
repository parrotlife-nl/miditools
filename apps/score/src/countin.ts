import { beatMs, beatsOf, type Meter } from '@miditools/core';

/** The Count-in select (UI conventions §3.3): bars of clicks before a take without clock. */
export const COUNT_IN_OPTIONS: [string, string][] = [['0', 'None'], ['1', '1 bar'], ['2', '2 bars']];

/** How long the count-in lasts: its bars at the take's tempo and meter. */
export function countInMs(bars: number, bpm: number, meter: Meter): number {
  return bars * beatsOf(meter).beats * beatMs(bpm, meter);
}
