// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  LOADING_DELAY_MS, clockLostNotice, loadingLine, mountAppShell, noMidiDevicesCard, noWebMidiCard, noticeBar, nothingComingInNotice, showNotice,
  stateCard, storageNearlyFullNotice, unpluggedNotice, type LoadingTimer, type Notice, type StateCard,
} from '@miditools/ui';

let host: HTMLElement;
const cards: StateCard[] = [];
beforeEach(() => {
  localStorage.clear();
  host = document.createElement('div');
  document.body.replaceChildren(host);
});
afterEach(() => {
  cards.splice(0).forEach((c) => c.dispose());
});

const card = (...args: Parameters<typeof stateCard>) => {
  const c = stateCard(...args);
  cards.push(c);
  host.append(c.el);
  return c;
};
const buttons = (el: HTMLElement) => [...el.querySelectorAll('button')];
/** Records every change under el from now on; read it with takeRecords(). */
const watch = (el: HTMLElement) => {
  const mo = new MutationObserver(() => {});
  mo.observe(el, { subtree: true, childList: true, characterData: true, attributes: true });
  return mo;
};

describe('stateCard', () => {
  it('inside a section headed h3 its heading is an h4', () => {
    const c = stateCard({ heading: 'Nothing came back', lines: ['The device did not answer the Identity Request.'], level: 4 });
    document.body.append(c.el);
    const h4 = c.el.querySelector('h4')!;
    expect(h4.textContent).toBe('Nothing came back');
    expect(c.el.querySelector('h2, h3')).toBeNull();
    expect(c.card.getAttribute('aria-labelledby')).toBe(h4.id);
    c.focus();
    expect(document.activeElement).toBe(h4);
    // An update that leaves the level out keeps it.
    c.update({ heading: 'Still nothing', lines: ['Try again.'] });
    expect(c.el.querySelector('h4')!.textContent).toBe('Still nothing');
    c.dispose();
  });

  it('inside a section headed h2 its heading is an h3; the level stays as made', () => {
    const c = stateCard({ heading: 'No backups yet', lines: ['Back up this device to see its sounds here.'], level: 3 });
    document.body.append(c.el);
    const h3 = c.el.querySelector('h3')!;
    expect(h3.textContent).toBe('No backups yet');
    expect(c.el.querySelector('h2')).toBeNull();
    expect(c.card.getAttribute('aria-labelledby')).toBe(h3.id);
    c.focus();
    expect(document.activeElement).toBe(h3);
    expect(() => c.update({ heading: 'No backups yet', lines: ['Back up this device.'], level: 2 })).toThrow(RangeError);
    c.update({ heading: 'Backing up', lines: ['Reading 3 of 12.'], level: 3 });
    expect(c.el.querySelector('h3')!.textContent).toBe('Backing up');
    c.dispose();
  });

  it('is a region named by its h2 heading, with lines, checks and buttons in that order', () => {
    const c = card({ heading: 'Nothing came back', lines: ['The loopback cable is missing.'], checks: ['Connect MIDI out to MIDI in.'], buttons: [{ label: 'Start again', onClick: () => {} }] });
    const el = c.card;
    expect(el.tagName).toBe('SECTION');
    expect(el.classList.contains('mt-state')).toBe(true);
    expect(c.el.classList.contains('mt-state-host')).toBe(true);
    expect(c.el.firstElementChild).toBe(el);
    const h2 = el.querySelector('h2')!;
    expect(h2.textContent).toBe('Nothing came back');
    expect(el.getAttribute('aria-labelledby')).toBe(h2.id);
    expect(h2.id).not.toBe('');
    expect(el.hasAttribute('aria-live')).toBe(false);
    expect(el.getAttribute('role')).toBeNull();
    expect([...el.querySelectorAll('p')].map((p) => p.textContent)).toEqual(['The loopback cable is missing.']);
    expect([...el.querySelectorAll('ul > li')].map((li) => li.textContent)).toEqual(['Connect MIDI out to MIDI in.']);
    expect(buttons(el).map((b) => [b.textContent, b.className, b.type])).toEqual([['Start again', 'btn primary', 'button']]);
  });

  it('the first of two buttons is the primary one, and each calls its own handler', () => {
    const calls: string[] = [];
    const c = card({ heading: 'No MIDI devices found', lines: ['Plug one in.'], buttons: [{ label: 'Try the demo sequencer', onClick: () => calls.push('demo') }, { label: 'Open a MIDI file…', onClick: () => calls.push('open'), id: 'open-file' }] });
    const [a, b] = buttons(c.el);
    expect(a!.className).toBe('btn primary');
    expect(b!.className).toBe('btn');
    expect(b!.id).toBe('open-file');
    b!.click();
    a!.click();
    expect(calls).toEqual(['open', 'demo']);
  });

  it('refuses a third button, no lines, and more than three lines and checks together', () => {
    const b = { label: 'x', onClick: () => {} };
    expect(() => stateCard({ heading: 'H', lines: ['a'], buttons: [b, b, b] })).toThrow(RangeError);
    expect(() => stateCard({ heading: 'H' })).toThrow(RangeError);
    expect(() => stateCard({ heading: 'H', lines: ['a', 'b'], checks: ['c', 'd'] })).toThrow(RangeError);
    expect(() => stateCard({ heading: 'H', checks: ['a', 'b', 'c'] })).not.toThrow();
  });

  it('has no variant: a problem shows in its words only; empty parts are hidden', () => {
    const c = card({ heading: 'H', checks: ['a'] });
    expect(c.card.hasAttribute('data-variant')).toBe(false);
    expect(c.card.className).toBe('mt-state');
    expect(Object.keys(c.test.read())).toEqual(['heading', 'lines', 'checks', 'buttons']);
    expect((c.el.querySelector('.mt-state-lines') as HTMLElement).hidden).toBe(true);
    expect((c.el.querySelector('.mt-state-actions') as HTMLElement).hidden).toBe(true);
  });

  it('an update from one button to two keeps the first primary and adds a plain second', () => {
    const c = card({ heading: 'H', lines: ['a'], buttons: [{ label: 'Start', onClick: () => {} }] });
    const first = buttons(c.el)[0]!;
    c.update({ heading: 'H', lines: ['a'], buttons: [{ label: 'Start', onClick: () => {} }, { label: 'Open a run…', onClick: () => {} }] });
    expect(buttons(c.el)[0]).toBe(first);
    expect(buttons(c.el).map((b) => [b.textContent, b.className])).toEqual([['Start', 'btn primary'], ['Open a run…', 'btn']]);
  });

  it('an update with the same content changes nothing in the page', () => {
    const content = { heading: 'No clock received yet', checks: ['Is clock out on?', 'Is the transport running?'], buttons: [{ label: 'Stop', onClick: () => {} }] };
    const c = card(content);
    const mo = watch(c.el);
    c.update({ ...content, buttons: [{ label: 'Stop', onClick: () => {} }] });
    expect(mo.takeRecords()).toEqual([]);
    mo.disconnect();
  });

  it('an update keeps focus on its button and the nodes of unchanged text, and swaps the handler', () => {
    const calls: string[] = [];
    const c = card({ heading: 'Nothing coming in', lines: ['0 notes so far.'], checks: ['Is the cable in?'], buttons: [{ label: 'Stop', onClick: () => calls.push('old') }] });
    const btn = buttons(c.el)[0]!;
    const h2 = c.el.querySelector('h2')!;
    const headingText = h2.firstChild;
    const check = c.el.querySelector('li')!;
    btn.focus();
    const mo = watch(c.el);
    c.update({ heading: 'Nothing coming in', lines: ['3 notes so far.'], checks: ['Is the cable in?'], buttons: [{ label: 'Stop', onClick: () => calls.push('new') }] });
    const changed = mo.takeRecords().map((r) => (r.target.nodeType === Node.TEXT_NODE ? r.target.parentElement : (r.target as Element)));
    mo.disconnect();
    // Only the one line that changed was written.
    expect(changed.every((t) => t?.classList.contains('mt-state-line'))).toBe(true);
    expect(changed.length).toBeGreaterThan(0);
    expect(document.activeElement).toBe(btn);
    expect(buttons(c.el)[0]).toBe(btn);
    expect(h2.firstChild).toBe(headingText);
    expect(c.el.querySelector('li')).toBe(check);
    btn.click();
    expect(calls).toEqual(['new']);
  });

  it('when the focused button goes away, focus moves to the heading, not the page', () => {
    const c = card({ heading: 'H', lines: ['a'], buttons: [{ label: 'One', onClick: () => {} }, { label: 'Two', onClick: () => {} }] });
    buttons(c.el)[1]!.focus();
    c.update({ heading: 'H', lines: ['a'], buttons: [{ label: 'One', onClick: () => {} }] });
    expect(buttons(c.el).map((b) => b.textContent)).toEqual(['One']);
    expect(document.activeElement).toBe(c.el.querySelector('h2'));
  });

  it('focus() puts focus on the heading', () => {
    const c = card({ heading: 'No file open', lines: ['Open one.'] });
    c.focus();
    expect(document.activeElement).toBe(c.el.querySelector('h2'));
  });

  it('the test hook reads what is shown', () => {
    const c = card({ heading: 'Web MIDI is not available', lines: ['Use Chrome.'], buttons: [{ label: 'Try the demo', onClick: () => {} }, { label: 'Asking…', onClick: () => {}, disabled: true }] });
    expect(c.test.read()).toEqual({
      heading: 'Web MIDI is not available',
      lines: ['Use Chrome.'],
      checks: [],
      buttons: [{ label: 'Try the demo', primary: true, disabled: false }, { label: 'Asking…', primary: false, disabled: true }],
    });
  });

  it('dispose removes the card, and its buttons no longer call the tool', () => {
    const onClick = vi.fn();
    const c = stateCard({ heading: 'H', lines: ['a'], buttons: [{ label: 'Go', onClick }] });
    host.append(c.el);
    const btn = buttons(c.el)[0]!;
    c.dispose();
    expect(host.contains(c.el)).toBe(false);
    expect(c.card.isConnected).toBe(false);
    btn.click();
    expect(onClick).not.toHaveBeenCalled();
  });
});

describe('notice bar', () => {
  let slot: HTMLElement;
  beforeEach(() => {
    slot = document.createElement('div');
    host.append(slot);
  });
  afterEach(() => noticeBar(slot).dispose());

  const clock: Notice = { id: 'clock-lost', kind: 'problem', state: 'Clock lost.', text: 'Tempo is estimated from the notes.' };
  const pinned: Notice = { id: 'layout', kind: 'info', state: 'Layout restored.', text: 'Your cards are as you left them.' };

  it('shows the state in bold, then the sentence, then Dismiss as a small button', () => {
    showNotice(slot, clock);
    const n = slot.querySelector('.mt-notice') as HTMLElement;
    expect(n.dataset.kind).toBe('problem');
    expect(n.querySelector('strong')!.textContent).toBe('Clock lost.');
    expect(n.querySelector('p')!.textContent).toBe('Clock lost. Tempo is estimated from the notes.');
    expect(n.querySelector('p')!.title).toBe('Clock lost. Tempo is estimated from the notes.');
    expect(buttons(n).map((b) => [b.textContent, b.className])).toEqual([['Dismiss', 'btn small mt-notice-dismiss']]);
  });

  it('kinds: problem and info', () => {
    showNotice(slot, pinned);
    expect((slot.querySelector('.mt-notice') as HTMLElement).dataset.kind).toBe('info');
    expect(noticeBar(slot).test.read()!.kind).toBe('info');
  });

  it('one notice at a time: a newer one replaces it', () => {
    showNotice(slot, clock);
    showNotice(slot, pinned);
    expect(slot.querySelectorAll('.mt-notice')).toHaveLength(1);
    expect(noticeBar(slot).current()).toBe('layout');
    expect(slot.textContent).not.toContain('Clock lost.');
  });

  it('the same notice again changes nothing in the page, and takes the newest handlers', () => {
    const calls: string[] = [];
    showNotice(slot, { ...clock, actions: [{ label: 'Back to live', onClick: () => calls.push('old') }] });
    const mo = watch(slot);
    showNotice(slot, { ...clock, actions: [{ label: 'Back to live', onClick: () => calls.push('new') }] });
    expect(mo.takeRecords()).toEqual([]);
    mo.disconnect();
    (slot.querySelector('.mt-notice-action') as HTMLButtonElement).click();
    expect(calls).toEqual(['new']);
  });

  it('actions are small buttons before Dismiss; at most two', () => {
    showNotice(slot, { ...pinned, actions: [{ label: 'Try the demo sequencer', onClick: () => {} }, { label: 'Open a MIDI file…', onClick: () => {} }] });
    expect(buttons(slot).map((b) => [b.textContent, b.classList.contains('btn'), b.classList.contains('small')])).toEqual([
      ['Try the demo sequencer', true, true],
      ['Open a MIDI file…', true, true],
      ['Dismiss', true, true],
    ]);
    const a = { label: 'x', onClick: () => {} };
    expect(() => showNotice(slot, { ...pinned, actions: [a, a, a] })).toThrow(RangeError);
  });

  it('Dismiss clears it and tells the tool; the same notice stays away until the state ends', () => {
    const onDismiss = vi.fn();
    showNotice(slot, { ...clock, onDismiss });
    (buttons(slot).find((b) => b.textContent === 'Dismiss') as HTMLButtonElement).click();
    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(slot.children).toHaveLength(0);
    expect(noticeBar(slot).current()).toBeNull();
    showNotice(slot, clock);
    expect(slot.children).toHaveLength(0);
    noticeBar(slot).clear('clock-lost');
    showNotice(slot, clock);
    expect(noticeBar(slot).current()).toBe('clock-lost');
  });

  it('showing a different notice forgets the dismissed one', () => {
    showNotice(slot, clock);
    noticeBar(slot).test.dismiss();
    showNotice(slot, pinned);
    showNotice(slot, clock);
    expect(noticeBar(slot).current()).toBe('clock-lost');
  });

  it('the Dismiss button does its own work, not the test hook’s', () => {
    const bar = showNotice(slot, clock);
    (bar.test as { dismiss: () => void }).dismiss = () => {};
    (slot.querySelector('.mt-notice-dismiss') as HTMLButtonElement).click();
    expect(bar.current()).toBeNull();
    expect(slot.children).toHaveLength(0);
  });

  it('a newer notice replacing the one holding focus takes the focus: its first button', () => {
    showNotice(slot, clock);
    (slot.querySelector('.mt-notice-dismiss') as HTMLButtonElement).focus();
    showNotice(slot, { ...pinned, actions: [{ label: 'Undo', onClick: () => {} }] });
    expect(document.activeElement).toBe(slot.querySelector('.mt-notice-action'));
    showNotice(slot, clock);
    expect(document.activeElement).toBe(slot.querySelector('.mt-notice-dismiss'));
  });

  it('a dismissed notice comes back when its content changes', () => {
    showNotice(slot, clock);
    noticeBar(slot).test.dismiss();
    showNotice(slot, { ...clock, text: 'Still recording at the last tempo.' });
    expect(noticeBar(slot).test.read()!.text).toBe('Still recording at the last tempo.');
  });

  it('clear(id) clears only that state’s notice; clear() any', () => {
    showNotice(slot, clock);
    noticeBar(slot).clear('layout');
    expect(noticeBar(slot).current()).toBe('clock-lost');
    noticeBar(slot).clear('clock-lost');
    expect(slot.children).toHaveLength(0);
    showNotice(slot, pinned);
    noticeBar(slot).clear();
    expect(noticeBar(slot).current()).toBeNull();
  });

  it('the test hook reads the notice as shown and presses Dismiss', () => {
    const bar = showNotice(slot, { ...clock, actions: [{ label: 'Back to live', onClick: () => {} }] });
    expect(bar).toBe(noticeBar(slot));
    expect(bar.test.read()).toEqual({ id: 'clock-lost', kind: 'problem', state: 'Clock lost.', text: 'Tempo is estimated from the notes.', actions: ['Back to live'] });
    bar.test.dismiss();
    expect(bar.test.read()).toBeNull();
  });

  it('dispose clears it, forgets the slot, and old buttons no longer call the tool', () => {
    const onClick = vi.fn();
    const bar = showNotice(slot, { ...clock, actions: [{ label: 'Back to live', onClick }] });
    const action = slot.querySelector('.mt-notice-action') as HTMLButtonElement;
    bar.dispose();
    expect(slot.children).toHaveLength(0);
    action.click();
    expect(onClick).not.toHaveBeenCalled();
    expect(noticeBar(slot)).not.toBe(bar);
  });

  it('in the shell: the slot stays the live region, and focus goes to the main area when the notice holding it goes', () => {
    const shell = mountAppShell(host, { tool: 'analyzer', main: { name: 'Dashboard' } });
    try {
      const bar = showNotice(shell.notice, clock);
      expect(shell.notice.getAttribute('aria-live')).toBe('polite');
      expect(shell.notice.querySelector('[aria-live]')).toBeNull();
      buttons(shell.notice)[0]!.focus();
      bar.test.dismiss();
      expect(document.activeElement).toBe(shell.main);
      bar.dispose();
    } finally {
      shell.dispose();
    }
  });

  it('below 1100px with a panel tab selected, the main area is hidden, so focus goes to the selected tab', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true, media: '', addEventListener: () => {}, removeEventListener: () => {} }));
    const shell = mountAppShell(host, { tool: 'timing', main: { name: 'Report' }, left: { title: 'Tests' } });
    try {
      (host.querySelector('#mt-shell-tab-left') as HTMLButtonElement).click();
      expect(shell.test.tab()).toBe('left');
      const bar = showNotice(shell.notice, clock);
      buttons(shell.notice)[0]!.focus();
      bar.test.dismiss();
      expect(document.activeElement).toBe(host.querySelector('#mt-shell-tab-left'));
      showNotice(shell.notice, pinned);
      buttons(shell.notice)[0]!.focus();
      bar.clear();
      expect(document.activeElement).toBe(host.querySelector('#mt-shell-tab-left'));
      bar.dispose();
    } finally {
      shell.dispose();
      vi.unstubAllGlobals();
    }
  });
});

describe('loadingLine', () => {
  function fakeTimer() {
    const pending = new Map<number, () => void>();
    let next = 0;
    const timer: LoadingTimer & { delays: number[]; run(): void; pending: Map<number, () => void> } = {
      delays: [],
      pending,
      set(fn, ms) {
        timer.delays.push(ms);
        pending.set(++next, fn);
        return next;
      },
      clear(h) {
        pending.delete(h as number);
      },
      run() {
        const fns = [...pending.values()];
        pending.clear();
        fns.forEach((f) => f());
      },
    };
    return timer;
  }

  it('shows nothing before 300 ms, then one line of text', () => {
    const t = fakeTimer();
    const line = loadingLine(host, 'Loading the engraver…', t);
    expect(t.delays).toEqual([300]);
    expect(LOADING_DELAY_MS).toBe(300);
    expect(host.querySelector('.mt-loading')).toBeNull();
    t.run();
    expect(host.querySelector('.mt-loading')!.textContent).toBe('Loading the engraver…');
    line.done();
    expect(host.querySelector('.mt-loading')).toBeNull();
  });

  it('done before 300 ms cancels the timer: nothing ever shows', () => {
    const t = fakeTimer();
    loadingLine(host, 'Loading the device list…', t).done();
    expect(t.pending.size).toBe(0);
    t.run();
    expect(host.querySelector('.mt-loading')).toBeNull();
  });
});

describe('designed states (ui-conventions §3.7, §3.2)', () => {
  it('No MIDI device', () => {
    expect(noMidiDevicesCard()).toEqual({ heading: 'No MIDI devices found', lines: ['Plug one in: the list updates by itself. Or try the demo.'], buttons: undefined });
  });

  it('Web MIDI not available, with the tool’s line', () => {
    expect(noWebMidiCard('The demo sequencer and MIDI files work here.')).toEqual({
      heading: 'Web MIDI is not available in this browser',
      lines: ['Safari and iPhone/iPad have no Web MIDI. Open this page in Chrome, Edge or Firefox to use your devices.', 'The demo sequencer and MIDI files work here.'],
      buttons: undefined,
    });
  });

  it('Clock lost, Nothing coming in, Storage nearly full, Device unplugged', () => {
    expect(clockLostNotice('Digitakt', 'Still recording at the last tempo.')).toEqual({
      id: 'clock-lost', kind: 'problem', state: 'Clock lost.', text: 'No MIDI clock from Digitakt for half a second. Still recording at the last tempo.',
    });
    expect(nothingComingInNotice()).toEqual({
      id: 'nothing-coming-in', kind: 'problem', state: 'Nothing coming in.', text: 'Check the cable, that the device sends MIDI out, and its MIDI channel.',
    });
    expect(storageNearlyFullNotice('Timing')).toEqual({
      id: 'storage-nearly-full', kind: 'problem', state: 'Storage nearly full.', text: 'Export what you want to keep, then delete it in Timing settings.',
    });
    expect(unpluggedNotice('TR-8S', 'The take was stopped and not judged.')).toEqual({
      id: 'unplugged', kind: 'problem', state: 'TR-8S was unplugged.', text: 'The take was stopped and not judged.',
    });
  });
});
