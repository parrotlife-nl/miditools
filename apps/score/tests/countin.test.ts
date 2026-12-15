import { describe, expect, it } from 'vitest';
import { countInMs } from '../src/countin';

describe('countInMs', () => {
  it('is nothing for None', () => {
    expect(countInMs(0, 120, { count: 4, unit: 4 })).toBe(0);
  });
  it('is one bar of 4/4 at 120: four quarters of 500 ms', () => {
    expect(countInMs(1, 120, { count: 4, unit: 4 })).toBe(2000);
  });
  it('is two bars of 3/4 at 100: six quarters of 600 ms', () => {
    expect(countInMs(2, 100, { count: 3, unit: 4 })).toBe(3600);
  });
  it('is two bars of 6/8 at 60: four dotted quarters of 1500 ms', () => {
    expect(countInMs(2, 60, { count: 6, unit: 8 })).toBe(6000);
  });
});
