/* Capability-gating regression tests for core / core-read / full Host deployments (#230). */

import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConfirmProvider, ToastProvider } from '../src/components/ui';
import { SessionProvider, writeStoredToken } from '../src/core/session';
import { AccountPage } from '../src/pages/AccountPage';
import { AdminPage } from '../src/pages/AdminPage';
import { ProjectsPage } from '../src/pages/ProjectsPage';
import { WorkbenchPage } from '../src/pages/WorkbenchPage';
import { mockHost, type Route as MockRoute } from './helpers';

const CORE_READ_CAPS = ['health', 'live', 'notices', 'runtime', 'tasks', 'tiers'];
const CORE_CAPS = [...CORE_READ_CAPS, 'mcp', 'metrics', 'planner'];
const FULL_CAPS = [...CORE_CAPS, 'admin-control', 'agents', 'projects', 'verifiers'];

const SAMPLE_TASK_SUMMARY = {
  task_id: 'L-cap-230',
  module_name: 'Conjectures.CapGate',
  status: 'ACTIVE',
  verified_leaves: 1,
  total_leaves: 2,
  open_nodes: 0,
  leased_nodes: 1,
  priority: 50,
  dispatch_enabled: true,
};

const SAMPLE_TASK_DETAIL = {
  ...SAMPLE_TASK_SUMMARY,
  frozen_statement: 'theorem cap_demo : True',
  owner_planner: 'ada',
  nodes: [
    {
      node_id: 'leaf-1',
      parent_node_id: null,
      status: 'LEASED',
      statement: 'theorem cap_demo : True',
      version: 2,
      claimed_by: 'ada',
      lease_epoch: 3,
      lease_expires_at: 1_900_000_000,
      depends_on: [],
      count_counterexamples: [
        {
          failure_id: 9,
          disposition: 'PENDING',
          instance: 'n = 4',
          lhs_lower_bound: '1',
          rhs_upper_bound: '0',
          reproduction: 'by decide',
          reviewed_by: null,
          review_note: null,
        },
      ],
    },
  ],
};

function renderPage(initialEntry: string, path: string, element: React.ReactNode) {
  const router = createMemoryRouter(
    [
      {
        path,
        element: (
          <SessionProvider>
            <ToastProvider>
              <ConfirmProvider>{element}</ConfirmProvider>
            </ToastProvider>
          </SessionProvider>
        ),
      },
    ],
    { initialEntries: [initialEntry] },
  );
  return render(<RouterProvider router={router} />);
}

function baseAuthRoutes(
  capabilities: string[],
  extra: Record<string, MockRoute> = {},
): Record<string, MockRoute> {
  return {
    'GET /api/web/bootstrap': {
      body: {
        github_enabled: true,
        github_username: 'ada-gh',
        github_bound: true,
        capabilities,
        project_api: capabilities.includes('projects') ? 'v4' : 'legacy',
      },
    },
    '/api/health': {
      body: {
        ok: true,
        role: 'admin',
        roles: ['admin', 'planner', 'prover'],
        member_id: 'ada',
        planner_can_create_tasks: true,
        planner_can_approve_replan: true,
      },
    },
    'POST /auth/github/account': {
      body: {
        github_username: 'ada-gh',
        member_id: 'ada',
        roles: ['admin', 'planner', 'prover'],
      },
    },
    '/api/me/tokens': { body: [] },
    '/api/tasks': { body: [SAMPLE_TASK_SUMMARY] },
    'GET /api/tasks/L-cap-230?include_proofs=0': { body: SAMPLE_TASK_DETAIL },
    'GET /api/tasks/L-cap-230/nodes/leaf-1': {
      body: {
        task_id: 'L-cap-230',
        node_id: 'leaf-1',
        version: 2,
        planner_guidance: '检查边界情况',
        imports: ['Mathlib'],
      },
    },
    'GET /api/tasks/L-cap-230/notes?limit=50': {
      body: {
        notes: [
          {
            note_id: 1,
            kind: 'proof_idea',
            author_member: 'ada',
            author_role: 'planner',
            content: '只读时间线依然可见',
            created_at: 1_797_000_000,
          },
        ],
      },
    },
    ...extra,
  };
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('PROOFMESH_CAPABILITIES=core (no agents, admin-control, projects)', () => {
  it('skips /api/me/agents* polling on AccountPage while keeping /api/me/tokens when GitHub WebFlow is enabled', async () => {
    const { calls } = mockHost(baseAuthRoutes(CORE_CAPS));
    renderPage('/account', '/account', <AccountPage />);

    expect(
      await screen.findByText(/当前 Host 未启用租约与 Agent 活动查询（agents）/),
    ).toBeInTheDocument();
    await waitFor(() => expect(calls.some((call) => call.path === '/api/me/tokens')).toBe(true));
    expect(calls.some((call) => call.path.startsWith('/api/me/agents'))).toBe(false);
  });

  it('skips /api/me/tokens and /api/me/agents on self-hosted core + PAT login when GitHub OAuth is disabled', async () => {
    writeStoredToken('tok-member');
    const { calls } = mockHost(
      baseAuthRoutes(CORE_CAPS, {
        'GET /api/web/bootstrap': {
          body: {
            github_enabled: false,
            github_username: null,
            github_bound: false,
            capabilities: CORE_CAPS,
            project_api: 'legacy',
          },
        },
      }),
    );
    renderPage('/account', '/account', <AccountPage />);

    expect(
      await screen.findByText(/当前自托管 Host 未启用 agents 能力组或 GitHub Web 登录，未挂载个人访问令牌自签发接口/),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/当前 Host 未启用租约与 Agent 活动查询（agents）/),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /生成令牌|签发令牌/ })).toBeNull();
    expect(calls.some((call) => call.path.startsWith('/api/me/tokens'))).toBe(false);
    expect(calls.some((call) => call.path.startsWith('/api/me/agents'))).toBe(false);
  });

  it('keeps /api/me/tokens available without GitHub OAuth when agents capability is enabled', async () => {
    writeStoredToken('tok-member');
    const { calls } = mockHost(
      baseAuthRoutes([...CORE_CAPS, 'agents'], {
        'GET /api/web/bootstrap': {
          body: {
            github_enabled: false,
            github_username: null,
            github_bound: false,
            capabilities: [...CORE_CAPS, 'agents'],
            project_api: 'legacy',
          },
        },
        'GET /api/me/agents?activity=1': {
          body: { desired_count: 1, max_instances: 4, active_leases: 0, lease_limit: 4, agents: [] },
        },
      }),
    );
    renderPage('/account', '/account', <AccountPage />);

    expect(await screen.findByRole('button', { name: '刷新列表' })).toBeInTheDocument();
    expect(calls.some((call) => call.path === '/api/me/tokens')).toBe(true);
    expect(calls.some((call) => call.path === '/api/me/agents?activity=1')).toBe(true);
  });

  it('skips all /api/admin/* polling and tab fetches on AdminPage when admin-control is disabled', async () => {
    const { calls } = mockHost(baseAuthRoutes(CORE_CAPS));
    renderPage('/admin', '/admin', <AdminPage />);

    expect(
      await screen.findByText(/当前 Host 未启用管理控制面能力组（admin-control）/),
    ).toBeInTheDocument();
    expect(screen.getByText('管理控制面未启用')).toBeInTheDocument();

    // Switching through admin-control tabs must never trigger 404 admin API calls
    for (const label of ['成员令牌', '公告与设置', 'GitHub 团队', '归属更正']) {
      fireEvent.click(screen.getByRole('tab', { name: label }));
      expect(
        screen.getByText(/当前 Host 未启用管理控制面能力组（admin-control）/),
      ).toBeInTheDocument();
    }
    expect(calls.some((call) => call.path.startsWith('/api/admin'))).toBe(false);
  });

  it('shows disabled notice on ProjectsPage without calling /api/v4/projects', async () => {
    const { calls } = mockHost(baseAuthRoutes(CORE_CAPS));
    renderPage('/projects', '/projects', <ProjectsPage />);

    expect(await screen.findByText('当前站点未启用研究项目。')).toBeInTheDocument();
    expect(calls.some((call) => call.path.startsWith('/api/v4/projects'))).toBe(false);
  });
});

describe('PROOFMESH_CAPABILITIES=core-read (read-only minimal capability set)', () => {
  it('hides task creation on the task directory and keeps task list readable', async () => {
    const { calls } = mockHost(baseAuthRoutes(CORE_READ_CAPS));
    renderPage('/workbench', '/workbench/:taskId?', <WorkbenchPage />);

    expect(await screen.findByText('Conjectures.CapGate')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '创建任务' })).toBeNull();
    expect(calls.some((call) => call.method === 'POST')).toBe(false);
  });

  it('keeps task/node/notes reads working while skipping /credits, /proposals, and /mcp writes', async () => {
    const { calls } = mockHost(baseAuthRoutes(CORE_READ_CAPS));
    renderPage('/workbench/L-cap-230?node=leaf-1', '/workbench/:taskId?', <WorkbenchPage />);

    // Proof tree & node inspector read works, write actions show read-only notice
    expect(await screen.findByText('检查边界情况')).toBeInTheDocument();
    expect(
      screen.getByText(/当前 Host 未启用 planner \/ mcp 写能力组，节点管理操作暂不可用/),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '设置数学指引' })).toBeNull();
    expect(screen.queryByRole('button', { name: '复核反例' })).toBeNull();

    // Notes tab: timeline readable, composer replaced with read-only MCP notice
    fireEvent.click(screen.getByRole('tab', { name: /笔记与公告/ }));
    expect(await screen.findByText('只读时间线依然可见')).toBeInTheDocument();
    expect(screen.getByText(/当前 Host 未启用 MCP 写通道（mcp 能力组）/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '发布笔记' })).toBeNull();

    // Proposals & Policy tab: no /proposals REST or /mcp calls; policy is read-only
    fireEvent.click(screen.getByRole('tab', { name: /提案与策略/ }));
    expect(
      await screen.findByText(/当前 Host 未启用提案查询能力组（需启用 planner 或 mcp）/),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/当前 Host 未启用 planner 能力组，任务策略配置当前为只读模式/),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '保存策略' })).toBeNull();

    // Credits tab: skips GET /api/tasks/:id/credits
    fireEvent.click(screen.getByRole('tab', { name: '任务贡献' }));
    expect(
      await screen.findByText(/当前 Host 未启用 planner 能力组，暂不可查询任务贡献明细/),
    ).toBeInTheDocument();

    expect(calls.some((call) => call.path.includes('/proposals'))).toBe(false);
    expect(calls.some((call) => call.path.includes('/credits'))).toBe(false);
    expect(calls.some((call) => call.path === '/mcp')).toBe(false);
  });

  it('splits planner-only vs mcp-only node actions and proposal channels accurately', async () => {
    // 1) core-read + planner (no mcp): REST proposals enabled, MCP actions disabled
    const plannerHost = mockHost(
      baseAuthRoutes([...CORE_READ_CAPS, 'planner'], {
        'GET /api/tasks/L-cap-230/proposals?status=PENDING': { body: { proposals: [] } },
      }),
    );
    const first = renderPage('/workbench/L-cap-230?node=leaf-1', '/workbench/:taskId?', <WorkbenchPage />);
    const actions = await screen.findByRole('region', { name: 'Planner 管理操作' });
    expect(within(actions).getByRole('button', { name: '调整路由档位' })).toBeEnabled();
    expect(within(actions).getByRole('button', { name: '暂停派发' })).toBeDisabled();
    expect(within(actions).getByText(/当前 Host 未启用 mcp 能力组/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: /提案与策略/ }));
    expect(await screen.findByText('当前任务没有待审批的重规划提案。')).toBeInTheDocument();
    expect(plannerHost.calls.some((c) => c.path === '/api/tasks/L-cap-230/proposals?status=PENDING')).toBe(true);
    expect(plannerHost.calls.some((c) => c.path === '/mcp')).toBe(false);
    first.unmount();

    // 2) core-read + mcp (no planner): MCP proposals enabled, planner actions disabled
    const mcpHost = mockHost(
      baseAuthRoutes([...CORE_READ_CAPS, 'mcp'], {
        'POST /mcp': {
          body: { result: { structuredContent: { proposals: [] } } },
        },
      }),
    );
    renderPage('/workbench/L-cap-230?node=leaf-1', '/workbench/:taskId?', <WorkbenchPage />);
    const mcpActions = await screen.findByRole('region', { name: 'Planner 管理操作' });
    expect(within(mcpActions).getByRole('button', { name: '暂停派发' })).toBeEnabled();
    expect(within(mcpActions).getByRole('button', { name: '调整路由档位' })).toBeDisabled();
    expect(within(mcpActions).getByText(/当前 Host 未启用 planner 能力组/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: /提案与策略/ }));
    expect(await screen.findByText('当前任务没有待审批的重规划提案。')).toBeInTheDocument();
    expect(mcpHost.calls.some((c) => c.path === '/mcp')).toBe(true);
    expect(mcpHost.calls.some((c) => c.path.includes('/proposals'))).toBe(false);
  });
});

describe('Full capability deployment remains 100% intact', () => {
  it('enables agents polling on AccountPage and admin overview on AdminPage', async () => {
    writeStoredToken('tok-admin');
    const { calls } = mockHost(
      baseAuthRoutes(FULL_CAPS, {
        'GET /api/me/agents?activity=1': {
          body: { desired_count: 1, max_instances: 4, active_leases: 0, lease_limit: 4, agents: [] },
        },
        '/api/admin/overview': {
          body: {
            maintenance: { enabled: false },
            live: { runtime: { version: '4.2.0', server_time: 1_797_000_000 }, online: { total_nodes: 3 } },
          },
        },
      }),
    );

    const acc = renderPage('/account', '/account', <AccountPage />);
    // Wait for the report so a transient button cannot mask an account render failure.
    expect(await screen.findByRole('region', { name: 'GitHub 账号' })).toBeVisible();
    expect((await screen.findByText('活跃租约')).parentElement).toHaveTextContent('0 / 4');
    expect(await screen.findByRole('button', { name: '刷新活动' })).toBeInTheDocument();
    expect(calls.some((c) => c.path === '/api/me/agents?activity=1')).toBe(true);
    acc.unmount();

    renderPage('/admin', '/admin', <AdminPage />);
    expect(await screen.findByText('v4.2.0')).toBeInTheDocument();
    expect(calls.some((c) => c.path === '/api/admin/overview')).toBe(true);
  });
});
