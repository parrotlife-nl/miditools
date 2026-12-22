/**
 * The Toolbox page: Files (left), Inspector and piano roll (centre), Operations and History (right).
 * The centre area shows the current file, a recipe being edited, or the Batch view (see recipes.ts).
 */
import { download, readMidiFile, Scheduler, writeMidiFile, zipFiles, type ShelfDevice, type ShelfPut } from '@miditools/core';
import { EditableRoll, ICON, acceptDrop, barRange, bbt, exportMenu, h, midiChip, openMenu, type FileSource, type OpenFiles, type OpenMenu, type ExportItem, registerKeys, type MidiChip, type KeyDef, type Keys, mountAppShell, mountShelf, mountStorageView, noticeBar, rollBars, showNotice, stateCard, type AppShell, type Notice, type RollBar, type RollEdit, type RollMerge, type RollNote, type StateCard } from '@miditools/ui';
import { isEditStep, type Edit, type EditStep } from '../edit';
import { History } from '../history';
import { recipeFromHistory, serializeRecipe, slug } from '../recipes/recipe';
import { findProblems } from '../inspect/problems';
import { deviceFindings } from '../ops/device';
import { fileLength, isDrumTrack, meterMap, pairNotes, trackName, type Note } from '../notes';
import { OPERATIONS, getOp, runStep } from '../ops';
import type { NamedFile, OpGroup, OpResult, Operation, Options, Step } from '../types';
import { devices, mappingTable, OutputPicker } from './device';
import { optionForm } from './forms';
import { RecipeUI } from './recipes';
import { summaryOf, type SummaryView } from './summary';
import { EventList } from './events';
import { Player } from './player';
import { deviceDrumName } from './names';
import { ScopePicker, barTicks } from './scope';

interface Opened {
  id: number;
  name: string;
  /** The name as opened, extension included, for the status bar. */
  fileName: string;
  bytes: number;
  /** The file as opened, for batch runs. */
  data: Uint8Array;
  skipped: string[];
  history: History;
  /** The original's notes, for the before/after overlay. */
  origNotes: Note[];
  /** Where a file from the shelf belongs (a Librarian file's device and slot), so it goes back with it. */
  home?: { device?: ShelfDevice; slot?: string };
}

/** What the page shows for the current file, computed once per render. */
interface View {
  outputs: NamedFile[];
  perStep: OpResult[];
  error?: string;
  shown: NamedFile | null;
  notes: Note[];
  summary: SummaryView | null;
  bars: RollBar[];
  length: number;
}

const GROUPS: [OpGroup, string][] = [
  ['structure', 'Structure'],
  ['notes', 'Notes'],
  ['timing', 'Timing'],
  ['channels', 'Channels'],
  ['mapping', 'Mapping'],
  ['device', 'Device'],
];
/** Above these the page says the file is large and the roll may be cut short. */
const LARGE_NOTES = 20_000;

/** The position readout: bar and beat only (ui-conventions §3.4); the ticks inside the beat would only flicker. */
function barBeat(bars: RollBar[], tick: number): string {
  return bbt(bars, Math.round(tick)).split(':').slice(0, 2).join(':');
}
const LARGE_BYTES = 2_000_000;

/** A note as it should be selected after an edit: where it ends up. */
type Target = { track: number; ch: number; pitch: number; start: number; end: number };
const targetKey = (t: Target) => `${t.track}:${t.ch}:${t.pitch}:${t.start}:${t.end}`;
/** A note's roll id: its note-on's track and event index, unique in one version of the file. */
const noteId = (n: Note) => `${n.on[0]}:${n.on[1]}`;
const rollNote = (n: Note, prefix = ''): RollNote => ({ id: prefix + noteId(n), track: n.track, ch: n.ch, pitch: n.pitch, vel: n.vel, start: n.start, end: n.end });

/** A history step's name, as the Steps list and the undo messages show it. */
const stepName = (st: Step): string => (isEditStep(st) ? String(st.label ?? 'Hand edit') : getOp(st.op)?.name ?? st.op);

export class App {
  files: Opened[] = [];
  cur: Opened | null = null;
  outIndex = 0;
  op: Operation | null = null;
  opValues: Options = {};
  view: View | null = null;
  centre: 'file' | 'recipe' | 'batch' = 'file';
  recipes = new RecipeUI(this);
  scope = new ScopePicker(() => this.renderSide());
  events = new EventList((edits, label) => this.edit(edits, label, []));
  /** The page's one scheduler (Core spec §4.2). */
  scheduler = new Scheduler();
  player = new Player(this.scheduler);
  /** Built-in sound or a MIDI output, next to Play. */
  output = new OutputPicker(() => this.renderTransport());
  /** Piano roll or event list in the centre. */
  tab: 'roll' | 'events' = 'roll';
  /** Changes with every history change; a keyboard nudge merges into the previous step only while it matches. */
  private histRev = 0;
  private rollFile = -1;
  /** The shown notes by roll id (the note-on's track and event index), to turn the roll's edits into history edits. */
  private byId = new Map<string, Note>();
  /** The notes a nudge run started from: a restated run refers to them, not to the notes after its last step. */
  private runBase = new Map<string, Note>();
  private runKey = '';
  roll = new EditableRoll({
    drumName: (pitch) => deviceDrumName(pitch),
    edit: (edits, label, merge) => this.rollEdit(edits, label, merge),
    seek: (tick) => this.seek(tick),
    setLoop: (range) => this.setLoop(range),
    selectionChanged: () => {
      if (this.op?.scoped && this.scope.mode === 'notes') this.renderSide();
    },
  });
  private nextId = 1;

  /** The frame: tool bar, Files (left), the editor (main), Operations and History (right), status bar. */
  shell!: AppShell;
  el = {
    // Tool bar groups 1, 2 and the player's output in 4 (ui-conventions §2.3, §3.4); made once, filled by renderTransport.
    transport: h('div', { class: 'transport', role: 'group', 'aria-label': 'Transport' }),
    position: h('div', { class: 'position', role: 'group', 'aria-label': 'Position and playback' }),
    preview: h('p', { class: 'preview', role: 'status', 'aria-live': 'polite', 'aria-label': 'Preview' }),
    // Mounted once and moved into the Files panel on every render, so they keep their state and listeners.
    shelf: h('div', { 'aria-label': 'Shared shelf' }),
    storage: h('div'),
    storageBox: h('details', { class: 'storage' }) as HTMLDetailsElement,
    // Tool bar group 7 (ui-conventions §3.5): the Export menu, made once in init.
    pickerSlot: h('span', { class: 'picker' }),
    openSlot: h('span', { class: 'open' }),
    exportSlot: h('span', { class: 'export' }),
  };
  /** The main area's state cards: made once each, their text never changes. */
  private cards: { start?: StateCard; empty?: StateCard; noNotes?: StateCard } = {};
  /** The notice this page showed last, so it can be cleared when its state ends. */
  private noticeId: string | null = null;

  init(root: HTMLElement) {
    Object.assign(this.roll.el, { roll: this.roll }); // the e2e tests read note positions from the roll
    this.shell = mountAppShell(root, {
      tool: 'toolbox',
      main: { name: 'Editor' },
      toolbar: true,
      midi: true,
      left: { title: 'Files', id: 'files' },
      right: { title: 'Operations', id: 'side' },
      help: () => this.keys.toggleOverlay(),
    });
    // ui-conventions §3.2: where playback goes is picked in the MIDI chip; Toolbox listens to no input.
    this.chip = midiChip(this.shell.midi!, this.output.hub, {
      inputs: 'none',
      output: true,
      worksWithoutMidi: 'Files open, change and play with the built-in sound here.',
      onChange: (sel) => {
        // The chip reports every change of its state (a grant, a device plugged in); only another output restarts
        // the player and the received count.
        if ((sel.output?.id ?? '') === this.output.portId) return;
        this.output.portId = sel.output?.id ?? '';
        this.output.received = 0;
        const shown = this.view?.shown;
        if (shown) this.player.output = this.output.out(shown.file);
        this.renderTransport();
      },
    });
    this.open = openMenu(this.el.openSlot, { ...this.fileOpts, multiple: true });
    exportMenu(this.el.exportSlot, { say: (text, err) => this.flash(text, err), items: () => this.exportItems() });
    this.keys = registerKeys({ tool: 'toolbox', shell: this.shell, transport: this.tb.group, start: () => this.showStart(), keys: this.keyDefs() });
    // Outside the regions, which are re-rendered with replaceChildren.
    this.shell.setFacts(['Works without Web MIDI']);
    this.player.onTick = (tick) => this.onPlayTick(tick);
    this.player.onStop = () => this.renderTransport();
    // Every file dropped anywhere on the page opens, as Open… does (§3.5).
    acceptDrop(this.shell.main, { ...this.fileOpts, multiple: true });
    // A drag in the roll holds a mouse button; Esc then only cancels the drag (onKey).
    this.roll.el.addEventListener('pointerdown', () => (this.rollPointerDown = true));
    document.addEventListener('pointerup', () => (this.rollPointerDown = false));
    document.addEventListener('pointercancel', () => (this.rollPointerDown = false));
    devices.onChange = () => this.render();
    void devices.init();
    mountShelf(this.el.shelf, { onOpen: (entry, data) => this.openData(entry.name.replace(/\.midi?$/i, ''), data, { device: entry.device, slot: entry.slot }, true, entry.name) });
    const storage = mountStorageView(this.el.storage, { ns: 'toolbox', onDeleted: (ns) => ns === 'toolbox' && this.recipes.reload() });
    this.el.storageBox.append(h('summary', {}, 'Saved in this browser'), this.el.storage);
    this.el.storageBox.addEventListener('toggle', () => this.el.storageBox.open && void storage.refresh());

    this.render();
  }

  // ── actions ──

  /** What Toolbox opens, for Open… (ui-conventions §3.5): every file goes through openData, from disk or shelf. */
  private fileOpts: OpenFiles = {
    tool: 'toolbox',
    types: ['.mid', '.midi'],
    say: (text, err) => this.flash(text, err),
    onOpen: async (file: File, source: FileSource) => {
      const entry = source.from === 'shelf' ? source.entry : undefined;
      const failed = this.openData(file.name.replace(/\.midi?$/i, ''), new Uint8Array(await file.arrayBuffer()), entry ? { device: entry.device, slot: entry.slot } : undefined, false, file.name);
      // Once per file: the same file failing again keeps its newest reason.
      if (failed) this.openFailed.set(file.name, failed);
      this.renderSoon();
    },
  };

  private renderQueued = false;
  /**
   * Files that could not be read, until the notice listing them is dismissed. Several files arrive one at a time, so
   * the status line's "Could not open" would go under the next file's "Opened"; the notice keeps it.
   */
  private openFailed = new Map<string, string>();

  /** One render for several files opened together: Open… and the drop hand them over one at a time. */
  private renderSoon() {
    if (this.renderQueued) return;
    this.renderQueued = true;
    setTimeout(() => {
      this.renderQueued = false;
      this.render();
    });
  }

  /** Set in init. Public for its supported test hook (`open.test`), which the e2e reaches through `window.miditools`. */
  open!: OpenMenu;

  /**
   * Opens a file's bytes, from disk or from the shelf alike. Returns the failure line when the file could not be read,
   * so a caller opening several can keep it.
   */
  openData(name: string, data: Uint8Array, home?: Opened['home'], render = true, label = name): string | null {
    let failed: string | null = null;
    try {
      const { file, skipped } = readMidiFile(data);
      const o: Opened = { id: this.nextId++, name, fileName: /\.midi?$/i.test(label) ? label : `${name}.mid`, bytes: data.length, data, skipped, history: new History({ name, file }, devices.cache), origNotes: pairNotes(file), ...(home?.device ? { home } : {}) };
      this.files.push(o);
      // Files opened while batching join the batch; they don't pull the page back to the file view.
      if (this.centre === 'batch') this.cur = o;
      else this.select(o, false);
      this.flash(skipped.length ? `Opened ${label} as far as possible: ${skipped.length} part(s) skipped.` : `Opened ${label}`, skipped.length > 0);
    } catch (err) {
      failed = `Could not open ${label}: ${(err as Error).message}`;
      this.flash(failed, true);
    }
    if (render) this.render();
    return failed;
  }

  select(o: Opened, render = true) {
    this.startShown = false;
    this.cur = o;
    this.outIndex = 0;
    this.centre = 'file';
    this.histRev++;
    this.showEditor();
    if (render) this.render();
  }

  /**
   * Below 1100px a file just picked or opened shows in the Editor tab (wider, the tab is only remembered). The
   * shell's reveal() takes a side only, so this presses the tab of the main column, the documented #mt-shell-col-main.
   */
  private showEditor() {
    this.shell.root.querySelector<HTMLButtonElement>('[role=tab][aria-controls="mt-shell-col-main"]')?.click();
  }

  pickOp(op: Operation | null, values: Options = {}) {
    this.op = op;
    this.opValues = op ? { ...structuredClone(op.defaults), ...values } : {};
    // A device option starts at the target device, so Map to device and Fit to device need no extra pick.
    if (op?.options.some((o) => o.key === 'device' && o.type === 'device') && devices.target) this.opValues.device = devices.target;
    this.renderSide();
  }

  push(step: Step, label: string) {
    if (!this.cur) return;
    this.cur.history.push(step);
    const r = this.cur.history.result();
    const last = r.perStep[r.perStep.length - 1];
    this.flash(r.error ? `${label}: ${r.error}` : `${label}: ${last?.summary || 'done'}`, !!r.error);
    this.changed();
  }

  /** The current operation as a step, with the chosen scope when the operation honours one. */
  private opStep(): Step | null {
    if (!this.op) return null;
    const sc = this.op.scoped && this.view ? this.scope.scope(this.view.bars, this.selectedNotes()) : undefined;
    return { op: this.op.id, ...(sc ? { scope: sc } : {}), ...this.opValues };
  }

  apply() {
    const st = this.opStep();
    if (st) this.push(st, this.op!.name);
  }

  /** A hand edit from the roll or the event list: one history step, or in place of the previous one (`replace`). */
  edit(edits: Edit[], label: string, select: Target[] = [], replace = false) {
    const c = this.cur;
    if (!c) return;
    const last = c.history.last;
    if (replace && last && isEditStep(last)) {
      if (edits.length) c.history.update(c.history.steps.length - 1, { ...last, label, edits });
      else c.history.remove(c.history.steps.length - 1); // a nudge run pressed back to where it started
    } else if (edits.length) c.history.push({ op: 'edit', label, file: this.outIndex, edits } satisfies EditStep);
    else return;
    const r = c.history.result();
    const per = r.perStep[r.perStep.length - 1];
    this.flash(r.error ? `${label}: ${r.error}` : per?.warnings.length ? `${label}: ${per.warnings.join(' ')}` : label, !!r.error || !!per?.warnings.length);
    this.changed();
    // Edited notes get new ids (their event positions move), so the selection follows what they became.
    const want = new Map<string, number>();
    for (const t of select) want.set(targetKey(t), (want.get(targetKey(t)) ?? 0) + 1);
    const ids: string[] = [];
    for (const [id, n] of this.byId) {
      const k = targetKey(n);
      const left = want.get(k);
      if (left) {
        ids.push(id);
        want.set(k, left - 1);
      }
    }
    this.roll.select(ids);
  }

  /** The roll's selection as the shown file's notes. */
  private selectedNotes(): Note[] {
    return [...this.roll.selectedIds].flatMap((id) => this.byId.get(id) ?? []);
  }

  /** The roll's edits as history edits; a nudge run's restated edits replace the step its first nudge made. */
  private rollEdit(edits: RollEdit[], label: string, merge?: RollMerge) {
    const replace = !!merge?.replaces && merge.key === this.runKey && isEditStep(this.cur?.history.last ?? { op: '' });
    if (!replace) this.runBase = new Map(this.byId);
    this.runKey = merge?.key ?? '';
    const from = replace ? this.runBase : this.byId;
    const out: Edit[] = [];
    const select: Target[] = [];
    for (const e of edits) {
      if (e.kind === 'add') {
        out.push({ t: 'add', track: e.track, ch: e.ch, pitch: e.pitch, vel: e.vel, start: e.start, end: e.end });
        select.push(e);
        continue;
      }
      const n = from.get(e.id);
      if (!n) continue;
      if (e.kind === 'move') {
        out.push({ t: 'move', n: n.on, dt: e.dt, dp: e.dp });
        select.push({ ...n, start: n.start + e.dt, end: n.end + e.dt, pitch: n.pitch + e.dp });
      } else if (e.kind === 'resize') {
        out.push({ t: 'resize', n: n.on, end: e.end });
        select.push({ ...n, end: e.end });
      } else if (e.kind === 'velocity') {
        out.push({ t: 'vel', n: n.on, vel: e.vel });
        select.push(n);
      } else out.push({ t: 'del', n: n.on });
    }
    this.edit(out, label, select, replace);
  }

  seek(tick: number) {
    this.player.seekTick(tick);
    this.roll.playhead = tick;
    this.roll.draw();
    this.renderTransport();
  }

  togglePlay() {
    const v = this.view;
    if (!v?.shown || !v.notes.length) return;
    if (!this.player.playing) {
      this.player.seekTick(this.roll.playhead);
      this.player.output = this.output.out(v.shown.file);
    }
    this.player.toggle();
    this.roll.playing = this.player.playing;
    this.renderTransport();
    this.roll.draw();
  }

  toggleAB() {
    if (!this.view?.shown) return;
    this.player.switchTo(this.player.which === 'a' ? 'b' : 'a');
    this.flash(this.player.which === 'a' ? 'Hearing A: the original' : 'Hearing B: the edited file');
    this.renderTransport();
  }

  /** Back to the start, or to the loop's start while looping; playback keeps going if it was playing. */
  toStart() {
    this.seek(this.player.loop?.[0] ?? 0);
    this.roll.follow();
  }

  setLoop(range: [number, number]) {
    const v = this.view;
    if (!v) return;
    this.player.loop = this.roll.loop = range;
    this.flash(`Loop bars ${bbt(v.bars, range[0]).split(':')[0]}–${bbt(v.bars, range[1] - 1).split(':')[0]}`);
    if (this.roll.playhead < range[0] || this.roll.playhead >= range[1]) this.seek(range[0]);
    this.roll.draw();
    this.renderTransport();
  }

  toggleLoop() {
    const v = this.view;
    if (!v?.shown) return;
    if (this.player.loop) this.player.loop = null;
    else {
      const sel = this.roll.selectionRange();
      const bars = this.scope.mode === 'bars' ? barTicks(v.bars, ...this.scope.bars) : null;
      this.player.loop = sel ? barRange(v.bars, sel) : bars ?? [0, v.bars.length ? v.bars[v.bars.length - 1].tick + v.bars[v.bars.length - 1].len : v.length];
    }
    this.roll.loop = this.player.loop;
    const lp = this.player.loop;
    this.flash(lp ? `Loop bars ${bbt(v.bars, lp[0]).split(':')[0]}–${bbt(v.bars, lp[1] - 1).split(':')[0]}` : 'Loop off');
    this.roll.draw();
    this.renderTransport();
  }

  private onPlayTick(tick: number) {
    this.roll.playhead = tick;
    this.roll.playing = this.player.playing;
    if (this.player.playing) this.roll.follow();
    this.roll.draw();
    if (this.view) this.tb.pos.textContent = barBeat(this.view.bars, tick);
  }

  undo() {
    if (!this.cur?.history.canUndo) return;
    const step = this.cur.history.last!;
    this.cur.history.undo();
    this.flash(`Undone: ${stepName(step)}`);
    this.changed();
  }

  /** Picks an operation from elsewhere on the page and brings its form into view, Apply button included. */
  pickOpInView(op: Operation, values: Options) {
    this.pickOp(op, values);
    this.shell.reveal('right');
    const form = this.shell.right!.querySelector<HTMLElement>(`[aria-label="${op.name} options"]`);
    form?.scrollIntoView({ block: 'nearest' });
    [...(form?.querySelectorAll('button') ?? [])].find((b) => b.textContent === 'Apply')?.focus({ preventScroll: true });
  }

  redo() {
    if (!this.cur?.history.canRedo) return;
    this.cur.history.redo();
    this.flash(`Redone: ${stepName(this.cur.history.last!)}`);
    this.changed();
  }

  /** The Export menu's items (ui-conventions §3.5, §8.6 #3), asked on each opening so reasons follow the state. */
  private exportItems(): ExportItem[] {
    const c = this.cur;
    const v = this.view;
    const onFile = this.centre === 'file' && !this.startShown;
    const shown = onFile ? v?.shown : null;
    // With no file open the answer is to open one; with files open but another view (Batch, a recipe, the start
    // card) in front, it is to pick one under Files.
    const pick = !!c && !onFile;
    const none = pick ? 'Pick a file under Files to export it.' : 'Nothing to export yet: open a file.';
    const active = c?.history.steps.filter((x) => !x.off) ?? [];
    const recipeWhy = this.centre === 'recipe' ? null : !c || !onFile ? none : active.length ? null : 'No steps yet: apply an operation first.';
    return [
      { label: 'File as MIDI (.mid)', run: () => this.exportShown(), why: shown ? null : none },
      { label: 'All results as ZIP', run: () => this.exportZip(), why: !shown ? none : (v?.outputs.length ?? 0) > 1 ? null : 'One result only: export it as a MIDI file.' },
      { label: 'Recipe (.mtrecipe)', run: () => this.exportRecipe(), why: recipeWhy },
      { label: 'Put on shelf', put: () => this.shelfInput(), why: shown ? null : pick ? 'Pick a file under Files to put it on the shelf.' : 'Nothing to put on the shelf yet: open a file.' },
    ];
  }

  /** Never the opened file's own name once edited, so a download can't replace the original next to it. */
  private outName(name: string): string {
    return `${name}${this.cur?.history.steps.some((s) => !s.off) ? '-edited' : ''}`;
  }

  exportShown() {
    const shown = this.view?.shown;
    if (!this.cur || !shown) return;
    const name = `${this.outName(shown.name)}.mid`;
    download(writeMidiFile(shown.file), name, 'audio/midi');
    this.flash(`Exported ${name}`);
  }

  private async exportZip() {
    const v = this.view;
    if (!this.cur || !v?.outputs.length) return;
    const name = `${this.outName(this.cur.name)}.zip`;
    download(await zipFiles(v.outputs.map((o) => ({ name: `${this.outName(o.name)}.mid`, data: writeMidiFile(o.file) }))), name, 'application/zip');
    this.flash(`Exported ${name} (${v.outputs.length} files)`);
  }

  /** The recipe being edited, or the shown file's steps as a recipe named after the file. */
  private exportRecipe() {
    if (this.centre === 'recipe') return this.recipes.exportDraft();
    const c = this.cur;
    if (!c) return;
    const name = `${slug(c.name)}.mtrecipe`;
    download(serializeRecipe(recipeFromHistory(c.history.steps.filter((x) => !x.off), c.name)), name, 'application/json');
    this.flash(`Exported ${name}`);
  }

  /** The shown result for the shared shelf, with the device and slot of a Librarian file so it can go back. */
  private shelfInput(): ShelfPut | null {
    const shown = this.view?.shown;
    if (!this.cur || !shown) return null;
    // With its extension, as the other tools put theirs: Open… lists shelf files by type (ui-conventions §3.5).
    const name = `${this.outName(shown.name)}.mid`;
    const home = this.cur.home;
    return { name, source: 'toolbox', data: writeMidiFile(shown.file), ...(home?.device ? { device: home.device, ...(home.slot ? { slot: home.slot } : {}) } : {}) };
  }

  private changed() {
    this.histRev++;
    if (this.cur) this.outIndex = Math.min(this.outIndex, Math.max(0, this.cur.history.result().outputs.length - 1));
    this.render();
  }

  flash(text: string, err = false) {
    this.shell.say(text, err);
  }

  /**
   * Every key of Toolbox, in the overlay's order (ui-conventions §5.1, §5.2). registerKeys owns when a key runs: not
   * while typing in a field, and Space on a button other than the transport's presses it. The transport keys act only
   * where their hints show: the file view, on a result with notes.
   */
  private keyDefs(): KeyDef[] {
    const play = () => this.centre === 'file' && this.playable;
    // The roll runs these itself while it has focus (and marks the key as used); they are listed for the overlay.
    const roll = (id: string, key: string[], label: string): KeyDef => ({ id, key, label, when: () => false, run: () => {} });
    return [
      { id: 'play', shared: 'play', when: play, run: () => this.togglePlay(), hint: () => (this.player.playing ? 'stop' : 'play') },
      // Esc while the mouse is down in the roll cancelled its drag (the roll doesn't mark that key as used); it stops nothing.
      { id: 'escape', shared: 'escape', when: () => play() && this.player.playing && !this.rollPointerDown, run: () => this.togglePlay() },
      { id: 'loop', shared: 'loop', when: play, run: () => this.toggleLoop(), hint: 'loop' },
      { id: 'home', shared: 'home', when: play, run: () => this.toStart(), hint: 'start' },
      { id: 'undo', shared: 'undo', when: () => !!this.cur?.history.canUndo, run: () => this.undo() },
      { id: 'redo', shared: 'redo', when: () => !!this.cur?.history.canRedo, run: () => this.redo() },
      { id: 'open', shared: 'open', run: () => (this.centre === 'batch' ? this.recipes.pickBatchFiles() : this.open.open()) },
      { id: 'arrows', shared: 'arrows', label: 'Move the selected notes (Shift+↑/↓: an octave)', when: () => false, run: () => {} },
      { id: 'delete', shared: 'delete', label: 'Delete the selected notes', when: () => false, run: () => {} },
      { id: 'ab', key: 'B', label: 'Hear the original or the edited file (A/B)', when: play, run: () => this.toggleAB(), hint: 'A/B' },
      { id: 'filter', key: '/', label: 'Find an operation', when: () => this.centre === 'file', run: () => this.focusOpFilter(), controls: [this.opFilter] },
      roll('selectAll', ['Mod+A'], 'Select all notes'),
      roll('copy', ['Mod+C', 'Mod+X', 'Mod+V'], 'Copy, cut, paste notes'),
      roll('duplicate', ['Mod+D'], 'Duplicate the selected notes'),
      roll('fine', ['Alt+ArrowLeft', 'Alt+ArrowRight'], 'Move by one tick'),
      roll('length', ['Mod+ArrowLeft', 'Mod+ArrowRight'], 'Shorten or lengthen'),
      roll('velocity', ['Alt+ArrowUp', 'Alt+ArrowDown'], 'Velocity'),
    ];
  }

  /** Links the made-once controls to their keys, once they are in the page (registerKeys drops detached ones). */
  private linked = false;
  private openLinked = new WeakSet<Element>();
  private linkControls() {
    this.linked = true;
    this.renderTransport();
    const t = this.tb;
    this.keys.link('home', t.start, 'To start (Home): the start, or the loop’s start. Click the bar ruler to start somewhere else.');
    this.keys.link('play', t.play, 'Play / stop (Space). Click the bar ruler to move the playhead.');
    this.keys.link('escape', t.stop, 'Stop');
    this.keys.link('loop', t.loop, 'Loop (L): the selection, the bar range or the whole file. Or drag along the bar ruler to set a loop; drag its markers to change it.');
    this.keys.link('undo', this.undoBtn);
    this.keys.link('redo', this.redoBtn);
    this.keys.link('open', this.open.button);
  }

  /** `?` → Getting started (ui-conventions §3.8): the start card, until a file is picked or opened. */
  private showStart() {
    if (this.player.playing) this.togglePlay(); // its keys rest while the card shows
    this.centre = 'file';
    this.startShown = true;
    this.startAt = this.workState();
    this.render();
  }

  /** What the start card hides: any change to it (another file or view, an applied or undone step) ends the card. */
  private workState(): string {
    const c = this.cur;
    const st = c?.history.steps ?? [];
    return `${this.centre}|${c?.id}|${this.outIndex}|${st.length}|${st.filter((x) => x.off).length}|${c?.history.canUndo}|${c?.history.canRedo}`;
  }

  // ── rendering ──

  private compute(): View | null {
    if (!this.cur) return null;
    const r = this.cur.history.result();
    const shown = r.outputs[this.outIndex] ?? null;
    const notes = shown ? pairNotes(shown.file) : [];
    const length = shown ? fileLength(shown.file).ticks : 0;
    const summary = shown ? summaryOf(shown.file, shown.name) : null;
    return { ...r, shown, notes, summary, length, bars: shown ? rollBars(meterMap(shown.file).map((m) => ({ tick: m.tick, count: m.num, unit: m.den })), summary!.ppq, length) : [] };
  }

  render() {
    if (this.startShown && this.workState() !== this.startAt) this.startShown = false;
    this.view = this.compute();
    if (this.cur && this.rollFile !== this.cur.id) {
      this.rollFile = this.cur.id;
      this.player.stop();
      this.player.loop = this.roll.loop = null;
      this.roll.selectNone();
      this.roll.playhead = 0;
      this.player.seekTick(0);
    }
    const v = this.view;
    if (v?.shown && this.cur) this.player.setVersions(this.cur.history.original.file, v.shown.file);
    this.renderToolbar();
    this.renderFiles();
    this.renderMain();
    this.renderNotice();
    this.renderSide();
    this.renderStatus();
    this.recipes.afterRender();
    // The start card's Open files… says its key (§5.3) once it is in the page, linked once.
    const b = this.cards.start?.el.querySelector('button');
    if (b?.isConnected && !this.openLinked.has(b)) {
      this.openLinked.add(b);
      this.keys.link('open', b);
    }
  }

  /**
   * One notice at a time (ui-conventions §3.7), derived from state on every render: a stopped batch, files that could not be
   * opened or a failed step first, then a damaged file, then recipes that could not be kept, then information about the file. When none
   * applies, the last one is cleared. File notices belong to the file view, as the file's own states; the recipe
   * storage notice belongs to the recipe and Batch views, where the recipes are.
   */
  private renderNotice() {
    const n = this.noticeFor();
    if (n) showNotice(this.shell.notice, n);
    else if (this.noticeId) noticeBar(this.shell.notice).clear(this.noticeId);
    this.noticeId = n?.id ?? null;
  }

  /**
   * Notices the user dismissed, by state: the notice id and what it is about (a file, an error text). Core forgets a
   * dismissal as soon as another notice shows, and this page shows notices by priority, so it keeps its own: a
   * dismissed notice stays away until its state is a new one (another file, another error).
   */
  private dismissed = new Set<string>();

  /** The notice line has room for one reason: the first file's, then the other names. */
  private openFailedNotice(): Notice | null {
    const lines = [...this.openFailed.values()];
    if (!lines.length) return null;
    const others = [...this.openFailed.keys()].slice(1);
    return {
      id: 'open-failed', kind: 'problem',
      state: lines.length === 1 ? 'A file could not be opened.' : `${lines.length} files could not be opened.`,
      text: others.length ? `${lines[0]} Also: ${others.join(', ')}.` : lines[0],
    };
  }

  private noticeFor(): Notice | null {
    const c = this.cur;
    const v = this.view;
    const file = this.centre === 'file' && c && v;
    const all: [about: string, n: Notice | null][] = [
      ['', this.recipes.batchNotice()],
      [[...this.openFailed.values()].join('\n'), this.openFailedNotice()],
      [`${c?.id}:${v?.error}`, file && v.error ? { id: 'step-failed', kind: 'problem', state: 'An operation failed.', text: v.error } : null],
      [`${c?.id}`, file && c.skipped.length ? {
        id: 'damaged-file', kind: 'problem', state: 'Damaged or non-standard file.',
        text: `Opened as far as possible; ${c.skipped.length === 1 ? 'one part was' : `${c.skipped.length} parts were`} skipped: see Skipped when opening, under Problems.`,
      } : null],
      [this.recipes.notice, this.centre !== 'file' && this.recipes.notice ? { id: 'recipe-storage', kind: 'problem', state: 'Recipe storage problem.', text: this.recipes.notice } : null],
      [`${c?.id}`, file && v.summary?.warnings.length ? { id: 'file-warning', kind: 'info', state: 'Unusual file.', text: v.summary.warnings.join(' ') } : null],
      [`${c?.id}`, file && (v.notes.length > LARGE_NOTES || c.bytes > LARGE_BYTES)
        ? { id: 'large-file', kind: 'info', state: 'Large file.', text: 'Operations may take a moment.' } : null],
    ];
    for (const [about, n] of all) {
      if (!n) continue;
      const key = `${n.id}|${about}|${n.id === 'batch-stopped' ? n.text : ''}`;
      if (this.dismissed.has(key)) continue;
      return { ...n, onDismiss: () => {
        if (n.id === 'open-failed') this.openFailed.clear();
        else this.dismissed.add(key);
        this.render();
      } };
    }
    return null;
  }

  /** A main-area state card, made the first time it is needed. */
  private card(key: 'start' | 'empty' | 'noNotes', make: () => StateCard): HTMLElement {
    return (this.cards[key] ??= make()).el;
  }

  private renderToolbar() {
    const c = this.cur;
    // Put in once: moving a node out of the page drops its focus, and Open…, Export and Undo hand focus back to
    // themselves before the render their action causes.
    if (!this.shell.toolbar!.contains(this.el.openSlot)) this.shell.toolbar!.replaceChildren(
      // ui-conventions §2.3 group order: transport (1), position (2), tool controls (4), spacer (5), Undo and Redo (6),
      // export (7).
      this.el.transport,
      h('span', { class: 'sep' }),
      this.el.position,
      h('span', { class: 'sep' }),
      this.el.pickerSlot,
      h('span', { class: 'spacer' }),
      this.undoBtn,
      this.redoBtn,
      h('span', { class: 'sep' }),
      this.el.openSlot,
      this.el.exportSlot,
    );
    // The same element each time, updated in place; put in once so it keeps focus.
    const picker = devices.pickerEl();
    if (picker.parentElement !== this.el.pickerSlot) this.el.pickerSlot.append(picker);
    this.undoBtn.disabled = !c?.history.canUndo;
    if (!this.linked) this.linkControls();
    this.redoBtn.disabled = !c?.history.canRedo;
    this.renderTransport(); // the transport groups show from the start, disabled until a result has notes
  }


  private renderFiles() {
    this.shell.left!.replaceChildren(
      h('div', { class: 'drop' },
        h('p', {}, 'Drop .mid files here')),
      this.files.length
        ? h('ul', { class: 'filelist', 'aria-label': 'Opened files' },
            ...this.files.map((f) => h('li', {},
              h('button', { class: `file ${f === this.cur && this.centre === 'file' ? 'on' : ''}`, 'aria-current': f === this.cur && this.centre === 'file' ? 'true' : undefined, onclick: () => this.select(f) },
                h('span', { class: 'n' }, f.name), h('span', { class: 'lbl num' }, `${Math.max(1, Math.round(f.bytes / 1024))} KB`)))))
        : h('p', { class: 'lbl' }, 'Files you open stay in this list until you close the page. Nothing is uploaded.'),
      this.recipes.listEl(),
      h('h2', {}, 'Shelf'),
      this.el.shelf,
      this.el.storageBox,
    );
  }

  private renderMain() {
    const v = this.view;
    const m = this.shell.main;
    if (this.centre !== 'file') return void m.replaceChildren(this.recipes.mainEl());
    if (!this.cur || !v || this.startShown) {
      m.replaceChildren(this.card('start', () => {
        const c = stateCard({
          id: 'start-card',
          heading: 'Open a MIDI file to inspect it.',
          checks: [
            'Press Open files… to load one or more MIDI files.',
            'Read the Summary and Problems; press Fix to repair a problem.',
            'Pick an operation under Operations, such as Transpose, and press Apply. Every step can be undone.',
          ],
          // Opens Open… until packages/ui has OpenMenu.pick() (PM ruling in #7).
          buttons: [{ label: 'Open files…', onClick: () => this.open.open() }],
        });
        // ui-conventions §3.8: the drop line goes under the buttons; the card has no slot of its own for it.
        c.card.append(h('p', { class: 'lbl drop-line' }, 'You can also drop a .mid file anywhere on this page.'));
        return c;
      }));
      return;
    }

    const outs = v.outputs.length > 1
      ? h('div', { class: 'outputs', role: 'group', 'aria-label': 'Outputs' },
          h('span', { class: 'lbl' }, `${v.outputs.length} outputs:`),
          ...v.outputs.map((o, i) => h('button', { class: 'btn', 'aria-pressed': String(i === this.outIndex), onclick: () => { this.outIndex = i; this.render(); } }, o.name)))
      : null;

    let stage: HTMLElement;
    const tabs = h('div', { class: 'edtabs', role: 'tablist', 'aria-label': 'Editor' },
      ...([['roll', 'Piano roll'], ['events', 'Event list']] as const).map(([id, label]) => h('button', {
        class: `tab ${this.tab === id ? 'on' : ''}`, role: 'tab', 'aria-selected': String(this.tab === id), onclick: () => { this.tab = id; this.renderMain(); },
      }, label)),
    );
    if (!v.outputs.length) stage = this.card('empty', () => stateCard({ heading: 'The result is empty', lines: ['The last operation left no file. Undo it, switch it off in History, or change its options.'] }));
    else if (this.tab === 'events') stage = this.events.el(v.shown!.file, v.bars);
    else if (!v.notes.length) stage = this.card('noNotes', () => stateCard({ heading: 'No notes', lines: ['This result holds no notes. Tempo, controller and other events are still kept: see the event list.'] }));
    else stage = this.roll.el;

    const hadFocus = this.roll.focused; // moving the roll in the page drops its focus
    m.replaceChildren(h('section', { id: 'inspector', 'aria-label': 'Inspector' }, this.summaryEl(v), this.problemsEl(v)), outs ?? '', v.outputs.length ? tabs : '', stage);
    this.renderTransport();
    if (stage === this.roll.el && v.shown)
    {
      this.byId = new Map(v.notes.map((n) => [noteId(n), n]));
      this.roll.setData({
        notes: v.notes.map((n) => rollNote(n)),
        ppq: v.summary!.ppq,
        meters: meterMap(v.shown.file).map((m) => ({ tick: m.tick, count: m.num, unit: m.den })),
        length: v.length,
        trackNames: v.shown.file.tracks.map(trackName),
        ghost: this.cur.origNotes.map((n) => rollNote(n, 'g')),
      });
    }
    if (hadFocus && stage === this.roll.el) this.roll.focus();
  }

  private rollPointerDown = false;
  /** Made once, so their key titles (registerKeys) stay. */
  private undoBtn = h('button', { class: 'btn', type: 'button', onclick: () => this.undo() }, 'Undo') as HTMLButtonElement;
  private redoBtn = h('button', { class: 'btn', type: 'button', onclick: () => this.redo() }, 'Redo') as HTMLButtonElement;
  private keys!: Keys;
  private chip!: MidiChip;
  /** Getting started was asked for: the start card shows although files are open. */
  private startShown = false;
  private startAt = '';

  /** The transport's buttons, made once and updated in place, so a press keeps its focus (ui-conventions §3.4). */
  private tb = (() => {
    // Their titles and aria-keyshortcuts come from registerKeys (link, in init).
    const tbtn = (label: string, svg: string, onclick: () => void) => {
      const b = h('button', { class: 'btn tbtn', type: 'button', 'aria-label': label, onclick }) as HTMLButtonElement;
      b.innerHTML = svg;
      return b;
    };
    const seg = (label: string, text: string, onclick: () => void) => h('button', { type: 'button', 'aria-label': label, onclick }, text) as HTMLButtonElement;
    const r = {
      start: h('button', { class: 'btn tbtn', type: 'button', 'aria-label': 'To start', onclick: () => this.toStart() }, '⏮') as HTMLButtonElement,
      play: tbtn('Play', ICON.play, () => this.togglePlay()),
      stop: tbtn('Stop', ICON.stop, () => this.player.playing && this.togglePlay()),
      loop: tbtn('Loop', ICON.loop, () => this.toggleLoop()),
      a: seg('A: original', 'A', () => this.player.which !== 'a' && this.toggleAB()),
      b: seg('B: edited', 'B', () => this.player.which !== 'b' && this.toggleAB()),
      pos: h('span', { class: 'pos num', 'aria-label': 'Position (bar:beat)' }),
      state: h('span', { class: 'lbl state', role: 'status', 'aria-label': 'Playback state' }),
    };
    // Space on these is play / stop (§5.4); the A/B segment after them keeps its own press.
    return { ...r, group: h('span', { class: 'tbtns' }, r.start, r.play, r.stop, r.loop) };
  })();

  private renderTransport() {
    const p = this.player;
    const v = this.view;
    const t = this.tb;
    if (!this.el.transport.childElementCount) {
      this.el.transport.append(t.group,
        h('div', { class: 'seg ab', role: 'group', 'aria-label': 'Before and after', title: 'Hear the original (A) or the edited file (B) from the same position (B key toggles)' }, t.a, t.b));
      this.el.position.append(t.pos, t.state);
    }
    // Only the file view has a roll to play from; Stop stays usable wherever playback was left running.
    const ok = this.centre === 'file' && this.playable;
    for (const b of [t.start, t.play, t.loop, t.a, t.b]) b.disabled = !ok;
    t.stop.disabled = !p.playing;
    t.play.setAttribute('aria-pressed', String(p.playing));
    t.loop.setAttribute('aria-pressed', String(!!p.loop));
    t.a.setAttribute('aria-pressed', String(p.which === 'a'));
    t.b.setAttribute('aria-pressed', String(p.which === 'b'));
    const pos = v?.bars.length ? barBeat(v.bars, this.roll.playhead) : '';
    if (t.pos.textContent !== pos) t.pos.textContent = pos;
    const state = p.playing ? `Playing ${p.which === 'a' ? 'original' : 'edited'}${p.output ? ` to ${p.output.port.name}` : ''}` : 'Stopped';
    if (t.state.textContent !== state) t.state.textContent = state;
    // The channel pickers in the chip's popover are rebuilt (tracks and output change); a picker that had focus gets it back.
    const setup = this.chip?.setup;
    if (setup) {
      const focused = setup.contains(document.activeElement) ? document.activeElement?.getAttribute('aria-label') : null;
      const part = this.output.setupEl(v?.shown?.file ?? null, () => {
        if (v?.shown) this.player.output = this.output.out(v.shown.file);
        this.renderTransport();
      });
      setup.replaceChildren(...(part.childElementCount ? [part] : [])); // empty, the Setup part takes no space
      if (focused) setup.querySelector<HTMLElement>(`[aria-label="${CSS.escape(focused)}"]`)?.focus();
    }
    this.renderKeys();
  }

  /** The keys act only in the file view on a result with notes (onKey, togglePlay), so the hints show only there (ui-conventions §2.6). */
  private renderKeys() {
    this.keys?.hints(this.centre === 'file' && this.playable ? ['play', 'home', 'ab', 'loop'] : []);
  }

  /** The shown result has notes, so the transport has something to play. */
  private get playable(): boolean {
    return !this.startShown && !!this.view?.shown && this.view.notes.length > 0;
  }

  private summaryEl(v: View) {
    const s = v.summary;
    if (!s) return h('div');
    return h('div', { class: 'summary', role: 'region', 'aria-label': 'Summary' },
      h('h2', {}, 'Summary'),
      h('dl', {}, ...s.rows.flatMap(([k, val]) => [h('dt', {}, k), h('dd', { class: 'num', 'aria-label': k }, val)])),
      h('table', { class: 'tracks' },
        h('thead', {}, h('tr', {}, h('th', {}, '#'), h('th', {}, 'Track'), h('th', {}, 'Channels'), h('th', {}, 'Notes'), h('th', {}, h('span', { class: 'sr-only' }, 'Actions')))),
        h('tbody', {}, ...s.tracks.map((t) => h('tr', {},
          h('td', { class: 'num' }, String(t.index + 1)), h('td', {}, t.name || (v.shown && isDrumTrack(v.shown.file.tracks[t.index]) ? h('span', { class: 'dim' }, 'Drums') : '')),
          h('td', { class: 'num' }, t.channels.join(', ') || '–'), h('td', { class: 'num' }, String(t.notes)),
          h('td', {}, t.notes && v.shown
            ? h('button', { class: 'btn small', 'aria-label': `Extract track ${t.index + 1}`, title: 'Keep this track on its own, with the tempo and meter', onclick: () => this.pickOpInView(getOp('extractTrack')!, { track: t.index + 1 }) }, 'Extract')
            : null))))));
  }

  private problemsEl(v: View) {
    const dev = devices.targetProfile;
    const found = v.shown && dev ? deviceFindings(v.shown.file, dev) : [];
    const probs = [...(v.shown ? findProblems(v.shown.file) : []), ...found.filter((p) => p.count > 0)];
    const notes = found.filter((p) => p.count === 0);
    const failed = devices.target && devices.cache.failed.get(devices.target);
    return h('div', { class: 'problems', role: 'region', 'aria-label': 'Problems' },
      h('h2', {}, 'Problems'),
      failed ? h('p', { class: 'lbl err' }, `Target device: ${failed}`) : null,
      this.cur?.skipped.length ? h('section', { 'aria-label': 'Skipped when opening' },
        h('h3', {}, 'Skipped when opening'),
        h('ul', { class: 'skipped' }, ...this.cur.skipped.slice(0, 8).map((x) => h('li', {}, x))),
        this.cur.skipped.length > 8 ? h('p', { class: 'lbl' }, `and ${this.cur.skipped.length - 8} more`) : null) : null,
      probs.length
        ? h('ul', {}, ...probs.map((p) => h('li', {},
            h('div', { class: 'ptext' }, h('strong', {}, p.title), h('span', { class: 'num count' }, ` ${p.count}`), h('p', { class: 'lbl' }, p.detail)),
            p.fix ? h('button', { class: 'btn', 'aria-label': `Fix: ${p.title}`, onclick: () => this.push(p.fix!, `Fix ${p.title[0].toLowerCase()}${p.title.slice(1)}`) }, 'Fix') : null)))
        : h('p', { class: 'lbl' }, dev ? `No problems found, also for the ${dev.id === 'gm' ? 'General MIDI' : dev.model}.` : 'No problems found.'),
      ...notes.map((p) => h('p', { class: 'lbl devnote' }, h('strong', {}, `${p.title}. `), p.detail)));
  }

  /** Kept across renders of the side panel, so typing isn't interrupted and the text survives an Apply. */
  private opFilter = h('input', {
    type: 'search', class: 'opfilter', placeholder: 'Find an operation', 'aria-label': 'Find an operation',
    oninput: () => this.filterOps(),
    onkeydown: (e: Event) => {
      if ((e as KeyboardEvent).key !== 'Escape') return;
      e.preventDefault();
      // The first Esc clears the field, a second one leaves it (ui-conventions §5.4).
      if (this.opFilter.value) {
        this.opFilter.value = '';
        this.filterOps();
      } else this.opFilter.blur();
    },
  }) as HTMLInputElement;
  private opNone = h('p', { class: 'lbl', role: 'status' });

  /** Shows the operations whose name or description holds every word typed, and hides groups left empty. */
  private filterOps() {
    const words = this.opFilter.value.toLowerCase().split(/\s+/).filter(Boolean);
    let shown = 0;
    for (const g of this.shell.right!.querySelectorAll<HTMLElement>('.opgroup')) {
      let inGroup = 0;
      for (const b of g.querySelectorAll<HTMLElement>('button.op')) {
        const text = `${b.textContent} ${b.title}`.toLowerCase();
        b.hidden = !words.every((w) => text.includes(w));
        if (!b.hidden) inGroup++;
      }
      g.hidden = !inGroup;
      shown += inGroup;
    }
    this.opNone.hidden = shown > 0;
    this.opNone.textContent = shown ? '' : `No operation matches “${this.opFilter.value.trim()}”.`;
  }

  /** `/` from anywhere outside a text field. */
  focusOpFilter() {
    if (this.centre !== 'file') return;
    this.shell.reveal('right');
    this.opFilter.focus();
    this.opFilter.select();
  }

  private renderSide() {
    const s = this.shell.right!;
    const has = !!this.view?.shown;
    const lib = h('div', { class: 'oplib' }, ...GROUPS.map(([g, label]) => {
      const ops = OPERATIONS.filter((o) => o.group === g);
      return ops.length
        ? h('div', { class: 'opgroup', role: 'group', 'aria-label': label }, h('h3', {}, label),
            h('div', { class: 'opbtns' }, ...ops.map((o) => h('button', {
              class: 'btn op', 'aria-pressed': String(o === this.op), title: o.description, onclick: () => this.pickOp(o === this.op ? null : o),
            }, o.name))))
        : null;
    }));
    const op = this.op;
    const detail = op
      ? h('section', { class: 'opdetail', 'aria-label': `${op.name} options` },
          h('h3', {}, op.name), h('p', { class: 'lbl' }, op.description),
          optionForm(op.options, this.opValues, (vals) => {
            const redraw = op.id === 'mapToDevice' && (vals.device !== this.opValues.device || vals.from !== this.opValues.from);
            this.opValues = vals;
            if (redraw) this.renderSide();
            else this.renderPreview();
          }),
          op.id === 'mapToDevice' && this.view?.shown ? mappingTable(this.view.shown.file, this.opValues, (text) => { this.opValues = { ...this.opValues, overrides: text }; this.renderSide(); }) : null,
          op.scoped && this.view?.summary ? this.scope.el(this.view.summary.tracks, this.view.bars, this.selectedNotes()) : h('p', { class: 'lbl' }, 'Works on the whole file.'),
          this.el.preview,
          h('button', { class: 'btn primary', disabled: !has, onclick: () => this.apply() }, 'Apply'))
      : h('p', { class: 'lbl' }, 'Pick an operation to see its options and what it would change.');
    s.replaceChildren(this.opFilter, this.opNone, lib, detail, this.historyEl());
    this.filterOps();
    this.renderPreview();
  }

  /** Runs the chosen operation on the current result without keeping it, so the change is visible before Apply. */
  private renderPreview() {
    const op = this.op;
    const v = this.view;
    const p = this.el.preview;
    p.classList.remove('err');
    if (!op || !v?.shown) return void (p.textContent = op ? 'Open a file to preview.' : '');
    try {
      const r = runStep(v.outputs, this.opStep()!, devices.cache);
      const outs = r.outputs.length === v.outputs.length ? '' : r.outputs.length ? ` → ${r.outputs.length} files` : ' → empty result';
      p.textContent = (r.changed ? r.summary : 'Nothing to change') + outs + (r.warnings.length ? ` (${r.warnings.join('; ')})` : '');
    } catch (err) {
      p.textContent = `Can't run: ${(err as Error).message}`;
      p.classList.add('err');
    }
  }

  private historyEl() {
    const c = this.cur;
    const steps = c?.history.steps ?? [];
    const per = this.view?.perStep ?? [];
    return h('section', { class: 'history', 'aria-label': 'History' },
      h('div', { class: 'hhead' }, h('h2', {}, 'History'),
        h('button', { class: 'btn small', disabled: !c?.history.canUndo, 'aria-label': 'Undo step', onclick: () => this.undo() }, 'Undo'),
        h('button', { class: 'btn small', disabled: !c?.history.canRedo, 'aria-label': 'Redo step', onclick: () => this.redo() }, 'Redo')),
      steps.length
        ? h('ol', { 'aria-label': 'Steps' }, ...steps.map((st, i) => {
            const name = stepName(st);
            return h('li', { class: st.off ? 'off' : '' },
              h('label', { class: 'chk' }, h('input', { type: 'checkbox', checked: !st.off, 'aria-label': `Step ${i + 1} ${name} on`, onchange: () => { c!.history.toggle(i); this.changed(); } }), h('span', {}, name)),
              h('span', { class: 'lbl hsum' }, st.off ? 'off' : per[i]?.summary ?? ''),
              h('button', { class: 'x', 'aria-label': `Remove step ${i + 1} ${name}`, title: 'Remove', onclick: () => { c!.history.remove(i); this.changed(); } }, '×'));
          }))
        : h('p', { class: 'lbl' }, c ? 'No steps yet. The original file stays as it is; every step can be switched off or removed.' : ''),
      this.recipes.saveEl(),
    );
  }

  /** Status bar context: the shown file, its notes and tracks (ui-conventions §2.6). */
  private renderStatus() {
    const c = this.cur;
    const v = this.view;
    this.renderKeys();
    if (!c) return this.shell.setContext(['No file']);
    const shown = v?.shown;
    // A result is exported as .mid whatever the original's extension.
    const name = shown && shown.name !== c.name ? `${c.fileName} → ${shown.name}.mid` : c.fileName;
    this.shell.setContext([
      name,
      ...(v?.summary ? [[{ num: String(v.summary.notes) }, ' notes'], [{ num: String(v.summary.tracks.length) }, ' tracks']] as const : []),
    ]);
  }

}
