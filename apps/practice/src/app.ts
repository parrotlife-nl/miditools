/**
 * The Practice page (proposal §5): top bar, overview strip, part bar, falling notes and the take panel, wired to
 * one MidiHub, one scheduler and one clock. The page clock is performance.now(); ?simspeed=N runs it faster for
 * end-to-end tests with the simulated player (hardware timestamps are real time, so that is for simulated ports only).
 */
import {
  MidiHub,
  SimulatedPlayer,
  Synth,
  createPlayer,
  createScheduler,
  pageClock,
  createReceiver,
  currentSetup,
  performanceClock,
  type MidiInputPort,
  type MidiOutputPort,
  type PlayerEvent,
  type Strictness,
  type TimerClock,
} from '@miditools/core';
import { h, noteName, select } from '@miditools/ui';
import { takeEvents } from './files';
import type { PlayedNote, Subdivision, TakeResult } from './judge';
import { demoTake } from './sim/demotake';
import { ROLES, defaultRoles, drumLanes, partNotes, playsDrums, readSong, type Role, type Song } from './song';
import { BrowserSound, MidiSound, type Sound } from './sound/sound';
import { EXPLAIN, barShades, takeReport } from './take/report';
import { Transport, type TakeEnd, type ViewNote } from './transport';
import { draw, readPalette, type Palette } from './view/falling';
import { fitRange, keyboard, lanes, type Column } from './view/geometry';

type Mode = 'notes' | 'timing';
const BROWSER = 'browser';
/** Against the grid without a file: 120 BPM (§11.1's default tempo). */
const GRID_BPM = 120;
/** Keyboard shown against the grid, where any key or pad may be played: C2 to C7. */
const GRID_RANGE: [number, number] = [36, 96];
const GRADE_NAMES = { on: 'On', close: 'Close', off: 'Off', missed: 'Missed' } as const;
const ROLE_LABELS: Record<Role, string> = { play: 'Play', backing: 'Backing', mute: 'Mute' };

export interface PracticeTestHook {
  /** The take the simulated player plays (a `.take.mid`'s bytes), instead of the demo take; null for the demo. */
  setTake(bytes: number[] | null): void;
  /** The last judged take's summary, or null. */
  summary(): TakeResult['summary'] | null;
  running(): boolean;
  /** Offer a simulated MIDI output ("Receiver (simulated)"), as if a device were plugged in. */
  addOutput(): void;
  /** Unplug the simulated player, as a cable pulled mid-take. */
  unplugPlayer(): void;
}

export class App {
  readonly clock: TimerClock;
  readonly hub = new MidiHub();
  readonly player: SimulatedPlayer;
  readonly transport;
  private synth: Synth | null = null;
  private song: Song | null = null;
  private roles: Record<string, Role> = {};
  private mode: Mode = 'notes';
  private subdivision: Subdivision = '16th';
  private strictness: Strictness = 'normal';
  private countIn = 1;
  private metronome = true;
  private sendClock = false;
  private inputId = '';
  private inputChosen = false;
  private outputId = BROWSER;
  private lookAheadS = 3;
  private latencyMs: number | null = null;
  private floorMs = 0;
  private testTake: PlayerEvent[] | null = null;
  private last: { result: TakeResult; played: PlayedNote[]; partialUntil: number | null } | null = null;
  private problem: { kind: 'unplugged'; name: string } | { kind: 'file'; text: string } | null = null;
  private columns: Column[] = [];
  private columnsWidth = 0;
  private laneNames = new Map<number, string>();
  private viewNotes: ViewNote[] = [];
  private palette: Palette | null = null;
  private frameId: number | null = null;
  private els!: {
    app: HTMLElement;
    top: HTMLElement;
    notice: HTMLElement;
    strip: HTMLElement;
    part: HTMLElement;
    main: HTMLElement;
    canvas: HTMLCanvasElement;
    state: HTMLElement;
    take: HTMLElement;
    file: HTMLInputElement;
  };

  constructor() {
    this.clock = pageClock(location.search);
    this.player = createPlayer({ clock: this.clock });
    this.hub.add(this.player);
    this.transport = new Transport(createScheduler(this.clock), this.clock);
    this.transport.onEnd = (e) => this.ended(e);
    this.transport.onInput = () => this.paint();
  }

  get testHook(): PracticeTestHook {
    return {
      setTake: (bytes) => (this.testTake = bytes ? takeEvents(Uint8Array.from(bytes)) : null),
      summary: () => this.last?.result.summary ?? null,
      running: () => this.transport.running,
      addOutput: () => this.hub.add(createReceiver({ clock: this.clock }).output),
      unplugPlayer: () => {
        this.player.state = 'disconnected';
        this.hub.remove(this.player);
      },
    };
  }

  async init(root: HTMLElement) {
    const file = h('input', { type: 'file', id: 'file', accept: '.mid,.midi,audio/midi', class: 'sr-only', tabindex: -1 });
    file.addEventListener('change', () => {
      const f = file.files?.[0];
      if (f) void this.openFile(f);
      file.value = '';
    });
    const canvas = h('canvas', { id: 'falling', 'aria-label': 'Falling notes', role: 'img' });
    this.els = {
      app: h('div', { id: 'app' }),
      top: h('header', { class: 'top' }),
      notice: h('div', { id: 'notice', role: 'status' }),
      strip: h('div', { id: 'overview', 'aria-label': 'Overview' }),
      part: h('section', { id: 'partbar', 'aria-label': 'Part' }),
      main: h('main', { id: 'main' }),
      canvas,
      state: h('div', { id: 'view-state' }),
      take: h('aside', { id: 'take', 'aria-label': 'Take', hidden: true }),
      file,
    };
    const e = this.els;
    e.main.append(canvas, e.state);
    e.app.append(e.top, e.notice, e.strip, e.part, e.main, e.take, file);
    root.append(e.app);

    this.hub.onStatusChange(() => this.render());
    this.hub.onStateChange((port) => {
      if (port.id === this.inputId && port.state === 'disconnected' && this.transport.running) {
        this.problem = { kind: 'unplugged', name: port.name };
        this.transport.abort('unplugged');
      }
      this.render();
    });
    document.addEventListener('keydown', (ev) => this.onKey(ev));
    e.app.addEventListener('dragover', (ev) => {
      if (ev.dataTransfer?.types.includes('Files')) ev.preventDefault();
    });
    e.app.addEventListener('drop', (ev) => {
      const f = ev.dataTransfer?.files[0];
      if (!f) return;
      ev.preventDefault();
      void this.openFile(f);
    });
    new ResizeObserver(() => this.paint()).observe(e.main);

    this.render();
    void this.hub.requestIfGranted();
    try {
      const setup = await currentSetup();
      this.latencyMs = setup?.audioLatencyMs ?? null;
      this.floorMs = setup?.floor?.inputMs ?? 0;
    } catch {
      // No stored setup to read: not calibrated.
    }
    this.render();
  }

  // ------------------------------------------------------------------ files and the part

  async openFile(f: File) {
    if (this.transport.running) this.transport.abort('restart');
    try {
      this.song = readSong(new Uint8Array(await f.arrayBuffer()), f.name);
      this.roles = defaultRoles(this.song.rows);
      this.problem = null;
    } catch (err) {
      this.problem = { kind: 'file', text: `Could not open ${f.name}: ${err instanceof Error ? err.message : String(err)}` };
    }
    this.last = null;
    this.partChanged();
  }

  private setRole(id: string, role: Role) {
    this.roles = { ...this.roles, [id]: role };
    this.last = null;
    this.partChanged();
  }

  private get drums() {
    return !!this.song && playsDrums(this.song.rows, this.roles);
  }

  private get grid() {
    return !this.song && this.mode === 'timing';
  }

  private partChanged() {
    const song = this.song;
    this.laneNames.clear();
    if (!song) {
      this.viewNotes = [];
      this.columns = keyboard(...GRID_RANGE, this.width());
    } else {
      const expected = partNotes(song, this.roles);
      const ids = new Map(expected.map((n) => [`${n.t}|${n.key}`, n.id]));
      const seen = new Set<number>();
      const playRows = song.rows.filter((r) => this.roles[r.id] === 'play').map((r) => r.id);
      this.viewNotes = song.notes
        .filter((n) => this.roles[n.row] === 'play')
        .map((n) => {
          const id = ids.get(`${n.t}|${n.key}`) ?? null;
          const first = id !== null && !seen.has(id);
          if (first) seen.add(id);
          return { id: first ? id : null, t: n.t, end: n.end, key: n.key, track: playRows.indexOf(n.row) };
        });
      this.layoutColumns();
    }
    this.transport.showPart(this.viewNotes);
    this.render();
  }

  private layoutColumns() {
    const keys = this.viewNotes.map((n) => n.key);
    if (this.song && this.drums) {
      const ls = drumLanes(keys);
      for (const l of ls) this.laneNames.set(l.key, l.name);
      this.columns = lanes(
        ls.map((l) => l.key),
        this.width(),
      );
    } else this.columns = this.song ? keyboard(...fitRange(keys), this.width()) : keyboard(...GRID_RANGE, this.width());
  }

  private width() {
    this.columnsWidth = this.els?.main.clientWidth || 800;
    return this.columnsWidth;
  }

  // ------------------------------------------------------------------ transport

  private canPlay(): boolean {
    if (this.grid) return true;
    return !!this.song && this.viewNotes.length > 0;
  }

  private sound(): Sound | null {
    if (this.outputId === BROWSER) {
      // Browser sound is mapped from real time; an accelerated test clock has no audio to map onto.
      if (this.clock !== performanceClock) return null;
      this.synth ??= new Synth();
      void this.synth.resume();
      return new BrowserSound(this.synth);
    }
    const out = this.hub.output(this.outputId);
    return out ? new MidiSound(this.transport.scheduler, out) : null;
  }

  play() {
    if (!this.canPlay()) return;
    const input = this.hub.input(this.inputId);
    const song = this.song;
    const expected = song ? partNotes(song, this.roles) : [];
    const grid = this.grid ? { subdivision: this.subdivision, bpm: GRID_BPM } : null;
    let playerEvents: PlayerEvent[] | null = null;
    if (input === this.player) playerEvents = this.testTake ?? (grid ? gridDemo(GRID_BPM, this.subdivision) : demoTake(expected, this.drums));
    const out: MidiOutputPort | null = this.outputId !== BROWSER ? this.hub.output(this.outputId) : null;
    this.problem = this.problem?.kind === 'file' ? this.problem : null;
    this.last = null;
    this.transport.start(
      {
        song,
        roles: this.roles,
        expected,
        grid,
        strictness: this.strictness,
        countInBars: this.countIn,
        metronome: this.metronome,
        latencyMs: this.audioLatencyMs,
        // The simulated player's timestamps are exact.
        precisionFloorMs: input === this.player ? 0 : this.floorMs,
        input,
        sound: this.sound(),
        clockOutput: this.sendClock ? out : null,
        player: playerEvents ? { port: this.player, events: playerEvents } : null,
      },
      this.viewNotes,
    );
    this.render();
    this.loop();
  }

  stop() {
    this.transport.stop();
  }

  private ended(e: TakeEnd) {
    if (e.kind === 'judged') this.last = { result: e.result, played: e.played, partialUntil: e.until };
    this.render();
  }

  private onKey(e: KeyboardEvent) {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const t = e.target as HTMLElement | null;
    // Space and Enter keep their own meaning on controls (they press the focused button, tick the box), as in Timing.
    if (t?.closest?.('input, select, textarea, button, summary, a, label, [contenteditable]')) return;
    if (e.code === 'Space') {
      e.preventDefault();
      if (this.transport.running) this.stop();
      else this.play();
    } else if (e.key === 'Enter') {
      // Restart the take: the running one is dropped, not judged.
      e.preventDefault();
      if (this.transport.running) this.transport.abort('restart');
      this.play();
    }
  }

  // ------------------------------------------------------------------ drawing

  private loop() {
    if (this.frameId !== null) return;
    const tick = () => {
      this.frameId = null;
      this.paint();
      if (this.transport.running) this.frameId = requestAnimationFrame(tick);
    };
    this.frameId = requestAnimationFrame(tick);
  }

  private paint() {
    const c = this.els?.canvas;
    if (!c) return;
    const w = this.els.main.clientWidth;
    const hgt = this.els.main.clientHeight;
    if (!w || !hgt) return;
    const dpr = window.devicePixelRatio || 1;
    if (c.width !== Math.round(w * dpr) || c.height !== Math.round(hgt * dpr)) {
      c.width = Math.round(w * dpr);
      c.height = Math.round(hgt * dpr);
      c.style.width = `${w}px`;
      c.style.height = `${hgt}px`;
    }
    if (this.columnsWidth !== w) this.layoutColumns();
    const ctx = c.getContext('2d');
    if (!ctx) return;
    this.palette ??= readPalette(this.els.app);
    const look = this.lookAheadS * 1000;
    const now = this.transport.running ? this.clock.now() - this.transport.origin : -look * 0.1;
    const frame = this.transport.frame(now, now - 2000, now + look);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    draw(ctx, w, hgt, frame, { columns: this.columns, lookAheadMs: look, drums: !!this.song && this.drums, laneNames: this.laneNames, palette: this.palette });
  }

  // ------------------------------------------------------------------ rendering

  render() {
    if (!this.els) return;
    // Controls are rebuilt: keep keyboard focus on the same control (Core spec §7).
    const focused = document.activeElement instanceof HTMLElement && document.activeElement.id ? document.activeElement.id : null;
    this.renderTop();
    this.renderNotice();
    this.renderStrip();
    this.renderPart();
    this.renderState();
    this.renderTake();
    if (focused && document.activeElement?.id !== focused) document.getElementById(focused)?.focus();
    this.paint();
  }

  private inputs(): MidiInputPort[] {
    return this.hub.inputs().filter((p) => p.state === 'connected');
  }

  private renderTop() {
    const running = this.transport.running;
    const hw = this.inputs().filter((p) => p.kind !== 'simulated');
    if (!this.inputChosen || !this.hub.input(this.inputId)) this.inputId = (hw[0] ?? this.player).id;
    const outputs = this.hub.outputs().filter((p) => p.state === 'connected');
    if (this.outputId !== BROWSER && !this.hub.output(this.outputId)) this.outputId = BROWSER;
    const status = this.hub.status;
    const field = (label: string, id: string, control: HTMLElement) => h('div', { class: 'field' }, h('label', { for: id }, label), control);
    const inputSel = select(
      this.inputs().map((p) => [p.id, p.name]),
      this.inputId,
      (v) => {
        this.inputId = v;
        this.inputChosen = true;
        if (this.problem?.kind === 'unplugged') this.problem = null;
        this.render();
      },
      { id: 'input', disabled: running },
    );
    const outputSel = select(
      [[BROWSER, 'Browser sound'], ...outputs.map((p): [string, string] => [p.id, p.name])],
      this.outputId,
      (v) => {
        this.outputId = v;
        if (v === BROWSER) this.sendClock = false;
        this.render();
      },
      { id: 'output', disabled: running },
    );
    const connect =
      status === 'idle' || status === 'denied' ? h('button', { class: 'btn', type: 'button', id: 'connect', onclick: () => void this.hub.request() }, 'Use MIDI devices') : null;
    // The audio delay matters only when click and backing come through the browser's sound (§9.6).
    const calibrated =
      this.outputId !== BROWSER
        ? null
        : this.latencyMs === null
        ? h('span', { class: 'badge warn', id: 'calibration', title: 'No latency calibration for this setup yet: offsets include the delay of your audio output.' }, 'Not calibrated')
        : h('span', { class: 'badge', id: 'calibration' }, `calibrated: ${Math.round(this.latencyMs)} ms`);
    const play = h(
      'button',
      { class: 'btn big primary', type: 'button', id: 'play', disabled: !running && !this.canPlay(), 'aria-keyshortcuts': 'Space', onclick: () => (running ? this.stop() : this.play()) },
      running ? 'Stop' : 'Play',
    );
    this.els.top.replaceChildren(...nodes(
      h('a', { class: 'brand', href: '/' }, 'Miditools'),
      h('h1', { class: 'tool' }, 'Practice'),
      h('span', { class: 'sep' }),
      play,
      h('span', { class: 'sep' }),
      field('Input', 'input', inputSel),
      connect,
      field('Output', 'output', outputSel),
      h(
        'label',
        { class: 'check', title: 'Send MIDI clock and Start/Stop on the output, so a drum machine or sequencer follows' },
        h('input', { type: 'checkbox', id: 'send-clock', checked: this.sendClock, disabled: running || this.outputId === BROWSER, onchange: (ev: Event) => (this.sendClock = (ev.target as HTMLInputElement).checked) }),
        'Clock',
      ),
      h('span', { class: 'sep' }),
      field(
        'Mode',
        'mode',
        select(
          [
            ['notes', 'Notes + timing'],
            ['timing', 'Timing'],
          ],
          this.mode,
          (v) => {
            this.mode = v as Mode;
            this.last = null;
            this.partChanged();
          },
          { id: 'mode', disabled: running },
        ),
      ),
      this.grid
        ? field(
            'Grid',
            'subdivision',
            select(
              [
                ['8th', '8ths'],
                ['16th', '16ths'],
                ['triplet', 'Triplets'],
              ],
              this.subdivision,
              (v) => (this.subdivision = v as Subdivision),
              { id: 'subdivision', disabled: running },
            ),
          )
        : null,
      field(
        'Strictness',
        'strictness',
        select(
          [
            ['relaxed', 'Relaxed'],
            ['normal', 'Normal'],
            ['strict', 'Strict'],
          ],
          this.strictness,
          (v) => this.setStrictness(v as Strictness),
          { id: 'strictness', disabled: running },
        ),
      ),
      h(
        'label',
        { class: 'check' },
        h('input', { type: 'checkbox', id: 'metronome', checked: this.metronome, disabled: running, onchange: (ev: Event) => (this.metronome = (ev.target as HTMLInputElement).checked) }),
        'Metronome',
      ),
      field(
        'Count-in',
        'count-in',
        select(
          [
            ['0', 'None'],
            ['1', '1 bar'],
            ['2', '2 bars'],
          ],
          String(this.countIn),
          (v) => (this.countIn = Number(v)),
          { id: 'count-in', disabled: running },
        ),
      ),
      h('span', { class: 'sep' }),
      h(
        'button',
        { class: 'btn', type: 'button', id: 'open-file', disabled: running, onclick: () => this.els.file.click() },
        'Open file…',
      ),
      h('span', { class: 'spacer' }),
      calibrated,
    ));
  }

  /** Audio output latency to subtract: only with the browser's sound; MIDI gear plays what it receives (§9.6). */
  private get audioLatencyMs(): number {
    return this.outputId === BROWSER ? (this.latencyMs ?? 0) : 0;
  }

  private setStrictness(s: Strictness) {
    this.strictness = s;
    if (this.last) {
      const r = this.transport.rejudge(s, this.last.played, this.last.partialUntil);
      if (r) this.last = { ...this.last, result: r };
    }
    this.render();
  }

  private renderNotice() {
    const lines: HTMLElement[] = [];
    const status = this.hub.status;
    const hw = this.inputs().filter((p) => p.kind !== 'simulated');
    if (this.problem?.kind === 'unplugged')
      lines.push(
        notice(
          `${this.problem.name} was unplugged during the take`,
          'The take was stopped and not judged. Plug it back in and press Enter to play the take again, or choose another input.',
          true,
        ),
      );
    if (this.problem?.kind === 'file') lines.push(notice('This file cannot be played', this.problem.text, true));
    if (status === 'unsupported')
      lines.push(notice('Web MIDI is not available in this browser', 'Safari and iOS have no Web MIDI: open Practice in Chrome, Edge or Firefox to play from your own keyboard or pads. The simulated player works here.'));
    else if (status === 'denied')
      lines.push(
        notice(
          'MIDI permission was denied',
          'Allow MIDI devices for this site (the icon left of the address bar), then press Use MIDI devices again. Firefox asks for its site-permission add-on first.',
          true,
        ),
      );
    else if (status === 'idle') lines.push(notice('No MIDI device connected yet', 'Press Use MIDI devices to play from your own keyboard or pads. The simulated player works without one.'));
    else if (status === 'ready' && !hw.length)
      lines.push(notice('No MIDI devices found', 'Check the USB cable and that the device is switched on; the list updates by itself. The simulated player works without hardware.'));
    this.els.notice.replaceChildren(...lines);
    this.els.notice.hidden = !lines.length;
  }

  private renderStrip() {
    const song = this.song;
    if (!song) {
      this.els.strip.replaceChildren();
      this.els.strip.hidden = true;
      return;
    }
    this.els.strip.hidden = false;
    const count = Math.max(1, song.barStarts.filter((t) => t < song.durationMs).length);
    const shades = this.last && !this.grid ? barShades(this.last.result, count) : null;
    this.els.strip.replaceChildren(
      ...Array.from({ length: count }, (_, i) => {
        const s = shades?.[i];
        const el = h(
          'div',
          { class: 'ov-bar', title: s?.label ?? `Bar ${i + 1}`, 'aria-label': s?.label ?? `Bar ${i + 1}`, role: 'img', 'data-missed': s?.missed ? 'yes' : undefined },
          i % 4 === 0 ? h('span', { class: 'ov-num' }, String(i + 1)) : null,
        );
        if (s && s.score !== null) el.style.setProperty('--q', String(Math.round(s.score)));
        if (s && s.score !== null) el.classList.add('judged');
        return el;
      }),
    );
  }

  private renderPart() {
    const song = this.song;
    if (!song) {
      this.els.part.replaceChildren(
        h('span', { class: 'dim' }, this.grid ? 'Against the grid: play anything; every note is judged against the nearest grid line at 120 BPM.' : 'Open a MIDI file (type 0 or 1), or drop it on this page.'),
      );
      return;
    }
    const running = this.transport.running;
    const rows = song.rows.map((r) =>
      h(
        'div',
        { class: 'prow', role: 'radiogroup', 'aria-label': r.name, 'data-row': r.id },
        h('span', { class: 'pname' }, r.name),
        h('span', { class: 'dim small num' }, r.drums ? `drums · ${r.notes} notes` : `ch ${r.channel + 1} · ${r.notes} notes`),
        ...ROLES.map((role) =>
          h(
            'label',
            { class: 'seg' },
            h('input', { type: 'radio', id: `role-${r.id}-${role}`, name: `role-${r.id}`, value: role, checked: this.roles[r.id] === role, disabled: running, onchange: () => this.setRole(r.id, role) }),
            ROLE_LABELS[role],
          ),
        ),
      ),
    );
    const bpm = Math.round(song.tempo[0].bpm * 10) / 10;
    this.els.part.replaceChildren(
      h('div', { class: 'pfile' }, h('span', { class: 'ptitle' }, song.name), h('span', { class: 'dim small num' }, song.hasTempo ? `${bpm} BPM` : 'No tempo in the file: plays at 120 BPM')),
      ...rows,
    );
  }

  private renderState() {
    let msg: [string, string] | null = null;
    if (this.song && !this.viewNotes.length)
      msg = ['No notes to play on the chosen track', 'Set a track with notes to Play in the part bar. Tracks set to Backing play along; muted ones stay silent.'];
    else if (!this.song && !this.grid) msg = ['Open a part to practise', 'Open a MIDI file, or drop one here. Or choose the Timing mode to play against the grid.'];
    this.els.state.replaceChildren(...(msg ? [h('h2', {}, msg[0]), h('p', { class: 'dim' }, msg[1])] : []));
    this.els.state.hidden = !msg;
    const look = h('input', { type: 'range', id: 'look-ahead', min: 1, max: 8, step: 0.5, value: this.lookAheadS });
    look.addEventListener('input', () => {
      this.lookAheadS = Number(look.value);
      out.textContent = `${this.lookAheadS} s`;
      this.paint();
    });
    const out = h('span', { class: 'num small' }, `${this.lookAheadS} s`);
    this.els.main.querySelector('.look')?.remove();
    this.els.main.querySelector('.legend')?.remove();
    this.els.main.append(
      h('div', { class: 'look' }, h('label', { for: 'look-ahead', class: 'small dim' }, 'Look-ahead'), look, out),
      h(
        'div',
        { class: 'legend small', 'aria-label': 'Grades' },
        ...(['on', 'close', 'off', 'missed'] as const).map((g) => h('span', { class: 'lg-item' }, h('span', { class: `lg lg-${g}`, 'aria-hidden': 'true' }), GRADE_NAMES[g])),
      ),
    );
  }

  private renderTake() {
    const last = this.last;
    const el = this.els.take;
    if (!last || this.transport.running) {
      el.hidden = true;
      el.replaceChildren();
      this.els.app.classList.remove('with-take');
      return;
    }
    const song = this.song;
    const gm = drumLanes(last.result.notes.map((n) => Number(n.expected.key)));
    const names = new Map(gm.map((l) => [l.key, l.name]));
    const trackName = (t: number) => song?.rows.find((r) => r.track === t && this.roles[r.id] === 'play')?.name ?? `Track ${t + 1}`;
    const drums = this.drums;
    const rep = takeReport(last.result, {
      drums,
      nameOf: (k) => (drums ? (names.get(Number(k)) ?? String(k)) : noteName(Number(k))),
      trackName,
      precisionFloorMs: this.transport.setup?.precisionFloorMs ?? 0,
    });
    const s = last.result.summary;
    el.hidden = false;
    this.els.app.classList.add('with-take');
    el.replaceChildren(...nodes(
      h('h2', {}, last.partialUntil !== null ? 'Take (stopped early)' : 'Take'),
      h('div', { class: 'score' }, h('span', { class: 'readout num', id: 'take-score' }, rep.score), h('span', { class: 'dim' }, 'Score')),
      h('p', { class: 'small dim', id: 'take-score-why' }, EXPLAIN.score),
      h('p', { class: 'small dim' }, `${s.grades.on} On · ${s.grades.close} Close · ${s.grades.off} Off · ${s.grades.missed} missed · ${s.extras} extra`),
      h(
        'dl',
        { class: 'kv' },
        h('dt', {}, 'Notes'),
        h('dd', {}, h('span', { class: 'num', id: 'take-notes' }, rep.notes), h('div', { class: 'small dim', id: 'take-notes-why' }, EXPLAIN.notes)),
        h('dt', {}, 'Timing'),
        h('dd', {}, h('strong', { id: 'take-verdict', 'data-verdict': rep.verdict.word ?? '' }, rep.verdict.label), h('div', { class: 'small dim', id: 'take-explanation' }, rep.verdict.explanation)),
        h('dt', {}, 'Push/pull'),
        h('dd', {}, h('span', { class: 'num', id: 'take-pushpull' }, rep.pushPull), h('div', { class: 'small dim', id: 'take-pushpull-why' }, EXPLAIN.pushPull)),
      ),
      rep.verdict.reason ? h('p', { class: 'small dim' }, rep.verdict.reason) : null,
      h('h3', {}, 'Worst bars'),
      rep.worst.length ? h('ul', { class: 'worst', id: 'take-worst' }, ...rep.worst.map((w) => h('li', {}, w))) : h('p', { class: 'dim', id: 'take-worst' }, 'Every bar scored 100.'),
      rep.groups.length
        ? h(
            'table',
            { class: 'data' },
            h('caption', {}, rep.groupBy === 'voice' ? 'Per voice' : 'Per track'),
            h('thead', {}, h('tr', {}, ...[rep.groupBy === 'voice' ? 'Voice' : 'Track', 'Notes', 'Timing', 'Spread', 'Push/pull'].map((c) => h('th', { scope: 'col' }, c)))),
            h('tbody', {}, ...rep.groups.map((g) => h('tr', {}, h('th', { scope: 'row' }, g.name), h('td', { class: 'num' }, String(g.notes)), h('td', {}, g.tightness), h('td', { class: 'num' }, g.spread), h('td', { class: 'num' }, g.pushPull)))),
          )
        : null,
    ));
  }
}

const nodes = (...xs: (Node | null)[]): Node[] => xs.filter((x): x is Node => x !== null);

function notice(title: string, text: string, warn = false): HTMLElement {
  return h('div', { class: warn ? 'note warn' : 'note' }, h('strong', {}, title), ' ', h('span', { class: 'dim' }, text));
}

/** The simulated player against the grid: 4 bars on middle C in the chosen subdivision, slightly behind. */
function gridDemo(bpm: number, sub: Subdivision): PlayerEvent[] {
  const step = (60000 / bpm) * (sub === '8th' ? 0.5 : sub === '16th' ? 0.25 : 1 / 3);
  const n = Math.round((4 * 4 * 60000) / bpm / step);
  return demoTake(
    Array.from({ length: n }, (_, i) => ({ id: i, t: i * step, key: 60, bar: 1 })),
    false,
  );
}
