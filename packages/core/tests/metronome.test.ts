import { describe, expect, test } from 'vitest';
import { Metronome, PPQ, Scheduler, VirtualClock } from '../src/index';

function setup() {
  const clock = new VirtualClock(0);
  const scheduler = new Scheduler({ clock, ticks: clock.ticks() });
  const clicks: { t: number; accent: boolean; at: number }[] = [];
  const metro = new Metronome(scheduler, (t, accent) => clicks.push({ t, accent, at: clock.now() }));
  return { clock, metro, clicks };
}

const m = (count: number, unit: number) => ({ count, unit });

describe('Metronome', () => {
  test('fixed 120 bpm in 4/4: a click every 500 ms, accent every 4', () => {
    const { clock, metro, clicks } = setup();
    metro.enabled = true;
    metro.start({ origin: 1000, tempo: [{ at: 0, bpm: 120 }], meterMap: [{ at: 0, meter: m(4, 4) }] });
    // Quarter at 120 bpm = 500 ms; 4 beats per bar, so bars start at 1000 and 3000.
    clock.advanceTo(4600);
    expect(clicks.map((c) => c.t)).toEqual([1000, 1500, 2000, 2500, 3000, 3500, 4000, 4500]);
    expect(clicks.filter((c) => c.accent).map((c) => c.t)).toEqual([1000, 3000]);
    for (const c of clicks) expect(c.at).toBeLessThanOrEqual(c.t);
  });

  test('a tempo change 120 → 60 at bar 2 spreads the beats from there on', () => {
    const { clock, metro, clicks } = setup();
    metro.enabled = true;
    metro.start({ origin: 0, tempo: [{ at: 0, bpm: 120 }, { at: 4 * PPQ, bpm: 60 }], meterMap: [{ at: 0, meter: m(4, 4) }] });
    // Bar 1 at 120 bpm: 0, 500, 1000, 1500. Bar 2 (tick 1920 = 2000 ms) at 60 bpm: 2000, 3000, 4000, 5000. Bar 3: 6000.
    clock.advanceTo(6100);
    expect(clicks.map((c) => c.t)).toEqual([0, 500, 1000, 1500, 2000, 3000, 4000, 5000, 6000]);
    expect(clicks.filter((c) => c.accent).map((c) => c.t)).toEqual([0, 2000, 6000]);
  });

  test('a meter change 4/4 → 3/4 at bar 2 moves the accents to the new bar lines', () => {
    const { clock, metro, clicks } = setup();
    metro.enabled = true;
    metro.start({ origin: 0, tempo: [{ at: 0, bpm: 120 }], meterMap: [{ at: 0, meter: m(4, 4) }, { at: 4 * PPQ, meter: m(3, 4) }] });
    // 500 ms beats throughout. Bar 1 (4/4): 0–1500. Bar 2 (3/4) at 2000: 2000, 2500, 3000. Bar 3 at 3500, bar 4 at 5000.
    clock.advanceTo(5100);
    expect(clicks.map((c) => c.t)).toEqual([0, 500, 1000, 1500, 2000, 2500, 3000, 3500, 4000, 4500, 5000]);
    expect(clicks.filter((c) => c.accent).map((c) => c.t)).toEqual([0, 2000, 3500, 5000]);
  });

  test('6/8 counts two dotted-quarter beats per bar; two bars of count-in, then every beat while enabled', () => {
    const { clock, metro, clicks } = setup();
    metro.enabled = true;
    // Dotted quarter = 1.5 quarters; at 90 bpm a quarter is 666.67 ms, so a beat is 1000 ms and a bar 2000 ms.
    // Count-in of 2 bars = 4 beats before 4100: 100, 1100, 2100, 3100.
    metro.start({ origin: 4100, tempo: [{ at: 0, bpm: 90 }], meterMap: [{ at: 0, meter: m(6, 8) }], countInBars: 2 });
    clock.advanceTo(7800);
    expect(clicks.map((c) => c.t)).toEqual([100, 1100, 2100, 3100, 4100, 5100, 6100, 7100]);
    expect(clicks.filter((c) => c.accent).map((c) => c.t)).toEqual([100, 2100, 4100, 6100]);
  });

  test('a tempo change in the middle of a beat: the beat falls where the tempo map puts it', () => {
    const { clock, metro, clicks } = setup();
    metro.enabled = true;
    metro.start({ origin: 100, tempo: [{ at: 0, bpm: 120 }, { at: PPQ / 2, bpm: 60 }], meterMap: [{ at: 0, meter: m(4, 4) }] });
    // Beat 2 (tick 480): 240 ticks at 120 bpm = 250 ms, then 240 at 60 bpm = 500 ms → 100 + 750 = 850.
    // Then a beat per 1000 ms: 1850, 2850, and bar 2 at 3850.
    clock.advanceTo(3900);
    expect(clicks.map((c) => c.t)).toEqual([100, 850, 1850, 2850, 3850]);
    expect(clicks.filter((c) => c.accent).map((c) => c.t)).toEqual([100, 3850]);
  });

  test('the count-in uses the tempo and meter at tick 0', () => {
    const { clock, metro, clicks } = setup();
    metro.enabled = true;
    metro.start({ origin: 2000, tempo: [{ at: 0, bpm: 120 }, { at: 3 * PPQ, bpm: 60 }], meterMap: [{ at: 0, meter: m(3, 4) }], countInBars: 1 });
    // Count-in: one 3/4 bar of 500 ms beats before 2000: 500, 1000, 1500.
    // Bar 1 at 120 bpm: 2000, 2500, 3000. Bar 2 (tick 1440 = 1500 ms) at 60 bpm: 3500, 4500, 5500. Bar 3: 6500.
    clock.advanceTo(6600);
    expect(clicks.map((c) => c.t)).toEqual([500, 1000, 1500, 2000, 2500, 3000, 3500, 4500, 5500, 6500]);
    expect(clicks.filter((c) => c.accent).map((c) => c.t)).toEqual([500, 2000, 3500, 6500]);
  });

  test('a one-bar count-in clicks even when the metronome is off; nothing after it', () => {
    const { clock, metro, clicks } = setup();
    metro.start({ origin: 2050, tempo: [{ at: 0, bpm: 120 }], meterMap: [{ at: 0, meter: m(4, 4) }], countInBars: 1 });
    // 4 beats of 500 ms before 2050.
    clock.advanceTo(6000);
    expect(clicks.map((c) => c.t)).toEqual([50, 550, 1050, 1550]);
    expect(clicks.map((c) => c.accent)).toEqual([true, false, false, false]);
    for (const c of clicks) expect(c.at).toBeLessThanOrEqual(c.t);
  });

  test('switching off while running silences the beats; stop() cancels', () => {
    const { clock, metro, clicks } = setup();
    metro.enabled = true;
    metro.start({ origin: 0, tempo: [{ at: 0, bpm: 60 }], meterMap: [{ at: 0, meter: m(4, 4) }] });
    clock.advanceTo(2500);
    expect(clicks.map((c) => c.t)).toEqual([0, 1000, 2000]);
    metro.enabled = false;
    clock.advanceTo(4500);
    expect(clicks).toHaveLength(3);
    metro.enabled = true;
    metro.stop();
    expect(metro.running).toBe(false);
    clock.advanceTo(8000);
    expect(clicks).toHaveLength(3);
  });

  test('clicks that would come too late are skipped', () => {
    const { clock, metro, clicks } = setup();
    metro.enabled = true;
    metro.start({ origin: -1000, tempo: [{ at: 0, bpm: 60 }], meterMap: [{ at: 0, meter: m(4, 4) }] });
    clock.advanceTo(2500);
    expect(clicks.map((c) => c.t)).toEqual([0, 1000, 2000]);
  });

  test('maps without an entry at tick 0 are refused', () => {
    const { metro } = setup();
    expect(() => metro.start({ origin: 0, tempo: [], meterMap: [{ at: 0, meter: m(4, 4) }] })).toThrow(/tempo map/);
    expect(() => metro.start({ origin: 0, tempo: [{ at: 0, bpm: 120 }], meterMap: [{ at: 960, meter: m(4, 4) }] })).toThrow(/meter map/);
  });
});
