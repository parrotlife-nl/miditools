/**
 * Recipes in the page (proposal §6, §8): the Recipes list (left), the recipe editor and the Batch view (states of
 * the centre area, no modals), and "Save as recipe" under History.
 */
import { canWriteFolders, download, noteExport, writeToFolder, zipFiles } from '@miditools/core';
import { exportReminderBanner, h, select, stateCard, type ExportReminderBanner, type Notice, type StateCard } from '@miditools/ui';
import { OPERATIONS, getOp } from '../ops';
import { runBatchInWorker } from '../recipes/client';
import { ASK, DEFAULT_NAMING, bindVariables, checkRecipe, parseRecipe, recipeFromHistory, serializeRecipe, slug, varKey, variables } from '../recipes/recipe';
import type { BatchInput, FileReport } from '../recipes/run';
import { STARTERS } from '../recipes/starters';
import { loadRecipes, saveRecipes } from '../recipes/store';
import { stepOptions, type Condition, type Options, type Recipe, type Step } from '../types';
import { stepDevices } from '../devices';
import { devices } from './device';
import { optionForm } from './forms';

/** What the recipe UI needs from the page. */
export interface Host {
  files: { id: number; name: string; data: Uint8Array; history: { steps: Step[]; push(s: Step): void } }[];
  cur: Host['files'][number] | null;
  centre: 'file' | 'recipe' | 'batch';
  render(): void;
  flash(text: string, err?: boolean): void;
}

type Sel = { kind: 'starter' | 'saved'; index: number };
const keyOf = (s: Sel) => `${s.kind}:${s.index}`;
const selOf = (k: string): Sel => {
  const [kind, i] = k.split(':');
  return { kind: kind as Sel['kind'], index: Number(i) };
};

const CONDITIONS: [string, string][] = [['', 'Always'], ['drums', 'Drum tracks only'], ['channel', 'Only channel'], ['bars', 'Only if longer than']];

export class RecipeUI {
  saved: Recipe[] = [];
  notice = '';
  /** The "Pick a recipe" card, made once: its text never changes. */
  private pickCard?: StateCard;

  /** Ctrl+O in the Batch view adds files to the batch (ui-conventions §5.1). */
  pickBatchFiles() {
    this.batchInput.click();
  }

  /** A stopped batch is a problem while the Batch view stays usable (ui-conventions §3.7), so it is a notice. */
  batchNotice(): Notice | null {
    return this.host.centre === 'batch' && this.batch.error
      ? { id: 'batch-stopped', kind: 'problem', state: 'The batch stopped.', text: this.batch.error }
      : null;
  }
  sel: Sel | null = null;
  draft: Recipe | null = null;
  dirty = false;
  vars: Options = {};
  openStep: number | null = null;
  saveForm: { name: string; desc: string } | null = null;
  batch = {
    recipe: 'starter:0',
    /** Session files left out of the batch, by id. */
    exclude: new Set<number>(),
    /** Files added in the Batch view only; they are read in the worker, so a damaged one shows in the report. */
    extra: [] as BatchInput[],
    reports: null as FileReport[] | null,
    dry: false,
    running: false,
    error: '',
  };
  private focusKey = '';
  private progress = h('div', { class: 'progress', role: 'status', 'aria-live': 'polite', 'aria-label': 'Batch progress' });
  private importInput = h('input', { type: 'file', accept: '.mtrecipe,application/json', hidden: true, 'aria-label': 'Import recipe file' }) as HTMLInputElement;
  private batchInput = h('input', { type: 'file', accept: '.mid,.midi,audio/midi', multiple: true, hidden: true, 'aria-label': 'Add files to the batch' }) as HTMLInputElement;

  constructor(private host: Host) {
    this.importInput.addEventListener('change', () => {
      const f = this.importInput.files?.[0];
      this.importInput.value = '';
      if (f) void f.text().then((t) => this.importText(t, f.name));
    });
    this.batchInput.addEventListener('change', () => {
      const list = [...(this.batchInput.files ?? [])];
      this.batchInput.value = '';
      void Promise.all(list.map(async (f) => ({ name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) }))).then((add) => {
        this.batch.extra.push(...add);
        this.batch.reports = null;
        this.host.render();
      });
    });
    this.reload();
    this.reminderBanner = exportReminderBanner(this.reminder, 'toolbox', () => this.exportSaved());
  }

  /** Browser storage can be cleared (Core spec §4.7): a reminder to export saved recipes that only live here. */
  private reminder = h('div', { class: 'reminder' });
  private reminderBanner: ExportReminderBanner;

  /** Every saved recipe as one download: a .mtrecipe for one, a ZIP of them for several. */
  async exportSaved() {
    if (!this.saved.length) return;
    if (this.saved.length === 1) {
      const name = `${slug(this.saved[0].name)}.mtrecipe`;
      download(serializeRecipe(this.saved[0]), name, 'application/json');
      this.host.flash(`Exported ${name}`);
    } else {
      const files = this.saved.map((r) => ({ name: `${slug(r.name)}.mtrecipe`, data: serializeRecipe(r) }));
      download(await zipFiles(files), 'toolbox-recipes.zip', 'application/zip');
      this.host.flash(`Exported ${files.length} recipes as toolbox-recipes.zip`);
    }
    await noteExport('toolbox').catch(() => undefined);
    void this.reminderBanner.refresh();
  }

  /** Reads the saved recipes again, e.g. after they were deleted in the storage view. */
  reload() {
    void loadRecipes().then(({ recipes, notice }) => {
      this.saved = recipes;
      this.notice = notice ?? '';
      this.host.render();
    });
  }

  get all(): { sel: Sel; r: Recipe }[] {
    return [...STARTERS.map((r, index) => ({ sel: { kind: 'starter' as const, index }, r })), ...this.saved.map((r, index) => ({ sel: { kind: 'saved' as const, index }, r }))];
  }
  private recipeAt(s: Sel): Recipe | undefined {
    return (s.kind === 'starter' ? STARTERS : this.saved)[s.index];
  }

  // ── actions ──

  choose(s: Sel) {
    this.sel = s;
    this.draft = structuredClone(this.recipeAt(s)!);
    this.dirty = false;
    this.openStep = null;
    this.vars = {};
    this.batch.recipe = keyOf(s);
    this.host.centre = 'recipe';
    this.host.render();
  }

  private async persist(msg: string) {
    try {
      await saveRecipes(this.saved);
      this.host.flash(msg);
      void this.reminderBanner.refresh();
    } catch {
      this.host.flash(`${msg}, for this visit only: browser storage is unavailable. Export it to keep it.`, true);
    }
  }

  private addSaved(r: Recipe, msg: string, open = true) {
    this.saved.push(r);
    void this.persist(msg);
    if (open) this.choose({ kind: 'saved', index: this.saved.length - 1 });
    else this.host.render();
  }

  importText(text: string, file: string) {
    try {
      this.addSaved(parseRecipe(text), `Imported recipe from ${file}`);
    } catch (e) {
      this.host.flash(`Could not import ${file}: ${(e as Error).message}`, true);
    }
  }

  private saveDraft() {
    const d = this.draft;
    if (!d || !this.sel) return;
    try {
      checkRecipe(d);
    } catch (e) {
      return this.host.flash(`Can't save: ${(e as Error).message}`, true);
    }
    if (this.sel.kind === 'starter') return this.addSaved({ ...structuredClone(d), created: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z') }, `Saved “${d.name}” as your recipe`);
    this.saved[this.sel.index] = structuredClone(d);
    this.dirty = false;
    void this.persist(`Saved “${d.name}”`);
    this.host.render();
  }

  private deleteSaved() {
    if (this.sel?.kind !== 'saved') return;
    const [r] = this.saved.splice(this.sel.index, 1);
    this.sel = null;
    this.draft = null;
    this.batch.recipe = 'starter:0';
    this.host.centre = 'file';
    void this.persist(`Deleted recipe “${r.name}”`);
    this.host.render();
  }

  private edit(fn: (d: Recipe) => void, focus = '') {
    if (!this.draft) return;
    fn(this.draft);
    this.dirty = true;
    this.focusKey = focus;
    this.host.render();
  }

  /** Opens the recipe as history steps on the current file, so each can be checked before export. */
  private async runOnFile() {
    const c = this.host.cur;
    if (!c || !this.draft) return;
    try {
      const r = bindVariables(this.draft, this.vars);
      await devices.cache.ensure(stepDevices(r.steps));
      for (const s of r.steps) c.history.push(s);
      this.host.centre = 'file';
      this.host.flash(`“${r.name}” added as ${r.steps.length} step(s) to ${c.name}`);
      this.host.render();
    } catch (e) {
      this.host.flash((e as Error).message, true);
    }
  }

  private saveFromHistory() {
    const c = this.host.cur;
    const f = this.saveForm;
    if (!c || !f) return;
    if (!f.name.trim()) return this.host.flash('Give the recipe a name.', true);
    try {
      const r = recipeFromHistory(c.history.steps, f.name, f.desc);
      this.saveForm = null;
      this.addSaved(r, `Saved recipe “${r.name}” with ${r.steps.length} step(s)`, false);
    } catch (e) {
      this.host.flash(`Can't save: ${(e as Error).message}`, true);
    }
  }

  private batchRecipe(): Recipe | undefined {
    const s = selOf(this.batch.recipe);
    if (this.sel && keyOf(this.sel) === this.batch.recipe && this.draft) return this.draft;
    return this.recipeAt(s);
  }

  private batchInputs(): BatchInput[] {
    return [...this.host.files.filter((f) => !this.batch.exclude.has(f.id)).map((f) => ({ name: `${f.name}.mid`, bytes: f.data })), ...this.batch.extra];
  }

  async runBatch(dry: boolean) {
    const b = this.batch;
    const r = this.batchRecipe();
    const files = this.batchInputs();
    if (!r || !files.length) return;
    let bound: Recipe;
    try {
      bound = bindVariables(r, this.vars);
    } catch (e) {
      return this.host.flash((e as Error).message, true);
    }
    b.running = true;
    b.reports = null;
    b.error = '';
    this.progress.textContent = `Starting: ${files.length} file(s)`;
    this.host.render();
    try {
      b.reports = await runBatchInWorker(files, bound, dry, (done, total, name) => {
        this.progress.textContent = done < total ? `${dry ? 'Dry run' : 'Running'}: ${done} of ${total} files · ${name}` : `${total} of ${total} files`;
      });
      b.dry = dry;
      const failed = b.reports.filter((x) => !x.ok).length;
      this.host.flash(`${dry ? 'Dry run' : 'Batch'} done: ${b.reports.length - failed} file(s) ok${failed ? `, ${failed} failed` : ''}`, failed > 0);
    } catch (e) {
      b.error = (e as Error).message;
    }
    b.running = false;
    this.host.render();
  }

  private outputsOf(): { name: string; data: Uint8Array }[] {
    return (this.batch.reports ?? []).flatMap((r) => (r.ok ? r.outputs.flatMap((o) => (o.bytes ? [{ name: o.name, data: o.bytes }] : [])) : []));
  }

  async downloadZip() {
    const files = this.outputsOf();
    if (!files.length) return;
    const zip = await zipFiles(files);
    const name = `${slug(this.batchRecipe()?.name ?? 'batch')}.zip`;
    download(zip, name, 'application/zip');
    this.host.flash(`Downloaded ${name} with ${files.length} file(s)`);
  }

  /** Writes next to what is already in the folder; a taken name is numbered, nothing is overwritten (core). */
  async writeToFolder() {
    const files = this.outputsOf();
    if (!files.length) return;
    try {
      const r = await writeToFolder(files);
      if (r) this.host.flash(`Wrote ${files.length} file(s) to ${r.folder}${r.renamed ? `; ${r.renamed} numbered because the name was taken` : ''}`);
    } catch (e) {
      this.host.flash(`Could not write to the folder: ${(e as Error).message}`, true);
    }
  }

  // ── rendering ──

  /** The Recipes list in the left panel. */
  listEl(): HTMLElement {
    const cur = this.sel && this.host.centre === 'recipe' ? keyOf(this.sel) : '';
    return h('section', { class: 'recipes', 'aria-label': 'Recipes' },
      h('h2', { class: 'gap' }, 'Recipes'),
      h('ul', { class: 'filelist', 'aria-label': 'Recipe list' }, ...this.all.map(({ sel, r }) => h('li', {},
        h('button', { class: `file ${keyOf(sel) === cur ? 'on' : ''}`, 'aria-current': keyOf(sel) === cur ? 'true' : undefined, onclick: () => this.choose(sel) },
          h('span', { class: 'n' }, r.name), h('span', { class: 'lbl' }, sel.kind === 'starter' ? 'starter' : `${r.steps.length} steps`))))),
      h('div', { class: 'row' },
        h('button', { class: 'btn small', onclick: () => this.importInput.click() }, 'Import .mtrecipe…'),
        h('button', { class: 'btn small', 'aria-pressed': String(this.host.centre === 'batch'), onclick: () => { this.host.centre = 'batch'; this.host.render(); } }, 'Batch…'),
        this.saved.length ? h('button', { class: 'btn small', title: 'Download every saved recipe, so clearing browser data cannot lose them', onclick: () => void this.exportSaved() }, 'Export saved') : null),
      this.reminder,
      this.importInput, this.batchInput,
    );
  }

  /** "Save as recipe" under History. */
  saveEl(): HTMLElement | null {
    const steps = this.host.cur?.history.steps ?? [];
    if (!steps.length) return null;
    const f = this.saveForm;
    if (!f) return h('button', { class: 'btn small save-recipe', onclick: () => { this.saveForm = { name: '', desc: '' }; this.focusKey = 'recipe-name'; this.host.render(); } }, 'Save as recipe');
    return h('form', { class: 'saveform', 'aria-label': 'Save as recipe', onsubmit: (e: Event) => { e.preventDefault(); this.saveFromHistory(); } },
      h('input', { type: 'text', 'data-k': 'recipe-name', 'aria-label': 'Recipe name', placeholder: 'Recipe name', value: f.name, oninput: (e: Event) => (f.name = (e.target as HTMLInputElement).value) }),
      h('input', { type: 'text', 'aria-label': 'Recipe description', placeholder: 'Short description (optional)', value: f.desc, oninput: (e: Event) => (f.desc = (e.target as HTMLInputElement).value) }),
      h('p', { class: 'lbl' }, `${steps.length} step(s), switched-off steps stay off. Hand edits are left out: they belong to this file.`),
      h('div', { class: 'row' }, h('button', { class: 'btn small primary', type: 'submit' }, 'Save recipe'), h('button', { class: 'btn small', type: 'button', onclick: () => { this.saveForm = null; this.host.render(); } }, 'Cancel')));
  }

  /** The centre area in the recipe or batch state. */
  mainEl(): HTMLElement {
    return this.host.centre === 'batch' ? this.batchEl() : this.recipeEl();
  }

  /** Puts focus back on the control that moved (reorder buttons), so the keyboard user keeps their place. */
  afterRender() {
    if (!this.focusKey) return;
    (document.querySelector(`[data-k="${this.focusKey}"]`) as HTMLElement | null)?.focus();
    this.focusKey = '';
  }

  private varsEl(r: Recipe): HTMLElement | null {
    const vs = variables(r);
    if (!vs.length) return null;
    const specs = vs.map((v) => ({ ...v.spec, key: varKey(v), label: v.label }));
    for (const v of vs)
      if (this.vars[varKey(v)] === undefined) this.vars[varKey(v)] = v.spec.type === 'device' && devices.target ? devices.target : getOp(r.steps[v.step].op)?.defaults[v.key];
    return h('section', { class: 'vars', 'aria-label': 'Asked when it runs' }, h('h3', {}, 'Asked when it runs'), optionForm(specs, this.vars, (vals) => (this.vars = vals)));
  }

  private recipeEl(): HTMLElement {
    const d = this.draft;
    const s = this.sel;
    if (!d || !s) return (this.pickCard ??= stateCard({ heading: 'Pick a recipe', lines: ['Choose one from the Recipes list on the left.'] })).el;
    const starter = s.kind === 'starter';
    const cur = this.host.cur;
    return h('section', { class: 'pane recipe', 'aria-label': 'Recipe' },
      h('div', { class: 'phead' },
        h('input', { type: 'text', class: 'rname', 'aria-label': 'Name', value: d.name, oninput: (e: Event) => { d.name = (e.target as HTMLInputElement).value; this.dirty = true; }, onchange: () => this.host.render() }),
        h('span', { class: 'lbl' }, starter ? 'Built-in starter: changes are saved as your own recipe.' : this.dirty ? 'Changed, not saved' : 'Saved in this browser')),
      h('input', { type: 'text', 'aria-label': 'Description', placeholder: 'Short description', value: d.description ?? '', oninput: (e: Event) => { d.description = (e.target as HTMLInputElement).value || undefined; this.dirty = true; } }),
      h('div', { class: 'row actions' },
        h('button', { class: 'btn primary', disabled: !cur || !d.steps.length, title: cur ? `Add the steps to ${cur.name}'s history` : 'Open a file first', onclick: () => void this.runOnFile() }, cur ? `Run on ${cur.name}` : 'Run on this file'),
        h('button', { class: 'btn', onclick: () => { this.host.centre = 'batch'; this.host.render(); } }, 'Run on many files…'),
        h('span', { class: 'spacer' }),
        h('button', { class: 'btn', onclick: () => this.saveDraft() }, starter ? 'Save as my recipe' : 'Save'),
        starter ? null : h('button', { class: 'btn', onclick: () => this.deleteSaved() }, 'Delete')),
      this.varsEl(d),
      h('h3', {}, 'Steps'),
      d.steps.length ? h('ol', { class: 'rsteps', 'aria-label': 'Recipe steps' }, ...d.steps.map((st, i) => this.stepEl(d, st, i))) : h('p', { class: 'lbl' }, 'No steps yet: add one below.'),
      this.addStepEl(),
      h('h3', {}, 'Output names'),
      h('div', { class: 'kv wide' }, h('label', { for: 'naming' }, 'Pattern'),
        h('input', { type: 'text', id: 'naming', value: d.naming ?? '', placeholder: DEFAULT_NAMING, oninput: (e: Event) => { d.naming = (e.target as HTMLInputElement).value || undefined; this.dirty = true; } })),
      h('p', { class: 'lbl' }, '{name} the file, {recipe} this recipe, {output} the name a split gives, {channel}, {track}, {n} the output number. A taken name gets -2, -3…'),
    );
  }

  /** Export → Recipe (.mtrecipe) in the recipe view (ui-conventions §3.5: exports live in the Export menu). */
  exportDraft() {
    if (!this.draft) return;
    try {
      download(serializeRecipe(this.draft), `${slug(this.draft.name)}.mtrecipe`, 'application/json');
      this.host.flash(`Exported ${slug(this.draft.name)}.mtrecipe`);
    } catch (e) {
      this.host.flash(`Can't export: ${(e as Error).message}`, true);
    }
  }

  private stepEl(d: Recipe, st: Step, i: number): HTMLElement {
    const op = getOp(st.op);
    const name = op?.name ?? st.op;
    const open = this.openStep === i;
    const move = (to: number, k: string) => this.edit((r) => { const [x] = r.steps.splice(i, 1); r.steps.splice(to, 0, x); if (this.openStep === i) this.openStep = to; }, `${k}-${to}`);
    const li = h('li', { class: st.off ? 'off' : '' },
      h('div', { class: 'rstep' },
        h('label', { class: 'chk' }, h('input', { type: 'checkbox', checked: !st.off, 'aria-label': `Step ${i + 1} ${name} on`, onchange: () => this.edit((r) => { if (r.steps[i].off) delete r.steps[i].off; else r.steps[i].off = true; }) }), h('span', {}, `${i + 1}. ${name}`)),
        h('span', { class: 'lbl ssum' }, stepText(st)),
        h('button', { class: 'btn small', 'data-k': `up-${i}`, disabled: i === 0, 'aria-label': `Move step ${i + 1} up`, onclick: () => move(i - 1, 'up') }, '↑'),
        h('button', { class: 'btn small', 'data-k': `down-${i}`, disabled: i === d.steps.length - 1, 'aria-label': `Move step ${i + 1} down`, onclick: () => move(i + 1, 'down') }, '↓'),
        h('button', { class: 'btn small', 'aria-expanded': String(open), 'aria-label': `Edit step ${i + 1} ${name}`, onclick: () => { this.openStep = open ? null : i; this.host.render(); } }, 'Edit'),
        h('button', { class: 'btn small', 'aria-label': `Remove step ${i + 1} ${name}`, onclick: () => this.edit((r) => { r.steps.splice(i, 1); this.openStep = null; }) }, '×')));
    if (open && op) li.append(this.stepEditor(st, i));
    return li;
  }

  private stepEditor(st: Step, i: number): HTMLElement {
    const op = getOp(st.op)!;
    const opts = stepOptions(st);
    const fixed = op.options.filter((o) => opts[o.key] !== ASK);
    const setStep = (fn: (s: Step) => void) => { if (this.draft) { fn(this.draft.steps[i]); this.dirty = true; } };
    const w: Condition = st.when ?? {};
    const kind = w.drumTracks ? 'drums' : w.channel !== undefined ? 'channel' : w.longerThanBars !== undefined ? 'bars' : '';
    const n = kind === 'channel' ? w.channel : kind === 'bars' ? w.longerThanBars : undefined;
    return h('div', { class: 'stepedit', role: 'group', 'aria-label': `Step ${i + 1} options` },
      op.options.length ? optionForm(fixed, { ...op.defaults, ...opts }, (vals) => setStep((s) => { for (const o of fixed) s[o.key] = vals[o.key]; })) : h('p', { class: 'lbl' }, 'No options.'),
      op.options.length
        ? h('div', { class: 'asks' }, h('span', { class: 'lbl' }, 'Ask when it runs:'), ...op.options.map((o) => h('label', { class: 'chk' },
            h('input', { type: 'checkbox', checked: opts[o.key] === ASK, onchange: (e: Event) => this.edit((r) => { r.steps[i][o.key] = (e.target as HTMLInputElement).checked ? ASK : op.defaults[o.key]; }) }), o.label)))
        : null,
      h('div', { class: 'kv' }, h('label', { for: `when-${i}` }, 'Condition'),
        h('span', { class: 'field' },
          select(CONDITIONS, kind, (k) => this.edit((r) => {
            const when: Condition | undefined = k === 'drums' ? { drumTracks: true } : k === 'channel' ? { channel: 10 } : k === 'bars' ? { longerThanBars: 8 } : undefined;
            if (when) r.steps[i].when = when;
            else delete r.steps[i].when;
          }), { id: `when-${i}` }),
          n !== undefined
            ? h('input', { type: 'number', 'aria-label': kind === 'channel' ? 'Channel' : 'Bars', min: kind === 'channel' ? 1 : 0, max: kind === 'channel' ? 16 : undefined, step: 1, value: String(n),
                oninput: (e: Event) => { const v = (e.target as HTMLInputElement).valueAsNumber; if (Number.isFinite(v)) setStep((s) => { s.when = kind === 'channel' ? { channel: v } : { longerThanBars: v }; }); } })
            : null,
          kind === 'bars' ? h('span', { class: 'lbl' }, 'bars') : null)),
    );
  }

  private addStepEl(): HTMLElement {
    let pick = OPERATIONS[0].id;
    return h('div', { class: 'row addstep' },
      select(OPERATIONS.map((o) => [o.id, o.name]), pick, (v) => (pick = v), { 'aria-label': 'Operation to add' }),
      h('button', { class: 'btn small', onclick: () => this.edit((r) => { r.steps.push({ op: pick, ...structuredClone(getOp(pick)!.defaults) }); this.openStep = r.steps.length - 1; }) }, 'Add step'));
  }

  private batchEl(): HTMLElement {
    const b = this.batch;
    const r = this.batchRecipe();
    const files = this.host.files;
    const count = this.batchInputs().length;
    const reps = b.reports;
    return h('section', { class: 'pane batch', 'aria-label': 'Batch' },
      h('div', { class: 'phead' }, h('h2', {}, 'Batch'), h('span', { class: 'lbl' }, 'Run one recipe on many files. Nothing is overwritten; files never leave this computer.')),
      h('div', { class: 'kv wide' }, h('label', { for: 'batch-recipe' }, 'Recipe'),
        select(this.all.map(({ sel, r: x }) => [keyOf(sel), x.name]), b.recipe, (k) => { b.recipe = k; b.reports = null; this.vars = {}; this.host.render(); }, { id: 'batch-recipe' })),
      r ? this.varsEl(r) : null,
      h('h3', {}, `Files (${count})`),
      files.length || b.extra.length
        ? h('ul', { class: 'bfiles', 'aria-label': 'Batch files' },
            ...files.map((f) => h('li', {}, h('label', { class: 'chk' }, h('input', { type: 'checkbox', checked: !b.exclude.has(f.id), onchange: (e: Event) => { if ((e.target as HTMLInputElement).checked) b.exclude.delete(f.id); else b.exclude.add(f.id); b.reports = null; this.host.render(); } }), `${f.name}.mid`))),
            ...b.extra.map((f, i) => h('li', {}, h('span', {}, f.name), h('button', { class: 'x', 'aria-label': `Leave out ${f.name}`, onclick: () => { b.extra.splice(i, 1); b.reports = null; this.host.render(); } }, '×'))))
        : h('p', { class: 'lbl' }, 'No files yet. Files opened in the Files panel appear here.'),
      h('div', { class: 'row actions' },
        h('button', { class: 'btn', onclick: () => this.batchInput.click() }, 'Open files…'),
        h('span', { class: 'spacer' }),
        h('button', { class: 'btn', disabled: !count || !r || b.running, onclick: () => void this.runBatch(true) }, 'Dry run'),
        h('button', { class: 'btn primary', disabled: !count || !r || b.running, onclick: () => void this.runBatch(false) }, 'Run')),
      b.running ? this.progress : null,
      reps ? this.reportEl(reps) : null,
    );
  }

  private reportEl(reps: FileReport[]): HTMLElement {
    const b = this.batch;
    const failed = reps.filter((x) => !x.ok).length;
    const outs = reps.reduce((s, x) => s + (x.ok ? x.outputs.length : 0), 0);
    return h('section', { class: 'report', 'aria-label': b.dry ? 'Dry run' : 'Batch report' },
      h('h3', {}, b.dry ? 'Dry run: what each file will become' : 'Report'),
      failed ? h('p', { class: 'failed', role: 'note' }, `${failed} of ${reps.length} file(s) failed and are left out; the others ${b.dry ? 'can run' : 'ran'} as usual.`) : null,
      h('table', { class: 'tracks breport' },
        h('thead', {}, h('tr', {}, h('th', {}, 'File'), h('th', {}, 'Result'), h('th', {}, 'Outputs'), h('th', {}, 'Notes'), h('th', {}, 'Warnings'))),
        h('tbody', {}, ...reps.map((x) => h('tr', { class: x.ok ? '' : 'err' },
          h('td', {}, x.name),
          h('td', {}, x.ok ? 'OK' : 'Failed'),
          h('td', {}, x.ok ? x.outputs.map((o) => o.name).join(', ') || 'none' : '–'),
          h('td', { class: 'num' }, x.ok ? `${x.notesBefore} → ${x.outputs.reduce((s, o) => s + o.notes, 0)}` : '–'),
          h('td', {}, x.error ?? (x.warnings.join('; ') || '–')))))),
      b.dry
        ? h('p', { class: 'lbl' }, `${outs} file(s) would be written. Run to make them.`)
        : h('div', { class: 'row actions' },
            h('span', { class: 'lbl' }, `${outs} file(s) made.`),
            h('span', { class: 'spacer' }),
            h('button', { class: 'btn primary', disabled: !outs, onclick: () => void this.downloadZip() }, 'Download ZIP'),
            canWriteFolders() ? h('button', { class: 'btn', disabled: !outs, onclick: () => void this.writeToFolder() }, 'Write to folder…') : null));
  }
}

/** One line per step: its options and condition, "?" where asked at run time. */
function stepText(st: Step): string {
  const op = getOp(st.op);
  const parts = Object.entries(stepOptions(st)).map(([k, v]) => {
    const label = op?.options.find((o) => o.key === k)?.label ?? k;
    const val = v === ASK ? '? (asked)' : typeof v === 'boolean' ? (v ? 'on' : 'off') : Array.isArray(v) ? v.join(', ') : String(v);
    return `${label} ${val}`;
  });
  const w = st.when;
  if (w?.drumTracks) parts.push('drum tracks only');
  if (w?.channel !== undefined) parts.push(`only channel ${w.channel}`);
  if (w?.longerThanBars !== undefined) parts.push(`only if longer than ${w.longerThanBars} bars`);
  return st.off ? 'off' : parts.join(' · ');
}
