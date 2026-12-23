/**
 * Timing: the page, in the shared app shell. MIDI chip with the setup in its popover, tool bar (ports, export), test
 * list, run panel and report card (Timing §5), and the precision floor in the status bar; the centre also shows the
 * run list with storage, and compare. Runners do the measuring (src/runners); this file wires ports, settings, storage
 * and files to them and draws the states.
 */
import {
  browserName,
  download,
  listSetups,
  measureTimestampResolution,
  MidiHub,
  newSetup,
  onSetupChange,
  performanceClock,
  safeName,
  saveSetup,
  setCurrentSetup,
  SetupError,
  updateSetup,
  zipFiles,
  AcceleratedClock,
  createScheduler,
  simSpeed,
  type MidiInputPort,
  type MidiOutputPort,
  type Scheduler,
  type Setup,
  type SetupFloor,
  type TimerClock,
} from '@miditools/core';
import {
  acceptDrop,
  exportMenu,
  h,
  midiChip,
  mountAppShell,
  mountStorageView,
  openMenu,
  registerKeys,
  select,
  stateCard,
  type AppShell,
  type DropTarget,
  type ExportItem,
  type ExportMenu,
  type Keys,
  type MidiChip,
  type OpenMenu,
  type StateCard,
  type StorageView,
} from '@miditools/ui';
import { plannedDuration, RUNNERS } from './runners/index';
import type { Progress, RunHandle } from './runners/api';
import { createSimulatedRig, SIMULATED_PORT_NAMES, type SimulatedRig } from './sim/rig';
import { comparisonFile, csvColumns, MTRUN_EXT, parseMtrun, runFile, samplesCsv } from './files';
import * as store from './store/index';
import type { RunSummary } from './store/index';
import type { Length, Run, RunPorts, TestId, TestSettings } from './types';
import { Chart } from './ui/chart';
import { clockTime, count, durationText, floorBadge, floorText, ms, testInfo, TESTS, VERDICT_WORDS } from './ui/format';
import { canCompare, compareView, LETTERS, runLabels } from './ui/compare';
import { reportCard } from './ui/report';
import { compareProblem, runsView, type RunEntry } from './ui/runs';
import { DEVICE_HINTS, DEVICE_HINTS_NOTE, HIDDEN_STATE, PORT_STATES, RUN_STATES, type PortProblem, type StateMessage } from './ui/states';
import { wiringDiagram } from './ui/wiring';
import { DeviceHints, type DeviceHint } from './hints';
import { workerAnalyser } from './analysis/analyser';
import { importedSetup, runChange, timingEdits } from './setup';

/** What the centre shows: the chosen test, the run list with storage, or a comparison. */
type View = 'test' | 'runs' | 'compare';
type PortKey = 'input' | 'output' | 'inputB';
const PORT_LABELS: Record<PortKey, string> = { input: 'input', output: 'output', inputB: 'input B' };

interface Running {
  test: TestId;
  handle: RunHandle;
  settings: TestSettings;
  ports: RunPorts;
  floor: SetupFloor;
  started: Date;
  hidden: boolean;
  /** Collecting has ended; the statistics are being computed. */
  analysing?: boolean;
  progress?: Progress;
  live: { time: HTMLElement; samples: HTMLElement; bar: HTMLProgressElement; state: HTMLElement; numbers: HTMLElement; hidden: HTMLElement; chart: Chart };
}

/** The browser a setup or run records: "Chrome 140". */
const thisBrowser = () => browserName(navigator.userAgent);

const DEFAULTS: TestSettings = { length: 'default', bpm: 120, noteEvery: '16th', tempoStep: false, loadPerSecond: 0, driftClock: 'timing', driftSplit: 'ports' };

/** Tests measured through a loopback cable, which the demo loopback stands in for. */
const LOOPBACK_TESTS: ReadonlySet<TestId> = new Set(['self-test', 'round-trip', 'own-clock']);

/** Which ports a test needs; optional ports improve the result when given. */
function needs(test: TestId, s: TestSettings): { input: boolean; output: boolean | 'optional'; inputB: boolean } {
  switch (test) {
    case 'self-test':
      return { input: true, output: 'optional', inputB: false };
    case 'clock-stability':
      return { input: true, output: false, inputB: false };
    case 'clock-follow':
    case 'round-trip':
    case 'own-clock':
      return { input: true, output: true, inputB: false };
    case 'drift':
      return { input: true, output: s.driftClock === 'timing', inputB: s.driftSplit !== 'channels' };
  }
}

const isBusyError = (e: unknown) => e instanceof Error && (e.name === 'InvalidAccessError' || /busy|in use|already open|InvalidAccess/i.test(e.message));

export class App {
  /** The frame: MIDI chip (setup), tool bar (ports, Export), Tests (left), the chosen test (main), Report (right), status bar. */
  shell!: AppShell;
  /** Timing's one key, Space (ui-conventions §5.2), with its titles and the `?` overlay. */
  keys!: Keys;
  /**
   * The MIDI chip (ui-conventions §3.2): permission, the no-device and unplugged states; its popover's Setup part holds
   * the setup. Timing's port pickers stay in the tool bar (§8.4 #3: a test can need two inputs); the chip is told the
   * inputs in use with setSelection.
   */
  chip!: MidiChip;
  /** Open… and Export (ui-conventions §3.5, §8.4 #4), made once in the tool bar's last group; drop anywhere imports. */
  openMenu!: OpenMenu;
  exportMenu!: ExportMenu;
  drop!: DropTarget;
  /** The tool bar's port pickers, drawn again on every change; the menus after them stay. */
  private tbPorts = h('div', { class: 'tb-ports' });
  private tbMenus = h('div', { class: 'tb-menus' });
  private els!: { top: HTMLElement; tests: HTMLElement; panel: HTMLElement; report: HTMLElement };
  /** The status-bar message last handed to the shell, so a redraw does not announce it again. */
  private said = '';

  setups: Setup[] = [];
  setup!: Setup;
  runIndex: RunSummary[] = [];
  test: TestId = 'self-test';
  settings: Record<TestId, TestSettings> = {
    'self-test': { ...DEFAULTS, length: 'quick' },
    'clock-stability': { ...DEFAULTS, bpm: undefined },
    'clock-follow': { ...DEFAULTS },
    'round-trip': { ...DEFAULTS },
    drift: { ...DEFAULTS },
    'own-clock': { ...DEFAULTS },
  };
  /** Chosen port ids. */
  sel: { input?: string; output?: string; inputB?: string } = {};

  private simClock: TimerClock;
  /**
   * One scheduler per timeline (Core spec §4.2): real ports run on performance.now(), simulated ones on the
   * simulated clock. Made on first use and kept for the page; runs stop it, and the next run starts it again.
   */
  private schedulers = new Map<TimerClock, Scheduler>();
  private rig: SimulatedRig;
  /** Hardware ports (once MIDI access is granted) and the simulated rig, in one list. */
  private hub = new MidiHub();
  private deviceHints = new DeviceHints();
  /** Large runs are analysed in a worker, so the page stays responsive (Timing §14). */
  private analyser = workerAnalyser(() => new Worker(new URL('./analysis/worker.ts', import.meta.url), { type: 'module' }));
  /** Device hints for the chosen test and ports; `key` says which. */
  private hints: { key: string; list: DeviceHint[] } = { key: '', list: [] };

  /** Load-time timestamp resolution; the setup's self-test result replaces it. */
  floor?: SetupFloor;
  running: Running | null = null;
  /** The run shown in the report card. */
  shown: Run | null = null;
  private runCache = new Map<string, Run>();
  private problem: PortProblem | null = null;
  private notice: string | null = null;
  /** Storage refused (private mode or another format version): keep working in memory, never overwrite. */
  private storageOff = false;
  private message = '';

  view: View = 'test';
  /** The run the report card shows (what Export exports outside compare). */
  private reported: Run | null = null;
  /** Runs open in compare. */
  compared: Run[] = [];
  private compareChart: (() => void) | null = null;
  /** Run list state. */
  private entries: RunEntry[] = [];
  private runsScope: 'setup' | 'all' = 'setup';
  private runsTest: TestId | 'all' = 'all';
  private picked = new Set<string>();
  private confirming: string | null = null;
  private olderThanDays = 30;
  /** The shared storage view (space used, delete all runs), mounted once so its inline confirmation survives redraws. */
  private storageEl = h('div', { class: 'storage-shared' });
  private storageView: StorageView | null = null;
  /** Counts local changes to the current setup, so a reload that read the list before one can tell it is stale. */
  private setupEdits = 0;
  /** Setup saves of this page still on their way to storage. */
  private savesPending = 0;
  /** A setup change was announced during one of our saves; reload once they have landed. */
  private reloadWanted = false;
  /** Result of the last import, shown above the centre view until the next action. */
  private flash: { text: string; warn: boolean } | null = null;

  constructor() {
    // Simulated ports run on an accelerated clock; ?simspeed=N speeds runs up for end-to-end tests.
    this.simClock = new AcceleratedClock(simSpeed(location.search));
    const rig = createSimulatedRig(this.simClock);
    this.rig = rig;
    for (const p of [...rig.inputs, ...rig.outputs]) this.hub.add(p);
    this.hub.onStatusChange(() => {
      if (!this.running) this.render();
    });
    // Plugging and unplugging updates the port lists; a running test keeps its ports and reports what it sees.
    this.hub.onStateChange(() => {
      if (!this.running) this.render();
    });
  }

  get hwInputs(): MidiInputPort[] {
    return this.hub.inputs().filter((p) => p.kind !== 'simulated');
  }
  get hwOutputs(): MidiOutputPort[] {
    return this.hub.outputs().filter((p) => p.kind !== 'simulated');
  }

  async init(root: HTMLElement): Promise<void> {
    this.shell = mountAppShell(root, {
      tool: 'timing',
      main: { name: 'Test', id: 'panel' },
      toolbar: true,
      left: { title: 'Tests', id: 'tests' },
      // A results panel with charts (ui-conventions §2.4).
      right: { title: 'Report', id: 'report', wide: true },
      help: () => this.keys.toggleOverlay(),
      midi: true,
    });
    this.chip = midiChip(this.shell.midi!, this.hub, { inputs: 'none', worksWithoutMidi: 'The simulated ports run every test without hardware.' });
    // Space and Ctrl/Cmd+O (§5.1, §5.2); the status bar hints both while idle. A run keeps only Space (on its Stop
    // button), and hints come 2–4 at a time (§2.6), so the bar shows just `? keys` then.
    this.keys = registerKeys({
      tool: 'timing',
      shell: this.shell,
      keys: [
        { id: 'play', shared: 'play', label: 'Start / stop the test', run: () => (this.running ? this.stop() : this.start()), hint: 'start' },
        // Checked in run, not with `when`: a press during a run still must not reach the browser's own Open dialog.
        { id: 'open', shared: 'open', label: 'Open a run', run: () => { if (!this.running) this.openMenu.open(); }, hint: 'open' },
      ],
      start: () => this.showStart(),
    });
    this.els = { top: this.shell.toolbar!, tests: this.shell.left!, panel: this.shell.main, report: this.shell.right! };
    this.els.top.replaceChildren(this.tbPorts, h('div', { class: 'spacer' }), this.tbMenus);
    const files = {
      tool: 'timing' as const,
      types: [MTRUN_EXT],
      say: (text: string, error?: boolean) => this.shell.say(text, error),
      onOpen: async (file: File) => {
        // An import changes the test, the view and the shown run: not under a live run. The message goes to the status bar.
        if (this.running) throw new Error('A test is running: open the run once it has finished.');
        await this.importText(await file.text());
      },
    };
    this.openMenu = openMenu(this.tbMenus, { ...files, fromComputer: `Open a run (${MTRUN_EXT})…`, shelf: false });
    this.keys.link('open', this.openMenu.button);
    this.exportMenu = exportMenu(this.tbMenus, { say: files.say, items: () => this.exportItems() });
    this.drop = acceptDrop(this.shell.main, files);

    await this.loadStore();
    this.render();

    // Quietly, after the first paint: the floor shown until a self-test has run.
    setTimeout(() => {
      try {
        this.floor = { inputMs: measureTimestampResolution({ browser: thisBrowser() }).floorMs };
      } catch {
        this.floor = { inputMs: 1 };
      }
      this.renderTop();
    }, 50);

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden' && this.running && !this.running.analysing) {
        this.running.hidden = true;
        this.running.live.hidden.replaceChildren(this.stateBox(HIDDEN_STATE, 'warn'));
      }
    });
    // Charts are drawn to their column's width, which changes without a window resize too (a panel hidden or shown,
    // the narrow layout's tabs). jsdom, in unit tests, has no ResizeObserver.
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(() => this.redrawCharts());
      ro.observe(this.shell.main);
      ro.observe(this.els.report);
    }
    // Printing: the report card or the comparison on white, without the frame (print stylesheet in app.css).
    window.addEventListener('beforeprint', () => {
      document.documentElement.dataset.print = this.view === 'compare' ? 'compare' : 'report';
      document.documentElement.classList.add('printing');
      this.redrawCharts();
    });
    window.addEventListener('afterprint', () => {
      document.documentElement.classList.remove('printing');
      this.redrawCharts();
    });

    // Ask for Web MIDI without a prompt only when permission was already given; never wait for it.
    void this.hub.requestIfGranted().then(() => this.render());
    this.renderPanel();
  }

  // ---------------------------------------------------------------- storage

  private async loadStore(): Promise<void> {
    let current: string | null = null;
    try {
      await store.dropOwnSetups();
      const list = await listSetups();
      this.setups = list.setups;
      current = list.current;
      this.setup = this.setups.find((s) => s.id === current) ?? this.setups[0]!;
    } catch (e) {
      this.storageOff = true;
      this.notice =
        e instanceof store.StoreVersionError || e instanceof SetupError
          ? `${e.message} Nothing is saved until that data is removed; results stay until you close the tab.`
          : 'This browser does not allow saving here (private window?). Results stay until you close the tab.';
      this.setups = [];
    }
    if (!this.setup) {
      this.setup = newSetup('My setup');
      this.setups.push(this.setup);
      await this.persistSetup(this.setup, true);
    } else if (current !== this.setup.id) {
      await this.makeCurrent(this.setup.id);
    }
    // Another tab or tool changed the setups (Practice writes audio latency, for one): show what is saved now.
    onSetupChange(() => void this.reloadSetups());
    this.sel = { input: this.setup.ports.input?.id, output: this.setup.ports.output?.id, inputB: this.setup.ports.inputB?.id };
    await this.loadRuns();
  }

  private async loadRuns(): Promise<void> {
    this.runIndex = [];
    if (this.storageOff) return;
    try {
      this.runIndex = await store.loadRunIndex(this.setup.id);
    } catch (e) {
      this.notice = e instanceof Error ? e.message : String(e);
    }
  }

  /**
   * Saves one setup to core's shared list; with `current`, it becomes the site's current setup. A saved setup gets
   * only the fields Timing edits, under core's lock, so what another tool wrote meanwhile (Practice's audio latency)
   * stays. True once saved; false when storage is off or saving failed.
   */
  private async persistSetup(setup: Setup = this.setup, current = false): Promise<boolean> {
    this.setupEdits++;
    if (this.storageOff) return false;
    this.savesPending++;
    try {
      const saved = await updateSetup(setup.id, timingEdits(setup));
      if (!saved) await saveSetup(setup, { makeCurrent: current });
      else if (current) await setCurrentSetup(setup.id);
      return true;
    } catch (e) {
      this.savingFailed(e);
      return false;
    } finally {
      this.savesPending--;
      if (this.savesPending === 0 && this.reloadWanted) {
        this.reloadWanted = false;
        void this.reloadSetups();
      }
    }
  }

  private async makeCurrent(id: string): Promise<void> {
    if (this.storageOff) return;
    try {
      await setCurrentSetup(id);
    } catch (e) {
      this.savingFailed(e);
    }
  }

  private savingFailed(e: unknown): void {
    this.storageOff = true;
    this.notice =
      e instanceof SetupError
        ? `${e.message} Nothing more is saved; results stay until you close the tab.`
        : 'Saving failed (storage full or not allowed). Results stay until you close the tab.';
    this.renderPanel();
  }

  /** The saved setups as they are now; the page keeps its own setup unless it was deleted elsewhere. */
  private async reloadSetups(): Promise<void> {
    // While a save of ours is on its way, the list may not hold the current setup yet (a new one): reloading now would
    // switch away from it. The reload runs once that save has landed.
    if (this.savesPending > 0) {
      this.reloadWanted = true;
      return;
    }
    if (this.storageOff || this.running) return;
    const edits = this.setupEdits;
    let list: Awaited<ReturnType<typeof listSetups>>;
    try {
      list = await listSetups();
    } catch {
      return;
    }
    // A local change since the read makes this list stale (it would undo a new setup or a field just typed); that
    // change's own save announces again, and the reload it brings sees everything.
    if (edits !== this.setupEdits || this.running) return;
    if (this.savesPending > 0) {
      this.reloadWanted = true;
      return;
    }
    if (list.setups.length === 0) return;
    this.setups = list.setups;
    const mine = list.setups.find((s) => s.id === this.setup.id);
    if (mine) this.setup = mine;
    else await this.switchSetup((list.setups.find((s) => s.id === list.current) ?? list.setups[0]!).id);
    this.render();
  }

  // ---------------------------------------------------------------- ports

  get inputs(): MidiInputPort[] {
    return this.hub.inputs();
  }
  get outputs(): MidiOutputPort[] {
    return this.hub.outputs();
  }

  private toldChip: string | null = null;
  /** ? → Getting started brought the start card back; picking a port or starting a run puts it away again. */
  private startAsked = false;
  /** The start card as last drawn, for Getting started to focus. */
  private shownStart: StateCard | null = null;

  /**
   * The chip names the inputs the current test uses and says when one is unplugged. Told only when they change: each
   * setSelection picks again, which would drop the unplugged state of a port the hub no longer lists.
   */
  private tellChip(): void {
    const need = needs(this.test, this.settings[this.test]);
    const inputs = [need.input ? this.sel.input : undefined, need.inputB ? this.sel.inputB : undefined].filter((id): id is string => !!id);
    const key = JSON.stringify(inputs);
    if (key === this.toldChip) return;
    this.toldChip = key;
    this.chip.setSelection({ inputs });
  }

  private portName(id: string | undefined, list: { id: string; name: string }[]): string | undefined {
    return list.find((p) => p.id === id)?.name;
  }

  private choosePort(which: 'input' | 'output' | 'inputB', id: string): void {
    this.sel[which] = id || undefined;
    this.startAsked = false;
    this.tellChip();
    const list = which === 'output' ? this.outputs : this.inputs;
    const p = list.find((x) => x.id === id);
    // A setup with runs keeps the ports it was measured with; other ports bring the suggestion of a new setup.
    if (this.runIndex.length === 0 || !this.setup.ports[which]) {
      if (p) this.setup.ports[which] = { id: p.id, name: p.name };
      else if (this.runIndex.length === 0) delete this.setup.ports[which];
    }
    this.problem = null;
    void this.persistSetup();
    this.renderPanel();
  }

  // ---------------------------------------------------------------- render

  render(): void {
    this.keepFocus(() => {
      this.renderTop();
      this.renderTests();
      this.renderPanel();
      void this.renderReport();
      this.renderStatus();
    });
  }

  /** Re-rendering replaces controls; put focus back on the control with the same id. */
  private keepFocus(fn: () => void): void {
    const id = (document.activeElement as HTMLElement | null)?.id;
    fn();
    if (id) document.getElementById(id)?.focus();
  }

  private portSelect(id: string, which: 'input' | 'output' | 'inputB', ports: { id: string; name: string; kind: string }[], label: string): HTMLElement {
    const hw = ports.filter((p) => p.kind !== 'simulated');
    const sim = ports.filter((p) => p.kind === 'simulated');
    const s = h(
      'select',
      { id, disabled: !!this.running },
      h('option', { value: '' }, 'Choose…'),
      hw.length ? h('optgroup', { label: 'MIDI devices' }, ...hw.map((p) => h('option', { value: p.id }, p.name))) : null,
      h('optgroup', { label: 'Simulated (no hardware)' }, ...sim.map((p) => h('option', { value: p.id }, p.name))),
    );
    s.value = ports.some((p) => p.id === this.sel[which]) ? this.sel[which]! : '';
    s.addEventListener('change', () => this.choosePort(which, s.value));
    return h('div', { class: 'field' }, h('label', { for: id }, label), s);
  }

  renderTop(): void {
    const s = this.settings[this.test];
    const need = needs(this.test, s);
    const setupSel = select(
      this.setups.map((x) => [x.id, x.name]),
      this.setup.id,
      (id) => void this.switchSetup(id),
      { id: 'setup-pick', 'aria-label': 'Setup', disabled: !!this.running },
    );
    const name = h('input', { id: 'setup-name', type: 'text', value: this.setup.name, 'aria-label': 'Setup name', class: 'setup-name', disabled: !!this.running });
    name.addEventListener('change', () => {
      this.setup.name = name.value.trim() || 'Untitled setup';
      void this.persistSetup();
      this.keepFocus(() => this.renderTop());
    });

    // The MIDI popover's Setup part (ui-conventions §3.2, §8.4 #1); the ports stay in the tool bar (§8.4 #3).
    this.chip.setup.replaceChildren(
      h('div', { class: 'field' }, h('label', { for: 'setup-pick' }, 'Setup'), setupSel),
      h('div', { class: 'setup-row' }, name, h('button', { id: 'setup-new', class: 'btn', type: 'button', disabled: !!this.running, onclick: () => void this.createSetup() }, 'New')),
    );
    this.tbPorts.replaceChildren(
      this.portSelect('port-in', 'input', this.inputs, need.inputB ? 'Input A' : 'Input'),
      need.inputB ? this.portSelect('port-in-b', 'inputB', this.inputs, 'Input B') : '',
      this.portSelect('port-out', 'output', this.outputs, 'Output'),
    );
    // Every change of setup, test, setting or port draws the tool bar again: the chip follows from here.
    this.tellChip();
    this.renderFacts();
  }

  /** The precision floor, as a fact at the right of the status bar (ui-conventions §2.6). */
  private renderFacts(): void {
    const f = this.setup.floor ?? this.floor;
    this.shell.setFacts([
      h(
        'span',
        { id: 'precision', title: this.setup.floor ? 'Precision floor from this setup’s self-test' : 'Timestamp resolution of this browser; run the self-test for the full result' },
        'Floor ',
        h('span', { class: 'num' }, floorBadge(f)),
      ),
    ]);
  }

  /** Export's items (Timing §5, ui-conventions §3.5), asked on every opening: what the centre or report card shows. */
  private exportItems(): ExportItem[] {
    const cmp = this.view === 'compare' && this.compared.length > 0;
    const has = cmp || !!this.reported;
    const none = 'Nothing to export yet: run a test, or open a run.';
    const columns = has ? csvColumns(this.exportRuns()) : null;
    return [
      { id: 'export-mtrun', label: cmp ? 'Comparison (.mtrun)' : 'Run (.mtrun)', run: () => this.exportMtrun(), why: has ? null : none },
      {
        id: 'export-csv',
        label: 'Samples (CSV)',
        run: () => this.exportCsv(),
        why: columns ? null : has ? (cmp ? 'These runs keep no samples.' : 'This run keeps no samples.') : none,
        ...(columns ? { note: `One row per sample, times in ms: ${columns.join(', ')}.` } : {}),
      },
      { id: 'export-print', label: cmp ? 'Printable comparison' : 'Printable report', run: () => window.print(), why: has ? null : none },
      { id: 'export-zip', label: 'All runs of this setup (.zip)', run: () => this.exportZip(), why: this.runIndex.length ? null : 'No runs in this setup yet.' },
    ];
  }

  // ---------------------------------------------------------------- export and import

  /** The runs Export works on, with their labels. */
  private exportRuns(): { label: string; run: Run }[] {
    if (this.view === 'compare' && this.compared.length) {
      const labels = runLabels(this.compared);
      return this.compared.map((run, i) => ({ label: `${LETTERS[i]} ${labels[i]}`, run }));
    }
    return this.reported ? [{ label: 'A', run: this.reported }] : [];
  }

  private fileBase(runs: readonly Run[]): string {
    const r = runs[0]!;
    const when = r.date.slice(0, 16).replace('T', ' ');
    const who = runs.length > 1 ? `compare ${runs.length} runs` : r.setupName;
    return safeName(`Timing ${testInfo(r.test).name} ${who} ${when}`);
  }

  exportMtrun(): void {
    const runs = this.exportRuns().map((x) => x.run);
    if (runs.length === 0) return;
    const doc = runs.length > 1 ? comparisonFile(runs) : runFile(runs[0]!);
    download(JSON.stringify(doc), `${this.fileBase(runs)}${MTRUN_EXT}`, 'application/json');
    this.message = `Exported ${runs.length > 1 ? 'the comparison' : 'the run'}`;
    this.renderStatus();
  }

  /** Every run of the current setup as .mtrun files in one ZIP: GitHub and some mail take a .zip, not an .mtrun. */
  private async exportZip(): Promise<void> {
    const runs: Run[] = [];
    for (const s of this.runIndex) {
      const run = await this.getRun(s.id);
      if (run) runs.push(run);
    }
    if (runs.length === 0) return;
    const zip = await zipFiles(runs.map((r) => ({ name: `${this.fileBase([r])}${MTRUN_EXT}`, data: JSON.stringify(runFile(r)) })));
    download(zip, safeName(`Timing ${this.setup.name} ${runs.length} runs`) + '.zip', 'application/zip');
    this.message = `Exported ${runs.length} run${runs.length === 1 ? '' : 's'} as a .zip`;
    this.renderStatus();
  }

  private exportCsv(): void {
    const runs = this.exportRuns();
    const csv = samplesCsv(runs);
    if (!csv) return;
    download(csv, `${this.fileBase(runs.map((x) => x.run))}.csv`, 'text/csv');
  }

  private async exportRunById(id: string): Promise<void> {
    const run = await this.getRun(id);
    if (!run) return;
    download(JSON.stringify(runFile(run)), `${this.fileBase([run])}${MTRUN_EXT}`, 'application/json');
  }

  /** Imports an .mtrun file: keeps the runs (re-analysed) and opens them, the run's report or the comparison. */
  async importText(text: string): Promise<void> {
    let parsed: Awaited<ReturnType<typeof parseMtrun>>;
    try {
      parsed = await parseMtrun(text, this.analyser);
    } catch (e) {
      this.flash = { text: e instanceof Error ? e.message : String(e), warn: true };
      this.renderPanel();
      return;
    }
    let added = 0;
    for (const run of parsed.runs) {
      this.runCache.set(run.id, run);
      if (!this.setups.some((s) => s.id === run.setupId)) {
        // A run from another browser or machine brings its setup along.
        const brought = importedSetup(run);
        this.setups.push(brought);
        await this.persistSetup(brought);
      }
      if (this.storageOff) {
        if (run.setupId === this.setup.id && !this.runIndex.some((r) => r.id === run.id)) this.runIndex = [...this.runIndex, store.summarise(run)];
        continue;
      }
      try {
        if (await store.hasRun(run.id)) continue;
        const index = await store.saveRun(run);
        if (run.setupId === this.setup.id) this.runIndex = index;
        added++;
      } catch (e) {
        this.flash = { text: `Saving the imported runs failed: ${e instanceof Error ? e.message : String(e)}`, warn: true };
      }
    }
    const n = parsed.runs.length;
    const here = n - added;
    this.flash ??= {
      text: `Imported ${n} run${n === 1 ? '' : 's'}${here && !this.storageOff ? ` (${here === n ? 'all' : here} already here)` : ''}, analysed again with the current statistics.`,
      warn: false,
    };
    if (parsed.kind === 'timing-comparison' && canCompare(parsed.runs)) {
      this.compared = parsed.runs;
      this.view = 'compare';
    } else {
      const run = parsed.runs[parsed.runs.length - 1]!;
      this.test = run.test;
      this.shown = run;
      this.view = 'test';
    }
    this.message = 'Import finished';
    await this.loadEntries();
    this.render();
  }

  // ---------------------------------------------------------------- run list, storage, compare

  private async getRun(id: string): Promise<Run | null> {
    const cached = this.runCache.get(id);
    if (cached) return cached;
    if (this.storageOff) return null;
    try {
      const run = (await store.loadRun(id)) ?? null;
      if (run) this.runCache.set(id, run);
      return run;
    } catch (e) {
      this.flash = { text: e instanceof Error ? e.message : String(e), warn: true };
      return null;
    }
  }

  /** Every run of every setup, for the run list. */
  private async loadEntries(): Promise<void> {
    if (this.storageOff) {
      this.entries = this.runIndex.map((summary) => ({ summary, setup: this.setup }));
      return;
    }
    const out: RunEntry[] = [];
    try {
      for (const setup of this.setups) {
        const index = setup.id === this.setup.id ? this.runIndex : await store.loadRunIndex(setup.id);
        for (const summary of index) out.push({ summary, setup });
      }
    } catch (e) {
      this.flash = { text: e instanceof Error ? e.message : String(e), warn: true };
    }
    this.entries = out;
  }

  /** The shared storage view, or null while nothing is saved here (its own line says so then). */
  private sharedStorage(): HTMLElement | null {
    if (this.storageOff) return null;
    this.storageView ??= mountStorageView(this.storageEl, { ns: 'timing', onDeleted: () => void this.allRunsDeleted() });
    return this.storageEl;
  }

  private measureStorage(): void {
    void this.storageView?.refresh();
  }

  /** After the storage view deleted every Timing run: nothing shown may point at one any more. */
  private async allRunsDeleted(): Promise<void> {
    this.runIndex = [];
    this.runCache.clear();
    this.picked.clear();
    this.shown = null;
    this.compared = [];
    this.confirming = null;
    this.flash = null;
    this.message = 'Deleted your Timing runs';
    await this.loadEntries();
    this.render();
  }

  /** Opens the run list, optionally filtered and with runs picked (Compare on a report card). */
  async openRuns(opts: { test?: TestId | 'all'; scope?: 'setup' | 'all'; pick?: string[] } = {}): Promise<void> {
    if (this.running) return;
    if (opts.test) this.runsTest = opts.test;
    if (opts.scope) this.runsScope = opts.scope;
    if (opts.pick) this.picked = new Set(opts.pick);
    this.confirming = null;
    this.flash = null;
    this.view = 'runs';
    await this.loadEntries();
    this.renderTests();
    this.renderTop();
    this.renderPanel();
    // Coming back from compare: the report panel shows its card again.
    void this.renderReport();
    document.getElementById('runs-scope')?.focus();
    this.measureStorage();
  }

  async compareRuns(ids: readonly string[]): Promise<void> {
    const runs = (await Promise.all(ids.map((id) => this.getRun(id)))).filter((r): r is Run => !!r);
    if (!canCompare(runs)) {
      this.flash = { text: compareProblem(this.entries.filter((e) => ids.includes(e.summary.id))) ?? 'These runs cannot be compared.', warn: true };
      this.renderPanel();
      return;
    }
    // Oldest first: the first run is the one the difference line compares against.
    this.compared = runs.sort((a, b) => a.date.localeCompare(b.date));
    this.view = 'compare';
    this.flash = null;
    this.message = `Comparing ${runs.length} runs`;
    this.render();
    document.getElementById('compare-back')?.focus();
  }

  private async openRun(id: string): Promise<void> {
    const run = await this.getRun(id);
    if (!run) return;
    this.test = run.test;
    this.shown = run;
    this.view = 'test';
    this.flash = null;
    this.render();
  }

  private async deleteRuns(ids: readonly string[]): Promise<void> {
    const bySetup = new Map<string, string[]>();
    for (const e of this.entries) if (ids.includes(e.summary.id)) bySetup.set(e.setup.id, [...(bySetup.get(e.setup.id) ?? []), e.summary.id]);
    try {
      for (const [setupId, list] of bySetup) {
        if (this.storageOff) continue;
        const index = await store.deleteRuns(setupId, list);
        if (setupId === this.setup.id) this.runIndex = index;
      }
    } catch (e) {
      this.flash = { text: `Deleting failed: ${e instanceof Error ? e.message : String(e)}`, warn: true };
    }
    const gone = new Set(ids);
    if (this.storageOff) this.runIndex = this.runIndex.filter((r) => !gone.has(r.id));
    for (const id of gone) {
      this.runCache.delete(id);
      this.picked.delete(id);
    }
    if (this.shown && gone.has(this.shown.id)) this.shown = null;
    this.compared = this.compared.filter((r) => !gone.has(r.id));
    this.confirming = null;
    this.message = `Deleted ${ids.length} run${ids.length === 1 ? '' : 's'}`;
    await this.loadEntries();
    this.render();
    this.measureStorage();
  }

  private renderRuns(): HTMLElement {
    const state = {
      entries: this.entries,
      scope: this.runsScope,
      test: this.runsTest,
      currentSetupId: this.setup.id,
      selected: this.picked,
      confirming: this.confirming,
      olderThanDays: this.olderThanDays,
      storage: this.sharedStorage(),
    };
    const rerender = () => this.keepFocus(() => this.renderPanel());
    return runsView(state, {
      setScope: (v) => {
        this.runsScope = v;
        rerender();
      },
      setTest: (v) => {
        this.runsTest = v;
        rerender();
      },
      toggle: (id) => {
        if (this.picked.has(id)) this.picked.delete(id);
        else this.picked.add(id);
        rerender();
      },
      compare: () => void this.compareRuns([...this.picked]),
      open: (id) => void this.openRun(id),
      exportRun: (id) => void this.exportRunById(id),
      askDelete: (id) => {
        this.confirming = id;
        this.renderPanel();
        (document.querySelector('.btn.warn') as HTMLElement | null)?.focus();
      },
      confirmDelete: (id) => {
        const ids = id === 'old' ? this.entries.filter((e) => Date.parse(e.summary.date) < Date.now() - this.olderThanDays * 86_400_000).map((e) => e.summary.id) : [id];
        void this.deleteRuns(ids);
      },
      cancelDelete: () => {
        this.confirming = null;
        rerender();
      },
      setOlderThan: (d) => {
        this.olderThanDays = d;
        this.confirming = null;
        rerender();
      },
    });
  }

  private renderCompare(): HTMLElement {
    const v = compareView(this.compared, { back: () => void this.openRuns(), exportFile: () => this.exportMtrun() });
    this.compareChart = v.drawChart;
    requestAnimationFrame(() => v.drawChart());
    return v.el;
  }

  /** The ports of the current test as chosen now. */
  private chosenPorts(): RunPorts {
    const out: RunPorts = {};
    const pick = (which: PortKey) => {
      const list = which === 'output' ? this.outputs : this.inputs;
      const p = list.find((x) => x.id === this.sel[which]);
      if (p) out[which] = { id: p.id, name: p.name };
    };
    pick('input');
    pick('output');
    pick('inputB');
    return out;
  }

  /**
   * A quiet line when the chosen ports or the browser differ from what the current setup was measured with
   * (Timing §10): offer a new setup, or keep using this one with the new ports.
   */
  private setupHint(): HTMLElement | null {
    if (this.runIndex.length === 0 || this.running) return null;
    const need = needs(this.test, this.settings[this.test]);
    const diffs: string[] = [];
    for (const which of ['input', 'output', 'inputB'] as PortKey[]) {
      if (!need[which]) continue;
      const saved = this.setup.ports[which];
      const chosen = this.sel[which];
      if (saved && chosen && chosen !== saved.id) {
        const list = which === 'output' ? this.outputs : this.inputs;
        diffs.push(`${PORT_LABELS[which]} ${list.find((p) => p.id === chosen)?.name ?? chosen} instead of ${saved.name}`);
      }
    }
    const browser = thisBrowser();
    if (this.setup.browser && this.setup.browser !== browser) diffs.push(`${browser} instead of ${this.setup.browser}`);
    if (diffs.length === 0) return null;
    return h(
      'div',
      { class: 'hint', role: 'note', id: 'setup-hint' },
      h('span', {}, `Not what “${this.setup.name}” was measured with: ${diffs.join('; ')}.`),
      h('button', { id: 'hint-new-setup', class: 'btn', type: 'button', onclick: () => void this.createSetup() }, 'New setup'),
      h('button', { class: 'btn', type: 'button', onclick: () => this.adoptPorts() }, 'Keep in this setup'),
    );
  }

  private adoptPorts(): void {
    this.setup.ports = { ...this.setup.ports, ...this.chosenPorts() };
    this.setup.browser = thisBrowser();
    void this.persistSetup();
    this.renderPanel();
  }

  private async createSetup(): Promise<void> {
    const s = newSetup(`Setup ${this.setups.length + 1}`);
    s.ports = { ...this.setup.ports, ...this.chosenPorts() };
    this.setups.push(s);
    this.setup = s;
    this.setupEdits++;
    this.runIndex = [];
    this.shown = null;
    // Saved first: until it lands, a reload must wait (savesPending), or it would switch away from the new setup.
    await this.persistSetup(s, true);
    if (this.view === 'runs') await this.loadEntries();
    this.render();
    // A new setup wants a name.
    const name = document.getElementById('setup-name') as HTMLInputElement | null;
    name?.focus();
    name?.select();
  }

  private async switchSetup(id: string): Promise<void> {
    const s = this.setups.find((x) => x.id === id);
    if (!s) return;
    this.setup = s;
    this.setupEdits++;
    this.sel = { input: s.ports.input?.id, output: s.ports.output?.id, inputB: s.ports.inputB?.id };
    this.shown = null;
    await this.loadRuns();
    if (this.view === 'runs') await this.loadEntries();
    void this.makeCurrent(id);
    this.render();
  }

  renderTests(): void {
    const last = store.lastPerTest(this.runIndex);
    this.els.tests.replaceChildren(
      h(
        'ul',
        { class: 'testlist' },
        ...TESTS.map((t) => {
          const r = last[t.id];
          let status = 'not run';
          if (r) {
            if (t.id === 'self-test') status = this.setup.floor ? floorText(this.setup.floor.inputMs) : 'done';
            else status = r.verdict ? VERDICT_WORDS[r.verdict] : 'done';
            if (r.hiddenDuringRun) status += ' (invalid)';
          }
          return h(
            'li',
            {},
            h(
              'button',
              {
                id: `test-${t.id}`,
                type: 'button',
                class: `testbtn${t.id === this.test ? ' on' : ''}`,
                'aria-current': t.id === this.test ? 'true' : undefined,
                disabled: !!this.running && t.id !== this.test,
                onclick: () => this.chooseTest(t.id),
              },
              h('span', { class: 'tname' }, t.name),
              h('span', { class: `tverdict${r ? '' : ' dim'}`, 'data-verdict': t.id === 'self-test' ? '' : (r?.verdict ?? '') }, status),
            ),
          );
        }),
      ),
      h(
        'button',
        {
          id: 'nav-runs',
          type: 'button',
          class: `testbtn navruns${this.view !== 'test' ? ' on' : ''}`,
          'aria-current': this.view !== 'test' ? 'true' : undefined,
          disabled: !!this.running,
          onclick: () => void this.openRuns(),
        },
        h('span', { class: 'tname' }, 'Runs and storage'),
        h('span', { class: 'tverdict dim' }, 'history, compare, delete'),
      ),
    );
  }

  chooseTest(id: TestId): void {
    if (this.running) return;
    this.view = 'test';
    this.flash = null;
    this.test = id;
    this.problem = null;
    if (this.shown?.test !== id) this.shown = null;
    this.render();
  }

  /** The demo loopback's two ends, for the tests a loopback cable serves, when they are not both picked already. */
  private demoLoopback(): { input: MidiInputPort; output: MidiOutputPort } | null {
    if (!LOOPBACK_TESTS.has(this.test)) return null;
    const input = this.inputs.find((p) => p.name === SIMULATED_PORT_NAMES.loopback);
    const output = this.outputs.find((p) => p.name === SIMULATED_PORT_NAMES.loopback);
    if (!input || !output || (this.sel.input === input.id && this.sel.output === output.id)) return null;
    return { input, output };
  }

  /**
   * Picks the demo loopback in both pickers and moves focus to Start, so a first visitor without a cable can see a
   * test run (ui-conventions §3.6, §3.8).
   */
  private useDemoLoopback(d: { input: MidiInputPort; output: MidiOutputPort }): void {
    this.choosePort('input', d.input.id);
    this.choosePort('output', d.output.id);
    this.renderTop();
    document.getElementById('start')?.focus();
  }

  /** The device hints' way to the demo loopback, once the start card is gone. */
  private demoLoopbackButton(): HTMLElement | null {
    const d = this.demoLoopback();
    if (!d) return null;
    return h('button', { id: 'try-demo-loopback', class: 'btn', type: 'button', onclick: () => this.useDemoLoopback(d) }, 'Try the demo loopback');
  }

  /**
   * The start card (ui-conventions §3.8), under the test's name: while this setup has no runs and the test's ports
   * are not all picked, or after ? → Getting started. The self-test page asks the tool's question; the others their
   * test's question.
   */
  private startCard(need: ReturnType<typeof needs>): HTMLElement | null {
    if (this.running) return null;
    const missing = (need.input && !this.sel.input) || (need.output === true && !this.sel.output) || (need.inputB && !this.sel.inputB);
    if (!this.startAsked && !(this.runIndex.length === 0 && missing)) return null;
    const d = this.demoLoopback();
    // Step 2 names the pickers this test uses, as the tool bar labels them; the self-test's optional Output too, as its
    // wiring shows it.
    const pickers = [need.input ? (need.inputB ? 'Input A' : 'Input') : null, need.inputB ? 'Input B' : null, need.output ? 'Output' : null].filter((x): x is string => !!x);
    const named = pickers.length > 1 ? `${pickers.slice(0, -1).join(', ')} and ${pickers.at(-1)}` : pickers[0];
    const card = stateCard({
      id: 'start-card',
      level: 3,
      // Among the test page's sections, at the column's left, not filling the panel.
      placement: 'inline',
      heading: this.test === 'self-test' ? 'How tight is your setup?' : testInfo(this.test).question,
      steps: ['Wire it as shown under Wiring below.', `Pick ${pickers.length > 1 ? 'those ports' : 'that port'} as ${named} in the tool bar.`, 'Press Start.'],
      buttons: d ? [{ id: 'try-demo-loopback', label: 'Try the demo loopback', onClick: () => this.useDemoLoopback(d) }] : [],
      // The third way in (§3.8): the MIDI popover, where Use MIDI devices is.
      link: { id: 'own-device', label: 'Use your own device', onClick: () => this.chip.open() },
      note: `You can also drop a ${MTRUN_EXT} file anywhere on this page.`,
    });
    this.shownStart = card;
    return card.el;
  }

  /** ? → Getting started: the self-test page with its start card, its heading focused. */
  private showStart(): void {
    // A run keeps its test and its live view; the card can wait until it ends.
    if (this.running) return;
    this.startAsked = true;
    this.chooseTest('self-test');
    this.shownStart?.focus();
  }

  private stateBox(m: StateMessage, cls = ''): HTMLElement {
    return h('div', { class: `state ${cls}`, role: 'status' }, h('p', { class: 'state-title' }, m.title), h('ul', {}, ...m.checks.map((c) => h('li', {}, c))));
  }

  private schedulerFor(clock: TimerClock): Scheduler {
    let s = this.schedulers.get(clock);
    if (!s) this.schedulers.set(clock, (s = createScheduler(clock)));
    return s;
  }

  renderPanel(): void {
    if (this.running) return; // the live view updates itself
    const top: HTMLElement[] = [];
    if (this.notice) top.push(h('div', { class: 'notice', role: 'note' }, this.notice));
    if (this.flash) top.push(h('div', { class: `notice${this.flash.warn ? ' warn' : ''}`, role: 'status', id: 'flash' }, this.flash.text));
    if (this.view === 'runs') {
      this.compareChart = null;
      this.els.panel.replaceChildren(...top, this.renderRuns());
      return;
    }
    if (this.view === 'compare' && this.compared.length) {
      this.els.panel.replaceChildren(...top, this.renderCompare());
      return;
    }
    this.compareChart = null;
    const info = testInfo(this.test);
    const s = this.settings[this.test];
    const states: HTMLElement[] = [...top];
    const hint = this.setupHint();
    if (hint) states.push(hint);
    if (this.problem) states.push(this.stateBox(PORT_STATES[this.problem], 'warn'));

    const planned = plannedDuration(this.test, s);
    const need = needs(this.test, s);
    const start = this.startCard(need);
    const demo = start ? null : this.demoLoopbackButton();
    const ports = { input: this.portName(this.sel.input, this.inputs), output: this.portName(this.sel.output, this.outputs), inputB: this.portName(this.sel.inputB, this.inputs) };

    this.els.panel.replaceChildren(
      h('h2', {}, info.name),
      // A test page's start card asks the test's own question.
      start && this.test !== 'self-test' ? '' : h('p', { class: 'dim question' }, info.question),
      ...(start ? [start] : []),
      ...states,
      h('h3', {}, 'Wiring'),
      wiringDiagram(this.test, s, ports),
      h('h3', {}, 'Device hints'),
      h('p', {}, DEVICE_HINTS[this.test]),
      ...(demo ? [demo] : []),
      ...this.hintsFor(need).map((d) =>
        h(
          'div',
          { class: 'device-hint' },
          h('p', {}, h('strong', {}, d.device), h('span', { class: 'dim small' }, ` (port “${d.port}”)`)),
          h('ul', {}, ...d.lines.map((l) => h('li', {}, l))),
        ),
      ),
      ...(this.hints.list.length ? [] : [h('p', { class: 'dim small' }, DEVICE_HINTS_NOTE)]),
      this.setupDescription(),
      h('h3', {}, 'Settings'),
      this.settingsForm(),
      h(
        'div',
        { class: 'startrow' },
        this.linked(h('button', { id: 'start', class: 'btn primary big', type: 'button', onclick: () => this.start() }, 'Start')),
        h('span', { class: 'dim' }, `about ${durationText(planned)}`),
        h('span', { class: 'dim small' }, h('kbd', {}, 'Space'), ' starts and stops'),
      ),
    );
  }

  /**
   * Hints from the profiles of the chosen hardware ports. Loaded in the background: the panel shows the generic
   * hint at once and is drawn again when a profile adds lines.
   */
  private hintsFor(need: ReturnType<typeof needs>): DeviceHint[] {
    const chosen: { name: string }[] = [];
    if (need.input) chosen.push(...this.hwInputs.filter((p) => p.id === this.sel.input));
    if (need.inputB) chosen.push(...this.hwInputs.filter((p) => p.id === this.sel.inputB));
    if (need.output) chosen.push(...this.hwOutputs.filter((p) => p.id === this.sel.output));
    const key = [this.test, ...chosen.map((p) => p.name)].join('|');
    if (key !== this.hints.key) {
      this.hints = { key, list: [] };
      if (chosen.length) {
        void this.deviceHints.forPorts(this.test, chosen).then((list) => {
          if (this.hints.key !== key || list.length === 0) return;
          this.hints.list = list;
          if (!this.running && this.view === 'test') this.keepFocus(() => this.renderPanel());
        });
      }
    }
    return this.hints.list;
  }

  /** What the setup is, in the user's words (Core spec §4.3), and what it measured that other tests use. */
  private setupDescription(): HTMLElement {
    const text = h('textarea', {
      id: 'setup-description',
      rows: 2,
      placeholder: 'What is plugged in: interface, cables, hub, device settings',
      disabled: !!this.running,
    }) as HTMLTextAreaElement;
    text.value = this.setup.description;
    text.addEventListener('change', () => {
      this.setup.description = text.value.trim();
      // Saving is async: say when it is done, so nobody (or no test) leaves the page before it is.
      void this.persistSetup().then((ok) => {
        if (!ok) return;
        this.message = 'Saved the description';
        this.renderStatus();
      });
    });
    const rt = this.setup.roundTripMs;
    return h(
      'div',
      { class: 'field setup-desc' },
      h('label', { for: 'setup-description' }, `About “${this.setup.name}”`),
      text,
      rt !== undefined ? h('p', { class: 'dim small' }, `MIDI round trip of this setup: ${ms(rt)} (median of its last round-trip run).`) : null,
    );
  }

  private settingsForm(): HTMLElement {
    const t = this.test;
    const s = this.settings[t];
    const set = (patch: Partial<TestSettings>, rerenderTop = false) => {
      Object.assign(s, patch);
      this.keepFocus(() => {
        if (rerenderTop) this.renderTop();
        this.renderPanel();
      });
    };
    const row = (id: string, label: string, control: HTMLElement) => h('div', { class: 'kv' }, h('label', { for: id }, label), control);
    const lengthLabel = (l: Length) => `${l[0]!.toUpperCase()}${l.slice(1)} (${durationText(plannedDuration(t, { ...s, length: l }))})`;
    // The self-test has one fixed length.
    const rows: HTMLElement[] =
      t === 'self-test'
        ? []
        : [row('set-length', 'Length', select((['quick', 'default', 'long'] as Length[]).map((l) => [l, lengthLabel(l)]), s.length, (v) => set({ length: v as Length }), { id: 'set-length' }))];

    if (t === 'clock-stability' || t === 'clock-follow' || t === 'drift' || t === 'own-clock') {
      const optional = t === 'clock-stability';
      const bpm = h('input', { id: 'set-bpm', type: 'number', min: 20, max: 300, step: 'any', value: s.bpm ?? '', placeholder: optional ? 'optional' : '', class: 'num' });
      bpm.addEventListener('change', () => {
        const v = Number(bpm.value);
        s.bpm = bpm.value === '' || !(v > 0) ? (optional ? undefined : 120) : Math.min(300, Math.max(20, v));
        if (!optional && bpm.value !== String(s.bpm)) bpm.value = String(s.bpm);
      });
      rows.push(row('set-bpm', optional ? 'Tempo set on the device (BPM)' : 'Tempo Timing sends (BPM)', bpm));
    }
    if (t === 'clock-follow') {
      rows.push(row('set-note', 'Device plays a note every', select([['16th', '16th'], ['beat', 'beat']], s.noteEvery ?? '16th', (v) => set({ noteEvery: v as '16th' | 'beat' }), { id: 'set-note' })));
      const step = h('input', { id: 'set-step', type: 'checkbox', checked: !!s.tempoStep });
      step.addEventListener('change', () => (s.tempoStep = step.checked));
      rows.push(row('set-step', 'Tempo step 120 → 125 BPM halfway', step));
    }
    if (t === 'round-trip') {
      const loads: [string, string][] = [['0', 'Off'], ['100', '100 per second'], ['250', '250 per second'], ['500', '500 per second'], ['1000', '1,000 per second']];
      rows.push(row('set-load', 'CC load alongside', select(loads, String(s.loadPerSecond ?? 0), (v) => set({ loadPerSecond: Number(v) }), { id: 'set-load' })));
    }
    if (t === 'drift') {
      rows.push(
        row(
          'set-drift-clock',
          'Clock',
          select(
            [['timing', 'Timing sends the clock'], ['device-a', 'Device A is the master'], ['free-run', 'No clock (free run)']],
            s.driftClock ?? 'timing',
            (v) => set({ driftClock: v as TestSettings['driftClock'] }),
            { id: 'set-drift-clock' },
          ),
        ),
        row(
          'set-drift-split',
          'Device B arrives',
          select(
            [['ports', 'on its own input port'], ['channels', 'on input A, another channel']],
            s.driftSplit ?? 'ports',
            (v) => set({ driftSplit: v as TestSettings['driftSplit'] }, true),
            { id: 'set-drift-split' },
          ),
        ),
      );
    }
    return rows.length ? h('div', { class: 'settings' }, ...rows) : h('p', { class: 'dim' }, 'No settings: the self-test always runs the same way.');
  }

  // ---------------------------------------------------------------- running

  /** Start and Stop do what Space does: their title and `aria-keyshortcuts` say so. */
  private linked(btn: HTMLElement): HTMLElement {
    this.keys.link('play', btn);
    return btn;
  }

  stop(): void {
    this.running?.handle.stop();
  }

  start(): void {
    if (this.running) return;
    this.startAsked = false;
    if (this.view !== 'test') {
      this.view = 'test';
      this.render();
    }
    this.flash = null;
    const test = this.test;
    const settings = { ...this.settings[test] };
    const need = needs(test, settings);
    const input = this.inputs.find((p) => p.id === this.sel.input);
    const output = this.outputs.find((p) => p.id === this.sel.output);
    const inputB = this.inputs.find((p) => p.id === this.sel.inputB);
    const missing = (need.input && !input) || (need.output === true && !output) || (need.inputB && !inputB);
    const used = [need.input ? input : undefined, need.output ? output : undefined, need.inputB ? inputB : undefined].filter(
      (p): p is MidiInputPort | MidiOutputPort => !!p,
    );
    this.problem = missing ? 'missing-port' : new Set(used.map((p) => p.kind === 'simulated')).size > 1 ? 'mixed-ports' : null;
    if (this.problem) {
      this.renderPanel();
      // The way in: the picker that is still empty (the pickers are in the tool bar, §8.4 #3).
      const empty = need.input && !input ? 'port-in' : need.inputB && !inputB ? 'port-in-b' : need.output === true && !output ? 'port-out' : null;
      if (empty) document.getElementById(empty)?.focus();
      return;
    }
    const simulated = used.every((p) => p.kind === 'simulated');
    const clock = simulated ? this.simClock : performanceClock;
    // Simulated devices are set up for the run the way a user sets up real ones (follower grid, drift clock).
    if (simulated) this.rig.configure(settings);
    const floor: SetupFloor = this.setup.floor ?? this.floor ?? { inputMs: 1 };
    const ports: RunPorts = {};
    if (need.input && input) ports.input = { id: input.id, name: input.name };
    if (need.output && output) ports.output = { id: output.id, name: output.name };
    if (need.inputB && inputB) ports.inputB = { id: inputB.id, name: inputB.name };

    let handle: RunHandle;
    try {
      handle = RUNNERS[test]({
        clock,
        scheduler: this.schedulerFor(clock),
        analyser: this.analyser,
        settings,
        input: need.input ? input : undefined,
        output: need.output ? output : undefined,
        inputB: need.inputB ? inputB : undefined,
        floor,
        onProgress: (p) => this.onProgress(p),
        onAnalysing: () => this.onAnalysing(),
      });
    } catch (e) {
      this.fail(e);
      return;
    }

    const live = this.renderRunning(test, plannedDuration(test, settings));
    this.running = { test, handle, settings, ports, floor, started: new Date(), hidden: document.visibilityState === 'hidden', live };
    if (this.running.hidden) live.hidden.replaceChildren(this.stateBox(HIDDEN_STATE, 'warn'));
    this.message = `Running ${testInfo(test).name}`;
    this.renderTop();
    this.renderTests();
    this.renderStatus();
    (document.getElementById('stop') as HTMLButtonElement | null)?.focus();
    handle.done.then(
      (outcome) => void this.finish(outcome),
      (e) => {
        this.running = null;
        this.fail(e);
      },
    );
  }

  private fail(e: unknown): void {
    if (isBusyError(e)) this.problem = 'port-busy';
    else this.notice = `The run failed: ${e instanceof Error ? e.message : String(e)}`;
    this.render();
  }

  private renderRunning(test: TestId, totalMs: number): Running['live'] {
    const info = testInfo(test);
    const live: Running['live'] = {
      time: h('span', { class: 'num big-num' }, `0:00 / ${clockTime(totalMs)}`),
      samples: h('span', { class: 'num' }, '0'),
      bar: h('progress', { max: totalMs, value: 0, 'aria-label': 'Progress' }),
      state: h('div', { 'aria-live': 'polite' }),
      numbers: h('dl', { class: 'livenums' }),
      hidden: h('div', { 'aria-live': 'polite' }),
      chart: new Chart(`${info.name}: live chart`),
    };
    this.els.panel.replaceChildren(
      h('h2', {}, `Running: ${info.name}`),
      h('div', { class: 'runline' }, live.time, h('span', { class: 'dim' }, 'samples'), live.samples),
      live.bar,
      live.hidden,
      live.state,
      live.numbers,
      live.chart.canvas,
      h(
        'div',
        { class: 'startrow' },
        this.linked(h('button', { id: 'stop', class: 'btn primary big', type: 'button', onclick: () => this.stop() }, 'Stop')),
        h('span', { class: 'dim small' }, 'Stopping early marks the run short.'),
      ),
      h('p', { class: 'dim small' }, 'Keep this tab visible: background tabs are throttled and the run becomes invalid.'),
    );
    live.chart.draw({ kind: 'offset', points: [], yLabel: '' });
    return live;
  }

  private onAnalysing(): void {
    const r = this.running;
    if (!r) return;
    r.analysing = true;
    const stop = document.getElementById('stop') as HTMLButtonElement | null;
    if (stop) {
      stop.disabled = true;
      stop.textContent = 'Analysing…';
    }
  }

  private onProgress(p: Progress): void {
    const r = this.running;
    if (!r) return;
    r.progress = p;
    r.live.time.textContent = `${clockTime(p.elapsedMs)} / ${clockTime(p.totalMs)}`;
    r.live.samples.textContent = count(p.samples);
    r.live.bar.max = p.totalMs;
    r.live.bar.value = Math.min(p.elapsedMs, p.totalMs);
    const stateKey = p.state ?? '';
    if (r.live.state.dataset.state !== stateKey) {
      r.live.state.dataset.state = stateKey;
      r.live.state.replaceChildren(...(p.state ? [this.stateBox(RUN_STATES[p.state], 'warn')] : []));
    }
    r.live.numbers.replaceChildren(...p.numbers.map(([k, v]) => h('div', { class: 'keynum' }, h('dt', {}, k), h('dd', { class: 'num big-num' }, v))));
    r.live.chart.draw({ kind: p.chart.kind, points: p.chart.points, yLabel: p.chart.kind === 'histogram' ? 'ms' : 'offset (ms)' });
  }

  private async finish(outcome: Awaited<RunHandle['done']>): Promise<void> {
    const r = this.running!;
    this.running = null;
    const run: Run = {
      id: store.newId(),
      test: outcome.test,
      settings: r.settings,
      setupId: this.setup.id,
      setupName: this.setup.name,
      ports: r.ports,
      browser: thisBrowser(),
      floor: r.floor,
      date: r.started.toISOString(),
      durationMs: outcome.durationMs,
      stoppedEarly: outcome.stoppedEarly,
      hiddenDuringRun: r.hidden,
      raw: outcome.raw,
      result: outcome.result,
      judgement: outcome.judgement,
    };
    const change = runChange(run);
    change?.(this.setup);
    if (change) this.setupEdits++;
    this.shown = run;
    this.runCache.set(run.id, run);
    this.runIndex = [...this.runIndex, store.summarise(run)];
    this.message = `${testInfo(run.test).name} finished`;
    this.render();
    (document.getElementById('start') as HTMLButtonElement | null)?.focus();
    if (this.storageOff) return;
    try {
      const index = await store.saveRun(run);
      // A setup chosen or made while the run was being saved keeps its own run list.
      if (this.setup.id === run.setupId) this.runIndex = index;
    } catch {
      this.storageOff = true;
      this.notice = 'Saving the run failed (storage full or not allowed). It stays until you close the tab.';
      this.renderPanel();
      return;
    }
    // Under core's lock, so another tab writing the same setup at this moment is not lost.
    if (change) {
      try {
        await updateSetup(run.setupId, change);
      } catch (e) {
        this.savingFailed(e);
      }
    }
  }

  // ---------------------------------------------------------------- report

  private reportChart: (() => void) | null = null;

  async renderReport(): Promise<void> {
    let run = this.shown?.test === this.test ? this.shown : null;
    if (!run) {
      const last = store.lastPerTest(this.runIndex)[this.test];
      if (last && !this.storageOff) {
        run = this.runCache.get(last.id) ?? null;
        if (!run) {
          try {
            run = (await store.loadRun(last.id)) ?? null;
            if (run) this.runCache.set(run.id, run);
          } catch {
            run = null;
          }
          // The user may have moved on while loading.
          if (this.test !== last.test) return;
        }
      }
    }
    this.reported = run;
    // Export's items follow what the report card shows; an open menu shows the new ones.
    this.exportMenu.refresh();
    // Compare holds its own numbers per run; the report card of an earlier run beside it would read as part of the
    // comparison.
    if (this.view === 'compare' && this.compared.length > 0) {
      this.reportChart = null;
      this.els.report.replaceChildren(h('p', { class: 'dim', id: 'report-comparing' }, 'The comparison has its own numbers, in the middle. The report card comes back when you leave it.'));
      return;
    }
    if (!run) {
      this.reportChart = null;
      this.els.report.replaceChildren(
        h('section', { class: 'report empty', 'aria-label': 'Report card' }, h('p', { class: 'dim' }, `No ${testInfo(this.test).name.toLowerCase()} run for this setup yet. The report card appears here after a run.`)),
      );
      return;
    }
    const shownRun = run;
    const card = reportCard(run, {
      runAgain: () => this.start(),
      compare: () => void this.openRuns({ test: shownRun.test, scope: 'all', pick: [shownRun.id] }),
      exportFile: () => {
        this.reported = shownRun;
        this.exportMtrun();
      },
    });
    this.els.report.replaceChildren(card.el);
    this.reportChart = card.drawChart;
    requestAnimationFrame(() => card.drawChart());
  }

  private redrawCharts(): void {
    this.reportChart?.();
    this.compareChart?.();
    const r = this.running;
    if (r?.progress) r.live.chart.draw({ kind: r.progress.chart.kind, points: r.progress.chart.points, yLabel: r.progress.chart.kind === 'histogram' ? 'ms' : 'offset (ms)' });
  }

  renderStatus(): void {
    const n = this.hwInputs.length;
    this.shell.setContext([n ? [{ num: String(n) }, ` MIDI input${n > 1 ? 's' : ''}`] : 'Simulated ports available']);
    if (this.message !== this.said) {
      this.said = this.message;
      this.shell.say(this.message);
    }
    this.keys.hints(this.running ? [] : ['play', 'open']);
  }
}
