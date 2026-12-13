/** The Contribute section of a device page (Profiles proposal §7): exports, attribution, what's missing. */
import { attributionText, controlsCsvOf, download, loadUpstreamTodo, triggersCsvOf } from '@miditools/core';
import type { DeviceExtension, DeviceProfile, UpstreamTodo } from '@miditools/core';
import { h } from '@miditools/ui';
import { chartText, contributionFiles, contributionNames, contributionZip, missingFacts, mtdeviceText, needsNotice, todoText, upstreamCorrections, type FetchText } from './contribute';
import { sectionId } from './device';

export interface ContributeOptions {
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

/**
 * The devices MIDI Guide has no file for yet, filled in when the list arrives. A failed load is a quiet line with
 * Try again: the rest of Contribute works without it.
 */
function notInGuide(load: () => Promise<UpstreamTodo>): HTMLElement {
  const body = h('div', { 'aria-live': 'polite' });
  const show = async () => {
    body.replaceChildren(h('p', { class: 'dim' }, 'Loading the list…'));
    let list: UpstreamTodo;
    try {
      list = await load();
    } catch {
      body.replaceChildren(
        h('p', { class: 'dim', 'data-state': 'failed' }, 'The list could not be loaded. ', h('button', { type: 'button', class: 'link', onclick: () => void show() }, 'Try again')),
      );
      return;
    }
    body.replaceChildren(
      list.devices.length
        ? h(
            'ul',
            { class: 'notes', 'aria-label': NOT_IN_GUIDE },
            ...list.devices.map((d) => h('li', {}, `${d.manufacturer} ${d.model}`, h('span', { class: 'dim' }, ` (${chartText(d.chart)})`))),
          )
        : h('p', { class: 'dim' }, 'None: every device on the list has a MIDI Guide file now.'),
    );
  };
  void show();
  return h(
    'div',
    { class: 'group' },
    h('h3', {}, NOT_IN_GUIDE),
    h('p', { class: 'dim' }, 'MIDI Guide has no file for these devices. Anyone with the manual can write the CSV from its MIDI chart and send it upstream to MIDI Guide; each entry says where the chart is.'),
    body,
  );
}

const baseName = (path: string) => path.slice(path.lastIndexOf('/') + 1);

export function contributePanel(p: DeviceProfile, ext: DeviceExtension, opts: ContributeOptions = {}): HTMLElement {
  const now = opts.now ?? (() => new Date());
  const save = opts.save ?? download;
  const names = contributionNames(p);
  const said = h('p', { class: 'msg', role: 'status' });
  const csv = controlsCsvOf(p);
  const trig = triggersCsvOf(p);
  const done = (what: string) => {
    said.textContent = what;
    opts.onExport?.();
  };
  const fail = (e: unknown) => {
    said.textContent = `Not exported: ${e instanceof Error ? e.message : String(e)}`;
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
    h('h2', { id: `${sectionId('contribute')}-h`, tabindex: -1 }, 'Contribute'),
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
    said,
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
      h('h3', {}, 'Attribution'),
      p.attribution.length
        ? h('div', {}, h('p', { class: 'dim' }, 'The data is shared under the licences below: keep this attribution with the files you share.'), h('pre', { class: 'attribution', 'aria-label': 'Attribution' }, attributionText(p.attribution)))
        : h('p', { class: 'dim', 'aria-label': 'Attribution' }, 'Nothing to credit: the data is your own, or from General MIDI (CC0).'),
    ),
    h(
      'div',
      { class: 'group' },
      h('h3', {}, 'What’s missing'),
      missing.length
        ? h('ul', { class: 'notes missing-list', 'aria-label': 'What’s missing' }, ...missing.map((m) => h('li', { 'data-missing': m.id }, m.text)))
        : h('p', { class: 'dim' }, 'Nothing on the checklist is missing.'),
    ),
    h(
      'div',
      { class: 'group' },
      h('h3', {}, 'Known upstream corrections'),
      upstream.length
        ? h('ul', { class: 'notes', 'aria-label': 'Known upstream corrections' }, ...upstream.map((t) => h('li', {}, todoText(t.text), h('span', { class: 'dim' }, ` (${t.where})`))))
        : h('p', { class: 'dim' }, 'None: no line of this profile is marked TODO(upstream):.'),
    ),
    notInGuide(opts.upstreamTodo ?? (() => loadUpstreamTodo())),
  );
}
