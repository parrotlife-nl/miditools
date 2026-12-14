import { describe, expect, test } from 'vitest';
import { createSysexDevice, exchangeSysex, VirtualClock, type MidiInputPort, type MidiMessage, type MidiOutputPort, type TimerClock } from '../src/index';

/** Ports that record what is sent and when, count their listeners, and let a test answer by hand. */
function fakePorts(clock: VirtualClock) {
  const listeners = new Set<(m: MidiMessage) => void>();
  const sent: { t: number; data: number[] }[] = [];
  const input = {
    id: 'in', name: 'in', direction: 'input',
    addListener(fn: (m: MidiMessage) => void) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  } as unknown as MidiInputPort;
  const output = { id: 'out', name: 'out', direction: 'output', send: (d: ArrayLike<number>) => sent.push({ t: clock.now(), data: Array.from(d) }) } as unknown as MidiOutputPort;
  const reply = (...data: number[]) => [...listeners].forEach((fn) => fn({ data: Uint8Array.from(data), timeStamp: clock.now() } as MidiMessage));
  return { ports: { input, output }, sent, reply, listening: () => listeners.size };
}

/** Fake ports whose output's send() runs `during` before returning: a device answering at once, a send that takes time. */
function answeringPorts(clock: VirtualClock, during: (reply: (...data: number[]) => void) => void) {
  const f = fakePorts(clock);
  const output = { ...f.ports.output, send: (d: ArrayLike<number>) => {
    (f.ports.output as unknown as { send: (d: ArrayLike<number>) => void }).send(d);
    during(f.reply);
  } } as unknown as MidiOutputPort;
  return { ...f, ports: { input: f.ports.input, output } };
}

/** The clock's timers not yet run or cancelled. */
function counting(clock: VirtualClock) {
  let live = 0;
  const counted: TimerClock = {
    now: () => clock.now(),
    at(t, fn) {
      live++;
      let open = true;
      const close = () => {
        if (open) live--;
        open = false;
      };
      const cancel = clock.at(t, () => {
        close();
        fn();
      });
      return () => {
        close();
        cancel();
      };
    },
  };
  return { counted, pending: () => live };
}

const REQ = [0xf0, 0x7e, 0x7f, 0x06, 0x01, 0xf7];

const flush = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};
async function step(clock: VirtualClock, ms: number) {
  await flush();
  clock.advance(ms);
  await flush();
}
function track<T>(p: Promise<T>) {
  const s = { settled: false };
  p.then(() => (s.settled = true), () => (s.settled = true));
  return s;
}
const hex = (d: Uint8Array) => Array.from(d, (b) => b.toString(16).padStart(2, '0')).join(' ');

describe('exchangeSysex until quiet', () => {
  test('collects a 3-message reply in order, with times after sending, and ends quietMs after the last', async () => {
    const clock = new VirtualClock(100);
    const dev = createSysexDevice({
      clock, sysex: true, writable: false, replyDelay: 5, gapMs: 5,
      rules: [{ match: 'F0 41 10 11 F7', reply: ['F0 41 10 12 01 F7', 'F0 41 10 12 02 F7', 'F0 41 10 12 03 F7'] }],
    });
    const p = exchangeSysex(dev, [0xf0, 0x41, 0x10, 0x11, 0xf7], { clock, until: { quietMs: 20, maxMs: 1000 } });
    const s = track(p);
    await step(clock, 0);
    expect(dev.requests.map((r) => r.t)).toEqual([100]);
    // replies at 105, 110, 115; quiet from 115 ends at 135
    await step(clock, 34);
    expect(s.settled).toBe(false);
    await step(clock, 1);
    const got = await p;
    expect(got.map((m) => m.t)).toEqual([5, 10, 15]);
    expect(got.map((m) => hex(m.data))).toEqual(['f0 41 10 12 01 f7', 'f0 41 10 12 02 f7', 'f0 41 10 12 03 f7']);
    expect(dev.input.listening).toBe(false);
  });

  test('a message after the line went quiet is not collected', async () => {
    const clock = new VirtualClock();
    const f = fakePorts(clock);
    const p = exchangeSysex(f.ports, REQ, { clock, until: { quietMs: 10, maxMs: 500 } });
    await step(clock, 5);
    f.reply(0xf0, 0x01, 0xf7);
    await step(clock, 5);
    f.reply(0xf0, 0x02, 0xf7);
    await step(clock, 5);
    f.reply(0xf0, 0x03, 0xf7);
    // quiet from 15 ends at 25; the 4th message comes at 30
    await step(clock, 15);
    f.reply(0xf0, 0x04, 0xf7);
    const got = await p;
    expect(got.map((m) => m.t)).toEqual([5, 10, 15]);
    expect(got.map((m) => m.data[1])).toEqual([1, 2, 3]);
    expect(f.listening()).toBe(0);
  });

  test('maxMs ends it while the device keeps talking', async () => {
    const clock = new VirtualClock();
    const f = fakePorts(clock);
    const p = exchangeSysex(f.ports, REQ, { clock, until: { quietMs: 10, maxMs: 50 } });
    await step(clock, 4);
    f.reply(0xf0, 0x00, 0xf7);
    // a message every 5 ms: 4, 9, … 49, then 54 after the cap at 50
    for (let i = 1; i <= 10; i++) {
      await step(clock, 5);
      f.reply(0xf0, i, 0xf7);
    }
    const got = await p;
    expect(got.map((m) => m.t)).toEqual([4, 9, 14, 19, 24, 29, 34, 39, 44, 49]);
    expect(f.listening()).toBe(0);
  });

  test('no reply resolves with an empty list quietMs after sending', async () => {
    const clock = new VirtualClock();
    const f = fakePorts(clock);
    const p = exchangeSysex(f.ports, REQ, { clock, until: { quietMs: 30, maxMs: 100 } });
    const s = track(p);
    await step(clock, 29);
    expect(s.settled).toBe(false);
    await step(clock, 1);
    await expect(p).resolves.toEqual([]);
    expect(f.sent).toEqual([{ t: 0, data: REQ }]);
    expect(f.listening()).toBe(0);
  });

  test('waits its turn behind a normal exchange on the same output', async () => {
    const clock = new VirtualClock();
    const f = fakePorts(clock);
    const first = exchangeSysex(f.ports, [0xf0, 0x01, 0xf7], { clock });
    const raw = exchangeSysex(f.ports, [0xf0, 0x02, 0xf7], { clock, until: { quietMs: 5, maxMs: 100 } });
    await step(clock, 10);
    expect(f.sent.map((s) => s.data[1])).toEqual([1]);
    f.reply(0xf0, 0x11, 0xf7);
    expect((await first).map((m) => m.data[1])).toEqual([0x11]);
    await step(clock, 0);
    expect(f.sent.map((s) => [s.t, s.data[1]])).toEqual([[0, 1], [10, 2]]);
    await step(clock, 2);
    f.reply(0xf0, 0x22, 0xf7);
    // sent at 10, reply at 12, quiet ends at 17
    const s = track(raw);
    await step(clock, 4);
    expect(s.settled).toBe(false);
    await step(clock, 1);
    const got = await raw;
    expect(got.map((m) => [m.t, m.data[1]])).toEqual([[2, 0x22]]);
  });

  test('aborting mid-collection rejects and stops listening', async () => {
    const clock = new VirtualClock();
    const f = fakePorts(clock);
    const ac = new AbortController();
    const p = exchangeSysex(f.ports, REQ, { clock, signal: ac.signal, until: { quietMs: 50, maxMs: 500 } });
    await step(clock, 5);
    f.reply(0xf0, 0x01, 0xf7);
    await step(clock, 2);
    expect(f.listening()).toBe(1);
    ac.abort();
    await expect(p).rejects.toMatchObject({ name: 'AbortError' });
    expect(f.listening()).toBe(0);
  });

  test('ignores non-SysEx messages, which do not keep the line busy', async () => {
    const clock = new VirtualClock();
    const f = fakePorts(clock);
    const p = exchangeSysex(f.ports, REQ, { clock, until: { quietMs: 10, maxMs: 500 } });
    const s = track(p);
    await step(clock, 3);
    f.reply(0x90, 60, 100);
    await step(clock, 3);
    f.reply(0xf0, 0x01, 0xf7);
    // quiet from 6 ends at 16; a note at 14 does not move it
    await step(clock, 8);
    f.reply(0x80, 60, 0);
    await step(clock, 1);
    expect(s.settled).toBe(false);
    await step(clock, 1);
    const got = await p;
    expect(got.map((m) => [m.t, m.data[1]])).toEqual([[6, 1]]);
  });

  test('a reply while send() is still running is collected, and the line is quiet from it, not from sending', async () => {
    const clock = new VirtualClock();
    // send() takes 3 ms and the device answers before it returns.
    const f = answeringPorts(clock, (reply) => {
      clock.advance(3);
      reply(0xf0, 0x01, 0xf7);
    });
    const p = exchangeSysex(f.ports, REQ, { clock, until: { quietMs: 10, maxMs: 500 } });
    const s = track(p);
    // sent at 0, reply at 3 (send() leaves the clock there): quiet until 13, not 10
    await step(clock, 0);
    expect(clock.now()).toBe(3);
    await step(clock, 9);
    expect(s.settled).toBe(false);
    await step(clock, 1);
    const got = await p;
    expect(got.map((m) => [m.t, m.data[1]])).toEqual([[3, 1]]);
    expect(f.listening()).toBe(0);
  });

  test('refuses quietMs <= 0 and maxMs < quietMs', () => {
    const clock = new VirtualClock();
    const f = fakePorts(clock);
    expect(() => exchangeSysex(f.ports, REQ, { clock, until: { quietMs: 0, maxMs: 10 } })).toThrow(RangeError);
    expect(() => exchangeSysex(f.ports, REQ, { clock, until: { quietMs: 20, maxMs: 10 } })).toThrow(RangeError);
    expect(f.sent).toEqual([]);
  });
});

describe('exchangeSysex with a reply before send() returns', () => {
  test('the reply is the answer and no timer is left behind', async () => {
    const clock = new VirtualClock();
    const { counted, pending } = counting(clock);
    const f = answeringPorts(clock, (reply) => reply(0xf0, 0x7e, 0x10, 0x06, 0x02, 0xf7));
    const p = exchangeSysex(f.ports, REQ, { clock: counted });
    await step(clock, 0);
    const got = await p;
    expect(got.map((m) => hex(m.data))).toEqual(['f0 7e 10 06 02 f7']);
    expect(f.listening()).toBe(0);
    expect(pending()).toBe(0);
  });
});
