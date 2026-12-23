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

/** A card action that goes somewhere: an `a.btn`, so middle-click and "Open in new tab" work. */
export interface StateLink {
  label: string;
  href: string;
  /** For the tool's own tests. */
  id?: string;
  title?: string;
}

/** A card's button or link action. */
export type StateAction = StateButton | StateLink;

/** §3.8's plain-text link under the buttons (`Use your own device`): it does something on the page, so it is a button. */
export interface StateTextLink {
  label: string;
  onClick: () => void;
  /** For the tool's own tests. */
  id?: string;
}

export interface StateCardContent {
  /** What is true: `No MIDI devices found`. */
  heading: string;
  /** What it means and what to do, one short sentence or two each. */
  lines?: readonly string[];
  /** What to check, in order, as a list after the lines (Timing's checks). */
  checks?: readonly string[];
  /**
   * Numbered steps, an `ol` (§3.8's start card: each one sentence naming the control by its label). Lines, checks and
   * steps together: one to three.
   */
  steps?: readonly string[];
  /** At most two; the first is the primary one. A `{ label, href }` action is a link styled as a button. */
  buttons?: readonly StateAction[];
  /** The plain-text link under the buttons (§3.8: `Use your own device`); it is not one of the two buttons. */
  link?: StateTextLink;
  /** One dim line at the end (§3.8: `You can also drop a .mid file anywhere on this page.`). */
  note?: string;
  /** Id of the card element, for the tool's own tests. */
  id?: string;
  /**
   * The heading level, from where the card sits (one h1 per page): 2 when it fills the main area, 3 inside a section
   * headed h2, 4 inside one headed h3. Set when the card is made; a card doesn't move between those places.
   */
  level?: 2 | 3 | 4;
  /**
   * `'status'`: the card is a polite live region (`role="status"` on `el`), for a card that changes with no action of
   * the user's (a device unplugged, a refusal), which focus on its heading would not read. Changed text is read; text
   * that stays is not. A region that arrives already filled is not read by every screen reader, so keep the card in
   * the page and update() it. Set when the card is made, like the level.
   */
  role?: 'status';
  /**
   * `'fill'` (default): the host fills its container and centres the card, for a state that is the whole area.
   * `'inline'`: among a page's other sections (Timing's start card under its test name), the host takes only the card's
   * height and the card starts at the column's left, at its full width up to 560px. Set when the card is made.
   */
  placement?: 'fill' | 'inline';
}

export interface StateCardReading {
  heading: string;
  lines: string[];
  checks: string[];
  /** Only when the card has steps. */
  steps?: string[];
  /** `href` only on a link action. */
  buttons: { label: string; primary: boolean; disabled: boolean; href?: string }[];
  /** The text link's label, only when there is one. */
  link?: string;
  /** Only when there is a note. */
  note?: string;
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

function checkCard(c: StateCardContent, made?: { level: 2 | 3 | 4; role: 'status' | undefined; placement: 'fill' | 'inline' }): void {
  // update() may leave the level and role out; only another one is refused.
  if (made && c.level !== undefined && c.level !== made.level) throw new RangeError(`stateCard: the level is ${made.level}, set when the card was made`);
  if (made && c.role !== undefined && c.role !== made.role) throw new RangeError(`stateCard: the role is set when the card is made`);
  if (made && c.placement !== undefined && c.placement !== made.placement) throw new RangeError(`stateCard: the placement is set when the card is made`);
  const n = (c.lines?.length ?? 0) + (c.checks?.length ?? 0) + (c.steps?.length ?? 0);
  if (n < 1 || n > MAX_LINES) throw new RangeError(`stateCard: ${n} lines, checks and steps; a card has one to three`);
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
 * A state card (ui-conventions §3.7, §3.8): heading, one to three short lines, checks or numbered steps, at most two
 * buttons (primary first), then an optional text link and a dim note line.
 *
 * The card is a region named by its heading, and by default not a live region: it blocks the work, so it usually
 * appears after an action, and focus goes to its heading (`focus()`), which reads it once. A card that appears with
 * no action takes `role: 'status'`, or sits in an area the tool already announces from.
 */
export function stateCard(content: StateCardContent): StateCard {
  checkCard(content);
  const made = { level: content.level ?? 2, role: content.role, placement: content.placement ?? 'fill' };
  const headingId = `mt-state-h${++cardIds}`;
  const heading = h(`h${made.level}` as 'h2' | 'h3' | 'h4', { class: 'mt-state-heading', id: headingId, tabindex: -1 });
  const lines = h('div', { class: 'mt-state-lines' });
  const checks = h('ul', { class: 'mt-state-checks' });
  const steps = h('ol', { class: 'mt-state-steps' });
  const actions = h('div', { class: 'mt-state-actions' });
  // The link and the note are in the card only while it has them.
  const link = h('button', { type: 'button', class: 'mt-state-link' });
  const note = h('p', { class: 'mt-state-note' });
  const card = h('section', { class: 'mt-state', 'aria-labelledby': headingId }, heading, lines, checks, steps, actions);
  // The card centres itself in a host of its own, so the container's layout stays as it is for other content. The
  // host is the live region, so the card stays a region named by its heading.
  const el = h('div', { class: made.placement === 'inline' ? 'mt-state-host mt-state-host-inline' : 'mt-state-host', role: made.role });
  el.append(card);
  const ac = new AbortController();
  // Each button calls whatever its slot holds now, so update() can swap handlers without replacing the button.
  let handlers: ((() => void) | undefined)[] = [];
  let onLink: (() => void) | undefined;
  link.addEventListener('click', () => onLink?.(), { signal: ac.signal });

  function makeAction(i: number, isLink: boolean): HTMLElement {
    const cls = i === 0 ? 'btn primary' : 'btn';
    if (isLink) return h('a', { class: cls });
    const btn = h('button', { type: 'button', class: cls });
    btn.addEventListener('click', () => handlers[i]?.(), { signal: ac.signal });
    return btn;
  }

  function update(c: StateCardContent): void {
    checkCard(c, made);
    setAttr(card, 'id', c.id ?? null);
    setText(heading, c.heading);
    syncTexts(lines, 'p', 'mt-state-line', c.lines ?? []);
    setAttr(lines, 'hidden', c.lines?.length ? null : '');
    syncTexts(checks, 'li', 'mt-state-check', c.checks ?? []);
    setAttr(checks, 'hidden', c.checks?.length ? null : '');
    syncTexts(steps, 'li', 'mt-state-step', c.steps ?? []);
    setAttr(steps, 'hidden', c.steps?.length ? null : '');

    const want = c.buttons ?? [];
    const focused = document.activeElement;
    const lost = (actions.contains(focused) && actions.children.length > want.length) || (focused === link && !c.link);
    while (actions.children.length > want.length) actions.lastElementChild!.remove();
    handlers = want.map((b) => ('href' in b ? undefined : b.onClick));
    want.forEach((b, i) => {
      const isLink = 'href' in b;
      let slot = actions.children[i] as HTMLElement | undefined;
      // A slot that turns from a button into a link, or back, needs the other element; focus moves with it.
      let refocus = false;
      if (slot && (slot.tagName === 'A') !== isLink) {
        const next = makeAction(i, isLink);
        refocus = slot === document.activeElement;
        slot.replaceWith(next);
        slot = next;
      }
      if (!slot) slot = actions.appendChild(makeAction(i, isLink));
      setText(slot, b.label);
      setAttr(slot, 'id', b.id ?? null);
      setAttr(slot, 'title', b.title ?? null);
      if (isLink) setAttr(slot, 'href', b.href);
      else setAttr(slot, 'disabled', b.disabled ? '' : null);
      // After its href: a link without one takes no focus.
      if (refocus) slot.focus();
    });
    setAttr(actions, 'hidden', want.length ? null : '');

    onLink = c.link?.onClick;
    if (c.link) {
      setText(link, c.link.label);
      setAttr(link, 'id', c.link.id ?? null);
      if (link.parentElement !== card) actions.after(link);
    } else link.remove();
    if (c.note) {
      setText(note, c.note);
      if (note.parentElement !== card) card.append(note);
    } else note.remove();
    // Focus was on a control that is gone: the heading keeps it inside the card instead of dropping it to the page.
    if (lost && !card.contains(document.activeElement)) heading.focus();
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
        ...(steps.hidden ? {} : { steps: [...steps.children].map((li) => li.textContent ?? '') }),
        buttons: [...actions.children].map((b, i) =>
          b instanceof HTMLAnchorElement
            ? { label: b.textContent ?? '', primary: i === 0, disabled: false, href: b.getAttribute('href') ?? '' }
            : { label: b.textContent ?? '', primary: i === 0, disabled: (b as HTMLButtonElement).disabled },
        ),
        ...(link.parentElement ? { link: link.textContent ?? '' } : {}),
        ...(note.parentElement ? { note: note.textContent ?? '' } : {}),
      }),
    },
    dispose() {
      ac.abort();
      handlers = [];
      onLink = undefined;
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

export interface ShowNoticeOptions {
  /**
   * The state happened again (a `Try again` that failed the same way): the notice is said again even when it is
   * showing with the same content, and comes back if the user dismissed it.
   */
  again?: boolean;
}

export interface NoticeBar {
  /**
   * Shows the notice, replacing the one showing. The same content again changes nothing in the page (only its
   * handlers), so a tool may call it on every state change without the live region repeating itself. A notice the
   * user dismissed stays away while the same content is shown again, until another notice or a clear. With
   * `again`, the same content is put in the page as new nodes, which the live region reads again.
   */
  show(notice: Notice, opts?: ShowNoticeOptions): void;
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
    show(n, opts) {
      if ((n.actions?.length ?? 0) > MAX_ACTIONS) throw new RangeError(`showNotice: ${n.actions!.length} actions; a notice has at most two`);
      const key = noticeKey(n);
      if (key === dismissed?.key && !opts?.again) return;
      dismissed = null;
      // A live region reads nodes that are added, not text set to what it already was: a repeat needs new nodes.
      if (shown?.key !== key || opts?.again) {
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
export function showNotice(slot: HTMLElement, notice: Notice, opts?: ShowNoticeOptions): NoticeBar {
  const bar = noticeBar(slot);
  bar.show(notice, opts);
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
