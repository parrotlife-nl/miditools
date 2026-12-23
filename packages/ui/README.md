# @miditools/ui

Shared UI pieces (Core spec §3): design tokens (`tokens.css`, loaded by importing the package), DOM helpers (`h`,
`select`, `ICON`), the live piano roll (`drawRoll`) and the editable roll (`EditableRoll`). Import only from
`@miditools/ui`; styles use the tokens only (see DESIGN.md).

## Base CSS (`src/base.css`)

The shared controls' look from DESIGN.md, Components:
- focus ring;
- `.btn`, with `.primary`, `.write`, `.small` and `[aria-pressed="true"]`;
- `.btn.tbtn` (a transport button; `.btn.tbtn.rec[aria-pressed="true"]` is filled with the accent);
- `.seg`, a `role="group"` holding buttons with `aria-pressed`;
- `.chip`, with an optional `×` button inside;
- `.badge` and `.badge.warn`;
- `.verdict`, holding the word and a `.stat` under it, with `data-verdict="loose"` in the accent;
- `kbd`, `.num`, `.sr-only`, `.sep` and `.spacer`.

The tokens load with the package. The base rules don't, because they would restyle tools that still carry their own copies of these classes. A tool switches in its own PR:
- it adds `import '@miditools/ui/base.css';` next to its `@miditools/ui` import;
- it deletes its own copies of these rules.

The rules sit in `@layer mt-base`, so any rule of a tool's own wins over them, whatever its order or specificity. One exception: `[hidden] { display: none !important }`, so the `hidden` attribute always hides, even an element a tool's own rule gives a display. `.btn` works on a link too, without an underline. Inside a scroll area, give the scroll container `mt-scroll` so the focus ring draws inside, where it isn't clipped. `e2e/ui-base.spec.ts` checks the computed look against DESIGN.md.

## App shell (`src/shell.ts`)

The frame of every tool page (DESIGN.md, App shell; ui-conventions §2): app bar, tool bar, notice slot, left panel,
main area, right panel, status bar. The shell owns the frame and its keys; the tool fills the regions.

```ts
import { mountAppShell } from '@miditools/ui';

const shell = mountAppShell(document.getElementById('app')!, {
  tool: 'score',                                   // name, tagline and switcher entry come from TOOLS
  main: { name: 'Score' },                         // skip link "Skip to Score", middle tab; id defaults to "main"
  toolbar: true,                                   // leave out for a page with nothing for it
  left: { title: 'Voices', id: 'channels' },       // ids are for the tool's own tests
  right: { title: 'Selection', id: 'inspector' },  // wide: true for --panel-right-wide
  views: [{ label: 'Devices', href: '/librarian/', current: true }], // tools with several pages
  midi: true,                                      // the MIDI chip's slot (live tools)
  help: () => keys.toggleOverlay(),                // the ? button, the ? key and the "? keys" hint (registerKeys)
});
shell.toolbar!.append(transport, sep, position);   // shell.left, shell.right, shell.main, shell.midi likewise
shell.notice.append(noticeEl);                     // takes no space while empty
shell.say('Recorded 5 s. Transcribed 3 bars.');    // shell.say(text, true) shows "Error: text" in the accent
shell.setContext(['Input: Demo sequencer', [{ num: '3' }, ' bars'], [{ num: '4' }, ' staves']]); // joined with " · "
shell.setFacts([['Floor ', { num: '0.005' }, ' ms'], aboutLink]); // { num } is shown in --font-num
shell.setKeys([['Space', 'play'], ['R', 'record']]);
shell.setPanelTitle('right', 'Shelf');             // a panel whose content switches says which
shell.setCollapsed('left', true);                  // shell.collapsed('left')
shell.reveal('right');                             // after filling a panel: opens it, or selects its tab below 1100px
shell.reveal('main');                              // after a panel link or a new page: the main tab below 1100px; wider, nothing
shell.setPanel('left', null);                      // a page whose left panel would hold only a back link has none
shell.setPanel('left', { title: 'Filters' });      // back: the same element and content, options as mountAppShell's
shell.setCurrentView('#/library');                 // hash routes: aria-current on that view link only; null marks none
shell.setNavigationLocked(true);                   // during a restore: switcher, home and view links disabled
shell.dispose();                                   // removes the shell and its document and matchMedia listeners
```

- Regions not asked for are left out, not left empty. App bar, notice slot, main area and status bar are always there.
- The shell is fixed to the window; only the main area and the panel bodies scroll. It needs no rule on `body`; its
  classes are all `mt-shell-…`.
- It assumes `base.css` is loaded: the focus ring is defined there once (ui-conventions §3.10), so a tool mounts the
  shell in the same PR that imports `@miditools/ui/base.css`. The main area, the panels and their bodies carry
  `mt-scroll`, so the ring draws inside them.
- App bar: skip link (first focusable; it focuses the main area itself, and shows its tab below 1100px, so a
  hash-routed tool's address doesn't change), `Miditools` → `/`, `/`, the tool switcher (the page's `h1`; a menu of the
  seven tools in Core §2 order and `All tools`; opens on click, Enter, Space or ↓, ↑/↓ move, Esc closes, the current
  tool is `aria-current` and not a link), tagline, view nav, MIDI slot, `?`.
- Panels: header with title and a collapse button at the outer edge (`‹` left, `›` right, `Hide <title>`); collapsed,
  a `--status-h` strip with the vertical title (`Show <title>`). `[` and `]` toggle them, ignored while typing in a
  text or number field, textarea or contenteditable (not in a select, checkbox, button or range), with Ctrl, Alt or
  Meta (AltGr allowed), and on repeat. The state is kept in `localStorage` as `miditools.<tool>.panels`.
- `setPanel(side, null)` takes a panel away: no panel, strip, key, overlay line or tab, and the main area takes the
  width; focus in it moves to the main area. `setPanel(side, options)` brings it back (or retitles the one there) with
  the same body element, what the tool left in it, and its stored collapsed state. `shell.left` / `shell.right` are
  null while the page has no such panel.
- `setCurrentView(href)` matches the views' `href`s (also while navigation is locked) and throws for one no link has.
  It marks view links only; the tool switcher's current tool stays marked.
- `typing(target)` (from `src/keytarget.ts`) is the rule the shell's and `registerKeys`' keys use to skip a press: a
  tool's own single-key handler uses it too, so every key skips the same places.
- Below 1100px the columns are tabs (`Voices | Score | Selection`, ←/→ move) and the tagline is hidden; `[` and `]`
  then switch to that panel's tab and back. Each column's wrapper (`#mt-shell-col-left`, `-main`, `-right`) is the
  tab panel, so `main` and the panels' `aside`s stay landmarks. Below 1000px the key hints are hidden.
- Below 1100px the panel tabs carry the panel's key in their title and `aria-keyshortcuts`. Focus never falls to
  the page: collapsing a panel that holds it moves it to the strip, and `[`/`]` in tabs move it to the new tab.
- Status bar parts are text, nodes or `{ num }` (a number in `--font-num`, ui-conventions §2.6), or a row of these.
  The status bar has no link to `/` (that is in the app bar). A tool's About and licences link (Score's
  `About & licences`) goes in the facts, or in its `⚙` settings popover.
- The notice slot is `#notice`, itself the polite live region (`role="status"`), so a notice put in it is announced.
  It holds one notice line (`--notice-h`, overflow hidden); fill it with `showNotice` (below), which keeps one notice
  at a time. With no children, or only `hidden` or empty ones, the slot collapses to no height and no border: it takes no
  space but stays in the accessibility tree, so a notice put in it is announced.
- The switcher menu closes on Esc, on a press outside it, and when focus moves to another element by keyboard. While
  it has focus it takes every single-key press, so Space or a letter never starts something behind it. `[`, `]` and `?`
  are ignored while focus is in an open `role="menu"` or `role="dialog"`.
- `TOOLS` is the list of tools: id, name, path, one-liner.

### Tests

- Unit tests: `shell.test` reads and drives the shell: `status()` gives `{ text, error }` as shown, plus
  `collapsed(side)`, `setCollapsed(side, c)`, `tab()` (null above 1100px) and `menuOpen()`.
- Playwright: the status bar is `#status`, its message `#status-message` (`role="status"`, `data-error` on errors);
  each panel is its `id` (default `mt-shell-left` / `mt-shell-right`) with `data-collapsed` when collapsed, and its
  buttons are found by role and name (`Hide Voices`, `Show Voices`). `e2e/ui-shell.spec.ts` checks the geometry.
- The shell has two `role="status"` regions, the notice (`#notice`) and the message (`#status-message`), so `getByRole('status')` without a name is ambiguous: use those ids.

## Keys and the shortcut overlay (`src/keys.ts`)

The key registry each tool fills, and the shortcut overlay (ui-conventions §5, §8.0 #5). One document listener runs
the tool's keys; the registry also writes the linked controls' titles and `aria-keyshortcuts` (§4), feeds the
status-bar hints (§2.6) and lists everything in the overlay (§5.3).

```ts
import { mountAppShell, registerKeys } from '@miditools/ui';

let keys: Keys;
const shell = mountAppShell(host, { tool: 'score', /* … */ help: () => keys.toggleOverlay() });
keys = registerKeys({
  tool: 'score',
  shell,                                            // hints, the shell's ? [ ] in the overlay, the overlay's place
  transport: transportGroup,                        // Space on these buttons is play / stop (§5.4)
  start: () => showStartCard(),                     // the overlay's last line, Getting started
  keys: [
    { id: 'play', shared: 'play', run: play, controls: [playBtn], hint: () => (playing ? 'stop' : 'play') },
    { id: 'select', shared: 'arrows', key: ['ArrowLeft', 'ArrowRight'], label: 'Select note', repeat: true, run: select },
    { id: 'octave', key: ['Mod+ArrowUp', 'Mod+ArrowDown'], label: 'Octave', when: () => !!selection, run: octave },
    { id: 'tie', key: 'T', label: 'Tie', when: () => !!selection, run: tie, controls: [tieBtn] },
  ],
});
keys.hints(['play', 'record', 'select', 'undo']);   // 2–4 ids for the current state, [] clears; "? keys" follows
const unlink = keys.link('loop', loopBtn, 'Loop bars 3–4'); // a re-rendered control; title "Loop bars 3–4 (L)"
keys.dispose();                                     // listeners, overlay, hints, titles and aria-keyshortcuts
```

- `SHARED_KEYS` is §5.1's map with a short label in the user's words for each (`Record / stop`, `Open a file`,
  `Close, clear the selection or stop`). A key there is registered with `shared: '<id>'`; `label` refines its words
  (Score's `Turn into a rest`, Timing's run). Any other use of a reserved chord, or two keys on one chord, throws at
  registration. `help` (`?`) and `panels` (`[`, `]`) are the shell's and can't be registered.
- Chords: `R`, `Space`, `Escape`, `ArrowUp`, `?`, `Alt+ArrowUp`, `Shift+ArrowLeft`, `Mod+Z` (Ctrl, or Cmd on a Mac),
  `Ctrl+Y`. Ctrl, Alt and Meta must match exactly (AltGr counts as none). With no Ctrl, Cmd or Alt held, a letter,
  digit or Space also runs with Shift unless its Shift chord is registered (`Shift+Space` plays); `?` and `+` carry
  their own Shift.
- In text and number fields, textareas, contenteditable, and while focus is in an open menu or dialog (`role="menu"`,
  `role="dialog"`, `<dialog open>`), keys without Ctrl or Cmd are the field's, and so are the text-editing chords
  (Ctrl/Cmd with Z, Y, A, C, V, X, the arrows, Home, End, Backspace, Delete). Other Ctrl/Cmd chords, such as
  Ctrl/Cmd+O, still run, so the browser's own dialog doesn't open.
- Space and Enter keep their meaning on buttons, checkboxes, selects, summaries, links and the button-like roles
  (switch, radio, option, tab, menu item), except on `transport` buttons and on a key's own linked controls, where
  Space runs the key. Arrows, Home and End stay with a select, radio or slider.
- Escape: an open popover takes it first (capture phase), then the overlay, then the tool's `escape` key.
- A held key runs once unless `repeat`; the press is still taken. While `when()` is false the press goes on.
- Link a control once it is in the page: each `link()` drops linked controls that are no longer in the page, so a
  re-rendered control doesn't keep the old one alive.
- `controls` and `link(id, el, title?)`: the title is `title`, or the control's `aria-label` or text, or the key's
  label, with the first chord added once (`Record (R)`, `Undo (Ctrl+Z)`; `Loop bars 3–4 (L or click to clear)` is
  kept as it is), and `aria-keyshortcuts` has every chord (`Control+Z Meta+Z`). Unlink and dispose put back what was
  there before the first link.
- Overlay: a `role="dialog"` named `Keys`, a popover's look at most 640px wide, under the app bar at the right, two
  columns that stack when the window is narrow: `Everywhere` (§5.1 keys the tool registered, Esc always, plus the
  shell's `?` and panels, in §5.1 order) and the tool's name (its own keys, in registration order), each key a
  `<kbd>`. A key with `when` is always listed; one with `listed` only while
  that holds, asked each time the overlay opens (Profiles' `/ Search` on device pages only). Focus moves into it; Escape, `?`, `Close`, a press outside or focus leaving close it, and focus goes back
  where it was. It counts as the page's one open popover: opening it closes a popover, and opening a popover closes it.

### Tests

- `keys.test.press(chord, target?)` dispatches a chord as written in a KeyDef and returns the id that ran (or null);
  `list()` gives every registered key; `open()`, `close()`, `isOpen()` and `rows()` (`{ column, keys, action }` as
  shown) read the overlay.
- Playwright: the overlay is `getByRole('dialog', { name: 'Keys' })`; `e2e/ui-keys.spec.ts` checks its look.

## MIDI chip and popover (`src/midichip.ts`)

The MIDI chip in the app bar and the MIDI popover it opens (ui-conventions §3.2, §8.0 #2; DESIGN.md, Chip and
Popover). It works over a `MidiHub`, shows the permission state, offers the ports the tool asks for and tells the
tool what is in use.

```ts
import { midiChip, refusedNotice } from '@miditools/ui';

const chip = midiChip(shell.midi!, hub, {
  inputs: 'one',                     // 'one' (select), 'several' (checkboxes), 'all' (no picker), 'none' (tool's own)
  output: true,                      // an Output select, for tools that send
  labels: { input: 'Input for replies' },          // defaults: Input, Inputs (several), Output
  sysexWhy: 'Librarian reads what is stored in your devices with SysEx, the messages devices use for their memory.',
  worksWithoutMidi: 'The demo sequencer and MIDI files work here.',
  onChange: ({ state, inputs, output, unplugged }) => listen(inputs, output),
});
chip.setup.append(setupSelect);      // the popover's Setup part; takes no space while empty
chip.setSelection({ inputs: ['MicroFreak'], output: null }); // a setup's remembered ports, by name or id
chip.setBusy(true);                  // during a run, backup or restore the pickers are disabled
chip.selection();                    // { state, inputs, output, unplugged: { name, direction } | null } now
chip.open();                         // the tool's own way in (Record with no input, `Use your own device`); never asks
showNotice(shell.notice, refusedNotice(hub)); // a take was waiting for MIDI
chip.dispose();                      // removes the chip and its hub and document listeners
```

- The chip is a `button.chip` with `aria-haspopup="dialog"` and the accessible name `MIDI: <text>`. Its text and dot
  follow §3.2: `No MIDI device`, `● Demo sequencer` (a port in use before access is granted), `Asking for MIDI…`,
  `● <input name>` or `● 2 inputs`, `MIDI refused` (`--accent` dot), `No Web MIDI here`, `<name> unplugged`
  (`--accent` dot). Simulated ports show their short name (`(simulated)` dropped); with no input in use, the
  picked output is named.
- The state that wins is the first that holds, in §3.2's table order: unplugged, asking, refused, no Web MIDI,
  connected (granted and a port in use), demo (not asked yet and a port in use), `No MIDI device` (also granted with
  nothing in use). A demo in use doesn't hide a refusal; the popover still offers it and `selection()` still has it.
- `inputs: 'all'` counts connected hardware inputs only: the simulated ports a tool always lists are offered, not in
  use, so Librarian reads `No MIDI device` until a device is connected after the grant.
- `setSelection` takes ids or names (Core §4.1: devices are recognised by name). A port the hub doesn't list yet stays
  pending and is picked once it appears (after `requestIfGranted` or a grant, or when plugged in); a user's pick
  drops what is pending.
- The popover (`role="dialog"`, `MIDI devices`): the pickers, then the permission part, then Setup. Pickers start
  with `Choose…` and list ports in two groups, `MIDI devices` and `Simulated (no hardware)`; a picked port that
  is unplugged stays as `<name> (unplugged)` and is picked again by name when it comes back.
- Permission part: `Connect your devices` with `Use MIDI devices` (`Asking…` while open); `MIDI access was refused`
  with `Ask again` and the refused line, or Firefox's no-device line when the browser's error names its site
  permission add-on; `Web MIDI is not available in this browser` with `worksWithoutMidi`; once granted, only the
  no-devices line when no hardware port is connected. A SysEx hub adds `sysexWhy` and `, and asks again for SysEx`
  (a SysEx hub without `sysexWhy` throws). The browser's error text is never shown. While asking, the button is
  `aria-disabled` rather than `disabled`, so focus stays on it.
- Only `Use MIDI devices` and `Ask again` call `hub.request()`. Picking a port (a simulated one included) and opening
  the popover never ask. On mount the chip calls `hub.requestIfGranted()`, so a page granted before connects
  silently.
- Click, Enter or Space opens it and focuses it; Escape closes it (before the tool's own Escape) with focus back on
  the chip; a press outside or focus leaving by keyboard closes it. One popover is open at a time. Escape in a text
  field, textarea or contenteditable inside it is the field's (ui-conventions §5.4); the next one closes it. That
  first Escape also reaches the tool's own Escape handler, so the tool ignores keys typed in fields, as the shell does.
- `onChange` fires on every change of the state or the ports in use, whatever caused it (a pick, `setSelection`, an
  unplug or replug, a permission answer); not on mount (read `selection()`).
- `refusedNotice(hub)` gives the notice for a refusal while a take waited for MIDI (ui-conventions §3.7), in
  a `Notice` for `showNotice`: `{ id: 'midi-refused', kind: 'problem', state: 'MIDI access was refused.', text, actions }`,
  `text` one short line (the notice bar holds one): `Allow MIDI devices for this site with the icon left of the
  address bar, then press Ask again.`, or for Firefox's no-device refusal `Firefox found no MIDI device: connect it,
  restart Firefox, then press Ask again.`; `actions` one `Ask again` that calls `hub.request()`. The popover keeps
  §3.2's full lines, ending `then press Ask again. In Firefox, the add-on asks first.`
- Not covered from the tools' lists, because §3.2 decides otherwise: Librarian's second SysEx line (`Nothing is sent to
  a device until you start a backup…`; §3.2 allows one line saying why); Profiles' `None` as the first option of
  `Input for replies` (every picker starts with `Choose…`); Librarian's `● 2 devices` (the chip says `● 2 inputs`,
  §3.2's wording).

### Tests

- `chip.test`: `state()`, `chipText()` (without the dot), `dot()` (`'data'`, `'accent'` or null), `panel()`
  (`idle`, `asking`, `refused`, `refused-firefox`, `unsupported`, `no-devices`, `ready`), `heading()`, `lines()`,
  `button()`, `isOpen()`, `open()`, `close()`, `options(direction)` (`{ group, label, picked }`), `pick(name |
  null, direction?)` by full port name, as the user would, and `useMidi()` (presses the permission button).
- `FakeMidiHub` is for tests only; a tool never ships it. It drives the permission answer by hand: `request()` stays `requesting` until `grant()` or
  `refuse(error)`; `device(name, direction)` adds a hardware port (listed once granted), `add`/`remove` a simulated
  one, `unplug`/`plugIn` a port; `requests` counts real requests, `silentRequests` the `requestIfGranted()` calls,
  `grantedBefore = true` makes `requestIfGranted()` grant at once, `listeners` the hub's listeners. Use
  `new FakeMidiHub({ status: 'unsupported' })` for no Web MIDI and the error
  `SecurityError: WebMIDI requires a site permission add-on to activate` for Firefox's no-device refusal.
- Playwright: the chip is `getByRole('button', { name: /^MIDI: / })`, the popover `getByRole('dialog', { name:
  'MIDI devices' })`, a select `getByLabel('Input', { exact: true })`. `e2e/ui-midichip.spec.ts` checks the look.

## State card and notice bar (`src/states.ts`)

Where a state goes (ui-conventions §3.7): it blocks the work → a **state card** in the main area; the work goes on →
a **notice** in the shell's notice slot; it needs nothing → the status bar (`shell.say`). One card at a time, one
notice at a time. Classes are `mt-state…`, `mt-notice…` and `mt-loading` (`states.css`, loaded with the module);
the buttons are `base.css`'s `.btn`, `.btn.primary` and `.btn.small`.

```ts
import { loadingLine, noticeBar, showNotice, stateCard, clockLostNotice, noMidiDevicesCard } from '@miditools/ui';

const card = stateCard({
  heading: 'No clock received yet',                 // h2 at --fs-title: what is true
  lines: ['The device sends no clock.'],             // lines and checks together: one to three
  checks: ['Is Clock Out on?', 'Is its transport running?'], // a list, in order (Timing's checks)
  buttons: [{ label: 'Stop', onClick: stop }],       // at most two; the first is the primary button
  level: 2,                                          // 3 inside a section headed h2, 4 inside one headed h3; fixed once made (update() may leave it out)
});
const start = stateCard({
  heading: 'Record MIDI, get sheet music.',
  steps: ['Pick your keyboard under MIDI.', 'Press Record (R) and play.'], // numbered, an ol (§3.8); counts with lines and checks
  buttons: [{ label: 'Try the demo sequencer', onClick: demo }, { label: 'All devices', href: '/profiles/' }], // { label, href }: an a.btn
  link: { label: 'Use your own device', onClick: () => chip.open() }, // §3.8's text link under the buttons, not one of the two
  note: 'You can also drop a .mid file anywhere on this page.',      // one dim line at the end
  role: 'status',                                    // only for a card that changes with no action of the user's; fixed once made
  placement: 'inline',                               // among a page's sections; default 'fill' centres it in the area; fixed once made
});
shell.main.replaceChildren(card.el);                 // el is the .mt-state-host; card.card is the .mt-state
card.focus();                                        // after an action that replaced the main area (§4)
card.update({ ...same, lines: [`${n} notes so far.`] }); // every tick: only changed text is written, focus stays
card.dispose();

showNotice(shell.notice, { id: 'clock-lost', kind: 'problem', state: 'Clock lost.', text: 'Tempo is estimated…',
  actions: [{ label: 'Back to live', onClick: live }], onDismiss });   // kind 'info' for information
noticeBar(shell.notice).clear('clock-lost');         // the state ended: clears it if it is still that one
showNotice(shell.notice, clockLostNotice(port, 'Still recording at the last tempo.')); // §3.7's pinned wording
showNotice(shell.notice, notSaved, { again: true }); // it happened once more (Try again failed the same way): said again

const loading = loadingLine(area, 'Loading the engraver…'); // shows only after 300 ms
loading.done();
```

- **Card.** `card.el` is a `.mt-state-host` that fills its container (`min-height: 100%`) and centres the card both
  ways; a card taller than the container starts at the top and the container scrolls. The container's own layout
  is left as it is. The card has one look: a 1px `--line` border; a problem shows in its heading and lines only.
  The card is a `section` named by its heading (`getByRole('region', { name })`), not a live region: a card usually
  replaces the main area after an action, and focus on its heading reads it once; a live region would read the
  whole card again on every update. `update()` keeps every node whose text is unchanged and keeps the buttons
  (it swaps their handlers), so a tool may call it on each progress tick. If a focused button goes away, focus
  moves to the heading. Lines are `p`, checks a `ul`, steps an `ol`; more than three of them together, none at all,
  or a third button throw a `RangeError`.
- **Start card parts** (§3.8). An action `{ label, href }` is an `a.btn` (`primary` when first), so middle-click and
  "Open in new tab" work; `update()` may turn a slot from a button into a link and back, and focus stays in the slot.
  `link` is a `button.mt-state-link` on its own line under the buttons: the card's text colour, underlined, no
  border; it doesn't count as a button. `note` is a `p.mt-state-note` in `--text-dim` at the end. Both are in the
  card only while the content has them; focus on a link that goes moves to the heading.
- **`role: 'status'`** puts `role="status"` on `card.el` (the host), so the card stays a region named by its
  heading inside a polite live region: changed text is read, unchanged text isn't. For a card that changes with no
  action of the user's (unplugged, refused): keep it in the page and `update()` it, as a region that arrives already
  filled is not read by every screen reader. A card after an action gets `focus()` instead. Fixed
  when the card is made, like the level.
- **Notice.** A `.mt-notice` line in the slot: the state in bold, one sentence (cut with an ellipsis if the window
  is narrow; the whole sentence is its title), up to two `.btn.small` actions, then `Dismiss`. A 3px left border:
  `--accent` for `problem`, `--data` for `info`; the bold state says it too. The slot (`#notice`) is the polite live
  region. `show()` with the same content changes nothing in the page (only the handlers), so a tool can derive its
  notice from state on every change without repeats. `show(n, { again: true })` (or `showNotice(slot, n, { again:
  true })`) is for a state that happened once more, such as a `Try again` that failed the same way: the notice is put
  in as new nodes, which the live region reads again, focus on its button moves to the new one, and a notice the
  user dismissed comes back. A newer notice replaces the one showing. After `Dismiss` the
  same notice stays away until `clear(id)` (the state ended) or a different notice; `onDismiss` tells the tool. If a
  newer notice replaces one holding focus, focus moves to the newer one's first button. If the notice holding
  focus is dismissed or cleared, focus moves to the shell's main area, or below 1100px, while a panel's tab hides
  the main area, to the selected tab.
- `noticeBar(slot)` returns the slot's one bar; `showNotice(slot, n)` is `noticeBar(slot).show(n)`.
- **Loading.** `loadingLine(area, text, timer?)` appends a dim line after `LOADING_DELAY_MS` (300 ms); `done()`
  removes it or cancels the timer. Pass a `{ set, clear }` timer in tests.
- **Designed states** (Core §7, wording from ui-conventions §3.7 and §3.2): cards `noMidiDevicesCard(buttons?)` and
  `noWebMidiCard(stillWorks, buttons?)`; notices `clockLostNotice(port, meanwhile)`, `nothingComingInNotice()`,
  `storageNearlyFullNotice(tool)` and `unpluggedNotice(name, then)`. The parameters are each tool's own part.
  The permission-refused notice (§3.7, when a take was waiting) comes with the MIDI chip (§8.0 #2), which detects the
  refusal.
- Transient results (an import's outcome, `Clock back.`) are status-bar messages, `shell.say`, not notices.

### Tests

- Unit tests: `card.test.read()` gives `{ heading, lines, checks, buttons: [{ label, primary, disabled }] }`, plus
  `steps`, `link` (its label) and `note` only when the card has them, and `href` on a link action;
  `noticeBar(slot).test.read()` gives `{ id, kind, state, text, actions }` or null, and `test.dismiss()` presses
  Dismiss. `noticeBar(slot).current()` is the showing notice's id.
- Playwright: the notice is `#notice .mt-notice` with `data-kind` and `data-notice-id`; buttons by role and name.
  `e2e/ui-states.spec.ts` checks the look against DESIGN.md.

## Open, Export, ⚙ and drop (`src/menus.ts`, `src/drop.ts`, `src/popover.ts`)

The tool bar's group 7 (ui-conventions §3.5, §8.0 #6; DESIGN.md, Popover and Drop target). All three popovers are
built on `popover`, the one exported popover helper; the MIDI popover and the shortcut overlay share its one-open slot.

```ts
import { acceptDrop, exportMenu, openMenu, registerKeys, settingsPopover, type OpenFiles } from '@miditools/ui';

// What the tool opens, written once for Open… and the drop target.
const files: OpenFiles = {
  tool: 'analyzer',                                  // names the refusal: "Analyzer opens .mid, .midi and .mtproj files."
  types: ['.mid', '.midi', '.mtproj'],
  say: shell.say,                                    // refusals and failures go to the status bar as errors
  onOpen: (file, source) => openFile(file),          // source.from: 'computer' | 'drop' | 'shelf' (with source.entry)
};
const open = openMenu(group7, {
  ...files,
  reopen: () => (autosave ? { what: 'take', run: reopenLast } : null), // "Reopen last take", asked on each opening
  extras: () => [{ label: 'Exercise packs…', run: showPacks }],        // { why } disables with a title
  // fromComputer: 'Open a run (.mtrun)…', shelf: false              // Timing
  // multiple: true                                  // Toolbox: the file dialog takes several; each readable one opens
});
// Ctrl/Cmd+O is §5.1's shared open key: the tool registers it, and the link gives Open… its title and key.
const keys = registerKeys({ tool: 'analyzer', shell, keys: [{ id: 'open', shared: 'open', run: () => open.open() }, /* … */] });
keys.link('open', open.button);                      // title "Open… (Ctrl+O)", aria-keyshortcuts "Control+O Meta+O"
const exp = exportMenu(group7, {
  say: shell.say,
  items: () => [                                     // asked on each opening, so labels and reasons follow the state
    { label: 'Take as MIDI file', run: saveMidi, why: take ? null : 'Nothing recorded yet: record, or open a file.' },
    { label: 'Samples (CSV)', run: saveCsv, note: 'Columns: …', id: 'export-csv' },
    { label: 'Put take on shelf', put: () => ({ name, source: 'analyzer', data }) }, // last, after a separator
  ],
});
const gear = settingsPopover(group7, {
  tool: 'practice',                                  // the dialog is named "Practice settings"; the button "Settings"
  say: shell.say,
  items: () => [
    { kind: 'control', label: 'Strictness', control: strictnessSelect },                // the tool wires its change
    { kind: 'control', label: 'Clock', control: clockBox, why: clockWhy },               // why: a reason line under it
    { kind: 'action', label: 'New', run: startOver, disabled: !hasScore, title: '…' },  // closes first, then runs
    { kind: 'block', el: storageViewEl },                                                // anything else, as it is
  ],
});
gear.refresh();                                      // after a state change while it is open; focus stays put
gear.close();                                        // on a page change that hides it (open, exp and gear all have it); focus stays put
const drop = acceptDrop(shell.main, files);          // { ...files, multiple: true } opens every file it reads
open.dispose(); exp.dispose(); gear.dispose(); drop.dispose();
```

- `popover(slot, { kind, label, panelLabel, name?, title?, align?, onOpen? })` gives `{ el, button, panel, menu,
  open, close, isOpen, test, dispose }`. The button has `aria-haspopup` (`dialog` or `menu`) and `aria-expanded`. A
  dialog's panel is the `role="dialog"`; a menu's panel holds the `role="menu"` list (`menu`, menu items only) and
  may hold lines after it. The panel opens below the button, aligned to its right edge by default, and stays in the
  window: its height stops `--s2` above the window's bottom and it scrolls, and a right-aligned panel that would
  leave the window on the left starts `--s2` from its left edge. One open at a time. Escape closes it with focus
  back on the button, in the capture phase so the tool's own Escape waits. In a text field inside, the first Escape
  is the field's; a second one there with no other key between closes it (ui-conventions §5.4). A
  press outside or Tab out closes it. On open, focus goes to the first menu item or the first enabled control, so
  Space and Enter there keep their native meaning; on the panel itself they stop there, so no take starts. A menu's
  items (`role="menuitem"`) move with ↑/↓, Home and End; ↓ or ↑ on the button opens it at the first or last item.
- `Open…`: its dialog `Open` holds, in §3.5's order, `From this computer…` (a file dialog taking `types`), `From the
  shelf` with the shelf list filtered to `types` (mounted on first opening), `Reopen last take|file`, then the
  extras. Every item closes the popover first. `open()` opens it; it has no key of its own (see `registerKeys`).
  `pick()` opens the file dialog with the menu closed (a start card's `Open a MIDI file…`): the same input as `From
  this computer…`, so the files open the same way, `multiple` included.
- Opening a file, from any source: the first file whose name ends in one of `types` (case ignored) goes to
  `onOpen`; none, and the status bar says `Error: <Tool> opens <types> files.` When more files came and one opened
  (no `multiple`), it says `Opened <name>; <n> other files not opened.` (`1 other file` for one). A throw or rejection from `onOpen`, an
  item's `run` or a shelf put is shown the same way, with its message.
- `Export`: a menu named `Export`. A note is a dim line after the menu, the description of its item. A disabled item stays reachable, says why in its title and does nothing when
  pressed. Picking closes the menu with focus on `Export`, then runs; a `put` item calls `shelfPut` and says
  `“<name>” is on the shelf.`
- `⚙`: the tool owns its controls and applies their changes at once (no Apply). An item left out of the list is
  hidden. A refresh moves only rows that changed, so an open select stays open and focus stays.
- Drop: while a file (not text or a link) is dragged over the page, an outline (dashed 2px `--focus`) covers the
  main area with the line `Drop to open <types> files`. It hides when the drag leaves the window, on drop, on
  `dragend`, and on the first pointer move after a drag the page didn't hear end. A drop or dragover that an element
  inside already handled (it called `preventDefault`: Librarian's folder zone) is left to that element.
- Words: `fileTypeWords(['.mid', '.midi', '.mtproj'])` is `.mid, .midi and .mtproj`; `refusalText` and
  `dropLineText` build the two lines from it.

### Tests

- Unit tests: every part's `test` has `isOpen()`, `open()`, `close()` (as Escape), `items()` (`{ label, disabled,
  why, note }` in order, read without the DOM) and `pick(label)` (as a press: closes first; throws when missing or
  disabled). Open… adds `choose(files)` (as the file dialog), `shelf()` (names it would list), `pickShelf(name)` and
  `seedShelf(file)` (puts a file on the shelf through Core, so a tool's e2e never writes the shelf's storage itself).
  The drop target's `test` has `active()`, `line()` and `drop(files)`.
- Playwright: buttons by role and name (`Open…`, `Export`, `Settings`), panels by role and name (`dialog` `Open`,
  `menu` `Export`, `dialog` `<Tool> settings`), ⚙ controls by label; the file dialog through `page.waitForEvent
  ('filechooser')` after pressing `From this computer…`; the drop line by its text. `e2e/ui-menus.spec.ts` checks the
  look against DESIGN.md.

## Storage view and export reminders (`src/storage.ts`)

Browser storage can be cleared, so each tool shows what it keeps and reminds the user to export (Core spec §4.7).

```ts
const view = mountStorageView(el, { ns: 'timing', onDeleted: () => resetRuns() }); // omit ns: every tool with data
await view.refresh();                                  // after the tool saved something

const banner = exportReminderBanner(bannerEl, 'timing', () => exportAllRuns()); // { after: days } optional
await banner.refresh();                                // after saves; shows or hides itself
```

- The view lists space per tool, the browser's figure for the whole site and quota, and whether the data is kept
  until the user clears it; when it isn't, a "Keep my data" button asks the browser (`requestPersistence`).
- Delete asks first, inline, naming what will be lost (`STORAGE_LABELS[ns].data`), then calls `clearNamespace` and
  `onDeleted`.
- The banner shows "… are only in this browser. Export them so clearing browser data can't lose them." when
  `exportReminder(ns)` is due. Its Export button calls the tool's export; the tool's export path itself calls
  `noteExport(ns)` (it runs from the tool's own menu too), and the banner checks again afterwards. "Not now" hides it
  until the next page load.
- `formatBytes(n)`: `512 bytes`, `1.5 KB`, `12 MB`.

## Shared shelf (`src/shelf.ts`)

The shelf panel and button, on top of core's shelf API (see `packages/core/README.md`).

```ts
import { mountShelf, putOnShelfButton } from '@miditools/ui';

// A panel listing the shelf: name, source tool, date, device and slot, size; Open, Rename, Remove per file.
const view = mountShelf(panelEl, {
  onOpen: (entry, data) => loadMidi(data, entry.name),
  filter: (e) => e.source !== 'librarian',   // optional
});
view.destroy();                               // when the panel goes away

// A button that puts the current file on the shelf and confirms next to it.
putOnShelfButton(toolbarEl, () => ({ name: title, source: 'toolbox', data: writeSmf(song) }));
// In a fixed bar, report in the tool's own status line instead of a span next to the button.
putOnShelfButton(headerEl, make, { label: 'Put on shelf', say: (text, error) => setStatus(text, error) });
```

- Rename and Remove work inline in the row; Remove asks "Remove from the shelf?" first (no modal dialogs).
- The panel refreshes on every shelf change, from this tab or another, and shows refusals (another schema version,
  unavailable storage) as a plain message in place of the list.
- `make()` may return null (nothing to put) or a promise. Styling uses `mt-shelf-*` classes and design tokens only.

### Adopting it in a tool

1. Producers: add `putOnShelfButton(el, () => ({ name, source: '<tool>', data }))` where the tool exports a MIDI file,
   or call `shelfPut` from an existing action and show its `ShelfError` message on failure.
2. Consumers: mount `mountShelf(el, { onOpen })` where the tool opens files, and feed `data` to the same reader as a
   file from disk.
3. Tests: `installFakeIndexedDB()` from `tests/fake-indexeddb.ts`, jsdom for the panel.

## Editable piano roll (`src/roll/`)

One lane per track and channel, drum lanes (channel 10) with voice names, a bar ruler, a velocity lane and a
playhead. The roll draws what it is given, reports the selection, and sends the user's edits to the host; it never
changes the data itself.

```ts
import { EditableRoll } from '@miditools/ui';

const roll = new EditableRoll({
  drumName: (pitch, ch) => profile.voices?.[pitch],      // optional; unnamed rows show the note name
  selectionChanged: (ids) => updateScope(ids),           // once per change
  edit: (edits, label, merge) => {                       // once per gesture, on release
    if (merge?.replaces) history.undoLast();             // a nudge run restated: replace its step
    const added = history.apply(edits, label, merge?.key); // your undo step; keep ids of changed notes
    roll.setData(currentData());
    return added;                                        // ids of notes `add` created, to select them
  },
  seek: (tick) => transport.seek(tick),                  // ruler click
  setLoop: (range) => transport.loop(range),             // ruler drag: whole bars
  drawVelocity: 100,                                     // drawn notes with nothing selected
});
host.append(roll.el);
roll.setData({ notes, ppq, meters: [{ tick: 0, count: 4, unit: 4 }], length, trackNames, ghost: original });
roll.playhead = tick; roll.playing = true; roll.follow(); roll.draw();
roll.selectedNotes(); roll.selectionRange();             // [startTick, endTick] or null
roll.select(ids); roll.selectAll(); roll.selectNone();
roll.setTool('draw'); roll.deleteSelected();
roll.refreshColors();                                    // after the host switches its theme class
roll.destroy();                                          // when the roll leaves the page
```

- Notes are `RollNote { id, track, ch, pitch, vel, start, end }` in ticks. Selection follows `id`, so the host
  decides identity: give an edited note the same id and it stays selected across `setData`; ids that vanish drop out.
- Click selects a note, Shift or Ctrl+click toggles one, dragging on empty space draws a box (Shift adds), and a
  click in the name column picks a lane or a row. Escape during a drag cancels it: nothing is sent, and the loop and the selection stay as they were before the
  press. An Escape that cancels a drag or clears the selection calls `preventDefault`, so the tool's own Escape
  (registerKeys skips a prevented press) doesn't also stop; with neither to do, Escape is the page's. Notes are drawn in `--data`; selected notes in `--accent` with an outline.
- Colours are read from the CSS tokens once and again when `prefers-color-scheme` changes; a host that switches
  its theme another way calls `refreshColors()`.
- `destroy()` disconnects the resize observer, cancels the pending first fit, cancels a drag under way like Escape
  and removes the colour-scheme listener; later `setData` and `draw` calls do nothing.
- Only lanes and notes inside the view are drawn; `lastDrawStats` (`{ lanes, notes }`) and `lastDrawMs` report the
  last frame, for tests and the large-file check.
- Edits are `RollEdit`s: `{ kind: 'move', id, dt, dp }`, `{ kind: 'resize', id, end }`, `{ kind: 'velocity', id,
  vel }`, `{ kind: 'delete', id }` and `{ kind: 'add', track, ch, pitch, vel, start, end }`, with a short label
  ("Move 3 notes", "Draw note"). During a drag the roll shows a preview; the list arrives once, on release. Return
  the ids of added notes from `edit` to select them (right away if `setData` already ran, else at the next one).
- Drag a note to move the selection (time on the grid, pitch by rows; drum hits only onto the lane's drum rows),
  drag its right edge to resize the selection (never shorter than a grid step, or a tick with snapping off); Alt
  drags off the grid. The draw tool adds a note where you drag on empty space (at least a grid step, the last
  selected note's velocity, else `drawVelocity`), and removes a drum hit you draw on. In the velocity lane, drag a
  bar to set that note's velocity (a selected note's bar sets the whole selection to it, in one edit), or drag a line to set the velocities of the notes it crosses (the selected ones,
  or all when none is selected), clamped 1–127. On the ruler a click seeks (snapped), a drag sets a loop of whole
  bars and dragging a loop edge moves it to another bar line; `roll.loop` shows it until the host sets it.
- Keys act only while the roll's scroll area has focus (never while typing in its toolbar), and are prevented only
  when they did something. Ctrl stands for Cmd too:

  | Key | With a selection |
  | --- | --- |
  | Left / Right | move a grid step (a sixteenth with the grid off); Alt: one tick |
  | Up / Down | a semitone; Shift: an octave; drum notes move to the lane's next drum row |
  | Alt+Up / Down | velocity ±1, differences kept, inside 1–127 |
  | Ctrl+Left / Right | resize the end by a grid step, never shorter than a step (a tick with the grid off) |
  | Delete, Backspace | delete (`deleteSelected()`) |
  | Ctrl+C / X | copy / cut ("Cut 3 notes", one edit) to the roll's own clipboard, not the system's |
  | Ctrl+D | duplicate right after the selection's end, on the grid ("Duplicate 3 notes") |
  | Ctrl+V | paste at the playhead, snapped, into the copied tracks and channels ("Paste 3 notes"); needs no selection |
  | Ctrl+A, Escape | select all; select none |

  Pasted and duplicated notes arrive as `add` edits, so the ids `edit` returns get selected. Nudges clamp like the
  mouse does.
- Nudges of one kind in a row (less than a second apart, same selection, no other change to the notes in between)
  form one undo step: each one calls `edit` with `merge: RollMerge { key, replaces }`. The first has
  `replaces: false`; the next ones restate the whole run from the notes before it (`move` by the total so far), with
  `replaces: true`, so the host undoes its previous step (sent with that `key`) and applies these instead. A run
  pressed back to where it started sends an empty edit list. Other edits come without `merge`.
- The key map and the nudge maths are pure functions in `roll/keys.ts` (`rollKeyAction`, `nudgeEdits`,
  `applyEdits`).
- The drag maths are pure functions in `roll/edit.ts` (`moveDelta`, `resizeEnds`, `drawSpan`, `velFromY`,
  `velBarAt`, `velocityLine`, `loopFromDrag`, `moveLoopEdge`, `barEdgeNear`).
- The layout and hit-testing are pure functions in `roll/model.ts` (`rollLanes`, `rollBars`, `noteAt`,
  `notesInBox`, `gridTicks`, `snapTo`, `bbt`, `barRange`); `roll.geometry()` gives the current `RollLayout` to feed
  them.

## Groove strips (`src/groove.ts`)

One strip of steps per row (a drum voice): a velocity bar and a timing tick per step, for Analyzer's groove card
and Practice's timing view.

```ts
import { GrooveStrip } from '@miditools/ui';

const groove = new GrooveStrip(el, {
  steps: 16, beats: [0, 4, 8, 12],
  rows: [{ id: 'kick', label: 'Kick', title: 'Demo · ch 10, note 36', velocity: [100, null, …], offsetMs: [-5, null, …], hits: [4, null, …] }],
  show: 'both',            // 'velocity' | 'timing' | 'both'
  numbers: 'row',          // 'none' | 'row' | 'staggered': signed ms per step under each strip
  stepLabels: null,        // or one label per step, e.g. ['1', 'e', '&', 'a', …]; null: "Step n"
  table: { caption: 'Drum hits per step: average velocity and timing offset (ms)', rowHeader: 'Drum' },
  toleranceMs: 20,         // or null
  empty: 'No drums in this session.',
  onPoint: (p) => roll.point(p),   // { row, step } on hover or focus, null when let go
});
groove.update(nextOptions);  // whole options again; focus and the tab stop follow the same row|step
groove.destroy();
```

- A step has a hit when it has a velocity or an offset; `velocity: null` (offsets only) leaves out bars and the
  velocity in labels. Only steps with a hit get a zone (`rect.zone`, `data-key="<row>|<step>"`). Row ids must be
  unique, and `stepLabels` (when not null) must have `steps` entries: the constructor and `update` throw otherwise.
- `hits` is required: a count per step (null: none there), or null for the whole row. Counts are not drawn; they end
  the zone label (`, 3 hits`, `, 1 hit`, `, 0 hits`) and the table cell.
- Bars rise from the bottom, `max(2, vel/127 × 18)` of 22. The tick sits at the cell centre plus
  `clamp(off/30, −1, 1) × 9`: ±30 ms reaches the edge, left is early. A later or earlier hit is clamped, and its real
  value stays in the label and, with `numbers`, in the visible number (rounded: `+48`, `−12`, `0`). The velocity view
  shows no ticks and no numbers.
- `numbers: 'row'` draws one aria-hidden line, one number per cell. `'staggered'`, for cells too narrow for a number,
  draws two aria-hidden lines (`.nums.stagger`): steps 1, 3, 5… on the first, 2, 4, 6… on the second, each in its own
  grid column (`data-step`, `grid-column`) and widened to two cells less 4 px by
  `margin-inline: calc(-50% + var(--s1) / 2)`, so it stays centred on its step and neighbours on a line keep a 4 px
  (`--s1`) gap. A number wider than its box spills evenly on both sides (flex centring). At 13.5 px cells (a 320 px
  strip with the default name column) two-digit numbers fit their box; a three-digit one (28–29 px, by font) spills,
  coming within 2 px of its neighbours, and two three-digit neighbours on a line overlap.
- CSS custom property `--mt-groove-name-w` (default `96px`) sets the width of the row-name column.
- Beyond `toleranceMs` (strictly), the cell, tick, zone and number get class `out` and the label ends in
  `, outside ±<tol> ms`.
- Keys (roving tabindex, one zone in the tab order, the last one focused): Left/Right, Home/End along a strip,
  Up/Down to the nearest step of the next strip; at an edge focus stays.
- Labels: strip `<label>: steps with hits`, zone `<label>, <step>: velocity <v>, <±ms> ms` (or `no timing`), then
  `, outside ±<tol> ms` and `, <n> hits` when they apply; `<step>` is the step label, or `step <n>` with
  `stepLabels: null`. A visually hidden table has `table.caption`, `table.rowHeader` over the row names, and a column
  per step headed by its step label (or `Step <n>`).
- Pointing: hover or focus points at a zone. Leaving it or blurring it moves the point to the zone still focused or
  hovered (so leaving a focused zone keeps its point), and only with neither sends `onPoint(null)`.
- `update` rebuilds; a point whose zone is gone is let go with `onPoint(null)`. `destroy` removes its listeners and
  empties the element; nothing points afterwards.
- Tests use `groove.test`: `zone(row, step)`, `key('ArrowRight')` (on the focused zone, else the tab stop),
  `hover(row, step)`.
