import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../src/App';
import { readStoredToken, writeStoredToken } from '../src/core/session';
import type { ResearchProjectCatalog } from '../src/api/types';
import { mockHost, type Route } from './helpers';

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
  binding_note: '任务已按服务端配置关联；可见性、资格、预算与租约仍以原任务页为准。',
  task_bindings: [
    {
      task_id: 'L-task-a',
      node_scope: ['peak_mid_remote'],
      authorization_source: 'test-fixture',
      allowed_work_types: ['exploration', 'proof'],
      max_concurrent: 1,
      enabled: true,
    },
  ],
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

function authRoutes(extra: Record<string, Route> = {}): Record<string, Route> {
  return {
    'GET /api/web/bootstrap': { body: { github_enabled: false, tokenless_workbench: false } },
    'GET /api/health': {
      body: { ok: true, role: 'prover', roles: ['prover'], member_id: 'ada', version: '3.3.0' },
    },
    'GET /api/runtime': { body: { github_login: false, version: '3.3.0' } },
    'GET /api/research/projects': { body: catalog },
    ...extra,
  };
}

function renderProjects() {
  window.history.pushState({}, '', '/projects');
  return render(<App />);
}

beforeEach(() => {
  window.__PROOFMESH_CONFIG__ = { project_api: 'legacy' };
  localStorage.clear();
  sessionStorage.clear();
});

afterEach(() => {
  delete window.__PROOFMESH_CONFIG__;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('ProjectsPage #725 entry', () => {
  it('selects the legacy catalogue from bootstrap without an injected project API', async () => {
    window.__PROOFMESH_CONFIG__ = {};
    writeStoredToken('tok-prover');
    const { calls } = mockHost(authRoutes({
      'GET /api/web/bootstrap': { body: { github_enabled: false, project_api: 'legacy' } },
    }));
    renderProjects();
    expect(await screen.findByText('研究方向')).toBeVisible();
    expect(calls.some(({ path }) => path.startsWith('/api/v4/projects'))).toBe(false);
  });

  it.each(['/projects', '/projects/sample', '/projects/sample/work/example'])(
    'does not request either catalogue when projects are disabled at %s',
    async (path) => {
      window.__PROOFMESH_CONFIG__ = {};
      writeStoredToken('tok-prover');
      const { calls } = mockHost(authRoutes({
        'GET /api/web/bootstrap': { body: { github_enabled: false, project_api: 'legacy', capabilities: ['tasks'] } },
      }));
      window.history.pushState({}, '', path);
      render(<App />);
      expect(await screen.findByText('当前站点未启用研究项目。')).toBeVisible();
      expect(screen.queryByRole('link', { name: '研究项目' })).toBeNull();
      expect(calls.some(({ path }) => path.includes('/projects'))).toBe(false);
    },
  );

  it('shows the project card and keeps follow scoped to the browser/member', async () => {
    writeStoredToken('tok-prover');
    const { calls } = mockHost(authRoutes());
    renderProjects();
    expect(await screen.findByRole('heading', { name: '研究项目 / #725' })).toBeInTheDocument();
    expect(await screen.findByText('研究方向')).toBeInTheDocument();
    expect(screen.getByText('ProofMesh #725 · Parity-Lab 1218')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'L-task-a' })).toHaveAttribute(
      'href',
      '/workbench/L-task-a',
    );
    expect(screen.getByText(/可领数与资格尚未评估/)).toBeInTheDocument();
    const before = calls.filter((call) => call.path === '/api/research/projects').length;
    const followStorage = `proofmesh:research-projects:follow:${window.location.host}:ada`;
    const current = localStorage.getItem(followStorage);
    expect(current).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '关注' }));
    await waitFor(() => expect(localStorage.getItem(followStorage)).toContain('parity-725'));
    expect(calls.filter((call) => call.path === '/api/research/projects').length).toBe(before);
    expect(readStoredToken()).toBe('tok-prover');
    fireEvent.click(screen.getByRole('button', { name: '取消关注' }));
    await waitFor(() => expect(localStorage.getItem(followStorage)).not.toContain('parity-725'));
  });

  it('does not call the project endpoint anonymously and renders the login gate', async () => {
    const { calls } = mockHost(authRoutes());
    renderProjects();
    expect(await screen.findByRole('heading', { name: '研究项目 / #725' })).toBeInTheDocument();
    expect(await screen.findByText('登录后进入证明工作台')).toBeInTheDocument();
    expect(calls.some((call) => call.path === '/api/research/projects')).toBe(false);
  });

  it('shows pending when the server has no task binding and never fabricates a claimable count', async () => {
    writeStoredToken('tok-prover');
    mockHost(
      authRoutes({
        'GET /api/research/projects': {
          body: {
            ...catalog,
            projects: [
              {
                ...project,
                binding_status: 'pending',
                binding_note: '尚未配置经批准的任务绑定；请等待维护者关联。',
                task_bindings: [],
              },
            ],
          },
        },
      }),
    );
    renderProjects();
    expect(await screen.findByText('待关联')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'L-task-a' })).not.toBeInTheDocument();
    expect(document.body.textContent).not.toContain('可领数：');
  });

  it('shows a retryable degraded state when the project service fails', async () => {
    writeStoredToken('tok-prover');
    mockHost(
      authRoutes({
        'GET /api/research/projects': { status: 503, body: { error: 'project service unavailable' } },
      }),
    );
    renderProjects();
    expect(await screen.findByRole('heading', { name: '项目服务暂不可用' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '重新读取' })).toBeInTheDocument();
  });

  it('automatically retries a transient 503 and renders the catalog once the Host recovers', async () => {
    writeStoredToken('tok-prover');
    let attempts = 0;
    mockHost(
      authRoutes({
        'GET /api/research/projects': () => {
          attempts += 1;
          if (attempts === 1) {
            return { status: 503, body: { error: 'rolling deploy in progress' } };
          }
          return { body: catalog };
        },
      }),
    );
    renderProjects();

    expect(
      await screen.findByText('ProofMesh #725 · Parity-Lab 1218', {}, { timeout: 2000 }),
    ).toBeInTheDocument();
    expect(attempts).toBe(2);
    expect(screen.queryByRole('heading', { name: '项目服务暂不可用' })).not.toBeInTheDocument();
    expect(document.title).toBe('研究项目 · ProofMesh');
  });

  it('shows rolling-deploy guidance after finite retries and recovers on manual retry', async () => {
    writeStoredToken('tok-prover');
    let available = false;
    let attempts = 0;
    mockHost(
      authRoutes({
        'GET /api/research/projects': () => {
          attempts += 1;
          return available
            ? { body: catalog }
            : { status: 503, body: { error: 'project service unavailable' } };
        },
      }),
    );
    renderProjects();

    expect(
      await screen.findByRole('heading', { name: '项目服务暂不可用' }, { timeout: 2000 }),
    ).toBeInTheDocument();
    expect(screen.getByText(/Host 可能正在滚动部署/)).toBeInTheDocument();
    expect(screen.getByText(/服务返回：project service unavailable/)).toBeInTheDocument();
    expect(attempts).toBe(3);

    available = true;
    fireEvent.click(screen.getByRole('button', { name: '重新读取' }));
    expect(await screen.findByText('ProofMesh #725 · Parity-Lab 1218')).toBeInTheDocument();
    expect(attempts).toBe(4);
  });

  it('shows visible bound work without offering an unauthorized claim action', async () => {
    writeStoredToken('tok-prover');
    mockHost(authRoutes());
    renderProjects();
    expect(await screen.findByRole('link', { name: 'L-task-a' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /认领|领取|自动/ })).not.toBeInTheDocument();
    expect(screen.getByText(/可见性、资格、预算与租约仍以原任务页为准/)).toBeInTheDocument();
  });

  it('shows an explicit empty state when the server returns no visible project', async () => {
    writeStoredToken('tok-prover');
    mockHost(
      authRoutes({
        'GET /api/research/projects': {
          body: { schema_version: 1, read_only: true, catalog_version: [], projects: [] },
        },
      }),
    );
    renderProjects();
    expect(await screen.findByText('当前没有可见的研究项目')).toBeInTheDocument();
  });

  it('waits for delayed /api/health, loads the resolved member scope, and never writes anonymous', async () => {
    const host = window.location.host;
    const adaKey = `proofmesh:research-projects:follow:${host}:ada`;
    const anonKey = `proofmesh:research-projects:follow:${host}:anonymous`;
    localStorage.setItem(adaKey, JSON.stringify(['parity-725']));
    writeStoredToken('tok-ada');

    let resolveHealth!: (res: Response) => void;
    const healthPromise = new Promise<Response>((resolve) => {
      resolveHealth = resolve;
    });
    const requested: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = new URL(String(input), 'http://localhost');
        requested.push(url.pathname);
        if (url.pathname === '/api/health') return healthPromise;
        if (url.pathname === '/api/web/bootstrap') {
          return new Response(JSON.stringify({ github_enabled: false, tokenless_workbench: false }), { status: 200 });
        }
        if (url.pathname === '/api/runtime') {
          return new Response(JSON.stringify({ github_login: false, version: '3.3.0' }), { status: 200 });
        }
        if (url.pathname === '/api/research/projects') {
          return new Response(JSON.stringify(catalog), { status: 200 });
        }
        return new Response(JSON.stringify({ error: 'not found' }), { status: 404 });
      }),
    );

    renderProjects();
    expect(await screen.findByText('正在读取项目目录…')).toBeInTheDocument();
    expect(requested).not.toContain('/api/research/projects');
    expect(localStorage.getItem(anonKey)).toBeNull();

    resolveHealth(
      new Response(JSON.stringify({ ok: true, role: 'prover', roles: ['prover'], member_id: 'ada', version: '3.3.0' }), {
        status: 200,
      }),
    );

    const btn = await screen.findByRole('button', { name: '取消关注' });
    expect(btn).toHaveAttribute('aria-pressed', 'true');
    expect(localStorage.getItem(anonKey)).toBeNull();
    expect(document.querySelector(`[data-follow-scope="${adaKey}"]`)).not.toBeNull();
  });

  it('restores a member follow preference after remounting the page', async () => {
    writeStoredToken('tok-prover');
    mockHost(authRoutes());
    const first = renderProjects();
    fireEvent.click(await screen.findByRole('button', { name: '关注' }));
    const adaKey = `proofmesh:research-projects:follow:${window.location.host}:ada`;
    await waitFor(() => expect(localStorage.getItem(adaKey)).toBe(JSON.stringify(['parity-725'])));
    first.unmount();

    renderProjects();
    const restored = await screen.findByRole('button', { name: '取消关注' });
    expect(restored).toHaveAttribute('aria-pressed', 'true');
  });

  it('isolates follow state across an in-route A to B member switch without overwriting B', async () => {
    const host = window.location.host;
    const adaKey = `proofmesh:research-projects:follow:${host}:ada`;
    const bobKey = `proofmesh:research-projects:follow:${host}:bob`;
    const anonKey = `proofmesh:research-projects:follow:${host}:anonymous`;
    const secondProject = { ...project, project_id: 'beta-2', display_name: 'Beta Project' };
    const twoCatalog: ResearchProjectCatalog = { ...catalog, projects: [project, secondProject] };
    localStorage.setItem(adaKey, JSON.stringify(['parity-725']));
    writeStoredToken('tok-ada');

    mockHost(
      authRoutes({
        'GET /api/research/projects': { body: twoCatalog },
        'GET /api/health': (init) => {
          const auth = new Headers(init?.headers).get('Authorization');
          const memberId = auth === 'Bearer tok-bob' ? 'bob' : 'ada';
          return { body: { ok: true, role: 'prover', roles: ['prover'], member_id: memberId, version: '3.3.0' } };
        },
      }),
    );

    renderProjects();
    const buttonsAda = await screen.findAllByRole('button', { name: /关注/ });
    expect(buttonsAda.map((b) => b.textContent)).toEqual(['取消关注', '关注']);

    fireEvent.click(screen.getByRole('button', { name: '退出' }));
    const tokenInput = await screen.findByLabelText('成员访问令牌');
    fireEvent.change(tokenInput, { target: { value: 'tok-bob' } });
    fireEvent.submit(tokenInput.closest('form')!);

    await waitFor(() => {
      expect(document.querySelector(`[data-follow-scope="${bobKey}"]`)).not.toBeNull();
    });
    const buttonsBob = await screen.findAllByRole('button', { name: /关注/ });
    expect(buttonsBob.map((b) => b.textContent)).toEqual(['关注', '关注']);

    fireEvent.click(buttonsBob[1]);
    await waitFor(() => expect(localStorage.getItem(bobKey)).toBe(JSON.stringify(['beta-2'])));
    expect(localStorage.getItem(adaKey)).toBe(JSON.stringify(['parity-725']));
    expect(localStorage.getItem(anonKey)).toBeNull();
  });

  it('scopes authenticated host credentials with null member_id under host instead of anonymous', async () => {
    const host = window.location.host;
    const hostKey = `proofmesh:research-projects:follow:${host}:host`;
    const anonKey = `proofmesh:research-projects:follow:${host}:anonymous`;
    writeStoredToken('tok-host');
    mockHost(
      authRoutes({
        'GET /api/health': {
          body: { ok: true, role: 'planner', roles: ['planner'], member_id: null, version: '3.3.0' },
        },
      }),
    );
    renderProjects();
    fireEvent.click(await screen.findByRole('button', { name: '关注' }));
    await waitFor(() => expect(localStorage.getItem(hostKey)).toBe(JSON.stringify(['parity-725'])));
    expect(localStorage.getItem(anonKey)).toBeNull();
  });

  it('shows a retryable error state when /api/health fails with 503 and recovers on retry', async () => {
    writeStoredToken('tok-prover');
    let attempts = 0;
    const { calls } = mockHost(
      authRoutes({
        'GET /api/health': () => {
          attempts += 1;
          if (attempts === 1) {
            return { status: 503, body: { error: 'host unavailable' } };
          }
          return {
            body: { ok: true, role: 'prover', roles: ['prover'], member_id: 'ada', version: '3.3.0' },
          };
        },
      }),
    );
    renderProjects();
    expect(await screen.findByRole('heading', { name: '项目服务暂不可用' })).toBeInTheDocument();
    expect(calls.some((call) => call.path === '/api/research/projects')).toBe(false);
    expect(screen.queryByRole('button', { name: '清理令牌' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '重新读取' }));
    expect(await screen.findByText('ProofMesh #725 · Parity-Lab 1218')).toBeInTheDocument();
    expect(attempts).toBe(2);
  });

  it('shows auth-failure guidance with clear-token action when /api/health returns 401', async () => {
    writeStoredToken('tok-expired');
    mockHost(
      authRoutes({
        'GET /api/health': { status: 401, body: { error: 'invalid token' } },
      }),
    );
    renderProjects();
    expect(await screen.findByRole('heading', { name: '身份鉴权失效' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '重新读取' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '清理令牌' }));
    expect(await screen.findByText('登录后进入证明工作台')).toBeInTheDocument();
    expect(readStoredToken()).toBe('');
  });

  it('shows permission guidance with clear-token action when /api/health returns 403', async () => {
    writeStoredToken('tok-forbidden');
    mockHost(
      authRoutes({
        'GET /api/health': { status: 403, body: { error: 'forbidden' } },
      }),
    );
    renderProjects();
    expect(await screen.findByRole('heading', { name: '当前凭据无权访问' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '清理令牌' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '重新读取' })).toBeInTheDocument();
  });

  it('gates verifier-only tokens without requesting /api/research/projects', async () => {
    writeStoredToken('tok-verifier');
    const { calls } = mockHost(
      authRoutes({
        'GET /api/health': {
          status: 200,
          body: { ok: true, role: 'verifier', roles: ['draft_verifier'], member_id: 'v-1', version: '3.3.0' },
        },
      }),
    );
    renderProjects();
    expect(await screen.findByText(/验证节点|verifier/i)).toBeInTheDocument();
    expect(calls.some((call) => call.path === '/api/research/projects')).toBe(false);
  });

  it('keeps rendering the loaded catalog while revalidating on visibilitychange', async () => {
    writeStoredToken('tok-prover');
    let resolveReload!: (res: Response) => void;
    const reloadPromise = new Promise<Response>((resolve) => {
      resolveReload = resolve;
    });
    let catalogCalls = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = new URL(String(input), 'http://localhost');
        if (url.pathname === '/api/health') {
          return new Response(JSON.stringify({ ok: true, role: 'prover', roles: ['prover'], member_id: 'ada', version: '3.3.0' }), { status: 200 });
        }
        if (url.pathname === '/api/web/bootstrap') {
          return new Response(JSON.stringify({ github_enabled: false, tokenless_workbench: false }), { status: 200 });
        }
        if (url.pathname === '/api/runtime') {
          return new Response(JSON.stringify({ github_login: false, version: '3.3.0' }), { status: 200 });
        }
        if (url.pathname === '/api/research/projects') {
          catalogCalls += 1;
          if (catalogCalls === 1) {
            return new Response(JSON.stringify(catalog), { status: 200 });
          }
          return reloadPromise;
        }
        return new Response(JSON.stringify({ error: 'not found' }), { status: 404 });
      }),
    );

    renderProjects();
    expect(await screen.findByText('ProofMesh #725 · Parity-Lab 1218')).toBeInTheDocument();

    Object.defineProperty(document, 'hidden', { configurable: true, value: false });
    document.dispatchEvent(new Event('visibilitychange'));
    await waitFor(() => expect(catalogCalls).toBe(2));
    expect(screen.getByText('ProofMesh #725 · Parity-Lab 1218')).toBeInTheDocument();
    expect(screen.queryByText('正在读取项目目录…')).not.toBeInTheDocument();

    resolveReload(new Response(JSON.stringify(catalog), { status: 200 }));
  });
});
