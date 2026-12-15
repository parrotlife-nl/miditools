/**
 * MIDI activity: per port, 16 channel lights that show what arrived in the last second (notes, controllers, other),
 * messages per second, and running counters. Each light carries a letter and a shape as well as its fill, so it never
 * relies on colour.
 */
import { h } from '@miditools/ui';
import type { Snapshot } from '../../engine';
import { sparkline, srTable, waiting } from '../format';
import type { CardEnv, CardModule } from './card';

/** Rate history for the sparklines: one point per quarter second, the last 30 s. */
const SAMPLE_MS = 250;
const HISTORY = 120;

type Kinds = { notes: number; cc: number; other: number };

const KIND_WORD: [keyof Kinds, string, string][] = [
  ['notes', 'N', 'notes'],
  ['cc', 'C', 'controllers'],
  ['other', 'O', 'other messages'],
];

/** Ports seen, in a stable order, with per-channel activity and messages per second. */
function ports(s: Snapshot) {
  const ids = new Set<string>(s.voices.map((v) => v.port));
  for (const voice of Object.keys(s.activity.perVoice)) ids.add(voice.slice(0, voice.lastIndexOf(':')));
  return [...ids].sort().map((port) => {
    const channels: Kinds[] = Array.from({ length: 16 }, (_, i) => s.activity.perVoice[`${port}:${i + 1}`] ?? { notes: 0, cc: 0, other: 0 });
    const rate = channels.reduce((a, c) => a + c.notes + c.cc + c.other, 0) + (s.clock.port === port ? s.activity.clockPerSecond : 0);
    return { port, channels, rate };
  });
}

export const activityCard: CardModule = {
  id: 'activity',
  title: 'MIDI activity',
  explain: 'Is MIDI arriving, on which channels, and what kind?',
  min: { w: 3, h: 3 },
  max: { w: 8, h: 6 },
  size: { w: 6, h: 4 },
  views: [{ id: 'show', label: 'Show', options: [['lights', 'Lights'], ['sparklines', 'Sparklines']], initial: 'lights' }],
  create() {
    const el = h('div', { class: 'card-body activity' });
    const history = new Map<string, { x: number; y: number }[]>();
    let lastSample = -Infinity;
    let lastSig = '';

    const render = (s: Snapshot, views: Record<string, string>, env: CardEnv, list: ReturnType<typeof ports>) => {
      el.replaceChildren();
      const t = s.activity.totals;
      const counts = h(
        'dl',
        { class: 'act-counts' },
        ...(
          [
            ['Notes', t.notes, 'Note-on messages received this take.'],
            ['CC', t.cc, 'Controller messages (knobs, pedals, mod wheel) received this take.'],
            ['Clock', t.clock, 'MIDI clock pulses received this take (24 per beat).'],
            ['SysEx', t.sysex, 'System exclusive messages (device dumps and settings) received this take.'],
          ] as [string, number, string][]
        ).map(([k, v, why]) => h('div', { title: why }, h('dt', { class: 'dim' }, k), h('dd', { class: 'num' }, String(v)))),
      );
      if (!list.length) {
        el.append(waiting(env.live ? 'Listening… ports appear here as soon as a message arrives.' : env.idle), counts);
        return;
      }
      const total = list.reduce((a, p) => a + p.rate, 0);
      el.append(h('div', { class: 'stat', title: 'Messages per second over the last second, every port and type together (clock included).' }, h('span', { class: 'big2 num' }, String(total)), h('span', { class: 'dim' }, ' messages per second')));
      if (views.show === 'sparklines') {
        el.append(
          h(
            'div',
            { class: 'act-ports' },
            ...list.map((p) => {
              const pts = history.get(p.port) ?? [];
              const line = sparkline(pts, `${env.portName(p.port)}: messages per second over the last ${Math.round((pts.length * SAMPLE_MS) / 1000)} seconds`, { hgt: 28, zero: true });
              return h('div', { class: 'act-port' }, h('span', { class: 'sname' }, env.portName(p.port), h('span', { class: 'num dim' }, ` ${p.rate}/s`)), line ?? h('span', { class: 'sub dim' }, 'Collecting…'));
            }),
          ),
        );
      } else {
        el.append(
          h(
            'div',
            { class: 'act-ports' },
            ...list.map((p) =>
              h(
                'div',
                { class: 'act-port' },
                h('span', { class: 'sname' }, env.portName(p.port), h('span', { class: 'num dim' }, ` ${p.rate}/s`)),
                h(
                  'div',
                  { class: 'lights', 'aria-hidden': 'true' },
                  ...p.channels.map((c, i) => {
                    const on = KIND_WORD.filter(([k]) => c[k] > 0);
                    const cls = on.length ? `light on ${on[0][0]}` : 'light';
                    return h('span', { class: cls, title: `Channel ${i + 1}: ${on.length ? on.map(([k, , w]) => `${c[k]} ${w}`).join(', ') : 'quiet'} in the last second` }, h('span', { class: 'ch num' }, String(i + 1)), h('span', { class: 'kind' }, on.map(([, l]) => l).join('') || '·'));
                  }),
                ),
              ),
            ),
          ),
          h('p', { class: 'sub dim' }, 'N notes (filled) · C controllers (outlined) · O other (dashed) · · quiet'),
        );
      }
      el.append(
        counts,
        srTable(
          'Messages per channel in the last second',
          ['Port and channel', 'Notes', 'Controllers', 'Other'],
          list.flatMap((p) => p.channels.map((c, i) => [`${env.portName(p.port)} ch ${i + 1}`, c.notes, c.cc, c.other]).filter((r) => (r[1] as number) + (r[2] as number) + (r[3] as number) > 0)),
        ),
      );
    };

    return {
      el,
      update(s, views, env) {
        const list = ports(s);
        // A marker's stored snapshot is from earlier in this session: it is no new session and no new sample.
        const sampling = env.viewing === null;
        // A new session starts the timeline again.
        if (sampling && s.t < lastSample) {
          history.clear();
          lastSample = -Infinity;
        }
        if (sampling && s.t - lastSample >= SAMPLE_MS) {
          lastSample = s.t;
          for (const p of list) {
            const pts = history.get(p.port) ?? [];
            pts.push({ x: s.t, y: p.rate });
            if (pts.length > HISTORY) pts.shift();
            history.set(p.port, pts);
          }
        }
        const sig = JSON.stringify([list, s.activity.totals, views, env.live, env.idle, views.show === 'sparklines' ? lastSample : 0]);
        if (sig === lastSig) return;
        lastSig = sig;
        render(s, views, env, list);
      },
    };
  },
};
