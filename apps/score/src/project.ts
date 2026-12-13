/**
 * Score's project file `.mtproj` (Core spec §5.2, Score proposal §5.7) and its auto-save in Score's namespace of the
 * shared storage. A file of another kind or schema version is refused with a message; nothing is upgraded.
 */
import { schemaProblems, storeDelete, storeGet, storePut, type RawRecording } from '@miditools/core';
import { SCHEMA_VERSION, type ChannelSettings, type ScoreModel, type TranscriptionSettings } from '@miditools/notation';

export const PROJECT_KIND = 'score-project';
export const PROJECT_SCHEMA_VERSION = 1;
export const PROJECT_EXTENSION = '.mtproj';

export interface Project {
  app: 'miditools';
  kind: typeof PROJECT_KIND;
  schemaVersion: number;
  created: string;
  raw: RawRecording | null;
  channels: ChannelSettings[];
  settings: TranscriptionSettings;
  /** The part order was set by hand, so a new transcription keeps it. */
  userOrdered: boolean;
  score: ScoreModel | null;
}

export function makeProject(
  raw: RawRecording | null,
  channels: ChannelSettings[],
  settings: TranscriptionSettings,
  userOrdered: boolean,
  score: ScoreModel | null,
): Project {
  return { app: 'miditools', kind: PROJECT_KIND, schemaVersion: PROJECT_SCHEMA_VERSION, created: new Date().toISOString(), raw, channels, settings, userOrdered, score };
}

/** Reads a project file; throws an Error whose message says why it is refused. */
export function parseProject(json: string): Project {
  let p: unknown;
  try {
    p = JSON.parse(json);
  } catch {
    throw new Error('This is not a Score project: the file is not JSON.');
  }
  const e = (p && typeof p === 'object' ? p : {}) as Partial<Project>;
  if (e.app !== 'miditools' || typeof e.kind !== 'string') throw new Error('This is not a Miditools file.');
  if (e.kind !== PROJECT_KIND) throw new Error(`This is a ${e.kind} file, not a Score project.`);
  if (e.schemaVersion !== PROJECT_SCHEMA_VERSION) {
    throw new Error(`This project uses schema version ${String(e.schemaVersion)}; this version of Score reads version ${PROJECT_SCHEMA_VERSION} only.`);
  }
  const problems = schemaProblems(p, 'mtproj.schema.json');
  if (problems.length) throw new Error(`This project file is damaged: ${problems.slice(0, 3).join('; ')}`);
  if (e.score && e.score.schemaVersion !== SCHEMA_VERSION) {
    throw new Error(`The score in this project uses model version ${String(e.score.schemaVersion)}; this version of Score reads version ${SCHEMA_VERSION} only.`);
  }
  return p as Project;
}

export async function autosave(p: Project): Promise<void> {
  try {
    await storePut('score', 'current', JSON.stringify(p));
  } catch {
    /* storage unavailable (private mode): ignore */
  }
}

/** Where the auto-save is written; tests pass their own. */
export interface AutosaveStore {
  put(p: Project): Promise<void>;
  remove(): Promise<void>;
}

const idbStore: AutosaveStore = {
  put: autosave,
  // Only when a copy is there: deleting stamps the namespace as modified, which the storage view's clear removed.
  // The read is queued behind any write already issued, so it sees a save that landed after the clear.
  remove: async () => {
    try {
      if ((await storeGet('score', 'current')) !== undefined) await storeDelete('score', 'current');
    } catch {
      /* storage unavailable: nothing was saved */
    }
  },
};

/** Saves the project a moment after the last change, and forgets it when the saved copy is deleted. */
export class Autosaver {
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly project: () => Project,
    private readonly saved: () => void,
    private readonly store: AutosaveStore = idbStore,
    private readonly delayMs = 800,
  ) {}

  queue() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.store.put(this.project()).then(this.saved);
    }, this.delayMs);
  }

  /**
   * The saved copy was deleted: a pending save would write it back, so it is dropped. A save already issued may
   * still land after the deletion; deleting again queues behind it, as storage runs writes in order.
   */
  async forget() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    await this.store.remove();
  }
}

/** The auto-saved project; null when there is none, storage is unavailable, or it is refused (with the reason). */
export async function loadAutosave(): Promise<{ project: Project | null; notice?: string }> {
  let json: string | undefined;
  try {
    json = await storeGet('score', 'current');
  } catch {
    return { project: null };
  }
  if (!json) return { project: null };
  try {
    return { project: parseProject(json) };
  } catch (e) {
    return { project: null, notice: `Your last session was not restored. ${(e as Error).message}` };
  }
}
