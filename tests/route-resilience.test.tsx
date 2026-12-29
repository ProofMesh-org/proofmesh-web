import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../src/App';
import { mockHost, sampleSnapshot } from './helpers';

const noticesImport = vi.hoisted(() => {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
});

vi.mock('../src/pages/NoticesPage', async () => {
  await noticesImport.promise;
  const React = await import('react');
  return {
    NoticesPage: function NoticesPage() {
      React.useEffect(() => {
        document.title = '站点公告 · ProofMesh';
      }, []);
      return React.createElement('h1', null, '站点公告');
    },
  };
});

vi.mock('../src/pages/AdminPage', () => {
  throw new Error('Failed to fetch dynamically imported module');
});

function hostRoutes() {
  return {
    'GET /api/web/bootstrap': { status: 401, body: {} },
    '/api/runtime': { body: { github_login: true, version: '4.2.1' } },
    '/auth/github/session': { body: { login: null, bound: false } },
    '/api/cluster/live?public=1&view=online': { body: sampleSnapshot() },
    '/api/cluster/live?public=1&omit=leaderboards': { body: sampleSnapshot() },
    '/api/site-notices': { body: { notices: [] } },
  };
}

function renderAt(path: string) {
  window.history.pushState({}, '', path);
  return render(<App />);
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  document.title = '';
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('route resilience during a deployment window', () => {
  it('shows the page fallback instead of keeping the previous route while a chunk loads', async () => {
    mockHost(hostRoutes());
    renderAt('/monitor');
    expect(await screen.findByRole('heading', { level: 1, name: '集群监控' })).toBeInTheDocument();
    await waitFor(() => expect(document.title).toBe('集群监控 · ProofMesh'));

    const nav = screen.getByRole('navigation', { name: '主导航' });
    expect(nav.querySelector('a[href="/notices"]')).toBeNull();
    fireEvent.click(screen.getByRole('link', { name: '公告' }));

    expect(await screen.findByText('正在加载页面…')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: '集群监控' })).not.toBeInTheDocument();
    await waitFor(() => expect(document.title).toBe('正在加载页面… · ProofMesh'));

    await act(async () => {
      noticesImport.resolve();
      await noticesImport.promise;
    });
    expect(await screen.findByRole('heading', { name: '站点公告' })).toBeInTheDocument();
    await waitFor(() => expect(document.title).toBe('站点公告 · ProofMesh'));
    expect(screen.queryByRole('heading', { name: '集群监控' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: '公告' })).toHaveAttribute('aria-current', 'page');
  });

  it('renders a recoverable card when a lazy route chunk cannot be loaded', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    mockHost(hostRoutes());
    renderAt('/admin');

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('页面加载失败：');
    expect(alert).toHaveTextContent('发布窗口内旧代码分块已失效');
    expect(screen.getByRole('button', { name: '刷新以获取最新版' })).toBeInTheDocument();
    await waitFor(() => expect(document.title).toBe('页面加载失败 · ProofMesh'));
  });
});
