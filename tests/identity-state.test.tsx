import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../src/App';
import type { AgentsReport, GithubAccount, ResearchProjectCatalog } from '../src/api/types';
import { readStoredToken, writeStoredToken } from '../src/core/session';
import { mockHost, sampleSnapshot, type Route } from './helpers';

const project = {
  project_id: 'parity-725',
  display_name: 'ProofMesh #725 · Parity-Lab 1218',
  status: 'active' as const,
  version: '2026-12-18',
  summary: '围绕强哥德巴赫猜想的两条工程主线。',
  directions: [
    { id: 'A', label: '大规模组合搜索，绕过奇偶墙', description: '反向拆出条件。' },
    { id: 'B', label: '发明工具，正面突破奇偶墙', description: '寻找共同缺口。' },
  ],
  maintainers: ['ProofMesh 维护者'],
  cost_hint: '默认手动单次参与。',
  acceptance: ['先核对权限'],
  recent_results: ['阶段一只读检查'],
  binding_status: 'configured' as const,
  binding_note: '任务已按服务端配置关联。',
  task_bindings: [],
  claimable_count: null,
  work_count_status: 'not_evaluated' as const,
  scope_note: '本接口只读。',
};

const catalog: ResearchProjectCatalog = {
  schema_version: 1,
  read_only: true,
  catalog_version: ['2026-12-18'],
  projects: [project],
};

const emptyAgents: AgentsReport = {
  desired_count: 0,
  max_instances: 0,
  active_leases: 0,
  lease_limit: 0,
  agents: [],
};

function baseRoutes(overrides: Record<string, Route> = {}): Record<string, Route> {
  return {
    'GET /api/web/bootstrap': { body: { github_enabled: false, tokenless_workbench: false } },
    'GET /api/health': {
      body: { ok: true, role: 'prover', roles: ['prover'], member_id: 'ada', version: '3.3.0' },
    },
    'GET /api/research/projects': { body: catalog },
    'GET /api/v4/projects': {
      body: { items: [{ project_id: project.project_id, title: project.display_name, owner_id: 'ada' }], next_after: null },
    },
    'GET /api/site-notices': { body: { notices: [] } },
    'GET /api/me/agents?activity=1': { body: emptyAgents },
    ...overrides,
  };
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
  delete window.__PROOFMESH_CONFIG__;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('GitHub identity state consistency', () => {
  it.each(['/admin', '/patrol'])('offers binding on %s without repeating login', async (path) => {
    window.__PROOFMESH_CONFIG__ = {
      bootstrap: { github_enabled: true, github_username: 'pending', github_bound: false },
    };
    mockHost(baseRoutes());
    renderAt(path);
    const main = within(screen.getByRole('main'));
    expect(await main.findByRole('link', { name: /个人中心/ })).toHaveAttribute('href', '/account');
    expect(main.queryByText(/使用 GitHub 登录|请先登录/)).toBeNull();
  });

  it('shows a pending-binding header chip and account CTA for an unbound GitHub login', async () => {
    const { calls } = mockHost(
      baseRoutes({
        'GET /api/web/bootstrap': {
          body: {
            github_enabled: true,
            github_username: 'Crescent12138',
            github_bound: false,
            installer_origin: null,
            tokenless_workbench: false,
          },
        },
      }),
    );

    renderAt('/projects');

    expect(await screen.findByRole('heading', { name: /^研究项目( \/ #725)?$/ })).toBeInTheDocument();
    const accountLink = await screen.findByRole('link', { name: /Crescent12138 · 待绑定身份/ });
    expect(accountLink).toHaveAttribute('href', '/account');
    expect(accountLink.closest('.account-chip')).toHaveClass('account-chip-unbound');

    const gate = await screen.findByLabelText('工作台身份绑定引导');
    expect(within(gate).getByRole('heading', { name: '完成绑定后进入证明工作台' })).toBeInTheDocument();
    expect(gate).toHaveTextContent('GitHub 已登录为 Crescent12138，但尚未绑定 ProofMesh 成员身份。');
    expect(within(gate).getByRole('link', { name: '完成加入团队' })).toHaveAttribute('href', '/account');

    expect(screen.queryByRole('link', { name: '使用 GitHub 登录' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'GitHub 登录' })).not.toBeInTheDocument();
    expect(document.querySelector('a[href="/auth/github/start"]')).toBeNull();
    expect(calls.some((call) => ['/api/research/projects', '/api/v4/projects'].includes(call.path))).toBe(false);
  });

  it('keeps the normal chip and catalog for a bound GitHub account', async () => {
    mockHost(
      baseRoutes({
        'GET /api/web/bootstrap': {
          body: {
            github_enabled: true,
            github_username: 'ClaydenPyridine-antiravity',
            github_bound: true,
            installer_origin: null,
          },
        },
      }),
    );

    renderAt('/projects');

    expect(await screen.findByText('ProofMesh #725 · Parity-Lab 1218')).toBeInTheDocument();
    const accountLink = await screen.findByRole('link', { name: 'ClaydenPyridine-antiravity' });
    expect(accountLink).toHaveAttribute('href', '/account');
    expect(accountLink.closest('.account-chip')).not.toHaveClass('account-chip-unbound');
    expect(screen.queryByText('待绑定身份')).not.toBeInTheDocument();
    expect(screen.queryByText('完成绑定后进入证明工作台')).not.toBeInTheDocument();
  });

  it('treats github_bound=true as connected even when the login name is absent', async () => {
    mockHost(
      baseRoutes({
        'GET /api/web/bootstrap': {
          body: {
            github_enabled: true,
            github_username: null,
            github_bound: true,
            installer_origin: null,
          },
        },
      }),
    );

    renderAt('/projects');

    expect(await screen.findByText('ProofMesh #725 · Parity-Lab 1218')).toBeInTheDocument();
    const accountLink = await screen.findByRole('link', { name: '已绑定成员' });
    expect(accountLink).toHaveAttribute('href', '/account');
    expect(screen.queryByRole('link', { name: 'GitHub 登录' })).not.toBeInTheDocument();
    expect(screen.queryByText('待绑定身份')).not.toBeInTheDocument();
    expect(screen.queryByText('完成绑定后进入证明工作台')).not.toBeInTheDocument();
  });

  it('keeps a member-token identity connected and shows its resolved member id', async () => {
    writeStoredToken('tok-prover');
    mockHost(
      baseRoutes({
        'GET /api/web/bootstrap': {
          body: {
            github_enabled: true,
            github_username: null,
            github_bound: false,
            installer_origin: null,
          },
        },
      }),
    );

    renderAt('/projects');

    expect(await screen.findByText('ProofMesh #725 · Parity-Lab 1218')).toBeInTheDocument();
    const accountLink = await screen.findByRole('link', { name: 'ada' });
    expect(accountLink).toHaveAttribute('href', '/account');
    expect(screen.queryByText('待绑定身份')).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'GitHub 登录' })).not.toBeInTheDocument();
    expect(readStoredToken()).toBe('tok-prover');
  });

  it('uses the account binding CTA instead of a second GitHub login in monitor callouts', async () => {
    const live = sampleSnapshot();
    mockHost(
      baseRoutes({
        'GET /api/web/bootstrap': {
          body: {
            github_enabled: true,
            github_username: 'Crescent12138',
            github_bound: false,
            tokenless_workbench: false,
          },
        },
        'GET /api/cluster/live?public=1&omit=leaderboards': { body: live },
        'GET /api/cluster/live?public=1&omit=tasks_summary': { body: live },
        'GET /api/cluster/live?public=1&omit=tasks_summary%2Cleaderboards': { body: live },
        '/api/models/tiers': { body: { tiers: {}, labels: {} } },
      }),
    );

    renderAt('/monitor?tab=models');

    expect(
      await screen.findByText(
        'GitHub 已登录为 Crescent12138，但尚未绑定 ProofMesh 成员身份；请先完成加入团队。',
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '完成加入团队' })).toHaveAttribute('href', '/account');
    expect(screen.queryByRole('link', { name: '使用 GitHub 登录' })).not.toBeInTheDocument();
  });

  it('waits for bootstrap before showing the project auth gate', async () => {
    let resolveBootstrap!: (response: Response) => void;
    const bootstrapResponse = new Promise<Response>((resolve) => {
      resolveBootstrap = resolve;
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = new URL(String(input), 'http://localhost');
        if (url.pathname === '/api/web/bootstrap') return bootstrapResponse;
        if (url.pathname === '/api/site-notices') {
          return new Response(JSON.stringify({ notices: [] }), { status: 200 });
        }
        return new Response(JSON.stringify({ error: 'not found' }), { status: 404 });
      }),
    );

    renderAt('/projects');

    expect(await screen.findByText('正在读取项目目录…')).toBeInTheDocument();
    expect(screen.queryByText('登录后进入证明工作台')).not.toBeInTheDocument();
    expect(screen.queryByText('完成绑定后进入证明工作台')).not.toBeInTheDocument();

    resolveBootstrap(
      new Response(
        JSON.stringify({
          github_enabled: true,
          github_username: 'Crescent12138',
          github_bound: false,
          tokenless_workbench: false,
        }),
        { status: 200 },
      ),
    );

    expect(await screen.findByLabelText('工作台身份绑定引导')).toBeInTheDocument();
  });

  it.each([false, true])('refreshes after joining with injected bootstrap=%s', async (injected) => {
    if (injected) {
      window.__PROOFMESH_CONFIG__ = {
        bootstrap: { github_enabled: true, github_username: 'newuser', github_bound: false },
      };
    }
    let bound = false;
    let bootstrapCalls = 0;
    const { calls } = mockHost(
      baseRoutes({
        'GET /api/web/bootstrap': () => {
          bootstrapCalls += 1;
          return {
            body: {
              github_enabled: true,
              github_username: 'newuser',
              github_bound: bound,
              installer_origin: null,
              tokenless_workbench: false,
            },
          };
        },
        '/api/github/join': { body: { open_registration: true } },
        'POST /api/github/join': () => {
          bound = true;
          return { body: { ok: true } };
        },
        'POST /auth/github/account': () => {
          const account: GithubAccount = bound
            ? {
                login: 'newuser',
                github_id: 850,
                member_id: 'newuser',
                pending: null,
                roles: ['prover'],
                devices: [],
              }
            : {
                login: 'newuser',
                github_id: 850,
                member_id: null,
                pending: null,
                roles: [],
                devices: [],
              };
          return { body: account };
        },
        'GET /api/health': {
          body: { ok: true, role: 'prover', roles: ['prover'], member_id: 'newuser', version: '3.3.0' },
        },
      }),
    );

    renderAt('/projects');

    const gate = await screen.findByLabelText('工作台身份绑定引导');
    fireEvent.click(within(gate).getByRole('link', { name: '完成加入团队' }));
    expect(await screen.findByRole('heading', { name: '个人中心' })).toBeInTheDocument();
    expect(await screen.findByRole('heading', { name: '选择成员身份' })).toBeInTheDocument();
    expect((screen.getByLabelText('期望成员 ID') as HTMLInputElement).value).toBe('newuser');

    fireEvent.click(screen.getByRole('button', { name: '加入团队' }));

    expect(await screen.findByText('已加入团队，成员 ID：newuser')).toBeInTheDocument();
    await waitFor(() => expect(bootstrapCalls).toBeGreaterThanOrEqual(injected ? 1 : 2));
    await waitFor(() =>
      expect(screen.getByRole('link', { name: 'newuser' })).toHaveAttribute('href', '/account'),
    );
    expect(screen.queryByText('待绑定身份')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('link', { name: '研究项目' }));
    expect(await screen.findByText('ProofMesh #725 · Parity-Lab 1218')).toBeInTheDocument();
    expect(calls.some((call) => ['/api/research/projects', '/api/v4/projects'].includes(call.path))).toBe(true);
    expect(calls.some((call) => call.path === '/auth/github/start')).toBe(false);
  });
});
