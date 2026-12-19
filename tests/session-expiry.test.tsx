import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { tokenStorageKey } from '../src/api/config';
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
          void s.client.post('/api/admin/reload', {}).catch(() => undefined);
        }}
      >
        probe-admin-post
      </button>
      <button
        type="button"
        onClick={() => {
          void s.client.get('/api/tasks/L-1/merged').catch(() => undefined);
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
      'POST /api/admin/reload': { status: 403, body: { error: 'admin role revoked' } },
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
      '/api/tasks/L-1/merged': { status: 403, body: { error: 'planner role required' } },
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
    expect(screen.queryByRole('tab', { name: '邀请与令牌' })).toBeNull();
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
});
