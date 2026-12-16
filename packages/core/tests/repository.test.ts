import { describe, expect, test } from 'vitest';
import { EXTENSIONS_ATTRIBUTION, MIDITOOLS_REPOSITORY } from '@miditools/core';

// Expected values written by hand: the repository's address, and the credit's source built from it.
describe('the repository constant', () => {
  test('names the repository and its branch', () => {
    expect(MIDITOOLS_REPOSITORY).toEqual({ url: 'https://github.com/parrotlife-nl/miditools', branch: 'main' });
  });

  test("the extensions' credit points to the profiles folder of that repository", () => {
    expect(EXTENSIONS_ATTRIBUTION.source).toBe('https://github.com/parrotlife-nl/miditools/tree/main/profiles');
  });
});
