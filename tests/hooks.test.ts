import { createElement } from 'react';
import { act, fireEvent, render, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../src/api/client';
import { useQuery, useRetryCountdown } from '../src/core/hooks';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, resolve, reject };
}

function changeVisibility(hidden: boolean) {
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(hidden);
  fireEvent(document, new Event('visibilitychange'));
}

afterEach(() => vi.restoreAllMocks());

describe('useQuery', () => {
  it('keeps the newer data when a superseded request resolves after it', async () => {
    const older = deferred<string>();
    const newer = deferred<string>();
    const fetcher = vi.fn<(signal: AbortSignal) => Promise<string>>()
      .mockReturnValueOnce(older.promise)
      .mockReturnValueOnce(newer.promise);
    const { result } = renderHook(() => useQuery({ key: 'notices', fetcher }));

    changeVisibility(true);
    expect(fetcher).toHaveBeenCalledTimes(1);
    changeVisibility(false);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(fetcher.mock.calls[0][0].aborted).toBe(true);

    await act(async () => {
      newer.resolve('new notices');
    });
    expect(result.current).toMatchObject({ data: 'new notices', loading: false, error: null });
    const updatedAt = result.current.updatedAt;

    await act(async () => {
      older.resolve('old notices');
    });
    expect(result.current).toMatchObject({
      data: 'new notices',
      loading: false,
      error: null,
      updatedAt,
    });
  });

  it('keeps revalidating when a superseded request rejects', async () => {
    const older = deferred<string>();
    const newer = deferred<string>();
    const fetcher = vi.fn<(signal: AbortSignal) => Promise<string>>()
      .mockReturnValueOnce(older.promise)
      .mockReturnValueOnce(newer.promise);
    const { result } = renderHook(() => useQuery({
      key: 'notices', fetcher, initialData: 'cached notices',
    }));

    changeVisibility(false);
    await act(async () => {
      older.reject(new Error('old error'));
    });
    expect(result.current).toMatchObject({ data: 'cached notices', loading: true, error: null });

    const currentError = new Error('current error');
    await act(async () => {
      newer.reject(currentError);
    });
    expect(result.current).toMatchObject({ data: 'cached notices', loading: false });
    expect(result.current.error).toBe(currentError);
  });

  it('aborts the active request and stops reloading on visibility changes after unmount', async () => {
    const pending = deferred<string>();
    const fetcher = vi.fn<(signal: AbortSignal) => Promise<string>>()
      .mockReturnValue(pending.promise);
    const { result, unmount } = renderHook(() => useQuery({ key: 'notices', fetcher }));
    const lastRender = result.current;

    unmount();
    expect(fetcher.mock.calls[0][0].aborted).toBe(true);
    changeVisibility(false);
    expect(fetcher).toHaveBeenCalledTimes(1);

    await act(async () => {
      pending.resolve('late notices');
    });
    expect(result.current).toBe(lastRender);
  });

  it('never exposes the previous key payload on the first render after a key change', async () => {
    const first = deferred<string>();
    const second = deferred<string>();
    const fetcher = vi.fn<(signal: AbortSignal) => Promise<string>>()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    const seen: Array<string | null> = [];

    function Probe({ queryKey }: { queryKey: string }) {
      const { data } = useQuery({ key: queryKey, fetcher });
      seen.push(data);
      return null;
    }

    const { rerender } = render(createElement(Probe, { queryKey: 'task-a' }));
    await act(async () => {
      first.resolve('task A payload');
    });
    expect(seen[seen.length - 1]).toBe('task A payload');

    seen.length = 0;
    await act(async () => {
      rerender(createElement(Probe, { queryKey: 'task-b' }));
    });
    expect(seen[0]).toBeNull();
    expect(seen).not.toContain('task A payload');

    await act(async () => {
      second.resolve('task B payload');
    });
    expect(seen[seen.length - 1]).toBe('task B payload');
  });

  it('returns the new key initialData and clears old metadata on the first render after a key change', async () => {
    const fetcher = vi.fn<(signal: AbortSignal) => Promise<string>>();
    const seen: Array<{
      data: string | null;
      error: Error | null;
      loading: boolean;
      updatedAt: number;
    }> = [];

    function Probe({ queryKey, initialData }: { queryKey: string; initialData: string | null }) {
      const query = useQuery({ key: queryKey, fetcher, initialData });
      seen.push({
        data: query.data,
        error: query.error,
        loading: query.loading,
        updatedAt: query.updatedAt,
      });
      return null;
    }

    const first = deferred<string>();
    const second = deferred<string>();
    fetcher.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const { rerender } = render(
      createElement(Probe, { queryKey: 'task-a', initialData: 'cached-a' }),
    );
    expect(seen[0]).toMatchObject({
      data: 'cached-a', error: null, loading: false, updatedAt: 0,
    });
    await act(async () => {
      first.resolve('task A payload');
    });
    expect(seen[seen.length - 1].data).toBe('task A payload');
    expect(seen[seen.length - 1].updatedAt).toBeGreaterThan(0);

    seen.length = 0;
    await act(async () => {
      rerender(createElement(Probe, { queryKey: 'task-b', initialData: 'cached-b' }));
    });
    expect(seen[0]).toMatchObject({
      data: 'cached-b', error: null, loading: false, updatedAt: 0,
    });
    expect(seen[0].data).not.toBe('task A payload');

    await act(async () => {
      second.reject(new Error('task B failed'));
    });
    expect(seen[seen.length - 1].data).toBe('cached-b');
    expect(seen[seen.length - 1].error?.message).toBe('task B failed');

    const third = deferred<string>();
    fetcher.mockReturnValueOnce(third.promise);
    seen.length = 0;
    await act(async () => {
      rerender(createElement(Probe, { queryKey: 'task-c', initialData: 'cached-c' }));
    });
    expect(seen[0]).toMatchObject({
      data: 'cached-c', error: null, loading: false, updatedAt: 0,
    });
    expect(seen[0].error).toBeNull();
  });

  it('handles null keys, ABA key switches and late responses that ignore abort signals', async () => {
    const pending = [
      deferred<string>(),
      deferred<string>(),
      deferred<string>(),
      deferred<string>(),
    ];
    let call = 0;
    const fetcher = vi.fn<(signal: AbortSignal) => Promise<string>>(() => pending[call++].promise);
    const { result, rerender } = renderHook(
      ({ queryKey }: { queryKey: string | null }) => useQuery({ key: queryKey, fetcher }),
      { initialProps: { queryKey: 'k1' as string | null } },
    );
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(result.current.data).toBeNull();

    rerender({ queryKey: null });
    expect(result.current).toMatchObject({ data: null, error: null, loading: false, updatedAt: 0 });
    expect(fetcher).toHaveBeenCalledTimes(1);

    rerender({ queryKey: 'k1' });
    expect(fetcher).toHaveBeenCalledTimes(2);
    await act(async () => {
      pending[1].resolve('fresh k1');
    });
    expect(result.current.data).toBe('fresh k1');

    rerender({ queryKey: 'k2' });
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(result.current.data).toBeNull();
    await act(async () => {
      pending[0].resolve('late original k1');
    });
    expect(result.current.data).toBeNull();

    rerender({ queryKey: 'k1' });
    expect(fetcher).toHaveBeenCalledTimes(4);
  });

  it('keeps the render-time key in mutate so stale callbacks cannot pollute a new key or a null key', () => {
    const fetcher = vi.fn<(signal: AbortSignal) => Promise<string>>(
      () => new Promise<string>(() => {}),
    );
    const { result, rerender } = renderHook(
      ({ queryKey, initialData }: { queryKey: string | null; initialData: string | null }) =>
        useQuery({ key: queryKey, fetcher, initialData }),
      { initialProps: { queryKey: 'k1' as string | null, initialData: 'init-1' as string | null } },
    );
    const staleMutate = result.current.mutate;

    rerender({ queryKey: 'k2', initialData: 'init-2' });
    act(() => staleMutate('stale from k1'));
    expect(result.current.data).toBe('init-2');

    act(() => result.current.mutate('fresh k2'));
    expect(result.current.data).toBe('fresh k2');
    act(() => staleMutate('stale from k1 again'));
    expect(result.current.data).toBe('fresh k2');

    rerender({ queryKey: null, initialData: null });
    act(() => result.current.mutate('dirty null'));
    expect(result.current.data).toBeNull();
    rerender({ queryKey: 'k3', initialData: 'init-3' });
    expect(result.current.data).toBe('init-3');
  });

  it('does not let an interval poll abort a request before its timeout error surfaces', async () => {
    vi.useFakeTimers();
    try {
      const pending = deferred<string>();
      const fetcher = vi.fn<(signal: AbortSignal) => Promise<string>>()
        .mockReturnValue(pending.promise);
      const { result } = renderHook(() => useQuery({ key: 'health', fetcher, interval: 100 }));

      expect(fetcher).toHaveBeenCalledTimes(1);
      await act(async () => {
        vi.advanceTimersByTime(100);
      });
      expect(fetcher).toHaveBeenCalledTimes(1);
      expect(fetcher.mock.calls[0][0].aborted).toBe(false);

      await act(async () => {
        pending.reject(new Error('request timeout'));
      });
      expect(result.current).toMatchObject({ loading: false });
      expect(result.current.error?.message).toBe('request timeout');
    } finally {
      vi.useRealTimers();
    }
  });

  it('honors HTTP 429 Retry-After across interval polls and visibility changes (#291)', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-12-30T00:20:00Z'));
      const rateLimitError = new ApiError('query rate limit exceeded', {
        status: 429,
        path: '/api/tasks',
        retryAfterSeconds: 5,
        retryAfterAt: Date.now() + 5_000,
      });
      const fetcher = vi.fn<(signal: AbortSignal) => Promise<string>>()
        .mockRejectedValueOnce(rateLimitError)
        .mockResolvedValueOnce('recovered');

      const { result } = renderHook(() => useQuery({ key: 'tasks', fetcher, interval: 1_000 }));
      await act(async () => {
        await Promise.resolve();
      });
      expect(fetcher).toHaveBeenCalledTimes(1);
      expect(result.current.error).toBe(rateLimitError);

      // Interval polls and visibility changes during Retry-After must NOT fire new requests.
      await act(async () => {
        vi.advanceTimersByTime(3_000);
        changeVisibility(false);
        await Promise.resolve();
      });
      expect(fetcher).toHaveBeenCalledTimes(1);

      // Once Retry-After elapses, polling resumes and recovers cleanly.
      await act(async () => {
        vi.advanceTimersByTime(2_000);
        await Promise.resolve();
      });
      expect(fetcher).toHaveBeenCalledTimes(2);
      expect(result.current.data).toBe('recovered');
      expect(result.current.error).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('coalesces explicit retries through tab changes and respects Retry-After without polling', async () => {
    vi.useFakeTimers();
    try {
      const limit = new ApiError('slow down', {
        status: 429, path: '/api/tasks', retryAfterAt: Date.now() + 4_000,
      });
      const fetcher = vi.fn<() => Promise<string>>()
        .mockRejectedValueOnce(limit)
        .mockResolvedValue('available');
      const { result, rerender, unmount } = renderHook(
        (enabled: boolean) => useQuery({ key: 'directory', fetcher, enabled }), { initialProps: true },
      );
      await act(async () => { await Promise.resolve(); });
      expect(result.current.error).toBe(limit);
      act(() => result.current.refresh());
      rerender(false);
      rerender(true);
      act(() => result.current.refresh());
      await act(async () => { await vi.advanceTimersByTimeAsync(3_999); });
      expect(fetcher).toHaveBeenCalledTimes(1);
      await act(async () => { await vi.advanceTimersByTimeAsync(1); });
      expect(fetcher).toHaveBeenCalledTimes(2);
      expect(result.current.data).toBe('available');
      unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it('never transfers a deferred retry to a different identity or resource', async () => {
    vi.useFakeTimers();
    try {
      const fetcher = vi.fn<() => Promise<string>>()
        .mockRejectedValueOnce(new ApiError('slow down', {
          status: 429, path: '/api/tasks', retryAfterAt: Date.now() + 4_000,
        }))
        .mockResolvedValue('new reader');
      const { result, rerender, unmount } = renderHook(
        (key: string) => useQuery({ key, fetcher }), { initialProps: 'reader-a' },
      );
      await act(async () => { await Promise.resolve(); });
      act(() => result.current.refresh());
      rerender('reader-b');
      await act(async () => { await Promise.resolve(); });
      expect(result.current.data).toBe('new reader');
      await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
      expect(fetcher).toHaveBeenCalledTimes(2);
      unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it('tracks live remaining seconds in useRetryCountdown until Retry-After expires', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-12-30T00:25:00Z'));
      const err = new ApiError('query rate limit exceeded', {
        status: 429,
        path: '/api/tasks',
        retryAfterSeconds: 3,
        retryAfterAt: Date.now() + 3_000,
      });
      const { result } = renderHook(() => useRetryCountdown(err));
      expect(result.current.blocked).toBe(true);
      expect(result.current.remainingSeconds).toBe(3);

      act(() => {
        vi.advanceTimersByTime(2_000);
      });
      expect(result.current.blocked).toBe(true);
      expect(result.current.remainingSeconds).toBe(1);

      act(() => {
        vi.advanceTimersByTime(1_000);
      });
      expect(result.current.blocked).toBe(false);
      expect(result.current.remainingSeconds).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
