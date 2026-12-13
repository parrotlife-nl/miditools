/**
 * Round-trip corpus (proposal §16): every MIDI file in the repository, opened and exported with no operations,
 * keeps its events. The check uses `midi-file`'s parser on both the original and the exported bytes, so it doesn't
 * trust core's reader to judge its writer. Unknown chunks (core keeps them) must also survive the Toolbox's operations.
 */
import { readMidiFile, writeMidiFile } from '@miditools/core';
import { describe, expect, test } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { parseMidi } from 'midi-file';
import { History } from '../src/history';
import { runStep } from '../src/ops';
import type { NamedFile, Step } from '../src/types';
import { sampleFile as sample } from './helpers';

const ROOT = decodeURIComponent(new URL('../../../tests/fixtures', import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, '$1');

function midiFiles(dir: string, rel = ''): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? midiFiles(`${dir}/${e.name}`, `${rel}${e.name}/`) : e.name.endsWith('.mid') ? [`${rel}${e.name}`] : [],
  );
}

/** Each track as absolute-tick events, without the encoding details (deltas, running status) that may differ. */
function events(bytes: Uint8Array) {
  const m = parseMidi(bytes);
  return {
    header: m.header,
    tracks: m.tracks.map((track) => {
      let t = 0;
      return track.map((e) => {
        t += e.deltaTime;
        const { deltaTime: _d, running: _r, ...rest } = e as typeof e & { running?: boolean };
        return { t, ...rest };
      });
    }),
  };
}

const files = midiFiles(ROOT);

describe('round-trip corpus', () => {
  test('the corpus covers every fixture group that holds MIDI files', () => {
    // Groups come from the folder itself, so a new tool's fixtures join the corpus without a change here.
    const groups = readdirSync(ROOT, { withFileTypes: true })
      .filter((e) => e.isDirectory() && midiFiles(`${ROOT}/${e.name}`).length)
      .map((e) => e.name);
    expect(groups).toContain('toolbox');
    expect(new Set(files.map((f) => f.split('/')[0]))).toEqual(new Set(groups));
  });

  test.each(files)('%s keeps its events through open and export', (f) => {
    const original = new Uint8Array(readFileSync(`${ROOT}/${f}`));
    const { file, skipped } = readMidiFile(original);
    expect(skipped).toEqual([]);
    expect(events(writeMidiFile(file))).toEqual(events(original));
  });

  test.each(files)('%s is byte-identical after open and save with no steps', (f) => {
    const original = new Uint8Array(readFileSync(`${ROOT}/${f}`));
    const { file } = readMidiFile(original);
    const saved = new History({ name: 'x', file }).result().outputs[0].file;
    expect(Buffer.from(writeMidiFile(saved)).equals(Buffer.from(original))).toBe(true);
  });
});

describe('unknown chunks', () => {
  // An XF-style chunk after the header and one after the track, as Yamaha files carry them.
  const xf = (id: string, ...data: number[]) => ({ id, data: new Uint8Array(data), afterTrack: 0 });
  const withChunks = (): NamedFile => {
    const f = sample();
    f.file.chunks = [xf('XFIH', 1, 2, 3), { ...xf('XFKM', 4, 5), afterTrack: f.file.tracks.length }];
    return f;
  };
  const ids = (b: Uint8Array) => {
    const out: string[] = [];
    for (let at = 14; at + 8 <= b.length; ) {
      out.push(String.fromCharCode(...b.subarray(at, at + 4)));
      at += 8 + ((b[at + 4] << 24) | (b[at + 5] << 16) | (b[at + 6] << 8) | b[at + 7]);
    }
    return out;
  };

  test.each<[string, Step]>([
    ['transpose', { op: 'transpose', semitones: 2 }],
    ['to type 0', { op: 'convertType', to: '0' }],
    ['to type 1', { op: 'convertType', to: '1' }],
    ['extract a range', { op: 'extractRange', from: 1, to: 1 }],
  ])('stay in place through %s and export', (_n, step) => {
    const out = runStep([withChunks()], step).outputs[0].file;
    const bytes = writeMidiFile(out);
    expect(readMidiFile(bytes).file.chunks.map((c) => [c.id, [...c.data]])).toEqual([['XFIH', [1, 2, 3]], ['XFKM', [4, 5]]]);
    expect(ids(bytes)[0]).toBe('XFIH');
    expect(ids(bytes).at(-1)).toBe('XFKM');
  });

  test('every file of a split keeps them, the trailing one after its last track', () => {
    const outs = runStep([withChunks()], { op: 'splitPerTrack' }).outputs;
    expect(outs.length).toBeGreaterThan(1);
    for (const o of outs) {
      const bytes = writeMidiFile(o.file);
      expect(ids(bytes)[0]).toBe('XFIH');
      expect(ids(bytes).at(-1)).toBe('XFKM');
      expect(ids(bytes).filter((x) => x === 'MTrk')).toHaveLength(o.file.tracks.length);
    }
  });

  test('a join keeps the first file’s chunks', () => {
    const b = sample();
    b.file.chunks = [xf('ZZZZ', 9)];
    const out = runStep([withChunks(), b], { op: 'join' }).outputs[0].file;
    expect(out.chunks.map((c) => c.id)).toEqual(['XFIH', 'XFKM']);
  });
});
