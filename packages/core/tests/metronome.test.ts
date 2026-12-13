import { describe, expect, test } from 'vitest';
import { Metronome, PPQ, Scheduler, VirtualClock, barSeries, beatMs, beatsOf, tickToMs, type Meter, type Segment, type TempoMap } from '../src/index';

function setup() {
  const clock = new VirtualClock(0);
  const scheduler = new Scheduler({ clock, ticks: clock.ticks() });
  const clicks: { t: number; accent: boolean; at: number }[] = [];
  const metro = new Metronome(scheduler, (t, accent) => clicks.push({ t, accent, at: clock.now() }));
  return { clock, metro, clicks };
}

const m = (count: number, unit: number) => ({ count, unit });
/** One open segment from bar 1 at 100 %: a plain run, as Score plays it. */
const open = (at: number): Segment[] => [{ at, from: 0, to: Infinity, rate: 1 }];
const ts = (clicks: { t: number }[]) => clicks.map((c) => c.t);
const accents = (clicks: { t: number; accent: boolean }[]) => clicks.filter((c) => c.accent).map((c) => c.t);

describe('Metronome, one open segment', () => {
  test('fixed 120 bpm in 4/4: a click every 500 ms, accent every 4', () => {
    const { clock, metro, clicks } = setup();
    metro.enabled = true;
    metro.start({ segments: open(1000), tempo: [{ at: 0, bpm: 120 }], meterMap: [{ at: 0, meter: m(4, 4) }] });
    // Quarter at 120 bpm = 500 ms; 4 beats per bar, so bars start at 1000 and 3000.
    clock.advanceTo(4600);
    expect(clicks.map((c) => c.t)).toEqual([1000, 1500, 2000, 2500, 3000, 3500, 4000, 4500]);
    expect(clicks.filter((c) => c.accent).map((c) => c.t)).toEqual([1000, 3000]);
    for (const c of clicks) expect(c.at).toBeLessThanOrEqual(c.t);
  });

  test('a tempo change 120 → 60 at bar 2 spreads the beats from there on', () => {
    const { clock, metro, clicks } = setup();
    metro.enabled = true;
    metro.start({ segments: open(0), tempo: [{ at: 0, bpm: 120 }, { at: 4 * PPQ, bpm: 60 }], meterMap: [{ at: 0, meter: m(4, 4) }] });
    // Bar 1 at 120 bpm: 0, 500, 1000, 1500. Bar 2 (tick 1920 = 2000 ms) at 60 bpm: 2000, 3000, 4000, 5000. Bar 3: 6000.
    clock.advanceTo(6100);
    expect(clicks.map((c) => c.t)).toEqual([0, 500, 1000, 1500, 2000, 3000, 4000, 5000, 6000]);
    expect(clicks.filter((c) => c.accent).map((c) => c.t)).toEqual([0, 2000, 6000]);
  });

  test('a meter change 4/4 → 3/4 at bar 2 moves the accents to the new bar lines', () => {
    const { clock, metro, clicks } = setup();
    metro.enabled = true;
    metro.start({ segments: open(0), tempo: [{ at: 0, bpm: 120 }], meterMap: [{ at: 0, meter: m(4, 4) }, { at: 4 * PPQ, meter: m(3, 4) }] });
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
    metro.start({ segments: open(4100), tempo: [{ at: 0, bpm: 90 }], meterMap: [{ at: 0, meter: m(6, 8) }], countInBars: 2 });
    clock.advanceTo(7800);
    expect(clicks.map((c) => c.t)).toEqual([100, 1100, 2100, 3100, 4100, 5100, 6100, 7100]);
    expect(clicks.filter((c) => c.accent).map((c) => c.t)).toEqual([100, 2100, 4100, 6100]);
  });

  test('a tempo change in the middle of a beat: the beat falls where the tempo map puts it', () => {
    const { clock, metro, clicks } = setup();
    metro.enabled = true;
    metro.start({ segments: open(100), tempo: [{ at: 0, bpm: 120 }, { at: PPQ / 2, bpm: 60 }], meterMap: [{ at: 0, meter: m(4, 4) }] });
    // Beat 2 (tick 480): 240 ticks at 120 bpm = 250 ms, then 240 at 60 bpm = 500 ms → 100 + 750 = 850.
    // Then a beat per 1000 ms: 1850, 2850, and bar 2 at 3850.
    clock.advanceTo(3900);
    expect(clicks.map((c) => c.t)).toEqual([100, 850, 1850, 2850, 3850]);
    expect(clicks.filter((c) => c.accent).map((c) => c.t)).toEqual([100, 3850]);
  });

  test('the count-in uses the tempo and meter at tick 0', () => {
    const { clock, metro, clicks } = setup();
    metro.enabled = true;
    metro.start({ segments: open(2000), tempo: [{ at: 0, bpm: 120 }, { at: 3 * PPQ, bpm: 60 }], meterMap: [{ at: 0, meter: m(3, 4) }], countInBars: 1 });
    // Count-in: one 3/4 bar of 500 ms beats before 2000: 500, 1000, 1500.
    // Bar 1 at 120 bpm: 2000, 2500, 3000. Bar 2 (tick 1440 = 1500 ms) at 60 bpm: 3500, 4500, 5500. Bar 3: 6500.
    clock.advanceTo(6600);
    expect(clicks.map((c) => c.t)).toEqual([500, 1000, 1500, 2000, 2500, 3000, 3500, 4500, 5500, 6500]);
    expect(clicks.filter((c) => c.accent).map((c) => c.t)).toEqual([500, 2000, 3500, 6500]);
  });

  test('a one-bar count-in clicks even when the metronome is off; nothing after it', () => {
    const { clock, metro, clicks } = setup();
    metro.start({ segments: open(2050), tempo: [{ at: 0, bpm: 120 }], meterMap: [{ at: 0, meter: m(4, 4) }], countInBars: 1 });
    // 4 beats of 500 ms before 2050.
    clock.advanceTo(6000);
    expect(clicks.map((c) => c.t)).toEqual([50, 550, 1050, 1550]);
    expect(clicks.map((c) => c.accent)).toEqual([true, false, false, false]);
    for (const c of clicks) expect(c.at).toBeLessThanOrEqual(c.t);
  });

  test('switching off while running silences the beats; stop() cancels', () => {
    const { clock, metro, clicks } = setup();
    metro.enabled = true;
    metro.start({ segments: open(0), tempo: [{ at: 0, bpm: 60 }], meterMap: [{ at: 0, meter: m(4, 4) }] });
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
    metro.start({ segments: open(-1000), tempo: [{ at: 0, bpm: 60 }], meterMap: [{ at: 0, meter: m(4, 4) }] });
    clock.advanceTo(2500);
    expect(clicks.map((c) => c.t)).toEqual([0, 1000, 2000]);
  });

  test('maps without an entry at tick 0 are refused', () => {
    const { metro } = setup();
    expect(() => metro.start({ segments: open(0), tempo: [], meterMap: [{ at: 0, meter: m(4, 4) }] })).toThrow(/tempo map/);
    expect(() => metro.start({ segments: open(0), tempo: [{ at: 0, bpm: 120 }], meterMap: [{ at: 960, meter: m(4, 4) }] })).toThrow(/meter map/);
  });
});

describe('Metronome through segments', () => {
  test('at 50 %: beats twice as far apart, count-in at the slowed tempo', () => {
    const { clock, metro, clicks } = setup();
    metro.enabled = true;
    // 120 bpm = 500 ms a beat at 100 %, 1000 ms at 50 %. Count-in of one 4/4 bar before 4000: 0, 1000, 2000, 3000.
    metro.start({ segments: [{ at: 4000, from: 0, to: Infinity, rate: 0.5 }], tempo: [{ at: 0, bpm: 120 }], meterMap: [{ at: 0, meter: m(4, 4) }], countInBars: 1 });
    clock.advanceTo(8500);
    expect(ts(clicks)).toEqual([0, 1000, 2000, 3000, 4000, 5000, 6000, 7000, 8000]);
    expect(accents(clicks)).toEqual([0, 4000, 8000]);
  });

  test('a tempo change inside a loop pass, and the pass ends at its `to`', () => {
    const { clock, metro, clicks } = setup();
    metro.enabled = true;
    // 4/4, 120 bpm, 60 bpm from bar 3 (tick 3840 = 4000 ms). The pass plays bars 2–3: piece 2000 up to 8000.
    // Bar 2 at 500 ms beats: piece 2000, 2500, 3000, 3500 → clock 1000, 1500, 2000, 2500.
    // Bar 3 at 1000 ms beats: piece 4000, 5000, 6000, 7000 → clock 3000, 4000, 5000, 6000. Piece 8000 (bar 4) is the end.
    metro.start({ segments: [{ at: 1000, from: 2000, to: 8000, rate: 1 }], tempo: [{ at: 0, bpm: 120 }, { at: 8 * PPQ, bpm: 60 }], meterMap: [{ at: 0, meter: m(4, 4) }] });
    clock.advanceTo(9000);
    expect(ts(clicks)).toEqual([1000, 1500, 2000, 2500, 3000, 4000, 5000, 6000]);
    expect(accents(clicks)).toEqual([1000, 3000]);
  });

  test('4/4 → 3/4 from mid-bar at 50 %: accents on the piece’s bar lines, not the segment’s start', () => {
    const { clock, metro, clicks } = setup();
    metro.enabled = true;
    // 120 bpm. Bar 1 (4/4) 0–2000, bar 2 (3/4) at 2000, bar 3 at 3500, bar 4 at 5000 (piece ms).
    // From piece 2500 (bar 2, beat 2) at 50 %: piece 2500, 3000, 3500, 4000, 4500, 5000 → clock 0, 1000, … 5000.
    metro.start({ segments: [{ at: 0, from: 2500, to: Infinity, rate: 0.5 }], tempo: [{ at: 0, bpm: 120 }], meterMap: [{ at: 0, meter: m(4, 4) }, { at: 4 * PPQ, meter: m(3, 4) }] });
    clock.advanceTo(5100);
    expect(ts(clicks)).toEqual([0, 1000, 2000, 3000, 4000, 5000]);
    expect(accents(clicks)).toEqual([2000, 5000]);
  });

  test('a loop jump: pass 2 starts accented at its own clock time and rate; the count-in is not repeated', () => {
    const { clock, metro, clicks } = setup();
    metro.enabled = true;
    // 4/4, 120 bpm; the loop is bar 2 (piece 2000 up to 4000). Count-in: one bar of 500 ms before 3000.
    const segments: Segment[] = [{ at: 3000, from: 2000, to: 4000, rate: 1 }];
    metro.start({ segments, tempo: [{ at: 0, bpm: 120 }], meterMap: [{ at: 0, meter: m(4, 4) }], countInBars: 1 });
    clock.advanceTo(4000);
    // Pass 2 at 50 % (a speed trainer step) planned before the scheduler reaches it: 1000 ms beats from 5000.
    segments.push({ at: 5000, from: 2000, to: 4000, rate: 0.5 });
    clock.advanceTo(9500);
    expect(ts(clicks)).toEqual([1000, 1500, 2000, 2500, 3000, 3500, 4000, 4500, 5000, 6000, 7000, 8000]);
    expect(accents(clicks)).toEqual([1000, 3000, 5000]);
  });

  test('wait mode: no clicks while held; the beat on the chord sounds once when the next segment starts, even inside the look-ahead', () => {
    const { clock, metro, clicks } = setup();
    metro.enabled = true;
    // 60 bpm, 4/4: a beat every 1000 piece ms, bar 2 at 4000. The first chord is at piece 2000 (beat 3).
    const segments: Segment[] = [{ at: 0, from: 0, to: 2000, rate: 1 }];
    metro.start({ segments, tempo: [{ at: 0, bpm: 60 }], meterMap: [{ at: 0, meter: m(4, 4) }] });
    clock.advanceTo(3400);
    expect(ts(clicks)).toEqual([0, 1000]);
    // The chord is played at 3400; the next stretch starts at 3500, within the 200 ms look-ahead, up to the chord at 4000.
    segments.push({ at: 3500, from: 2000, to: 4000, rate: 1 });
    clock.advanceTo(5900);
    // Piece 2000 → 3500, piece 3000 → 4500; piece 4000 (bar 2, beat 1) is held.
    expect(ts(clicks)).toEqual([0, 1000, 3500, 4500]);
    segments.push({ at: 6000, from: 4000, to: Infinity, rate: 1 });
    clock.advanceTo(7100);
    // The piece's bar count goes on: piece 4000 is beat 1 of bar 2 and sounds at 6000, accented.
    expect(ts(clicks)).toEqual([0, 1000, 3500, 4500, 6000, 7000]);
    expect(accents(clicks)).toEqual([0, 6000]);
    for (const c of clicks) expect(c.at).toBeLessThanOrEqual(c.t);
  });

  test('the last segment’s `to` grown while running: the beats it now reaches play, inside the look-ahead too', () => {
    const { clock, metro, clicks } = setup();
    metro.enabled = true;
    // 60 bpm, 4/4. Held at piece 1950, just before beat 3 (2000).
    const segments: Segment[] = [{ at: 0, from: 0, to: 1950, rate: 1 }];
    metro.start({ segments, tempo: [{ at: 0, bpm: 60 }], meterMap: [{ at: 0, meter: m(4, 4) }] });
    clock.advanceTo(1900);
    expect(ts(clicks)).toEqual([0, 1000]);
    // The next chord came early: the stretch runs on to piece 3500; beat 3 at 2000 is 100 ms ahead.
    segments[0].to = 3500;
    clock.advanceTo(5000);
    expect(ts(clicks)).toEqual([0, 1000, 2000, 3000]);
    for (const c of clicks) expect(c.at).toBeLessThanOrEqual(c.t);
  });

  test('the count-in takes the tempo and meter of the bar the first segment starts in, at its rate', () => {
    const { clock, metro, clicks } = setup();
    metro.enabled = true;
    // Bar 1: 4/4 at 120 bpm (0–2000 ms). From bar 2 (tick 1920): 3/4 at 60 bpm, 1000 ms beats, bar 3 at 5000.
    // Starting at bar 2 at 50 %: 2000 ms beats. Count-in: 3 beats before 6000 → 0, 2000, 4000.
    // Then piece 2000, 3000, 4000, 5000 → clock 6000, 8000, 10000, 12000 (bar 3, accented).
    metro.start({ segments: [{ at: 6000, from: 2000, to: Infinity, rate: 0.5 }], tempo: [{ at: 0, bpm: 120 }, { at: 4 * PPQ, bpm: 60 }], meterMap: [{ at: 0, meter: m(4, 4) }, { at: 4 * PPQ, meter: m(3, 4) }], countInBars: 1 });
    clock.advanceTo(12100);
    expect(ts(clicks)).toEqual([0, 2000, 4000, 6000, 8000, 10000, 12000]);
    expect(accents(clicks)).toEqual([0, 6000, 12000]);
  });

  test('`enabled` is read as each click fires: off during the count-in, on and off again mid-run', () => {
    const { clock, metro, clicks } = setup();
    // 60 bpm, 4/4, one bar of count-in before 4000. The scheduler hands clicks over up to 200 ms ahead.
    metro.start({ segments: open(4000), tempo: [{ at: 0, bpm: 60 }], meterMap: [{ at: 0, meter: m(4, 4) }], countInBars: 1 });
    clock.advanceTo(5500);
    expect(ts(clicks)).toEqual([0, 1000, 2000, 3000]);
    metro.enabled = true;
    clock.advanceTo(7500);
    expect(ts(clicks)).toEqual([0, 1000, 2000, 3000, 6000, 7000]);
    metro.enabled = false;
    clock.advanceTo(9500);
    expect(ts(clicks)).toEqual([0, 1000, 2000, 3000, 6000, 7000]);
  });

  test('a plan without segments is refused', () => {
    const { metro } = setup();
    expect(() => metro.start({ segments: [], tempo: [{ at: 0, bpm: 120 }], meterMap: [{ at: 0, meter: m(4, 4) }] })).toThrow(/segment/);
  });
});

/**
 * Main's metronome before segments, copied by hand: count-in at the tempo and meter of tick 0, then every beat at
 * `origin + tickToMs(beat)`. Score passes one open segment at `origin`, so its clicks must be these.
 */
function* mainClicks(plan: { origin: number; tempo: TempoMap; meterMap: { at: number; meter: Meter }[]; countInBars?: number }) {
  const meters = [...plan.meterMap].sort((a, b) => a.at - b.at);
  const meter0 = meters[0].meter;
  const { beats } = beatsOf(meter0);
  const len0 = beatMs(plan.tempo[0].bpm, meter0);
  const countIn = Math.max(0, Math.round(plan.countInBars ?? 0)) * beats;
  for (let k = 0; k < countIn; k++) yield { t: plan.origin - (countIn - k) * len0, accent: k % beats === 0 };
  for (const bar of barSeries(meter0, meters)) {
    const { beats: n, len } = beatsOf(bar.meter);
    for (let j = 0; j < n; j++) yield { t: plan.origin + tickToMs(bar.start + j * len, plan.tempo), accent: j === 0 };
  }
}

describe('Score’s plan: one open segment clicks as main did', () => {
  // 4/4 at 120 bpm; 3/4 from bar 2 (tick 1920); 90 bpm from bar 3 (tick 1920 + 1440 = 3360); 1 bar of count-in.
  const tempo: TempoMap = [{ at: 0, bpm: 120 }, { at: 3360, bpm: 90 }];
  const meterMap = [{ at: 0, meter: m(4, 4) }, { at: 4 * PPQ, meter: m(3, 4) }];

  test('the first bars, worked out by hand', () => {
    const { clock, metro, clicks } = setup();
    metro.enabled = true;
    metro.start({ segments: open(3000), tempo, meterMap, countInBars: 1 });
    // Count-in: 4 × 500 ms before 3000. Bar 1: 3000–4500. Bar 2 (3/4, piece 2000): 5000, 5500, 6000.
    // Bar 3 (piece 3500) at 90 bpm, 666.67 ms beats: 6500, 7166.67, 7833.33. Bar 4 at 8500.
    clock.advanceTo(8600);
    expect(clicks.map((c) => [Math.round(c.t * 100) / 100, c.accent])).toEqual([
      [1000, true], [1500, false], [2000, false], [2500, false],
      [3000, true], [3500, false], [4000, false], [4500, false],
      [5000, true], [5500, false], [6000, false],
      [6500, true], [7166.67, false], [7833.33, false],
      [8500, true],
    ]);
  });

  test('12 bars equal main’s clicks exactly', () => {
    const { clock, metro, clicks } = setup();
    metro.enabled = true;
    metro.start({ segments: open(3000), tempo, meterMap, countInBars: 1 });
    // Bar 13 starts at piece 3500 + 10 bars × 3 × 666.67 = 23500, clock 26500; compare what comes before it.
    clock.advanceTo(26400);
    const want: { t: number; accent: boolean }[] = [];
    for (const c of mainClicks({ origin: 3000, tempo, meterMap, countInBars: 1 })) {
      if (c.t >= 26400) break;
      want.push(c);
    }
    expect(want).toHaveLength(4 + 4 + 11 * 3);
    expect(clicks.filter((c) => c.t < 26400).map(({ t, accent }) => ({ t, accent }))).toEqual(want);
  });
});
