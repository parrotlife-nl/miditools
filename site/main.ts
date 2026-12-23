// The start page builds its rows from the shared TOOLS list, so a name or one-liner changed in Core §2 changes here too.
import { TOOLS, buildAppBar, h, type ToolId } from '@miditools/ui';
import './site.css';

type Need = 'Try it without a device' | 'Works with files only' | 'No device needed';
type Status = 'Ready' | 'Preview' | 'Coming later';

// ui-conventions §3.1: the groups, the "what you need" tag and the status of each tool.
const GROUPS: { heading: string; tools: ToolId[] }[] = [
  { heading: 'Play and learn', tools: ['score', 'analyzer', 'practice'] },
  { heading: 'Look after your gear', tools: ['timing', 'librarian', 'profiles'] },
  { heading: 'Fix files', tools: ['toolbox'] },
];
const NEED: Record<ToolId, Need> = {
  score: 'Try it without a device',
  analyzer: 'Try it without a device',
  practice: 'Try it without a device',
  timing: 'Try it without a device',
  librarian: 'Try it without a device',
  toolbox: 'Works with files only',
  profiles: 'No device needed',
};
const STATUS: Record<ToolId, Status> = {
  score: 'Ready', analyzer: 'Ready', practice: 'Ready', timing: 'Ready', librarian: 'Ready', toolbox: 'Ready', profiles: 'Ready',
};

document.body.prepend(buildAppBar());

document.getElementById('groups')!.append(
  ...GROUPS.map((g) =>
    h('section', { class: 'group' },
      h('h2', {}, g.heading),
      h('ul', { class: 'tools' },
        g.tools.map((id) => {
          const t = TOOLS.find((x) => x.id === id)!;
          const name = STATUS[id] === 'Coming later' ? h('span', { class: 'name' }, t.name) : h('a', { class: 'name', href: t.path }, t.name);
          return h('li', {}, name, h('span', { class: 'line' }, t.line), h('span', { class: 'need dim' }, NEED[id]), h('span', { class: 'state' }, STATUS[id]));
        }),
      ),
    ),
  ),
);
