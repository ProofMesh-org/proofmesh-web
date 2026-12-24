import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useLayoutEffect } from 'react';
import { renderToString } from 'react-dom/server';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AdminOverview, InviteRecord, TokenRecord } from '../src/api/types';
import { ConfirmProvider, ToastProvider } from '../src/components/ui';
import { useSession, SessionProvider, writeStoredToken } from '../src/core/session';
import { ConfigTab } from '../src/features/admin/ConfigTab';
import { GithubTab } from '../src/features/admin/GithubTab';
import { AdminPage } from '../src/pages/AdminPage';
import { mockHost, type Route as MockRoute } from './helpers';

const NOW = Math.floor(Date.now() / 1000);

function sampleOverview(overrides: Record<string, unknown> = {}) {
  return {
    maintenance: { enabled: false, updated_at: NOW - 300 },
    config: {
      metacognition: true,
      reload_status: 'applied',
      persistent: true,
      advanced_worker_authorization: true,
      controls: [
        {
          key: 'max_concurrency',
          label: '验证并发上限',
          help: '同时进行的 Lean 编译数',
          value: 4,
          startup: 2,
          overridden: true,
          min: 1,
          max: 32,
          integer: true,
        },
      ],
      deployment: [
        ['数据库', 'postgresql://host/pm', '命令行 --db'],
        ['公开大屏', true, '命令行 --public-live'],
      ],
      goldbach_focus: {
        registered: true,
        candidates: ['L-task-001', 'L-task-002'],
        editable: true,
        overridden: false,
        value: { enabled: true, focus_limit: 3, mode: 'auto', task_ids: ['L-task-001'] },
      },
    },
    live: {
      runtime: {
        version: '3.0.0-test',
        backend: 'lean',
        server_time: NOW,
        host_started_at: NOW - 7200,
        verify_runs_total: 200,
        verify_runs_passed: 184,
        verify_pass_rate_pct: 92.0,
        total_compile_seconds: 5400,
        total_active_minutes: 900,
      },
      online: {
        total_nodes: 14,
        role_counts: { planner: 2, prover: 8, verifier: 3, researcher: 1 },
        verifiers: {
          verifier_mode: 'remote',
          backend: 'lean',
          busy_slots: 2,
          total_slots: 8,
          online_workers: 2,
          jobs: { QUEUED: 3, CLAIMED: 2, DONE: 88, FAILED: 4, EXPIRED: 1 },
          capacity: { lean: { workers: 2, free_slots: 6, queued: 3 } },
          build_details: [
            {
              module: 'ProofMesh.Shared',
              status: 'READY',
              assigned_worker: 'worker-01',
              attempts: 1,
              waiting_jobs: 0,
              diagnostic: 'build ok',
            },
          ],
        },
      },
      outcomes: {
        tasks_total: 42,
        tasks_active: 30,
        tasks_merged: 12,
        open_nodes: 51,
        leased_nodes: 9,
        needs_replan_nodes: 2,
        verified_leaves: 310,
        accepted_decompositions: 45,
        verified_lines: 18400,
        pending_replan_proposals: 3,
      },
      alerts: [
        { code: 'NEEDS_REPLAN', message: '2 个节点连续失败，需要 Planner 复查。', severity: 'warning' },
      ],
      workers: [
        {
          worker_id: 'worker-01',
          status: 'ONLINE',
          trusted: true,
          trusted_dispatch: true,
          verification_checks: 12,
          environment_faults: 2,
          canary_passed: 3,
          canary_failed: 0,
          quarantined: false,
          active_jobs: 1,
          max_concurrency: 4,
          worker_version: '3.0.0',
          health_status: 'HEALTHY',
          cooldown_until: null,
          cooldown_reason: null,
          member_id: 'vera',
        },
        {
          worker_id: 'worker-02',
          status: 'ONLINE',
          trusted: false,
          active_jobs: 0,
          max_concurrency: 2,
          worker_version: '2.14.0',
          health_status: 'COOLDOWN',
          cooldown_until: NOW + 900,
          cooldown_reason: 'MANUAL',
          member_id: 'chen',
        },
        {
          worker_id: 'draft-deadbeef0001',
          status: 'QUARANTINED',
          trusted: false,
          trusted_dispatch: false,
          quarantined: true,
          quarantine_reason: 'CANARY_FALSE_PASS',
          canary_passed: 0,
          canary_failed: 1,
          active_jobs: 0,
          max_concurrency: 1,
          worker_version: '3.3.0',
          health_status: 'QUARANTINED',
          cooldown_until: null,
          cooldown_reason: null,
          member_id: 'mallory',
        },
      ],
    },
    gateway: {
      at: NOW - 120,
      jobs: [
        {
          task: 'L-task-001',
          account: 'proofmesh-gateway',
          state: 'accepted',
          version: 2,
          submission_id: 'sub_101',
          published_sha: 'abcdef1234567890abcdef1234567890abcdef12',
          diagnostic: null,
        },
      ],
    },
    broadcasts: {
      schedule: { mode: 'normal', generation: 4, task_id: null, deadline: null },
      notices: [
        {
          id: 1,
          publisher: 'ada',
          body: '今晚维护 Mathlib 依赖',
          audience: 'human',
          level: 'warning',
          public: true,
          action: 'inform',
          delivered: 10,
          acknowledged: 6,
          starts_at: NOW - 3600,
          expires_at: NOW + 86400,
          revoked_at: null,
        },
      ],
      leases: [],
    },
    github: {
      deadline: null,
      requests: [{ login: 'octocat', github_id: 583231, member_id: 'octo', roles: '["prover"]', request_id: 'req_7' }],
      members: [],
      legacy: [],
      audit: [],
    },
    ...overrides,
  };
}

function adminBaseRoutes(extra: Record<string, MockRoute> = {}): Record<string, MockRoute> {
  return {
    'GET /api/web/bootstrap': {
      body: { github_enabled: true, github_username: 'ada-lovelace', github_bound: true, installer_origin: null },
    },
    '/api/health': {
      body: { ok: true, role: 'admin', roles: ['admin', 'planner'], member_id: 'ada' },
    },
    '/api/admin/overview': { body: sampleOverview() },
    ...extra,
  };
}

function renderAdmin(initialPath = '/admin') {
  return render(
    <MemoryRouter initialEntries={[initialPath]}>
      <SessionProvider>
        <ToastProvider>
          <ConfirmProvider>
            <Routes>
              <Route path="/admin" element={<AdminPage />} />
              <Route path="/" element={<div>首页视图</div>} />
              <Route path="/account" element={<div>个人中心视图</div>} />
            </Routes>
          </ConfirmProvider>
        </ToastProvider>
      </SessionProvider>
    </MemoryRouter>,
  );
}

function renderConfigTab(
  overview: AdminOverview | null,
  options: { overviewReady?: boolean; overviewError?: Error | null } = {},
) {
  const overviewError = options.overviewError ?? null;
  const overviewReady = options.overviewReady ?? (overview !== null || overviewError !== null);
  function Harness() {
    const { setToken } = useSession();
    return (
      <>
        <button type="button" onClick={() => setToken('next-credential')}>
          刷新身份
        </button>
        <ConfigTab
          overview={overview}
          overviewReady={overviewReady}
          overviewError={overviewError}
          onRefreshOverview={() => {}}
        />
      </>
    );
  }
  return render(
    <SessionProvider>
      <ToastProvider>
        <ConfirmProvider>
          <Harness />
        </ConfirmProvider>
      </ToastProvider>
    </SessionProvider>,
  );
}

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('AdminPage access gate', () => {
  it.each([null, 'named-planner'])('distinguishes Host credentials from named planners (%s)', async (memberId) => {
    writeStoredToken('pm_mock_planner');
    const { calls } = mockHost(adminBaseRoutes({
      'GET /api/web/bootstrap': { body: { github_enabled: false } },
      '/api/health': { body: { ok: true, role: 'planner', roles: ['planner'], member_id: memberId } },
    }));
    renderAdmin();
    if (memberId === null) {
      await waitFor(() => expect(calls.some((call) => call.path === '/api/admin/overview')).toBe(true));
    } else {
      expect(await screen.findByText('403 · 权限不足')).toBeInTheDocument();
      expect(calls.some((call) => call.path.startsWith('/api/admin/'))).toBe(false);
    }
  });

  it('blocks non-admin members with a 403 gate and never calls /api/admin/* endpoints', async () => {
    const { calls } = mockHost({
      'GET /api/web/bootstrap': {
        body: { github_enabled: true, github_username: 'proofsmith', github_bound: true, installer_origin: null },
      },
      '/api/health': { body: { ok: true, role: 'prover', roles: ['prover'], member_id: 'bob' } },
    });

    renderAdmin('/admin');

    expect(await screen.findByText('403 · 权限不足')).toBeInTheDocument();
    expect(screen.getByText('当前账号没有管理员权限')).toBeInTheDocument();
    expect(screen.getByText(/bob/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '返回首页' })).toHaveAttribute('href', '/');
    expect(calls.some((call) => call.path.startsWith('/api/admin'))).toBe(false);
  });

  it('shows sign-in guidance for anonymous visitors without firing admin requests', async () => {
    const { calls } = mockHost({
      'GET /api/web/bootstrap': {
        body: { github_enabled: true, github_username: null, github_bound: false, installer_origin: null },
      },
    });

    renderAdmin('/admin');

    expect(await screen.findByText('请使用管理员身份登录')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /使用 GitHub 登录/ })).toHaveAttribute('href', '/auth/github/start');
    expect(screen.getByRole('link', { name: '返回首页' })).toHaveAttribute('href', '/');
    expect(calls.some((call) => call.path.startsWith('/api/admin'))).toBe(false);
  });

  it('shows token sign-in and missing credential warning when GitHub login is disabled', async () => {
    const { calls } = mockHost({
      'GET /api/web/bootstrap': {
        body: {
          github_enabled: false,
          github_username: null,
          github_bound: false,
          installer_origin: null,
          admin_credential_configured: false,
        },
      },
    });

    renderAdmin('/admin');

    expect(await screen.findByText(/当前 Host 尚未配置管理凭据/)).toBeInTheDocument();
    expect(screen.getByLabelText('管理员令牌')).toBeInTheDocument();
    expect(calls.some((call) => call.path.startsWith('/api/admin'))).toBe(false);
  });
});

describe('Tab 1: Overview & operations', () => {
  it('uses the same reported capacity fields as the monitor', async () => {
    const overview = sampleOverview();
    const verifiers = {
      ...overview.live.online.verifiers,
      capacity: {
        L1: { reported: true, workers: 2, free_slots: 0, queued: 0, queue_reported: false },
        L2: { reported: false, workers: 0, free_slots: 0, queued: 0, queue_reported: false },
      },
    };
    const live = { ...overview.live, online: { ...overview.live.online, verifiers } };
    mockHost(adminBaseRoutes({ '/api/admin/overview': { body: { ...overview, live } } }));
    renderAdmin('/admin?tab=overview');
    const table = within(await screen.findByRole('table', { name: '各验证能力容量' }));
    expect(table.getByRole('row', { name: 'L1 2 0 —' })).toBeVisible();
    expect(table.getByRole('row', { name: 'L2 未上报 —' })).toBeVisible();
  });

  it('renders overview metrics, toggles maintenance with {enabled} after confirm, and triggers hot reload', async () => {
    let maintEnabled = false;
    const { calls } = mockHost(
      adminBaseRoutes({
        '/api/admin/overview': () => ({
          body: sampleOverview({
            config: {
              ...sampleOverview().config,
              reload_supported: true,
              reload_status: 'applied',
            },
            maintenance: { enabled: maintEnabled, updated_at: NOW },
          }),
        }),
        'POST /api/admin/maintenance': (init) => {
          const parsed = JSON.parse(String(init?.body)) as { enabled: boolean };
          maintEnabled = parsed.enabled;
          return { body: { enabled: maintEnabled, updated_at: NOW } };
        },
        'POST /api/admin/reload': { body: { ok: true, reload_status: 'applied', reloads: 2 } },
      }),
    );

    renderAdmin('/admin?tab=overview');

    expect(await screen.findByText('v3.0.0-test')).toBeInTheDocument();
    expect(screen.getByText('ProofMesh.Shared')).toBeInTheDocument();
    expect(screen.getByText('2 个节点连续失败，需要 Planner 复查。')).toBeInTheDocument();
    expect(screen.getByText(/待审批 GitHub 绑定申请（1 条）/)).toBeInTheDocument();

    /* Maintenance mode toggle: confirm modal -> POST { enabled: true } */
    fireEvent.click(screen.getByRole('button', { name: '开启维护模式' }));
    const confirmDialog = await screen.findByRole('dialog');
    fireEvent.click(within(confirmDialog).getByRole('button', { name: '确认开启维护' }));

    await waitFor(() => {
      const maintCall = calls.find((c) => c.method === 'POST' && c.path === '/api/admin/maintenance');
      expect(maintCall?.body).toEqual({ enabled: true });
    });
    expect(await screen.findByText('维护模式已开启', { selector: '.badge' })).toBeInTheDocument();

    /* Hot config reload: confirm modal -> POST /api/admin/reload */
    fireEvent.click(screen.getByRole('button', { name: '热重载配置' }));
    const reloadDialog = await screen.findByRole('dialog');
    fireEvent.click(within(reloadDialog).getByRole('button', { name: '确认重载' }));

    await waitFor(() => {
      expect(calls.some((c) => c.method === 'POST' && c.path === '/api/admin/reload')).toBe(true);
    });
    const reloadMessages = await screen.findAllByText(/配置热重载完成：已载入（累计第 2 次）/);
    expect(reloadMessages.length).toBeGreaterThanOrEqual(2);
  });

  it('falls back to overview on invalid ?tab and switches tabs via SubTabs', async () => {
    mockHost(
      adminBaseRoutes({
        '/api/admin/invites': { body: [] },
        '/api/admin/tokens': { body: [] },
      }),
    );

    renderAdmin('/admin?tab=unknown-tab');

    expect(await screen.findByText('v3.0.0-test')).toBeInTheDocument();
    const accessTab = screen.getByRole('tab', { name: '邀请与令牌' });
    fireEvent.click(accessTab);
    expect(accessTab).toHaveAttribute('aria-selected', 'true');
    expect(await screen.findByRole('heading', { name: '生成新邀请码' })).toBeInTheDocument();
  });

  it('hides hot reload button for pure Rust pm-host (reload_supported false or omitted)', async () => {
    mockHost(
      adminBaseRoutes({
        '/api/admin/overview': () => ({
          body: sampleOverview({
            config: {
              ...sampleOverview().config,
              reload_supported: false,
              reload_status: 'unsupported',
            },
          }),
        }),
      }),
    );

    renderAdmin('/admin?tab=overview');
    expect(await screen.findByText('v3.0.0-test')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '热重载配置' })).not.toBeInTheDocument();
    expect(screen.getByText(/当前纯 Rust pm-host 不支持运行期热重载/)).toBeInTheDocument();
    expect(screen.getByText('需重启生效')).toBeInTheDocument();
  });

  it('disables hot reload gracefully when POST /api/admin/reload answers 501 or 404', async () => {
    mockHost(
      adminBaseRoutes({
        '/api/admin/overview': () => ({
          body: sampleOverview({
            config: {
              ...sampleOverview().config,
              reload_supported: true,
              reload_status: 'applied',
            },
          }),
        }),
        'POST /api/admin/reload': { status: 501, body: { error: 'reload_not_supported' } },
      }),
    );

    renderAdmin('/admin?tab=overview');
    expect(await screen.findByText('v3.0.0-test')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '热重载配置' }));
    const reloadDialog = await screen.findByRole('dialog');
    fireEvent.click(within(reloadDialog).getByRole('button', { name: '确认重载' }));

    await waitFor(() => {
      expect(screen.queryByRole('button', { name: '热重载配置' })).not.toBeInTheDocument();
    });
    const notices = await screen.findAllByText(/当前 Host 不支持配置热重载/);
    expect(notices.length).toBeGreaterThanOrEqual(1);
  });

  it('renders clear capability-group hint when GET /api/admin/overview or /api/verifiers answers 404', async () => {
    mockHost(
      adminBaseRoutes({
        '/api/admin/overview': { status: 404, body: { error: 'route_not_taken_over' } },
        '/api/verifiers': { status: 404, body: { error: 'route_not_taken_over' } },
        '/api/admin/verifiers/health-events': { status: 404, body: { error: 'route_not_taken_over' } },
      }),
    );

    renderAdmin('/admin?tab=overview');
    expect(await screen.findByText(/当前 Host 未启用管理概览能力组/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: '验证节点' }));
    expect(await screen.findByText(/当前 Host 未启用验证池能力组（verifiers，GET \/api\/verifiers 返回 404）/)).toBeInTheDocument();
  });
});

describe('Admin panel error boundary', () => {
  it('contains a crashing tab and resets the boundary when switching away and back', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const base = sampleOverview();
    const badOverview = sampleOverview({ config: { ...base.config, controls: [null] } });
    mockHost(adminBaseRoutes({ '/api/admin/overview': { body: badOverview } }));
    renderAdmin('/admin?tab=config');
    expect(await screen.findByText(/管理员控制台内容渲染失败/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: '邀请与令牌' }));
    await waitFor(() => expect(screen.queryByText(/管理员控制台内容渲染失败/)).toBeNull());
    fireEvent.click(screen.getByRole('tab', { name: '公告与设置' }));
    expect(await screen.findByText(/管理员控制台内容渲染失败/)).toBeInTheDocument();
  });
});

describe('Tab 2: Invites & tokens (web#78)', () => {
  const sampleInvites: InviteRecord[] = [
    {
      invite_id: 'inv_alpha01',
      code_hint: 'pmi_…ha01',
      role: 'prover',
      roles: ['prover'],
      max_uses: 20,
      uses_count: 2,
      expires_at: NOW + 86400,
      created_by: 'ada',
      created_at: NOW - 86400,
      revoked_at: null,
      note: '第一批成员',
      active: true,
    },
    {
      invite_id: 'inv_beta02',
      code_hint: 'pmi_…ta02',
      role: 'planner',
      roles: ['planner'],
      max_uses: 1,
      uses_count: 0,
      expires_at: NOW + 3600,
      created_by: 'ada',
      created_at: NOW - 7200,
      revoked_at: null,
      note: '高级链接',
      active: true,
    },
  ];

  const sampleTokens: TokenRecord[] = [
    {
      token_id: 'tok_dyn1',
      token_hint: 'pm_…c0d1',
      member_id: 'chen',
      role: 'prover',
      roles: ['prover'],
      active: true,
      source: 'dynamic',
      created_at: NOW - 86400,
      invite_id: 'inv_alpha01',
    },
    {
      token_id: 'tok_dyn2',
      token_hint: 'pm_…e2f3',
      participant_worker_id: 'draft-test-02',
      member_id: 'eli',
      role: 'verifier',
      roles: ['verifier'],
      active: true,
      source: 'dynamic',
      created_at: NOW - 7200,
      invite_id: null,
    },
    {
      token_id: null,
      token_hint: 'static',
      member_id: 'ada',
      role: 'admin',
      roles: ['admin', 'verifier'],
      active: true,
      source: 'static',
      created_at: null,
      invite_id: null,
    },
  ];

  it('creates an invite (201) with one-time secret card, revokes invite, filters tokens+invites with web#78 rules, handles trust/revoke and token_id=null', async () => {
    const invites = [...sampleInvites];
    const tokens = sampleTokens.map((t) => ({ ...t, roles: [...t.roles] }));

    const { calls } = mockHost(
      adminBaseRoutes({
        '/api/admin/invites': () => ({ body: invites }),
        '/api/admin/tokens': () => ({ body: tokens }),
        'POST /api/admin/invites': () => ({
          status: 201,
          body: {
            invite_id: 'inv_new01',
            code: 'pmi_secret_once_9999',
            code_hint: 'pmi_…9999',
            role: 'prover',
            roles: ['prover'],
            max_uses: 5,
            uses_count: 0,
            expires_at: NOW + 3600 * 12,
            created_by: 'ada',
            created_at: NOW,
            revoked_at: null,
            note: '测试批',
            active: true,
            url: '/join#invite?code=pmi_secret_once_9999&scope=prover',
          },
        }),
        'POST /api/admin/invites/inv_beta02/revoke': () => {
          invites[1] = { ...invites[1], active: false, revoked_at: NOW };
          return { body: invites[1] };
        },
        'POST /api/admin/tokens/tok_dyn2/trust': (init) => {
          const { trusted } = JSON.parse(String(init?.body)) as { trusted: boolean };
          tokens[1].roles = trusted ? ['verifier', 'trusted_verifier'] : ['verifier'];
          return { body: tokens[1] };
        },
        'POST /api/admin/tokens/tok_dyn1/revoke': () => {
          tokens[0].active = false;
          return { body: tokens[0] };
        },
      }),
    );

    renderAdmin('/admin?tab=access');

    /* Wait for tables to populate */
    expect(await screen.findByText('pmi_…ha01')).toBeInTheDocument();
    expect(screen.getByText('pm_…e2f3')).toBeInTheDocument();

    const scopes = within(screen.getByRole('group', { name: '邀请码角色' }));
    expect(scopes.getAllByRole('radio')).toHaveLength(2);
    fireEvent.click(scopes.getByRole('radio', { name: /Planner/ }));
    expect(screen.getByLabelText('最大使用次数')).toHaveValue(1);
    expect(scopes.getByRole('radio', { name: /Prover/ })).not.toBeChecked();
    fireEvent.click(scopes.getByRole('radio', { name: /Prover/ }));
    fireEvent.change(screen.getByLabelText('备注'), { target: { value: '成'.repeat(81) } });
    fireEvent.click(screen.getByRole('button', { name: '生成邀请码' }));
    expect(await screen.findByText(/备注不能超过 240/)).toBeInTheDocument();

    /* Create invite (201) -> shows one-time secret card + full join URL + CopyButton */
    fireEvent.change(screen.getByLabelText('最大使用次数'), { target: { value: '5' } });
    fireEvent.change(screen.getByLabelText('有效期（小时）'), { target: { value: '12' } });
    fireEvent.change(screen.getByLabelText('备注'), { target: { value: '测试批' } });
    fireEvent.click(screen.getByRole('button', { name: '生成邀请码' }));

    expect(await screen.findByText('pmi_secret_once_9999')).toBeInTheDocument();
    const issued = calls.filter((c) => c.method === 'POST' && c.path === '/api/admin/invites');
    expect(issued.map((c) => c.body)).toEqual([
      { role: 'prover', roles: ['prover'], max_uses: 5, expires_hours: 12, note: '测试批' },
    ]);
    expect(screen.getByText(/\/join#invite\?code=pmi_secret_once_9999&scope=prover/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '复制邀请码' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '复制邀请链接' })).toBeInTheDocument();

    /* Static token with token_id === null must have disabled action buttons */
    const tokensRegion = screen.getByRole('region', { name: '成员令牌列表' });
    const adaRow = within(tokensRegion).getByText('ada').closest('tr')!;
    const adaButtons = within(adaRow).getAllByRole('button');
    expect(adaButtons.length).toBeGreaterThanOrEqual(2);
    for (const btn of adaButtons) {
      expect(btn).toBeDisabled();
    }

    /* Toggle trust on dynamic verifier token eli */
    expect(within(tokensRegion).getByText('参与者 ID draft-test-02')).toBeVisible();
    const eliRow = within(tokensRegion).getByText('eli').closest('tr')!;
    fireEvent.click(within(eliRow).getByRole('button', { name: '设为可信算力' }));
    await waitFor(() => {
      const trustCall = calls.find((c) => c.path === '/api/admin/tokens/tok_dyn2/trust');
      expect(trustCall?.body).toEqual({ trusted: true });
    });

    const searchInput = screen.getByRole('searchbox', { name: '按成员 ID 搜索令牌' });
    const inviteInput = screen.getByRole('searchbox', { name: '按兑换成员 ID 搜索邀请码' });
    fireEvent.change(searchInput, { target: { value: '  CHeN  ' } });

    const invitesRegion = screen.getByRole('region', { name: '邀请码列表' });
    expect(within(invitesRegion).getByText('pmi_…ta02')).toBeInTheDocument();
    fireEvent.change(inviteInput, { target: { value: ' ChE ' } });
    expect(within(invitesRegion).getByText('pmi_…ha01')).toBeInTheDocument();
    expect(within(invitesRegion).queryByText('pmi_…ta02')).not.toBeInTheDocument();
    expect(within(tokensRegion).getByText('chen')).toBeInTheDocument();
    expect(within(tokensRegion).queryByText('eli')).not.toBeInTheDocument();

    /* Refresh preserves active filter */
    fireEvent.click(screen.getByRole('button', { name: '刷新列表' }));
    expect(searchInput).toHaveValue('  CHeN  ');
    expect(within(tokensRegion).queryByText('eli')).not.toBeInTheDocument();

    /* Clear button clears filter AND returns focus to search input */
    fireEvent.click(screen.getByRole('button', { name: '清空按成员 ID 搜索令牌' }));
    expect(searchInput).toHaveValue('');
    expect(searchInput).toHaveFocus();
    expect(inviteInput).toHaveValue(' ChE ');
    fireEvent.click(screen.getByRole('button', { name: '清空按兑换成员 ID 搜索邀请码' }));
    expect(inviteInput).toHaveFocus();
    expect(within(invitesRegion).getByText('pmi_…ta02')).toBeInTheDocument();

    /* Revoke invite via confirm */
    const betaRow = within(invitesRegion).getByText('pmi_…ta02').closest('tr')!;
    fireEvent.click(within(betaRow).getByRole('button', { name: '撤销' }));
    const inviteDialog = await screen.findByRole('dialog');
    fireEvent.click(within(inviteDialog).getByRole('button', { name: '确认撤销' }));
    await waitFor(() => {
      expect(calls.some((c) => c.method === 'POST' && c.path === '/api/admin/invites/inv_beta02/revoke')).toBe(true);
    });

    /* Revoke dynamic token via confirm */
    const chenRow = within(tokensRegion).getByText('chen').closest('tr')!;
    fireEvent.click(within(chenRow).getByRole('button', { name: '撤销令牌' }));
    const tokenDialog = await screen.findByRole('dialog');
    fireEvent.click(within(tokenDialog).getByRole('button', { name: '确认撤销' }));
    await waitFor(() => {
      expect(calls.some((c) => c.method === 'POST' && c.path === '/api/admin/tokens/tok_dyn1/revoke')).toBe(true);
    });
  });
});

describe('Tab 3: Notices & settings (409 conflict, contract-only payloads)', () => {
  it('publishes and revokes notices, handles versioned setting 409 conflict, and never posts the retired override payload', async () => {
    let settingState = { value: true, startup: true, overridden: false, version: 0 };

    const { calls } = mockHost(
      adminBaseRoutes({
        '/api/site-notices': {
          body: {
            notices: [{ id: 1, body: '今晚维护 Mathlib 依赖', level: 'warning', audience: 'human', public: true }],
          },
        },
        '/api/admin/settings': () => ({ body: { planner_can_create_tasks: { ...settingState } } }),
        'POST /api/admin/notices': (init) => {
          const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
          return {
            body: { id: 2, publisher: 'ada', created_at: NOW, ...body },
          };
        },
        'POST /api/admin/notices/revoke': { body: { revoked: 1 } },
        'POST /api/admin/settings': (init) => {
          const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
          if (body.key === 'planner_can_create_tasks') {
            if (body.expected !== settingState.version) {
              return { status: 409, body: { error: 'setting changed; reload and retry' } };
            }
            settingState = {
              value: Boolean(body.value),
              startup: true,
              overridden: true,
              version: Number(body.expected) + 1,
            };
            return { body: { ...settingState } };
          }
          return { body: { ok: true } };
        },
      }),
    );

    renderAdmin('/admin?tab=config');

    /* Wait for settings & notices */
    expect(await screen.findByText('允许 Planner 创建任务')).toBeInTheDocument();
    expect(screen.getByText('今晚维护 Mathlib 依赖')).toBeInTheDocument();

    /* Publish notice */
    fireEvent.change(screen.getByLabelText('公告正文'), { target: { value: '新版验证节点已上线' } });
    fireEvent.click(screen.getByRole('button', { name: '发布公告' }));
    await waitFor(() => {
      const pub = calls.find((c) => c.method === 'POST' && c.path === '/api/admin/notices');
      expect(pub?.body).toMatchObject({ audience: 'human', level: 'info', action: 'inform', body: '新版验证节点已上线' });
      expect(typeof (pub?.body as Record<string, unknown>).request_key).toBe('string');
    });

    /* Revoke existing notice #1 */
    const noticesRegion = screen.getByRole('region', { name: '现有公告列表' });
    fireEvent.click(within(noticesRegion).getByRole('button', { name: '撤销' }));
    const revokeDialog = await screen.findByRole('dialog');
    fireEvent.click(within(revokeDialog).getByRole('button', { name: '确认撤销' }));
    await waitFor(() => {
      const rev = calls.find((c) => c.method === 'POST' && c.path === '/api/admin/notices/revoke');
      expect(rev?.body).toEqual({ notice_id: 1 });
    });

    /* Trigger 409 conflict on versioned setting planner_can_create_tasks */
    const settingCard = screen.getByText('planner_can_create_tasks').closest('article')!;
    const toggle = within(settingCard).getByRole('switch');
    fireEvent.click(toggle);
    fireEvent.change(screen.getByLabelText('公告正文'), { target: { value: '未发布的通知' } });
    fireEvent.click(screen.getByRole('tab', { name: /GitHub 团队/ }));
    expect(await screen.findByText(/2 项未保存/)).toBeVisible();
    settingState = { value: false, startup: true, overridden: true, version: 1 };
    fireEvent.click(screen.getByRole('tab', { name: '公告与设置' }));
    expect(await within(settingCard).findByText('v1')).toBeVisible();
    expect(screen.getByLabelText('公告正文')).toHaveValue('未发布的通知');
    fireEvent.click(within(settingCard).getByRole('button', { name: '保存设置' }));

    await waitFor(() => {
      const req = calls.find(
        (c) => c.method === 'POST' && c.path === '/api/admin/settings' && (c.body as Record<string, unknown>).key === 'planner_can_create_tasks',
      );
      expect(req?.body).toEqual({ key: 'planner_can_create_tasks', expected: 0, value: false });
    });

    expect(await within(settingCard).findByText(/409 冲突/)).toBeInTheDocument();

    /* Click one-click reload button -> fetches v1 and allows clean save with expected: 1 */
    fireEvent.click(within(settingCard).getByRole('button', { name: '刷新重载' }));
    expect(await within(settingCard).findByText('v1')).toBeInTheDocument();

    fireEvent.click(within(settingCard).getByRole('switch'));
    fireEvent.click(within(settingCard).getByRole('button', { name: '保存设置' }));
    await waitFor(() => {
      const retryReq = calls
        .filter((c) => c.method === 'POST' && c.path === '/api/admin/settings')
        .find((c) => (c.body as Record<string, unknown>).expected === 1);
      expect(retryReq?.body).toEqual({ key: 'planner_can_create_tasks', expected: 1, value: true });
    });

    /* Engine 3.1.0 removed the retired member-override form. The console must
       not render it or submit its legacy {key, member_id, value} payload. */
    expect(screen.queryByRole('region', { name: '高级 Worker 成员覆盖' })).not.toBeInTheDocument();
    expect(screen.queryByText('advanced_worker_overrides')).not.toBeInTheDocument();
    const settingCalls = calls.filter((c) => c.method === 'POST' && c.path === '/api/admin/settings');
    expect(settingCalls.length).toBeGreaterThan(0);
    expect(settingCalls.every((c) => {
      const body = c.body as Record<string, unknown>;
      return Object.keys(body).sort().join(',') === 'expected,key,value';
    })).toBe(true);
  });
});

describe('Tab 3 hardening: settings shapes & notices resilience', () => {
  function configHost(extra: Record<string, MockRoute> = {}) {
    return mockHost({
      'GET /api/web/bootstrap': {
        body: { github_enabled: true, github_username: 'ada', github_bound: true, installer_origin: null },
      },
      '/api/health': { body: { ok: true, role: 'admin', roles: ['admin'], member_id: 'ada' } },
      '/api/admin/overview': { body: sampleOverview() },
      '/api/admin/settings': {
        body: { planner_can_create_tasks: { value: false, startup: true, overridden: true, version: 1 } },
      },
      ...extra,
    });
  }

  const overviewWithoutNotices = () => {
    const base = sampleOverview();
    return {
      ...base,
      broadcasts: {
        schedule: { mode: 'normal', generation: 4, task_id: null, deadline: null },
        notices: [],
        leases: [],
      },
    };
  };

  it('ignores a retired advanced_worker_overrides entry from both settings response shapes', async () => {
    const overview = sampleOverview();
    const controls = overview.config.controls as unknown as Array<Record<string, unknown>>;
    controls.push({
      key: 'advanced_worker_overrides',
      label: '高级 Worker 覆盖',
      help: 'Engine 3.1.0 removed this setting',
      value: {},
      startup: {},
      overridden: false,
      json: true,
    });
    configHost({
      '/api/admin/overview': { body: overview },
      '/api/admin/settings': {
        body: {
          planner_can_create_tasks: { value: true, startup: true, overridden: false, version: 0 },
          advanced_worker_overrides: { value: { bob: true }, startup: {}, overridden: true },
        },
      },
      '/api/site-notices': { body: { notices: [], next_cursor: 0 } },
    });
    renderAdmin('/admin?tab=config');
    expect(await screen.findByText('运行时设置')).toBeInTheDocument();
    expect(await screen.findByText('验证并发上限')).toBeInTheDocument();
    expect(screen.queryByText('advanced_worker_overrides')).toBeNull();
    expect(screen.queryByText('高级 Worker 覆盖')).toBeNull();
  });

  it('treats a minimal {version:null} snapshot as a config snapshot, not a settings map', async () => {
    configHost({
      '/api/site-notices': { body: { notices: [], next_cursor: 0 } },
      '/api/admin/settings': { body: { version: null } },
    });
    renderAdmin('/admin?tab=config');
    expect(await screen.findByText('运行时设置')).toBeInTheDocument();
    expect(await screen.findByText('验证并发上限')).toBeInTheDocument();
    expect(screen.queryByText('version')).toBeNull();
    expect(screen.queryByText(/已跳过 \d+ 项数据格式异常的运行时设置/)).toBeNull();
  });

  it('treats a minimal {version:7} snapshot as a config snapshot, not a settings map', async () => {
    configHost({
      '/api/site-notices': { body: { notices: [], next_cursor: 0 } },
      '/api/admin/settings': { body: { version: 7 } },
    });
    renderAdmin('/admin?tab=config');
    expect(await screen.findByText('运行时设置')).toBeInTheDocument();
    expect(await screen.findByText('验证并发上限')).toBeInTheDocument();
    expect(screen.queryByText('version')).toBeNull();
    expect(screen.queryByText(/已跳过 \d+ 项数据格式异常的运行时设置/)).toBeNull();
  });

  it('treats a minimal {goldbach_focus} snapshot as a config snapshot', async () => {
    configHost({
      '/api/site-notices': { body: { notices: [], next_cursor: 0 } },
      '/api/admin/settings': {
        body: { goldbach_focus: { editable: false, registered: false, candidates: [], overridden: false } },
      },
    });
    renderAdmin('/admin?tab=config');
    expect(await screen.findByText('运行时设置')).toBeInTheDocument();
    expect(await screen.findByText('验证并发上限')).toBeInTheDocument();
    expect(screen.queryByText('goldbach_focus')).toBeNull();
    expect(screen.queryByText(/已跳过 \d+ 项数据格式异常的运行时设置/)).toBeNull();
  });

  it('treats a minimal {persistent,metacognition} snapshot as a config snapshot', async () => {
    configHost({
      '/api/site-notices': { body: { notices: [], next_cursor: 0 } },
      '/api/admin/settings': { body: { persistent: true, metacognition: false } },
    });
    renderAdmin('/admin?tab=config');
    expect(await screen.findByText('运行时设置')).toBeInTheDocument();
    expect(await screen.findByText('验证并发上限')).toBeInTheDocument();
    expect(screen.queryByText('persistent')).toBeNull();
    expect(screen.queryByText('metacognition')).toBeNull();
    expect(screen.queryByText(/已跳过 \d+ 项数据格式异常的运行时设置/)).toBeNull();
  });

  it('drops null / non-object settings entries but keeps valid versioned ones', async () => {
    configHost({
      '/api/site-notices': { body: { notices: [], next_cursor: 0 } },
      '/api/admin/settings': {
        body: {
          planner_can_create_tasks: { value: false, startup: true, overridden: true, version: 3 },
          broken: null,
        },
      },
    });
    renderAdmin('/admin?tab=config');
    expect(await screen.findByText('允许 Planner 创建任务')).toBeInTheDocument();
    expect(screen.queryByText('broken')).toBeNull();
    expect(screen.queryByText('version')).toBeNull();
  });

  it('shows the settings read error without taking the panel down', async () => {
    configHost({
      '/api/site-notices': { body: { notices: [], next_cursor: 0 } },
      '/api/admin/settings': { status: 500, body: { error: 'settings boom' } },
    });
    renderAdmin('/admin?tab=config');
    expect(await screen.findByText(/读取运行时设置失败/)).toBeInTheDocument();
    expect(screen.getByText(/settings boom/)).toBeInTheDocument();
    expect(screen.getByText('站点公告与调度广播')).toBeInTheDocument();
  });

  it('keeps overview notices visible during an authEpoch reset', async () => {
    configHost({
      '/api/site-notices': {
        body: { notices: [{ id: 2, body: '站点公告', level: 'info', starts_at: NOW }], next_cursor: 2 },
      },
    });
    renderConfigTab(sampleOverview() as unknown as AdminOverview);
    expect(await screen.findByText('站点公告')).toBeInTheDocument();
    expect(screen.getByText('今晚维护 Mathlib 依赖')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '刷新身份' }));
    /* The overview row must survive the query reset; the site row is refetched. */
    expect(screen.getByText('今晚维护 Mathlib 依赖')).toBeInTheDocument();
    expect(screen.queryByText('读取公告失败')).toBeNull();
    await waitFor(() => expect(screen.queryByText('站点公告')).not.toBeNull());
  });

  it('keeps rows and shows a non-blocking hint when site notices fail', async () => {
    configHost({
      '/api/site-notices': { status: 500, body: { error: 'site down' } },
    });
    renderConfigTab(sampleOverview() as unknown as AdminOverview);
    expect(await screen.findByText('今晚维护 Mathlib 依赖')).toBeInTheDocument();
    expect(await screen.findByText(/站点公告读取失败/)).toBeInTheDocument();
    expect(screen.getByText(/当前仅显示管理员概览中的公告/)).toBeInTheDocument();
    expect(screen.getByText(/site down/)).toBeInTheDocument();
    expect(screen.queryByText(/读取公告失败/)).toBeNull();
  });

  it('shows the blocking error when neither source has notices', async () => {
    configHost({
      '/api/site-notices': { status: 500, body: { error: 'site down' } },
    });
    renderConfigTab(null);
    expect(await screen.findByText(/读取公告失败/)).toBeInTheDocument();
  });

  it('renders the empty state when both sources are empty', async () => {
    const overview = sampleOverview({
      broadcasts: {
        schedule: { mode: 'normal', generation: 4, task_id: null, deadline: null },
        notices: [],
        leases: [],
      },
    });
    configHost({ '/api/site-notices': { body: { notices: [], next_cursor: 0 } } });
    renderConfigTab(overview as unknown as AdminOverview);
    expect(await screen.findByText('暂无公告')).toBeInTheDocument();
  });

  it('tolerates non-array notice payloads without unmounting the panel', async () => {
    configHost({ '/api/site-notices': { body: { notices: {} } } });
    renderConfigTab(sampleOverview() as unknown as AdminOverview);
    expect(await screen.findByText('站点公告与调度广播')).toBeInTheDocument();
    expect(await screen.findByText('今晚维护 Mathlib 依赖')).toBeInTheDocument();
  });

  it('tolerates a non-object settings payload', async () => {
    configHost({
      '/api/site-notices': { body: { notices: [], next_cursor: 0 } },
      '/api/admin/settings': { body: [] },
    });
    renderAdmin('/admin?tab=config');
    expect(await screen.findByText('运行时设置')).toBeInTheDocument();
    expect(await screen.findByText('验证并发上限')).toBeInTheDocument();
  });

  it('keeps a valid settings map whose keys collide with snapshot marker names', async () => {
    configHost({
      '/api/site-notices': { body: { notices: [], next_cursor: 0 } },
      '/api/admin/settings': {
        body: {
          persistent: { value: true, startup: true, overridden: false, version: 1 },
          metacognition: { value: false, startup: false, overridden: false, version: 2 },
        },
      },
    });
    renderAdmin('/admin?tab=config');
    expect(await screen.findByText('运行时设置')).toBeInTheDocument();
    expect((await screen.findAllByText('persistent')).length).toBeGreaterThan(0);
    expect(screen.getAllByText('metacognition').length).toBeGreaterThan(0);
    expect(screen.queryByText(/暂无可在线编辑的运行时设置/)).toBeNull();
  });

  it('surfaces malformed settings entries instead of silently swallowing them', async () => {
    configHost({
      '/api/site-notices': { body: { notices: [], next_cursor: 0 } },
      '/api/admin/settings': {
        body: {
          planner_can_create_tasks: { value: false, startup: true, overridden: true, version: 3 },
          broken: { value: 1 },
        },
      },
    });
    renderAdmin('/admin?tab=config');
    expect(await screen.findByText('允许 Planner 创建任务')).toBeInTheDocument();
    expect(await screen.findByText(/已跳过 1 项数据格式异常的运行时设置/)).toBeInTheDocument();
    expect(screen.queryByText('broken')).toBeNull();
  });

  it('shows loading instead of empty states on the first ConfigTab commit', () => {
    /* SSR covers the initial commit: no effects have run, queries report
       data:null/loading:false/updatedAt:0 and the overview is not ready yet. */
    const html = renderToString(
      <SessionProvider>
        <ToastProvider>
          <ConfirmProvider>
            <ConfigTab overview={null} overviewReady={false} overviewError={null} onRefreshOverview={() => {}} />
          </ConfirmProvider>
        </ToastProvider>
      </SessionProvider>,
    );
    expect(html).not.toContain('暂无公告');
    expect(html).not.toContain('暂无可在线编辑的运行时设置。');
    expect(html).toContain('正在加载设置…');
  });

  it('keeps loading when snapshot settings arrive before the overview', async () => {
    const { fetchMock } = mockHost({
      'GET /api/web/bootstrap': {
        body: { github_enabled: true, github_username: 'ada', github_bound: true, installer_origin: null },
      },
      '/api/health': { body: { ok: true, role: 'admin', roles: ['admin'], member_id: 'ada' } },
      '/api/admin/settings': { body: { version: 7 } },
      '/api/site-notices': { body: { notices: [], next_cursor: 0 } },
    });
    const original = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation((input, init) => {
      const url = new URL(String(input), 'http://localhost');
      if (url.pathname === '/api/admin/overview') return new Promise<Response>(() => {});
      return original(input, init);
    });
    renderAdmin('/admin?tab=config');
    expect(await screen.findByText('正在加载设置…')).toBeInTheDocument();
    await new Promise((resolve) => setTimeout(resolve, 100));
    /* Snapshot arrived, overview still pending: must not claim there are no settings. */
    expect(screen.getByText('正在加载设置…')).toBeInTheDocument();
    expect(screen.queryByText(/暂无可在线编辑的运行时设置/)).toBeNull();
  });

  it('reports the overview failure instead of a permanent empty settings state for snapshot Hosts', async () => {
    configHost({
      '/api/admin/overview': { status: 500, body: { error: 'overview down' } },
      '/api/site-notices': { body: { notices: [], next_cursor: 0 } },
      '/api/admin/settings': { body: { version: 7 } },
    });
    renderAdmin('/admin?tab=config');
    expect(await screen.findByText(/读取管理员概览失败，运行时设置可能不完整/)).toBeInTheDocument();
    expect(screen.queryByText(/暂无可在线编辑的运行时设置/)).toBeNull();
  });

  it('keeps independently usable versioned settings when the overview fails', async () => {
    configHost({
      '/api/admin/overview': { status: 500, body: { error: 'overview down' } },
      '/api/site-notices': { body: { notices: [], next_cursor: 0 } },
      '/api/admin/settings': {
        body: { planner_can_create_tasks: { value: false, startup: true, overridden: true, version: 3 } },
      },
    });
    renderAdmin('/admin?tab=config');
    expect(await screen.findByText('允许 Planner 创建任务')).toBeInTheDocument();
    expect(await screen.findByText(/上次成功加载或独立可用的运行时设置/)).toBeInTheDocument();
  });

  it('drops identity A site notices immediately on an authEpoch change and shows only identity B', async () => {
    const { fetchMock } = configHost({
      '/api/site-notices': {
        body: { notices: [{ id: 9, body: '身份A公告', level: 'info', starts_at: NOW }], next_cursor: 9 },
      },
    });
    const original = fetchMock.getMockImplementation()!;
    let siteCalls = 0;
    let resolveB: ((response: Response) => void) | undefined;
    fetchMock.mockImplementation((input, init) => {
      const url = new URL(String(input), 'http://localhost');
      if (url.pathname === '/api/site-notices') {
        siteCalls += 1;
        if (siteCalls === 1) return original(input, init);
        return new Promise<Response>((resolve) => {
          resolveB = resolve;
        });
      }
      return original(input, init);
    });
    renderConfigTab(overviewWithoutNotices() as unknown as AdminOverview);
    expect(await screen.findByText('身份A公告')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '刷新身份' }));
    /* While B is still pending, A must already be gone (not just after settle). */
    expect(screen.queryByText('身份A公告')).toBeNull();
    expect(screen.queryByText('身份B公告')).toBeNull();
    await act(async () => {
      resolveB?.(
        new Response(
          JSON.stringify({ notices: [{ id: 10, body: '身份B公告', level: 'info', starts_at: NOW }], next_cursor: 10 }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );
      await Promise.resolve();
    });
    expect(await screen.findByText('身份B公告')).toBeInTheDocument();
    expect(screen.queryByText('身份A公告')).toBeNull();
  });

  it('never paints identity A notices in the first layout frame after authEpoch changes', async () => {
    const frames: string[] = [];
    function FrameProbe() {
      useLayoutEffect(() => {
        frames.push(document.body.textContent ?? '');
      });
      return null;
    }
    const overview = overviewWithoutNotices() as unknown as AdminOverview;
    const { fetchMock } = configHost({
      '/api/site-notices': {
        body: { notices: [{ id: 9, body: '身份A公告', level: 'info', starts_at: NOW }], next_cursor: 9 },
      },
    });
    const original = fetchMock.getMockImplementation()!;
    let siteCalls = 0;
    fetchMock.mockImplementation((input, init) => {
      const url = new URL(String(input), 'http://localhost');
      if (url.pathname === '/api/site-notices') {
        siteCalls += 1;
        if (siteCalls === 1) return original(input, init);
        /* Identity B stays pending so only transition frames are observed. */
        return new Promise<Response>(() => {});
      }
      return original(input, init);
    });
    function Harness() {
      const { setToken } = useSession();
      return (
        <>
          <button type="button" onClick={() => setToken('next-credential')}>
            刷新身份
          </button>
          <ConfigTab overview={overview} overviewReady overviewError={null} onRefreshOverview={() => {}} />
          <FrameProbe />
        </>
      );
    }
    render(
      <SessionProvider>
        <ToastProvider>
          <ConfirmProvider>
            <Harness />
          </ConfirmProvider>
        </ToastProvider>
      </SessionProvider>,
    );
    expect(await screen.findByText('身份A公告')).toBeInTheDocument();
    const before = frames.length;
    fireEvent.click(screen.getByRole('button', { name: '刷新身份' }));
    const transitionFrames = frames.slice(before);
    /* Layout effects run before useQuery's key-reset passive effect, so this
       catches the pre-effect frame where old `data` is still in hook state. */
    expect(transitionFrames.length).toBeGreaterThan(0);
    expect(transitionFrames.every((text) => !text.includes('身份A公告'))).toBe(true);
  });

  it('never paints identity A runtime settings in the first layout frame after authEpoch changes', async () => {
    const frames: string[] = [];
    function FrameProbe() {
      useLayoutEffect(() => {
        frames.push(document.body.textContent ?? '');
      });
      return null;
    }
    const { fetchMock } = configHost();
    const original = fetchMock.getMockImplementation()!;
    let settingsCalls = 0;
    fetchMock.mockImplementation((input, init) => {
      const url = new URL(String(input), 'http://localhost');
      if (url.pathname === '/api/admin/settings') {
        settingsCalls += 1;
        if (settingsCalls === 1) return original(input, init);
        /* Identity B stays pending so only transition frames are observed. */
        return new Promise<Response>(() => {});
      }
      return original(input, init);
    });
    function Harness() {
      const { setToken } = useSession();
      return (
        <>
          <button type="button" onClick={() => setToken('next-credential')}>
            刷新身份
          </button>
          <ConfigTab
            overview={overviewWithoutNotices() as unknown as AdminOverview}
            overviewReady
            overviewError={null}
            onRefreshOverview={() => {}}
          />
          <FrameProbe />
        </>
      );
    }
    render(
      <SessionProvider>
        <ToastProvider>
          <ConfirmProvider>
            <Harness />
          </ConfirmProvider>
        </ToastProvider>
      </SessionProvider>,
    );
    expect(await screen.findByText('允许 Planner 创建任务')).toBeInTheDocument();
    const before = frames.length;
    fireEvent.click(screen.getByRole('button', { name: '刷新身份' }));
    const transitionFrames = frames.slice(before);
    expect(transitionFrames.length).toBeGreaterThan(0);
    expect(transitionFrames.every((text) => !text.includes('允许 Planner 创建任务'))).toBe(true);
  });

  it('does not fall back to identity A site notices when identity B fails', async () => {
    let siteCalls = 0;
    configHost({
      '/api/site-notices': () => {
        siteCalls += 1;
        return siteCalls === 1
          ? { body: { notices: [{ id: 9, body: '身份A公告', level: 'info', starts_at: NOW }], next_cursor: 9 } }
          : { status: 500, body: { error: 'identity B site failed' } };
      },
    });
    renderConfigTab(overviewWithoutNotices() as unknown as AdminOverview);
    expect(await screen.findByText('身份A公告')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '刷新身份' }));
    expect(screen.queryByText('身份A公告')).toBeNull();
    expect(await screen.findByText(/读取公告失败：identity B site failed/)).toBeInTheDocument();
    expect(screen.queryByText('身份A公告')).toBeNull();
  });

  it('does not reuse identity A rows when identity B returns a malformed notices payload', async () => {
    let siteCalls = 0;
    configHost({
      '/api/site-notices': () => {
        siteCalls += 1;
        return siteCalls === 1
          ? { body: { notices: [{ id: 9, body: '身份A公告', level: 'info', starts_at: NOW }], next_cursor: 9 } }
          : { body: { notices: {} } };
      },
    });
    renderConfigTab(overviewWithoutNotices() as unknown as AdminOverview);
    expect(await screen.findByText('身份A公告')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '刷新身份' }));
    expect(await screen.findByText(/站点公告响应格式异常，已忽略本次数据/)).toBeInTheDocument();
    expect(screen.queryByText('身份A公告')).toBeNull();
  });

  it('keeps same-identity site rows and uses retained-data copy when a refresh fails', async () => {
    let siteCalls = 0;
    configHost({
      '/api/site-notices': () => {
        siteCalls += 1;
        return siteCalls === 1
          ? { body: { notices: [{ id: 9, body: '同身份公告', level: 'info', starts_at: NOW }], next_cursor: 9 } }
          : { status: 500, body: { error: 'refresh failed' } };
      },
      'POST /api/admin/notices': { body: { id: 2 } },
    });
    renderConfigTab(overviewWithoutNotices() as unknown as AdminOverview);
    expect(await screen.findByText('同身份公告')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('公告正文'), { target: { value: '触发同一身份刷新' } });
    fireEvent.click(screen.getByRole('button', { name: '发布公告' }));
    expect(await screen.findByText(/显示上次成功加载的站点公告（可能不是最新）/)).toBeInTheDocument();
    expect(screen.getByText('同身份公告')).toBeInTheDocument();
    expect(screen.queryByText(/仅显示管理员概览/)).toBeNull();
  });

  it('shows an explicit malformed-response warning while keeping the last same-identity site rows', async () => {
    let siteCalls = 0;
    configHost({
      '/api/site-notices': () => {
        siteCalls += 1;
        return siteCalls === 1
          ? { body: { notices: [{ id: 9, body: '同身份公告', level: 'info', starts_at: NOW }], next_cursor: 9 } }
          : { body: { notices: {} } };
      },
      'POST /api/admin/notices': { body: { id: 2 } },
    });
    renderConfigTab(overviewWithoutNotices() as unknown as AdminOverview);
    expect(await screen.findByText('同身份公告')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('公告正文'), { target: { value: '触发格式异常' } });
    fireEvent.click(screen.getByRole('button', { name: '发布公告' }));
    expect(await screen.findByText(/站点公告响应格式异常，显示上次成功加载的站点公告/)).toBeInTheDocument();
    expect(screen.getByText('同身份公告')).toBeInTheDocument();
  });

  it('shows the combined error copy when both overview and site notices fail without rows', async () => {
    configHost({
      '/api/admin/overview': { status: 500, body: { error: 'overview down' } },
      '/api/site-notices': { status: 500, body: { error: 'site down' } },
    });
    renderAdmin('/admin?tab=config');
    expect(
      await screen.findByText(/读取公告失败：站点公告（site down）；管理员概览（overview down）/),
    ).toBeInTheDocument();
  });

  it('does not claim stale overview data when the overview never loaded but site notices exist', async () => {
    configHost({
      '/api/admin/overview': { status: 500, body: { error: 'overview down' } },
      '/api/site-notices': {
        body: { notices: [{ id: 7, body: '站点公告A', level: 'info', starts_at: NOW }], next_cursor: 7 },
      },
    });
    renderAdmin('/admin?tab=config');
    expect(await screen.findByText('站点公告A')).toBeInTheDocument();
    expect(await screen.findByText(/当前仅显示站点公告，公告可能不完整/)).toBeInTheDocument();
    expect(screen.queryByText(/上次成功加载的概览数据/)).toBeNull();
  });

  it('uses accurate copy when both sources fail while stale overview rows are still shown', async () => {
    let overviewCalls = 0;
    configHost({
      '/api/admin/overview': () => {
        overviewCalls += 1;
        return overviewCalls === 1
          ? { body: sampleOverview() }
          : { status: 500, body: { error: 'overview down' } };
      },
      '/api/site-notices': { status: 500, body: { error: 'site down' } },
    });
    renderAdmin('/admin?tab=config');
    expect(await screen.findByText('今晚维护 Mathlib 依赖')).toBeInTheDocument();
    expect(await screen.findByText(/当前仅显示管理员概览中的公告/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '刷新设置' }));
    expect(await screen.findByText(/且管理员概览读取失败，当前公告可能不是最新/)).toBeInTheDocument();
    expect(screen.getByText(/显示上次成功加载的概览数据（可能不是最新）/)).toBeInTheDocument();
  });

  it('keeps stale overview controls with a neutral hint when a same-identity overview refetch fails', async () => {
    let overviewCalls = 0;
    configHost({
      '/api/admin/overview': () => {
        overviewCalls += 1;
        return overviewCalls === 1
          ? { body: sampleOverview() }
          : { status: 500, body: { error: 'overview refresh failed' } };
      },
      '/api/site-notices': { body: { notices: [], next_cursor: 0 } },
    });
    renderAdmin('/admin?tab=config');
    expect(await screen.findByText('验证并发上限')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '刷新设置' }));
    expect(await screen.findByText(/上次成功加载或独立可用的运行时设置/)).toBeInTheDocument();
    expect(screen.getByText('验证并发上限')).toBeInTheDocument();
  });

  it('does not fall back to a normal empty settings state when the stale overview has no controls', async () => {
    const base = sampleOverview();
    const overviewWithoutControls = sampleOverview({ config: { ...base.config, controls: [] } });
    let overviewCalls = 0;
    configHost({
      '/api/admin/overview': () => {
        overviewCalls += 1;
        return overviewCalls === 1
          ? { body: overviewWithoutControls }
          : { status: 500, body: { error: 'overview refresh failed' } };
      },
      '/api/site-notices': { body: { notices: [], next_cursor: 0 } },
      '/api/admin/settings': { body: { version: 7 } },
    });
    renderAdmin('/admin?tab=config');
    expect(await screen.findByText('运行时设置')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '刷新设置' }));
    expect(await screen.findByText(/读取管理员概览失败，运行时设置可能不完整/)).toBeInTheDocument();
    expect(screen.queryByText(/暂无可在线编辑的运行时设置/)).toBeNull();
  });
});

describe('Tab 4: Verifiers & health events', () => {
  it('does not query retired verifier administration routes on direct navigation', async () => {
    const { calls } = mockHost(adminBaseRoutes({
      'GET /api/web/bootstrap': {
        body: { github_enabled: true, github_username: 'ada-lovelace', github_bound: true, capabilities: ['live', 'admin-control'] },
      },
    }));
    renderAdmin('/admin?tab=verifiers');
    expect(await screen.findByText(/暂未提供独立验证节点/)).toBeVisible();
    expect(calls.some(({ path }) => path.includes('/verifiers'))).toBe(false);
  });

  it.each(['overview', 'verifiers'])('does not infer independent verifier counts from an empty pool on %s', async (tab) => {
    const overview = sampleOverview();
    mockHost(adminBaseRoutes({
      '/api/admin/overview': { body: { ...overview, live: {
        ...overview.live, workers: [], online: { verifiers: { total_workers: 0, online_workers: 0 } },
      } } },
      '/api/verifiers': { body: { workers: [], jobs: {} } },
      '/api/admin/verifiers/health-events': { body: { events: [] } },
    }));
    renderAdmin(`/admin?tab=${tab}`);
    expect(await screen.findByText(/旧接口返回空池/)).toBeVisible();
    if (tab === 'verifiers') expect(screen.getByText('在线 / 总节点').parentElement).toHaveTextContent('—');
    else expect(screen.queryByText(/· V 0/)).toBeNull();
  });

  it('renders verifiers pool, health events stream, and applies/lifts cooldown via Modal', async () => {
    const { calls } = mockHost(
      adminBaseRoutes({
        '/api/admin/overview': {
          body: sampleOverview({
            live: {
              ...sampleOverview().live,
              workers: [
                ...sampleOverview().live.workers.map((worker) => worker.worker_id === 'worker-01' ? { ...worker, display_name: '旧名称' } : worker),
                { worker_id: 'worker-admin-only', display_name: 'Same Node', status: 'ONLINE', member_id: 'only-admin' },
                { worker_id: 'worker-empty-name', display_name: '', status: 'ONLINE', member_id: 'empty-name' },
                { worker_id: 'zzz-alpha-id', display_name: 'Alpha Node', status: 'ONLINE', member_id: 'alpha' },
              ],
            },
          }),
        },
        '/api/verifiers': {
          body: {
            verifier_mode: 'remote',
            jobs: { QUEUED: 3, CLAIMED: 2, DONE: 88, FAILED: 4 },
            workers: [
              {
                worker_id: 'worker-01',
                display_name: null,
                status: 'ONLINE',
                backend: 'lean',
                member_id: 'vera',
                active_jobs: 1,
                max_concurrency: 4,
                jobs_completed: 50,
                jobs_failed: 1,
                trusted: true,
                worker_version: '3.0.0',
                hardware: {
                  cpu: { logical_cores: 16 },
                  memory: { total_bytes: 68719476736 },
                  container: { memory_max_bytes: null },
                },
              },
              {
                worker_id: 'worker-02',
                display_name: 'Same Node',
                status: 'ONLINE',
                backend: 'lean',
                member_id: 'chen',
                active_jobs: 0,
                max_concurrency: 2,
                jobs_completed: 12,
                jobs_failed: 3,
                trusted: false,
                worker_version: '2.14.0',
              },
            ],
          },
        },
        '/api/admin/verifiers/health-events': {
          body: {
            events: [
              {
                id: 11,
                worker_id: 'worker-02',
                at: NOW - 600,
                event: 'WORKER_MANUAL_COOLDOWN',
                reason: 'toolchain drift',
              },
            ],
          },
        },
        'POST /api/admin/verifiers/cooldown': (init) => ({
          body: { id: 12, at: NOW, event: 'WORKER_MANUAL_COOLDOWN', ...(JSON.parse(String(init?.body)) as object) },
        }),
      }),
    );

    renderAdmin('/admin?tab=verifiers');

    const workersTable = await screen.findByRole('region', { name: '已登记验证节点' });
    expect(await within(workersTable).findByText('16C · 64 GiB')).toBeInTheDocument();
    expect(within(workersTable).getAllByText('Same Node')).toHaveLength(2);
    expect(within(workersTable).getByText('vera')).toBeInTheDocument();
    expect(within(workersTable).queryByText('旧名称')).not.toBeInTheDocument();
    expect(within(workersTable).getByText('worker-admin-only')).toBeInTheDocument();
    expect(within(workersTable).getByText('worker-01')).toBeInTheDocument();
    fireEvent.click(within(workersTable).getByRole('button', { name: /节点名称/ }));
    const sortedWorkerRows = within(workersTable).getAllByRole('row').slice(1);
    const rowIndex = (needle: string) => sortedWorkerRows.findIndex((row) => row.textContent?.includes(needle));
    const alphaNameIndex = rowIndex('Alpha Node');
    const duplicateNameIndex = rowIndex('Same Node');
    const unsetNameIndex = rowIndex('worker-01');
    const emptyNameIndex = rowIndex('worker-empty-name');
    expect(alphaNameIndex).toBeGreaterThanOrEqual(0);
    expect(duplicateNameIndex).toBeGreaterThan(alphaNameIndex);
    expect(unsetNameIndex).toBeGreaterThan(duplicateNameIndex);
    expect(emptyNameIndex).toBeGreaterThan(unsetNameIndex);
    expect(within(workersTable).getByText('可接正式 L1')).toBeVisible();
    expect(within(workersTable).getByText('有效回执 12 · 环境故障 2')).toBeVisible();
    expect(within(workersTable).getByText('蜜罐通过 3')).toBeVisible();
    const quarantinedRow = within(workersTable).getByText('draft-deadbeef0001').closest('tr')!;
    expect(within(quarantinedRow).getAllByText('已熔断隔离').length).toBeGreaterThanOrEqual(1);
    expect(within(quarantinedRow).getByText('CANARY_FALSE_PASS')).toBeVisible();
    expect(within(workersTable).queryByText(/限额 0/)).not.toBeInTheDocument();

    const filter = screen.getByRole('searchbox', { name: '按节点名或成员筛选…' });
    fireEvent.change(filter, { target: { value: 'no-such-worker' } });
    expect(await within(workersTable).findByText('没有匹配的结果')).toBeVisible();
    expect(within(workersTable).queryByText(/旧接口返回空池/)).toBeNull();
    fireEvent.change(filter, { target: { value: '' } });


    const eventsTable = screen.getByRole('region', { name: '验证节点健康事件' });
    expect(await within(eventsTable).findByText('toolchain drift')).toBeInTheDocument();

    /* Set cooldown on worker-01 via Modal */
    const row1 = within(workersTable).getByText('worker-01').closest('tr')!;
    fireEvent.click(within(row1).getByRole('button', { name: '设置冷静期' }));

    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('冷静时长（秒）'), { target: { value: '300' } });
    fireEvent.change(within(dialog).getByLabelText('操作原因'), { target: { value: '排查 OOM' } });
    fireEvent.change(within(dialog).getByLabelText('作用范围'), { target: { value: 'member' } });
    expect(dialog).toHaveAccessibleName('设置冷静期 · 成员 vera 的所有节点');
    fireEvent.click(within(dialog).getByRole('button', { name: '确认设置冷静期 · 成员 vera 的所有节点' }));
    expect(await screen.findByText('已设置 300 秒冷静期 · 成员 vera 的所有节点')).toBeVisible();

    await waitFor(() => {
      const cdCall = calls.find((c) => c.method === 'POST' && c.path === '/api/admin/verifiers/cooldown');
      expect(cdCall?.body).toEqual({
        worker_id: 'worker-01',
        duration_seconds: 300,
        reason: '排查 OOM',
        scope: 'member',
      });
    });

    /* Lift cooldown on worker-02 via Modal (duration_seconds: null) */
    const row2 = within(workersTable).getByText('worker-02').closest('tr')!;
    fireEvent.click(within(row2).getByRole('button', { name: '解除冷静期' }));
    const liftDialog = await screen.findByRole('dialog');
    fireEvent.click(within(liftDialog).getByRole('button', { name: '确认解除冷静期 · 节点 worker-02' }));

    await waitFor(() => {
      const liftCall = calls
        .filter((c) => c.method === 'POST' && c.path === '/api/admin/verifiers/cooldown')
        .find((c) => (c.body as Record<string, unknown>).worker_id === 'worker-02');
      expect(liftCall?.body).toMatchObject({ worker_id: 'worker-02', duration_seconds: null });
    });
  });

  it('prioritizes explicit quarantine and overview dispatch pause over stale verifier pool snapshots', async () => {
    const overview = sampleOverview();
    const live = {
      ...overview.live,
      workers: [
        {
          worker_id: 'worker-quarantined-in-overview',
          status: 'QUARANTINED',
          trusted: false,
          trusted_dispatch: false,
          quarantined: true,
          quarantine_reason: 'CANARY_FALSE_PASS',
          canary_passed: 2,
          canary_failed: 1,
          active_jobs: 0,
          max_concurrency: 1,
          worker_version: '3.3.0',
          health_status: 'QUARANTINED',
          cooldown_until: null,
          cooldown_reason: null,
          member_id: 'vera',
        },
        {
          worker_id: 'worker-quarantined-by-pool-status',
          status: 'ONLINE',
          trusted: true,
          trusted_dispatch: true,
          quarantined: false,
          active_jobs: 0,
          max_concurrency: 1,
          worker_version: '3.3.0',
          health_status: 'HEALTHY',
          cooldown_until: null,
          cooldown_reason: null,
          member_id: 'bob',
        },
        {
          worker_id: 'worker-paused-in-overview',
          status: 'ONLINE',
          trusted: true,
          trusted_dispatch: false,
          quarantined: false,
          probe_pending: false,
          active_jobs: 0,
          max_concurrency: 1,
          worker_version: '3.3.0',
          health_status: 'HEALTHY',
          cooldown_until: null,
          cooldown_reason: null,
          member_id: 'chen',
        },
      ],
    };
    mockHost(
      adminBaseRoutes({
        '/api/admin/overview': { body: { ...overview, live } },
        '/api/verifiers': {
          body: {
            verifier_mode: 'remote',
            jobs: {},
            workers: [
              {
                worker_id: 'worker-quarantined-in-overview',
                status: 'ONLINE',
                backend: 'lean',
                member_id: 'vera',
                active_jobs: 0,
                max_concurrency: 1,
                jobs_completed: 10,
                jobs_failed: 0,
                trusted: true,
                trusted_dispatch: true,
                quarantined: false,
                worker_version: '3.3.0',
              },
              {
                worker_id: 'worker-quarantined-by-pool-status',
                status: 'QUARANTINED',
                backend: 'lean',
                member_id: 'bob',
                active_jobs: 0,
                max_concurrency: 1,
                jobs_completed: 4,
                jobs_failed: 1,
                trusted: true,
                trusted_dispatch: true,
                worker_version: '3.3.0',
              },
              {
                worker_id: 'worker-paused-in-overview',
                status: 'ONLINE',
                backend: 'lean',
                member_id: 'chen',
                active_jobs: 0,
                max_concurrency: 1,
                jobs_completed: 8,
                jobs_failed: 0,
                trusted: true,
                trusted_dispatch: true,
                quarantined: false,
                worker_version: '3.3.0',
              },
            ],
          },
        },
        '/api/admin/verifiers/health-events': { body: { events: [] } },
      }),
    );

    renderAdmin('/admin?tab=verifiers');
    const workersTable = await screen.findByRole('region', { name: '已登记验证节点' });

    const rowOverviewQ = (await within(workersTable).findByText('worker-quarantined-in-overview')).closest('tr')!;
    expect(within(rowOverviewQ).getAllByText('已熔断隔离').length).toBeGreaterThanOrEqual(1);
    expect(within(rowOverviewQ).getByText('CANARY_FALSE_PASS')).toBeVisible();
    expect(within(rowOverviewQ).queryByText('可接正式 L1')).toBeNull();

    const rowPoolQ = within(workersTable).getByText('worker-quarantined-by-pool-status').closest('tr')!;
    expect(within(rowPoolQ).getAllByText('已熔断隔离').length).toBeGreaterThanOrEqual(1);
    expect(within(rowPoolQ).queryByText('可接正式 L1')).toBeNull();

    const rowPaused = within(workersTable).getByText('worker-paused-in-overview').closest('tr')!;
    expect(within(rowPaused).getByText('暂停正式接单')).toBeVisible();
    expect(within(rowPaused).queryByText('可接正式 L1')).toBeNull();
  });
});

describe('Tab 5: GitHub team management', () => {
  type TeamMember = { login: string; github_id: number; member_id: string; roles: string[] };

  function mockGithubTeam(
    members: TeamMember[],
    opts: {
      requests?: Array<{ login: string; github_id: number; member_id: string; roles: string[]; request_id: string }>;
      tokens?: Array<Record<string, unknown>>;
      onWrite?: (body: Record<string, unknown>) => { status?: number; body?: unknown } | undefined;
      onOverview?: (readIndex: number) => { status?: number; body?: unknown } | undefined;
    } = {},
  ) {
    const state = {
      members: members.map((m) => ({ ...m, roles: [...m.roles] })),
      requests: (opts.requests ?? []).map((r) => ({ ...r, roles: [...r.roles] })),
    };
    let overviewReads = 0;
    const { calls } = mockHost(
      adminBaseRoutes({
        '/api/admin/overview': () => {
          overviewReads += 1;
          const custom = opts.onOverview?.(overviewReads);
          if (custom) return custom;
          return {
            body: sampleOverview({
              github: {
                deadline: null,
                requests: state.requests,
                members: state.members.map((m) => ({ ...m, roles: [...m.roles] })),
                legacy: [],
                audit: [],
              },
            }),
          };
        },
        '/api/admin/tokens': { body: opts.tokens ?? [] },
        'POST /api/admin/github': (init) => {
          const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
          const custom = opts.onWrite?.(body);
          if (custom) return custom;
          if (body.action === 'roles') {
            const member = state.members.find((item) => item.github_id === body.github_id);
            if (!member) return { status: 404, body: { error: 'not found' } };
            member.roles = [...(body.roles as string[])];
          } else if (body.action === 'remove') {
            const member = state.members.find((item) => item.github_id === body.github_id);
            if (!member) return { status: 404, body: { error: 'not found' } };
            member.roles = [];
          } else if (body.action === 'approve') {
            const index = state.requests.findIndex((req) => req.request_id === body.request_id);
            if (index < 0) return { status: 404, body: { error: 'not found' } };
            const [req] = state.requests.splice(index, 1);
            state.members.push({ login: req.login, github_id: req.github_id, member_id: req.member_id, roles: [...req.roles] });
          }
          return { body: { ok: true } };
        },
      }),
    );
    return { state, calls };
  }

  const githubPosts = (calls: Array<{ method: string; path: string; body?: unknown }>, action?: string) =>
    calls.filter(
      (call) =>
        call.method === 'POST' &&
        call.path === '/api/admin/github' &&
        (action === undefined || (call.body as Record<string, unknown>).action === action),
    );

  it('saves roles (including draft verifier promotion) directly via action=roles, never calling promote-verifier, and reports failures', async () => {
    const { state, calls } = mockGithubTeam([
      { login: 'proofsmith', github_id: 4410, member_id: 'bob', roles: ['prover', 'draft_verifier'] },
    ]);
    renderAdmin('/admin?tab=github');

    fireEvent.click(await screen.findByRole('button', { name: '调整角色' }));
    const form = within(await screen.findByRole('dialog'));
    expect(form.getByRole('button', { name: '保存角色' })).toBeDisabled();
    fireEvent.change(form.getByLabelText('验证算力角色'), { target: { value: 'trusted_verifier' } });
    expect(form.getByRole('button', { name: '保存角色' })).toBeEnabled();
    fireEvent.click(form.getByRole('button', { name: '保存角色' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(githubPosts(calls, 'roles').map((c) => c.body)).toEqual([
      { action: 'roles', github_id: 4410, member_id: 'bob', roles: ['prover', 'trusted_verifier'] },
    ]);
    expect(calls.some((call) => call.path === '/api/admin/github/promote-verifier')).toBe(false);
    expect(calls.some((call) => call.method === 'GET' && call.path === '/api/admin/github')).toBe(false);
    expect(state.members[0].roles).toEqual(['prover', 'trusted_verifier']);
    expect(await screen.findByText(/已更新 bob 的角色/)).toBeInTheDocument();
  });

  it('does not report success when a roles write fails, and shows downgrade token revocation hint', async () => {
    const { calls } = mockGithubTeam(
      [{ login: 'proofsmith', github_id: 4410, member_id: 'bob', roles: ['planner', 'verifier'] }],
      {
        onWrite: (body) =>
          body.action === 'roles' ? { status: 500, body: { error: 'roles write failed' } } : undefined,
      },
    );
    renderAdmin('/admin?tab=github');
    fireEvent.click(await screen.findByRole('button', { name: '调整角色' }));
    const form = within(await screen.findByRole('dialog'));
    fireEvent.change(form.getByLabelText('验证算力角色'), { target: { value: '' } });
    expect(form.getByText(/不再匹配的令牌会被撤销/)).toBeInTheDocument();
    fireEvent.click(form.getByRole('button', { name: '保存角色' }));

    expect(await form.findByText(/roles write failed/)).toBeInTheDocument();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.queryByText(/已更新 bob 的角色/)).toBeNull();
    expect(githubPosts(calls, 'roles')).toHaveLength(1);
  });

  it('approves pending requests with confirm, searches bound members, and adjusts/disables members', async () => {
    const { state, calls } = mockGithubTeam(
      [
        { login: 'proofsmith', github_id: 4410, member_id: 'bob', roles: ['prover'] },
        { login: 'ada-lovelace', github_id: 1815, member_id: 'ada', roles: ['admin', 'planner'] },
      ],
      {
        requests: [
          { login: 'octocat', github_id: 583231, member_id: 'octo', roles: ['prover'], request_id: 'req_7' },
        ],
      },
    );

    renderAdmin('/admin?tab=github');

    expect(await screen.findByText('@octocat')).toBeInTheDocument();
    expect(screen.getByText('octo')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '批准' }));
    const approveDialog = await screen.findByRole('dialog');
    fireEvent.click(within(approveDialog).getByRole('button', { name: '批准绑定' }));
    await waitFor(() => {
      expect(githubPosts(calls, 'approve')[0]?.body).toEqual({
        action: 'approve',
        github_id: 583231,
        request_id: 'req_7',
        member_id: 'octo',
      });
    });

    const searchInput = screen.getByRole('searchbox', { name: '搜索 GitHub 团队成员' });
    fireEvent.change(searchInput, { target: { value: 'proofsmith' } });

    const membersRegion = screen.getByRole('region', { name: '已绑定 GitHub 成员' });
    expect(within(membersRegion).getByText('@proofsmith')).toBeInTheDocument();
    expect(within(membersRegion).queryByText('@ada-lovelace')).not.toBeInTheDocument();

    fireEvent.click(within(membersRegion).getByRole('button', { name: '调整角色' }));
    const roleDialog = await screen.findByRole('dialog');
    fireEvent.change(within(roleDialog).getByLabelText('成员主角色'), { target: { value: 'planner' } });
    fireEvent.click(within(roleDialog).getByRole('button', { name: '保存角色' }));
    await waitFor(() => {
      expect(githubPosts(calls, 'roles')[0]?.body).toMatchObject({
        action: 'roles',
        github_id: 4410,
        roles: ['planner'],
      });
    });

    fireEvent.click(await within(membersRegion).findByRole('button', { name: '停用成员' }));
    const removeDialog = await screen.findByRole('dialog');
    expect(within(removeDialog).getByText(/注销其登录会话，清空角色/)).toBeInTheDocument();
    fireEvent.click(within(removeDialog).getByRole('button', { name: '确认停用' }));
    await waitFor(() => {
      expect(githubPosts(calls, 'remove')[0]?.body).toMatchObject({ action: 'remove', github_id: 4410 });
    });
    await waitFor(() =>
      expect(state.members.find((m) => m.github_id === 4410)?.roles).toEqual([]),
    );
  });

  it('R1 blocks saving roles when another admin changed roles after modal opened', async () => {
    const { state, calls } = mockGithubTeam([
      { login: 'proofsmith', github_id: 4410, member_id: 'bob', roles: ['prover'] },
    ]);
    renderAdmin('/admin?tab=github');
    fireEvent.click(await screen.findByRole('button', { name: '调整角色' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('成员主角色'), { target: { value: 'planner' } });

    state.members[0].roles = ['verifier'];
    fireEvent.click(within(dialog).getByRole('button', { name: '保存角色' }));

    expect(await within(dialog).findByText(/已被其他管理员改为 verifier，本次未保存，请刷新后再试/)).toBeInTheDocument();
    expect(githubPosts(calls)).toHaveLength(0);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('R1 closes the modal with a notice when the member no longer exists on pre-save read', async () => {
    const { state, calls } = mockGithubTeam([
      { login: 'proofsmith', github_id: 4410, member_id: 'bob', roles: ['prover'] },
    ]);
    renderAdmin('/admin?tab=github');
    fireEvent.click(await screen.findByRole('button', { name: '调整角色' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('成员主角色'), { target: { value: 'planner' } });

    state.members.splice(0, 1);
    fireEvent.click(within(dialog).getByRole('button', { name: '保存角色' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(await screen.findByText(/成员 bob 已不存在/)).toBeInTheDocument();
    expect(githubPosts(calls)).toHaveLength(0);
  });

  it('R1 warns on post-submit overwrite without showing the success toast', async () => {
    const { state, calls } = mockGithubTeam(
      [{ login: 'proofsmith', github_id: 4410, member_id: 'bob', roles: ['prover'] }],
      {
        onWrite: (body) => {
          if (body.action !== 'roles') return undefined;
          state.members[0].roles = ['admin', 'verifier'];
          return { body: { ok: true } };
        },
      },
    );
    renderAdmin('/admin?tab=github');
    fireEvent.click(await screen.findByRole('button', { name: '调整角色' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('成员主角色'), { target: { value: 'planner' } });
    fireEvent.click(within(dialog).getByRole('button', { name: '保存角色' }));

    expect(await screen.findByText(/你提交后，该成员又被其他管理员修改/)).toBeInTheDocument();
    expect(screen.queryByText(/已更新 bob 的角色/)).toBeNull();
    expect(githubPosts(calls, 'roles')).toHaveLength(1);
  });

  it('R1 degrades to submit with a notice when pre-save overview read fails', async () => {
    const { calls } = mockGithubTeam(
      [{ login: 'proofsmith', github_id: 4410, member_id: 'bob', roles: ['prover'] }],
      {
        onOverview: (readIndex) =>
          readIndex > 1 ? { status: 500, body: { error: 'overview temporarily down' } } : undefined,
      },
    );
    renderAdmin('/admin?tab=github');
    fireEvent.click(await screen.findByRole('button', { name: '调整角色' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('成员主角色'), { target: { value: 'planner' } });
    fireEvent.click(within(dialog).getByRole('button', { name: '保存角色' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(await screen.findByText(/无法确认最新状态/)).toBeInTheDocument();
    expect(githubPosts(calls, 'roles')).toHaveLength(1);
  });

  it('R1 aborts pre-confirm disable when member was already disabled or roles changed', async () => {
    const { state, calls } = mockGithubTeam([
      { login: 'proofsmith', github_id: 4410, member_id: 'bob', roles: ['prover'] },
      { login: 'other-user', github_id: 4420, member_id: 'carol', roles: ['prover'] },
    ]);
    renderAdmin('/admin?tab=github');
    await screen.findByText('@proofsmith');

    state.members[0].roles = [];
    fireEvent.click(screen.getAllByRole('button', { name: '停用成员' })[0]);
    expect(await screen.findByText(/该成员已被其他管理员停用/)).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).toBeNull();

    state.members[1].roles = ['planner'];
    fireEvent.click(screen.getAllByRole('button', { name: '停用成员' })[1]);
    expect(await screen.findByText(/角色已变为 planner，本次未停用/)).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(githubPosts(calls, 'remove')).toHaveLength(0);
  });

  it('R2 wraps member writes in navigator.locks when present and works without it', async () => {
    const originalDescriptor = Object.getOwnPropertyDescriptor(navigator, 'locks');
    try {
      Object.defineProperty(navigator, 'locks', { configurable: true, value: undefined });
      const fallback = mockGithubTeam([
        { login: 'proofsmith', github_id: 4410, member_id: 'bob', roles: ['prover'] },
      ]);
      const first = renderAdmin('/admin?tab=github');
      fireEvent.click(await screen.findByRole('button', { name: '调整角色' }));
      fireEvent.change(
        within(await screen.findByRole('dialog')).getByLabelText('成员主角色'),
        { target: { value: 'planner' } },
      );
      fireEvent.click(screen.getByRole('button', { name: '保存角色' }));
      await waitFor(() => expect(githubPosts(fallback.calls, 'roles')).toHaveLength(1));
      first.unmount();

      const request = vi.fn(async (_name: string, callback: () => Promise<unknown>) => callback());
      Object.defineProperty(navigator, 'locks', { configurable: true, value: { request } });
      const locked = mockGithubTeam([
        { login: 'proofsmith', github_id: 4410, member_id: 'bob', roles: ['prover'] },
      ]);
      renderAdmin('/admin?tab=github');
      fireEvent.click(await screen.findByRole('button', { name: '调整角色' }));
      fireEvent.change(
        within(await screen.findByRole('dialog')).getByLabelText('成员主角色'),
        { target: { value: 'planner' } },
      );
      fireEvent.click(screen.getByRole('button', { name: '保存角色' }));
      await waitFor(() => expect(githubPosts(locked.calls, 'roles')).toHaveLength(1));
      expect(request).toHaveBeenCalledWith('pm-github-member:4410', expect.any(Function));
      expect(locked.state.members[0].roles).toEqual(['planner']);
    } finally {
      if (originalDescriptor) Object.defineProperty(navigator, 'locks', originalDescriptor);
      else delete (navigator as unknown as Record<string, unknown>).locks;
    }
  });

  it('R3/R5 uses unified disable/restore labels, explains consequences with active token count, and shows restore toast', async () => {
    const { state, calls } = mockGithubTeam(
      [
        { login: 'proofsmith', github_id: 4410, member_id: 'bob', roles: ['prover'] },
        { login: 'sleepy', github_id: 4420, member_id: 'gone', roles: [] },
      ],
      {
        tokens: [
          { token_id: 't1', member_id: 'bob', roles: ['prover'], active: true, source: 'dynamic' },
          { token_id: 't2', member_id: 'bob', roles: ['prover'], active: true, source: 'dynamic' },
          { token_id: 't3', member_id: 'bob', roles: ['prover'], active: false, revoked_at: NOW - 10, source: 'dynamic' },
        ],
      },
    );
    renderAdmin('/admin?tab=github');
    await screen.findByText('@proofsmith');

    expect(screen.queryByRole('button', { name: '解绑移除' })).toBeNull();
    const membersRegion = screen.getByRole('region', { name: '已绑定 GitHub 成员' });
    const disabledRow = within(membersRegion).getByText('@sleepy').closest('tr')!;
    expect(within(disabledRow).getByRole('button', { name: '恢复成员' })).toBeEnabled();
    expect(within(disabledRow).getByRole('button', { name: '停用成员' })).toBeDisabled();

    fireEvent.click(within(disabledRow).getByRole('button', { name: '恢复成员' }));
    const restoreDialog = await screen.findByRole('dialog');
    fireEvent.change(within(restoreDialog).getByLabelText('成员主角色'), { target: { value: 'prover' } });
    fireEvent.click(within(restoreDialog).getByRole('button', { name: '保存角色' }));
    expect(await screen.findByText('已恢复 @sleepy，对方需重新登录；旧令牌不会恢复')).toBeInTheDocument();
    expect(state.members[1].roles).toEqual(['prover']);
    expect(calls.some((call) => call.path === '/api/admin/github/promote-verifier')).toBe(false);

    const activeRow = within(membersRegion).getByText('@proofsmith').closest('tr')!;
    fireEvent.click(within(activeRow).getByRole('button', { name: '停用成员' }));
    const disableDialog = await screen.findByRole('dialog');
    expect(within(disableDialog).getByText(/注销其登录会话，清空角色/)).toBeInTheDocument();
    expect(within(disableDialog).getByText(/其 2 个活跃令牌将被永久撤销/)).toBeInTheDocument();
    expect(within(disableDialog).getByText(/撤销其全部成员令牌.*不可恢复/)).toBeInTheDocument();
    expect(within(disableDialog).getByText(/释放在租节点、结束进行中的贡献会话/)).toBeInTheDocument();
    expect(within(disableDialog).getByText(/恢复需要重新授予角色，且对方要重新登录、重新签发令牌/)).toBeInTheDocument();
    fireEvent.click(within(disableDialog).getByRole('button', { name: '确认停用' }));
    await waitFor(() => expect(githubPosts(calls, 'remove')).toHaveLength(1));
  });

  it('R4 blocks disabling or removing admin from the last admin, and allows it with two admins', async () => {
    const single = mockGithubTeam([
      { login: 'solo-admin', github_id: 1001, member_id: 'solo', roles: ['admin'] },
      { login: 'normal-user', github_id: 1002, member_id: 'bob', roles: ['prover'] },
    ]);
    const first = renderAdmin('/admin?tab=github');
    await screen.findByText('@solo-admin');

    fireEvent.click(screen.getAllByRole('button', { name: '停用成员' })[0]);
    expect(await screen.findByText('这是最后一位管理员，停用后管理台将无人可用')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).toBeNull();

    fireEvent.click(screen.getAllByRole('button', { name: '调整角色' })[0]);
    const soloDialog = await screen.findByRole('dialog');
    fireEvent.change(within(soloDialog).getByLabelText('成员主角色'), { target: { value: 'prover' } });
    fireEvent.click(within(soloDialog).getByRole('button', { name: '保存角色' }));
    expect(await within(soloDialog).findByText('这是最后一位管理员，停用后管理台将无人可用')).toBeInTheDocument();
    expect(githubPosts(single.calls)).toHaveLength(0);
    first.unmount();

    const pair = mockGithubTeam([
      { login: 'admin-one', github_id: 2001, member_id: 'ada', roles: ['admin'] },
      { login: 'admin-two', github_id: 2002, member_id: 'grace', roles: ['admin'] },
    ]);
    renderAdmin('/admin?tab=github');
    await screen.findByText('@admin-one');
    fireEvent.click(screen.getAllByRole('button', { name: '调整角色' })[0]);
    const pairDialog = await screen.findByRole('dialog');
    fireEvent.change(within(pairDialog).getByLabelText('成员主角色'), { target: { value: 'prover' } });
    fireEvent.click(within(pairDialog).getByRole('button', { name: '保存角色' }));
    await waitFor(() => expect(githubPosts(pair.calls, 'roles')).toHaveLength(1));
    expect(pair.state.members[0].roles).toEqual(['prover']);
  });
  it('shows a stable loading skeleton and never requests GET /api/admin/github', async () => {
    const { calls, fetchMock } = mockHost(adminBaseRoutes());
    const original = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation((input, init) => {
      const url = new URL(String(input), 'http://localhost');
      if (url.pathname === '/api/admin/overview') return new Promise<Response>(() => {});
      return original(input, init);
    });
    renderAdmin('/admin?tab=github');
    expect(await screen.findByText('正在加载 GitHub 团队信息…')).toBeInTheDocument();
    expect(calls.some((call) => call.method === 'GET' && call.path === '/api/admin/github')).toBe(false);
  });

  it('reports overview read failures accurately', async () => {
    mockHost(adminBaseRoutes({
      '/api/admin/overview': { status: 500, body: { error: 'overview down' } },
    }));
    renderAdmin('/admin?tab=github');
    expect(await screen.findByText(/读取管理员概览失败/)).toBeInTheDocument();
    expect(screen.getByText(/overview down/)).toBeInTheDocument();
  });

  it('has an explicit empty state when the Host disables GitHub login', async () => {
    mockHost({
      'GET /api/web/bootstrap': { body: { github_enabled: false, github_username: null, github_bound: false } },
    });
    render(
      <SessionProvider>
        <ToastProvider>
          <ConfirmProvider>
            <GithubTab overview={null} overviewError={null} onRefreshOverview={() => {}} />
          </ConfirmProvider>
        </ToastProvider>
      </SessionProvider>,
    );
    expect(await screen.findByText(/当前 Host 未启用 GitHub 登录/)).toBeInTheDocument();
  });

  it('shows the loading skeleton on the very first commit when no overview has arrived yet', () => {
    window.__PROOFMESH_CONFIG__ = {
      bootstrap: { github_enabled: true, github_username: 'ada', github_bound: true },
    };
    try {
      /* Server render exercises the initial commit only (no effects, no fetching). */
      const html = renderToString(
        <SessionProvider>
          <ToastProvider>
            <ConfirmProvider>
              <GithubTab overview={null} overviewError={null} onRefreshOverview={() => {}} />
            </ConfirmProvider>
          </ToastProvider>
        </SessionProvider>,
      );
      expect(html).toContain('正在加载 GitHub 团队信息…');
      expect(html).not.toContain('Host 未返回 GitHub 团队数据');
    } finally {
      delete window.__PROOFMESH_CONFIG__;
    }
  });

  it('falls back to a clear empty state when the overview omits github', async () => {
    mockHost(adminBaseRoutes({
      '/api/admin/overview': { body: sampleOverview({ github: null }) },
    }));
    renderAdmin('/admin?tab=github');
    expect(await screen.findByText(/Host 未返回 GitHub 团队数据/)).toBeInTheDocument();
  });

  it('keeps the rendered report when an overview refetch fails', async () => {
    const github = {
      deadline: null,
      requests: [
        { login: 'octocat', github_id: 583231, member_id: 'octo', roles: '["prover"]', request_id: 'req_7' },
      ],
      members: [],
      legacy: [],
      audit: [],
    };
    let overviewCalls = 0;
    mockHost(adminBaseRoutes({
      '/api/admin/overview': () => {
        overviewCalls += 1;
        return overviewCalls === 1
          ? { body: sampleOverview({ github }) }
          : { status: 500, body: { error: 'overview refresh failed' } };
      },
    }));
    renderAdmin('/admin?tab=github');
    expect(await screen.findByText('@octocat')).toBeInTheDocument();
    const refreshButtons = screen.getAllByRole('button', { name: '刷新' });
    fireEvent.click(refreshButtons[refreshButtons.length - 1]);
    expect(await screen.findByText(/概览刷新失败/)).toBeInTheDocument();
    expect(screen.getByText(/overview refresh failed/)).toBeInTheDocument();
    expect(screen.getByText('@octocat')).toBeInTheDocument();
  });
});

describe('Tab 6: Goldbach sync & catalogue', () => {
  it('renders plan + catalogue, opens gap detail modal, creates catalogue task, and updates policy', async () => {
    const { calls } = mockHost(
      adminBaseRoutes({
        '/api/admin/goldbach': {
          body: {
            account: 'proofmesh-gateway',
            mode: 'auto',
            submit_format: 'source',
            candidates: ['L-task-001'],
          },
        },
        '/api/admin/goldbach/catalogue': {
          body: {
            'L-task-001': { root: 'root', dispatch_enabled: true, priority: 50, catalogue_paused: false, tags: ['goldbach'] },
            'L-task-008': { root: 'root', dispatch_enabled: true, priority: 25, catalogue_paused: true, tags: ['mathlib'] },
          },
        },
        '/api/admin/goldbach/L-task-001?submit_format=source': {
          body: {
            task_id: 'L-task-001',
            module_name: 'Conjectures.Goldbach.Weak',
            status: 'MERGED',
            submit_format: 'source',
            merge_version: 3,
            certificate_ready: true,
            frozen_statement: 'theorem weak_goldbach : True := trivial',
            source: 'theorem weak_goldbach : True := by trivial',
            progress: { verified_leaves: 4, total_leaves: 4, open_nodes: 0, leased_nodes: 0 },
          },
        },
        '/api/admin/goldbach/L-task-001?submit_format=kproof': {
          body: {
            task_id: 'L-task-001',
            module_name: 'Conjectures.Goldbach.Weak',
            status: 'MERGED',
            submit_format: 'kproof',
            merge_version: 3,
            certificate_ready: true,
            frozen_statement: 'theorem weak_goldbach : True := trivial',
            source: '-- kproof payload',
            progress: { verified_leaves: 4, total_leaves: 4, open_nodes: 0, leased_nodes: 0 },
          },
        },
        'POST /api/admin/goldbach/catalogue': {
          status: 201,
          body: { task_id: 'L-gap-new', module_name: 'Goldbach.Gap.New', status: 'ACTIVE' },
        },
        'POST /api/admin/goldbach/catalogue/L-task-001': {
          body: { task_id: 'L-task-001', catalogue_paused: true, priority: 88, tags: ['goldbach', 'urgent'] },
        },
      }),
    );

    renderAdmin('/admin?tab=goldbach');

    const catalogueRegion = await screen.findByRole('region', { name: 'Goldbach 目录' });
    expect(await within(catalogueRegion).findByText('L-task-001')).toBeInTheDocument();
    expect(within(catalogueRegion).getByText('L-task-008')).toBeInTheDocument();

    /* Open gap detail modal & switch format */
    fireEvent.click(within(catalogueRegion).getByRole('button', { name: 'L-task-001' }));
    const gapDialog = await screen.findByRole('dialog');
    expect(await within(gapDialog).findByText('Conjectures.Goldbach.Weak')).toBeInTheDocument();
    expect(within(gapDialog).getByText('证书就绪')).toBeInTheDocument();

    fireEvent.click(within(gapDialog).getByRole('button', { name: 'kproof（证书）' }));
    await waitFor(() => {
      expect(calls.some((c) => c.path === '/api/admin/goldbach/L-task-001?submit_format=kproof')).toBe(true);
    });
    const closeButtons = within(gapDialog).getAllByRole('button', { name: '关闭' });
    fireEvent.click(closeButtons[closeButtons.length - 1]);

    /* Create new catalogue item */
    fireEvent.click(screen.getByRole('button', { name: '新建目录项' }));
    const createDialog = await screen.findByRole('dialog');
    fireEvent.change(within(createDialog).getByLabelText('Gap 任务 ID（可选）'), { target: { value: 'L-gap-new' } });
    fireEvent.change(within(createDialog).getByLabelText('Lean 模块名'), { target: { value: 'Goldbach.Gap.New' } });
    fireEvent.change(within(createDialog).getByLabelText('冻结命题（frozen_statement）'), {
      target: { value: 'theorem gap_new : True := trivial' },
    });
    fireEvent.click(within(createDialog).getByRole('button', { name: '创建目录项' }));

    await waitFor(() => {
      const createCall = calls.find((c) => c.method === 'POST' && c.path === '/api/admin/goldbach/catalogue');
      expect(createCall?.body).toMatchObject({
        task_id: 'L-gap-new',
        module_name: 'Goldbach.Gap.New',
        frozen_statement: 'theorem gap_new : True := trivial',
      });
    });

    /* Update catalogue policy */
    const row = within(catalogueRegion).getByText('L-task-001').closest('tr')!;
    fireEvent.click(within(row).getByRole('button', { name: '调整策略' }));
    const policyDialog = await screen.findByRole('dialog');
    fireEvent.click(within(policyDialog).getByRole('switch'));
    fireEvent.change(within(policyDialog).getByLabelText('优先级 (1-100)'), { target: { value: '88' } });
    fireEvent.change(within(policyDialog).getByLabelText('标签（逗号分隔）'), { target: { value: 'goldbach, urgent' } });
    fireEvent.click(within(policyDialog).getByRole('button', { name: '保存策略' }));

    await waitFor(() => {
      const policyCall = calls.find((c) => c.method === 'POST' && c.path === '/api/admin/goldbach/catalogue/L-task-001');
      expect(policyCall?.body).toEqual({
        catalogue_paused: true,
        priority: 88,
        tags: ['goldbach', 'urgent'],
        expected_tags: ['goldbach'],
      });
    });
  });
});
