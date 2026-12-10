import { describe, expect, it } from 'vitest';
import {
  formatAge,
  formatBytes,
  formatClock,
  formatCompactTokens,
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

  it('compacts token counters into K/M/B/T units', () => {
    expect(formatCompactTokens(0)).toBe('0');
    expect(formatCompactTokens(999)).toBe('999');
    expect(formatCompactTokens(1000)).toBe('1K');
    expect(formatCompactTokens(1234)).toBe('1.2K');
    expect(formatCompactTokens(176_000)).toBe('176K');
    expect(formatCompactTokens(257_300)).toBe('257.3K');
    expect(formatCompactTokens(1_234_567)).toBe('1.2M');
    expect(formatCompactTokens(999_999)).toBe('1M');
    expect(formatCompactTokens(1_500_000_000)).toBe('1.5B');
    expect(formatCompactTokens(2_300_000_000_000)).toBe('2.3T');
    expect(formatCompactTokens(undefined)).toBe('—');
    expect(formatCompactTokens(Number.NaN)).toBe('—');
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

  it('formats byte totals in binary units for node hardware', () => {
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(1536)).toBe('1.5 KiB');
    expect(formatBytes(1_073_741_824)).toBe('1 GiB');
    expect(formatBytes(68_719_476_736)).toBe('64 GiB');
    expect(formatBytes(1_099_511_627_776)).toBe('1 TiB');
    expect(formatBytes(undefined)).toBe('—');
    expect(formatBytes(null)).toBe('—');
    expect(formatBytes(-1)).toBe('—');
    expect(formatBytes(Number.NaN)).toBe('—');
  });

  it('promotes a unit instead of rounding up to 1024', () => {
    // 1_048_575 B 只差 1 字节到 1 MiB，舍入后必须进位而不是印 "1,024 KiB"。
    expect(formatBytes(1_048_575)).toBe('1 MiB');
    expect(formatBytes(1_073_741_823)).toBe('1 GiB');
    // 舍入不会跨档时保持原档。
    expect(formatBytes(1_048_576)).toBe('1 MiB');
    expect(formatBytes(1_048_064)).toBe('1,023.5 KiB');
    expect(formatBytes(1_048_063.9)).toBe('1,023.5 KiB');
    expect(formatBytes(1023)).toBe('1,023 B');
    expect(formatBytes(1023.96)).toBe('1 KiB');
    expect(formatBytes(0)).toBe('0 B');
    // digits = 0 时同样不能印出 "1,024"。
    expect(formatBytes(1_048_575, 0)).toBe('1 MiB');
  });
});
