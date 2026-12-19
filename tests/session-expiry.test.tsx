import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { tokenStorageKey } from '../src/api/config';
import { ConfirmProvider, ToastProvider } from '../src/components/ui';
import { SessionProvider, useSession, writeStoredToken } from '../src/core/session';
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
          githubBound: s.bootstrap.github_bound,
        })}
      </pre>
      <button type="button" onClick={() => s.setToken('token-b')}>
        switch-account
      </button>
      <button
        type="button"
        onClick={() => {
          void s.client.get('/api/protected').catch(() => undefined);
        }}
      >
        probe-protected
      </button>
    </>
  );
}

function adminRoutes(expired: () => boolean, overview: unknown) {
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

  it('removes a stored member token when another protected endpoint returns 401', async () => {
    writeStoredToken('pm-live-token');
    mockHost({
      '/api/web/bootstrap': {
        body: { github_enabled: false, github_username: null, github_bound: false, installer_origin: null },
      },
      '/api/health': { body: { ok: true, role: 'prover', roles: ['prover'], member_id: 'ada' } },
      '/api/protected': { status: 401, body: { error: 'token revoked' } },
    });

    render(
      <SessionProvider>
        <Probe />
      </SessionProvider>,
    );

    await waitFor(() => expect(screen.getByTestId('probe').textContent).toContain('"connected":true'));
    fireEvent.click(screen.getByRole('button', { name: 'probe-protected' }));
    await waitFor(() => expect(localStorage.getItem(tokenStorageKey())).toBeNull());
    await waitFor(() => {
      const probe = screen.getByTestId('probe').textContent ?? '';
      expect(probe).toContain('"connected":false');
      expect(probe).toContain('"isAdmin":false');
    });
  });

  it('unmounts loaded admin content and shows the access gate after 401/403', async () => {
    let expired = false;
    const overview = {
      maintenance: { enabled: false, updated_at: 1 },
      config: { controls: [] },
      live: { runtime: { server_time: 1 } },
      github: { requests: [] },
    };
    const { calls } = mockHost(adminRoutes(() => expired, overview));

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
});
