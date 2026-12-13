import { describe, expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import { VELOCITY_RESPONSE } from '@miditools/core';

describe('VELOCITY_RESPONSE', () => {
  test('one entry for each value the schema allows', () => {
    const schema = JSON.parse(readFileSync('profiles/schemas/device-extension.schema.json', 'utf8'));
    expect(Object.keys(VELOCITY_RESPONSE).sort()).toEqual([...schema.$defs.engine.properties.velocity_response.enum].sort());
  });

  test('labels in musician words', () => {
    expect(Object.fromEntries(Object.entries(VELOCITY_RESPONSE).map(([k, v]) => [k, v.label]))).toEqual({
      loudness: 'Loudness',
      accent: 'Accent',
      program: 'Set by the program',
      none: 'No effect',
    });
  });

  test('each value has one plain sentence', () => {
    for (const [k, v] of Object.entries(VELOCITY_RESPONSE)) expect(v.description, k).toMatch(/^[A-Z][^.]*\.$/);
  });
});
