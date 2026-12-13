import { describe, expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadUpstreamTodo, ProfileError, schemaProblems, validateUpstreamTodo } from '@miditools/core';
import type { UpstreamTodo, UpstreamTodoDevice } from '@miditools/core';
import { publishedFiles, resolveAll } from '../../../scripts/profiles';

const ROOT = decodeURIComponent(new URL('../../..', import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, '$1').replace(/\/$/, '');
const PROFILES = join(ROOT, 'profiles');
const raw = (): unknown => JSON.parse(readFileSync(join(PROFILES, 'upstream-todo.json'), 'utf8'));

// Case-blind, so "KORG" and "Korg" count as one maker.
const key = (d: { manufacturer: string; model: string }) => `${d.manufacturer}\u0000${d.model}`.toLowerCase();

/** Entries that name a device Miditools already resolves a profile for. */
function alreadyProfiled(devices: UpstreamTodoDevice[], profiles: { manufacturer: string; model: string }[]): string[] {
  const have = new Set(profiles.map(key));
  return devices.filter((d) => have.has(key(d))).map((d) => `${d.manufacturer} ${d.model}`);
}

const ordered = (devices: UpstreamTodoDevice[]) =>
  devices.every((d, i) => i === 0 || key(devices[i - 1]) < key(d));

describe('profiles/upstream-todo.json', () => {
  const list = validateUpstreamTodo(raw());

  test('validates against its schema', () => {
    expect(list.devices.length).toBeGreaterThan(0);
  });

  test('names no device that already has a profile, and none twice', () => {
    expect(alreadyProfiled(list.devices, resolveAll(PROFILES))).toEqual([]);
    expect(new Set(list.devices.map(key)).size).toBe(list.devices.length);
  });

  test('is sorted by manufacturer, then model', () => {
    expect(ordered(list.devices)).toBe(true);
  });

  test('the checks catch what they guard against', () => {
    const tr8s: UpstreamTodoDevice = { manufacturer: 'Roland', model: 'TR-8S', chart: { manual: 'Manual' } };
    expect(alreadyProfiled([tr8s], resolveAll(PROFILES))).toEqual(['Roland TR-8S']);
    const a: UpstreamTodoDevice = { manufacturer: 'Arturia', model: 'KeyStep', chart: { manual: 'M' } };
    const b: UpstreamTodoDevice = { manufacturer: 'BOSS', model: 'RC-505', chart: { manual: 'M' } };
    expect(ordered([a, b])).toBe(true);
    expect(ordered([b, a])).toBe(false);
  });
});

describe('upstream-todo schema', () => {
  const base = (chart: Record<string, unknown>) => ({ app: 'miditools', kind: 'upstream-todo', schemaVersion: 1, devices: [{ manufacturer: 'X', model: 'Y', chart }] });

  test('pages are single pages and en-dash ranges, comma-separated, and may be left out', () => {
    for (const pages of ['51', '17, 25, 28–29', '61–63, 69']) expect(schemaProblems(base({ manual: 'M', pages }), 'upstream-todo.schema.json')).toEqual([]);
    expect(schemaProblems(base({ manual: 'M' }), 'upstream-todo.schema.json')).toEqual([]);
    for (const pages of ['48-53', '17,25', 'p. 51', '']) expect(schemaProblems(base({ manual: 'M', pages }), 'upstream-todo.schema.json')).not.toEqual([]);
  });

  test('a chart needs its manual; no other keys', () => {
    expect(schemaProblems(base({ pages: '5' }), 'upstream-todo.schema.json')).toEqual(['/devices[0]/chart: missing manual']);
    expect(schemaProblems(base({ manual: 'M', text: 'copied' }), 'upstream-todo.schema.json')).toEqual(['/devices[0]/chart: unknown key text']);
  });

  test('another schema version is refused', () => {
    expect(() => validateUpstreamTodo({ ...base({ manual: 'M' }), schemaVersion: 2 })).toThrow(/schema version 2; this version of Miditools reads version 1 only/);
  });
});

describe('published upstream-todo.json', () => {
  test('ships next to the profiles and loads through loadUpstreamTodo', async () => {
    const files = publishedFiles(PROFILES);
    const urls: string[] = [];
    const fetch = async (url: string) => {
      urls.push(url);
      const body = files.get(url.slice('/p/'.length));
      return { ok: body !== undefined, status: body ? 200 : 404, json: async () => JSON.parse(body ?? 'null') };
    };
    const list: UpstreamTodo = await loadUpstreamTodo({ base: '/p/', fetch });
    expect(urls).toEqual(['/p/upstream-todo.json']);
    expect(list).toEqual(raw());
    await expect(loadUpstreamTodo({ base: '/missing/', fetch })).rejects.toThrow(ProfileError);
  });
});
