import { act, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiClient, ApiError } from '@/api/client';
import { tokenStorageKey } from '@/api/config';
import { paths } from '@/api/endpoints';
import { useLiveSnapshot } from '@/core/live';
import { readProjectList } from '@/features/research/memberReads';
import { SiteNoticesProvider, useSiteNoticesFeed } from '@/core/notices';
import { SessionProvider, useSession, useSessionAccess, writeStoredToken } from '@/core/session';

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

  it('SessionProvider ignores bootstrap.health when user holds a stored bearer token without github_bound', async () => {
    const healthPending = deferred<Response>();
    writeStoredToken('pmt_local_bearer');
    try {
      vi.stubGlobal(
        'fetch',
        vi.fn((input: RequestInfo | URL) => {
          const path = String(input);
          if (path === '/api/web/bootstrap') {
            return Promise.resolve(
              new Response(
                JSON.stringify({
                  github_enabled: false,
                  github_username: null,
                  github_bound: false,
                  installer_origin: null,
                  health: {
                    ok: true,
                    role: 'admin',
                    roles: ['admin'],
                    member_id: 'spoofed',
                  },
                }),
                { status: 200, headers: { 'Content-Type': 'application/json' } },
              ),
            );
          }
          if (path === '/api/health') return healthPending.promise;
          return Promise.resolve(new Response('{}', { status: 200 }));
        }),
      );

      function Probe() {
        const { bootstrapReady, rolesReady, memberId, isAdmin } = useSessionAccess();
        return (
          <span data-testid="state">
            {`${bootstrapReady}:${rolesReady}:${memberId ?? 'none'}:${isAdmin}`}
          </span>
        );
      }

      render(
        <SessionProvider>
          <Probe />
        </SessionProvider>,
      );

      await waitFor(() => {
        expect(screen.getByTestId('state').textContent).toBe('true:false:none:false');
      });

      healthPending.resolve(
        new Response(
          JSON.stringify({ ok: true, role: 'prover', roles: ['prover'], member_id: 'real-member' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );

      await waitFor(() => {
        expect(screen.getByTestId('state').textContent).toBe('true:true:real-member:false');
      });
    } finally {
      localStorage.removeItem(tokenStorageKey());
    }
  });

  it('SessionProvider invalidates ETag cache when the same member changes roles', async () => {
    let healthCall = 0;
    const noticeIfNoneMatches: Array<string | null> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        const path = String(input);
        const headers = (init?.headers ?? {}) as Record<string, string>;
        if (path === '/api/web/bootstrap') {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                github_enabled: true,
                github_username: 'alice',
                github_bound: true,
                installer_origin: null,
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            ),
          );
        }
        if (path === '/api/health') {
          healthCall += 1;
          const role = healthCall === 1 ? 'prover' : 'admin';
          const roles = healthCall === 1 ? ['prover'] : ['prover', 'admin'];
          return Promise.resolve(
            new Response(
              JSON.stringify({ ok: true, role, roles, member_id: 'alice' }),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            ),
          );
        }
        if (path === '/api/site-notices') {
          noticeIfNoneMatches.push(headers['If-None-Match'] ?? null);
          const body =
            noticeIfNoneMatches.length === 1
              ? { notices: [{ id: 1, body: 'prover notice', public: true }] }
              : { notices: [{ id: 2, body: 'admin notice', public: false }] };
          return Promise.resolve(
            new Response(JSON.stringify(body), {
              status: 200,
              headers: { 'Content-Type': 'application/json', ETag: 'W/"n1"' },
            }),
          );
        }
        return Promise.resolve(new Response('{}', { status: 200 }));
      }),
    );

    function Probe() {
      const { roles } = useSession();
      const { notices } = useSiteNoticesFeed();
      return (
        <div>
          <span data-testid="roles">{roles.join(',')}</span>
          <span data-testid="notice">{notices.map((n) => n.body).join('|')}</span>
        </div>
      );
    }

    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      render(
        <SessionProvider>
          <SiteNoticesProvider>
            <Probe />
          </SiteNoticesProvider>
        </SessionProvider>,
      );

      await waitFor(() => {
        expect(screen.getByTestId('roles').textContent).toBe('prover');
        expect(screen.getByTestId('notice').textContent).toBe('prover notice');
      });
      expect(noticeIfNoneMatches).toEqual([null]);

      // Advance past the 15s health poll interval so /api/health returns the promoted role for the same member_id
      await act(async () => {
        vi.advanceTimersByTime(15_100);
      });

      await waitFor(() => {
        expect(screen.getByTestId('roles').textContent).toBe('prover,admin');
        expect(screen.getByTestId('notice').textContent).toBe('admin notice');
      });
      // Role change must have cleared ApiClient ETag cache so the refetch did not send stale W/"n1"
      expect(noticeIfNoneMatches).toEqual([null, null]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('ApiClient isolates distinct timeoutMs flights and preserves AbortError on same-tick timeout+abort', async () => {
    vi.useFakeTimers();
    try {
      const fetchMock = vi.fn(
        (_url: string, init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => {
              reject(new DOMException('aborted', 'AbortError'));
            });
          }),
      );
      vi.stubGlobal('fetch', fetchMock);
      const api = new ApiClient(() => 'tok', undefined, () => '');

      // Different timeoutMs must not share an in-flight request
      const pShort = api.get('/api/leaderboard', { timeoutMs: 200 });
      const pLong = api.get('/api/leaderboard', { timeoutMs: 5_000 });
      expect(fetchMock).toHaveBeenCalledTimes(2);

      vi.advanceTimersByTime(200);
      await expect(pShort).rejects.toBeInstanceOf(ApiError);

      // Same-tick timer expiry + caller abort must report AbortError, not timeout ApiError
      const caller = new AbortController();
      const pRace = api.get('/api/health', { signal: caller.signal, timeoutMs: 300 });
      vi.advanceTimersByTime(300);
      caller.abort();
      const raceErr = await pRace.catch((e) => e);
      expect(raceErr).toBeInstanceOf(DOMException);
      expect((raceErr as DOMException).name).toBe('AbortError');

      vi.advanceTimersByTime(5_000);
      await expect(pLong).rejects.toBeInstanceOf(ApiError);
    } finally {
      vi.useRealTimers();
    }
  });

  it('Wave 2b: paths.leaderboard supports limit and v4 project reads negotiate ETag/304', async () => {
    expect(paths.leaderboard(undefined, undefined, 10)).toBe('/api/leaderboard?limit=10');
    expect(paths.leaderboard('historical', 'alice', 5)).toBe('/api/leaderboard?scope=historical&member=alice&limit=5');

    const etagSeen: Array<string | null> = [];
    const fetchMock = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      etagSeen.push(headers['If-None-Match'] ?? null);
      if (headers['If-None-Match'] === 'W/"proj-v1"') {
        return Promise.resolve(new Response(null, { status: 304, headers: { ETag: 'W/"proj-v1"' } }));
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({
            items: [{ project_id: 'p1', title: 'Demo', owner_id: 'ada', visibility: 'public' }],
            next_after: null,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json', ETag: 'W/"proj-v1"' } },
        ),
      );
    });
    vi.stubGlobal('fetch', fetchMock);
    const api = new ApiClient(() => '', undefined, () => '');
    const ac = new AbortController();

    const first = await readProjectList(api, ac.signal);
    const second = await readProjectList(api, ac.signal);
    expect(first.items).toHaveLength(1);
    expect(second.items[0].project_id).toBe('p1');
    expect(etagSeen).toEqual([null, 'W/"proj-v1"']);
  });
});
