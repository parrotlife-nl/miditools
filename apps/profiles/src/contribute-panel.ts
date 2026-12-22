/** The Contribute section of a device page (Profiles proposal §7): exports, attribution, what's missing. */
import { attributionText, controlsCsvOf, download, loadUpstreamTodo, triggersCsvOf } from '@miditools/core';
import type { DeviceExtension, DeviceProfile, UpstreamTodo } from '@miditools/core';
import { h, noticeBar, showNotice } from '@miditools/ui';
import { chartText, contributionFiles, contributionNames, contributionZip, missingFacts, mtdeviceText, needsNotice, onceUntilFailure, todoText, upstreamCorrections, type FetchText } from './contribute';
import { sectionId } from './device';

export interface ContributeOptions {
  /** The status bar message: an export happened and needs nothing (ui-conventions §3.7). */
  say: (text: string) => void;
  /** The shell's notice slot: an export or the list below that failed (ui-conventions §3.7). */
  notice: HTMLElement;
  /** Called after every export (My devices: the export reminder's bookkeeping). */
  onExport?: () => void;
  /** A built-in device: start a My device from it, to change it before contributing. */
  onCopy?: () => void;
  now?: () => Date;
  /** Saves a file; tests pass their own. */
  save?: (data: Blob | string, name: string, type: string) => void;
  /** Loads the MIDI Guide licence text for the ZIP; tests pass their own. */
  fetchText?: FetchText;
  /** Loads the published list of devices not in MIDI Guide yet; tests pass their own. */
  upstreamTodo?: () => Promise<UpstreamTodo>;
}

const NOT_IN_GUIDE = 'Not in MIDI Guide yet';
const LIST_NOTICE = 'not-in-guide-list';

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** The published list, fetched once per session; a failed load is dropped so the next device page fetches again. */
const sharedUpstreamTodo = onceUntilFailure(() => loadUpstreamTodo());

/**
 * The devices MIDI Guide has no file for yet, filled in when the list arrives. A failed load is a problem notice with
 * Try again (ui-conventions §3.7); the rest of Contribute works without it, and the group says the list is not there.
 */
function notInGuide(load: () => Promise<UpstreamTodo>, notice: HTMLElement): HTMLElement {
  const heading = h('h4', { tabindex: -1 }, NOT_IN_GUIDE);
  const body = h('div', {});
  let loading = false;
  const show = async (again = false) => {
    if (loading) return;
    loading = true;
    body.setAttribute('aria-busy', 'true');
    // A retry keeps the notice, and focus on its Try again, until the list is there or fails again.
    body.replaceChildren(h('p', { class: 'dim' }, again ? 'Loading the list again…' : 'Loading the list…'));
    let list: UpstreamTodo;
    try {
      list = await load();
    } catch (e) {
      body.replaceChildren(h('p', { class: 'dim' }, 'The list could not be loaded.'));
      body.removeAttribute('aria-busy');
      loading = false;
      // A device page left while the list loaded says nothing on the next page. A Try again that fails the same way is
      // said again, so the retry is not met with silence.
      if (group.isConnected)
        showNotice(notice, {
          id: LIST_NOTICE,
          kind: 'problem',
          state: `${NOT_IN_GUIDE}: the list could not be loaded.`,
          text: message(e),
          actions: [{ label: 'Try again', onClick: () => void show(true) }],
        }, { again });
      return;
    }
    body.replaceChildren(
      list.devices.length
        ? h(
            'ul',
            { class: 'notes', 'aria-label': NOT_IN_GUIDE },
            ...list.devices.map((d) => h('li', {}, `${d.manufacturer} ${d.model}: `, h('span', { class: 'dim' }, chartText(d.chart)))),
          )
        : h('p', { class: 'dim' }, 'None: every device on the list has a MIDI Guide file now.'),
    );
    body.removeAttribute('aria-busy');
    loading = false;
    noticeBar(notice).clear(LIST_NOTICE);
    // The retry was pressed in the notice, which is gone: focus goes to the section it loaded.
    if (again) heading.focus();
  };
  const group = h(
    'div',
    { class: 'group' },
    heading,
    h('p', { class: 'dim' }, 'MIDI Guide has no file for these devices. Anyone with the manual can write the CSV from its MIDI chart and send it upstream to MIDI Guide; each entry says where the chart is.'),
    body,
  );
  void show();
  return group;
}

const baseName = (path: string) => path.slice(path.lastIndexOf('/') + 1);

export function contributePanel(p: DeviceProfile, ext: DeviceExtension, opts: ContributeOptions): HTMLElement {
  const now = opts.now ?? (() => new Date());
  const save = opts.save ?? download;
  const names = contributionNames(p);
  const csv = controlsCsvOf(p);
  const trig = triggersCsvOf(p);
  // A failure is a problem notice (ui-conventions §3.7); a done export is the status bar's.
  const done = (what: string) => {
    noticeBar(opts.notice).clear('export');
    opts.say(what);
    opts.onExport?.();
  };
  const fail = (e: unknown) => {
    showNotice(opts.notice, { id: 'export', kind: 'problem', state: 'Not exported.', text: e instanceof Error ? e.message : String(e) });
  };
  const exportFile = (make: () => string, name: string, type: string) => () => {
    try {
      save(make(), baseName(name), type);
      done(`Saved ${baseName(name)}.`);
    } catch (e) {
      fail(e);
    }
  };
  const missing = missingFacts(p);
  const upstream = upstreamCorrections(p);
  return h(
    'section',
    { class: 'sec contribute', id: sectionId('contribute'), 'aria-labelledby': `${sectionId('contribute')}-h` },
    h('h3', { id: `${sectionId('contribute')}-h`, tabindex: -1 }, 'Contribute'),
    h('p', { class: 'dim' }, 'CC and note rows as MIDI Guide CSV, for a pull request or an email to MIDI Guide; the extension as a .mtdevice file, for a pull request to Miditools.'),
    opts.onCopy ? h('p', {}, h('button', { type: 'button', class: 'btn', onclick: () => opts.onCopy!() }, 'Change it in My devices'), ' ', h('span', { class: 'dim' }, 'Makes your own copy to edit before you export.')) : null,
    h(
      'p',
      { class: 'actions' },
      h('button', { type: 'button', class: 'btn', disabled: !csv, onclick: exportFile(() => csv!, names.csv, 'text/csv') }, 'CC rows (.csv)'),
      h('button', { type: 'button', class: 'btn', disabled: !trig, onclick: exportFile(() => trig!, names.triggers, 'text/csv') }, 'Note rows (.triggers.csv)'),
      h('button', { type: 'button', class: 'btn', onclick: exportFile(() => mtdeviceText(ext, now(), p.attribution), names.mtdevice, 'application/json') }, 'Extension (.mtdevice)'),
      h(
        'button',
        {
          type: 'button',
          class: 'btn',
          onclick: async () => {
            try {
              const name = `${baseName(names.mtdevice).replace(/\.mtdevice$/, '')} contribution.zip`;
              save(await contributionZip(contributionFiles(p, ext, now()), p.attribution, opts.fetchText), name, 'application/zip');
              done(`Saved ${name}.`);
            } catch (e) {
              fail(e);
            }
          },
        },
        'All files with attribution (.zip)',
      ),
    ),
    h(
      'p',
      { class: 'dim' },
      p.attribution.length
        ? `The CSV files carry no attribution: it travels with the ZIP (${baseName(names.attribution)}${needsNotice(p.attribution) ? ' and MIDI Guide’s licence text' : ''}); the .mtdevice file says it in one notes line.`
        : 'This device credits no other work, so its files carry no attribution.',
    ),
    h(
      'div',
      { class: 'group' },
      h('h4', {}, 'Attribution'),
      p.attribution.length
        ? h('div', {}, h('p', { class: 'dim' }, 'The data is shared under the licences below: keep this attribution with the files you share.'), h('pre', { class: 'attribution', 'aria-label': 'Attribution' }, attributionText(p.attribution)))
        : h('p', { class: 'dim', 'aria-label': 'Attribution' }, 'Nothing to credit: the data is your own, or from General MIDI (CC0).'),
    ),
    h(
      'div',
      { class: 'group' },
      h('h4', {}, 'What’s missing'),
      missing.length
        ? h('ul', { class: 'notes missing-list', 'aria-label': 'What’s missing' }, ...missing.map((m) => h('li', { 'data-missing': m.id }, m.text)))
        : h('p', { class: 'dim' }, 'Nothing on the checklist is missing.'),
    ),
    h(
      'div',
      { class: 'group' },
      h('h4', {}, 'Known upstream corrections'),
      upstream.length
        ? h('ul', { class: 'notes', 'aria-label': 'Known upstream corrections' }, ...upstream.map((t) => h('li', {}, todoText(t.text), h('span', { class: 'dim' }, ` (${t.where})`))))
        : h('p', { class: 'dim' }, 'None: no line of this profile is marked TODO(upstream):.'),
    ),
    notInGuide(opts.upstreamTodo ?? sharedUpstreamTodo, opts.notice),
  );
}
