import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../src/api/client';
import { SiteHeader } from '../src/components/SiteHeader';
import { ConfirmProvider, ToastProvider } from '../src/components/ui';
import { isMaintenanceError, isTransientReadError } from '../src/core/retry';
import { SessionProvider, writeStoredToken } from '../src/core/session';
import { taskNodeCounts, taskProgress } from '../src/features/workbench/utils';
import { AdminPage } from '../src/pages/AdminPage';
import { JoinPage } from '../src/pages/JoinPage';
import { WorkbenchPage } from '../src/pages/WorkbenchPage';
import { mockHost, type Route as MockRoute } from './helpers';

const V4_CAPABILITIES = [
  'admin_control',
  'cluster_live',
  'health',
  'mcp',
  'metrics',
  'models_tiers',
  'planner',
  'projects',
  'prover_agents',
  'runtime',
  'site_notices',
  'tasks',
  'verifiers',
];

function wrapApp(initialPath: string, element: React.ReactNode) {
  return render(
    <MemoryRouter initialEntries={[initialPath]}>
      <SessionProvider>
        <ToastProvider>
          <ConfirmProvider>
            <SiteHeader />
            <Routes>
              <Route path="/join" element={element} />
              <Route path="/workbench/:taskId" element={element} />
              <Route path="/admin" element={element} />
              <Route path="/" element={<div>home</div>} />
            </Routes>
          </ConfirmProvider>
        </ToastProvider>
      </SessionProvider>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  delete window.__PROOFMESH_CONFIG__;
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('v4.0.0 compatibility fixes', () => {
  it('enables role selector and Verifier section on /join for self-hosted 4.0.0 client bundles', async () => {
    mockHost({
      'GET /api/web/bootstrap': {
        body: {
          github_enabled: true,
          github_device_pat: true,
          github_username: null,
          github_bound: false,
          installer_origin: 'https://self-host.example',
          remote_verifier: true,
          capabilities: V4_CAPABILITIES,
        },
      },
      '/client-bundle.json': {
        body: {
          schema: 1,
          client_version: '4.0.0',
          files: { 'client.pyz': { sha256: 'a'.repeat(64), size: 65536 } },
        },
      },
    });

    wrapApp('/join', <JoinPage />);

    const wizard = screen.getByRole('region', { name: '一键接入向导' });
    expect(await within(wizard).findByRole('checkbox', { name: /Verifier/ })).toBeEnabled();
    expect(screen.getByRole('region', { name: '独立 Verifier 节点' })).toHaveTextContent('选择 4');
    /* Retired /patrol nav link is hidden when bootstrap.capabilities omits 'patrol'. */
    const nav = screen.getByRole('navigation', { name: '主导航' });
    expect(within(nav).queryByRole('link', { name: '巡检' })).not.toBeInTheDocument();
  });

  it('derives leaf progress and node metrics from task.nodes when v4 task detail omits counters', () => {
    const task = {
      status: 'ACTIVE',
      dispatch_enabled: true,
      catalogue_paused: false,
      nodes: [
        { node_id: 'root', parent_node_id: null, status: 'DECOMPOSED', statement: 't', depends_on: [] },
        { node_id: 'leaf-1', parent_node_id: 'root', status: 'VERIFIED', statement: 't1', depends_on: [] },
        { node_id: 'leaf-2', parent_node_id: 'root', status: 'OPEN', statement: 't2', depends_on: [] },
        { node_id: 'leaf-3', parent_node_id: 'root', status: 'LEASED', statement: 't3', depends_on: [] },
        {
          node_id: 'leaf-4',
          parent_node_id: 'root',
          status: 'NEEDS_REPLAN',
          dispatch_paused: true,
          statement: 't4',
          depends_on: [],
        },
        { node_id: 'pruned-1', parent_node_id: 'root', status: 'PRUNED', statement: 'tp', depends_on: [] },
      ],
    };

    expect(taskProgress(task)).toEqual({ verified: 1, total: 4, pct: 25 });
    expect(taskNodeCounts(task)).toEqual({ open: 1, leased: 1, needsReplan: 1, paused: 1 });
  });

  it('hides retired toolkit tab, falls back to MCP for notes, and handles retired merged/verifications 404 calmly', async () => {
    writeStoredToken('tok-prover');
    const v4Task = {
      task_id: 'L-v4-001',
      module_name: 'Goldbach.V4Task',
      status: 'ACTIVE',
      priority: 10,
      dispatch_enabled: true,
      tags: [],
      owner_planner: 'ada',
      nodes: [
        { node_id: 'n-root', parent_node_id: null, status: 'DECOMPOSED', statement: 'theorem r : True', depends_on: [] },
        { node_id: 'n-1', parent_node_id: 'n-root', status: 'VERIFIED', statement: 'theorem a : True', depends_on: [] },
        { node_id: 'n-2', parent_node_id: 'n-root', status: 'OPEN', statement: 'theorem b : True', depends_on: [] },
      ],
    };

    const { calls } = mockHost({
      'GET /api/web/bootstrap': {
        body: {
          github_enabled: true,
          github_device_pat: true,
          github_username: 'bob',
          github_bound: true,
          installer_origin: null,
          remote_verifier: true,
          capabilities: V4_CAPABILITIES,
        },
      },
      '/api/health': { body: { ok: true, role: 'prover', roles: ['prover'], member_id: 'bob' } },
      '/api/tasks': { body: [v4Task] },
      '/api/tasks/L-v4-001?include_proofs=0': { body: v4Task },
      '/api/tasks/L-v4-001?include_proofs=1': { body: v4Task },
      '/api/tasks/L-v4-001/merged': { status: 404, body: { error: 'route_not_taken_over' } },
      '/api/tasks/L-v4-001/notes': { body: { notes: [] } },
      'POST /api/tasks/L-v4-001/notes': { status: 404, body: { error: 'route_not_taken_over' } },
      'POST /mcp': {
        body: {
          jsonrpc: '2.0',
          id: 1,
          result: { content: [{ type: 'text', text: JSON.stringify({ ok: true, note_id: 9 }) }] },
        },
      },
      '/api/tasks/L-v4-001/verifications': { status: 404, body: { error: 'route_not_taken_over' } },
      '/api/tasks/L-v4-001/credits': {
        body: { contributors: [], attribution_markdown: '### ProofMesh attribution' },
      },
    });

    wrapApp('/workbench/L-v4-001', <WorkbenchPage />);

    /* Hero card derives 1 / 2 (50%) and 开放 1 from nodes. */
    const hero = await screen.findByRole('region', { name: '任务概览' });
    expect(within(hero).getByText('1 / 2 (50%)')).toBeInTheDocument();
    expect(within(hero).getByText('开放 1')).toBeInTheDocument();

    /* Toolkit sub-tab hidden when capabilities omits 'toolkit'. */
    expect(screen.queryByRole('tab', { name: /工具库检索/ })).not.toBeInTheDocument();

    /* Merged tab shows calm 403 banner when fallback task omits merged_source. */
    fireEvent.click(screen.getByRole('tab', { name: /合并证明/ }));
    expect(await screen.findByText('当前身份无权查看完整合并源码')).toBeInTheDocument();

    /* Notes tab falls back from 404 REST POST to MCP task_notes(action=post). */
    fireEvent.click(screen.getByRole('tab', { name: /笔记与公告/ }));
    fireEvent.change(await screen.findByLabelText(/内容/), { target: { value: 'MCP fallback note' } });
    fireEvent.click(screen.getByRole('button', { name: '发布笔记' }));
    await waitFor(() => {
      const mcpCall = calls.find((call) => call.method === 'POST' && call.path === '/mcp');
      expect(mcpCall?.body).toMatchObject({
        method: 'tools/call',
        params: {
          name: 'task_notes',
          arguments: { action: 'post', task_id: 'L-v4-001', kind: 'proof_idea', content: 'MCP fallback note' },
        },
      });
    });

    /* Verifications tab handles retired 404 calmly without hiding credits. */
    fireEvent.click(screen.getByRole('tab', { name: /验证与贡献/ }));
    expect(await screen.findByText(/当前 Host 已停用历史验证运行明细接口/)).toBeInTheDocument();
    expect(screen.getByText('贡献鸣谢文本（Markdown）')).toBeInTheDocument();
  });

  it('does not treat 503 host_maintenance as transient and allows AdminPage maintenance recovery', async () => {
    expect(isMaintenanceError(new ApiError('host_maintenance', { status: 503, path: '/api/health' }))).toBe(true);
    expect(isTransientReadError(new ApiError('host_maintenance', { status: 503, path: '/api/health' }))).toBe(false);
    expect(isTransientReadError(new ApiError('Service Unavailable', { status: 503, path: '/api/health' }))).toBe(true);

    let maintenance = true;
    const overviewPayload = {
      config: {
        reload_supported: false,
        goldbach_focus: {
          candidates: [],
          editable: false,
          overridden: false,
          value: { enabled: false, focus_limit: 0, mode: 'auto', task_ids: [] },
        },
        controls: [],
        deployment: [],
      },
      live: {
        runtime: { version: '4.0.0', server_time: 1797010610 },
        online: { total_nodes: 0, verifiers: { jobs: {} } },
        outcomes: { tasks_total: 0, tasks_active: 0, tasks_merged: 0 },
        alerts: [],
        workers: [],
      },
      broadcasts: { schedule: { mode: 'normal', generation: 0 }, notices: [], leases: [] },
      github: { deadline: null, requests: [], members: [], legacy: [], audit: [] },
      maintenance: { enabled: false },
    };

    const { calls } = mockHost({
      'GET /api/web/bootstrap': () =>
        maintenance
          ? { status: 503, body: { error: 'host_maintenance' } }
          : {
              body: {
                github_enabled: true,
                github_device_pat: true,
                github_username: 'ada',
                github_bound: true,
                installer_origin: null,
                capabilities: V4_CAPABILITIES,
              },
            },
      '/api/health': () =>
        maintenance
          ? { status: 503, body: { error: 'host_maintenance' } }
          : { body: { ok: true, role: 'admin', roles: ['admin'], member_id: 'ada' } },
      '/api/admin/overview': () =>
        maintenance ? { status: 503, body: { error: 'host_maintenance' } } : { body: overviewPayload },
      'POST /api/admin/maintenance': (init) => {
        const body = JSON.parse(String(init?.body)) as { enabled: boolean };
        maintenance = body.enabled;
        return { body: { enabled: maintenance } };
      },
    });

    wrapApp('/admin', <AdminPage />);

    expect(await screen.findByRole('heading', { name: '维护模式恢复' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '关闭维护模式' }));

    await waitFor(() => {
      expect(
        calls.some(
          (call) =>
            call.method === 'POST' &&
            call.path === '/api/admin/maintenance' &&
            (call.body as { enabled?: boolean })?.enabled === false,
        ),
      ).toBe(true);
    });
    expect(await screen.findByRole('tab', { name: '总览与运维' })).toBeInTheDocument();
  });

  it('skips retired admin invites, falls back on promote-verifier 404, handles retired health-events, and sends control.version', async () => {
    writeStoredToken('tok-admin');
    const now = Math.floor(Date.now() / 1000);
    const overview = {
      config: {
        reload_supported: false,
        goldbach_focus: {
          candidates: [],
          editable: false,
          overridden: false,
          value: { enabled: false, focus_limit: 0, mode: 'auto', task_ids: [] },
        },
        controls: [
          {
            key: 'planner_can_create_tasks',
            label: 'Planner 建题权限',
            help: '用于成员 Planner',
            value: true,
            startup: true,
            overridden: false,
            version: 7,
            boolean: true,
          },
        ],
        deployment: [],
      },
      live: {
        runtime: { version: '4.0.0', server_time: now },
        online: { total_nodes: 0, verifiers: { jobs: {} } },
        outcomes: { tasks_total: 0, tasks_active: 0, tasks_merged: 0 },
        alerts: [],
        workers: [],
      },
      broadcasts: {
        schedule: { mode: 'normal', generation: 1 },
        notices: [
          {
            id: 5,
            publisher: 'ada',
            body: 'scheduled pause',
            action: 'pause',
            delivered: 0,
            acknowledged: 0,
            starts_at: now + 3600,
          },
        ],
        leases: [],
      },
      github: {
        deadline: null,
        requests: [],
        members: [{ login: 'proofsmith', github_id: 4410, member_id: 'bob', roles: ['prover', 'draft_verifier'] }],
        legacy: [],
        audit: [],
      },
      maintenance: { enabled: false },
    };

    const routes: Record<string, MockRoute> = {
      'GET /api/web/bootstrap': {
        body: {
          github_enabled: true,
          github_device_pat: true,
          github_username: 'ada',
          github_bound: true,
          installer_origin: null,
          capabilities: V4_CAPABILITIES,
        },
      },
      '/api/health': { body: { ok: true, role: 'admin', roles: ['admin'], member_id: 'ada' } },
      '/api/admin/overview': { body: overview },
      '/api/admin/tokens': { body: [] },
      '/api/site-notices': { body: { notices: [] } },
      '/api/admin/settings': { status: 404, body: { error: 'not found' } },
      'POST /api/admin/settings': { body: { ok: true } },
      '/api/verifiers': { body: { verifier_mode: 'remote', jobs: {}, workers: [] } },
      '/api/admin/verifiers/health-events': { status: 404, body: { error: 'route_not_taken_over' } },
      'POST /api/admin/github/promote-verifier': { status: 404, body: { error: 'route_not_taken_over' } },
      'POST /api/admin/github': { body: { ok: true } },
    };

    const { calls } = mockHost(routes);
    wrapApp('/admin?tab=access', <AdminPage />);

    /* AccessTab skips GET /api/admin/invites when github_device_pat is true. */
    expect(await screen.findByText(/GitHub 设备流与个人访问令牌（PAT）模式/)).toBeInTheDocument();
    expect(calls.some((call) => call.path === '/api/admin/invites')).toBe(false);

    /* VerifiersTab shows calm hint for retired health-events when /api/verifiers succeeds. */
    fireEvent.click(screen.getByRole('tab', { name: '验证节点' }));
    expect(await screen.findByText(/当前 Host 已停用节点健康事件流与冷静期接口/)).toBeInTheDocument();

    /* GithubTab hides start_migration and falls back to POST /api/admin/github action=roles on 404. */
    fireEvent.click(screen.getByRole('tab', { name: 'GitHub 团队' }));
    expect(await screen.findByText(/GitHub 设备流与个人访问令牌（PAT）模式/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '启动 30 天过渡期' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '调整角色' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('验证算力角色'), { target: { value: 'trusted_verifier' } });
    fireEvent.click(within(dialog).getByRole('button', { name: '确认提升' }));
    await waitFor(() => {
      const rolesCall = calls.find((call) => call.method === 'POST' && call.path === '/api/admin/github');
      expect(rolesCall?.body).toEqual({
        action: 'roles',
        github_id: 4410,
        member_id: 'bob',
        roles: ['prover', 'trusted_verifier'],
      });
    });

    /* ConfigTab: scheduled non-inform notice cannot be revoked; ControlSettingCard sends expected: version. */
    fireEvent.click(screen.getByRole('tab', { name: '公告与设置' }));
    const noticesRegion = await screen.findByRole('region', { name: '现有公告列表' });
    expect(within(noticesRegion).getByText('scheduled pause')).toBeInTheDocument();
    expect(within(noticesRegion).getByRole('button', { name: '撤销' })).toBeDisabled();

    const controlCard = screen.getByText('Planner 建题权限').closest('article')!;
    fireEvent.click(within(controlCard).getByRole('switch'));
    fireEvent.click(within(controlCard).getByRole('button', { name: '应用' }));
    await waitFor(() => {
      const settingCall = calls.find((call) => call.method === 'POST' && call.path === '/api/admin/settings');
      expect(settingCall?.body).toEqual({
        key: 'planner_can_create_tasks',
        expected: 7,
        value: false,
      });
    });
  });
});
