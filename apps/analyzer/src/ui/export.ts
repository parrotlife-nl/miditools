/**
 * Export (proposal §12): the session as a MIDI file, the event log as midicsv, the analysis bar by bar, the markers
 * and a PNG of the dashboard, each a download; the session or a marker range also goes on the shared shelf
 * (Core spec §4.7). A top-bar popover; every item that has nothing to export yet is disabled and says why.
 */
import { download, writeMidiCsv, writeMidiFile, type ShelfPut } from '@miditools/core';
import { h, putOnShelfButton } from '@miditools/ui';
import type { EngineInput, EngineOptions, Grid, Snapshot } from '../engine';
import { barFigures, barsCsv, barsExport, barsJson } from '../export/bars';
import { exportName, markersExport, markersJson } from '../export/files';
import { dashboardPng } from '../export/png';
import { fileEvent, rangeEvents, sessionModel, timeline, type SessionMidiOptions, type SessionTiming } from '../export/midi';
import { markerLabel, type Marker } from './markers';
import { Popover } from './popover';

/** What the export reads from the app, at the moment of exporting. */
export interface ExportSource {
  events(): EngineInput[];
  /** The session's analysis (live, or the whole-session result once stopped). */
  snapshot(): Snapshot;
  markers(): Marker[];
  /** "Live take" or the opened file's name. */
  name(): string;
  portName(port: string): string;
  options(): EngineOptions;
  /** The dashboard grid the PNG is drawn from. */
  dashboard(): HTMLElement;
  say(text: string, err?: boolean): void;
  /** The session as a project file's text (.mtproj). */
  project(): string;
}

/**
 * Where a marker goes in the file: on its bar line in the grid the file's notes are placed with (the session's
 * final one), so the marker lands on the same bar a sequencer shows; without a grid, at the moment it was dropped.
 */
export function markerTime(m: Marker, grid: Grid | null): number {
  return grid ? grid.originMs + (m.bar - 1) * grid.beatsPerBar * grid.beatMs : m.t;
}

const markerText = (m: Marker) => (m.note ? `${markerLabel(m)}: ${m.note}` : markerLabel(m));

interface Item {
  button: HTMLButtonElement;
  reason: HTMLElement;
}

type ItemId = 'project' | 'midi' | 'csv' | 'barsCsv' | 'barsJson' | 'markers' | 'png' | 'shelf' | 'range';

export class ExportMenu {
  pop = new Popover('export-panel', 'Export', 'Save the take, its event log, the analysis bar by bar, the markers or a picture of the dashboard; or put the take on the shelf', () => this.refresh());
  private items = {} as Record<ItemId, Item>;
  private sig = '';
  private rangeRow: HTMLElement;
  private rangeFrom = h('select', { 'aria-label': 'From marker' }) as HTMLSelectElement;
  private rangeTo = h('select', { 'aria-label': 'To marker' }) as HTMLSelectElement;

  constructor(private src: ExportSource) {
    const list = h('ul', { class: 'export-list' });
    const add = (id: ItemId, button: HTMLButtonElement, ...before: HTMLElement[]) => {
      const reason = h('span', { class: 'export-why', id: `export-why-${id}` });
      button.setAttribute('aria-describedby', reason.id);
      const li = h('li', {}, ...before, button, reason);
      list.append(li);
      this.items[id] = { button, reason };
      return li;
    };
    const item = (id: ItemId, label: string, run: () => void | Promise<void>) => {
      const button = h('button', { class: 'btn small', type: 'button' }, label) as HTMLButtonElement;
      button.addEventListener('click', async () => {
        try {
          await run();
        } catch (e) {
          this.src.say(`Export failed: ${e instanceof Error ? e.message : String(e)}`, true);
        }
      });
      add(id, button);
    };
    // The shelf buttons report in the app's status line, like the downloads, so the panel's rows don't shift.
    const shelf = (label: string, make: () => ShelfPut | null) => {
      const holder = h('span', {});
      const button = putOnShelfButton(holder, make, { label, say: (text, err) => this.src.say(text, err) });
      button.className = 'btn small';
      return button;
    };
    item('project', 'Take as project (.mtproj)', () => this.save(this.src.project(), 'mtproj', 'application/json'));
    item('midi', 'Take as MIDI file', () => this.save(writeMidiFile(this.model()), 'mid', 'audio/midi'));
    item('csv', 'Event log as CSV (midicsv)', () => this.save(writeMidiCsv(this.model()), 'csv', 'text/csv'));
    item('barsCsv', 'Bar by bar as CSV', () => this.bars('csv'));
    item('barsJson', 'Bar by bar as JSON', () => this.bars('json'));
    item('markers', 'Markers as JSON', () => this.save(markersJson(markersExport(this.src.markers(), this.start(), this.src.name())), 'json', 'application/json'));
    item('png', 'Dashboard as PNG', () => this.png());
    add('shelf', shelf('Put take on shelf', () => this.sessionPut()));
    this.rangeRow = add(
      'range',
      shelf('Put marker range on shelf', () => this.rangePut(Number(this.rangeFrom.value), Number(this.rangeTo.value))),
      h('span', { class: 'export-range' }, h('span', { class: 'lbl' }, 'From'), this.rangeFrom, h('span', { class: 'lbl' }, 'to'), this.rangeTo),
    );
    this.rangeRow.hidden = true;
    this.pop.panel.append(h('h2', { class: 'pop-title' }, 'Export'), list);
  }

  /** Called with the app's regular top-bar update: keeps the reasons current while the panel is open. */
  update() {
    if (this.pop.open) this.refresh();
  }

  refresh() {
    const events = this.src.events();
    const list = this.src.markers();
    const markers = list.length;
    const grid = !!this.src.snapshot().grid;
    const sig = `${events.length}:${list.map((m) => `${m.id}@${m.bar}`).join(',')}:${grid}`;
    if (sig === this.sig) return;
    this.sig = sig;
    const nothing = events.some((e) => fileEvent(e.bytes)) ? '' : 'Nothing recorded yet: record, or open a file.';
    const bars = nothing || (grid ? '' : 'No bars yet: the analysis has not found the beat.');
    const why: Record<ItemId, string> = { project: nothing, midi: nothing, csv: nothing, barsCsv: bars, barsJson: bars, markers: markers ? '' : 'No markers yet: press M while it plays.', png: '', shelf: nothing, range: nothing };
    this.rangeRow.hidden = markers < 2;
    this.fillRange(list);
    for (const [id, it] of Object.entries(this.items) as [ItemId, Item][]) {
      it.button.disabled = !!why[id];
      it.reason.textContent = why[id];
      it.reason.hidden = !why[id];
    }
  }

  /** Both selects list every marker; a choice survives a refresh, and a new pair defaults to first and last. */
  private fillRange(list: Marker[]) {
    for (const [sel, fallback] of [[this.rangeFrom, list[0]], [this.rangeTo, list[list.length - 1]]] as const) {
      const keep = sel.value;
      sel.replaceChildren(...list.map((m) => h('option', { value: String(m.id) }, markerLabel(m))));
      sel.value = list.some((m) => String(m.id) === keep) ? keep : String(fallback?.id ?? '');
    }
  }

  /** The session as the Session download's MIDI file, for the shelf. */
  sessionPut(): ShelfPut | null {
    if (!this.src.events().some((e) => fileEvent(e.bytes))) return null;
    return { name: exportName('mid'), source: 'analyzer', data: writeMidiFile(this.model()) };
  }

  /**
   * The bars from one marker's bar line up to the other's, as a MIDI file whose tick 0 is the first of those bar
   * lines. The markers may be picked in either order.
   */
  rangePut(fromId: number, toId: number): ShelfPut {
    const grid = this.src.snapshot().grid;
    const pick = (id: number) => {
      const m = this.src.markers().find((x) => x.id === id);
      if (!m) throw new Error(`Marker ${id} is gone: pick another.`);
      return m;
    };
    const [a, b] = [pick(fromId), pick(toId)].sort((x, y) => markerTime(x, grid) - markerTime(y, grid));
    const start = markerTime(a, grid);
    const end = markerTime(b, grid);
    if (end <= start) throw new Error('Both markers are on the same bar: pick two on different bars.');
    const events = rangeEvents(this.src.events(), start, end);
    if (!events.some((e) => fileEvent(e.bytes))) throw new Error(`Nothing was played between ${markerLabel(a)} and ${markerLabel(b)}.`);
    const title = `${this.src.name()}, ${markerLabel(a)} to ${markerLabel(b)}`;
    const data = writeMidiFile(this.model({ events, start, end, title }));
    return { name: exportName('mid').replace(/\.mid$/, `-markers-${a.id}-${b.id}.mid`), source: 'analyzer', data };
  }

  private async png() {
    const name = exportName('png');
    const { blob, textOnly } = await dashboardPng(this.src.dashboard());
    download(blob, name, 'image/png');
    this.src.say(textOnly.length ? `Saved ${name}; ${textOnly.join(', ')} drawn as text only.` : `Saved ${name}.`);
  }

  private start(): number {
    const ev = this.src.events();
    return ev.length ? ev[0].t : 0;
  }

  private save(data: Uint8Array | string, ext: string, type: string) {
    const name = exportName(ext);
    download(data, name, type);
    this.src.say(`Saved ${name}.`);
  }

  private timing(): SessionTiming {
    const s = this.src.snapshot();
    return { grid: s.grid, meter: s.meter, bpm: s.tempo.bpm };
  }

  /** One file model for both the MIDI file and the midicsv log, so the CSV is exactly the exported file. */
  private model(range?: { events: EngineInput[]; start: number; end: number; title: string }) {
    const timing = this.timing();
    const markers = this.src.markers().map((m) => ({ t: markerTime(m, timing.grid), text: markerText(m) }));
    const opts: SessionMidiOptions = {
      title: range?.title ?? this.src.name(),
      timing,
      portName: (p) => this.src.portName(p),
      markers: range ? markers.filter((m) => m.t >= range.start && m.t < range.end) : markers,
      startMs: range?.start,
    };
    return sessionModel(range?.events ?? this.src.events(), opts);
  }

  /** The bar-by-bar run replays the whole session in a fresh engine: the item says so before the page waits on it. */
  private async bars(kind: 'csv' | 'json') {
    const it = this.items[kind === 'csv' ? 'barsCsv' : 'barsJson'];
    const label = it.button.textContent;
    it.button.disabled = true;
    it.button.textContent = 'Preparing…';
    try {
      // One frame first, so "Preparing…" is drawn before the work holds the page.
      await new Promise((r) => setTimeout(r, 0));
      const events = this.src.events();
      const figures = barFigures(events, this.src.options());
      if (!figures.length) {
        this.src.say('No bars to export: the analysis found no beat in this take.', true);
        return;
      }
      const x = barsExport(figures, timeline(events, this.timing()).t0, this.src.name());
      if (kind === 'csv') this.save(barsCsv(x), 'csv', 'text/csv');
      else this.save(barsJson(x), 'json', 'application/json');
    } finally {
      it.button.textContent = label;
      it.button.disabled = false;
    }
  }
}
