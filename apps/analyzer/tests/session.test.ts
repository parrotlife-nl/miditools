import { describe, expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import { analyzeEvents, fileToInputs } from '../src/engine';
import { SESSION_KEY, SessionAutosave } from '../src/project/autosave';
import { schemaProblems } from '@miditools/core';

const SCHEMA = 'analyzer-session.schema.json';
import { parseSession, sessionText, toSession, type SessionState } from '../src/project/session';
import { defaultLayout, parseLayout } from '../src/ui/layout';
import { Markers } from '../src/ui/markers';
import type { KeyValue } from '../src/ui/store';

const events = fileToInputs(new Uint8Array(readFileSync(`${process.cwd()}/tests/fixtures/midas/a12-slash-chords.mid`)), { clock: true, port: 'file', startMs: 1234.567 });

function state(): SessionState {
  const markers = new Markers();
  const snap = analyzeEvents(events);
  markers.drop(snap);
  markers.drop(snap);
  markers.setNote(2, 'the bridge');
  const layout = defaultLayout();
  layout.cards = layout.cards.slice(1);
  return {
    source: 'midifile',
    name: 'slash.mid',
    events,
    ports: [{ id: 'file', name: 'slash' }],
    voices: [],
    options: { window: 'all', clockPort: 'file', harmonyOff: ['file:2'], nominalBpm: 112 },
    layout,
    markers: markers.list,
  };
}

const withField = (patch: Record<string, unknown>) => JSON.stringify({ ...toSession(state()), ...patch });

describe('analyzer-session project file', () => {
  test('round trip: events, markers with snapshots, layout and options come back', () => {
    const s = state();
    expect(s.markers).toHaveLength(2);
    const back = parseSession(sessionText(s));
    // The layout goes through the layout reader, which settles card positions; the rest comes back as written.
    expect({ ...back, layout: null }).toEqual(JSON.parse(JSON.stringify({ ...s, layout: null })));
    expect(back.layout).toEqual(parseLayout(JSON.parse(JSON.stringify(s.layout))));
    expect(back.markers[1].note).toBe('the bridge');
    expect(back.layout.cards.map((c) => c.id).sort()).toEqual(s.layout.cards.map((c) => c.id).sort());
  });

  test('a session object passes the schema check; a damaged one does not', () => {
    const f = toSession(state(), new Date('2026-12-12T10:00:00Z'));
    expect(f).toMatchObject({ app: 'miditools', kind: 'analyzer-session', schemaVersion: 1, created: '2026-12-12T10:00:00.000Z' });
    expect(schemaProblems(f, SCHEMA)).toEqual([]);
    expect(schemaProblems({ ...f, extra: 1 }, SCHEMA)).toContain('(root): unknown key extra');
    expect(() => parseSession(withField({ options: { ...f.options, window: '8' } }))).toThrow(/damaged: \/options\/window/);
  });

  test('every written session passes the schema check, even with timestamps the file cannot hold', () => {
    const s = state();
    expect(schemaProblems(toSession(s), SCHEMA)).toEqual([]);
    const bad = { ...s, events: [...s.events, { port: 'file', t: NaN, bytes: [0x90, 60, 1] }, { port: 'file', t: -5, bytes: [0x80, 60, 0] }, { port: 'file', t: Infinity, bytes: [0xf8] }], markers: [...s.markers, { ...s.markers[0], id: 3, t: NaN }] };
    const f = toSession(bad);
    expect(schemaProblems(f, SCHEMA)).toEqual([]);
    expect(f.raw.events).toHaveLength(s.events.length);
    expect(f.markers.map((m) => m.id)).toEqual([1, 2]);
    expect(schemaProblems(toSession({ ...s, events: [], markers: [] }), SCHEMA)).toEqual([]);
    expect(() => parseSession(sessionText(bad))).not.toThrow();
  });

  test('refusals say what the file is', () => {
    expect(() => parseSession('not json')).toThrow('This is not a Miditools file: it is not JSON.');
    expect(() => parseSession('{"app":"other","kind":"x"}')).toThrow('This is not a Miditools file.');
    expect(() => parseSession(withField({ kind: 'score-project' }))).toThrow('This is a score-project file, not an Analyzer project.');
    expect(() => parseSession(withField({ kind: 'analyzer-bars' }))).toThrow('This is an analyzer-bars file, not an Analyzer project.');
    expect(() => parseSession(withField({ schemaVersion: 2 }))).toThrow('This project was made by a newer Analyzer (schema version 2); this one reads version 1 only.');
    expect(() => parseSession(withField({ schemaVersion: 0 }))).toThrow('This project has schema version 0; this Analyzer reads version 1 only.');
    expect(() => parseSession(withField({ dashboard: { layout: { version: 99, cards: [] } } }))).toThrow(/dashboard layout was refused/);
  });
});

/** A key-value store whose writes can be held, to see what queues while one is in flight. */
function memory() {
  const map = new Map<string, string>();
  let held = false;
  let waiting: (() => void)[] = [];
  const kv = {
    get: async (k: string) => map.get(k),
    put: (k: string, v: string) =>
      new Promise<void>((res) => {
        const done = () => (map.set(k, v), res());
        if (held) waiting.push(done);
        else done();
      }),
    hold: () => (held = true),
    release: () => {
      held = false;
      waiting.forEach((w) => w());
      waiting = [];
    },
  } satisfies KeyValue & { hold(): void; release(): void };
  return { map, kv };
}

const tick = () => new Promise((r) => setTimeout(r, 5));

describe('session auto-save', () => {
  test('the write waits off the click; saves meanwhile collapse into one write of the latest, serialised only then', async () => {
    const { map, kv } = memory();
    const a = new SessionAutosave(kv);
    expect(await a.probe()).toBe(false);
    let made = 0;
    a.save(() => (made++, 'one'));
    expect(made).toBe(0);
    expect(a.stored).toBe(true);
    kv.hold();
    await tick();
    // The first write runs; two more saves arrive while it is in flight.
    expect(a.writes).toBe(1);
    a.save(() => (made++, 'two'));
    a.save(() => (made++, 'three'));
    kv.release();
    await tick();
    kv.release();
    await a.idle();
    expect(map.get(SESSION_KEY)).toBe('three');
    expect(a.writes).toBe(2);
    expect(made).toBe(2);
    expect(await a.load()).toBe('three');
  });

  test('Delete drops a queued write and forgets the session', async () => {
    const { map, kv } = memory();
    const a = new SessionAutosave(kv);
    kv.hold();
    a.save(() => 'old');
    await tick();
    a.save(() => 'queued');
    const done = a.cleared();
    kv.release();
    await done;
    // The namespace is cleared after the write in flight; the queued one never runs.
    map.clear();
    expect(a.writes).toBe(1);
    expect(a.stored).toBe(false);
    expect(await a.probe()).toBe(false);
    expect(map.size).toBe(0);
  });

  test('Delete before the deferred write starts: nothing is written', async () => {
    const { map, kv } = memory();
    const a = new SessionAutosave(kv);
    a.save(() => 'old');
    await a.cleared();
    expect(a.writes).toBe(0);
    expect(map.size).toBe(0);
  });
});
