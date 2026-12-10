/* Data-fetching primitives.
 *
 * The Engine refreshed everything with one 15s poll and a 1s clock. In React
 * each view owns its reads through `useQuery`, which keeps the same rules:
 *   - fetch on mount / key change / interval while the tab is visible,
 *   - abort the in-flight request when superseded or unmounted,
 *   - keep showing the previous payload while revalidating,
 *   - never overwrite a newer response with an older one.
 */

import { useCallback, useEffect, useRef, useState } from 'react';

export interface QueryState<T> {
  data: T | null;
  error: Error | null;
  loading: boolean;
  /** performance.now()-style stamp of the last successful load. */
  updatedAt: number;
}

export interface UseQueryOptions<T> {
  /** Identity of the request. Changing it clears the payload and refetches. */
  key: string | null;
  fetcher: (signal: AbortSignal) => Promise<T>;
  /** Polling cadence in ms (0/undefined disables). */
  interval?: number;
  enabled?: boolean;
  initialData?: T | null;
}

export interface QueryResult<T> extends QueryState<T> {
  refresh: () => void;
  /** Local patch for optimistic UI after a mutation. */
  mutate: (updater: T | ((current: T | null) => T)) => void;
}

export function useQuery<T>({
  key,
  fetcher,
  interval,
  enabled = true,
  initialData = null,
}: UseQueryOptions<T>): QueryResult<T> {
  const [state, setState] = useState<QueryState<T>>({
    data: initialData,
    error: null,
    loading: false,
    updatedAt: 0,
  });
  const [nonce, setNonce] = useState(0);
  const fetcherRef = useRef(fetcher);
  fetcherRef.current = fetcher;
  const initialRef = useRef(initialData);
  initialRef.current = initialData;

  const active = enabled && key !== null;

  // A new request identity starts from a clean slate (never mix two tasks).
  useEffect(() => {
    setState({ data: initialRef.current, error: null, loading: false, updatedAt: 0 });
  }, [key]);

  useEffect(() => {
    if (!active) return;
    let controller: AbortController | null = null;

    const load = async () => {
      controller?.abort();
      controller = new AbortController();
      const { signal } = controller;
      setState((prev) => ({ ...prev, loading: true }));
      try {
        const data = await fetcherRef.current(signal);
        // A fetcher can still settle after cancellation if it ignores the signal.
        if (signal.aborted) return;
        setState({ data, error: null, loading: false, updatedAt: performance.now() });
      } catch (error) {
        if (signal.aborted) return;
        if (error instanceof DOMException && error.name === 'AbortError') return;
        setState((prev) => ({
          ...prev,
          loading: false,
          error: error instanceof Error ? error : new Error(String(error)),
        }));
      }
    };

    void load();
    let timer: number | undefined;
    if (interval && interval > 0) {
      timer = window.setInterval(() => {
        if (document.hidden) return;
        void load();
      }, interval);
    }
    const onVisible = () => {
      if (!document.hidden) void load();
    };
    document.addEventListener('visibilitychange', onVisible);

    return () => {
      controller?.abort();
      if (timer) window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
    // `key`/`enabled`/`interval` define the request lifecycle; `nonce` forces a reload.
  }, [key, active, interval, nonce]);

  const refresh = useCallback(() => setNonce((n) => n + 1), []);

  const mutate = useCallback((updater: T | ((current: T | null) => T)) => {
    setState((prev) => ({
      ...prev,
      data:
        typeof updater === 'function'
          ? (updater as (current: T | null) => T)(prev.data)
          : updater,
    }));
  }, []);

  return { ...state, refresh, mutate };
}

/** 1s ticker used by the host clock and lease countdowns. */
export function useTick(intervalMs = 1000): number {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.hidden) return;
      setTick((value) => value + 1);
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [intervalMs]);
  return tick;
}

export function useNow(intervalMs = 1000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(timer);
  }, [intervalMs]);
  return now;
}

/** Small controllable counter for "load more"/selection helpers. */
export function usePrevious<T>(value: T): T | undefined {
  const ref = useRef<T | undefined>(undefined);
  useEffect(() => {
    ref.current = value;
  }, [value]);
  return ref.current;
}
