import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App, { resolveLegacyHash } from '../src/App';
import { writeStoredToken } from '../src/core/session';
import { mockHost, sampleSnapshot, type Route } from './helpers';

function host(extra: Record<string, Route> = {}) {
  return mockHost({
    'GET /api/web/bootstrap': { status: 401, body: {} },
    '/api/runtime': { body: { github_login: true, version: '3.0.0' } },
    '/auth/github/session': { body: { login: null, bound: false } },
    '/api/cluster/live?public=1&view=online': { body: sampleSnapshot() },
    '/api/cluster/live?public=1&omit=leaderboards': { body: sampleSnapshot() },
    '/client-bundle.json': { status: 404, body: { error: 'not hosted' } },
    'POST /auth/github/account': { status: 403, body: { error: 'GitHub session expired' } },
    ...extra,
  });
}

function renderAt(path: string) {
  window.history.pushState({}, '', path);
  return render(<App />);
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('routes', () => {
  it.each(['/live', '/status', '/#live', '/#live/live-members'])(
    'sends the old console link %s to the monitor',
    async (path) => {
      host();
      renderAt(path);
      expect(await screen.findByRole('heading', { level: 1, name: '集群监控' })).toBeInTheDocument();
      await waitFor(() => expect(location.pathname).toBe('/monitor'));
    },
  );

  it('redirects /tasks and /tasks/:taskId aliases to /workbench', async () => {
    host();
    const first = renderAt('/tasks');
    expect(
      await screen.findByRole('heading', { level: 1, name: '证明工作台' }, { timeout: 5000 }),
    ).toBeInTheDocument();
    await waitFor(() => expect(location.pathname).toBe('/workbench'));
    first.unmount();

    host();
    renderAt('/tasks/L-task-001');
    expect(
      await screen.findByRole('heading', { level: 1, name: '证明工作台' }, { timeout: 5000 }),
    ).toBeInTheDocument();
    await waitFor(() => expect(location.pathname).toBe('/workbench/L-task-001'));
  });

  it('decodes a task ID containing a literal percent only once', async () => {
    const { calls } = host({
      '/api/runtime': { body: { github_login: false, auth_required: false } },
      '/api/tasks': { body: [] },
      '/api/tasks/percent%25?include_proofs=0': { status: 404, body: { error: 'unknown task' } },
    });
    renderAt('/workbench/percent%25');
    await waitFor(() => expect(calls.some((call) => call.path === '/api/tasks/percent%25?include_proofs=0')).toBe(true));
  });

  it('redirects legacy /#workbench and /#workbench/<task> bookmarks into /workbench', async () => {
    host();
    const first = renderAt('/#workbench');
    expect(await screen.findByRole('heading', { level: 1, name: '证明工作台' })).toBeInTheDocument();
    await waitFor(() => expect(location.pathname).toBe('/workbench'));
    first.unmount();

    host();
    renderAt('/#workbench/L-deep-tree-069');
    expect(await screen.findByRole('heading', { level: 1, name: '证明工作台' })).toBeInTheDocument();
    await waitFor(() => expect(location.pathname).toBe('/workbench/L-deep-tree-069'));
  });

  it('redirects legacy #invite hash links to /join without calling retired invite endpoints', async () => {
    const firstHost = host();
    renderAt('/#invite?code=pmi_mockalpha01&scope=prover');
    expect(await screen.findByRole('heading', { level: 1, name: '接入指南' })).toBeInTheDocument();
    await waitFor(() => expect(location.pathname).toBe('/join'));
    expect(screen.queryByRole('button', { name: '兑换个人令牌' })).not.toBeInTheDocument();
    expect(firstHost.calls.some((call) => call.path === '/api/invites/redeem')).toBe(false);
  });

  it('redirects legacy /#admin bookmark to /admin', async () => {
    host();
    renderAt('/#admin');
    expect(await screen.findByRole('heading', { level: 1, name: '管理员控制台' })).toBeInTheDocument();
    await waitFor(() => expect(location.pathname).toBe('/admin'));
  });

  it('mounts /join, /join/form, /account, /auth/github/account, /workbench, and /admin directly', async () => {
    host();
    const join = renderAt('/join/form');
    expect(await screen.findByRole('heading', { level: 1, name: '接入指南' })).toBeInTheDocument();
    join.unmount();

    host();
    const account = renderAt('/auth/github/account');
    expect(await screen.findByRole('heading', { level: 1, name: '个人中心' })).toBeInTheDocument();
    account.unmount();

    host();
    const shortAccount = renderAt('/account');
    expect(await screen.findByRole('heading', { level: 1, name: '个人中心' })).toBeInTheDocument();
    shortAccount.unmount();

    host();
    const admin = renderAt('/admin');
    expect(await screen.findByRole('heading', { level: 1, name: '管理员控制台' })).toBeInTheDocument();
    admin.unmount();
  });

  it('shows a real not-found page for unknown paths and still lands non-console fragments on home', async () => {
    host();
    const unknown = renderAt('/does-not-exist');
    expect(await screen.findByRole('heading', { level: 1, name: '页面不存在' })).toBeInTheDocument();
    expect(location.pathname).toBe('/does-not-exist');
    expect(screen.getByRole('link', { name: '返回首页' })).toHaveAttribute('href', '/');
    unknown.unmount();

    host();
    renderAt('/#other-anchor');
    expect(await screen.findByRole('heading', { level: 1, name: 'ProofMesh' })).toBeInTheDocument();
    expect(location.pathname).toBe('/');
  });

  it('shows a stable, grouped main navigation for anonymous or non-admin users', async () => {
    host({
      'GET /api/web/bootstrap': {
        body: {
          github_enabled: true,
          github_username: 'bob_gh',
          github_bound: true,
          version: '3.0.0',
        },
      },
      '/api/health': { body: { ok: true, role: 'prover', roles: ['prover'], member_id: 'bob' } },
      '/api/cluster/live?view=online': { body: sampleSnapshot() },
      '/api/cluster/live?omit=leaderboards': { body: sampleSnapshot() },
    });
    renderAt('/monitor');
    const nav = screen.getByRole('navigation', { name: '主导航' });
    expect(within(nav).getAllByRole('link').map((link) => link.textContent)).toEqual([
      '首页',
      '监控',
      '工作台',
      '研究项目',
      '接入',
      '文档',
    ]);
    const docsLink = within(nav).getByRole('link', { name: '文档' });
    expect(docsLink.tagName).toBe('A');
    expect(docsLink).toHaveAttribute('href', '/docs/');
    expect(docsLink).not.toHaveAttribute('target');
    expect(docsLink).not.toHaveAttribute('aria-current');
    expect(nav.querySelector('[aria-current="page"]')).toHaveTextContent('监控');
    expect(within(nav).queryByRole('link', { name: '管理' })).not.toBeInTheDocument();
    expect(within(nav).queryByRole('link', { name: '公告' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: '公告' })).toHaveAttribute('href', '/notices');
    expect(screen.queryByRole('link', { name: '管理' })).not.toBeInTheDocument();
    await screen.findByText('2,251');
  });

  it('updates the document title when SPA navigation reaches a lazy route', async () => {
    host();
    renderAt('/monitor');
    expect(await screen.findByRole('heading', { level: 1, name: '集群监控' })).toBeInTheDocument();
    await waitFor(() => expect(document.title).toBe('集群监控 · ProofMesh'));

    const nav = screen.getByRole('navigation', { name: '主导航' });
    fireEvent.click(within(nav).getByRole('link', { name: '研究项目' }));

    expect(await screen.findByRole('heading', { name: '研究项目' })).toBeInTheDocument();
    await waitFor(() => expect(document.title).toBe('研究项目 · ProofMesh'));
    expect(location.pathname).toBe('/projects');
  });

  it('scrolls to the top and focuses the main landmark when navigating to another pathname', async () => {
    host();
    renderAt('/monitor');
    expect(await screen.findByRole('heading', { level: 1, name: '集群监控' })).toBeInTheDocument();
    const scrollTo = vi.spyOn(window, 'scrollTo');
    const nav = screen.getByRole('navigation', { name: '主导航' });
    fireEvent.click(within(nav).getByRole('link', { name: '研究项目' }));

    expect(await screen.findByRole('heading', { name: '研究项目' })).toBeInTheDocument();
    await waitFor(() => expect(scrollTo).toHaveBeenCalledWith(0, 0));
    expect(document.activeElement).toBe(document.getElementById('content'));
  });

  it('keeps the admin navigation free of retired bench routes even when the host advertises them', async () => {
    mockHost({
      'GET /api/web/bootstrap': {
        body: {
          github_enabled: true,
          github_username: 'ada_gh',
          github_bound: true,
          version: '3.0.0',
          capabilities: ['admin-control', 'goldbach', 'patrol', 'parity-lab', 'projects'],
        },
      },
      '/api/health': { body: { ok: true, role: 'admin', roles: ['admin', 'planner'], member_id: 'ada' } },
      '/api/cluster/live?view=online': { body: sampleSnapshot() },
      '/api/cluster/live?omit=leaderboards': { body: sampleSnapshot() },
      '/api/cluster/live?public=1&view=online': { body: sampleSnapshot() },
      '/api/cluster/live?public=1&omit=leaderboards': { body: sampleSnapshot() },
      '/api/admin/overview': {
        body: {
          config: { metacognition: false, reload_status: 'idle', persistent: {}, controls: [], deployment: [] },
          live: sampleSnapshot(),
          gateway: {},
          broadcasts: { notices: [], leases: [] },
        },
      },
    });
    renderAt('/admin');
    const nav = screen.getByRole('navigation', { name: '主导航' });
    const adminLink = await within(nav).findByRole('link', { name: '管理' });
    expect(adminLink).toHaveAttribute('href', '/admin');
    expect(within(nav).getAllByRole('link').map((link) => link.textContent)).toEqual([
      '首页',
      '监控',
      '工作台',
      '研究项目',
      '接入',
      '文档',
      '管理',
    ]);
    for (const link of within(nav).getAllByRole('link')) {
      expect(link.getAttribute('href')).not.toMatch(/patrol|parity[-_]lab/i);
      expect(link).not.toHaveAccessibleName(/巡查|巡逻|patrol|parity[- ]lab/i);
    }
    expect(adminLink).toHaveAttribute('aria-current', 'page');
  });

  it('renders 文档 as a native same-tab anchor to /docs/ outside React Router SPA interception', async () => {
    host();
    renderAt('/monitor');
    expect(await screen.findByRole('heading', { level: 1, name: '集群监控' })).toBeInTheDocument();

    const nav = screen.getByRole('navigation', { name: '主导航' });
    const docsLink = within(nav).getByRole('link', { name: '文档' });
    expect(docsLink.tagName).toBe('A');
    expect(docsLink).toHaveAttribute('href', '/docs/');
    expect(docsLink).not.toHaveAttribute('target');

    let interceptedByRouter: boolean | null = null;
    const onWindowClick = (event: MouseEvent) => {
      interceptedByRouter = event.defaultPrevented;
      event.preventDefault();
    };
    window.addEventListener('click', onWindowClick);
    try {
      fireEvent.click(docsLink);
    } finally {
      window.removeEventListener('click', onWindowClick);
    }

    expect(interceptedByRouter).toBe(false);
    expect(location.pathname).toBe('/monitor');
  });

  it('highlights the account capsule on personal-center pages without inventing a primary tab', async () => {
    writeStoredToken('tok-admin');
    host({
      '/api/health': { body: { ok: true, role: 'admin', roles: ['admin', 'planner'], member_id: 'ada' } },
    });
    renderAt('/account');

    const accountLink = await screen.findByRole('link', { name: 'ada' });
    expect(accountLink).toHaveAttribute('aria-current', 'page');
    expect(accountLink.closest('.account-chip')).toHaveClass('is-current');
    expect(screen.getByRole('navigation', { name: '主导航' }).querySelector('[aria-current="page"]')).toBeNull();
  });

  it('renders a footer that only carries the Host version badge (web#77 follow-up)', async () => {
    host();
    renderAt('/join?code=pmi_secret_token_99#invite');
    expect(await screen.findByRole('heading', { level: 1, name: '接入指南' })).toBeInTheDocument();

    const footer = screen.getByRole('contentinfo');
    expect(footer).toHaveTextContent('ProofMesh · Host v3.0.0');
    // 群号、复制按钮、问题反馈/GitHub 链接与提醒小字都已移除。
    expect(within(footer).queryAllByRole('link')).toHaveLength(0);
    expect(within(footer).queryAllByRole('button')).toHaveLength(0);
    expect(footer).not.toHaveTextContent('QQ 交流群');
    expect(footer).not.toHaveTextContent('公开可见');
  });

  it('shows site notices under the header on every page', async () => {
    host({
      '/api/site-notices': {
        body: { notices: [{ id: 9, body: '今晚 23:00 维护', level: 'warning', public: true }] },
      },
    });
    renderAt('/monitor');
    const region = await screen.findByRole('region', { name: '站点公告' });
    expect(region).toHaveTextContent('今晚 23:00 维护');
    await screen.findByText('2,251');
  });

  it('opens the notice detail page from the collapsed bar row', async () => {
    host({
      '/api/site-notices': {
        body: {
          notices: [
            { id: 9, body: '今晚 23:00 维护\n预计 30 分钟', level: 'warning', public: true, created_at: 1797000000 },
          ],
        },
      },
    });
    renderAt('/monitor');
    const link = await screen.findByRole('link', { name: /查看公告详情/ });
    expect(link).toHaveAttribute('href', '/notices/9');
    fireEvent.click(link);
    expect(await screen.findByRole('heading', { level: 1, name: '站点公告' })).toBeInTheDocument();
    expect(location.pathname).toBe('/notices/9');
    await waitFor(() =>
      expect(document.getElementById('notice-detail-body')?.textContent).toBe('今晚 23:00 维护\n预计 30 分钟'),
    );
  });

  it('removes a viewed notice from the unread count and from the top stack', async () => {
    host({
      '/api/site-notices': {
        body: {
          notices: [
            { id: 11, body: '需要查看的公告', level: 'warning', public: true, created_at: 1797000000 },
            { id: 12, body: '下一条未读公告', level: 'info', public: true, created_at: 1797000100 },
          ],
        },
      },
    });
    renderAt('/monitor');
    expect(await screen.findByRole('link', { name: '公告，2 条未读' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('link', { name: /查看公告详情：需要查看的公告/ }));
    expect(await screen.findByRole('heading', { level: 1, name: '站点公告' })).toBeInTheDocument();
    expect(await screen.findByRole('link', { name: '公告，1 条未读' })).toBeInTheDocument();
  });

  it('closes the front notice, decrements the unread count, and pulls the next unread notice forward', async () => {
    host({
      '/api/site-notices': {
        body: {
          notices: [
            { id: 21, body: '第一条关闭对象', level: 'warning', public: true, created_at: 1797000000 },
            { id: 22, body: '第二条补位公告', level: 'info', public: true, created_at: 1797000001 },
          ],
        },
      },
    });
    renderAt('/monitor');
    expect(await screen.findByRole('link', { name: '公告，2 条未读' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '关闭公告：第一条关闭对象' }));
    expect(await screen.findByRole('link', { name: '公告，1 条未读' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '查看公告详情：第二条补位公告' })).toBeInTheDocument();
    expect(screen.queryByText('第一条关闭对象')).not.toBeInTheDocument();
  });

  it('lists notices newest-first on /notices and links each row to its detail page', async () => {
    host({
      '/api/site-notices': {
        body: {
          notices: [
            { id: 1, body: '旧公告', level: 'info', public: true, created_at: 1797000000 },
            { id: 3, body: '新公告', level: 'critical', public: true, created_at: 1797003000 },
            { id: 2, body: '中间公告', level: 'warning', public: true, created_at: 1797001000 },
          ],
        },
      },
    });
    renderAt('/notices');
    const list = await screen.findByRole('list', { name: '公告列表' });
    const rows = within(list).getAllByRole('link');
    expect(rows.map((row) => row.querySelector('.notice-list-body')?.textContent)).toEqual([
      '新公告',
      '中间公告',
      '旧公告',
    ]);
    expect(rows.map((row) => row.getAttribute('href'))).toEqual(['/notices/3', '/notices/2', '/notices/1']);
    expect(screen.queryByRole('region', { name: '站点公告' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: '公告，3 条未读' })).toHaveAttribute(
      'aria-current',
      'page',
    );
  });

  it('explains a missing notice instead of rendering an empty page', async () => {
    host({ '/api/site-notices': { body: { notices: [] } } });
    renderAt('/notices/404');
    expect(await screen.findByText(/这条公告不存在/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '返回首页' })).toHaveAttribute('href', '/');
  });

  it('shows a retryable read error on a notice detail page instead of claiming the notice is missing', async () => {
    let attempts = 0;
    host({
      '/api/site-notices': () => {
        attempts += 1;
        return attempts <= 2
          ? { status: 503, body: { error: 'notice store unavailable' } }
          : { body: { notices: [{ id: 9, body: '维护窗口已恢复', level: 'warning', public: true }] } };
      },
    });
    renderAt('/notices/9');
    expect(await screen.findByRole('alert')).toHaveTextContent('暂时无法读取公告：notice store unavailable');
    expect(screen.queryByText(/这条公告不存在/)).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: '返回公告列表' })).toHaveAttribute('href', '/notices');
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(await screen.findByText('维护窗口已恢复')).toBeInTheDocument();
    expect(attempts).toBeGreaterThanOrEqual(3);
  });
});

describe('resolveLegacyHash', () => {
  it('maps legacy hash routes cleanly and ignores unrelated fragments', () => {
    expect(resolveLegacyHash('', '')).toBeNull();
    expect(resolveLegacyHash('#other', '')).toBeNull();
    expect(resolveLegacyHash('#live', '')).toBe('/monitor');
    expect(resolveLegacyHash('#live/tiers', '')).toBe('/monitor');
    expect(resolveLegacyHash('#workbench', '')).toBe('/workbench');
    expect(resolveLegacyHash('#workbench/', '')).toBe('/workbench');
    expect(resolveLegacyHash('#workbench/L-deep-tree-069', '')).toBe('/workbench/L-deep-tree-069');
    expect(resolveLegacyHash('#invite?code=pmi_abc&scope=planner', '')).toBe(
      '/join#invite?code=pmi_abc&scope=planner',
    );
    expect(resolveLegacyHash('#invite', '?code=pmi_xyz')).toBe('/join?code=pmi_xyz#invite');
    expect(resolveLegacyHash('#admin', '')).toBe('/admin');
    expect(resolveLegacyHash('#admin?tab=access', '')).toBe('/admin?tab=access');
  });
});
