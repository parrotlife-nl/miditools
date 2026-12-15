/**
 * The Analyzer's project file (.mtproj, kind analyzer-session; proposal §11–12, Core spec §5.2): the raw recording,
 * port and voice names, the analysis options, the dashboard layout and the markers with their snapshots. Reopening it
 * analyses the recording again, so no analysis result is stored apart from the markers' snapshots (they are what the
 * analysis said at that moment, which a whole-session pass does not reproduce). The same text is the auto-saved last
 * session in browser storage. Exactly one schema version is read; nothing is migrated.
 */
import type { EngineInput, EngineOptions } from '../engine';
import { LayoutError, parseLayout, type Layout } from '../ui/layout';
import type { Marker } from '../ui/markers';
import { schemaProblems } from '@miditools/core';

export const SESSION_KIND = 'analyzer-session';
export const SESSION_SCHEMA_VERSION = 1;

export type SessionOptions = Pick<EngineOptions, 'window' | 'clockPort' | 'harmonyOff' | 'nominalBpm'>;

/** What the app keeps of a session, and gets back on reopening it. */
export interface SessionState {
  source: 'live' | 'midifile';
  /** "Live take", or the opened file's name. */
  name: string;
  events: EngineInput[];
  ports: { id: string; name: string }[];
  voices: { voice: string; name: string }[];
  options: SessionOptions;
  layout: Layout;
  markers: Marker[];
}

export function toSession(s: SessionState, created: Date = new Date()) {
  return {
    app: 'miditools',
    kind: SESSION_KIND,
    schemaVersion: SESSION_SCHEMA_VERSION,
    created: created.toISOString(),
    // Copies of plain data only, so the file has exactly the schema's fields whatever the app objects carry.
    // A timestamp the file cannot hold (not finite, or before the timeline starts) would make the file unreadable.
    raw: { source: s.source, name: s.name, events: s.events.filter((e) => Number.isFinite(e.t) && e.t >= 0).map((e) => ({ port: e.port, t: e.t, bytes: [...e.bytes] })) },
    ports: s.ports.map((p) => ({ id: p.id, name: p.name })),
    voices: s.voices.map((v) => ({ voice: v.voice, name: v.name })),
    options: { window: s.options.window, clockPort: s.options.clockPort, harmonyOff: [...s.options.harmonyOff], nominalBpm: s.options.nominalBpm },
    dashboard: { layout: s.layout },
    markers: s.markers.filter((m) => Number.isFinite(m.t) && m.t >= 0).map((m) => ({ id: m.id, bar: m.bar, beat: m.beat, t: m.t, note: m.note, snapshot: m.snapshot })),
  };
}

export type AnalyzerSession = ReturnType<typeof toSession>;

/** The session as file text (compact: a long take holds many events). */
export const sessionText = (s: SessionState, created?: Date): string => JSON.stringify(toSession(s, created));

/** The session in a project file's text; throws an Error in plain words when the file is refused. */
export function parseSession(text: string): SessionState {
  let d: Record<string, unknown>;
  try {
    d = JSON.parse(text);
  } catch {
    throw new Error('This is not a Miditools file: it is not JSON.');
  }
  if (!d || typeof d !== 'object' || Array.isArray(d) || d.app !== 'miditools' || typeof d.kind !== 'string') throw new Error('This is not a Miditools file.');
  if (d.kind !== SESSION_KIND) throw new Error(`This is ${/^[aeiou]/i.test(d.kind) ? 'an' : 'a'} ${d.kind} file, not an Analyzer project.`);
  if (d.schemaVersion !== SESSION_SCHEMA_VERSION) {
    const v = JSON.stringify(d.schemaVersion);
    throw new Error(
      typeof d.schemaVersion === 'number' && d.schemaVersion > SESSION_SCHEMA_VERSION
        ? `This project was made by a newer Analyzer (schema version ${v}); this one reads version ${SESSION_SCHEMA_VERSION} only.`
        : `This project has schema version ${v}; this Analyzer reads version ${SESSION_SCHEMA_VERSION} only.`,
    );
  }
  const problems = schemaProblems(d, 'analyzer-session.schema.json');
  if (problems.length) throw new Error(`This Analyzer project is damaged: ${problems.slice(0, 3).join('; ')}${problems.length > 3 ? ` (and ${problems.length - 3} more)` : ''}.`);
  const f = d as unknown as AnalyzerSession;
  let layout: Layout;
  try {
    layout = parseLayout(f.dashboard.layout);
  } catch (e) {
    throw new Error(`The project's dashboard layout was refused: ${e instanceof LayoutError ? e.message : 'it could not be read.'}`);
  }
  return {
    source: f.raw.source,
    name: f.raw.name,
    events: f.raw.events,
    ports: f.ports,
    voices: f.voices,
    options: f.options,
    layout,
    markers: f.markers as Marker[],
  };
}
