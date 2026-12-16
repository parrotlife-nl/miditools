/** The Device page (Profiles proposal §7): every section of one resolved profile, each with its origin and status. */
import { drumVoices, GENERAL_MIDI_ID } from '@miditools/core';
import type { DeviceProfile, FileStorageRecipe, MidiGuideControl, MidiGuidePin, ProfileEngine, ProfileIndexEntry, StorageRoute, SysexStorageRecipe, VerificationStatus } from '@miditools/core';
import { h, noteName as pitchName } from '@miditools/ui';
import { controlAddress, deviceName, controlGroups, controlRange, hexBytes, isWeakStatus, STATUS_LABEL, triggerGroups, triggerNotes, TYPE_LABEL } from './model';
import { ENGINE_LABEL, IDENTITY_LABEL, NOTES_TITLE, RECIPE_HEADING, ROUTE_HEADING, ROUTE_LABEL_FIELD, SECTION_TITLE, SEQUENCER_LABEL, STORAGE_LABEL, TIMING_LABEL } from './names';
import { ORIGIN_LABEL, overallStatus, sectionHasData, sectionProvenance, repositoryFileUrl, sourceAbout, sourceText, verificationSummary, type ProfileSection } from './provenance';
import type { RowsOrigin } from './mine';
import type { TestHooks } from './test-panel';
import { controlSpec, melodicTestNote, triggerNote } from './tester';

type Child = Node | string | null | undefined | false;

export function statusBadge(s: VerificationStatus): HTMLElement {
  return h('span', { class: `status${isWeakStatus(s) ? ' weak' : ''}`, 'data-status': s }, STATUS_LABEL[s]);
}

/** The chip for facts, or a device, that no source speaks about. */
export const noSourceBadge = (): HTMLElement => h('span', { class: 'status weak', 'data-status': 'none' }, 'No source given');

export const STATUS_LEGEND = 'Checked on hardware: someone played it on the device. From documentation: taken from the maker’s manual. Community data: from MIDI Guide, not checked yet.';

/** A device's one chip in the list: its overall status, as its page's summary shows it, so the two always agree. */
export function listStatusChip(e: Pick<ProfileIndexEntry, 'verification'>): HTMLElement {
  const s = overallStatus(e.verification ?? []);
  return s ? statusBadge(s) : noSourceBadge();
}

/**
 * A source's text; when it names a repository file, the text links to that file on GitHub and its accessible name says
 * the file, so keyboard, touch and screen readers reach it too; its title shows the file to a mouse.
 */
function sourceSpan({ text, file }: { text: string; file?: string }): HTMLElement {
  return file ? h('a', { class: 'src', href: repositoryFileUrl(file), rel: 'noopener', 'aria-label': `${text}, file ${file}`, title: file }, text) : h('span', { class: 'src' }, text);
}

/** Sources as shown, each once: the same text naming different files is shown once per file. */
function shownSources(sources: readonly string[]): { text: string; file?: string }[] {
  const seen = new Map<string, { text: string; file?: string }>();
  for (const s of sources.map(sourceText)) seen.set(`${s.text}\u0000${s.file ?? ''}`, s);
  return [...seen.values()];
}

/**
 * Under a section title: where the facts come from and how far they are checked, then each source that speaks about
 * the section with its own scope, so a status that covers one fact ("Engine: CC types (VCO 1 wave positions)") is read
 * next to what it covers rather than as a verdict on the whole section.
 */
export function provenanceLine(p: DeviceProfile, section: ProfileSection, mine = false): HTMLElement {
  const pv = sectionProvenance(p, section, mine);
  const statuses = pv.origin === 'none' ? [] : pv.statuses.length ? pv.statuses.map(statusBadge) : [noSourceBadge()];
  return h(
    'div',
    { class: 'provenance' },
    h(
      'p',
      { class: 'prov', 'aria-label': 'Where this comes from' },
      h('span', { class: 'origin', 'data-origin': pv.origin }, ORIGIN_LABEL[pv.origin]),
      pv.overrides.length ? h('span', { class: 'dim' }, `corrected by ${pv.overrides.length === 1 ? 'an override' : `${pv.overrides.length} overrides`}`) : null,
      ...statuses,
    ),
    pv.sources.length
      ? h(
          'ul',
          { class: 'srcs', 'aria-label': 'Sources for this section' },
          ...pv.sources.map((x) => h('li', {}, h('span', { class: 'about' }, sourceAbout(x)), ' — ', sourceSpan(sourceText(x.source)), ' ', statusBadge(x.status))),
        )
      : null,
  );
}

/** What a section says when the profile has nothing for it: what is missing, never an empty box. */
const MISSING: Record<ProfileSection, string> = {
  identity: '',
  voices: 'No voices: this profile does not map its notes to voices (kick, snare, bass…) yet.',
  controls: 'No CCs or NRPNs: MIDI Guide has no controller rows for this device yet.',
  triggers: 'No note map: MIDI Guide has no note rows for this device.',
  programs: 'No program names for this device.',
  engine: 'No engine facts yet: device type, polyphony, note range, clock sync and CC types are unknown.',
  sequencer: 'No sequencer facts yet: pattern length, step resolution and pattern count are unknown.',
  storage: 'No storage routes yet: how to back up what this device stores is not known.',
  timing: 'No timing hints yet: how to make it follow clock and send its notes out is not written down.',
};

export const DEVICE_SECTIONS: ProfileSection[] = ['identity', 'voices', 'controls', 'triggers', 'programs', 'engine', 'sequencer', 'storage', 'timing'];
export const sectionId = (s: ProfileSection | 'sources' | 'notes' | 'test' | 'sandbox' | 'contribute') => `sec-${s}`;

/** Brings a section into view and moves focus to its heading (tabindex -1), so keyboard reading continues there. */
export function focusSection(s: Parameters<typeof sectionId>[0]): void {
  const heading = document.getElementById(`${sectionId(s)}-h`);
  heading?.scrollIntoView();
  heading?.focus({ preventScroll: true });
}

/**
 * Under the title, before any table: how far the device is checked overall, then one line per section with its
 * statuses and sources. A source too long for its line is cut short; the section itself lists it in full.
 */
export function verificationSummaryPanel(p: DeviceProfile, mine = false): HTMLElement {
  const s = verificationSummary(p, DEVICE_SECTIONS, mine);
  return h(
    'section',
    { class: 'vsum', 'aria-label': 'Verification summary' },
    h(
      'p',
      { class: 'vsum-overall' },
      h('span', { class: 'dim' }, 'Overall:'),
      ' ',
      s.overall ? statusBadge(s.overall) : noSourceBadge(),
      h('span', { class: 'dim', 'aria-hidden': 'true' }, ' · '),
      h('button', { class: 'link', type: 'button', onclick: () => focusSection('sources') }, 'How this is checked'),
    ),
    h(
      'ul',
      { class: 'vsum-list', 'aria-label': 'Sections and their sources' },
      ...s.sections.map((l) => {
        const text: Child[] = l.sources.length ? shownSources(l.sources.map((x) => x.source)).flatMap((x, i) => [i ? '; ' : null, sourceSpan(x)]) : [ORIGIN_LABEL[l.origin]];
        const chips = l.origin === 'none' ? [] : l.statuses.length ? l.statuses.map(statusBadge) : [noSourceBadge()];
        return h(
          'li',
          { 'data-section': l.section },
          h('button', { class: 'link', type: 'button', onclick: () => focusSection(l.section) }, SECTION_TITLE[l.section]),
          ...chips,
          h('span', { class: `vsum-src${l.origin === 'none' ? ' dim' : ''}` }, ...text),
        );
      }),
    ),
  );
}

function section(p: DeviceProfile, s: ProfileSection, body: () => Child | Child[], mine: boolean): HTMLElement {
  const has = sectionHasData(p, s);
  return h(
    'section',
    { class: `sec${has ? '' : ' missing'}`, id: sectionId(s), 'aria-labelledby': `${sectionId(s)}-h` },
    h('h2', { id: `${sectionId(s)}-h`, tabindex: -1 }, SECTION_TITLE[s]),
    provenanceLine(p, s, mine),
    has ? body() : h('p', { class: 'empty-sec' }, MISSING[s]),
  );
}

/** A definition list of label → value, leaving out values that are undefined; `unknown` rows say so. */
function facts(rows: [string, Child | undefined][]): HTMLElement {
  return h('dl', { class: 'facts' }, ...rows.flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, v === undefined ? h('span', { class: 'dim' }, 'Not known') : v)]));
}

const num = (v: string | number) => h('span', { class: 'num' }, String(v));
const note = (n: number) => h('span', { class: 'num' }, `${n} `, h('span', { class: 'dim' }, `(${pitchName(n)})`));
const range = (r: [number, number]) => h('span', { class: 'num' }, `${r[0]}–${r[1]} `, h('span', { class: 'dim' }, `(${pitchName(r[0])}–${pitchName(r[1])})`));

/** With `test`, the last column holds Play buttons or sliders, shown only while an output is chosen. */
function table(head: string[], rows: Child[][], label: string, test = false): HTMLElement {
  const cls = (i: number, n: number) => (test && i === n - 1 ? 'send-cell' : null);
  return h(
    'table',
    { class: 'grid', 'aria-label': label },
    h('thead', {}, h('tr', {}, ...head.map((c, i) => h('th', { scope: 'col', class: cls(i, head.length) }, c)))),
    h('tbody', {}, ...rows.map((r) => h('tr', {}, ...r.map((c, i) => h('td', { class: cls(i, r.length) }, c))))),
  );
}

/** A button that plays one note on the device. */
function playButton(test: TestHooks, note: number, label: string): HTMLElement {
  return h('button', { class: 'btn send', type: 'button', 'aria-label': `Play ${label}`, onclick: () => test.play(note, label) }, 'Play');
}

/** A slider over a CC or NRPN row's range that sends as it moves, with its value next to it. */
function controlSlider(test: TestHooks, row: MidiGuideControl): Child {
  const spec = controlSpec(row);
  if (!spec) return h('span', { class: 'dim' }, '—');
  const out = h('output', { class: 'num' }, String(spec.initial));
  let last = spec.initial;
  const input = h('input', {
    type: 'range',
    class: 'send',
    min: spec.min,
    max: spec.max,
    step: 1,
    value: spec.initial,
    'aria-label': `${row.parameter_name} value`,
    oninput: () => {
      const v = Number(input.value);
      out.textContent = String(v);
      if (v === last) return;
      last = v;
      test.control(row, v);
    },
  });
  return h('span', { class: 'slider' }, input, out);
}

function identity(p: DeviceProfile): HTMLElement {
  const id = p.identity;
  return facts([
    [IDENTITY_LABEL.manufacturer, id.manufacturer],
    [IDENTITY_LABEL.model, id.model],
    ['Profile id', num(p.id)],
    [IDENTITY_LABEL.sysex_manufacturer_id, id.sysex_manufacturer_id ? num(hexBytes(id.sysex_manufacturer_id)) : undefined],
    [IDENTITY_LABEL.sysex_model_id, id.sysex_model_id ? num(hexBytes(id.sysex_model_id)) : undefined],
    [IDENTITY_LABEL.identity_reply, id.identity_reply ? num(id.identity_reply) : undefined],
    [IDENTITY_LABEL.firmware, id.firmware],
  ]);
}

function voices(p: DeviceProfile, test?: TestHooks): HTMLElement {
  const drums = drumVoices(p).map(([id]) => id);
  const ids = [...drums, ...Object.keys(p.voices).filter((id) => !drums.includes(id))];
  const melodic = melodicTestNote(p);
  return table(
    ['Voice', 'Id', 'Note', 'Channel', 'Controls', ...(test ? ['Test'] : [])],
    ids.map((id) => {
      const v = p.voices[id];
      const row: Child[] = [
        v.name,
        h('span', { class: 'num dim' }, id),
        v.note === null ? h('span', { class: 'dim' }, 'Melodic') : note(v.note),
        v.channel !== undefined ? num(v.channel) : h('span', { class: 'dim' }, '—'),
        v.controls.length
          ? h('span', { class: 'ctl-list' }, v.controls.map((c) => `${c.name}${c.cc !== undefined ? ` (CC ${c.cc})` : c.nrpn ? ` (NRPN ${c.nrpn.join('/')})` : ''}`).join(', '))
          : h('span', { class: 'dim' }, 'None mapped'),
      ];
      if (test) row.push(v.note === null ? playButton(test, melodic, `${v.name} (${pitchName(melodic)})`) : playButton(test, v.note, v.name));
      return row;
    }),
    'Voices',
    !!test,
  );
}

function controls(p: DeviceProfile, test?: TestHooks): HTMLElement {
  return h(
    'div',
    {},
    ...controlGroups(p).map((g) => {
      const title = g.title ?? 'Not in a section or voice';
      return h(
        'div',
        { class: 'group', role: 'group', 'aria-label': title },
        h('h3', {}, title, g.by === 'voice' ? h('span', { class: 'dim' }, ' · voice') : g.by === 'none' ? null : h('span', { class: 'dim' }, ' · section')),
        table(
          ['Parameter', 'Message', 'Range', 'Voices', 'Notes', ...(test ? ['Test'] : [])],
          g.rows.map(({ row, voices }) => [
            row.parameter_name,
            num(controlAddress(row)),
            num(controlRange(row)),
            voices.length ? voices.map((v) => p.voices[v].name).join(', ') : h('span', { class: 'dim' }, '—'),
            [row.parameter_description, row.notes, row.usage].filter(Boolean).join(' ') || h('span', { class: 'dim' }, '—'),
            ...(test ? [controlSlider(test, row)] : []),
          ]),
          title,
          !!test,
        ),
      );
    }),
  );
}

function triggers(p: DeviceProfile, test?: TestHooks): HTMLElement {
  return h(
    'div',
    {},
    ...triggerGroups(p).map((g) =>
      h(
        'div',
        { class: 'group', role: 'group', 'aria-label': g.title ?? 'Note rows' },
        g.title ? h('h3', {}, g.title) : null,
        table(
          ['Sound', 'Note', 'Channel', 'Comments', ...(test ? ['Test'] : [])],
          g.rows.map((t) => {
            const n = triggerNote(t);
            return [
              t.sound_name,
              num(triggerNotes(t)),
              t.midi_channel !== undefined ? num(t.midi_channel) : h('span', { class: 'dim' }, '—'),
              [t.sound_description, t.comments, t.velocity_usage].filter(Boolean).join(' ') || h('span', { class: 'dim' }, '—'),
              ...(test ? [n === undefined ? h('span', { class: 'dim' }, '—') : playButton(test, n, t.sound_name)] : []),
            ];
          }),
          g.title ?? 'Note rows',
          !!test,
        ),
      ),
    ),
  );
}

function programs(p: DeviceProfile): HTMLElement {
  return table(['Program', 'Name', 'Family'], (p.programs ?? []).map((x) => [num(x.program), x.name, x.family ?? '']), 'Programs');
}

/** What a note's velocity does on the device, in musician words. */
const VELOCITY: Record<NonNullable<ProfileEngine['velocity_response']>, string> = {
  loudness: 'Loudness',
  accent: 'Accent',
  program: 'Set by the program',
  none: 'No effect',
};

const CLOCK = (v: boolean) => (v ? 'Follows MIDI clock' : 'Does not follow MIDI clock');
const RESOLUTION: Record<string, string> = { '4th': 'Quarter', '8th': 'Eighth', '8th_triplet': 'Eighth triplet', '16th': '16th', '16th_triplet': '16th triplet', '32nd': '32nd' };

function engine(p: DeviceProfile): HTMLElement {
  const e = p.engine!;
  const types = Object.entries(e.cc_types ?? {});
  return h(
    'div',
    {},
    facts([
      [ENGINE_LABEL.device_type, e.device_type ? TYPE_LABEL[e.device_type] : undefined],
      [ENGINE_LABEL.pitch_mode, e.pitch_mode === 'fixed' ? 'Fixed (each note is a sound)' : e.pitch_mode === 'melodic' ? 'Melodic' : undefined],
      [ENGINE_LABEL.polyphony, e.polyphony !== undefined ? num(e.polyphony) : undefined],
      [ENGINE_LABEL.multitimbral_parts, e.multitimbral_parts !== undefined ? num(e.multitimbral_parts) : undefined],
      [ENGINE_LABEL.note_range, e.note_range ? range(e.note_range) : undefined],
      ...(e.registers ? Object.entries(e.registers).map(([k, r]) => [`Register ${k}${e.default_register === k ? ' (default)' : ''}`, r ? range(r) : undefined] as [string, Child]) : []),
      [ENGINE_LABEL.clock_sync, e.clock_sync !== undefined ? CLOCK(e.clock_sync) : undefined],
      [ENGINE_LABEL.accent_velocity, e.accent_velocity !== undefined ? num(e.accent_velocity) : undefined],
      [ENGINE_LABEL.velocity_response, e.velocity_response ? VELOCITY[e.velocity_response] : undefined],
    ]),
    types.length
      ? h(
          'div',
          { class: 'group', role: 'group', 'aria-label': ENGINE_LABEL.cc_types },
          h('h3', {}, ENGINE_LABEL.cc_types),
          table(
            ['Control', 'Type'],
            types.map(([ref, t]) => [
              ref,
              t.type === 'offset'
                ? `Offset around ${t.centre ?? 64}`
                : t.type === 'choice'
                  ? `Choice: ${Object.entries(t.positions ?? {}).map(([name, [lo, hi]]) => `${name} ${lo}–${hi}`).join(', ')}`
                  : t.type === 'switch'
                    ? 'On/off'
                    : 'Level',
            ]),
            ENGINE_LABEL.cc_types,
          ),
        )
      : null,
  );
}

function sequencer(p: DeviceProfile): HTMLElement {
  const s = p.sequencer!;
  return facts([
    [SEQUENCER_LABEL.pattern_steps, s.pattern_steps ? num(`${s.pattern_steps[0]}–${s.pattern_steps[1]} steps`) : undefined],
    [SEQUENCER_LABEL.step_resolutions, s.step_resolutions?.map((r) => RESOLUTION[r] ?? r).join(', ')],
    [SEQUENCER_LABEL.patterns, s.patterns !== undefined ? num(s.patterns) : undefined],
    [SEQUENCER_LABEL.tracks, s.tracks !== undefined ? num(s.tracks) : undefined],
  ]);
}

const ROUTE_LABEL: Record<StorageRoute['type'], string> = { sysex: 'SysEx', files: 'Files', receive_only: 'Receive only' };

function sysexRecipe(r: SysexStorageRecipe): HTMLElement {
  return facts([
    ['Request', r.request ? num(r.request) : undefined],
    ['Response', r.response ? num(r.response) : undefined],
    ['Length', r.length !== undefined ? num(Array.isArray(r.length) ? r.length.join(', ') : r.length) : undefined],
    ['Messages per item', num(r.messages ?? 1)],
    ['Packing', num(r.packing ?? 'none')],
    ['Checksum', r.checksum ? num(`${r.checksum.type} from byte ${r.checksum.from}`) : 'None'],
    ['Pacing', r.pace_ms !== undefined ? num(`${r.pace_ms} ms`) : undefined],
    ['Write', r.write ? num(r.write) : 'None'],
    ['Name', r.name ? num(`offset ${r.name.offset}, ${r.name.length} bytes${r.name.encoding ? `, ${r.name.encoding}` : ''}`) : undefined],
    ...(r.notes?.length ? [['Notes', r.notes.join(' ')] as [string, Child]] : []),
  ]);
}

function fileRecipe(r: FileStorageRecipe): HTMLElement {
  return facts([
    ['Folder', num(r.folder)],
    ['File', num(r.file)],
    ['Name', r.name ? num(`offset ${r.name.offset}, ${r.name.length} bytes${r.name.encoding ? `, ${r.name.encoding}` : ''}`) : undefined],
    ...(r.notes?.length ? [['Notes', r.notes.join(' ')] as [string, Child]] : []),
  ]);
}

function storage(p: DeviceProfile): HTMLElement {
  const s = p.storage!;
  const routes = s.routes ?? [];
  return h(
    'div',
    {},
    routes.length === 0 ? h('p', { class: 'empty-sec' }, 'No storage routes listed.') : null,
    ...routes.map((r, i) => {
      const recipes: [string, HTMLElement][] = [
        ...Object.entries(r.sysex_storage_recipes ?? {}).map(([t, x]) => [t, sysexRecipe(x!)] as [string, HTMLElement]),
        ...Object.entries(r.file_storage_recipes ?? {}).map(([t, x]) => [t, fileRecipe(x!)] as [string, HTMLElement]),
      ];
      const title = `${ROUTE_HEADING} ${i + 1}: ${ROUTE_LABEL[r.type]}`;
      return h(
        'div',
        { class: 'group', role: 'group', 'aria-label': title },
        h('h3', {}, title),
        facts([
          [ROUTE_LABEL_FIELD.items, r.items.join(', ')],
          [ROUTE_LABEL_FIELD.level, r.level === 'keep' ? 'Keep' : 'Read'],
        ]),
        r.notes?.length ? h('ul', { class: 'notes' }, ...r.notes.map(noteItem)) : null,
        recipes.length
          ? h('div', { class: 'recipes' }, ...recipes.map(([t, el]) => h('div', { class: 'recipe', role: 'group', 'aria-label': `${RECIPE_HEADING}: ${t}` }, h('h4', {}, `${RECIPE_HEADING}: ${t}`), el)))
          : h('p', { class: 'empty-sec' }, 'No storage recipes on this route yet.'),
      );
    }),
    s.item_types?.length
      ? h(
          'div',
          { class: 'group', role: 'group', 'aria-label': STORAGE_LABEL.item_types },
          h('h3', {}, STORAGE_LABEL.item_types),
          table(['Item', 'Banks', 'Slots', 'Slot naming'], s.item_types.map((t) => [t.type, t.banks?.join(', ') ?? '—', t.slots !== undefined ? num(t.slots) : '—', t.slot_naming ?? '—']), STORAGE_LABEL.item_types),
        )
      : h('p', { class: 'empty-sec' }, 'No item types (banks, slots) listed yet.'),
    s.checklist?.length ? h('div', { class: 'group' }, h('h3', {}, STORAGE_LABEL.checklist), h('ol', { class: 'notes' }, ...s.checklist.map((c) => h('li', {}, c)))) : null,
  );
}

function timing(p: DeviceProfile): HTMLElement {
  const t = p.timing!;
  return h(
    'div',
    {},
    facts([
      [TIMING_LABEL.follow_clock, t.follow_clock],
      [TIMING_LABEL.send_notes, t.send_notes],
      [TIMING_LABEL.ports, t.ports],
    ]),
    t.hints?.length ? h('ul', { class: 'notes' }, ...t.hints.map((x) => h('li', {}, x))) : null,
  );
}

/** A note line; one starting with TODO is data still to be sourced, marked as such. */
function noteItem(n: string): HTMLElement {
  return n.startsWith('TODO') ? h('li', { class: 'todo' }, h('span', { class: 'tag' }, 'To do'), ' ', n.replace(/^TODO:?\s*/, '')) : h('li', {}, n);
}

/** The device's MIDI Guide CSV at the pinned commit: the pin's path is manufacturer/device without .csv. */
export const midiGuideFileUrl = (pin: MidiGuidePin): string => `${pin.repository}/blob/${pin.commit}/${pin.path.split('/').map(encodeURIComponent).join('/')}.csv`;

function sources(p: DeviceProfile, mine?: MinePage): HTMLElement {
  const guide = p.base.midi_guide;
  return h(
    'section',
    { class: 'sec', id: sectionId('sources'), 'aria-labelledby': `${sectionId('sources')}-h` },
    h('h2', { id: `${sectionId('sources')}-h`, tabindex: -1 }, 'Sources'),
    h(
      'div',
      { class: 'legend' },
      h('p', {}, STATUS_LEGEND),
      h('p', {}, 'Untested: nobody has checked it against a manual or the device yet. The overall status at the top is the least checked of these three; untested facts are marked where they stand and don’t set it.'),
    ),
    p.sources.length
      ? table(['About', 'Source', 'Status'], p.sources.map((s) => [sourceAbout(s), sourceSpan(sourceText(s.source)), statusBadge(s.status)]), 'Sources')
      : h('p', { class: 'empty-sec' }, 'No sources listed: treat every fact on this page as untested.'),
    h(
      'div',
      { class: 'group' },
      h('h3', {}, 'Built from'),
      facts([
        ...(mine ? [['My device', `${mine.started}. Kept in this browser only.`] as [string, Child]] : []),
        [
          'MIDI Guide',
          mine
            ? mineRowsFact(mine.rows)
            : guide
              ? h('a', { href: midiGuideFileUrl(guide), rel: 'noopener' }, `${guide.path}.csv @ ${guide.commit.slice(0, 7)}`)
              : p.id === GENERAL_MIDI_ID
                ? 'Not used: built-in General MIDI'
                : 'Not in MIDI Guide',
        ],
        ['Overrides', p.base.overrides.length ? h('span', {}, ...p.base.overrides.map((u, i) => [i ? ', ' : '', h('a', { href: u, rel: 'noopener' }, u)]).flat()) : 'None'],
      ]),
    ),
    p.attribution.length
      ? h(
          'div',
          { class: 'group' },
          h('h3', {}, 'Licence'),
          h('ul', { class: 'notes' }, ...p.attribution.map((a) => h('li', {}, `${a.work}, ${a.creator}, `, h('a', { href: a.licence_url, rel: 'noopener' }, a.licence)))),
        )
      : null,
  );
}

function notes(p: DeviceProfile): HTMLElement {
  return h(
    'section',
    { class: 'sec', id: sectionId('notes'), 'aria-labelledby': `${sectionId('notes')}-h` },
    h('h2', { id: `${sectionId('notes')}-h`, tabindex: -1 }, NOTES_TITLE),
    p.notes.length ? h('ul', { class: 'notes' }, ...p.notes.map(noteItem)) : h('p', { class: 'empty-sec' }, 'No notes.'),
  );
}

const BODY: Record<ProfileSection, (p: DeviceProfile, test?: TestHooks) => HTMLElement> = { identity, voices, controls, triggers, programs, engine, sequencer, storage, timing };

/** What a My device's page says on top of a built-in's: that it is the user's, how it started, where to edit it. */
export interface MinePage {
  label: string;
  started: string;
  editHref: string;
  /** Where its rows come from: the resolved profile can't tell (changed rows resolve as the user's own). */
  rows: RowsOrigin;
}

const changedOn = (iso: string | null) => (iso ? `; rows changed here on ${iso.slice(0, 10)}` : '');

/** Where a My device's rows come from, in words. */
export function mineRowsFact(rows: RowsOrigin): Child {
  switch (rows.kind) {
    case 'midi-guide':
      return h('span', {}, 'Started from MIDI Guide ', h('a', { href: midiGuideFileUrl(rows.pin), rel: 'noopener' }, `${rows.pin.path}.csv`), ` @ ${rows.pin.commit.slice(0, 7)}${changedOn(rows.changed)}`);
    case 'midi-guide-unpinned':
      return `MIDI Guide, ${rows.source}${changedOn(rows.changed)}`;
    case 'own':
      return 'Your own rows';
    case 'none':
      return 'No CC or note rows yet';
  }
}

export interface DevicePageParts {
  /** Test on the device, after Notes; its Play buttons and sliders in the tables above it. */
  test?: TestHooks;
  /** The SysEx sandbox section, after Test on the device. */
  sandbox?: { section: HTMLElement };
  /** The Contribute section, after the SysEx sandbox. */
  contribute?: HTMLElement;
  /** Set for a My device. */
  mine?: MinePage;
}

/** The whole device page body, with the parts given. */
export function devicePage(p: DeviceProfile, parts: DevicePageParts = {}): HTMLElement {
  const { test, sandbox, contribute, mine } = parts;
  const page = h(
    'article',
    { class: 'device', 'aria-label': deviceName(p.manufacturer, p.model) },
    h(
      'header',
      { class: 'dhead' },
      h('h1', {}, deviceName(p.manufacturer, p.model)),
      mine ? h('span', { class: 'chip mine' }, 'My device') : null,
      p.engine?.device_type ? h('span', { class: 'dim' }, TYPE_LABEL[p.engine.device_type]) : null,
      mine ? h('a', { class: 'btn', href: mine.editHref }, 'Edit') : null,
    ),
    mine && mine.label !== deviceName(p.manufacturer, p.model) ? h('p', { class: 'dim mine-label' }, `In My devices as “${mine.label}”`) : null,
    verificationSummaryPanel(p, !!mine),
    ...DEVICE_SECTIONS.map((s) => section(p, s, () => BODY[s](p, test), !!mine)),
    sources(p, mine),
    notes(p),
    test ? test.section : null,
    sandbox ? sandbox.section : null,
    contribute ?? null,
  );
  test?.bind(page);
  return page;
}

/** The left column's section links, in page order. */
export const SECTION_NAV: [ProfileSection | 'sources' | 'notes' | 'test' | 'sandbox' | 'contribute', string][] = [
  ...DEVICE_SECTIONS.map((s) => [s, SECTION_TITLE[s]] as [ProfileSection, string]),
  ['sources', 'Sources'],
  ['notes', NOTES_TITLE],
  ['test', 'Test on the device'],
  ['sandbox', 'SysEx sandbox'],
  ['contribute', 'Contribute'],
];
