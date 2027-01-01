import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POLL_INTERVAL_MS, tokenStorageKey } from '../src/api/config';
import { isAdminPath, isGithubAccountPath, isSessionProbePath } from '../src/api/endpoints';
import { ConfirmProvider, ToastProvider } from '../src/components/ui';
import { readStoredToken, SessionProvider, useSession, writeStoredToken } from '../src/core/session';
import { AdminPage } from '../src/pages/AdminPage';
import { mockHost } from './helpers';

function Probe() {
  const s = useSession();
  return (
    <>
      <pre data-testid="probe">
        {JSON.stringify({
          isAdmin: s.isAdmin,
          connected: s.connected,
          roles: s.roles,
          health: s.health?.role ?? null,
          memberId: s.memberId,
          token: s.token,
          authEpoch: s.authEpoch,
          bootstrapReady: s.bootstrapReady,
          githubBound: s.bootstrap.github_bound,
          githubUsername: s.bootstrap.github_username,
        })}
      </pre>
      <button type="button" onClick={() => s.setToken('token-b')}>
        switch-account
      </button>
      <button type="button" onClick={() => void s.refreshBootstrap()}>
        refresh-bootstrap
      </button>
      <button
        type="button"
        onClick={() => {
          void s.client.get('/api/protected').catch(() => undefined);
        }}
      >
        probe-protected
      </button>
      <button
        type="button"
        onClick={() => {
          void s.client.post('/api/admin/maintenance', { enabled: false }).catch(() => undefined);
        }}
      >
        probe-admin-post
      </button>
      <button
        type="button"
        onClick={() => {
          void s.client.post('/api/tasks/L-1/policy', { priority: 10 }).catch(() => undefined);
        }}
      >
        probe-resource-403
      </button>
    </>
  );
}

const SAMPLE_OVERVIEW = {
  maintenance: { enabled: false, updated_at: 1 },
  config: { controls: [] },
  live: { runtime: { server_time: 1 } },
  github: { requests: [] },
};

function renderAdminWithProbe() {
  return render(
    <MemoryRouter initialEntries={['/admin']}>
      <SessionProvider>
        <ToastProvider>
          <ConfirmProvider>
            <Probe />
            <Routes>
              <Route path="/admin" element={<AdminPage />} />
            </Routes>
          </ConfirmProvider>
        </ToastProvider>
      </SessionProvider>
    </MemoryRouter>,
  );
}

function adminRoutes(expired: () => boolean, overview: unknown = SAMPLE_OVERVIEW) {
  return {
    'GET /api/web/bootstrap': {
      body: {
        github_enabled: true,
        github_username: 'ada-lovelace',
        github_bound: true,
        installer_origin: null,
      },
    },
    '/api/health': () =>
      expired()
        ? { status: 401, body: { error: 'session expired' } }
        : {
            body: {
              ok: true,
              role: 'admin',
              roles: ['admin', 'planner'],
              member_id: 'ada',
            },
          },
    '/api/admin/overview': () =>
      expired()
        ? { status: 403, body: { error: 'admin required' } }
        : { body: overview },
  };
}

async function triggerVisibilityReload() {
  await act(async () => {
    document.dispatchEvent(new Event('visibilitychange'));
    await new Promise((resolve) => setTimeout(resolve, 25));
  });
}

beforeEach(() => {
  localStorage.clear();
  delete window.__PROOFMESH_CONFIG__;
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe('session expiry clears credentials and loaded admin state', () => {
  it('drops the admin identity after /api/health returns 401 while keeping the session for guidance', async () => {
    let expired = false;
    const { calls } = mockHost({
      '/api/web/bootstrap': {
        body: {
          github_enabled: true,
          github_username: 'admin',
          github_bound: true,
          installer_origin: null,
        },
      },
      '/api/health': () =>
        expired
          ? { status: 401, body: { error: 'bearer token required' } }
          : { body: { ok: true, role: 'admin', roles: ['admin', 'planner'], member_id: 'ada' } },
    });

    render(
      <SessionProvider>
        <Probe />
      </SessionProvider>,
    );

    await waitFor(() => expect(screen.getByTestId('probe').textContent).toContain('"isAdmin":true'));
    expect(calls.filter((call) => call.path === '/api/health')).toHaveLength(1);

    expired = true;
    await triggerVisibilityReload();
    await waitFor(() =>
      expect(calls.filter((call) => call.path === '/api/health').length).toBeGreaterThanOrEqual(2),
    );
    await waitFor(() => {
      const probe = screen.getByTestId('probe').textContent ?? '';
      expect(probe).toContain('"isAdmin":false');
      expect(probe).toContain('"health":null');
      expect(probe).toContain('"memberId":null');
      expect(probe).toContain('"roles":[]');
      expect(probe).toContain('"connected":true');
      expect(probe).toContain('"githubBound":true');
    });
  });

  it('wipes a stored member token and clears admin data when an authenticated endpoint returns 401', async () => {
    writeStoredToken('pm-live-token');
    let revoked = false;
    mockHost({
      '/api/web/bootstrap': {
        body: { github_enabled: false, github_username: null, github_bound: false, installer_origin: null },
      },
      '/api/health': { body: { ok: true, role: 'admin', roles: ['admin', 'planner'], member_id: 'ada' } },
      '/api/admin/overview': () =>
        revoked ? { status: 401, body: { error: 'token revoked' } } : { body: SAMPLE_OVERVIEW },
    });

    renderAdminWithProbe();

    expect(await screen.findByRole('tab', { name: '总览与运维' })).toBeInTheDocument();
    // The tab strip appears before the first protected overview completes.
    // Exercise a real second read with different credentials on the Host.
    await screen.findByText(/总览读取于/);
    await waitFor(() => expect(screen.getByRole('button', { name: '刷新' })).toBeEnabled());
    revoked = true;
    fireEvent.click(screen.getByRole('button', { name: '刷新' }));

    await waitFor(() => expect(localStorage.getItem(tokenStorageKey())).toBeNull());
    await waitFor(() => {
      expect(screen.getByText('请使用管理员身份登录')).toBeInTheDocument();
    });
    expect(screen.queryByRole('tab', { name: '总览与运维' })).toBeNull();
    const probe = screen.getByTestId('probe').textContent ?? '';
    expect(probe).toContain('"connected":false');
    expect(probe).toContain('"isAdmin":false');
    expect(probe).toContain('"token":""');
  });

  it('keeps previousBootstrap in sync after a 401 resets GitHub state so re-signing bumps authEpoch', async () => {
    let signedIn = true;
    mockHost({
      '/api/web/bootstrap': () => ({
        body: {
          github_enabled: true,
          github_username: signedIn ? 'ada-lovelace' : null,
          github_bound: signedIn,
          installer_origin: null,
        },
      }),
      '/api/health': { body: { ok: true, role: 'prover', roles: ['prover'], member_id: 'ada' } },
      '/api/protected': { status: 401, body: { error: 'session expired' } },
    });

    render(
      <SessionProvider>
        <Probe />
      </SessionProvider>,
    );

    await waitFor(() => expect(screen.getByTestId('probe').textContent).toContain('"githubBound":true'));
    const epochBefore = JSON.parse(screen.getByTestId('probe').textContent ?? '{}').authEpoch as number;

    fireEvent.click(screen.getByRole('button', { name: 'probe-protected' }));
    await waitFor(() => {
      const state = JSON.parse(screen.getByTestId('probe').textContent ?? '{}');
      expect(state.connected).toBe(false);
      expect(state.githubBound).toBe(false);
      expect(state.githubUsername).toBeNull();
      expect(state.authEpoch).toBe(epochBefore + 1);
    });

    signedIn = true;
    fireEvent.click(screen.getByRole('button', { name: 'refresh-bootstrap' }));
    await waitFor(() => {
      const state = JSON.parse(screen.getByTestId('probe').textContent ?? '{}');
      expect(state.githubBound).toBe(true);
      expect(state.githubUsername).toBe('ada-lovelace');
      expect(state.authEpoch).toBe(epochBefore + 2);
    });
  });

  it('demotes admin access and refreshes health on /api/admin/* 403 WITHOUT wiping a valid member token', async () => {
    writeStoredToken('pm-member-token');
    let demoted = false;
    const { calls } = mockHost({
      '/api/web/bootstrap': {
        body: { github_enabled: false, github_username: null, github_bound: false, installer_origin: null },
      },
      '/api/health': () =>
        demoted
          ? { body: { ok: true, role: 'prover', roles: ['prover'], member_id: 'ada' } }
          : { body: { ok: true, role: 'admin', roles: ['admin', 'planner'], member_id: 'ada' } },
      '/api/admin/overview': () =>
        demoted ? { status: 403, body: { error: 'admin required' } } : { body: SAMPLE_OVERVIEW },
    });

    renderAdminWithProbe();

    expect(await screen.findByRole('tab', { name: '总览与运维' })).toBeInTheDocument();
    const healthCallsBefore = calls.filter((call) => call.path === '/api/health').length;

    await screen.findByText(/总览读取于/);
    await waitFor(() => expect(screen.getByRole('button', { name: '刷新' })).toBeEnabled());
    demoted = true;
    fireEvent.click(screen.getByRole('button', { name: '刷新' }));

    await waitFor(() => expect(screen.getByText('403 · 权限不足')).toBeInTheDocument());
    expect(screen.getByText('当前账号没有管理员权限')).toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: '总览与运维' })).toBeNull();
    expect(calls.filter((call) => call.path === '/api/health').length).toBeGreaterThan(healthCallsBefore);

    expect(readStoredToken()).toBe('pm-member-token');
    const state = JSON.parse(screen.getByTestId('probe').textContent ?? '{}');
    expect(state.connected).toBe(true);
    expect(state.token).toBe('pm-member-token');
    expect(state.isAdmin).toBe(false);
    expect(state.memberId).toBe('ada');
    expect(state.roles).toEqual(['prover']);
  });

  it('demotes admin access on POST /api/admin/* 403 WITHOUT logging out a bound GitHub session', async () => {
    let demoted = false;
    const { calls } = mockHost({
      '/api/web/bootstrap': {
        body: {
          github_enabled: true,
          github_username: 'ada-lovelace',
          github_bound: true,
          installer_origin: null,
        },
      },
      '/api/health': () =>
        demoted
          ? { body: { ok: true, role: 'prover', roles: ['prover'], member_id: 'ada' } }
          : { body: { ok: true, role: 'admin', roles: ['admin', 'planner'], member_id: 'ada' } },
      '/api/admin/overview': { body: SAMPLE_OVERVIEW },
      'POST /api/admin/maintenance': { status: 403, body: { error: 'admin role revoked' } },
    });

    renderAdminWithProbe();
    expect(await screen.findByRole('tab', { name: '总览与运维' })).toBeInTheDocument();
    const healthCallsBefore = calls.filter((call) => call.path === '/api/health').length;

    demoted = true;
    fireEvent.click(screen.getByRole('button', { name: 'probe-admin-post' }));

    await waitFor(() => expect(screen.getByText('403 · 权限不足')).toBeInTheDocument());
    expect(screen.queryByRole('tab', { name: '总览与运维' })).toBeNull();
    expect(calls.filter((call) => call.path === '/api/health').length).toBeGreaterThan(healthCallsBefore);

    const state = JSON.parse(screen.getByTestId('probe').textContent ?? '{}');
    expect(state.connected).toBe(true);
    expect(state.githubBound).toBe(true);
    expect(state.githubUsername).toBe('ada-lovelace');
    expect(state.isAdmin).toBe(false);
    expect(state.roles).toEqual(['prover']);
  });

  it('keeps an authenticated member session intact on ordinary non-admin 403 responses', async () => {
    writeStoredToken('pm-prover-token');
    mockHost({
      '/api/web/bootstrap': {
        body: { github_enabled: false, github_username: null, github_bound: false, installer_origin: null },
      },
      '/api/health': { body: { ok: true, role: 'prover', roles: ['prover'], member_id: 'ada' } },
      'POST /api/tasks/L-1/policy': { status: 403, body: { error: 'planner role required' } },
    });

    render(
      <SessionProvider>
        <Probe />
      </SessionProvider>,
    );

    await waitFor(() => expect(screen.getByTestId('probe').textContent).toContain('"memberId":"ada"'));
    fireEvent.click(screen.getByRole('button', { name: 'probe-resource-403' }));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 25));
    });
    expect(readStoredToken()).toBe('pm-prover-token');
    const state = JSON.parse(screen.getByTestId('probe').textContent ?? '{}');
    expect(state.connected).toBe(true);
    expect(state.memberId).toBe('ada');
  });

  it('does NOT wipe a stored member token when /api/web/bootstrap or /auth/github/session returns 401 on a headless Host', async () => {
    writeStoredToken('pm-headless-token');
    let githubSessionAuthHeader: string | null = 'UNSET';
    const { calls } = mockHost({
      '/api/web/bootstrap': { status: 401, body: { error: 'bootstrap disabled' } },
      '/api/runtime': { body: { github_login: true, client_artifacts_hosted: false, version: '3.3.0' } },
      '/auth/github/session': (init) => {
        githubSessionAuthHeader = new Headers(init?.headers).get('Authorization');
        return { status: 401, body: { error: 'github cookie required' } };
      },
      '/api/health': { body: { ok: true, role: 'admin', roles: ['admin'], member_id: 'ada' } },
    });

    render(
      <SessionProvider>
        <Probe />
      </SessionProvider>,
    );

    await waitFor(() => {
      const state = JSON.parse(screen.getByTestId('probe').textContent ?? '{}');
      expect(state.bootstrapReady).toBe(true);
      expect(state.connected).toBe(true);
      expect(state.isAdmin).toBe(true);
      expect(state.memberId).toBe('ada');
      expect(state.token).toBe('pm-headless-token');
    });
    expect(readStoredToken()).toBe('pm-headless-token');
    expect(calls.map((c) => c.path)).toContain('/api/web/bootstrap');
    expect(calls.map((c) => c.path)).toContain('/api/runtime');
    expect(calls.map((c) => c.path)).toContain('/auth/github/session');
    expect(githubSessionAuthHeader).toBeNull();
  });

  it('unmounts loaded admin content and shows the access gate after 401/403', async () => {
    let expired = false;
    const { calls } = mockHost(adminRoutes(() => expired));

    render(
      <MemoryRouter initialEntries={['/admin']}>
        <SessionProvider>
          <ToastProvider>
            <ConfirmProvider>
              <Routes>
                <Route path="/admin" element={<AdminPage />} />
              </Routes>
            </ConfirmProvider>
          </ToastProvider>
        </SessionProvider>
      </MemoryRouter>,
    );

    expect(await screen.findByRole('tab', { name: '总览与运维' })).toBeInTheDocument();
    await waitFor(() =>
      expect(calls.filter((call) => call.path === '/api/admin/overview').length).toBeGreaterThanOrEqual(1),
    );

    expired = true;
    await triggerVisibilityReload();
    await waitFor(() =>
      expect(screen.getByText('请使用管理员身份登录')).toBeInTheDocument(),
    );
    expect(screen.queryByRole('tab', { name: '总览与运维' })).toBeNull();
    expect(screen.queryByRole('tab', { name: '成员令牌' })).toBeNull();
  });

  it('ignores an old 401 after health confirms a different member under the same GitHub bootstrap', async () => {
    window.__PROOFMESH_CONFIG__ = { bootstrap: {
      github_enabled: true, github_username: 'lin', github_bound: true, installer_origin: null,
    } };
    let member = 'lin';
    let release!: (response: Response) => void;
    const delayed = new Promise<Response>((resolve) => { release = resolve; });
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const path = new URL(String(input), 'http://localhost').pathname;
      if (path === '/api/protected') return delayed;
      if (path === '/api/health') return Response.json({ ok: true, role: 'planner', member_id: member });
      return Response.json({}, { status: 404 });
    }));
    render(<SessionProvider><Probe /></SessionProvider>);
    const probe = () => JSON.parse(screen.getByTestId('probe').textContent!);
    await waitFor(() => expect(probe().memberId).toBe('lin'));
    const previousEpoch = probe().authEpoch;
    fireEvent.click(screen.getByRole('button', { name: 'probe-protected' }));
    member = 'mei';
    act(() => { document.dispatchEvent(new Event('visibilitychange')); });
    await waitFor(() => expect(probe().memberId).toBe('mei'));
    await act(async () => { release(Response.json({ error: 'expired' }, { status: 401 })); });
    expect(probe()).toMatchObject({ connected: true, memberId: 'mei', githubBound: true, authEpoch: previousEpoch + 1 });
  });

  it('keeps the newly signed-in account when an older delayed protected 401 arrives', async () => {
    writeStoredToken('token-a');
    let resolveOldProtected!: (response: Response) => void;
    const oldProtected = new Promise<Response>((resolve) => {
      resolveOldProtected = resolve;
    });
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json' },
      });
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input), 'http://localhost').pathname;
      const headers = (init?.headers ?? {}) as Record<string, string>;
      const auth = headers.Authorization ?? '';
      if (path === '/api/web/bootstrap') {
        return json({
          github_enabled: false,
          github_username: null,
          github_bound: false,
          installer_origin: null,
        });
      }
      if (path === '/api/health') {
        if (auth === 'Bearer token-a') {
          return json({ ok: true, role: 'prover', roles: ['prover'], member_id: 'ada' });
        }
        if (auth === 'Bearer token-b') {
          return json({ ok: true, role: 'admin', roles: ['admin', 'planner'], member_id: 'bob' });
        }
      }
      if (path === '/api/protected' && auth === 'Bearer token-a') return oldProtected;
      return json({ error: 'not found' }, 404);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <SessionProvider>
        <Probe />
      </SessionProvider>,
    );
    await waitFor(() => expect(screen.getByTestId('probe').textContent).toContain('"connected":true'));
    fireEvent.click(screen.getByRole('button', { name: 'probe-protected' }));
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(
          ([url, init]) =>
            String(url).endsWith('/api/protected') &&
            ((init?.headers ?? {}) as Record<string, string>).Authorization === 'Bearer token-a',
        ),
      ).toBe(true),
    );

    fireEvent.click(screen.getByRole('button', { name: 'switch-account' }));
    await waitFor(() => {
      const probe = screen.getByTestId('probe').textContent ?? '';
      expect(probe).toContain('"isAdmin":true');
      expect(probe).toContain('"memberId":"bob"');
      expect(probe).toContain('"token":"token-b"');
    });

    await act(async () => {
      resolveOldProtected(json({ error: 'old session expired' }, 401));
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    const probe = screen.getByTestId('probe').textContent ?? '';
    expect(probe).toContain('"isAdmin":true');
    expect(probe).toContain('"connected":true');
    expect(probe).toContain('"memberId":"bob"');
    expect(probe).toContain('"token":"token-b"');
    expect(localStorage.getItem(tokenStorageKey())).not.toBeNull();
  });

  it('exits the AdminPage checkingAccess skeleton immediately on healthError without waiting 1200ms', async () => {
    vi.useFakeTimers();
    writeStoredToken('pm-expired-token');
    window.__PROOFMESH_CONFIG__ = {
      bootstrap: { github_enabled: false, github_username: null, github_bound: false, installer_origin: null },
    };
    mockHost({
      '/api/health': { status: 401, body: { error: 'token expired' } },
    });

    await act(async () => {
      render(
        <MemoryRouter initialEntries={['/admin']}>
          <SessionProvider>
            <ToastProvider>
              <ConfirmProvider>
                <Routes>
                  <Route path="/admin" element={<AdminPage />} />
                </Routes>
              </ConfirmProvider>
            </ToastProvider>
          </SessionProvider>
        </MemoryRouter>,
      );
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    // Zero timer advancement: skeleton must already be gone (no 1200ms wait).
    expect(screen.queryByText('正在核验管理员权限…')).toBeNull();
    expect(screen.getByText('请使用管理员身份登录')).toBeInTheDocument();
  });

  it('cools down transient admin 403s without permanently latching so a later real demotion still clears admin UI', async () => {
    let now = 1_700_000_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    writeStoredToken('pm-member-token');

    let demoted = false;
    const { calls } = mockHost({
      '/api/web/bootstrap': {
        body: { github_enabled: false, github_username: null, github_bound: false, installer_origin: null },
      },
      '/api/health': () =>
        demoted
          ? { body: { ok: true, role: 'prover', roles: ['prover'], member_id: 'ada' } }
          : { body: { ok: true, role: 'admin', roles: ['admin', 'planner'], member_id: 'ada' } },
      '/api/admin/overview': { body: SAMPLE_OVERVIEW },
      'POST /api/admin/maintenance': { status: 403, body: { error: 'admin check failed' } },
    });

    renderAdminWithProbe();
    expect(await screen.findByRole('tab', { name: '总览与运维' })).toBeInTheDocument();
    const initialHealthCount = calls.filter((c) => c.path === '/api/health').length;

    // 1. Transient 403 while /api/health still reports admin -> reloads health once and enters cooldown.
    fireEvent.click(screen.getByRole('button', { name: 'probe-admin-post' }));
    await waitFor(() =>
      expect(calls.filter((c) => c.path === '/api/health').length).toBe(initialHealthCount + 1),
    );
    expect(await screen.findByRole('tab', { name: '总览与运维' })).toBeInTheDocument();

    // 2. Immediate repeat 403 inside the cooldown window must not trigger a tight reload loop.
    fireEvent.click(screen.getByRole('button', { name: 'probe-admin-post' }));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 25));
    });
    expect(calls.filter((c) => c.path === '/api/health').length).toBe(initialHealthCount + 1);

    // 3. After cooldown expires, a real demotion 403 must still drop admin UI and reload health.
    now += POLL_INTERVAL_MS + 1;
    demoted = true;
    fireEvent.click(screen.getByRole('button', { name: 'probe-admin-post' }));

    await waitFor(() => expect(screen.getByText('403 · 权限不足')).toBeInTheDocument());
    expect(screen.queryByRole('tab', { name: '总览与运维' })).toBeNull();
    expect(calls.filter((c) => c.path === '/api/health').length).toBe(initialHealthCount + 2);
    expect(readStoredToken()).toBe('pm-member-token');
    const state = JSON.parse(screen.getByTestId('probe').textContent ?? '{}');
    expect(state.connected).toBe(true);
    expect(state.isAdmin).toBe(false);
    expect(state.roles).toEqual(['prover']);
  });

  it('does not resurrect github_bound/github_username when a 401 races an in-flight refreshBootstrap()', async () => {
    let bootstrapCount = 0;
    let resolvePendingBootstrap!: (response: Response) => void;
    const pendingBootstrap = new Promise<Response>((resolve) => {
      resolvePendingBootstrap = resolve;
    });
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json' },
      });

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const path = new URL(String(input), 'http://localhost').pathname;
        if (path === '/api/web/bootstrap') {
          bootstrapCount += 1;
          if (bootstrapCount === 1) {
            return json({
              github_enabled: true,
              github_username: 'ada-lovelace',
              github_bound: true,
              installer_origin: null,
            });
          }
          return pendingBootstrap;
        }
        if (path === '/api/health') {
          return json({ ok: true, role: 'admin', roles: ['admin'], member_id: 'ada' });
        }
        if (path === '/api/protected') {
          return json({ error: 'session expired' }, 401);
        }
        return json({ error: 'not found' }, 404);
      }),
    );

    render(
      <SessionProvider>
        <Probe />
      </SessionProvider>,
    );

    await waitFor(() => expect(screen.getByTestId('probe').textContent).toContain('"githubBound":true'));

    // Start refreshBootstrap() while still signed in.
    fireEvent.click(screen.getByRole('button', { name: 'refresh-bootstrap' }));
    await waitFor(() => expect(bootstrapCount).toBe(2));

    // A 401 invalidates the session before refreshBootstrap() resolves.
    fireEvent.click(screen.getByRole('button', { name: 'probe-protected' }));
    await waitFor(() => {
      const state = JSON.parse(screen.getByTestId('probe').textContent ?? '{}');
      expect(state.connected).toBe(false);
      expect(state.githubBound).toBe(false);
      expect(state.githubUsername).toBeNull();
    });

    // Late pre-401 bootstrap response resolves with stale bound session -> must be ignored.
    await act(async () => {
      resolvePendingBootstrap(
        json({
          github_enabled: true,
          github_username: 'ada-lovelace',
          github_bound: true,
          installer_origin: null,
        }),
      );
      await new Promise((resolve) => setTimeout(resolve, 25));
    });

    const state = JSON.parse(screen.getByTestId('probe').textContent ?? '{}');
    expect(state.connected).toBe(false);
    expect(state.githubBound).toBe(false);
    expect(state.githubUsername).toBeNull();
    expect(state.isAdmin).toBe(false);
  });

  it('keeps bootstrapReady=true and strips stale GitHub identity when a 401 races initial loadBootstrap(true)', async () => {
    writeStoredToken('pm-expired-token');
    let resolveInitialBootstrap!: (response: Response) => void;
    const initialBootstrap = new Promise<Response>((resolve) => {
      resolveInitialBootstrap = resolve;
    });
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json' },
      });

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const path = new URL(String(input), 'http://localhost').pathname;
        if (path === '/api/web/bootstrap') return initialBootstrap;
        if (path === '/api/health') {
          return json({ ok: true, role: 'prover', roles: ['prover'], member_id: 'ada' });
        }
        if (path === '/api/protected') {
          return json({ error: 'token expired' }, 401);
        }
        return json({ error: 'not found' }, 404);
      }),
    );

    render(
      <SessionProvider>
        <Probe />
      </SessionProvider>,
    );

    // Trigger 401 while initial loadBootstrap(true) is still pending.
    fireEvent.click(screen.getByRole('button', { name: 'probe-protected' }));
    await waitFor(() => expect(readStoredToken()).toBe(''));

    // Now initial bootstrap settles with stale bound GitHub session.
    await act(async () => {
      resolveInitialBootstrap(
        json({
          github_enabled: true,
          github_username: 'ada-lovelace',
          github_bound: true,
          installer_origin: null,
        }),
      );
      await new Promise((resolve) => setTimeout(resolve, 25));
    });

    const state = JSON.parse(screen.getByTestId('probe').textContent ?? '{}');
    expect(state.bootstrapReady).toBe(true);
    expect(state.connected).toBe(false);
    expect(state.githubBound).toBe(false);
    expect(state.githubUsername).toBeNull();
  });

  it('prevents a pre-403 in-flight /api/health response from clearing healthInvalidated', async () => {
    writeStoredToken('pm-member-token');
    let healthCalls = 0;
    let resolvePre403Health!: (response: Response) => void;
    const pre403Health = new Promise<Response>((resolve) => {
      resolvePre403Health = resolve;
    });
    let resolvePost403Health!: (response: Response) => void;
    const post403Health = new Promise<Response>((resolve) => {
      resolvePost403Health = resolve;
    });
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json' },
      });

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const path = new URL(String(input), 'http://localhost').pathname;
        if (path === '/api/web/bootstrap') {
          return json({ github_enabled: false, github_username: null, github_bound: false, installer_origin: null });
        }
        if (path === '/api/health') {
          healthCalls += 1;
          if (healthCalls === 1) {
            return json({ ok: true, role: 'admin', roles: ['admin'], member_id: 'ada' });
          }
          if (healthCalls === 2) return pre403Health;
          return post403Health;
        }
        if (path === '/api/admin/maintenance') {
          return json({ error: 'admin required' }, 403);
        }
        return json({ error: 'not found' }, 404);
      }),
    );

    render(
      <SessionProvider>
        <Probe />
      </SessionProvider>,
    );

    await waitFor(() => expect(screen.getByTestId('probe').textContent).toContain('"isAdmin":true'));

    // Trigger an in-flight /api/health refresh before the admin 403 arrives.
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await waitFor(() => expect(healthCalls).toBe(2));

    // Admin 403 arrives -> invalidates health and starts post-403 health fetch (#3).
    fireEvent.click(screen.getByRole('button', { name: 'probe-admin-post' }));
    await waitFor(() => expect(healthCalls).toBe(3));
    expect(JSON.parse(screen.getByTestId('probe').textContent ?? '{}').isAdmin).toBe(false);

    // Pre-403 /api/health (#2) settles late with stale admin roles -> must NOT restore isAdmin.
    await act(async () => {
      resolvePre403Health(json({ ok: true, role: 'admin', roles: ['admin'], member_id: 'ada' }));
      await new Promise((resolve) => setTimeout(resolve, 25));
    });
    expect(JSON.parse(screen.getByTestId('probe').textContent ?? '{}').isAdmin).toBe(false);
    expect(JSON.parse(screen.getByTestId('probe').textContent ?? '{}').health).toBeNull();

    // Post-403 /api/health (#3) confirms prover role.
    await act(async () => {
      resolvePost403Health(json({ ok: true, role: 'prover', roles: ['prover'], member_id: 'ada' }));
      await new Promise((resolve) => setTimeout(resolve, 25));
    });
    const finalState = JSON.parse(screen.getByTestId('probe').textContent ?? '{}');
    expect(finalState.isAdmin).toBe(false);
    expect(finalState.roles).toEqual(['prover']);
    expect(finalState.memberId).toBe('ada');
    expect(readStoredToken()).toBe('pm-member-token');
  });

  it('matches query-string admin and session-probe paths accurately', async () => {
    expect(isAdminPath('/api/admin/members?limit=20')).toBe(true);
    expect(isAdminPath('/api/admin?tab=overview')).toBe(true);
    expect(isAdminPath('/api/admin/overview#top')).toBe(true);
    expect(isAdminPath('/api/administrator')).toBe(false);
    expect(isAdminPath('/api/tasks?admin=1')).toBe(false);

    expect(isSessionProbePath('/api/web/bootstrap?v=1')).toBe(true);
    expect(isSessionProbePath('/api/runtime')).toBe(true);
    expect(isSessionProbePath('/auth/github/session?next=%2Fadmin')).toBe(true);
    expect(isSessionProbePath('/api/health?probe=1')).toBe(true);
    expect(isSessionProbePath('/api/admin/members?limit=20')).toBe(false);
    expect(isGithubAccountPath('/auth/github/account')).toBe(true);
    expect(isGithubAccountPath('/auth/github/session')).toBe(false);

    writeStoredToken('pm-query-token');
    let demoted = false;
    const { calls } = mockHost({
      '/api/web/bootstrap': {
        body: { github_enabled: false, github_username: null, github_bound: false, installer_origin: null },
      },
      '/api/web/bootstrap?v=1': { status: 401, body: { error: 'bootstrap disabled' } },
      '/api/health': () =>
        demoted
          ? { body: { ok: true, role: 'prover', roles: ['prover'], member_id: 'ada' } }
          : { body: { ok: true, role: 'admin', roles: ['admin'], member_id: 'ada' } },
      '/api/admin/members?limit=20': { status: 403, body: { error: 'admin required' } },
    });

    function QueryProbe() {
      const s = useSession();
      return (
        <>
          <pre data-testid="qprobe">
            {JSON.stringify({ isAdmin: s.isAdmin, connected: s.connected, roles: s.roles, token: s.token })}
          </pre>
          <button type="button" onClick={() => void s.client.get('/api/web/bootstrap?v=1').catch(() => undefined)}>
            bootstrap-query
          </button>
          <button
            type="button"
            onClick={() => void s.client.get('/api/admin/members?limit=20').catch(() => undefined)}
          >
            admin-query
          </button>
        </>
      );
    }

    render(
      <SessionProvider>
        <QueryProbe />
      </SessionProvider>,
    );

    await waitFor(() => expect(screen.getByTestId('qprobe').textContent).toContain('"isAdmin":true'));

    // 401 on /api/web/bootstrap?v=1 must NOT wipe the stored token.
    fireEvent.click(screen.getByRole('button', { name: 'bootstrap-query' }));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 25));
    });
    expect(readStoredToken()).toBe('pm-query-token');
    expect(JSON.parse(screen.getByTestId('qprobe').textContent ?? '{}').isAdmin).toBe(true);

    // 403 on /api/admin/members?limit=20 must trigger health refresh and demote admin without wiping token.
    const healthCountBefore = calls.filter((c) => c.path === '/api/health').length;
    demoted = true;
    fireEvent.click(screen.getByRole('button', { name: 'admin-query' }));
    await waitFor(() =>
      expect(calls.filter((c) => c.path === '/api/health').length).toBeGreaterThan(healthCountBefore),
    );
    await waitFor(() => {
      const state = JSON.parse(screen.getByTestId('qprobe').textContent ?? '{}');
      expect(state.isAdmin).toBe(false);
      expect(state.connected).toBe(true);
      expect(state.roles).toEqual(['prover']);
      expect(state.token).toBe('pm-query-token');
    });
    expect(readStoredToken()).toBe('pm-query-token');
  });
});
