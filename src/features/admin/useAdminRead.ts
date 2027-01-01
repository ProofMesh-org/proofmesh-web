import { formatClock } from '@/core/format';
import { useQuery, type UseQueryOptions } from '@/core/hooks';

/** A successful read time is independent of the Host's sample clock. */
export function readTime(updatedAt: number): string {
  return formatClock((performance.timeOrigin + updatedAt) / 1000, true);
}

/** Retain old samples on transient errors only. Never restore withdrawn data on a later timeout. */
export function useAdminRead<T>(options: UseQueryOptions<T>) {
  return useQuery<T>({ ...options, clearOnAccessError: true });
}
