import { formatPercent } from '@/core/format';

export type PassRateTone = 'critical' | 'warning' | 'caution' | 'good';

/** 0–30 red, 30–60 orange, 60–80 yellow, 80–100 green. */
export function passRateTone(value: number | null | undefined): PassRateTone | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  if (value <= 30) return 'critical';
  if (value <= 60) return 'warning';
  if (value <= 80) return 'caution';
  return 'good';
}

export function PassRateValue({ value }: { value: number | null | undefined }) {
  const tone = passRateTone(value);
  return (
    <span className={tone ? `stat-value pass-rate pass-rate-${tone}` : 'stat-value pass-rate'}>
      {formatPercent(value)}
    </span>
  );
}
