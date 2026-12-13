/** The Contribute section of a device page (Profiles proposal §7): exports, attribution, what's missing. */
import { download, zipFiles } from '@miditools/core';
import type { DeviceExtension, DeviceProfile } from '@miditools/core';
import { h } from '@miditools/ui';
import { attributionText, contributionFiles, contributionNames, controlsCsvOf, missingFacts, mtdeviceText, triggersCsvOf, upstreamCorrections } from './contribute';
import { sectionId } from './device';

export interface ContributeOptions {
  /** Called after every export (My devices: the export reminder's bookkeeping). */
  onExport?: () => void;
  /** A built-in device: start a My device from it, to change it before contributing. */
  onCopy?: () => void;
  now?: () => Date;
  /** Saves a file; tests pass their own. */
  save?: (data: Blob | string, name: string, type: string) => void;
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
      h('button', { type: 'button', class: 'btn', onclick: exportFile(() => mtdeviceText(ext, now()), names.mtdevice, 'application/json') }, 'Extension (.mtdevice)'),
      h(
        'button',
        {
          type: 'button',
          class: 'btn',
          onclick: async () => {
            try {
              const name = `${baseName(names.mtdevice).replace(/\.mtdevice$/, '')} contribution.zip`;
              save(await zipFiles(contributionFiles(p, ext, now())), name, 'application/zip');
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
      'div',
      { class: 'group' },
      h('h3', {}, 'Attribution'),
      h('p', { class: 'dim' }, `The data is shared under the licences below: keep this attribution with the files you share. The ZIP carries it as ${baseName(names.attribution)}.`),
      h('pre', { class: 'attribution', 'aria-label': 'Attribution' }, attributionText(p.attribution)),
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
        ? h('ul', { class: 'notes', 'aria-label': 'Known upstream corrections' }, ...upstream.map((t) => h('li', {}, t.text.replace(/^TODO:?\s*/, ''), h('span', { class: 'dim' }, ` (${t.where})`))))
        : h('p', { class: 'dim' }, 'None: no TODO line of this profile asks for a MIDI Guide correction.'),
    ),
  );
}
