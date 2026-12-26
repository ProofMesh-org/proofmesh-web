import { useEffect } from 'react';
import { ApiError } from '@/api/client';
import { POLL_INTERVAL_MS } from '@/api/config';
import { useQuery, type UseQueryOptions } from '@/core/hooks';

/** Keep a previous sample on transient failures, never after access or a resource is withdrawn. */
export function useMonitorQuery<T>(options: UseQueryOptions<T>) {
  const query = useQuery<T | null>({ interval: POLL_INTERVAL_MS, ...options });
  const { error, mutate } = query;
  const withdrawn = error instanceof ApiError && (error.unauthorized || error.status === 404);

  // Hide it in this render and clear it so a subsequent timeout cannot bring it back.
  useEffect(() => {
    if (withdrawn) mutate(null);
  }, [withdrawn, mutate]);
  return withdrawn ? { ...query, data: null, updatedAt: 0 } : query;
}
