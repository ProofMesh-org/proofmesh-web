import { render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiClient } from '@/api/client';
import { useLiveSnapshot } from '@/core/live';
import { SessionProvider, useSessionAccess } from '@/core/session';

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('Wave 2 frontend latency invariants', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('ApiClient deduplicates concurrent cacheable GETs and isolates single-caller aborts', async () => {
    const first = deferred<Response>();
    const fetchMock = vi.fn(() => first.promise);
    vi.stubGlobal('fetch', fetchMock);

    const api = new ApiClient(() => 'tok', undefined, () => '');
    const c1 = new AbortController();
    const c2 = new AbortController();

    const p1 = api.get<{ ok: boolean }>('/api/leaderboard', { signal: c1.signal });
    const p2 = api.get<{ ok: boolean }>('/api/leaderboard', { signal: c2.signal });

    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Aborting waiter 1 must not abort the shared flight for waiter 2.
    c1.abort();
    await expect(p1).rejects.toThrow();

    first.resolve(
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json', ETag: 'W/"abc"' },
      }),
    );
    await expect(p2).resolves.toEqual({ ok: true });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('SessionProvider seeds rolesReady immediately from bootstrap.health before /api/health returns', async () => {
    const healthPending = deferred<Response>();
    const calls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const path = String(input);
        calls.push(path);
        if (path === '/api/web/bootstrap') {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                github_enabled: true,
                github_username: 'octocat',
                github_bound: true,
                installer_origin: null,
                health: {
                  ok: true,
                  role: 'prover',
                  roles: ['prover', 'planner'],
                  member_id: 'octo',
                },
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            ),
          );
        }
        if (path === '/api/health') return healthPending.promise;
        if (path.startsWith('/api/cluster/live')) {
          return Promise.resolve(
            new Response(JSON.stringify({ public: false, online: { members: 1 } }), {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            }),
          );
        }
        return Promise.resolve(new Response('{}', { status: 200 }));
      }),
    );

    function Probe() {
      const { rolesReady, memberId, isPlanner } = useSessionAccess();
      const live = useLiveSnapshot('online');
      return (
        <div>
          <span data-testid="state">{`${rolesReady}:${memberId ?? 'none'}:${isPlanner}`}</span>
          <span data-testid="live">{live.data ? 'loaded' : 'pending'}</span>
        </div>
      );
    }

    render(
      <SessionProvider>
        <Probe />
      </SessionProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('state').textContent).toBe('true:octo:true');
      expect(screen.getByTestId('live').textContent).toBe('loaded');
    });

    // Must not have fired a wasted anonymous public=1 live fetch before bootstrap resolved.
    expect(calls.some((p) => p.includes('/api/cluster/live?public=1'))).toBe(false);
    expect(calls.some((p) => p === '/api/cluster/live?view=online')).toBe(true);
  });
});
