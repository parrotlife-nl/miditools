/**
 * Export (proposal §12): the session as a MIDI file, the event log as midicsv, the analysis bar by bar, the markers
 * and a PNG of the dashboard, each a download; the session or a marker range also goes on the shared shelf
 * (Core spec §4.7). The items fill the shared Export menu; every item that has nothing to export yet is disabled and says why.
 */
import { download, writeMidiCsv, writeMidiFile, type ShelfPut } from '@miditools/core';
import { h, putOnShelfButton, type ExportItem } from '@miditools/ui';
import type { EngineInput, EngineOptions, Grid, Snapshot } from '../engine';
import { barFigures, barsCsv, barsExport, barsJson } from '../export/bars';
import { exportName, markersExport, markersJson } from '../export/files';
import { dashboardPng } from '../export/png';
import { fileEvent, rangeEvents, sessionModel, timeline, type SessionMidiOptions, type SessionTiming } from '../export/midi';
import { markerLabel, type Marker } from './markers';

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

/**
 * Export's items (§3.5) and the marker-range options. `items()` is asked on every opening of the shared Export menu,
 * so each disabled item's reason follows the take; the range needs two markers picked, so its item ends with `…` and
 * opens its options in the right panel (`range`).
 */
export class Exports {
  /** The marker-range options: From and To, the shelf button and Back. The app shows it in the right panel. */
  readonly range: HTMLElement;
  /** Back, or Esc while the options show: the app puts the card library back. */
  onRangeClose: () => void = () => {};
  /** `Put marker range on shelf…` was picked: the app shows `range`. */
  onRangeOpen: () => void = () => {};
  private rangeFrom = h('select', { 'aria-label': 'From marker' }) as HTMLSelectElement;
  private rangeTo = h('select', { 'aria-label': 'To marker' }) as HTMLSelectElement;

  constructor(private src: ExportSource) {
    const row = h('div', { class: 'btnrow' });
    // The shelf button reports in the app's status line, like the downloads.
    putOnShelfButton(row, () => this.rangePut(Number(this.rangeFrom.value), Number(this.rangeTo.value)), { say: (text, err) => this.src.say(text, err) }).className = 'btn primary';
    const back = h('button', { class: 'btn', type: 'button' }, 'Back');
    back.addEventListener('click', () => this.onRangeClose());
    row.append(back);
    this.range = h('section', { class: 'export-range', 'aria-label': 'Marker range', hidden: true },
      h('div', { class: 'export-range-pick' }, h('span', { class: 'lbl' }, 'From'), this.rangeFrom, h('span', { class: 'lbl' }, 'to'), this.rangeTo),
      row,
    );
  }

  /** What the items' state depends on: the menu is rebuilt only when it changes. */
  sig(): string {
    return `${this.src.events().length}:${this.src.markers().map((m) => m.id).join(',')}:${!!this.src.snapshot().grid}`;
  }

  /** Files first, then the shelf items; an item with nothing to export yet is disabled and says why. */
  items(): ExportItem[] {
    const events = this.src.events();
    const markers = this.src.markers().length;
    const grid = !!this.src.snapshot().grid;
    const nothing = events.some((e) => fileEvent(e.bytes)) ? null : 'Nothing recorded yet: record, or open a file.';
    const bars = nothing ?? (grid ? null : 'No bars yet: the analysis has not found the beat.');
    const items: ExportItem[] = [
      { label: 'Take as project (.mtproj)', why: nothing, run: this.guard(() => this.save(this.src.project(), 'mtproj', 'application/json')) },
      { label: 'Take as MIDI file', why: nothing, run: this.guard(() => this.save(writeMidiFile(this.model()), 'mid', 'audio/midi')) },
      { label: 'Event log as CSV (midicsv)', why: nothing, run: this.guard(() => this.save(writeMidiCsv(this.model()), 'csv', 'text/csv')) },
      { label: 'Bar by bar as CSV', why: bars, run: this.guard(() => this.bars('csv')) },
      { label: 'Bar by bar as JSON', why: bars, run: this.guard(() => this.bars('json')) },
      {
        label: 'Markers as JSON',
        why: markers ? null : 'No markers yet: press M while it plays.',
        run: this.guard(() => this.save(markersJson(markersExport(this.src.markers(), this.start(), this.src.name())), 'json', 'application/json')),
      },
      { label: 'Dashboard as PNG', run: this.guard(() => this.png()) },
      { label: 'Put take on shelf', why: nothing, put: () => this.sessionPut() },
    ];
    // Nothing goes on the shelf from the menu itself: the options in the right panel have the shelf button.
    if (markers >= 2)
      items.push({
        label: 'Put marker range on shelf…',
        why: nothing,
        put: () => {
          this.openRange();
          return null;
        },
      });
    return items;
  }

  /** Fills From and To with every marker and shows the options; a choice survives, a new pair is first and last. */
  openRange() {
    const list = this.src.markers();
    for (const [sel, fallback] of [[this.rangeFrom, list[0]], [this.rangeTo, list[list.length - 1]]] as const) {
      const keep = sel.value;
      sel.replaceChildren(...list.map((m) => h('option', { value: String(m.id) }, markerLabel(m))));
      sel.value = list.some((m) => String(m.id) === keep) ? keep : String(fallback?.id ?? '');
    }
    this.onRangeOpen();
    this.rangeFrom.focus();
  }

  /** A failed export says so in the status line, in the Analyzer's words. */
  private guard(run: () => void | Promise<void>): () => Promise<void> {
    return async () => {
      try {
        await run();
      } catch (e) {
        this.src.say(`Export failed: ${e instanceof Error ? e.message : String(e)}`, true);
      }
    };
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

  /** The bar-by-bar run replays the whole session in a fresh engine: the status line says so before the page waits on it. */
  private async bars(kind: 'csv' | 'json') {
    this.src.say('Preparing the bar-by-bar export…');
    // One frame first, so the line is drawn before the work holds the page.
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
  }
}
