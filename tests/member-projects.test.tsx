import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import App from '../src/App';
import { readStoredToken, SessionProvider, writeStoredToken } from '../src/core/session';
import { ProjectsPage } from '../src/pages/ProjectsPage';
import { mockHost } from './helpers';

const snapshot = (name: string, bound: boolean) => ({
  github_enabled: true,
  github_username: name,
  github_bound: bound,
  installer_origin: null,
});
const health = (member_id: string) => ({ ok: true, role: 'prover', roles: ['prover'], member_id });

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  delete window.__PROOFMESH_CONFIG__;
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete window.__PROOFMESH_CONFIG__;
});

describe('contract checks', () => {
  it('renders the single-page Host response without inferring legacy permissions', async () => {
    window.__PROOFMESH_CONFIG__ = { bootstrap: snapshot('tester', true) };
    const { calls } = mockHost({
      '/api/health': { body: health('tester') },
      '/api/v4/projects': {
        body: { items: [{ owner_id: 'Plan', project_id: 'sample', title: 'Synthetic', visibility: 'public' }], next_after: null },
      },
    });
    render(
      <MemoryRouter>
        <SessionProvider>
          <ProjectsPage />
        </SessionProvider>
      </MemoryRouter>,
    );
    expect(await screen.findByRole('link', { name: 'Synthetic' })).toHaveAttribute(
      'href',
      '/projects/sample',
    );
    expect(screen.queryByText('下一页')).toBeNull();
    expect(calls.some(({ path }) => path.startsWith('/api/research/'))).toBe(false);
  });

  it('reads member projects, pages and inspects one without calling closeout', async () => {
    window.__PROOFMESH_CONFIG__ = { bootstrap: snapshot('tester', true) };
    const first = { project_id: 'sample', owner_id: 'Plan', title: 'Synthetic', visibility: 'public' };
    const second = { ...first, project_id: 'z', title: 'Second', visibility: 'private' };
    const { calls } = mockHost({
      '/api/health': { body: health('tester') },
      '/api/site-notices': { body: { notices: [] } },
      '/api/v4/projects': { body: { items: [first], next_after: 'sample' } },
      '/api/v4/projects?after=sample': { body: { items: [second], next_after: null } },
      '/api/v4/projects/sample': {
        body: { ...first, benches: [{ bench_id: 'demo', manifest_version: '1', enabled: true }] },
      },
      '/api/v4/projects/sample/work': { body: { items: [], next_after: null } },
      '/api/v4/projects/sample/deliveries': { body: { items: [], next_after: null } },
      '/api/v4/projects/sample/work?claimable=true&limit=4': { body: { items: [], next_after: null } },
      '/api/v4/projects/sample/deliveries?pending=true&limit=4': { body: { items: [], next_after: null } },
    });
    window.history.pushState({}, '', '/projects');
    render(<App />);
    await screen.findByText('Synthetic', {}, { timeout: 5000 });
    fireEvent.click(screen.getByText('下一页'));
    await screen.findByText('Second');
    fireEvent.click(screen.getByText('上一页'));
    fireEvent.click(await screen.findByText('Synthetic'));
    expect(await screen.findByText(/demo · 1 · 已启用/)).toBeInTheDocument();
    expect(await screen.findByText('暂无可认领工作')).toBeVisible();
    expect(screen.getByText('暂无待复核交付')).toBeVisible();
    expect(calls.some(({ path }) => path.startsWith('/api/research/'))).toBe(false);
  }, 12000);

  it('distinguishes an invalid response from an empty project page', async () => {
    window.__PROOFMESH_CONFIG__ = { bootstrap: snapshot('tester', true) };
    mockHost({
      '/api/health': { body: health('tester') },
      '/api/v4/projects': { body: { projects: [] } },
    });
    render(
      <MemoryRouter>
        <SessionProvider>
          <ProjectsPage />
        </SessionProvider>
      </MemoryRouter>,
    );
    expect(await screen.findByRole('alert')).toHaveTextContent('项目响应格式');
    expect(screen.queryByText('当前没有可见的研究项目')).toBeNull();
  });

  it('keeps the retry button visible while a catalogue retry is in flight', async () => {
    window.__PROOFMESH_CONFIG__ = { bootstrap: snapshot('tester', true) };
    let catalogueCalls = 0;
    const { fetchMock } = mockHost({
      '/api/health': { body: health('tester') },
      '/api/site-notices': { body: { notices: [] } },
    });
    const normal = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      if (!path.endsWith('/api/v4/projects')) return normal(input, init);
      catalogueCalls += 1;
      if (catalogueCalls <= 3) return Promise.resolve(Response.json({ error: 'temporarily unavailable' }, { status: 503 }));
      return new Promise<Response>((_, reject) =>
        init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))),
      );
    });
    render(
      <MemoryRouter>
        <SessionProvider>
          <ProjectsPage />
        </SessionProvider>
      </MemoryRouter>,
    );
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('项目服务暂不可用');
    const retry = screen.getByRole('button', { name: '重新读取' });
    expect(retry).toBeEnabled();
    fireEvent.click(retry);
    await waitFor(() => expect(catalogueCalls).toBeGreaterThanOrEqual(4));
    expect(screen.getByRole('button', { name: '重新读取' })).toBeDisabled();
    expect(screen.getByText('正在重试…')).toBeVisible();
    expect(screen.getByRole('alert')).toBeVisible();
  });

  it('preserves task list on detail to detail navigation', async () => {
    window.__PROOFMESH_CONFIG__ = { bootstrap: snapshot('tester', true) };
    const urls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const path = String(input);
        urls.push(path);
        if (path.endsWith('/api/health')) return Response.json(health('tester'));
        if (path.endsWith('/api/site-notices')) return Response.json({ notices: [] });
        if (path.endsWith('/api/tasks')) return Response.json([]);
        return Response.json({ error: 'missing_test_task' }, { status: 404 });
      }),
    );
    const count = () => urls.filter((p) => p.endsWith('/api/tasks')).length;
    window.history.pushState({}, '', '/workbench/one');
    render(<App />);
    await waitFor(() => expect(count()).toBeGreaterThan(0), { timeout: 10000 });
    await act(async () => {});
    const before = count();
    await act(async () => {
      window.history.pushState({}, '', '/workbench/two');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await waitFor(() => expect(document.title).toContain('two'));
    await act(async () => {});
    expect(count()).toBe(before);
  }, 15000);
  it('recovers the original title after a render retry', async () => {
    const { ErrorBoundary } = await import('../src/components/ErrorBoundary');
    vi.spyOn(console, 'error').mockImplementation(() => {});
    let fail = true;
    function SomePanel() {
      if (fail) throw new Error('synthetic');
      return <div>rendered</div>;
    }
    document.title = 'Original page';
    render(
      <ErrorBoundary errorTitle="Failed">
        <SomePanel />
      </ErrorBoundary>,
    );
    expect(document.title).toBe('Failed');
    fail = false;
    fireEvent.click(screen.getByRole('button', { name: '重试渲染' }));
    expect(screen.getByText('rendered')).toBeInTheDocument();
    expect(document.title).toBe('Original page');
  });

  it('waits for /api/health before requesting v4 projects for connected users and blocks verifier-only without 403', async () => {
    writeStoredToken('tok-verifier');
    let resolveHealth!: (response: Response) => void;
    const requested: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const url = new URL(String(input), 'http://localhost');
        requested.push(url.pathname);
        if (url.pathname === '/api/web/bootstrap') {
          return Promise.resolve(
            new Response(JSON.stringify({ github_enabled: false, tokenless_workbench: false }), {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            }),
          );
        }
        if (url.pathname === '/api/health') {
          return new Promise<Response>((resolve) => {
            resolveHealth = resolve;
          });
        }
        return Promise.resolve(
          new Response(JSON.stringify({ error: 'unexpected' }), {
            status: 403,
            headers: { 'Content-Type': 'application/json' },
          }),
        );
      }),
    );

    render(
      <MemoryRouter>
        <SessionProvider>
          <ProjectsPage />
        </SessionProvider>
      </MemoryRouter>,
    );

    expect(await screen.findByText('正在读取项目目录…')).toBeInTheDocument();
    expect(requested.some((path) => path.startsWith('/api/v4/projects'))).toBe(false);

    resolveHealth(
      new Response(JSON.stringify({ ok: true, role: 'verifier', roles: ['draft_verifier'], member_id: 'vera' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    expect(await screen.findByText(/验证节点|verifier/i)).toBeInTheDocument();
    expect(requested.some((path) => path.startsWith('/api/v4/projects'))).toBe(false);
  });

  it('renders HealthRecoveryCard when /api/health fails for a connected user and recovers on retry', async () => {
    window.__PROOFMESH_CONFIG__ = { bootstrap: snapshot('tester', true) };
    let healthAttempts = 0;
    const { calls } = mockHost({
      '/api/health': () => {
        healthAttempts += 1;
        return healthAttempts === 1
          ? { status: 503, body: { error: 'host unavailable' } }
          : { body: health('tester') };
      },
      '/api/v4/projects': {
        body: { items: [{ owner_id: 'Plan', project_id: 'sample', title: 'Synthetic', visibility: 'public' }], next_after: null },
      },
    });

    render(
      <MemoryRouter>
        <SessionProvider>
          <ProjectsPage />
        </SessionProvider>
      </MemoryRouter>,
    );

    expect(await screen.findByRole('heading', { name: '身份校验失败' })).toBeInTheDocument();
    expect(calls.some((call) => call.path.startsWith('/api/v4/projects'))).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: '重试校验' }));
    expect(await screen.findByRole('link', { name: 'Synthetic' })).toBeInTheDocument();
    expect(healthAttempts).toBe(2);
  });

  it('keeps an expired token intact behind HealthRecoveryCard until the user explicitly clears it', async () => {
    writeStoredToken('tok-expired');
    window.__PROOFMESH_CONFIG__ = {
      bootstrap: { github_enabled: false, github_username: null, github_bound: false, installer_origin: null },
    };
    const { calls } = mockHost({
      '/api/health': { status: 401, body: { error: 'invalid token' } },
      '/api/v4/projects': {
        body: { items: [{ owner_id: 'Plan', project_id: 'sample', title: 'Synthetic', visibility: 'public' }], next_after: null },
      },
    });

    render(
      <MemoryRouter>
        <SessionProvider>
          <ProjectsPage />
        </SessionProvider>
      </MemoryRouter>,
    );

    expect(await screen.findByRole('heading', { name: '身份鉴权失效' })).toBeInTheDocument();
    expect(readStoredToken()).toBe('tok-expired');
    expect(calls.some((call) => call.path.startsWith('/api/v4/projects'))).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: '清理令牌' }));
    expect(readStoredToken()).toBe('');
    expect(await screen.findByRole('link', { name: 'Synthetic' })).toBeInTheDocument();
  });
});
