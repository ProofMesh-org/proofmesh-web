import { formatClock } from '@/core/format';

/** useQuery records successful reads against the performance clock. */
export function QueryTime({ updatedAt }: { updatedAt: number }) {
  if (!updatedAt) return null;
  return <span className="card-meta">上次更新 {formatClock((performance.timeOrigin + updatedAt) / 1000)}</span>;
}
