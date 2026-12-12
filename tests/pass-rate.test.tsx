import { describe, expect, it } from 'vitest';
import { passRateTone } from '../src/components/PassRateValue';

describe('passRateTone', () => {
  it.each([
    [0, 'critical'],
    [30, 'critical'],
    [30.1, 'warning'],
    [60, 'warning'],
    [60.1, 'caution'],
    [80, 'caution'],
    [80.1, 'good'],
    [100, 'good'],
  ] as const)('maps %s%% to %s', (value, expected) => {
    expect(passRateTone(value)).toBe(expected);
  });

  it('returns null for missing values', () => {
    expect(passRateTone(null)).toBeNull();
    expect(passRateTone(undefined)).toBeNull();
    expect(passRateTone(Number.NaN)).toBeNull();
  });
});
