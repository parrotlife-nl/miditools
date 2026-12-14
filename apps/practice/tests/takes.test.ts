/**
 * Takes on a virtual clock, the cases a review found (PR #198): what a MIDI output is left with after Stop, live
 * grading cost and its equality with the final judge, misses on the calibrated timeline, and the metronome
 * following the file's tempo map and meter. Expected values are worked out by hand in the comments.
 */
import { VirtualClock, createPlayer, createScheduler, createReceiver, type MidiOutputPort, type PlayerEvent, type Received } from '@miditools/core';
import { describe, expect, test } from 'vitest';
import { expectedNotes, playedFromMessages, takeEvents } from '../src/files';
import { calibrate, judge } from '../src/judge';
import { defaultRoles, partNotes, playsDrums, readSong, type Song } from '../src/song';
import { MidiSound, type Sound } from '../src/sound/sound';
import { Transport, type TakeEnd, type TakeSetup } from '../src/transport';
import { conductor, note, practiceCases, smf } from './fixtures.build';

const START = 10_000;
type Ev = Parameters<typeof smf>[0][number][number];
const named = (text: string): Ev => [0, { meta: true, type: 'trackName', text }];

function rig(song: Song) {
  const clock = new VirtualClock(START);
  const scheduler = createScheduler(clock);
  const transport = new Transport(scheduler, clock);
  const ends: TakeEnd[] = [];
  transport.onEnd = (e) => ends.push(e);
  const roles = defaultRoles(song.rows);
  const expected = partNotes(song, roles);
  const base: TakeSetup = {
    song,
    roles,
    expected,
    drums: playsDrums(song.rows, roles),
    grid: null,
    strictness: 'normal',
    countInBars: 0,
    metronome: false,
    tempoPct: 100,
    loop: null,
    wait: false,
    latencyMs: 0,
    precisionFloorMs: 0,
    input: null,
    sound: null,
    clockOutput: null,
    player: null,
  };
  const view = expected.map((e) => ({ id: e.id, t: e.t, end: e.t + 100, key: Number(e.key), track: 0 }));
  return { clock, scheduler, transport, ends, base, view };
}

/** Notes still sounding and whether a clock pulse follows Stop, replaying what a device received in order. */
function leftOver(received: readonly Received[]) {
  const on = new Set<string>();
  let stopped = false;
  let pulseAfterStop = false;
  for (const { data } of received) {
    const type = data[0] & 0xf0;
    const ch = data[0] & 15;
    if (type === 0x90 && data[2] > 0) on.add(`${ch}:${data[1]}`);
    else if (type === 0x80 || type === 0x90) on.delete(`${ch}:${data[1]}`);
    else if (type === 0xb0 && data[1] === 123) for (const k of [...on]) if (k.startsWith(`${ch}:`)) on.delete(k);
    if (data[0] === 0xfc) stopped = true;
    if (data[0] === 0xf8 && stopped) pulseAfterStop = true;
    if (data[0] === 0xfa) stopped = false;
  }
  return { on: [...on], pulseAfterStop };
}

describe('a MIDI output after Stop, Enter or an unplugged input', () => {
  // 125 BPM (1 tick = 1 ms). Piano plays (0 and 1920); Bass backs with a long note on channel 2 at 1000 ms.
  const song = readSong(smf([conductor(), [named('Piano'), ...note(0, 240, 60), ...note(1920, 240, 62)], [named('Bass'), ...note(1000, 900, 40, 100, 1)]]), 'a.mid');

  /** A port like Chrome's: no MIDIOutput.clear(), so what was handed over still goes out. */
  const noClear = (port: MidiOutputPort): MidiOutputPort =>
    ({ ...port, id: port.id, name: port.name, kind: port.kind, direction: 'output', state: 'connected', manufacturer: '', send: (d: ArrayLike<number>, t?: number) => port.send(d, t), clear: () => false }) as MidiOutputPort;

  for (const [label, wrap] of [
    ['a port that can clear', (p: MidiOutputPort) => p],
    ['a port that cannot clear (Chrome)', noClear],
  ] as const) {
    for (const how of ['stop', 'restart', 'unplugged'] as const) {
      test(`${label}, ${how} 100 ms before a backing note: no note left on, no clock pulse after Stop`, () => {
        const r = rig(song);
        const rx = createReceiver({ clock: r.clock });
        const port = wrap(rx.output);
        r.transport.start({ ...r.base, sound: new MidiSound(r.scheduler, port), clockOutput: port }, r.view);
        const o = r.transport.origin;
        // The bass note-on at o + 1000 and clock pulses up to o + 1100 are within the 200 ms look-ahead: handed over.
        r.clock.advanceTo(o + 900);
        if (how === 'stop') r.transport.stop();
        else r.transport.abort(how);
        r.clock.advance(5000);
        const left = leftOver(rx.received);
        expect(left.on).toEqual([]);
        expect(left.pulseAfterStop).toBe(false);
        expect(rx.received.some((m) => m.data[0] === 0xfc)).toBe(true);
      });
    }
  }
});

describe('live grading', () => {
  test('stays cheap late in a long part: under 2 ms per note-on on average with 3000 notes', () => {
    // 3000 sixteenths at 125 BPM (120 ms apart) on four keys; the take plays only the last 200, 7 ms late.
    const N = 3000;
    const notes = Array.from({ length: N }, (_, i) => note(i * 120, 60, 36 + (i % 4))).flat();
    const song = readSong(smf([conductor(), [named('Pads'), ...notes]]), 'long.mid');
    const r = rig(song);
    const player = createPlayer({ clock: r.clock });
    const events: PlayerEvent[] = [];
    for (let i = N - 200; i < N; i++) events.push({ t: i * 120 + 7, data: [0x90, 36 + (i % 4), 90] }, { t: i * 120 + 67, data: [0x80, 36 + (i % 4), 0] });
    r.transport.start({ ...r.base, input: player, player: { port: player, events } }, r.view);
    const o = r.transport.origin;
    r.clock.advanceTo(o + (N - 200) * 120 - 1);
    const t0 = performance.now();
    // Up to just after the last note-on, before the take ends and is judged in full.
    r.clock.advanceTo(o + (N - 1) * 120 + 8);
    const perNote = (performance.now() - t0) / 200;
    expect(r.ends).toEqual([]);
    expect(perNote).toBeLessThan(2);
  });

  describe.each(Object.entries(practiceCases).filter(([, c]) => c.mode.kind === 'part'))('on %s', (name, c) => {
    test('the live grades at the end of the take equal the final judge', () => {
      const bytes = c.input();
      const song = readSong(bytes, name);
      const r = rig(song);
      const roles = Object.fromEntries(song.rows.map((row) => [row.id, row.notes ? 'play' : 'mute'] as const));
      const expected = partNotes(song, roles);
      const view = expected.map((e) => ({ id: e.id, t: e.t, end: e.t + 100, key: Number(e.key), track: 0 }));
      const player = createPlayer({ ...c.player, clock: r.clock });
      const got: { t: number; data: number[] }[] = [];
      const events = takeEvents(c.take());
      const drums = playsDrums(song.rows, roles);
      r.transport.start({ ...r.base, roles, expected, drums, input: player, player: { port: player, events } }, view);
      const o = r.transport.origin;
      player.addListener((m) => got.push({ t: m.timeStamp - o, data: [...m.data] }));
      r.clock.advanceTo(o + Math.max(...events.map((e) => e.t)) + 1);
      expect(r.ends).toEqual([]);
      const live = r.transport.frame(Infinity, -Infinity, Infinity).notes.filter((n) => n.id !== null);
      const final = judge(expectedNotes(bytes), calibrate(playedFromMessages(got), 0), { drums, precisionFloorMs: 0, barStarts: song.barStarts });
      expect(live.map((n) => [n.id, n.status, n.offsetMs])).toEqual(final.notes.map((n) => [n.expected.id, n.grade, n.offsetMs]));
      expect(r.transport.frame(Infinity, -Infinity, Infinity).extras.map((x) => [x.t, x.key])).toEqual(final.extras.map((x) => [x.t, Number(x.key)]));
    });
  });
});

describe('misses on the calibrated timeline', () => {
  // Keys at 0 and 960; latency 100: played raw at 100 is calibrated 0, On.
  const song = readSong(smf([conductor(), [named('Keys'), ...note(0, 240, 60), ...note(960, 240, 62)]]), 'b.mid');

  test('a note is missed only once now − latency is past its Off window; played late on the raw clock, it is On', () => {
    const r = rig(song);
    const player = createPlayer({ clock: r.clock });
    r.transport.start({ ...r.base, latencyMs: 100, input: player, player: { port: player, events: [{ t: 100, data: [0x90, 60, 96] }, { t: 200, data: [0x80, 60, 0] }] } }, r.view);
    const o = r.transport.origin;
    r.clock.advanceTo(o + 95);
    // 95 − 100 = −5: not yet past 0 + 90.
    expect(r.transport.frame(95, -2000, 3000).notes[0].status).toBe('pending');
    r.clock.advanceTo(o + 105);
    expect(r.transport.frame(105, -2000, 3000).notes[0].status).toBe('on');
    // The second note (960) is missed only after 960 + 90 + 100 = 1150.
    r.clock.advanceTo(o + 1149);
    expect(r.transport.frame(1149, -2000, 3000).notes[1].status).toBe('pending');
    r.clock.advanceTo(o + 1151);
    expect(r.transport.frame(1151, -2000, 3000).notes[1].status).toBe('missed');
  });
});

describe('the metronome follows the file', () => {
  function clicks(song: Song, countInBars = 0) {
    const r = rig(song);
    const got: [number, boolean][] = [];
    const sound: Sound = { note() {}, message() {}, click: (t, a) => got.push([t, a]), silence() {} };
    r.transport.start({ ...r.base, metronome: true, countInBars, sound }, r.view);
    const o = r.transport.origin;
    r.clock.advance(20_000);
    return got.map(([t, a]) => [t - o, a] as const);
  }

  test('a tempo change at bar 2: its beats follow the new tempo', () => {
    // 125 BPM in bar 1 (beat 480 ms, bar 1920), 62.5 BPM from tick 1920 (beat 960 ms).
    const song = readSong(
      smf([
        [[0, { meta: true, type: 'setTempo', microsecondsPerBeat: 480000 }], [1920, { meta: true, type: 'setTempo', microsecondsPerBeat: 960000 }]],
        [named('Keys'), ...note(0, 240, 60), ...note(1920, 240, 62), ...note(3840, 240, 64)],
      ]),
      'c.mid',
    );
    const got = clicks(song);
    expect(got.slice(0, 8)).toEqual([
      [0, true],
      [480, false],
      [960, false],
      [1440, false],
      [1920, true],
      [2880, false],
      [3840, false],
      [4800, false],
    ]);
  });

  test('a meter change at bar 2: 3/4 has three beats, the accent on its first', () => {
    // 125 BPM; 4/4 in bar 1 (ticks 0–1920), 3/4 from tick 1920: bar 2 beats at 1920, 2400, 2880; bar 3 at 3360.
    const ts = (t: number, n: number): Ev => [t, { meta: true, type: 'timeSignature', numerator: n, denominator: 4, metronome: 24, thirtyseconds: 8 }];
    const song = readSong(
      smf([[[0, { meta: true, type: 'setTempo', microsecondsPerBeat: 480000 }], ts(0, 4), ts(1920, 3)], [named('Keys'), ...note(0, 240, 60), ...note(3360, 240, 62)]]),
      'd.mid',
    );
    expect(clicks(song).slice(4, 8)).toEqual([
      [1920, true],
      [2400, false],
      [2880, false],
      [3360, true],
    ]);
  });

  test('the count-in uses the tempo and meter at the start', () => {
    // 125 BPM 4/4 at the start, 62.5 from bar 2: one bar of count-in is 4 beats of 480 ms before bar 1.
    const song = readSong(
      smf([
        [[0, { meta: true, type: 'setTempo', microsecondsPerBeat: 480000 }], [1920, { meta: true, type: 'setTempo', microsecondsPerBeat: 960000 }]],
        [named('Keys'), ...note(0, 240, 60)],
      ]),
      'e.mid',
    );
    expect(clicks(song, 1).slice(0, 5)).toEqual([
      [-1920, true],
      [-1440, false],
      [-960, false],
      [-480, false],
      [0, true],
    ]);
  });
});
