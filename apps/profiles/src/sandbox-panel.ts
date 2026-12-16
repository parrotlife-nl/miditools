/**
 * The "SysEx sandbox" section of a device page (Profiles proposal §7, §10): read one item with a storage recipe and
 * check the answer byte by byte, or send any SysEx message and see every reply with its timing. It sends through the
 * output and input chosen under MIDI in the top bar. Everything that sends uses the accent colour; write mode stays off.
 */
import { decodeStorageItem, fillStorageRequest, fillStorageWrite, formatBytes, SIMULATED_DEVICE_ID, StorageRecipeError } from '@miditools/core';
import type { DeviceProfile, Scheduler, StorageItemCheck, StorageParams, SysexPorts, TimedSysex } from '@miditools/core';
import { h } from '@miditools/ui';
import { inSection, stateCard } from './state-card';
import {
  checkOk,
  checkProblems,
  HEX_DRAW_LIMIT,
  hexRows,
  itemLayout,
  parseRaw,
  profileDeviceId,
  readableRecipes,
  readRecipe,
  replyGaps,
  screenRaw,
  sendRaw,
  SIMULATED_SLOTS,
  simulatedName,
  templateUses,
  type RawExchange,
  type RawParse,
  type RecipeRead,
  type SandboxRecipe,
} from './sandbox';

export interface SandboxOptions {
  /** The page's one scheduler (Core spec §4.2); its clock times the exchanges. */
  scheduler: Scheduler;
  /** The output and input chosen under MIDI in the top bar, or null until both are. */
  ports(): SysexPorts | null;
  /** Opens the MIDI popover, where the ports are chosen (the chip's `open`). */
  openMidi(): void;
  /** The channel chosen in Test on the device, 1–16, for recipes with {channel}. */
  channel(): number;
  /** Runs the raw text's parse once the typing settles; default a zero-delay timer. Tests pass their own. */
  defer?: (fn: () => void) => void;
}

const nextTask = (fn: () => void) => void setTimeout(fn, 0);

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const ms = (v: number) => `${Math.round(v)} ms`;
const hex2 = (b: number) => b.toString(16).toUpperCase().padStart(2, '0');
const isAbort = (e: unknown) => e instanceof DOMException && e.name === 'AbortError';
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Why write mode can't be switched on (Profiles proposal §7), and what raw mode does about writes meanwhile. */
export const WRITE_OFF_REASON =
  'Write mode can’t be switched on yet: before anything is written to a device, the Librarian first makes a backup of what it replaces, and the Librarian isn’t built yet. ' +
  'Until then raw mode doesn’t send a message that matches a write or dump message of this profile’s storage recipes, or that starts like one of its write messages. ' +
  'Raw mode can’t recognise a write that matches no recipe of this profile: such a message is sent like any other.';

/** A byte that doesn't fit the recipe, to mark in the hex view. */
interface Miss {
  at: number;
  expected: string;
}

/**
 * The first `limit` bytes of one message in rows of 16, each row with the offset of its first byte; `miss` is
 * marked. `label` names the table for screen readers.
 */
export function hexTable(bytes: Uint8Array, label: string, miss?: Miss, limit = Infinity): HTMLElement {
  const rows = hexRows(bytes, 16, limit);
  const drawn = Math.min(bytes.length, limit);
  // A message that ends early: the missing byte gets a cell of its own.
  const gone = !!miss && miss.at >= bytes.length && drawn === bytes.length;
  if (gone && (!rows.length || rows[rows.length - 1].bytes.length === 16)) rows.push({ offset: bytes.length, bytes: new Uint8Array(0) });
  return h(
    'table',
    { class: 'hex num', 'aria-label': label },
    h(
      'tbody',
      {},
      ...rows.map((r, n) =>
        h(
          'tr',
          {},
          h('th', { scope: 'row', class: 'off' }, String(r.offset)),
          h(
            'td',
            {},
            // Spaces between the bytes, so copied or read text keeps them apart.
            ...Array.from(r.bytes).flatMap((b, i) => [
              i ? ' ' : '',
              miss && r.offset + i === miss.at
                ? h('mark', { class: 'miss', 'data-offset': r.offset + i, title: `Byte ${miss.at}: expected ${miss.expected}` }, hex2(b))
                : h('span', { class: 'b' }, hex2(b)),
            ]),
            gone && miss && n === rows.length - 1
              ? [r.bytes.length ? ' ' : '', h('mark', { class: 'miss gone', 'data-offset': miss.at, title: `Byte ${miss.at} is missing: expected ${miss.expected}` }, '··')]
              : null,
          ),
        ),
      ),
    ),
  );
}

/** Hex drawing budget for one answer: the first HEX_DRAW_LIMIT bytes over all its messages. */
class Budget {
  left = HEX_DRAW_LIMIT;
  hidden = 0;
  take(n: number): number {
    const t = Math.min(n, this.left);
    this.left -= t;
    this.hidden += n - t;
    return t;
  }
  /** Said in the answer when bytes were left out. */
  note(): HTMLElement | null {
    return this.hidden ? h('p', { class: 'dim sbx-hidden', 'data-hidden': this.hidden }, `Only the first ${HEX_DRAW_LIMIT} bytes of this answer are drawn; ${plural(this.hidden, 'more byte')} not drawn.`) : null;
  }
}

/** One received message: its number, size, gap and bytes, with its checksum verdict when the recipe has one. */
function messageBlock(i: number, of: number, reply: TimedSysex, gap: number, budget: Budget, check?: StorageItemCheck['messages'][number]): HTMLElement {
  const when = i === 0 ? `${ms(gap)} after the request` : `${ms(gap)} after message ${i}`;
  const limit = budget.take(reply.data.length);
  return h(
    'div',
    { class: 'reply-msg', role: 'group', 'aria-label': `Message ${i + 1}` },
    h(
      'p',
      { class: 'msg-head' },
      h('span', { class: 'msg-n' }, `Message ${i + 1}`),
      h('span', { class: 'dim num' }, `${reply.data.length} bytes · ${when}`),
      check ? h('span', { class: `status ${check.match ? 'badge' : 'chip'}`, 'data-match': check.match ? 'yes' : 'no' }, check.match ? 'Fits the response' : `Differs at byte ${check.mismatchAt}`) : null,
      check?.checksum !== undefined ? h('span', { class: `status ${check.checksum ? 'badge' : 'chip'}`, 'data-checksum': check.checksum ? 'ok' : 'wrong' }, check.checksum ? 'Checksum right' : 'Wrong checksum') : null,
      limit < reply.data.length ? h('span', { class: 'dim' }, `first ${limit} bytes drawn`) : null,
    ),
    hexTable(reply.data, `Message ${i + 1} of ${of}, ${reply.data.length} bytes`, check && !check.match ? { at: check.mismatchAt!, expected: check.expected! } : undefined, limit),
  );
}

const NO_ANSWER_LINES = 'Nothing came back within a second. Check the input port, the cable back from the device, and that the device answers SysEx (some need it switched on in a menu).';
const noAnswer = () => h('div', { class: 'answer', 'data-state': 'none' }, h('h5', {}, 'No answer'), h('p', { class: 'dim' }, NO_ANSWER_LINES));

/** One mode's answer: a one-line summary in a live region, and the details (hex tables) outside it. */
class AnswerArea {
  readonly summary: HTMLElement;
  readonly detail: HTMLElement;
  constructor(label: string, id: string) {
    this.summary = h('p', { class: 'sbx-summary', role: 'status', 'aria-live': 'polite', 'aria-label': label });
    this.detail = h('div', { class: 'sbx-result', id });
  }
  show(summary: string, ...detail: (HTMLElement | null)[]): void {
    this.summary.textContent = summary;
    this.detail.replaceChildren(...detail.filter((d): d is HTMLElement => d !== null));
  }
  clear(): void {
    this.show('');
  }
}

type Mode = 'recipe' | 'raw';

export class SandboxPanel {
  readonly section: HTMLElement;
  private readonly recipes: SandboxRecipe[];
  private key: string;
  private slot = '1';
  private bank = 0;
  /** Starts at the profile's device id; empty when it gives none, and the request waits for one to be typed. */
  private device: string;
  private raw = '';
  /** The raw text's parse, for the text it was made from: Send, the buttons and the parse line share it. */
  private rawParsed: { text: string; parse: RawParse; screen: { send: Uint8Array[]; refused: Uint8Array[] } } | null = null;
  /** A parse of the raw text is waiting for the input to settle. */
  private rawQueued = false;
  /** The exchange in flight and its mode; aborted by Stop, a port change, a recipe change or leaving the page. */
  private running: { mode: Mode; ctl: AbortController } | null = null;
  /** The last recipe read that fitted, to fill the write message shown (never sent). */
  private lastRead: { key: string; params: StorageParams; read: RecipeRead } | null = null;
  /** Ports the state line was last drawn for. */
  private drawnPorts: string | null = null;
  private disposed = false;

  private portLine = h('div', { class: 'sbx-ports' });
  private recipeFields = h('div', { class: 'fields' });
  private requestView = h('dd', { class: 'num', id: 'sbx-request' });
  private readBtn: HTMLButtonElement;
  private readStop: HTMLButtonElement;
  private recipeAnswer = new AnswerArea('Recipe answer', 'sbx-recipe-answer');
  private rawInput: HTMLTextAreaElement;
  private rawParse = h('div', { class: 'raw-parse', id: 'sbx-raw-parse' });
  private sendBtn: HTMLButtonElement;
  private sendStop: HTMLButtonElement;
  private rawAnswer = new AnswerArea('Raw answer', 'sbx-raw-answer');
  private writeView = h('div', { class: 'write-view' });

  constructor(
    private readonly p: DeviceProfile,
    private readonly options: SandboxOptions,
  ) {
    this.recipes = readableRecipes(p);
    this.key = this.recipes[0]?.key ?? '';
    const id = profileDeviceId(p);
    this.device = id === null ? '' : hex2(id);
    this.readBtn = h('button', { id: 'sbx-read', class: 'btn', type: 'button', onclick: () => void this.read() }, 'Send request');
    this.readStop = h('button', { id: 'sbx-read-stop', class: 'btn', type: 'button', hidden: true, onclick: () => this.stop('Stopped.') }, 'Stop');
    this.sendBtn = h('button', { id: 'sbx-send', class: 'btn', type: 'button', onclick: () => void this.sendRaw() }, 'Send');
    this.sendStop = h('button', { id: 'sbx-send-stop', class: 'btn', type: 'button', hidden: true, onclick: () => this.stop('Stopped.') }, 'Stop');
    this.rawInput = h('textarea', {
      id: 'sbx-raw',
      class: 'num',
      rows: 3,
      spellcheck: 'false',
      autocomplete: 'off',
      placeholder: 'F0 7E 7F 06 01 F7',
      // A multi-line insert (as by Playwright fill) can arrive as one input event per line: parsing on each would cost lines × text length.
      oninput: () => {
        this.raw = this.rawInput.value;
        if (this.rawQueued) return;
        this.rawQueued = true;
        (this.options.defer ?? nextTask)(() => {
          this.rawQueued = false;
          if (!this.disposed) this.updateRaw();
        });
      },
    });
    this.section = h(
      'section',
      { class: 'sec test sandbox', id: 'sec-sandbox', 'aria-labelledby': 'sec-sandbox-h' },
      h('h3', { id: 'sec-sandbox-h', tabindex: -1 }, 'SysEx sandbox'),
      h('p', { class: 'dim' }, 'Send a storage recipe’s dump request, or any SysEx message, and read the answer byte by byte. It uses the output and input chosen under MIDI in the top bar.'),
      this.portLine,
      h('div', { class: 'group', role: 'group', 'aria-label': 'Read with a storage recipe' }, h('h4', {}, 'Read with a storage recipe'), ...this.recipePart()),
      h(
        'div',
        { class: 'group', role: 'group', 'aria-label': 'Raw SysEx' },
        h('h4', {}, 'Raw SysEx'),
        h('div', { class: 'field wide' }, h('label', { for: 'sbx-raw' }, 'Messages to send (hex)'), this.rawInput),
        this.rawParse,
        h('p', { class: 'actions' }, this.sendBtn, this.sendStop),
        this.rawAnswer.summary,
        this.rawAnswer.detail,
      ),
      h('div', { class: 'group', role: 'group', 'aria-label': 'Write mode' }, h('h4', {}, 'Write mode'), ...this.writePart()),
    );
    this.drawRecipeFields();
    this.updateRequest();
    this.updateRaw();
    this.portsChanged();
  }

  /** After Test on the device changes its ports or channel: stops an exchange on old ports, redraws what changed. */
  portsChanged(): void {
    if (this.disposed) return;
    const ports = this.options.ports();
    const key = ports ? `${ports.output.id}|${ports.input.id}` : '';
    if (key !== this.drawnPorts) {
      this.drawnPorts = key;
      this.stop('Stopped: the ports changed.');
      this.portLine.replaceChildren(
        ports
          ? h(
              'p',
              { class: 'dim' },
              `Sends to ${ports.output.name}, replies from ${ports.input.name}.`,
              ports.output.kind === 'simulated' && this.recipes.length
                ? h(
                    'span',
                    { class: 'sim-note' },
                    ` Demo data: the demo device answers this profile’s recipes with made-up items (zeros, named ${simulatedName(0)} to ${simulatedName(SIMULATED_SLOTS - 1)} where a recipe has a name), not anything read from a real device.`,
                    profileDeviceId(this.p) === null ? ` This profile gives no device id, so the demo device answers to device id ${hex2(SIMULATED_DEVICE_ID)}, core’s simulated default.` : '',
                  )
                : null,
            )
          : inSection(stateCard({ heading: 'Choose the ports first', lines: ['Choose an output and an input for replies under MIDI in the top bar; the sandbox sends and listens through them.'], buttons: [{ label: 'Choose ports', onClick: () => this.options.openMidi() }], level: 4 }).el),
      );
    }
    this.updateRequest();
  }

  /** Aborts an exchange still waiting; its listener and timers go with it. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.running?.ctl.abort();
    this.running = null;
  }

  private current(): SandboxRecipe | undefined {
    return this.recipes.find((r) => r.key === this.key);
  }

  private area(mode: Mode): AnswerArea {
    return mode === 'recipe' ? this.recipeAnswer : this.rawAnswer;
  }

  /** Stops the exchange in flight and says so where its answer would have been. */
  private stop(why: string): void {
    const r = this.running;
    if (!r) return;
    r.ctl.abort();
    this.running = null;
    this.area(r.mode).show(why);
    this.settle(r.mode);
  }

  /** Starts an exchange in `mode`; both Send buttons stay disabled until it ends. */
  private begin(mode: Mode): AbortController {
    this.running?.ctl.abort();
    const ctl = new AbortController();
    this.running = { mode, ctl };
    this.area(mode).show('Waiting for replies, until the line is quiet for a second…');
    const sendFocused = document.activeElement === this.sendButton(mode);
    this.updateButtons();
    // The Send button just went disabled: keep the keyboard on this mode, on its Stop button.
    if (sendFocused) this.stopButton(mode).focus();
    return ctl;
  }

  /** Whether `ctl` is still the exchange in flight; ends it if so. */
  private end(ctl: AbortController): boolean {
    if (this.disposed || this.running?.ctl !== ctl) return false;
    const mode = this.running.mode;
    this.running = null;
    this.settle(mode);
    return true;
  }

  private sendButton(mode: Mode): HTMLButtonElement {
    return mode === 'recipe' ? this.readBtn : this.sendBtn;
  }

  private stopButton(mode: Mode): HTMLButtonElement {
    return mode === 'recipe' ? this.readStop : this.sendStop;
  }

  /** After an exchange in `mode` ends: buttons back, and focus that was on its Stop or Send goes to its Send button. */
  private settle(mode: Mode): void {
    const a = document.activeElement;
    const had = a === this.stopButton(mode) || a === this.sendButton(mode);
    this.updateButtons();
    if (had) this.sendButton(mode).focus();
  }

  // ---- recipe mode ----

  private recipePart(): HTMLElement[] {
    if (!this.recipes.length) {
      const files = (this.p.storage?.routes ?? []).some((r) => r.type === 'files');
      return [
        inSection(
          stateCard({
            heading: 'No SysEx storage recipes for this device',
            lines: [files ? 'Its profile keeps items as files on a card or drive, which are not read over MIDI.' : 'Its profile doesn’t say how to request a dump over SysEx yet.', 'Raw SysEx below still sends any message and shows what comes back.'],
            id: 'sbx-no-recipes',
            // Under the section's h3 (#7, 08:08 UTC).
            level: 4,
          }).el,
        ),
      ];
    }
    return [
      this.recipeFields,
      h('dl', { class: 'facts' }, h('dt', {}, 'Request'), this.requestView),
      h('p', { class: 'actions' }, this.readBtn, this.readStop),
      this.recipeAnswer.summary,
      this.recipeAnswer.detail,
    ];
  }

  private drawRecipeFields(): void {
    const r = this.current();
    if (!r) return;
    const focused = (document.activeElement as HTMLElement | null)?.id;
    const field = (id: string, label: string, el: HTMLElement) => h('div', { class: 'field' }, h('label', { for: id }, label), el);
    const recipeSel = h('select', { id: 'sbx-recipe' }, ...this.recipes.map((x) => h('option', { value: x.key }, x.label)));
    recipeSel.value = this.key;
    recipeSel.addEventListener('change', () => {
      if (this.running?.mode === 'recipe') this.stop('Stopped: the recipe changed.');
      else this.recipeAnswer.clear();
      this.key = recipeSel.value;
      this.slot = '1';
      this.bank = 0;
      this.drawRecipeFields();
      this.updateRequest();
    });
    const { banks, slots } = itemLayout(this.p, r.type);
    const fields: HTMLElement[] = [field('sbx-recipe', 'Recipe', recipeSel)];
    if (templateUses(r.recipe.request, 'slot')) {
      const slot = h('input', { id: 'sbx-slot', type: 'number', min: 1, ...(slots ? { max: slots } : {}), step: 1, value: this.slot });
      slot.addEventListener('input', () => {
        this.slot = slot.value;
        this.updateRequest();
      });
      fields.push(field('sbx-slot', slots ? `Slot (1–${slots})` : 'Slot', slot));
    } else fields.push(h('p', { class: 'dim field-note' }, 'This request has no slot: it reads the one item the device has for it.'));
    if (templateUses(r.recipe.request, 'bank')) {
      const bank = banks?.length
        ? h('select', { id: 'sbx-bank' }, ...banks.map((b, i) => h('option', { value: String(i) }, b)))
        : h('input', { id: 'sbx-bank', type: 'number', min: 1, step: 1, value: String(this.bank + 1) });
      bank.value = banks?.length ? String(this.bank) : String(this.bank + 1);
      bank.addEventListener(banks?.length ? 'change' : 'input', () => {
        this.bank = banks?.length ? Number(bank.value) : Number(bank.value) - 1;
        this.updateRequest();
      });
      fields.push(field('sbx-bank', 'Bank', bank));
    }
    if (templateUses(r.recipe.request, 'device') || templateUses(r.recipe.response, 'device')) {
      const dev = h('input', { id: 'sbx-device', class: 'num', type: 'text', maxlength: 2, size: 3, value: this.device, autocomplete: 'off', spellcheck: 'false' });
      dev.addEventListener('input', () => {
        this.device = dev.value;
        this.updateRequest();
      });
      fields.push(field('sbx-device', 'Device id (hex)', dev));
    }
    if (templateUses(r.recipe.request, 'channel')) fields.push(h('p', { class: 'dim field-note', id: 'sbx-channel' }, `Channel ${this.options.channel()}, as chosen in Test on the device.`));
    this.recipeFields.replaceChildren(...fields);
    if (focused) document.getElementById(focused)?.focus();
  }

  /** The values the request is filled with, or why they can't be used. */
  private params(): StorageParams | string {
    const r = this.current()!;
    const uses = (f: 'slot' | 'bank' | 'device') => templateUses(r.recipe.request, f) || templateUses(r.recipe.response, f);
    const out: StorageParams = { slot: 0, channel: this.options.channel() };
    if (uses('slot')) {
      const n = Number(this.slot);
      const { slots } = itemLayout(this.p, r.type);
      if (!/^\d+$/.test(this.slot.trim()) || n < 1 || (slots !== undefined && n > slots)) return slots ? `Choose a slot from 1 to ${slots}.` : 'Choose a slot from 1 up.';
      out.slot = n - 1;
    }
    if (uses('bank')) {
      if (!Number.isInteger(this.bank) || this.bank < 0) return 'Choose a bank from 1 up.';
      out.bank = this.bank;
    }
    if (uses('device')) {
      if (!this.device.trim()) return 'Type the device id: this profile’s Identity Reply doesn’t give it. It is one byte in hex, 00 to 7F.';
      if (!/^[0-7][0-9a-f]$/i.test(this.device.trim())) return 'The device id is one byte in hex, 00 to 7F.';
      out.deviceId = parseInt(this.device.trim(), 16);
    }
    return out;
  }

  /** The request as it will be sent, filled by core; a value that doesn't fit says so instead. */
  private request(): { params: StorageParams; bytes: Uint8Array } | string {
    const r = this.current();
    if (!r) return 'No recipe.';
    const params = this.params();
    if (typeof params === 'string') return params;
    try {
      return { params, bytes: fillStorageRequest(r.recipe, params) };
    } catch (e) {
      return e instanceof StorageRecipeError ? `The recipe can’t be filled: ${e.message}` : message(e);
    }
  }

  private updateRequest(): void {
    if (this.current()) {
      const req = this.request();
      if (typeof req === 'string') this.requestView.replaceChildren(h('span', { class: 'problem' }, req));
      else this.requestView.replaceChildren(formatBytes(req.bytes));
      const ch = document.getElementById('sbx-channel');
      if (ch && this.section.contains(ch)) ch.textContent = `Channel ${this.options.channel()}, as chosen in Test on the device.`;
      this.updateWrite();
    }
    this.updateButtons();
  }

  private updateButtons(): void {
    const ports = this.options.ports();
    const busy = this.running !== null;
    const noPorts = 'Choose an output and an input under MIDI in the top bar first';
    const waiting = 'Waiting for replies: stop it first';
    const set = (b: HTMLButtonElement, why: string) => {
      b.disabled = !!why;
      if (why) b.title = why;
      else b.removeAttribute('title');
    };
    const req = this.current() ? this.request() : 'No recipe.';
    set(this.readBtn, !ports ? noPorts : busy ? waiting : typeof req === 'string' ? req : '');
    set(this.sendBtn, !ports ? noPorts : busy ? waiting : this.screened().length === 0 ? 'Type at least one whole SysEx message, F0 … F7, that isn’t a write' : '');
    this.readStop.hidden = this.running?.mode !== 'recipe';
    this.sendStop.hidden = this.running?.mode !== 'raw';
  }

  private async read(): Promise<void> {
    const r = this.current();
    const ports = this.options.ports();
    const req = this.request();
    if (!r || !ports || typeof req === 'string' || this.running) return;
    this.lastRead = null;
    this.updateWrite();
    const ctl = this.begin('recipe');
    let read: RecipeRead;
    try {
      read = await readRecipe(ports, r.recipe, req.params, { clock: this.options.scheduler.clock, signal: ctl.signal });
    } catch (e) {
      if (ctl.signal.aborted || isAbort(e) || !this.end(ctl)) return;
      this.recipeAnswer.show(`Could not send the request: ${message(e)}`);
      return;
    }
    if (!this.end(ctl)) return;
    if (read.check && checkOk(read.check)) this.lastRead = { key: r.key, params: req.params, read };
    this.showRecipeAnswer(r, req.params, read);
    this.updateWrite();
  }

  private showRecipeAnswer(r: SandboxRecipe, params: StorageParams, read: RecipeRead): void {
    if (!read.check) {
      this.recipeAnswer.show('No answer.', noAnswer());
      return;
    }
    const c = read.check;
    const ok = checkOk(c);
    const { banks } = itemLayout(this.p, r.type);
    const allMatch = c.messages.every((m) => m.match);
    const name = c.name !== null ? c.name || '(empty)' : !r.recipe.name ? 'This recipe has no name location' : allMatch ? 'Not in the answer' : 'Not decoded: the answer doesn’t fit the recipe';
    const problems = checkProblems(c, read.replies.map((x) => x.data));
    const gaps = replyGaps(read.replies);
    const budget = new Budget();
    const blocks = read.replies.map((x, i) => messageBlock(i, read.replies.length, x, gaps[i], budget, c.messages[i]));
    this.recipeAnswer.show(
      `${ok ? 'Fits the recipe' : 'Doesn’t fit the recipe'} · ${plural(read.replies.length, 'message')} · ${problems.length ? plural(problems.length, 'problem') : 'no problems'}`,
      h(
        'div',
        { class: 'answer', 'data-state': ok ? 'ok' : 'problem' },
        h('p', {}, ok ? h('span', { class: 'status badge', 'data-verdict': 'ok' }, 'Fits the recipe') : h('span', { class: 'status chip', 'data-verdict': 'problem' }, 'Doesn’t fit the recipe')),
        h(
          'dl',
          { class: 'facts' },
          h('dt', {}, 'Slot'),
          h('dd', { class: 'num', id: 'sbx-slot-read' }, templateUses(r.recipe.request, 'slot') ? String(params.slot + 1) : 'None in this request'),
          ...(params.bank !== undefined ? [h('dt', {}, 'Bank'), h('dd', {}, banks?.[params.bank] ?? String(params.bank + 1))] : []),
          h('dt', {}, 'Name'),
          h('dd', { id: 'sbx-name', class: c.name !== null ? 'num' : 'dim' }, name),
          h('dt', {}, 'Messages'),
          h('dd', { class: 'num' }, `${read.replies.length} of ${r.recipe.messages ?? 1}`),
        ),
        problems.length ? h('ul', { class: 'problems', 'aria-label': 'Problems' }, ...problems.map((x) => h('li', {}, x))) : null,
        budget.note(),
        ...blocks,
      ),
    );
  }

  // ---- raw mode ----

  /** The typed messages that may be sent: whole SysEx messages that aren't writes by this profile's recipes. */
  private screened(): Uint8Array[] {
    const { parse, screen } = this.parsedRaw();
    return parse.error ? [] : screen.send;
  }

  /** The raw text parsed and screened, made again only when the text changed. */
  private parsedRaw(): { parse: RawParse; screen: { send: Uint8Array[]; refused: Uint8Array[] } } {
    if (this.rawParsed?.text !== this.raw) {
      const parse = parseRaw(this.raw);
      this.rawParsed = { text: this.raw, parse, screen: parse.error ? { send: [], refused: [] } : screenRaw(this.p, parse.messages) };
    }
    return this.rawParsed;
  }

  private updateRaw(): void {
    const { parse, screen } = this.parsedRaw();
    const out: HTMLElement[] = [];
    if (parse.error) out.push(h('p', { class: 'problem', role: 'alert' }, parse.error));
    else {
      const { send, refused } = screen;
      const n = send.length;
      out.push(h('p', { class: 'dim' }, n ? `${plural(n, 'SysEx message')} to send, each waiting for its replies.` : 'Nothing to send yet: type whole SysEx messages, F0 … F7.'));
      if (parse.stray.length)
        out.push(
          h(
            'p',
            { class: 'problem', id: 'sbx-stray' },
            'Stray bytes, not sent: ',
            h('span', { class: 'num' }, formatBytes(parse.stray)),
            ` (${plural(parse.stray.length, 'byte')} outside a whole F0 … F7 message).`,
          ),
        );
      for (const m of refused) out.push(h('p', { class: 'problem sbx-refused' }, 'Write message, not sent: ', h('span', { class: 'num' }, formatBytes(m)), ' (write mode is off).'));
    }
    this.rawParse.replaceChildren(...out);
    this.updateButtons();
  }

  private async sendRaw(): Promise<void> {
    const ports = this.options.ports();
    const send = this.screened();
    if (!ports || !send.length || this.running) return;
    const ctl = this.begin('raw');
    let done: RawExchange[];
    try {
      done = await sendRaw(ports, send, { clock: this.options.scheduler.clock, signal: ctl.signal });
    } catch (e) {
      if (ctl.signal.aborted || isAbort(e) || !this.end(ctl)) return;
      this.rawAnswer.show(`Could not send: ${message(e)}`);
      return;
    }
    if (!this.end(ctl)) return;
    const budget = new Budget();
    const replies = done.reduce((n, x) => n + x.replies.length, 0);
    const blocks = done.map((x, i) => rawAnswer(x, i, done.length, budget));
    this.rawAnswer.show(`${plural(done.length, 'message')} sent · ${replies ? plural(replies, 'reply', 'replies') : 'no answer'}`, budget.note(), ...blocks);
  }

  // ---- write mode ----

  private writePart(): HTMLElement[] {
    const sw = h('input', { id: 'sbx-write', type: 'checkbox', role: 'switch', disabled: true, 'aria-describedby': 'sbx-write-why' });
    return [
      h('label', { class: 'switch', for: 'sbx-write' }, sw, h('span', {}, 'Write mode'), h('span', { class: 'status chip' }, 'Off')),
      h('p', { class: 'dim', id: 'sbx-write-why' }, WRITE_OFF_REASON),
      this.writeView,
    ];
  }

  /** The current recipe's write message, filled where it can be: shown, never sent. */
  private updateWrite(): void {
    const r = this.current();
    if (!r) {
      this.writeView.replaceChildren();
      return;
    }
    if (!r.recipe.write) {
      this.writeView.replaceChildren(h('p', { class: 'dim' }, 'This recipe has no write message.'));
      return;
    }
    const req = this.request();
    let shown: string;
    let note: string;
    const last = this.lastRead && this.lastRead.key === r.key && typeof req !== 'string' && JSON.stringify(this.lastRead.params) === JSON.stringify(req.params) ? this.lastRead : null;
    try {
      if (typeof req === 'string') throw new StorageRecipeError(req);
      const data = last ? decodeStorageItem(r.recipe, last.read.replies.map((x) => x.data)) : undefined;
      shown = formatBytes(fillStorageWrite(r.recipe, req.params, data));
      note = last ? 'Filled with the item just read. Shown only: it is never sent.' : 'Shown only: it is never sent.';
    } catch {
      shown = r.recipe.write;
      note = r.recipe.write.includes('{data}') ? 'The template; {data} fills in after a read that fits the recipe. Shown only: it is never sent.' : 'The template. Shown only: it is never sent.';
    }
    this.writeView.replaceChildren(h('dl', { class: 'facts' }, h('dt', {}, 'Write message'), h('dd', { class: 'num', id: 'sbx-write-msg' }, shown)), h('p', { class: 'dim' }, note));
  }
}

function rawAnswer(x: RawExchange, i: number, of: number, budget: Budget): HTMLElement {
  const gaps = replyGaps(x.replies);
  return h(
    'div',
    { class: 'answer', role: 'group', 'aria-label': of > 1 ? `Answer to message ${i + 1}` : 'Answer' },
    h('p', {}, h('span', { class: 'dim' }, 'Sent '), h('span', { class: 'num' }, formatBytes(x.sent))),
    x.replies.length
      ? h('div', {}, h('h5', {}, plural(x.replies.length, 'reply', 'replies')), ...x.replies.map((r, j) => messageBlock(j, x.replies.length, r, gaps[j], budget)))
      : noAnswer(),
  );
}
