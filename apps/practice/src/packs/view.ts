/**
 * The Packs panel (proposal §5 "open file or pack", §11.2): the packs Practice ships, their exercises in a table with
 * filters for pack, difficulty, key and tag. Choosing an exercise opens it as the part to practise.
 */
import { h, select } from '@miditools/ui';
import type { PartRow, Role } from '../song';
import type { Exercise, LoadedPacks, Pack, PackKey } from './pack';

export interface PackFilter {
  /** A pack id, or '' for all. */
  pack: string;
  /** '1'–'5', or '' for any. */
  difficulty: string;
  /** A pitch class '0'–'11', or '' for any (C# and Db are one key here). */
  key: string;
  tag: string;
}

export const NO_FILTER: PackFilter = { pack: '', difficulty: '', key: '', tag: '' };

const LETTER_PC: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
/** Pitch class of a tonic: "C#" and "Db" are both 1. */
export const tonicPc = (tonic: string) => (LETTER_PC[tonic[0]] + (tonic[1] === '#' ? 1 : tonic[1] === 'b' ? -1 : 0) + 12) % 12;

const MODE_NAMES: Record<PackKey['mode'], string> = {
  major: 'major',
  minor: 'minor',
  harmonic_minor: 'harmonic minor',
  ionian: 'Ionian',
  dorian: 'Dorian',
  phrygian: 'Phrygian',
  lydian: 'Lydian',
  mixolydian: 'Mixolydian',
  aeolian: 'Aeolian',
  locrian: 'Locrian',
};
/** The start tempo and, in brackets, the range the exercise is meant for: "80 BPM (60–160)". */
export const tempoText = (t: Exercise['tempo']) => `${t.start} BPM (${t.min}–${t.max})`;
export const keyText = (k: PackKey | null) => (k ? `${k.tonic} ${MODE_NAMES[k.mode]}` : '–');

export interface Listed {
  pack: Pack;
  exercise: Exercise;
}

/** The exercises the filter lets through, in pack order then exercise order. */
export function filterExercises(packs: readonly Pack[], f: PackFilter): Listed[] {
  return packs
    .filter((p) => !f.pack || p.pack.id === f.pack)
    .flatMap((p) => p.pack.exercises.map((exercise) => ({ pack: p, exercise })))
    .filter(({ exercise: e }) => !f.difficulty || e.difficulty === Number(f.difficulty))
    .filter(({ exercise: e }) => !f.key || (e.key !== null && tonicPc(e.key.tonic) === Number(f.key)))
    .filter(({ exercise: e }) => !f.tag || e.tags.includes(f.tag));
}

/**
 * Roles when an exercise opens: its part plays, every other row with notes is backing, rows without notes are muted.
 * Null when the file has no row for the part, or the row has no notes.
 */
export function exerciseRoles(rows: readonly PartRow[], part: Exercise['part']): Record<string, Role> | null {
  const played = rows.find((r) => r.track === part.track && r.channel === part.channel);
  if (!played || played.notes === 0) return null;
  return Object.fromEntries(rows.map((r) => [r.id, r === played ? 'play' : r.notes > 0 ? 'backing' : 'mute']));
}

export interface PacksPanel {
  loaded: LoadedPacks;
  filter: PackFilter;
  /** What happened last: an exercise that could not be opened. */
  message: string | null;
  disabled: boolean;
  onFilter(f: PackFilter): void;
  onOpen(l: Listed): void;
  onClose(): void;
}

export function packsPanel(p: PacksPanel): HTMLElement[] {
  const { packs, problems } = p.loaded;
  const f = p.filter;
  const inPack = packs.filter((x) => !f.pack || x.pack.id === f.pack).flatMap((x) => x.pack.exercises);
  const pcs = new Map<number, Set<string>>();
  for (const e of inPack) if (e.key) pcs.set(tonicPc(e.key.tonic), (pcs.get(tonicPc(e.key.tonic)) ?? new Set()).add(e.key.tonic));
  const tags = [...new Set(inPack.flatMap((e) => e.tags))].sort();
  const set = (patch: Partial<PackFilter>) => p.onFilter({ ...f, ...patch });
  const field = (label: string, id: string, control: HTMLElement) => h('div', { class: 'field' }, h('label', { for: id }, label), control);
  const listed = filterExercises(packs, f);
  const several = !f.pack && packs.length > 1;

  const filters = h(
    'div',
    { class: 'actions', role: 'group', 'aria-label': 'Filters' },
    field('Pack', 'pack-filter', select([['', 'All packs'], ...packs.map((x): [string, string] => [x.pack.id, x.pack.title])], f.pack, (v) => p.onFilter({ ...NO_FILTER, pack: v }), { id: 'pack-filter' })),
    field(
      'Difficulty',
      'difficulty-filter',
      select([['', 'Any'], ...[1, 2, 3, 4, 5].map((d): [string, string] => [String(d), d === 1 ? '1 (easiest)' : d === 5 ? '5 (hardest)' : String(d)])], f.difficulty, (v) => set({ difficulty: v }), { id: 'difficulty-filter' }),
    ),
    field(
      'Key',
      'key-filter',
      select(
        [['', 'Any'], ...[...pcs.entries()].sort((a, b) => a[0] - b[0]).map(([pc, names]): [string, string] => [String(pc), [...names].sort().join(' / ')])],
        pcs.has(Number(f.key)) ? f.key : '',
        (v) => set({ key: v }),
        { id: 'key-filter', disabled: !pcs.size },
      ),
    ),
    field('Tag', 'tag-filter', select([['', 'Any'], ...tags.map((t): [string, string] => [t, t])], tags.includes(f.tag) ? f.tag : '', (v) => set({ tag: v }), { id: 'tag-filter' })),
  );

  const table = listed.length
    ? h(
        'table',
        { class: 'data', id: 'pack-exercises' },
        h('caption', {}, `${listed.length} ${listed.length === 1 ? 'exercise' : 'exercises'}`),
        h(
          'thead',
          {},
          h('tr', {}, h('th', { scope: 'col' }, 'Exercise'), several ? h('th', { scope: 'col' }, 'Pack') : null, h('th', { scope: 'col' }, 'Key'), h('th', { scope: 'col', class: 'num' }, 'Difficulty'), h('th', { scope: 'col', class: 'num' }, 'Tempo (range)'), h('th', { scope: 'col' }, 'Mode')),
        ),
        h(
          'tbody',
          {},
          ...listed.map((l) => {
            const e = l.exercise;
            return h(
              'tr',
              {},
              h('td', {}, h('button', { class: 'pack-open', type: 'button', disabled: p.disabled, onclick: () => p.onOpen(l) }, e.title)),
              several ? h('td', { class: 'dim' }, l.pack.pack.title) : null,
              h('td', {}, keyText(e.key)),
              h('td', { class: 'num' }, String(e.difficulty)),
              h('td', { class: 'num' }, tempoText(e.tempo)),
              h('td', {}, e.mode === 'notes' ? 'Notes and timing' : 'Groove'),
            );
          }),
        ),
      )
    : h('p', { class: 'dim', id: 'pack-exercises' }, packs.length ? 'No exercise matches these filters.' : 'No pack could be loaded.');

  const out: (HTMLElement | null)[] = [
    h('h2', {}, 'Packs'),
    h('p', { class: 'dim' }, 'Exercises made for practice: scales, arpeggios, melodies and basslines, drum grooves and fills, and timing drills. Choose one to open it with its part, mode and start tempo set.'),
    ...problems.map((text) => h('p', { class: 'note warn pack-problem' }, `A pack could not be loaded: ${text}`)),
    p.message ? h('p', { class: 'note warn', id: 'pack-message', role: 'status' }, p.message) : null,
    filters,
    table,
    h('div', { class: 'actions' }, h('button', { class: 'btn', type: 'button', id: 'packs-done', onclick: () => p.onClose() }, 'Done')),
  ];
  return out.filter((x): x is HTMLElement => x !== null);
}
