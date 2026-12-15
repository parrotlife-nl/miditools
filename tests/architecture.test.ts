/**
 * Dependency rules of Core spec §3, checked on every import in the repository:
 * - core imports nothing else in the repository; notation and ui may import core only (not each other);
 * - apps import packages, never another app; nothing imports from an app or the start page;
 * - across areas, code imports a package by its bare name (`@miditools/core`), never a file inside it
 *   (`@miditools/core/...` or a relative path into another package, app or the start page); only tests use tests/.
 *   The one exception is a stylesheet a package exports on its own (PACKAGE_STYLES).
 * And Core spec §4.1: nothing outside packages/core/src/midi/ touches Web MIDI.
 */
import { describe, expect, test } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';

const ROOT = decodeURIComponent(new URL('..', import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, '$1').replace(/\/$/, '');
const subdirs = (dir: string) =>
  readdirSync(`${ROOT}/${dir}`, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name);
/** Every folder under packages/ and apps/, so a new package or tool is checked without editing this file. */
const PACKAGES = subdirs('packages');
const APPS = subdirs('apps');
/** Which packages each package may import (Core spec §3); a package missing here may import none. */
const PACKAGE_DEPS: Record<string, string[]> = { core: [], notation: ['core'], ui: ['core'] };
/**
 * Stylesheets a tool imports by path. ui's base rules can't load with the tokens while tools still carry their own
 * copies of those classes, so each tool imports them when it switches.
 */
const PACKAGE_STYLES: Record<string, string[]> = { ui: ['base.css'] };

/** Area of a repository path: 'core' | 'notation' | 'ui' | 'app:<name>' | top-level folder name. */
function areaOf(path: string): string {
  const [top, name] = path.split('/');
  if (top === 'packages') return name;
  if (top === 'apps') return `app:${name}`;
  return top;
}

const isTestFile = (path: string) => /(^|\/)(tests|e2e)\//.test(path);

function resolve(from: string, spec: string): string {
  const parts = from.split('/').slice(0, -1);
  for (const seg of spec.split('/')) {
    if (seg === '..') parts.pop();
    else if (seg !== '.') parts.push(seg);
  }
  return parts.join('/');
}

/** Rule violations for one import of `spec` in the repository file `from` (path relative to the root). */
function violations(from: string, spec: string): string[] {
  const src = areaOf(from);
  const out: string[] = [];
  let target: string | null = null;
  if (spec.startsWith('@miditools/')) {
    const [, name, ...rest] = spec.split('/');
    if (rest.length && !(rest.length === 1 && PACKAGE_STYLES[name]?.includes(rest[0]))) out.push(`deep import ${spec}: import from @miditools/${name} instead`);
    if (!PACKAGES.includes(name)) out.push(`unknown package ${spec}`);
    target = name;
  } else if (spec.startsWith('.')) {
    const path = resolve(from, spec);
    const dst = areaOf(path);
    if (dst !== src && (PACKAGES.includes(dst) || dst.startsWith('app:') || dst === 'site')) out.push(`relative import into ${dst} (${spec}): use its package name`);
    if (dst !== src && dst === 'tests' && !isTestFile(from)) out.push(`only tests may import from tests/ (${spec})`);
    target = dst;
  } else return out; // npm dependency or node: builtin
  if (target === src) return out;
  if (PACKAGES.includes(src) && PACKAGES.includes(target) && !(PACKAGE_DEPS[src] ?? []).includes(target)) out.push(`${src} may not import ${target}`);
  if (target.startsWith('app:') || target === 'site') out.push(`nothing may import from ${target}`);
  return out;
}

function listTs(dir: string, rel = ''): string[] {
  const out: string[] = [];
  for (const e of readdirSync(`${ROOT}/${dir}${rel}`, { withFileTypes: true })) {
    const path = `${rel}/${e.name}`;
    if (e.isDirectory()) {
      if (e.name !== 'node_modules') out.push(...listTs(dir, path));
    } else if (e.name.endsWith('.ts')) out.push(`${dir}${path}`);
  }
  return out;
}

const IMPORT = /(?:^|[\s;])(?:import|export)\s[^'"`;]*?from\s*['"]([^'"]+)['"]|(?:^|[\s;])import\s*['"]([^'"]+)['"]|import\(\s*(?:\/\*.*?\*\/\s*)?['"]([^'"]+)['"]\s*\)/gm;

function importsOf(path: string): string[] {
  const text = readFileSync(`${ROOT}/${path}`, 'utf8');
  return [...text.matchAll(IMPORT)].map((m) => m[1] ?? m[2] ?? m[3]);
}

describe('dependency rules (Core spec §3)', () => {
  const dirs = readdirSync(ROOT, { withFileTypes: true })
    .filter((e) => e.isDirectory() && ['packages', 'apps', 'site', 'tests', 'e2e', 'spike'].includes(e.name))
    .map((e) => e.name);
  const files = dirs.flatMap((d) => listTs(d));

  test('every package has an index, every app a main', () => {
    expect(PACKAGES).toEqual(expect.arrayContaining(['core', 'notation', 'ui']));
    for (const p of PACKAGES) expect(files).toContain(`packages/${p}/src/index.ts`);
    expect(APPS).toContain('score');
    for (const a of APPS) expect(files).toContain(`apps/${a}/src/main.ts`);
  });

  test('no import breaks a rule', () => {
    const problems = files.flatMap((f) => importsOf(f).flatMap((spec) => violations(f, spec).map((v) => `${f}: ${v}`)));
    expect(problems).toEqual([]);
  });

  test('the scan sees imports', () => {
    expect(importsOf('apps/score/src/app.ts')).toContain('@miditools/core');
    expect(importsOf('apps/score/src/app.ts')).toContain('./pdf');
  });

  test('the rules catch what they forbid', () => {
    expect(violations('packages/core/src/a.ts', '@miditools/notation')).toHaveLength(1);
    expect(violations('packages/ui/src/a.ts', '@miditools/notation')).toHaveLength(1);
    expect(violations('packages/notation/src/a.ts', '@miditools/ui')).toHaveLength(1);
    expect(violations('packages/notation/src/a.ts', '@miditools/core/model/raw')).toHaveLength(1);
    expect(violations('packages/notation/src/a/b.ts', '../../../core/src/model/raw')).not.toHaveLength(0);
    expect(violations('apps/score/src/a.ts', '../../practice/src/b')).not.toHaveLength(0);
    expect(violations('packages/core/src/a.ts', '../../../../apps/score/src/app')).not.toHaveLength(0);
    expect(violations('apps/score/src/a.ts', '@miditools/notation')).toEqual([]);
    expect(violations('apps/score/src/a.ts', '@miditools/ui/base.css')).toEqual([]);
    expect(violations('apps/score/src/a.ts', '@miditools/ui/tokens.css')).toHaveLength(1);
    expect(violations('apps/score/src/a.ts', '@miditools/core/base.css')).toHaveLength(1);
    expect(violations('packages/notation/src/a/b.ts', '../model/score')).toEqual([]);
    expect(violations('packages/notation/tests/a.test.ts', '../../../tests/helpers')).toEqual([]);
    expect(violations('packages/notation/src/a.ts', '../../../tests/helpers')).not.toHaveLength(0);
  });
});

/**
 * Web MIDI identifiers. The spike (Core spec §10) is exempt: it measures the browser's own Web MIDI, unwrapped,
 * and is not a tool.
 */
const WEB_MIDI = /\b(requestMIDIAccess|MIDIAccess|MIDIInput|MIDIOutput|MIDIPort|MIDIMessageEvent|MIDIConnectionEvent|onmidimessage)\b|name: *['"]midi['"]/;
const MIDI_HOME = 'packages/core/src/midi/';
/** The wrapper's own test has to name what it fakes. */
const MIDI_TEST = 'packages/core/tests/webmidi.test.ts';
/** Code without comments: a comment may mention the API (as in "MIDIMessageEvent timeStamp"). */
const code = (path: string) => readFileSync(`${ROOT}/${path}`, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

describe('Web MIDI stays inside core (Core spec §4.1)', () => {
  const files = ['packages', 'apps', 'site', 'tests', 'e2e']
    .filter((d) => subdirs('.').includes(d))
    .flatMap((d) => listTs(d))
    .filter((f) => f !== 'tests/architecture.test.ts');

  test('only packages/core/src/midi/ names the Web MIDI API', () => {
    const offenders = files.filter((f) => !f.startsWith(MIDI_HOME) && f !== MIDI_TEST && WEB_MIDI.test(code(f)));
    expect(offenders).toEqual([]);
  });

  test('the scan finds it where it lives', () => {
    expect(files.filter((f) => WEB_MIDI.test(code(f)))).toContain(`${MIDI_HOME}webmidi.ts`);
  });
});
