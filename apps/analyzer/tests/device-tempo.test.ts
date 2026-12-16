// @vitest-environment jsdom
/** The Tempo card's "tempo set on the device" field: it sets EngineOptions.nominalBpm, the only reference for tempo accuracy. */
import { describe, expect, onTestFinished, test, vi } from 'vitest';
import { PULSES_PER_QUARTER, tempoAccuracy } from '@miditools/core';
import { mountAppShell, registerKeys, type AppShell, type KeyDef, type Keys } from '@miditools/ui';
import { emptySnapshot, type Snapshot } from '../src/engine';
import type { CardEnv } from '../src/ui/cards/card';
import { ACCURACY_EXPLAINED, ACCURACY_NEEDS_TEMPO, deviceBpm, tempoCard, USE_A_POINT } from '../src/ui/cards/tempo';

function clockSnap(ppm: number | null): Snapshot {
  const s = emptySnapshot();
  s.tempo.bpm = 120;
  s.tempo.source = 'clock';
  s.tempo.confidence = 1;
  s.clock.jitterMs = 0.1;
  s.clock.tempoPpm = ppm;
  s.clock.tempoAccuracy = ppm === null ? null : { verdict: 'tight', reason: `${ppm} ppm` };
  return s;
}

function setup(nominalBpm: number | null = null) {
  const calls: (number | null)[] = [];
  const env: CardEnv = {
    portName: (p) => p,
    voiceName: (v) => v,
    highlight: new Set(),
    setHighlight: () => {},
    live: true,
    idle: '',
    setLink: () => {},
    markers: [],
    viewing: null,
    openMarker: () => {},
    nominalBpm,
    setNominalBpm: (bpm) => calls.push(bpm),
  };
  const body = tempoCard.create();
  document.body.replaceChildren(body.el);
  body.update(clockSnap(null), { spark: 'tempo' }, env);
  const input = body.el.querySelector<HTMLInputElement>('input.device-bpm')!;
  const type = (text: string) => {
    input.value = text;
    input.dispatchEvent(new Event('change'));
  };
  return { body, env, calls, input, type };
}

describe('tempo set on the device', () => {
  test('reads the field’s number: 20–300 BPM rounded to one decimal; empty is unknown', () => {
    expect(deviceBpm(120)).toBe(120);
    expect(deviceBpm(120.25)).toBe(120.3);
    expect(deviceBpm(NaN)).toBeNull();
    for (const bad of [19.9, 300.1, -5]) expect(deviceBpm(bad)).toBeUndefined();
  });

  test('every spelling the number field reads is accepted: "1e2", "120.50"', () => {
    const { calls, type } = setup();
    type('1e2');
    type('120.50');
    expect(calls).toEqual([100, 120.5]);
  });

  test('the field shows the rounded tempo that is used', () => {
    const { calls, input, type } = setup();
    type('120.25');
    expect(calls).toEqual([120.3]);
    expect(input.value).toBe('120.3');
  });

  test('text the number field cannot read (a decimal comma) asks for a point and leaves the option alone', () => {
    const { calls, input, body } = setup();
    // jsdom has no badInput; a browser sets it for "120,5" and reports the value as empty.
    Object.defineProperty(input, 'validity', { value: { badInput: true } });
    input.value = '';
    input.dispatchEvent(new Event('change'));
    expect(calls).toEqual([]);
    expect(body.el.querySelector('.device-tempo [role=status]')!.textContent).toBe(USE_A_POINT);
  });

  test('Escape drops the edit, restores the tempo in use and leaves the field', () => {
    const { calls, type, input, body } = setup();
    const frame = document.createElement('section');
    frame.className = 'card';
    frame.tabIndex = 0;
    frame.append(body.el);
    document.body.replaceChildren(frame);
    type('112');
    input.focus();
    input.value = '150';
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(input.value).toBe('112');
    expect(document.activeElement).toBe(frame);
    expect(calls).toEqual([112]);
  });

  test('the field is labelled and explained', () => {
    const { input, body } = setup();
    expect(input.labels?.[0]?.textContent).toBe('Tempo set on the device (BPM)');
    expect(input.step).toBe('0.1');
    expect(body.el.textContent).toContain('Leave it empty if you don’t know it.');
  });

  test('a valid tempo sets the option; empty sets it back to unknown', () => {
    const { calls, type } = setup();
    type('120');
    type('');
    expect(calls).toEqual([120, null]);
  });

  test('a tempo out of range shows a message and leaves the option alone', () => {
    const { calls, type, input, body } = setup();
    type('400');
    expect(calls).toEqual([]);
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(body.el.querySelector('.device-tempo [role=status]')!.textContent).toMatch(/from 20 to 300 BPM/);
    type('100');
    expect(calls).toEqual([100]);
    expect(input.hasAttribute('aria-invalid')).toBe(false);
  });

  test('without the device tempo the accuracy row says what to do; with it, a ppm figure', () => {
    const { body, env } = setup();
    expect(body.el.querySelector('.accuracy')!.textContent).toBe(ACCURACY_NEEDS_TEMPO);
    body.update(clockSnap(12.4), { spark: 'tempo' }, { ...env, nominalBpm: 120 });
    expect(body.el.querySelector('.accuracy')!.textContent).toMatch(/\+12 ppm/);
    expect(body.el.querySelector('.accuracy-why')!.textContent).toBe(ACCURACY_EXPLAINED);
  });

  test('the field shows the option (a restored session), but not over what the user is typing', () => {
    const { body, env, input } = setup();
    body.update(clockSnap(null), { spark: 'tempo' }, { ...env, nominalBpm: 98.5 });
    expect(input.value).toBe('98.5');
    input.focus();
    input.value = '13';
    body.update(clockSnap(null), { spark: 'tempo' }, { ...env, nominalBpm: 110 });
    expect(input.value).toBe('13');
    expect(document.activeElement).toBe(input);
  });

  /** The app's messages and status go to its shell, which init mounts; these tests skip init (no timers, no MIDI). */
  // Cleaned up when the test ends, also when an assertion fails first.
  const withShell = (app: object) => {
    const shell = mountAppShell(document.createElement('div'), { tool: 'analyzer', main: { name: 'Dashboard' }, toolbar: true });
    const a = app as { shell: AppShell; keys: Keys; keyDefs(): KeyDef[] };
    a.shell = shell;
    a.keys = registerKeys({ tool: 'analyzer', shell, keys: a.keyDefs() });
    onTestFinished(() => {
      a.keys.dispose();
      shell.dispose();
    });
  };

  test('setting the tempo while stopped analyses the session again against it', async () => {
    const sent: { type: string; options?: unknown }[] = [];
    // The app starts its analysis worker on construction; jsdom has none, and the test reads what is sent instead.
    onTestFinished(() => void vi.unstubAllGlobals());
    vi.stubGlobal('Worker', class { postMessage(m: never) { sent.push(m); } });
    const { App } = await import('../src/ui/app');
    const app = new App() as unknown as { session: unknown[]; cardEnv(): CardEnv; options: { nominalBpm: number | null } };
    withShell(app);
    app.session = [{ t: 0, port: 'demo', bytes: [0xf8] }];
    app.cardEnv().setNominalBpm(120);
    expect(app.options.nominalBpm).toBe(120);
    expect(sent.map((m) => m.type)).toEqual(['options', 'analyze-file']);
    expect(sent[1].options).toMatchObject({ nominalBpm: 120 });
  });

  test('opening a session file brings back its device tempo, and the card shows it', async () => {
    onTestFinished(() => void vi.unstubAllGlobals());
    vi.stubGlobal('Worker', class { postMessage() {} });
    const { App } = await import('../src/ui/app');
    const { sessionText } = await import('../src/project/session');
    const { defaultLayout } = await import('../src/ui/layout');
    const app = new App() as unknown as { openProject(name: string, text: string, keep?: boolean): void; cardEnv(): CardEnv };
    withShell(app);
    const text = sessionText({
      source: 'live',
      name: 'Live take',
      events: [{ t: 0, port: 'demo', bytes: [0xf8] }],
      ports: [],
      voices: [],
      options: { window: '16', clockPort: null, harmonyOff: [], nominalBpm: 121.5 },
      layout: defaultLayout(),
      markers: [],
    });
    app.openProject('take.mtproj', text, false);
    const env = app.cardEnv();
    expect(env.nominalBpm).toBe(121.5);
    const body = tempoCard.create();
    body.update(clockSnap(null), { spark: 'tempo' }, env);
    expect(body.el.querySelector<HTMLInputElement>('input.device-bpm')!.value).toBe('121.5');
  });

  test('the explanation gives the sign core counts: a clock slower than the field reads +', () => {
    // 24 pulses a beat at 120 BPM, judged against 126 set in the field: the pulses come 5 % too far apart.
    const times = Array.from({ length: 24 * 16 }, (_, i) => (i * 60000) / (120 * PULSES_PER_QUARTER));
    expect(tempoAccuracy(times, 126).ppm).toBeCloseTo(50000, -2);
    expect(ACCURACY_EXPLAINED).toContain('slow (+)');
  });
});
