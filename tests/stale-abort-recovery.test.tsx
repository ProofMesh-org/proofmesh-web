import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { reads } from '../src/api/endpoints';
import { isAbortError, useQuery } from '../src/core/hooks';
import { SessionProvider, useSession } from '../src/core/session';
import { mockHost } from './helpers';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, resolve, reject };
}

function staleSessionAbort() {
  return new DOMException('Session invalidated', 'AbortError');
}

function SessionHealthProbe() {
  const s = useSession();
  return (
    <pre data-testid="health-probe">
      {JSON.stringify({
        connected: s.connected,
        isAdmin: s.isAdmin,
        healthLoading: s.healthLoading,
        healthRole: s.health?.role ?? null,
        healthError: s.healthError?.message ?? null,
      })}
    </pre>
  );
}

beforeEach(() => {
  localStorage.clear();
  delete window.__PROOFMESH_CONFIG__;
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe('useQuery recovery from non-controller AbortError', () => {
  it('detects AbortError across DOMException and Error instances', () => {
    expect(isAbortError(new DOMException('Session invalidated', 'AbortError'))).toBe(true);
    const err = new Error('Session invalidated');
    err.name = 'AbortError';
    expect(isAbortError(err)).toBe(true);
    expect(isAbortError({ name: 'AbortError' })).toBe(true);
    expect(isAbortError(new Error('network error'))).toBe(false);
    expect(isAbortError(null)).toBe(false);
  });

  it('retries and resolves when a non-polling fetcher rejects once with non-controller DOMException AbortError', async () => {
    const first = deferred<string>();
    const second = deferred<string>();
    const fetcher = vi.fn<(signal: AbortSignal) => Promise<string>>()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);

    const { result } = renderHook(() => useQuery({ key: 'monitor-model-tiers:0', fetcher }));
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(result.current.loading).toBe(true);
    expect(fetcher.mock.calls[0][0].aborted).toBe(false);

    await act(async () => {
      first.reject(staleSessionAbort());
    });

    await waitFor(() => {
      expect(fetcher).toHaveBeenCalledTimes(2);
    });
    expect(fetcher.mock.calls[1][0].aborted).toBe(false);

    await act(async () => {
      second.resolve('fresh tiers');
    });
    expect(result.current).toMatchObject({
      data: 'fresh tiers',
      error: null,
      loading: false,
    });
  });

  it('retries and resolves when a non-polling fetcher rejects with an Error named AbortError', async () => {
    const abortErr = new Error('Session invalidated');
    abortErr.name = 'AbortError';
    const fetcher = vi.fn<(signal: AbortSignal) => Promise<string>>()
      .mockRejectedValueOnce(abortErr)
      .mockResolvedValueOnce('recovered');

    const { result } = renderHook(() => useQuery({ key: 'catalog:0', fetcher }));

    await waitFor(() => {
      expect(result.current).toMatchObject({
        data: 'recovered',
        error: null,
        loading: false,
      });
    });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('bounds retries and clears loading: false if a fetcher keeps throwing non-controller AbortError', async () => {
    const fetcher = vi.fn<(signal: AbortSignal) => Promise<string>>()
      .mockImplementation(() => Promise.reject(staleSessionAbort()));

    const { result } = renderHook(() => useQuery({ key: 'stuck-query', fetcher }));

    await waitFor(() => {
      expect(result.current.loading).toBe(false);
    });
    // 1 initial attempt + 2 bounded stale-abort retries = 3 total calls (no infinite loop).
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(result.current).toMatchObject({
      data: null,
      error: null,
      loading: false,
    });

    // A later explicit visibility reload gets a fresh retry budget and resolves cleanly.
    fetcher.mockResolvedValueOnce('loaded-after-visible');
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
    await act(async () => {
      fireEvent(document, new Event('visibilitychange'));
    });

    await waitFor(() => {
      expect(result.current).toMatchObject({
        data: 'loaded-after-visible',
        error: null,
        loading: false,
      });
    });
    expect(fetcher).toHaveBeenCalledTimes(4);
  });
});

describe('SessionProvider healthQuery stale-session AbortError handling', () => {
  it('does not falsely settle healthResolvedKeyRef on staleSessionAbort() and recovers on retry', async () => {
    mockHost({
      '/api/web/bootstrap': {
        body: {
          github_enabled: true,
          github_username: 'ada',
          github_bound: true,
          installer_origin: null,
        },
      },
    });

    const firstHealth = deferred<{ ok: boolean; role: string; roles: string[]; member_id: string }>();
    const secondHealth = deferred<{ ok: boolean; role: string; roles: string[]; member_id: string }>();
    const healthSpy = vi.spyOn(reads, 'health')
      .mockReturnValueOnce(firstHealth.promise)
      .mockReturnValueOnce(secondHealth.promise);

    render(
      <SessionProvider>
        <SessionHealthProbe />
      </SessionProvider>,
    );

    await waitFor(() => {
      expect(healthSpy).toHaveBeenCalledTimes(1);
    });

    // Simulate ApiClient.get() rejecting with staleSessionAbort() while signal is NOT aborted.
    await act(async () => {
      firstHealth.reject(staleSessionAbort());
    });

    await waitFor(() => {
      expect(healthSpy).toHaveBeenCalledTimes(2);
    });

    // healthResolvedKeyRef must NOT have been set by the aborted attempt, so healthLoading stays true.
    expect(JSON.parse(screen.getByTestId('health-probe').textContent ?? '{}')).toEqual({
      connected: true,
      isAdmin: false,
      healthLoading: true,
      healthRole: null,
      healthError: null,
    });

    await act(async () => {
      secondHealth.resolve({
        ok: true,
        role: 'admin',
        roles: ['admin', 'planner'],
        member_id: 'ada',
      });
    });

    await waitFor(() => {
      expect(JSON.parse(screen.getByTestId('health-probe').textContent ?? '{}')).toEqual({
        connected: true,
        isAdmin: true,
        healthLoading: false,
        healthRole: 'admin',
        healthError: null,
      });
    });
  });

  it('never marks health resolved if reads.health persistently throws staleSessionAbort()', async () => {
    mockHost({
      '/api/web/bootstrap': {
        body: {
          github_enabled: true,
          github_username: 'ada',
          github_bound: true,
          installer_origin: null,
        },
      },
    });

    const healthSpy = vi.spyOn(reads, 'health')
      .mockImplementation(() => Promise.reject(staleSessionAbort()));

    render(
      <SessionProvider>
        <SessionHealthProbe />
      </SessionProvider>,
    );

    await waitFor(() => {
      expect(healthSpy).toHaveBeenCalledTimes(3);
    });

    // Even after useQuery stops retrying, healthResolvedKeyRef was never falsely marked
    // settled for this key, so SessionProvider still reports healthLoading: true instead
    // of pretending the caller is an authenticated non-admin.
    expect(JSON.parse(screen.getByTestId('health-probe').textContent ?? '{}')).toEqual({
      connected: true,
      isAdmin: false,
      healthLoading: true,
      healthRole: null,
      healthError: null,
    });
  });
});
