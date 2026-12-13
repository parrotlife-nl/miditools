import { beforeEach, describe, expect, test, vi } from 'vitest';
import * as F from '../../../tests/fixtures/build';
import { channelsOf, file, run } from '../../../tests/helpers';
import { schemaProblems } from '@miditools/core';
import { defaultSettings } from '@miditools/notation';
import { installFakeIndexedDB } from '../../../tests/fake-indexeddb';
import { Autosaver, autosave, loadAutosave, makeProject, parseProject, type Project } from '../src/project';

function project(): Project {
  const raw = file(F.smf([60, 64, 67].map((p, i) => ({ ch: 0, p, on: i * 480, len: 470 }))));
  const { score } = run(raw);
  return makeProject(raw, channelsOf(raw), defaultSettings(), true, score);
}

describe('.mtproj project file', () => {
  beforeEach(() => {
    installFakeIndexedDB();
  });

  test('has the Miditools envelope and matches its schema', () => {
    const p = project();
    expect(p).toMatchObject({ app: 'miditools', kind: 'score-project', schemaVersion: 1 });
    expect(schemaProblems(JSON.parse(JSON.stringify(p)), 'mtproj.schema.json')).toEqual([]);
    expect(schemaProblems(JSON.parse(JSON.stringify(p)), 'envelope.schema.json')).toEqual([]);
  });

  test('round-trips through JSON unchanged', () => {
    const p = project();
    expect(parseProject(JSON.stringify(p))).toEqual(JSON.parse(JSON.stringify(p)));
    const empty = makeProject(null, [], defaultSettings(), false, null);
    expect(parseProject(JSON.stringify(empty))).toEqual(JSON.parse(JSON.stringify(empty)));
  });

  test('a voice’s device (§5.2) passes the schema and survives saving and opening', () => {
    const p = project();
    p.channels[0].device = 'tr8s';
    const json = JSON.stringify(p);
    expect(schemaProblems(JSON.parse(json), 'mtproj.schema.json')).toEqual([]);
    expect(parseProject(json).channels[0].device).toBe('tr8s');
  });

  test('refuses other kinds, versions and old formats with a clear message', () => {
    const p = JSON.parse(JSON.stringify(project()));
    expect(() => parseProject('not json')).toThrow(/not JSON/);
    expect(() => parseProject(JSON.stringify({ ...p, kind: 'timing-run' }))).toThrow(/timing-run file, not a Score project/);
    expect(() => parseProject(JSON.stringify({ ...p, schemaVersion: 2 }))).toThrow(/schema version 2.*version 1 only/);
    expect(() => parseProject(JSON.stringify({ format: 'midiscore-project', schemaVersion: 1 }))).toThrow(/not a Miditools file/);
    expect(() => parseProject(JSON.stringify({ ...p, score: { ...p.score, schemaVersion: 9 } }))).toThrow(/model version 9/);
    expect(() => parseProject(JSON.stringify({ ...p, channels: 'x' }))).toThrow(/damaged/);
  });

  test('auto-saves to and restores from the shared storage', async () => {
    expect(await loadAutosave()).toEqual({ project: null });
    const p = project();
    await autosave(p);
    expect((await loadAutosave()).project).toEqual(JSON.parse(JSON.stringify(p)));
  });

  test('an auto-save of another version is not restored, with a notice', async () => {
    const { storePut } = await import('@miditools/core');
    await storePut('score', 'current', JSON.stringify({ ...project(), schemaVersion: 7 }));
    const r = await loadAutosave();
    expect(r.project).toBeNull();
    expect(r.notice).toMatch(/not restored.*version 7/);
  });
});

describe('Autosaver', () => {
  // A store that runs its writes in the order they are issued, finishing one per `step()`, as IndexedDB runs its
  // read-write transactions.
  function queuedStore() {
    let saved: string | null = null;
    const queue: (() => void)[] = [];
    const op = (f: () => void) => new Promise<void>((resolve) => queue.push(() => (f(), resolve())));
    return {
      store: { put: (p: Project) => op(() => (saved = p.score?.meta.title ?? '')), remove: () => op(() => (saved = null)) },
      clear: () => op(() => (saved = null)),
      // Runs the next write, then lets everything waiting on it (callbacks, the next write being issued) settle.
      step: async () => {
        queue.shift()?.();
        for (let i = 0; i < 10; i++) await Promise.resolve();
      },
      get saved() {
        return saved;
      },
    };
  }
  const project = { score: { meta: { title: 'take' } } } as Project;

  test('a save issued while the storage view deletes the saved copy does not bring it back', async () => {
    vi.useFakeTimers();
    try {
      const st = queuedStore();
      const a = new Autosaver(() => project, () => {}, st.store, 800);
      a.queue();
      const cleared = st.clear(); // the storage view starts deleting Score's data
      vi.advanceTimersByTime(800); // meanwhile the save timer fires: its write queues after the delete
      void a.forget(); // the delete is done and Score is told
      for (let i = 0; i < 3; i++) await st.step();
      await cleared;
      expect(st.saved).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  test('a save still waiting when the saved copy is deleted never happens; the next change saves again', async () => {
    vi.useFakeTimers();
    try {
      const st = queuedStore();
      let saves = 0;
      const a = new Autosaver(() => project, () => saves++, st.store, 800);
      a.queue();
      vi.advanceTimersByTime(500);
      void a.forget();
      vi.advanceTimersByTime(1000);
      for (let i = 0; i < 3; i++) await st.step();
      expect(st.saved).toBeNull();
      expect(saves).toBe(0);
      a.queue();
      vi.advanceTimersByTime(800);
      await st.step();
      expect(st.saved).toBe('take');
      expect(saves).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
