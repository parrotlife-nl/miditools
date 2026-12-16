/** Every .mtrun Timing writes matches profiles/schemas/mtrun.schema.json, the contract for other readers (Core spec §5.2). */
import { describe, expect, test } from 'vitest';
import { schemaProblems } from '@miditools/core';
import { comparisonFile, runFile } from '../src/files';
import type { Run } from '../src/types';
import { CASES, type SimCase } from './cases/cases';

const SCHEMA = 'mtrun.schema.json';

// Each case runs once per file: the cases are deterministic, and the later tests reuse the outcomes.
const outcomes = new Map<string, ReturnType<SimCase['run']>>();

async function caseRun(name: string, setupName = 'Direct'): Promise<Run> {
  let pending = outcomes.get(name);
  if (!pending) outcomes.set(name, (pending = CASES.find((c) => c.name === name)!.run()));
  const o = await pending;
  return {
    id: `${name}-${setupName}`,
    test: o.test,
    settings: { length: 'default', bpm: 120 },
    setupId: setupName,
    setupName,
    ports: { input: { id: 'in-1', name: 'Loopback (simulated)' }, output: { id: 'out-1', name: 'Loopback (simulated)' } },
    browser: 'Chrome 140',
    floor: { inputMs: 0.1, outputMs: 0.6 },
    date: '2026-12-01T10:00:00.000Z',
    durationMs: o.durationMs,
    stoppedEarly: o.stoppedEarly,
    hiddenDuringRun: false,
    raw: o.raw,
    result: o.result,
    judgement: o.judgement,
  };
}

/**
 * Each test runs whole simulated cases on a virtual clock: up to 8.5 s alone, 30–39 s while other sessions' runs load
 * the machine (past vitest's 30 s default). Two minutes fits that work.
 */
const CASE_TIMEOUT_MS = 120_000;

describe('mtrun.schema.json', { timeout: CASE_TIMEOUT_MS }, () => {
  // One test per case, so each has its own time budget instead of all of them sharing one.
  test.each(CASES.map((c) => c.name))('the run file of simulated case %s matches', async (name) => {
    expect(schemaProblems(runFile(await caseRun(name)), SCHEMA)).toEqual([]);
  });

  test('a comparison matches', async () => {
    const file = comparisonFile([await caseRun('loopback-2ms'), await caseRun('loopback-7ms-heavy-tail', 'Hub')]);
    expect(schemaProblems(file, SCHEMA)).toEqual([]);
  });

  test('damaged or foreign files fail, each for its own reason', async () => {
    const run = await caseRun('loopback-2ms');
    const ok = runFile(run);
    const cmp = comparisonFile([run, run]);
    expect(schemaProblems({ ...ok, schemaVersion: 2 }, SCHEMA)).toEqual(['/schemaVersion: must be 1']);
    expect(schemaProblems({ ...ok, kind: 'score-project' }, SCHEMA)).toEqual([
      '/kind: must be one of "timing-run", "timing-comparison"',
      '(root): matches none of the allowed forms',
    ]);
    expect(schemaProblems({ ...ok, run: undefined }, SCHEMA)).toEqual(['/run: expected object, got undefined']);
    const badRaw = { ...ok, run: { ...run, raw: { kind: 'pings', pings: 5, loadPerSecond: 0, unmatched: 0 } } };
    expect(schemaProblems(badRaw, SCHEMA)).toEqual(['/run/raw: matches none of the allowed forms']);
    expect(schemaProblems({ ...cmp, runs: [run] }, SCHEMA)).toEqual(['/runs: fewer than 2 items']);
  });

  test('a file carries run or runs, never both', async () => {
    const run = await caseRun('loopback-2ms');
    const ok = runFile(run);
    const cmp = comparisonFile([run, run]);
    // The only problem is the extra key: without it each file matches (above).
    expect(schemaProblems({ ...ok, runs: [run, run] }, SCHEMA)).toEqual(['(root): matches none of the allowed forms']);
    expect(schemaProblems({ ...cmp, run }, SCHEMA)).toEqual(['(root): matches none of the allowed forms']);
  });
});
