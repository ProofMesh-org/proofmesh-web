import { describe, expect, it } from 'vitest';
import {
  formatCompact,
  formatDuration,
  formatInteger,
  formatMillis,
  formatPercent,
  formatRunsHint,
} from '../src/core/format';

describe('format', () => {
  it('groups integers and distinguishes missing values from a real zero', () => {
    expect(formatInteger(2251)).toBe('2,251');
    expect(formatInteger(0)).toBe('0');
    expect(formatInteger(undefined)).toBe('未上报');
    expect(formatInteger(Number.NaN)).toBe('未上报');
  });

  it('formats verification run counters without a unit when a side is missing', () => {
    expect(formatRunsHint(12952, 26557)).toBe('12,952 / 26,557 次');
    expect(formatRunsHint(0, 17)).toBe('0 / 17 次');
    expect(formatRunsHint(undefined, 26557)).toBe('未上报');
    expect(formatRunsHint(12952, null)).toBe('未上报');
    expect(formatRunsHint(undefined, undefined)).toBe('未上报');
  });

  it('compacts large counts with 万 and 亿', () => {
    expect(formatCompact(9999)).toBe('9,999');
    expect(formatCompact(861755)).toBe('86.2 万');
    expect(formatCompact(259053267)).toBe('2.59 亿');
  });

  it('formats percentages, durations and milliseconds', () => {
    expect(formatPercent(48.8)).toBe('48.8%');
    expect(formatDuration(45)).toBe('45 秒');
    expect(formatDuration(754)).toBe('12 分');
    expect(formatDuration(22134)).toBe('6.1 小时');
    expect(formatDuration(306862)).toBe('3.6 天');
    expect(formatDuration(-1)).toBe('—');
    expect(formatDuration(undefined)).toBe('未上报');
    expect(formatPercent(null)).toBe('未上报');
    expect(formatMillis(479.3)).toBe('479 ms');
    expect(formatMillis(7379)).toBe('7.4 s');
    expect(formatMillis(137282)).toBe('2.3 min');
  });
});
