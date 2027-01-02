/* Data-fetching primitive.
 *
 * Each view owns its reads through `useQuery`, which keeps the Engine's rules:
 *   - fetch on mount / key change / interval while the tab is visible,
 *   - abort the in-flight request when superseded or unmounted,
 *   - keep showing the previous payload while revalidating,
 *   - never overwrite a newer response with an older one.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, formatRetryTime } from '@/api/client';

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
  /** Drop the last payload when the Host denies access. */
  clearDataOnUnauthorized?: boolean;
  /** Drop the last payload when the Host withdraws a resource (HTTP 404). */
  clearDataOnNotFound?: boolean;
  enabled?: boolean;
  initialData?: T | null;
  /** An access failure must evict sensitive data even if a later retry times out. */
  clearOnAccessError?: boolean;
}

export interface QueryResult<T> extends QueryState<T> {
  refresh: () => void;
  /** Local patch for optimistic UI after a mutation. */
  mutate: (updater: T | ((current: T | null) => T)) => void;
}

interface KeyedQueryState<T> extends QueryState<T> {
  key: string | null;
}

const MAX_STALE_ABORT_RETRIES = 2;

export function isAbortError(error: unknown): boolean {
  if (typeof DOMException !== 'undefined' && error instanceof DOMException) {
    return error.name === 'AbortError';
  }
  if (error instanceof Error) {
    return error.name === 'AbortError';
  }
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { name?: unknown }).name === 'AbortError'
  );
}

function cleanState<T>(key: string | null, data: T | null): KeyedQueryState<T> {
  return { key, data, error: null, loading: false, updatedAt: 0 };
}

export function useQuery<T>({
  key,
  fetcher,
  interval,
  clearDataOnUnauthorized = false,
  clearDataOnNotFound = false,
  enabled = true,
  initialData = null,
  clearOnAccessError = false,
}: UseQueryOptions<T>): QueryResult<T> {
  const [state, setState] = useState<KeyedQueryState<T>>(() => cleanState(key, initialData));
  const [nonce, setNonce] = useState(0);
  // Refresh, re-enabling a tab and a changed poll cadence restart the effect.
  // They must not reset the server's waiting period for the same resource.
  const cooldown = useRef<{ key: string; until: number } | null>(null);
  const fetcherRef = useRef(fetcher);
  fetcherRef.current = fetcher;
  const initialRef = useRef(initialData);
  initialRef.current = initialData;
  const keyRef = useRef(key);
  keyRef.current = key;

  const active = enabled && key !== null;

  // A new request identity starts from a clean slate (never mix two tasks).
  // The returned payload is derived from the current key below, so the first
  // render after a key change never exposes the previous key's data even
  // before this effect commits.
  useEffect(() => {
    if (cooldown.current?.key !== key) cooldown.current = null;
    setState((prev) => (prev.key === key ? prev : cleanState(key, initialRef.current)));
  }, [key]);

  useEffect(() => {
    if (!active || key === null) return;
    const requestKey = key;
    let controller: AbortController | null = null;
    let disposed = false;
    let staleAbortRetries = 0;
    let retryBlockedUntil = cooldown.current?.key === key ? cooldown.current.until : 0;
    let retryTimer: number | undefined;

    const clearRetryTimer = () => {
      if (retryTimer !== undefined) {
        window.clearTimeout(retryTimer);
        retryTimer = undefined;
      }
    };

    const schedulePostCooldownPoll = (requested = false) => {
      clearRetryTimer();
      if (!requested && (!interval || interval <= 0)) return;
      const delayMs = Math.min(2_147_483_647, Math.max(0, retryBlockedUntil - Date.now()));
      retryTimer = window.setTimeout(() => {
        retryTimer = undefined;
        if (disposed || document.hidden || keyRef.current !== requestKey) return;
        if (Date.now() < retryBlockedUntil) return schedulePostCooldownPoll(requested);
        void load(false);
      }, delayMs);
    };

    const load = async (supersede = true, isStaleRetry = false) => {
      // A timer-driven poll must not abort the request it is replacing just
      // before that request's own timeout can surface an error. Explicit
      // refreshes and visibility changes still supersede an in-flight read.
      if (disposed || (!supersede && controller)) return;
      if (!isStaleRetry) staleAbortRetries = 0;
      controller?.abort();
      const current = new AbortController();
      controller = current;
      const { signal } = current;
      setState((prev) => {
        const base = prev.key === requestKey ? prev : cleanState(requestKey, initialRef.current);
        return { ...base, loading: true };
      });
      let retryStaleAbort = false;
      try {
        const data = await fetcherRef.current(signal);
        // A fetcher can still settle after cancellation if it ignores the signal.
        if (disposed || signal.aborted || keyRef.current !== requestKey) return;
        staleAbortRetries = 0;
        retryBlockedUntil = 0;
        cooldown.current = null;
        clearRetryTimer();
        setState((prev) =>
          prev.key === requestKey
            ? { key: requestKey, data, error: null, loading: false, updatedAt: performance.now() }
            : prev,
        );
      } catch (error) {
        if (disposed || signal.aborted || keyRef.current !== requestKey) return;
        if (isAbortError(error)) {
          // A non-controller AbortError (e.g. ApiClient staleSessionAbort() after
          // client.invalidate() without changing the query key) means this read was
          // retired mid-flight under an older session generation. Re-run under the
          // new generation (bounded) instead of stranding the view at loading: true.
          if (staleAbortRetries < MAX_STALE_ABORT_RETRIES) {
            staleAbortRetries += 1;
            retryStaleAbort = true;
          } else {
            setState((prev) => (prev.key === requestKey ? { ...prev, loading: false } : prev));
          }
        } else {
          staleAbortRetries = 0;
          if (
            error instanceof ApiError &&
            error.rateLimited &&
            typeof error.retryAfterAt === 'number' &&
            Number.isFinite(error.retryAfterAt) &&
            error.retryAfterAt > Date.now()
          ) {
            retryBlockedUntil = Math.max(retryBlockedUntil, error.retryAfterAt);
            cooldown.current = { key: requestKey, until: retryBlockedUntil };
            schedulePostCooldownPoll();
          }
          const shouldClear = error instanceof ApiError && (
            ((clearOnAccessError || clearDataOnUnauthorized) && error.unauthorized) ||
            ((clearOnAccessError || clearDataOnNotFound) && error.status === 404)
          );
          setState((prev) =>
            prev.key === requestKey
              ? {
                  ...(shouldClear ? cleanState<T>(requestKey, null) : prev),
                  loading: false,
                  error: error instanceof Error ? error : new Error(String(error)),
                }
              : prev,
          );
        }
      } finally {
        if (controller === current) controller = null;
      }
      if (retryStaleAbort && !disposed && keyRef.current === requestKey && !controller) {
        void load(true, true);
      }
    };

    if (Date.now() < retryBlockedUntil) schedulePostCooldownPoll(true);
    else void load();
    let timer: number | undefined;
    if (interval && interval > 0) {
      timer = window.setInterval(() => {
        if (document.hidden || Date.now() < retryBlockedUntil) return;
        void load(false);
      }, interval);
    }
    const onVisible = () => {
      if (document.hidden) return;
      if (Date.now() < retryBlockedUntil) {
        schedulePostCooldownPoll(true);
        return;
      }
      void load();
    };
    document.addEventListener('visibilitychange', onVisible);

    return () => {
      disposed = true;
      controller?.abort();
      controller = null;
      clearRetryTimer();
      if (timer) window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
    // `key`/`enabled`/`interval` define the request lifecycle; `nonce` forces a reload.
  }, [key, active, interval, nonce, clearOnAccessError, clearDataOnUnauthorized, clearDataOnNotFound]);

  const refresh = useCallback(() => setNonce((n) => n + 1), []);

  const mutate = useCallback((updater: T | ((current: T | null) => T)) => {
    if (key === null) return;
    setState((prev) => {
      if (keyRef.current !== key) return prev;
      const base = prev.key === key ? prev : cleanState(key, initialRef.current);
      return {
        ...base,
        data:
          typeof updater === 'function'
            ? (updater as (current: T | null) => T)(base.data)
            : updater,
      };
    });
  }, [key]);

  const visible = state.key === key ? state : cleanState(key, initialData);
  return {
    data: visible.data,
    error: visible.error,
    loading: visible.loading,
    updatedAt: visible.updatedAt,
    refresh,
    mutate,
  };
}

export interface RetryCountdown {
  blocked: boolean;
  remainingSeconds: number;
  retryAtText: string | null;
}

/** Tracks an active HTTP 429 Retry-After window without creating timers for normal errors. */
export function useRetryCountdown(error: unknown): RetryCountdown {
  const retryAfterAt =
    error instanceof ApiError &&
    error.rateLimited &&
    typeof error.retryAfterAt === 'number' &&
    Number.isFinite(error.retryAfterAt)
      ? error.retryAfterAt
      : null;

  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (retryAfterAt === null) return;
    const current = Date.now();
    setNowMs(current);
    if (retryAfterAt <= current) return;
    const timer = window.setInterval(() => {
      const tick = Date.now();
      setNowMs(tick);
      if (tick >= retryAfterAt) {
        window.clearInterval(timer);
      }
    }, 1000);
    return () => window.clearInterval(timer);
  }, [retryAfterAt]);

  if (retryAfterAt === null) {
    return { blocked: false, remainingSeconds: 0, retryAtText: null };
  }
  const remainingSeconds = Math.max(0, Math.ceil((retryAfterAt - nowMs) / 1000));
  return {
    blocked: remainingSeconds > 0,
    remainingSeconds,
    retryAtText: formatRetryTime(retryAfterAt),
  };
}
