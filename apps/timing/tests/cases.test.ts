/**
 * Every simulated case (Timing §17) through the real runner on a VirtualClock, checked against its expected numbers.
 * Field names are dotted paths into the result (e.g. "phaseJitter.p99"), "verdict" (the judgement's), "judgement.*",
 * or a field the case derives.
 */
import { describe, expect, test } from 'vitest';
import type { RunOutcome } from '../src/runners/api';
import { CASES } from './cases/cases';

type Expected = { value: number; tolerance: number } | string | number | boolean | null;

interface ExpectedFile {
  case: string;
  test: string;
  expected: Record<string, Expected>;
}

function field(o: RunOutcome, derived: Record<string, unknown>, path: string): unknown {
  if (path in derived) return derived[path];
  if (path === 'verdict') return o.judgement?.verdict;
  const [root, rest] = path.startsWith('judgement.') ? [o.judgement as unknown, path.slice(10)] : [o.result as unknown, path];
  return rest.split('.').reduce<unknown>((v, k) => (v as Record<string, unknown> | undefined)?.[k], root);
}

const EXPECTED = import.meta.glob<ExpectedFile>('./cases/*.expected.json', { eager: true, import: 'default' });

/**
 * Each test runs whole simulated cases on a virtual clock: up to 8.5 s alone, 30–39 s while other sessions' runs load
 * the machine (past vitest's 30 s default). Two minutes fits that work.
 */
const CASE_TIMEOUT_MS = 120_000;

describe('simulated cases', { timeout: CASE_TIMEOUT_MS }, () => {
  test('every expected file has a case', () => {
    expect(Object.keys(EXPECTED).sort()).toEqual(CASES.map((c) => `./cases/${c.name}.expected.json`).sort());
  });

  for (const c of CASES) {
    test(c.name, async () => {
      const file = EXPECTED[`./cases/${c.name}.expected.json`];
      if (!file) throw new Error(`missing cases/${c.name}.expected.json`);
      expect(file.case).toBe(c.name);
      const o = await c.run();
      expect(o.test).toBe(file.test);
      const derived = c.derived?.(o) ?? {};
      for (const [path, exp] of Object.entries(file.expected)) {
        const got = field(o, derived, path);
        if (exp !== null && typeof exp === 'object') {
          expect(typeof got, `${path} should be a number`).toBe('number');
          expect(Math.abs((got as number) - exp.value), `${path}: got ${got}, expected ${exp.value} ± ${exp.tolerance}`).toBeLessThanOrEqual(
            exp.tolerance,
          );
        } else {
          expect(got, path).toEqual(exp);
        }
      }
    });
  }
});
