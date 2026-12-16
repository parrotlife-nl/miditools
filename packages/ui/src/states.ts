/**
 * State card, notice bar and loading line (ui-conventions §3.7; DESIGN.md, Components). A state that blocks the work
 * is a card in the main area; one the work goes on through is a notice in the shell's notice slot; one that needs
 * nothing goes to the status bar (`shell.say`), not here.
 */
import { h } from './dom';
import './states.css';

// ---------------------------------------------------------------------------------------------------- state card

export interface StateButton {
  label: string;
  onClick: () => void;
  /** For the tool's own tests. */
  id?: string;
  title?: string;
  disabled?: boolean;
}

export interface StateCardContent {
  /** What is true: `No MIDI devices found`. */
  heading: string;
  /** What it means and what to do, one short sentence or two each. */
  lines?: readonly string[];
  /** What to check, in order, as a list after the lines (Timing's checks). Lines and checks together: one to three. */
  checks?: readonly string[];
  /** At most two; the first is the primary button. */
  buttons?: readonly StateButton[];
  /** Id of the card element, for the tool's own tests. */
  id?: string;
  /**
   * The heading level, from where the card sits (one h1 per page): 2 when it fills the main area, 3 inside a section
   * headed h2, 4 inside one headed h3. Set when the card is made; a card doesn't move between those places.
   */
  level?: 2 | 3 | 4;
}

export interface StateCardReading {
  heading: string;
  lines: string[];
  checks: string[];
  buttons: { label: string; primary: boolean; disabled: boolean }[];
}

export interface StateCard {
  /**
   * What the tool puts in the main area, or wherever the state belongs: a `.mt-state-host` that fills its container
   * and centres the card both ways; a card taller than the container starts at the top and the container scrolls.
   */
  readonly el: HTMLElement;
  /** The `.mt-state` card itself. */
  readonly card: HTMLElement;
  /**
   * Changes the card in place: only text that differs is written and the buttons are kept, so a tool can call it on
   * every progress tick without moving focus or making a screen reader read unchanged text again.
   */
  update(content: StateCardContent): void;
  /** Focus the heading: after an action that replaced the main area with this card (ui-conventions §4). */
  focus(): void;
  readonly test: { read(): StateCardReading };
  /** Removes the card and its listeners. */
  dispose(): void;
}

const MAX_LINES = 3;
const MAX_BUTTONS = 2;

function checkCard(c: StateCardContent, level?: 2 | 3 | 4): void {
  // update() may leave the level out; only another level is refused.
  if (level !== undefined && c.level !== undefined && c.level !== level) throw new RangeError(`stateCard: the level is ${level}, set when the card was made`);
  const n = (c.lines?.length ?? 0) + (c.checks?.length ?? 0);
  if (n < 1 || n > MAX_LINES) throw new RangeError(`stateCard: ${n} lines and checks; a card has one to three`);
  if ((c.buttons?.length ?? 0) > MAX_BUTTONS) throw new RangeError(`stateCard: ${c.buttons!.length} buttons; a card has at most two`);
}

/** Sets a node's text only when it changed, so an unchanged node is never touched. */
function setText(el: HTMLElement, text: string): void {
  if (el.textContent !== text) el.textContent = text;
}

/** Sets or removes an attribute only when it changed (null removes). */
function setAttr(el: HTMLElement, name: string, value: string | null): void {
  if (el.getAttribute(name) === value) return;
  if (value === null) el.removeAttribute(name);
  else el.setAttribute(name, value);
}

/** Makes `parent` hold exactly `texts.length` children of `tag`, reusing the ones it has. */
function syncTexts(parent: HTMLElement, tag: 'p' | 'li', cls: string, texts: readonly string[]): void {
  while (parent.children.length > texts.length) parent.lastElementChild!.remove();
  texts.forEach((t, i) => {
    const el = (parent.children[i] as HTMLElement | undefined) ?? parent.appendChild(h(tag, { class: cls }));
    setText(el, t);
  });
}

let cardIds = 0;

/**
 * A state card (ui-conventions §3.7): heading, one to three short lines or checks, at most two buttons, primary first.
 *
 * The card is a region named by its heading, not a live region: it blocks the work, so it usually appears after an
 * action, and focus goes to its heading (`focus()`), which reads it once. A live region would read the whole card
 * again on every in-place update. A card that appears with no action (Timing's run states during a run) is in an
 * area the tool already announces from, or gets a notice or status-bar message saying it changed.
 */
export function stateCard(content: StateCardContent): StateCard {
  checkCard(content);
  const level = content.level ?? 2;
  const headingId = `mt-state-h${++cardIds}`;
  const heading = h(`h${level}` as 'h2' | 'h3' | 'h4', { class: 'mt-state-heading', id: headingId, tabindex: -1 });
  const lines = h('div', { class: 'mt-state-lines' });
  const checks = h('ul', { class: 'mt-state-checks' });
  const actions = h('div', { class: 'mt-state-actions' });
  const card = h('section', { class: 'mt-state', 'aria-labelledby': headingId }, heading, lines, checks, actions);
  // The card centres itself in a host of its own, so the container's layout stays as it is for other content.
  const el = h('div', { class: 'mt-state-host' }, card);
  const ac = new AbortController();
  // Each button calls whatever its slot holds now, so update() can swap handlers without replacing the button.
  let handlers: (() => void)[] = [];

  function update(c: StateCardContent): void {
    checkCard(c, level);
    setAttr(card, 'id', c.id ?? null);
    setText(heading, c.heading);
    syncTexts(lines, 'p', 'mt-state-line', c.lines ?? []);
    setAttr(lines, 'hidden', c.lines?.length ? null : '');
    syncTexts(checks, 'li', 'mt-state-check', c.checks ?? []);
    setAttr(checks, 'hidden', c.checks?.length ? null : '');

    const want = c.buttons ?? [];
    const lost = actions.contains(document.activeElement) && actions.children.length > want.length;
    while (actions.children.length > want.length) actions.lastElementChild!.remove();
    // Focus was on a button that is gone: the heading keeps it inside the card instead of dropping it to the page.
    if (lost && !actions.contains(document.activeElement)) heading.focus();
    handlers = want.map((b) => b.onClick);
    want.forEach((b, i) => {
      let btn = actions.children[i] as HTMLButtonElement | undefined;
      if (!btn) {
        btn = h('button', { type: 'button', class: i === 0 ? 'btn primary' : 'btn' });
        btn.addEventListener('click', () => handlers[i]?.(), { signal: ac.signal });
        actions.append(btn);
      }
      setText(btn, b.label);
      setAttr(btn, 'id', b.id ?? null);
      setAttr(btn, 'title', b.title ?? null);
      setAttr(btn, 'disabled', b.disabled ? '' : null);
    });
    setAttr(actions, 'hidden', want.length ? null : '');
  }

  update(content);
  return {
    el,
    card,
    update,
    focus: () => heading.focus(),
    test: {
      read: () => ({
        heading: heading.textContent ?? '',
        lines: lines.hidden ? [] : [...lines.children].map((p) => p.textContent ?? ''),
        checks: checks.hidden ? [] : [...checks.children].map((li) => li.textContent ?? ''),
        buttons: [...actions.children].map((b, i) => ({ label: b.textContent ?? '', primary: i === 0, disabled: (b as HTMLButtonElement).disabled })),
      }),
    },
    dispose() {
      ac.abort();
      handlers = [];
      el.remove();
    },
  };
}

// ---------------------------------------------------------------------------------------------------- notice bar

export type NoticeKind = 'problem' | 'info';

export interface Notice {
  /** Names the state, so the tool can clear exactly this one when it ends: `clock-lost`. */
  id: string;
  kind: NoticeKind;
  /** The state, shown in bold first: `Clock lost.` */
  state: string;
  /** One sentence after it. */
  text: string;
  /** Small buttons before Dismiss; at most two, the line has room for no more. */
  actions?: readonly StateButton[];
  /** Called after the user pressed Dismiss. */
  onDismiss?: () => void;
}

export interface NoticeReading {
  id: string;
  kind: NoticeKind;
  state: string;
  text: string;
  actions: string[];
}

export interface NoticeBar {
  /**
   * Shows the notice, replacing the one showing. The same content again changes nothing in the page (only its
   * handlers), so a tool may call it on every state change without the live region repeating itself. A notice the
   * user dismissed stays away while the same content is shown again, until another notice or a clear.
   */
  show(notice: Notice): void;
  /** The state ended: clears the notice if it is `id`'s (any notice without an id). */
  clear(id?: string): void;
  /** The id of the notice showing, or null. */
  current(): string | null;
  readonly test: {
    /** What the notice says, as shown, or null when none shows. */
    read(): NoticeReading | null;
    /** Presses Dismiss. */
    dismiss(): void;
  };
  /** Clears the notice and forgets the slot. */
  dispose(): void;
}

const MAX_ACTIONS = 2;
const bars = new WeakMap<HTMLElement, NoticeBar>();

const noticeKey = (n: Notice) => JSON.stringify([n.id, n.kind, n.state, n.text, (n.actions ?? []).map((a) => [a.label, a.id ?? '', a.title ?? '', Boolean(a.disabled)])]);

/**
 * The notice bar bound to a notice slot, normally the shell's (`shell.notice`, itself the polite live region). One per
 * slot: every call with the same slot returns the same bar, so the tool and its tests share it.
 */
export function noticeBar(slot: HTMLElement): NoticeBar {
  const known = bars.get(slot);
  if (known) return known;

  let shown: { notice: Notice; key: string; el: HTMLElement; ac: AbortController } | null = null;
  let dismissed: { key: string; id: string } | null = null;
  let actionHandlers: (() => void)[] = [];
  let onDismiss: (() => void) | undefined;

  /** Removes the notice; returns whether it held focus. */
  function remove(): boolean {
    if (!shown) return false;
    const hadFocus = shown.el.contains(document.activeElement);
    shown.ac.abort();
    shown.el.remove();
    shown = null;
    actionHandlers = [];
    onDismiss = undefined;
    return hadFocus;
  }

  /**
   * Focus never falls to the page: it goes to the main area, which comes after the notice in the tab order. Below
   * 1100px a panel's tab may hide the main area; then the selected tab, which is always visible, takes it.
   */
  function focusAfter(): void {
    const shell = slot.closest<HTMLElement>('.mt-shell');
    if (!shell) return;
    const mainHidden = shell.hasAttribute('data-narrow') && shell.dataset.tab !== 'main';
    const target = mainHidden ? shell.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]') : shell.querySelector<HTMLElement>('main');
    target?.focus();
  }

  function dismiss(): void {
    if (!shown) return;
    const done = onDismiss;
    dismissed = { key: shown.key, id: shown.notice.id };
    if (remove()) focusAfter();
    done?.();
  }

  function build(n: Notice): HTMLElement {
    const ac = new AbortController();
    const sentence = `${n.state} ${n.text}`;
    const el = h(
      'div',
      { class: 'mt-notice', 'data-kind': n.kind, 'data-notice-id': n.id },
      // The whole sentence as a title: a narrow window cuts the one line short.
      h('p', { class: 'mt-notice-text', title: sentence }, h('strong', { class: 'mt-notice-state' }, n.state), ' ', h('span', { class: 'mt-notice-sentence' }, n.text)),
    );
    (n.actions ?? []).forEach((a, i) => {
      const b = h('button', { type: 'button', class: 'btn small mt-notice-action', id: a.id, title: a.title, disabled: a.disabled }, a.label);
      b.addEventListener('click', () => actionHandlers[i]?.(), { signal: ac.signal });
      el.append(b);
    });
    const dismissBtn = h('button', { type: 'button', class: 'btn small mt-notice-dismiss' }, 'Dismiss');
    dismissBtn.addEventListener('click', dismiss, { signal: ac.signal });
    el.append(dismissBtn);
    shown = { notice: n, key: noticeKey(n), el, ac };
    return el;
  }

  const bar: NoticeBar = {
    show(n) {
      if ((n.actions?.length ?? 0) > MAX_ACTIONS) throw new RangeError(`showNotice: ${n.actions!.length} actions; a notice has at most two`);
      const key = noticeKey(n);
      if (key === dismissed?.key) return;
      dismissed = null;
      if (shown?.key !== key) {
        const hadFocus = remove();
        slot.append(build(n));
        // The newer notice takes the place of the one holding focus, so focus stays in the notice bar.
        if (hadFocus) shown!.el.querySelector<HTMLElement>('button:not(:disabled)')?.focus();
      }
      shown!.notice = n;
      actionHandlers = (n.actions ?? []).map((a) => a.onClick);
      onDismiss = n.onDismiss;
    },
    clear(id) {
      // The state ended, so a later return of it is news again, even if its notice was dismissed.
      if (id === undefined || dismissed?.id === id) dismissed = null;
      if (shown && (id === undefined || shown.notice.id === id) && remove()) focusAfter();
    },
    current: () => shown?.notice.id ?? null,
    test: {
      read() {
        if (!shown) return null;
        const el = shown.el;
        return {
          id: el.dataset.noticeId ?? '',
          kind: el.dataset.kind as NoticeKind,
          state: el.querySelector('.mt-notice-state')?.textContent ?? '',
          text: el.querySelector('.mt-notice-sentence')?.textContent ?? '',
          actions: [...el.querySelectorAll('.mt-notice-action')].map((b) => b.textContent ?? ''),
        };
      },
      dismiss,
    },
    dispose() {
      if (remove()) focusAfter();
      dismissed = null;
      bars.delete(slot);
    },
  };
  bars.set(slot, bar);
  return bar;
}

/** Shows a notice in the slot (normally `shell.notice`), replacing the one showing; returns the slot's bar. */
export function showNotice(slot: HTMLElement, notice: Notice): NoticeBar {
  const bar = noticeBar(slot);
  bar.show(notice);
  return bar;
}

// ---------------------------------------------------------------------------------------------------- loading line

/** The timer a loading line waits with; tests pass their own, so they never wait on real time. */
export interface LoadingTimer {
  set(fn: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

const realTimer: LoadingTimer = {
  set: (fn, ms) => setTimeout(fn, ms),
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export interface LoadingLine {
  /** Loading finished: removes the line, or stops it from ever showing. */
  done(): void;
}

/** Loading shows only when it takes longer than this (DESIGN.md, Components). */
export const LOADING_DELAY_MS = 300;

/**
 * A line of text in the area that is loading (`Loading the engraver…`), appended to `area` after 300 ms only, so a fast
 * load shows nothing (ui-conventions §3.7). Never a spinner.
 */
export function loadingLine(area: HTMLElement, text: string, timer: LoadingTimer = realTimer): LoadingLine {
  let line: HTMLElement | null = null;
  let handle: unknown = timer.set(() => {
    handle = null;
    line = area.appendChild(h('p', { class: 'mt-loading' }, text));
  }, LOADING_DELAY_MS);
  return {
    done() {
      if (handle !== null) timer.clear(handle);
      handle = null;
      line?.remove();
      line = null;
    },
  };
}

// ---------------------------------------------------------------------------------------------------- designed states

/*
 * Core §7's designed states whose wording ui-conventions §3.7 and §3.2 pin. The tool-specific parts are parameters.
 * Permission refused is not here: its notice (§3.7, when a take was waiting) comes with the MIDI chip (§8.0 #2), which
 * detects the refusal.
 */

/** Live tools before a first result: `No MIDI devices found`. The tool adds its demo button. */
export const noMidiDevicesCard = (buttons?: readonly StateButton[]): StateCardContent => ({
  heading: 'No MIDI devices found',
  lines: ['Plug one in: the list updates by itself. Or try the demo.'],
  buttons,
});

/** Tools that need Web MIDI (Timing's real ports, Librarian's backups). `stillWorks` says what works here anyway. */
export const noWebMidiCard = (stillWorks: string, buttons?: readonly StateButton[]): StateCardContent => ({
  heading: 'Web MIDI is not available in this browser',
  lines: ['Safari and iPhone/iPad have no Web MIDI. Open this page in Chrome, Edge or Firefox to use your devices.', stillWorks],
  buttons,
});

/** `meanwhile` is what the tool does until the clock is back (Score: `Still recording at the last tempo.`). */
export const clockLostNotice = (port: string, meanwhile: string): Notice => ({
  id: 'clock-lost',
  kind: 'problem',
  state: 'Clock lost.',
  text: `No MIDI clock from ${port} for half a second. ${meanwhile}`,
});

export const nothingComingInNotice = (): Notice => ({
  id: 'nothing-coming-in',
  kind: 'problem',
  state: 'Nothing coming in.',
  text: 'Check the cable, that the device sends MIDI out, and its MIDI channel.',
});

/** `tool` is the tool's name, whose settings hold the delete: `Export what you want to keep, then delete it in Timing settings.` */
export const storageNearlyFullNotice = (tool: string): Notice => ({
  id: 'storage-nearly-full',
  kind: 'problem',
  state: 'Storage nearly full.',
  text: `Export what you want to keep, then delete it in ${tool} settings.`,
});

/** `then` is what happened or what to do (Practice: `The take was stopped and not judged.`). */
export const unpluggedNotice = (name: string, then: string): Notice => ({
  id: 'unplugged',
  kind: 'problem',
  state: `${name} was unplugged.`,
  text: then,
});
