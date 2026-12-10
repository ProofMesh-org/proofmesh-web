import { describe, expect, it } from 'vitest';
import {
  formatAge,
  formatClock,
  formatInteger,
  formatPercent,
  formatTimestamp,
  fromDateTimeLocal,
  splitModuleName,
  toDateTimeLocal,
  utf8Bytes,
} from '../src/core/format';

describe('format helpers', () => {
  it('renders em dashes for missing numbers', () => {
    expect(formatInteger(undefined)).toBe('—');
    expect(formatInteger(Number.NaN)).toBe('—');
    expect(formatPercent(null)).toBe('—');
  });

  it('groups thousands and percentages', () => {
    expect(formatInteger(12345)).toBe('12,345');
    expect(formatPercent(0.945)).toBe('95%');
    expect(formatPercent(0.945, 1)).toBe('94.5%');
  });

  it('formats uptime like the engine clock (days are prefixed)', () => {
    expect(formatClock(3725)).toBe('01:02:05');
    expect(formatClock(90061)).toBe('1d 01:01:01');
    expect(formatClock(-5)).toBe('00:00:00');
  });

  it('formats human ages', () => {
    expect(formatAge(45)).toBe('45 秒');
    expect(formatAge(125)).toBe('2 分');
    expect(formatAge(7300)).toBe('2 小时 1 分');
  });

  it('converts datetime-local values both ways', () => {
    const stamp = 1_767_225_600; // 2026-01-01T00:00:00Z
    const local = toDateTimeLocal(stamp);
    expect(fromDateTimeLocal(local)).toBe(stamp);
  });

  it('formats unix seconds using the local calendar year', () => {
    expect(formatTimestamp(0)).toBe('—');
    const localNewYear = new Date(2026, 0, 1).getTime() / 1000;
    expect(formatTimestamp(localNewYear - 1)).toMatch(/\b2025\b/);
    expect(formatTimestamp(localNewYear)).toMatch(/\b2026\b/);
  });

  it('splits module names at the last dot', () => {
    expect(splitModuleName('Conjectures.Goldbach.Weak')).toEqual({
      prefix: 'Conjectures.Goldbach.',
      tail: 'Weak',
    });
    expect(splitModuleName('Weak')).toEqual({ prefix: '', tail: 'Weak' });
  });

  it('counts UTF-8 bytes for the note limits', () => {
    expect(utf8Bytes('abc')).toBe(3);
    expect(utf8Bytes('证明')).toBe(6);
  });
});
