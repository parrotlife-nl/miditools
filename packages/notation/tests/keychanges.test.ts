import { describe, expect, test } from 'vitest';
import * as F from '../../../tests/fixtures/build';
import { file, run } from '../../../tests/helpers';
import { detectKeyChanges } from '../src/transcribe/keychanges';

const MAJOR = [0, 2, 4, 5, 7, 9, 11];
const NAT_MINOR = [0, 2, 3, 5, 7, 8, 10];
const HARM_MINOR = [0, 2, 3, 5, 7, 8, 11];
/** Bars of quarter notes walking up and down a scale from its tonic (MIDI pitch class), tonic stressed. */
function bars(tonicPc: number, count: number, startBar: number, phase = 0, scale = MAJOR) {
  const out: { ch: number; p: number; on: number; len: number }[] = [];
  const walk = [0, 2, 4, 0, 1, 3, 5, 4, 6, 4, 2, 0, 3, 1, 6, 0];
  for (let b = 0; b < count; b++)
    for (let q = 0; q < 4; q++) {
      const deg = walk[((b + phase) * 4 + q) % walk.length];
      out.push({ ch: 0, p: 60 + ((tonicPc + scale[deg]) % 12), on: (startBar + b) * 1920 + q * 480, len: 470 });
    }
  return out;
}
/** One bar of quarter notes: a b c b, or a 4-note chord's notes in order. */
function arp(bar: number, ...pcs: number[]) {
  const seq = pcs.length === 4 ? pcs : [pcs[0], pcs[1], pcs[2], pcs[1]];
  return seq.map((pc, q) => ({ ch: 0, p: 60 + pc, on: bar * 1920 + q * 480, len: 470 }));
}
/** One bar of 8 eighth notes. */
function eighths(bar: number, ...pcs: number[]) {
  return pcs.map((pc, i) => ({ ch: 0, p: 60 + pc, on: bar * 1920 + i * 240, len: 230 }));
}
/** Replaces one bar of a run of notes with another bar. */
const swap = (notes: ReturnType<typeof bars>, bar: number, replacement: ReturnType<typeof bars>) => [
  ...notes.filter((n) => Math.floor(n.on / 1920) !== bar),
  ...replacement,
];
const score = (notes: ReturnType<typeof bars>) => run(file(F.smf(notes)), { key: { fifths: 1, mode: 'major' } }).score;
const G = 7;
const Eb = 3;
const A = 9;

describe('key changes (§6.8, phase 3)', () => {
  test('16 bars of G major then 16 of E♭ major: one change, at bar 17', () => {
    const s = score([...bars(G, 16, 0), ...bars(Eb, 16, 16)]);
    const ch = detectKeyChanges(s, { fifths: 1, mode: 'major' });
    expect(ch.map((c) => [c.measure, c.key.fifths])).toEqual([[16, -3]]);
    expect(ch[0].candidates[0]).toMatchObject({ fifths: -3 });
  });

  test('a 4- or 7-bar excursion is not a key change', () => {
    const s = score([...bars(G, 12, 0), ...bars(Eb, 4, 12), ...bars(G, 16, 16)]);
    expect(detectKeyChanges(s, { fifths: 1, mode: 'major' })).toEqual([]);
    const seven = score([...bars(G, 12, 0), ...bars(Eb, 7, 12), ...bars(G, 13, 19)]);
    expect(detectKeyChanges(seven, { fifths: 1, mode: 'major' })).toEqual([]);
  });

  test('there and back: G, then A major for 12 bars, then G again', () => {
    const s = score([...bars(G, 12, 0), ...bars(A, 12, 12), ...bars(G, 12, 24)]);
    expect(detectKeyChanges(s, { fifths: 1, mode: 'major' }).map((c) => [c.measure, c.key.fifths])).toEqual([[12, 3], [24, 1]]);
  });

  test('the same signature throughout, or a piece too short for two windows: nothing proposed', () => {
    expect(detectKeyChanges(score(bars(G, 32, 0)), { fifths: 1, mode: 'major' })).toEqual([]);
    expect(detectKeyChanges(score([...bars(G, 8, 0), ...bars(Eb, 7, 8)]), { fifths: 1, mode: 'major' })).toEqual([]);
  });

  test('an excursion then a drum-only ending: bars without notes have no key and lend none', () => {
    const drums = Array.from({ length: 12 * 4 }, (_, i) => ({ ch: 9, p: 36, on: (20 * 4 + i) * 480, len: 100 }));
    const s = run(file(F.smf([...bars(G, 16, 0), ...bars(Eb, 4, 16), ...drums])), { key: { fifths: 1, mode: 'major' } }).score;
    expect(detectKeyChanges(s, { fifths: 1, mode: 'major' })).toEqual([]);
  });

  test('two changes exactly 8 bars apart, and a last section too short to count', () => {
    const s = score([...bars(G, 12, 0), ...bars(A, 8, 12), ...bars(Eb, 12, 20), ...bars(G, 5, 32)]);
    const ch = detectKeyChanges(s, { fifths: 1, mode: 'major' });
    expect(ch.map((c) => [c.measure, c.key.fifths])).toEqual([[12, 3], [20, -3]]);
    expect(ch[1].measure - ch[0].measure).toBeGreaterThanOrEqual(8);
  });

  test('the proposed key carries its mode: E♭ major, not C minor', () => {
    const s = score([...bars(G, 16, 0), ...bars(Eb, 16, 16)]);
    expect(detectKeyChanges(s, { fifths: 1, mode: 'major' })[0].key).toEqual({ fifths: -3, mode: 'major' });
  });

  test('a 5- to 7-bar move to the neighbouring key D is no change; 8 bars of D are', () => {
    const D = 2;
    // The return to G starts on a bar with a C (walk phase 1): a bar of G, B and D alone fits D as well, and 7 bars
    // of D followed by it are 8 bars that D holds.
    for (const len of [5, 6, 7]) {
      const s = score([...bars(G, 12, 0), ...bars(D, len, 12), ...bars(G, 20 - len, 12 + len, 1)]);
      expect(detectKeyChanges(s, { fifths: 1, mode: 'major' })).toEqual([]);
    }
    const eight = score([...bars(G, 12, 0), ...bars(D, 8, 12), ...bars(G, 12, 20)]);
    expect(detectKeyChanges(eight, { fifths: 1, mode: 'major' }).map((c) => [c.measure, c.key.fifths])).toEqual([[12, 2], [20, 1]]);
  });

  test('7 bars in a new key running into a drum-only ending are no change', () => {
    const drums = Array.from({ length: 8 * 4 }, (_, i) => ({ ch: 9, p: 36, on: (23 * 4 + i) * 480, len: 100 }));
    const s = run(file(F.smf([...bars(G, 16, 0), ...bars(Eb, 7, 16), ...drums])), { key: { fifths: 1, mode: 'major' } }).score;
    expect(detectKeyChanges(s, { fifths: 1, mode: 'major' })).toEqual([]);
  });

  test('drum parts are left out', () => {
    const drums = Array.from({ length: 32 * 4 }, (_, i) => ({ ch: 9, p: 36 + (i % 5), on: i * 480, len: 100 }));
    const s = run(file(F.smf([...bars(G, 32, 0), ...drums])), { key: { fifths: 1, mode: 'major' } }).score;
    expect(detectKeyChanges(s, { fifths: 1, mode: 'major' })).toEqual([]);
  });

  describe('written cases (keychange cases 1-15)', () => {
    // Pitch classes; F natural is Fn, as F is the fixture builder.
    const [C, Cs, D, Ds, E, Fn, Fs, Gs, Bb, B] = [0, 1, 2, 3, 4, 5, 6, 8, 10, 11];
    const GM = { fifths: 1, mode: 'major' } as const;
    const changes = (notes: ReturnType<typeof bars>, opening: { fifths: number; mode: 'major' | 'minor' } = GM) =>
      detectKeyChanges(run(file(F.smf(notes)), { key: opening }).score, opening).map((c) => [c.measure, c.key.fifths, c.key.mode]);

    test('1: clean modulation G to E♭', () => {
      expect(changes([...bars(G, 16, 0), ...bars(Eb, 16, 16)])).toEqual([[16, -3, 'major']]);
    });

    test('2: G to C minor with a bare dominant bar in its second bar', () => {
      const notes = [...bars(G, 16, 0), ...swap(bars(C, 16, 16, 0, NAT_MINOR), 17, arp(17, G, B, D))];
      expect(changes(notes)).toEqual([[16, -3, 'minor']]);
    });

    test('3: G to C minor with dominant bars in its 2nd and 8th bars', () => {
      const cmin = swap(swap(bars(C, 16, 16, 0, NAT_MINOR), 17, arp(17, G, B, D)), 23, arp(23, G, B, D));
      expect(changes([...bars(G, 16, 0), ...cmin])).toEqual([[16, -3, 'minor']]);
    });

    test('4: G to E♭ with one chromatic bar early in E♭', () => {
      const eb = swap(bars(Eb, 16, 16), 18, eighths(18, E, Fn, Fs, G, Gs, A, Bb, B));
      expect(changes([...bars(G, 16, 0), ...eb])).toEqual([[16, -3, 'major']]);
    });

    test('5: a borrowed ♭VII chord in a real move to D', () => {
      const d = swap(bars(D, 16, 16, 2), 19, arp(19, C, E, G));
      expect(changes([...bars(G, 16, 0), ...d])).toEqual([[16, 2, 'major']]);
    });

    test('6: a pivot chord from G to C puts the change on the pivot or the bar after', () => {
      const ch = changes([...bars(G, 15, 0), ...arp(15, A, C, E), ...bars(C, 16, 16, 1)]);
      expect(ch).toHaveLength(1);
      expect([15, 16]).toContain(ch[0][0]);
      expect(ch[0][1]).toBe(0);
    });

    test('7: 7 bars of D then one C bar is no change', () => {
      expect(changes([...bars(G, 12, 0), ...bars(D, 7, 12), ...bars(G, 13, 19, 1)])).toEqual([]);
    });

    test('8: a 3-bar tonicization of D is no change', () => {
      const notes = [...bars(G, 12, 0), ...arp(12, A, Cs, E), ...arp(13, A, Cs, E, G), ...arp(14, D, Fs, A), ...bars(G, 17, 15)];
      expect(changes(notes)).toEqual([]);
    });

    test('9: a 4-bar excursion to E♭ is no change', () => {
      expect(changes([...bars(G, 12, 0), ...bars(Eb, 4, 12), ...bars(G, 16, 16)])).toEqual([]);
    });

    test('10: G, E♭, then back to G', () => {
      expect(changes([...bars(G, 12, 0), ...bars(Eb, 12, 12), ...bars(G, 12, 24)])).toEqual([
        [12, -3, 'major'],
        [24, 1, 'major'],
      ]);
    });

    test('11: the relative minor E (harmonic, D♯ leading tones) keeps the signature', () => {
      expect(changes([...bars(G, 16, 0), ...bars(E, 16, 16, 0, HARM_MINOR)])).toEqual([]);
    });

    test('12: C major to A minor keeps the signature', () => {
      const CM = { fifths: 0, mode: 'major' } as const;
      expect(changes([...bars(C, 16, 0), ...bars(A, 16, 16, 0, NAT_MINOR)], CM)).toEqual([]);
    });

    test('13: one key throughout with chromatic passing notes', () => {
      const notes = Array.from({ length: 32 }, (_, i) =>
        i % 2 === 0 ? eighths(i, G, A, B, C, Cs, D, E, Fs) : eighths(i, B, C, D, Ds, E, Fs, G, G),
      ).flat();
      expect(changes(notes)).toEqual([]);
    });

    test('14: a change near the end needs 8 sounding bars', () => {
      expect(changes([...bars(G, 16, 0), ...bars(Eb, 6, 16)])).toEqual([]);
      expect(changes([...bars(G, 16, 0), ...bars(Eb, 8, 16)])).toEqual([[16, -3, 'major']]);
    });

    test('15: two changes, G to E♭ to A', () => {
      expect(changes([...bars(G, 12, 0), ...bars(Eb, 12, 12), ...bars(A, 12, 24)])).toEqual([
        [12, -3, 'major'],
        [24, 3, 'major'],
      ]);
    });
  });
});
