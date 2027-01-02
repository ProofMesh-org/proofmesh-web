import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useLayoutEffect } from 'react';
import { renderToString } from 'react-dom/server';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POLL_INTERVAL_MS } from '../src/api/config';
import type { AdminOverview, TokenRecord } from '../src/api/types';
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
    expect(screen.getByRole('link', { name: /使用 GitHub 登录/ })).toHaveAttribute(
      'href',
      '/auth/github/start?next=%2Fauth%2Fgithub%2Faccount%23welcome',
    );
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

describe('Admin node attribution', () => {
  const tab = '/admin?tab=attribution';
  const path = '/api/admin/nodes/p375%3Aleaf';
  const post = `POST ${path}/contributor`;
  const node = {
    node_id: 'p375:leaf', task_id: 'p375', status: 'VERIFIED', difficulty: 'hard',
    contributor: 'Proxy:cli', canonical_member: 'Proxy', history: [],
  };

  async function lookup() {
    const field = await screen.findByLabelText('节点 ID');
    fireEvent.change(field, { target: { value: ' p375:leaf ' } });
    fireEvent.click(screen.getByRole('button', { name: '查询节点' }));
    await screen.findByText('当前归属');
  }

  function fill() {
    fireEvent.change(screen.getByLabelText('新贡献者'), { target: { value: ' Alice:claude ' } });
    fireEvent.change(screen.getByLabelText('更正原因（必填）'), { target: { value: ' 原样代交 ' } });
  }

  it('guards the tab before issuing any admin read', async () => {
    const { calls } = mockHost(adminBaseRoutes({
      '/api/health': { body: { ok: true, role: 'prover', roles: ['prover'], member_id: 'bob' } },
    }));
    renderAdmin(tab);
    expect(await screen.findByText('403 · 权限不足')).toBeInTheDocument();
    expect(screen.queryByLabelText('节点 ID')).not.toBeInTheDocument();
    expect(calls.some((c) => c.path.startsWith('/api/admin/'))).toBe(false);
  });

  it('previews, cancels, then confirms an exact comparison and reloads the node and audit', async () => {
    let saved = false;
    const updated = { ...node, contributor: 'Alice:claude', canonical_member: 'Alice' };
    const audit = {
      id: 42, actor: 'ops', at: NOW, old_contributor: node.contributor, new_contributor: updated.contributor,
      reason: '原样代交',
    };
    const { calls } = mockHost(adminBaseRoutes({
      [path]: () => ({ body: saved ? { ...updated, history: [audit] } : node }),
      [post]: () => {
        saved = true;
        return { body: { ...updated, changed: true, audit_id: 42, old_contributor: node.contributor, new_contributor: updated.contributor } };
      },
    }));
    renderAdmin();
    fireEvent.click(await screen.findByRole('tab', { name: '归属更正' }));
    await lookup();
    for (const text of ['p375', '已验证', '困难攻坚', 'Proxy:cli', 'Proxy', '暂无归属变更记录']) {
      expect(screen.getByText(text)).toBeInTheDocument();
    }
    const submit = screen.getByRole('button', { name: '提交更正' });
    expect(submit).toBeDisabled();
    fill();
    expect(screen.getByText('排行榜成员将显示为 Alice')).toBeInTheDocument();
    fireEvent.click(submit);
    const dialog = within(screen.getByRole('dialog', { name: '确认更正节点归属' }));
    for (const text of ['p375:leaf', 'Proxy:cli → Alice:claude', 'Proxy → Alice', '原样代交']) {
      expect(dialog.getByText(text)).toBeInTheDocument();
    }
    fireEvent.click(dialog.getByRole('button', { name: '取消' }));
    expect(saved).toBe(false);
    fireEvent.click(submit);
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '确认更正' }));
    expect(await screen.findByText(/归属已更正为 Alice:claude，审计 ID 为 42/)).toBeInTheDocument();
    expect(await screen.findByText('ops')).toBeInTheDocument();
    expect(screen.getByText('Alice')).toBeInTheDocument();
    expect(screen.getByText('原样代交')).toBeInTheDocument();
    expect(screen.getByLabelText('新贡献者')).toHaveValue('');
    expect(calls.filter((c) => c.path === path)).toHaveLength(2);
    expect(calls.filter((c) => c.method === 'POST')).toEqual([{
      method: 'POST', path: `${path}/contributor`,
      body: { contributor: 'Alice:claude', reason: '原样代交', expected_contributor: 'Proxy:cli' },
    }]);
  });

  it('blocks unavailable statuses and discards stale details on a new or missing ID', async () => {
    const { calls } = mockHost(adminBaseRoutes({
      [path]: { body: { ...node, status: 'LEASED' } },
      '/api/admin/nodes/gone': { status: 404, body: { error: 'node_not_found' } },
    }));
    renderAdmin(tab);
    await lookup();
    expect(screen.getByText(/仅「已验证」和「已拆解」/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '提交更正' })).toBeDisabled();
    fireEvent.change(screen.getByLabelText('节点 ID'), { target: { value: 'gone' } });
    expect(screen.queryByText('Proxy:cli')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '查询节点' }));
    expect(await screen.findByText(/未找到节点/)).toBeInTheDocument();
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
  });

  it('summarizes long 1000-char attribution reasons with full-text modal and scroll-bounded history (#291)', async () => {
    const longReason = `${'核对原始对话记录与代交提交哈希，确认该引理由原作者独立推导并委托提交。'.repeat(12)}[END_MARKER]`;
    mockHost(adminBaseRoutes({
      [path]: {
        body: {
          ...node,
          history: [
            { id: 88, at: 1744000100, actor: 'ops', old_contributor: 'Proxy:cli', new_contributor: 'Alice:claude', reason: longReason },
          ],
        },
      },
    }));
    renderAdmin(tab);
    await lookup();
    const historyRegion = screen.getByRole('region', { name: '节点归属变更记录' });
    expect(historyRegion).toHaveAttribute('data-scroll-y', 'true');
    expect(within(historyRegion).queryByText(/\[END_MARKER\]/)).toBeNull();
    fireEvent.click(within(historyRegion).getByRole('button', { name: '查看全文' }));
    const dialog = await screen.findByRole('dialog', { name: '归属变更详情 #88' });
    expect(within(dialog).getByText(/\[END_MARKER\]/)).toBeInTheDocument();
  });

  it('distinguishes a missing node from an unavailable route on 404', async () => {
    mockHost(adminBaseRoutes({}));
    renderAdmin(tab);
    const field = await screen.findByLabelText('节点 ID');
    fireEvent.change(field, { target: { value: 'p375:leaf' } });
    fireEvent.click(screen.getByRole('button', { name: '查询节点' }));
    expect(await screen.findByText(/接口不可用或未上线（404）/)).toBeInTheDocument();
    expect(screen.queryByText(/未找到节点/)).not.toBeInTheDocument();
    expect(screen.queryByText('当前归属')).not.toBeInTheDocument();
  });

  it('validates member, harness and reason before showing a confirmation', async () => {
    mockHost(adminBaseRoutes({ [path]: { body: node } }));
    renderAdmin(tab);
    await lookup();
    const submit = screen.getByRole('button', { name: '提交更正' });
    const change = (field: string, value: string) => fireEvent.change(screen.getByLabelText(field), { target: { value } });
    change('更正原因（必填）', '代交');
    for (const name of [' ', 'Proxy:cli', 'a b', 'a:', ':x', 'a:b:c', 'a'.repeat(33), 'a:' + 'x'.repeat(65)]) {
      change('新贡献者', name);
      expect(submit).toBeDisabled();
    }
    change('新贡献者', 'Alice');
    expect(submit).toBeEnabled();
    for (const reason of ['   ', '字'.repeat(1001)]) {
      change('更正原因（必填）', reason);
      expect(submit).toBeDisabled();
    }
  });

  it('compares null on a decomposed parent and requires a new confirmation after a conflict', async () => {
    let changed = false;
    const { calls } = mockHost(adminBaseRoutes({
      [path]: () => ({ body: {
        ...node, status: 'DECOMPOSED', contributor: changed ? 'Bob:tool' : null, canonical_member: changed ? 'Bob' : null,
      } }),
      [post]: () => {
        changed = true;
        return { status: 409, body: { error: 'contributor_changed' } };
      },
    }));
    renderAdmin(tab);
    await lookup();
    fill();
    fireEvent.click(screen.getByRole('button', { name: '提交更正' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '确认更正' }));
    expect(await screen.findByText(/本次未写入/)).toBeInTheDocument();
    expect(await screen.findByText('Bob:tool')).toBeInTheDocument();
    expect(calls.find((c) => c.method === 'POST')?.body).toMatchObject({ expected_contributor: null });
    expect(screen.getByLabelText('更正原因（必填）')).toHaveValue(' 原样代交 ');
    fireEvent.click(screen.getByRole('button', { name: '提交更正' }));
    expect(within(screen.getByRole('dialog')).getByText('Bob → Alice')).toBeInTheDocument();
    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(1);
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

  it('omits units for unreported metrics and orders alerts by severity', async () => {
    const overview = sampleOverview();
    const live = {
      ...overview.live,
      outcomes: { ...overview.live.outcomes, verified_lines: undefined },
      runtime: { ...overview.live.runtime, verify_runs_passed: undefined, verify_runs_total: undefined },
      alerts: [
        { code: 'WORKER_OUTDATED', message: '节点可升级', severity: 'info' },
        { code: 'NEEDS_REPLAN', message: '2 个节点需要复查', severity: 'warning' },
        { code: 'VERIFIER_BACKLOG', message: '作业积压', severity: 'critical' },
      ],
    };
    mockHost(adminBaseRoutes({ '/api/admin/overview': { body: { ...overview, live } } }));
    renderAdmin('/admin?tab=overview');

    const linesStat = (await screen.findByText('验证代码')).parentElement!;
    expect(linesStat.querySelector('.stat-value')).toHaveTextContent('未上报');
    expect(linesStat.querySelector('.stat-unit')).toBeNull();

    const rateStat = (await screen.findByText('验证通过率')).parentElement!;
    expect(rateStat.querySelector('small')).toHaveTextContent('未上报');
    expect(rateStat.querySelector('small')?.textContent).not.toContain('次');

    const list = linesStat.ownerDocument.querySelector('.alerts')!;
    const severity = Array.from(list.querySelectorAll('.alert-severity')).map((node) => node.textContent);
    expect(severity).toEqual(['严重', '警告', '提示']);
  });

  it('renders overview metrics, toggles maintenance with {enabled} after confirm, and displays read-only restart notice', async () => {
    let maintEnabled = false;
    const { calls } = mockHost(
      adminBaseRoutes({
        '/api/admin/overview': () => ({
          body: sampleOverview({
            config: {
              ...sampleOverview().config,
              reload_supported: false,
              reload_status: 'unsupported',
            },
            maintenance: { enabled: maintEnabled, updated_at: NOW },
          }),
        }),
        'POST /api/admin/maintenance': (init) => {
          const parsed = JSON.parse(String(init?.body)) as { enabled: boolean };
          maintEnabled = parsed.enabled;
          return { body: { enabled: maintEnabled, updated_at: NOW } };
        },
      }),
    );

    renderAdmin('/admin?tab=overview');

    expect(await screen.findByText('v3.0.0-test')).toBeInTheDocument();
    expect(screen.getByText('ProofMesh.Shared')).toBeInTheDocument();
    expect(screen.getByText('2 个节点连续失败，需要 Planner 复查。')).toBeInTheDocument();

    /* Maintenance mode toggle: confirm modal -> POST { enabled: true } */
    fireEvent.click(screen.getByRole('button', { name: '开启维护模式' }));
    const confirmDialog = await screen.findByRole('dialog');
    fireEvent.click(within(confirmDialog).getByRole('button', { name: '确认开启维护' }));

    await waitFor(() => {
      const maintCall = calls.find((c) => c.method === 'POST' && c.path === '/api/admin/maintenance');
      expect(maintCall?.body).toEqual({ enabled: true });
    });
    expect(await screen.findByText('维护模式已开启', { selector: '.badge' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '热重载配置' })).not.toBeInTheDocument();
    expect(screen.getByText(/当前纯 Rust pm-host 不支持运行期热重载/)).toBeInTheDocument();
  });

  it('falls back to overview on invalid ?tab and switches tabs via SubTabs', async () => {
    mockHost(
      adminBaseRoutes({
        '/api/admin/tokens': { body: [] },
      }),
    );

    renderAdmin('/admin?tab=unknown-tab');

    expect(await screen.findByText('v3.0.0-test')).toBeInTheDocument();
    const accessTab = screen.getByRole('tab', { name: '成员令牌' });
    fireEvent.click(accessTab);
    expect(accessTab).toHaveAttribute('aria-selected', 'true');
    expect(await screen.findByRole('heading', { name: '成员令牌' })).toBeInTheDocument();
  });

  it('renders clear capability-group hint when GET /api/admin/overview or /api/verifiers answers 404', async () => {
    mockHost(
      adminBaseRoutes({
        '/api/admin/overview': { status: 404, body: { error: 'route_not_taken_over' } },
        '/api/verifiers': { status: 404, body: { error: 'route_not_taken_over' } },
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
    fireEvent.click(screen.getByRole('tab', { name: '成员令牌' }));
    await waitFor(() => expect(screen.queryByText(/管理员控制台内容渲染失败/)).toBeNull());
    fireEvent.click(screen.getByRole('tab', { name: '公告与设置' }));
    expect(await screen.findByText(/管理员控制台内容渲染失败/)).toBeInTheDocument();
  });
});

describe('Tab 2: Member tokens (web#78, invites retired in v4)', () => {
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
    },
  ];

  it('filters tokens with web#78 rules, handles trust/revoke and token_id=null, and never calls retired invites', async () => {
    const tokens = sampleTokens.map((t) => ({ ...t, roles: [...t.roles] }));

    const { calls } = mockHost(
      adminBaseRoutes({
        '/api/admin/tokens': () => ({ body: tokens }),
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

    expect(await screen.findByText('pm_…e2f3')).toBeInTheDocument();
    expect(calls.some((c) => c.path.includes('/api/admin/invites'))).toBe(false);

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
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: '确认设为可信' }));
    await waitFor(() => {
      const trustCall = calls.find((c) => c.path === '/api/admin/tokens/tok_dyn2/trust');
      expect(trustCall?.body).toEqual({ trusted: true });
    });

    const searchInput = screen.getByRole('searchbox', { name: '按成员 ID 搜索令牌' });
    fireEvent.change(searchInput, { target: { value: '  CHeN  ' } });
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

    /* Revoke dynamic token via confirm */
    const chenRow = within(tokensRegion).getByText('chen').closest('tr')!;
    fireEvent.click(within(chenRow).getByRole('button', { name: '撤销令牌' }));
    const tokenDialog = await screen.findByRole('dialog');
    fireEvent.click(within(tokenDialog).getByRole('button', { name: '确认撤销' }));
    await waitFor(() => {
      expect(calls.some((c) => c.method === 'POST' && c.path === '/api/admin/tokens/tok_dyn1/revoke')).toBe(true);
    });
  });

  it('displays label and expires_at, separates active vs historical tokens, distinguishes expired/inactive from revoked, and filters by role and member (#291)', async () => {
    const richTokens: TokenRecord[] = [
      {
        token_id: 'tok_active_1',
        token_hint: 'pmt_a1…1111',
        label: '主力工作站',
        member_id: 'alice',
        role: 'planner',
        roles: ['planner'],
        active: true,
        source: 'pat',
        created_at: NOW - 3600,
        expires_at: null,
        revoked_at: null,
      },
      {
        token_id: 'tok_active_2',
        token_hint: 'pmt_b2…2222',
        label: '验证容器',
        member_id: 'bob',
        role: 'verifier',
        roles: ['verifier'],
        active: true,
        source: 'pat',
        created_at: NOW - 1800,
        expires_at: NOW + 86400,
        revoked_at: null,
      },
      {
        token_id: 'tok_expired',
        token_hint: 'pmt_e3…3333',
        label: '短期测试令牌',
        member_id: 'alice',
        role: 'prover',
        roles: ['prover'],
        active: false,
        source: 'pat',
        created_at: NOW - 90000,
        expires_at: NOW - 600,
        revoked_at: null,
      },
      {
        token_id: 'tok_revoked',
        token_hint: 'pmt_r4…4444',
        label: '已撤回旧令牌',
        member_id: 'bob',
        role: 'prover',
        roles: ['prover'],
        active: false,
        source: 'pat',
        created_at: NOW - 100000,
        expires_at: null,
        revoked_at: NOW - 1200,
      },
      {
        token_id: 'tok_inactive',
        token_hint: 'pmt_i5…5555',
        label: '替代令牌',
        member_id: 'carol',
        role: 'prover',
        roles: ['prover'],
        active: false,
        source: 'pat',
        created_at: NOW - 50000,
        expires_at: null,
        revoked_at: null,
      },
    ];

    mockHost(adminBaseRoutes({ '/api/admin/tokens': { body: richTokens } }));
    renderAdmin('/admin?tab=access');

    const activeRegion = await screen.findByRole('region', { name: '成员令牌列表' });
    expect(await within(activeRegion).findByText('备注 主力工作站')).toBeVisible();
    expect(within(activeRegion).getByText('永不过期')).toBeVisible();
    expect(within(activeRegion).getByText('备注 验证容器')).toBeVisible();
    // Inactive tokens belong in the historical section, not mixed ahead of active ones.
    expect(within(activeRegion).queryByText('pmt_e3…3333')).toBeNull();
    expect(within(activeRegion).queryByText('pmt_r4…4444')).toBeNull();

    // Expand historical tokens and check truthful status badges (never falsely "已吊销").
    fireEvent.click(screen.getByText(/历史 \/ 已失效令牌/));
    const historyRegion = screen.getByRole('region', { name: '历史成员令牌列表' });
    const expiredRow = within(historyRegion).getByText('pmt_e3…3333').closest('tr')!;
    expect(within(expiredRow).getByText('已过期')).toBeVisible();
    expect(within(expiredRow).queryByText('已吊销')).toBeNull();

    const revokedRow = within(historyRegion).getByText('pmt_r4…4444').closest('tr')!;
    expect(within(revokedRow).getByText('已吊销')).toBeVisible();

    const inactiveRow = within(historyRegion).getByText('pmt_i5…5555').closest('tr')!;
    expect(within(inactiveRow).getByText('已失效')).toBeVisible();
    expect(within(inactiveRow).queryByText('已吊销')).toBeNull();

    // Role filter narrows to verifier tokens only.
    fireEvent.change(screen.getByLabelText('按角色筛选令牌'), { target: { value: 'verifier' } });
    expect(within(activeRegion).getByText('bob')).toBeVisible();
    expect(within(activeRegion).queryByText('alice')).toBeNull();

    // Clear role filter, then select member "alice" via quick-pick pills.
    fireEvent.change(screen.getByLabelText('按角色筛选令牌'), { target: { value: '' } });
    const memberGroup = screen.getByRole('group', { name: '按成员查看 PAT' });
    fireEvent.click(within(memberGroup).getByRole('button', { name: /alice/ }));
    expect(within(activeRegion).getByText('alice')).toBeVisible();
    expect(within(activeRegion).queryByText('bob')).toBeNull();
  });
});

describe('Tab 3: Notices & settings (409 conflict, contract-only payloads)', () => {
  it('publishes and revokes notices, handles versioned setting 409 conflict, and never posts the retired override payload', async () => {
    let settingState = { value: true, startup: true, overridden: false, version: 0 };
    let rejectWith409 = true;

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
            if (rejectWith409) {
              rejectWith409 = false;
              settingState = { value: false, startup: true, overridden: true, version: 1 };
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
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: '确认发布' }));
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
    fireEvent.click(screen.getByRole('tab', { name: '公告与设置' }));
    expect(screen.getByLabelText('公告正文')).toHaveValue('未发布的通知');
    expect(toggle).not.toBeChecked();
    fireEvent.click(within(settingCard).getByRole('button', { name: '保存设置' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: '确认保存设置' }));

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
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: '确认保存设置' }));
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

  it.each(['visibilitychange', '刷新设置'])('keeps the v0 draft when %s reads the same value at v2', async (refresh) => {
    const key = 'planner_can_create_tasks';
    let setting = { value: true, startup: true, overridden: false, version: 0 };
    const { calls } = configHost({
      '/api/site-notices': { body: { notices: [] } },
      '/api/admin/settings': () => ({ body: { [key]: setting } }),
      'POST /api/admin/settings': (init) => {
        const body = JSON.parse(String(init?.body)) as { expected: number; value: boolean };
        if (body.expected !== setting.version) return { status: 409, body: { error: 'version mismatch' } };
        setting = { ...setting, value: body.value, overridden: true, version: setting.version + 1 };
        return { body: setting };
      },
    });
    const writes = () => calls.filter((c) => c.method === 'POST' && c.path === '/api/admin/settings').map((c) => c.body);
    renderConfigTab(null, { overviewReady: true });
    const card = within((await screen.findByText(key)).closest('article')!);
    const toggle = card.getByRole('switch');
    fireEvent.click(toggle);
    // Another administrator switched the setting off and back on while the draft was open.
    setting = { ...setting, overridden: true, version: 2 };
    if (refresh === 'visibilitychange') fireEvent(document, new Event('visibilitychange'));
    else fireEvent.click(screen.getByRole('button', { name: refresh }));
    expect(await card.findByText('v2')).toBeVisible();
    expect(toggle).not.toBeChecked();
    expect(card.getByRole('alert')).toHaveTextContent(/编辑时.*v0.*开启.*当前.*v2.*开启.*草稿.*关闭/);
    expect(writes()).toEqual([]);
    fireEvent.click(card.getByRole('button', { name: '保存设置' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: '确认保存设置' }));
    expect(await card.findByText(/409 冲突/)).toBeVisible();
    expect(writes()).toEqual([{ key, expected: 0, value: false }]);
    fireEvent.click(card.getByRole('button', { name: '重新应用草稿' }));
    expect(card.queryByRole('alert')).toBeNull();
    expect(toggle).not.toBeChecked();
    expect(writes()).toHaveLength(1);
    fireEvent.click(card.getByRole('button', { name: '保存设置' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: '确认保存设置' }));
    expect(await card.findByText('v3')).toBeVisible();
    expect(writes()[1]).toEqual({ key, expected: 2, value: false });
  });

  it('keeps an unversioned draft through a failed reset and later refresh until the user reloads', async () => {
    const key = 'lease_seconds';
    let setting = { value: 10, startup: 5, overridden: true };
    const { calls } = configHost({
      '/api/site-notices': { body: { notices: [] } },
      '/api/admin/settings': () => ({ body: { [key]: setting } }),
      'POST /api/admin/settings': { status: 409, body: { error: 'value mismatch' } },
    });
    renderConfigTab(null, { overviewReady: true });
    const card = within((await screen.findByRole('spinbutton')).closest('article')!);
    const input = card.getByRole('spinbutton');
    fireEvent.change(input, { target: { value: '25' } });
    setting = { ...setting, value: 15 };
    // The first signal of the remote change is the 409, before any background read.
    fireEvent.click(card.getByRole('button', { name: '恢复启动值' }));
    expect(await card.findByText(/409 冲突/)).toBeVisible();
    expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ key, expected: 10, value: null });
    expect(await card.findByText('当前：15')).toBeVisible();
    expect(card.getByRole('alert')).toHaveTextContent(/编辑时.*10.*当前.*15.*草稿.*25/);
    setting = { ...setting, value: 20 };
    fireEvent.click(screen.getByRole('button', { name: '刷新设置' }));
    expect(await card.findByText('当前：20')).toBeVisible();
    expect(input).toHaveValue(25);
    fireEvent.click(card.getByRole('button', { name: '刷新重载' }));
    expect(input).toHaveValue(20);
    expect(card.queryByRole('alert')).toBeNull();
  });

  it('keeps the draft if the conflict read fails and only reapplies to the version the user reviewed', async () => {
    const key = 'planner_can_create_tasks';
    let version = 0;
    let failRead = false;
    const { calls } = configHost({
      '/api/site-notices': { body: { notices: [] } },
      '/api/admin/settings': () => failRead
        ? { status: 500, body: { error: 'unavailable' } }
        : { body: { [key]: { value: true, startup: true, overridden: true, version } } },
      'POST /api/admin/settings': { status: 409, body: { error: 'version mismatch' } },
    });
    renderConfigTab(null, { overviewReady: true });
    const card = within((await screen.findByText(key)).closest('article')!);
    const toggle = card.getByRole('switch');
    const refresh = screen.getByRole('button', { name: '刷新设置' });
    fireEvent.click(toggle);
    failRead = true;
    fireEvent.click(card.getByRole('button', { name: '保存设置' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: '确认保存设置' }));
    expect(await screen.findByText(/读取运行时设置失败/)).toBeVisible();
    expect(toggle).not.toBeChecked();
    expect(card.queryByRole('button', { name: '重新应用草稿' })).toBeNull();
    failRead = false;
    version = 2;
    fireEvent.click(refresh);
    fireEvent.click(await card.findByRole('button', { name: '重新应用草稿' }));
    version = 4;
    fireEvent.click(refresh);
    expect(await card.findByText('v4')).toBeVisible();
    expect(card.getByRole('alert')).toHaveTextContent(/编辑时.*v2.*当前.*v4/);
    fireEvent.click(card.getByRole('button', { name: '保存设置' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: '确认保存设置' }));
    expect(await card.findByText(/409 冲突/)).toBeVisible();
    expect(calls.filter((c) => c.method === 'POST').map((c) => c.body)).toEqual([
      { key, expected: 0, value: false },
      { key, expected: 2, value: false },
    ]);
  });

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
    await waitFor(() => expect(resolveB).toBeDefined());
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
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: '确认发布' }));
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
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: '确认发布' }));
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

  it('renders verifiers pool without calling retired health-events or cooldown routes', async () => {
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
    expect(calls.some((c) => c.path.includes('health-events') || c.path.includes('cooldown'))).toBe(false);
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

  it('distinguishes compiling capacity_expired, resource limits, draining, probing, cooldown, degraded, and offline dispatch & health states', async () => {
    const overview = sampleOverview();
    const live = {
      ...overview.live,
      workers: [
        {
          worker_id: 'worker-compiling-expired',
          status: 'ONLINE',
          trusted: true,
          trusted_dispatch: false,
          active_jobs: 2,
          max_concurrency: 4,
          member_id: 'alice',
        },
        {
          worker_id: 'worker-degraded',
          status: 'ONLINE',
          trusted: true,
          trusted_dispatch: false,
          active_jobs: 0,
          max_concurrency: 4,
          health_status: 'DEGRADED',
          member_id: 'bob',
        },
      ],
    };
    mockHost(
      adminBaseRoutes({
        '/api/admin/overview': { body: { ...overview, live } },
        '/api/verifiers': {
          body: {
            verifier_mode: 'remote',
            jobs: { QUEUED: 1, CLAIMED: 2, DONE: 20, FAILED: 1 },
            workers: [
              {
                worker_id: 'worker-compiling-expired',
                status: 'ONLINE',
                backend: 'lean',
                member_id: 'alice',
                active_jobs: 2,
                max_concurrency: 4,
                available_slots: 0,
                jobs_completed: 12,
                jobs_failed: 0,
                ready: false,
                trusted: true,
                trusted_dispatch: false,
                health_status: 'HEALTHY',
                capacity_reason: 'capacity_expired',
                capacity_expires_at: NOW - 20,
              },
              {
                worker_id: 'worker-idle-expired',
                status: 'ONLINE',
                backend: 'lean',
                member_id: 'carol',
                active_jobs: 0,
                max_concurrency: 4,
                jobs_completed: 3,
                jobs_failed: 0,
                ready: false,
                trusted: true,
                trusted_dispatch: false,
                health_status: 'HEALTHY',
                capacity_reason: 'capacity_expired',
              },
              {
                worker_id: 'worker-dynamic-mem',
                status: 'ONLINE',
                backend: 'lean',
                member_id: 'dave',
                active_jobs: 0,
                max_concurrency: 4,
                jobs_completed: 4,
                jobs_failed: 0,
                ready: false,
                trusted: true,
                trusted_dispatch: false,
                health_status: 'HEALTHY',
                capacity_reason: 'local resource reservation unavailable: DynamicMemory',
              },
              {
                worker_id: 'worker-cpu-budget',
                status: 'ONLINE',
                backend: 'lean',
                member_id: 'erin',
                active_jobs: 0,
                max_concurrency: 4,
                jobs_completed: 2,
                jobs_failed: 0,
                ready: false,
                trusted: true,
                trusted_dispatch: false,
                health_status: 'HEALTHY',
                capacity_reason: 'configured threads exceed CPU budget',
              },
              {
                worker_id: 'worker-draining',
                status: 'ONLINE',
                backend: 'lean',
                member_id: 'frank',
                active_jobs: 1,
                max_concurrency: 4,
                jobs_completed: 8,
                jobs_failed: 0,
                ready: false,
                trusted: true,
                trusted_dispatch: false,
                health_status: 'HEALTHY',
                capacity_reason: 'draining',
              },
              {
                worker_id: 'worker-degraded',
                status: 'ONLINE',
                backend: 'lean',
                member_id: 'bob',
                active_jobs: 0,
                max_concurrency: 4,
                jobs_completed: 5,
                jobs_failed: 9,
                ready: false,
                trusted: true,
                trusted_dispatch: false,
                health_status: 'DEGRADED',
                degraded_reason: 'CHRONIC_ENV_FAULTS',
              },
              {
                worker_id: 'worker-cooldown',
                status: 'ONLINE',
                backend: 'lean',
                member_id: 'grace',
                active_jobs: 0,
                max_concurrency: 2,
                jobs_completed: 6,
                jobs_failed: 1,
                ready: false,
                trusted: true,
                trusted_dispatch: false,
                health_status: 'COOLDOWN',
                cooldown_until: NOW + 600,
                cooldown_reason: 'ENV_FAULT',
              },
              {
                worker_id: 'worker-probing',
                status: 'PROBING',
                backend: 'lean',
                member_id: 'heidi',
                active_jobs: 0,
                max_concurrency: 2,
                jobs_completed: 0,
                jobs_failed: 0,
                ready: false,
                trusted: true,
                trusted_dispatch: false,
                health_status: 'STARTING',
                probe_pending: true,
              },
              {
                worker_id: 'worker-offline',
                status: 'OFFLINE',
                backend: 'lean',
                member_id: 'ivan',
                active_jobs: 0,
                max_concurrency: 2,
                jobs_completed: 1,
                jobs_failed: 0,
                ready: false,
                trusted: true,
                trusted_dispatch: false,
                health_status: 'OFFLINE',
              },
            ],
          },
        },
      }),
    );

    renderAdmin('/admin?tab=verifiers');
    const workersTable = await screen.findByRole('region', { name: '已登记验证节点' });
    const rowOf = (id: string) => within(workersTable).getByText(id).closest('tr')!;

    // Compiling capacity_expired: non-alert badge, green online dot, readable subtext
    const rowCompiling = (await within(workersTable).findByText('worker-compiling-expired')).closest('tr')!;
    expect(within(rowCompiling).getByText('编译中（容量待续报）')).toHaveAttribute('data-tone', 'skin');
    expect(within(rowCompiling).queryByText('暂停正式接单')).toBeNull();
    expect(within(rowCompiling).getByText('正常')).toHaveAttribute('data-tone', 'flesh');
    expect(within(rowCompiling).getByText('正在编译，容量租期已过期等待续报')).toBeVisible();
    expect(rowCompiling.querySelector('.admin-dot')).toHaveAttribute('data-online', 'true');

    // Idle capacity_expired
    const rowIdleExpired = rowOf('worker-idle-expired');
    expect(within(rowIdleExpired).getByText('容量租期过期')).toHaveAttribute('data-tone', 'muted');
    expect(within(rowIdleExpired).getByText('容量租期已过期，等待节点续报')).toBeVisible();

    // DynamicMemory & CPU budget resource limits
    const rowDynMem = rowOf('worker-dynamic-mem');
    expect(within(rowDynMem).getByText('资源受限暂停')).toHaveAttribute('data-tone', 'pit');
    expect(within(rowDynMem).getByText('本地可用内存不足（DynamicMemory）')).toBeVisible();

    const rowCpuBudget = rowOf('worker-cpu-budget');
    expect(within(rowCpuBudget).getByText('资源受限暂停')).toHaveAttribute('data-tone', 'pit');
    expect(within(rowCpuBudget).getByText('配置线程数超出 CPU 预算')).toBeVisible();

    // Draining
    const rowDraining = rowOf('worker-draining');
    expect(within(rowDraining).getByText('排空停止接单')).toHaveAttribute('data-tone', 'muted');
    expect(within(rowDraining).getByText('节点排空中')).toBeVisible();

    // DEGRADED: pit badge, localized Chinese, NOT green dot, NOT raw 'DEGRADED'
    const rowDegraded = rowOf('worker-degraded');
    expect(within(rowDegraded).getByText('环境降级暂停')).toHaveAttribute('data-tone', 'pit');
    expect(within(rowDegraded).getByText('环境降级')).toHaveAttribute('data-tone', 'pit');
    expect(within(rowDegraded).getByText('持续环境故障')).toBeVisible();
    expect(within(rowDegraded).queryByText('DEGRADED')).toBeNull();
    const degradedDot = rowDegraded.querySelector('.admin-dot')!;
    expect(degradedDot).not.toHaveAttribute('data-online', 'true');
    expect(degradedDot).toHaveAttribute('data-degraded', 'true');

    // COOLDOWN: pit badge, cooldown dot, not green dot
    const rowCooldown = rowOf('worker-cooldown');
    expect(within(rowCooldown).getByText('冷静期暂停')).toHaveAttribute('data-tone', 'pit');
    expect(within(rowCooldown).getByText('冷静中')).toHaveAttribute('data-tone', 'pit');
    expect(within(rowCooldown).getByText(/ENV_FAULT/)).toBeVisible();
    const cooldownDot = rowCooldown.querySelector('.admin-dot')!;
    expect(cooldownDot).not.toHaveAttribute('data-online', 'true');
    expect(cooldownDot).toHaveAttribute('data-cooldown', 'true');

    // PROBING (real Verifier wire row: status='PROBING', health_status='STARTING', probe_pending=true)
    const rowProbing = rowOf('worker-probing');
    expect(within(rowProbing).getByText('等待自检')).toHaveAttribute('data-tone', 'muted');
    expect(within(rowProbing).queryByText('离线未接单')).toBeNull();
    expect(within(rowProbing).getAllByText('自检中').length).toBeGreaterThanOrEqual(2);
    expect(within(rowProbing).queryByText('PROBING')).toBeNull();
    expect(within(rowProbing).queryByText('STARTING')).toBeNull();
    expect(rowProbing.querySelector('.admin-dot')).toHaveAttribute('data-online', 'true');

    // OFFLINE
    const rowOffline = rowOf('worker-offline');
    expect(within(rowOffline).getByText('离线未接单')).toHaveAttribute('data-tone', 'muted');
    expect(within(rowOffline).getAllByText('离线').length).toBeGreaterThanOrEqual(2);
    expect(within(rowOffline).queryByText('OFFLINE')).toBeNull();
    expect(rowOffline.querySelector('.admin-dot')).not.toHaveAttribute('data-online', 'true');

    // Summary counters report both cooldown and degraded workers
    expect(screen.getByText(/冷静期 1 个 · 降级 1 个/)).toBeVisible();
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
      {
        action: 'roles',
        github_id: 4410,
        roles: ['prover', 'trusted_verifier'],
        expected_roles: ['prover', 'draft_verifier'],
      },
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

  it('searches bound members and adjusts/disables members with expected_roles CAS and handles 409', async () => {
    const { state, calls } = mockGithubTeam([
      { login: 'proofsmith', github_id: 4410, member_id: 'bob', roles: ['prover'] },
      { login: 'ada-lovelace', github_id: 1815, member_id: 'ada', roles: ['admin', 'planner'] },
    ]);

    renderAdmin('/admin?tab=github');

    const searchInput = await screen.findByRole('searchbox', { name: '搜索 GitHub 团队成员' });
    fireEvent.change(searchInput, { target: { value: 'proofsmith' } });

    const membersRegion = screen.getByRole('region', { name: '已绑定 GitHub 成员' });
    expect(within(membersRegion).getByText('@proofsmith')).toBeInTheDocument();
    expect(within(membersRegion).queryByText('@ada-lovelace')).not.toBeInTheDocument();

    fireEvent.click(within(membersRegion).getByRole('button', { name: '调整角色' }));
    const roleDialog = await screen.findByRole('dialog');
    fireEvent.change(within(roleDialog).getByLabelText('成员主角色'), { target: { value: 'planner' } });
    fireEvent.click(within(roleDialog).getByRole('button', { name: '保存角色' }));
    await waitFor(() => {
      expect(githubPosts(calls, 'roles')[0]?.body).toEqual({
        action: 'roles',
        github_id: 4410,
        roles: ['planner'],
        expected_roles: ['prover'],
      });
    });

    fireEvent.click(await within(membersRegion).findByRole('button', { name: '停用成员' }));
    const removeDialog = await screen.findByRole('dialog');
    expect(within(removeDialog).getByText(/注销其登录会话，清空角色/)).toBeInTheDocument();
    fireEvent.click(within(removeDialog).getByRole('button', { name: '确认停用' }));
    await waitFor(() => {
      expect(githubPosts(calls, 'remove')[0]?.body).toEqual({
        action: 'remove',
        github_id: 4410,
        expected_roles: ['planner'],
      });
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
      requests: [],
      members: [{ login: 'octocat', github_id: 583231, member_id: 'octo', roles: ['prover'] }],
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
  it.each([
    ['generic non-Goldbach core+admin-control Host', ['health', 'runtime', 'live', 'tiers', 'notices', 'tasks', 'metrics', 'mcp', 'planner', 'admin-control']],
    ['sync health without admin control', ['tasks', 'planner', 'sync-health']],
    ['missing capabilities manifest', undefined],
  ])('hides Goldbach tab and clamps ?tab=goldbach to overview on %s (X02 SEAM-04)', async (_label, capabilities) => {
    const { calls } = mockHost(
      adminBaseRoutes({
        'GET /api/web/bootstrap': {
          body: {
            github_enabled: true,
            github_username: 'ada-lovelace',
            github_bound: true,
            installer_origin: null,
            ...(capabilities ? { capabilities } : {}),
          },
        },
      }),
    );

    renderAdmin('/admin?tab=goldbach');

    expect(await screen.findByText('当前站点未启用 Goldbach 同步能力组，已返回总览页。')).toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: 'Goldbach 同步' })).toBeNull();
    expect(screen.getByRole('tab', { name: '总览与运维' })).toHaveAttribute('aria-selected', 'true');
    expect(calls.some((c) => c.path.startsWith('/api/admin/goldbach'))).toBe(false);
  });

  it('renders plan + catalogue, opens source-only gap detail modal (BLIND-J1B-03), creates catalogue task, and updates policy', async () => {
    const { calls } = mockHost(
      adminBaseRoutes({
        'GET /api/web/bootstrap': {
          body: {
            github_enabled: true,
            github_username: 'ada-lovelace',
            github_bound: true,
            installer_origin: null,
            capabilities: ['admin-control', 'sync-health'],
          },
        },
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
            frozen_statement: 'theorem weak_goldbach : True := trivial',
            source: 'theorem weak_goldbach : True := by trivial',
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

    /* Open gap detail modal: source-only, no dead kproof toggle or certificate badge */
    fireEvent.click(within(catalogueRegion).getByRole('button', { name: 'L-task-001' }));
    const gapDialog = await screen.findByRole('dialog');
    expect(await within(gapDialog).findByText('Conjectures.Goldbach.Weak')).toBeInTheDocument();
    expect(within(gapDialog).queryByRole('button', { name: /kproof/ })).toBeNull();
    expect(within(gapDialog).queryByText(/证书就绪|证书未就绪/)).toBeNull();
    expect(calls.some((c) => c.path === '/api/admin/goldbach/L-task-001?submit_format=source')).toBe(true);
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

describe('#291 Parts 1 & 2 admin enhancements', () => {
  it('separates active vs historical notices, shows summary with full-text modal, offers clickable help tips, and confirms dangerous pause broadcasts', async () => {
    const longBody = `${'这是一条超长维护公告说明，用于验证表格摘要截断并支持点开查看全文。'.repeat(3)}\n第二行补充细节。`;
    const overview = sampleOverview({
      broadcasts: {
        schedule: { mode: 'normal', generation: 5, task_id: null, deadline: null },
        notices: [
          {
            id: 6,
            publisher: 'ada',
            body: longBody,
            audience: 'human',
            level: 'warning',
            public: true,
            action: 'inform',
            delivered: 12,
            acknowledged: 8,
            starts_at: NOW - 600,
            expires_at: NOW + 86400,
            revoked_at: null,
          },
          {
            id: 4,
            publisher: 'ada',
            body: '已被替代的旧调度广播',
            audience: 'agent',
            level: 'info',
            public: false,
            action: 'focus',
            delivered: 5,
            acknowledged: 5,
            starts_at: NOW - 7200,
            expires_at: null,
            revoked_at: null,
          },
          {
            id: 3,
            publisher: 'ada',
            body: '已撤销的历史公告',
            audience: 'human',
            level: 'info',
            public: false,
            action: 'inform',
            delivered: 3,
            acknowledged: 2,
            starts_at: NOW - 9000,
            expires_at: null,
            revoked_at: NOW - 1800,
          },
        ],
        leases: [],
      },
    });

    const { calls } = mockHost(
      adminBaseRoutes({
        '/api/admin/overview': { body: overview },
        '/api/site-notices': { body: { notices: [] } },
        '/api/admin/settings': {
          body: { planner_can_create_tasks: { value: true, startup: true, overridden: false, version: 0 } },
        },
        'POST /api/admin/notices': { body: { id: 7 } },
      }),
    );

    renderAdmin('/admin?tab=config');

    const activeRegion = await screen.findByRole('region', { name: '现有公告列表' });
    expect(await within(activeRegion).findByRole('button', { name: '查看全文' })).toBeVisible();
    // Expired / revoked / superseded notices belong in the collapsible historical section.
    expect(within(activeRegion).queryByText('已被替代的旧调度广播')).toBeNull();
    expect(within(activeRegion).queryByText('已撤销的历史公告')).toBeNull();
    // Destructive revoke button uses danger styling.
    expect(within(activeRegion).getByRole('button', { name: '撤销' })).toHaveClass('button-danger');

    // Clicking "查看全文" opens a modal containing the full notice text.
    fireEvent.click(within(activeRegion).getByRole('button', { name: '查看全文' }));
    const detailDialog = await screen.findByRole('dialog');
    expect(within(detailDialog).getByText(/第二行补充细节/)).toBeVisible();
    const closeBtns = within(detailDialog).getAllByRole('button', { name: '关闭' });
    fireEvent.click(closeBtns[closeBtns.length - 1]);

    // Historical section holds revoked & superseded notices.
    fireEvent.click(screen.getByText(/历史公告（已过期 \/ 已撤销 \/ 已替代）/));
    const historyRegion = screen.getByRole('region', { name: '历史公告列表' });
    expect(within(historyRegion).getByText('已被替代的旧调度广播')).toBeVisible();
    expect(within(historyRegion).getByText('已撤销的历史公告')).toBeVisible();

    // Clickable explanation toggles explain setting and broadcast action effects.
    const settingHelpBtn = screen.getByRole('button', { name: '查看允许 Planner 创建任务效果说明' });
    expect(settingHelpBtn).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(settingHelpBtn);
    expect(settingHelpBtn).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText(/可随时「恢复启动值」回退到服务启动配置/)).toBeVisible();

    // Publishing a high-impact pause broadcast uses danger button and asks for confirmation.
    fireEvent.change(screen.getByLabelText('动作'), { target: { value: 'pause' } });
    fireEvent.change(screen.getByLabelText('公告正文'), { target: { value: '紧急暂停新接单' } });
    const publishBtn = screen.getByRole('button', { name: '发布公告' });
    expect(publishBtn).toHaveClass('button-danger');
    fireEvent.click(publishBtn);

    const pauseDialog = await screen.findByRole('dialog');
    expect(within(pauseDialog).getByText(/暂停领取新的证明节点/)).toBeVisible();
    fireEvent.click(within(pauseDialog).getByRole('button', { name: '确认发布暂停广播' }));
    await waitFor(() => {
      expect(
        calls.some(
          (c) =>
            c.method === 'POST' &&
            c.path === '/api/admin/notices' &&
            (c.body as Record<string, unknown>).action === 'pause',
        ),
      ).toBe(true);
    });
  });

  it('orders online verifiers before offline verifiers by default and retains muted 0-count audit entry in GithubTab', async () => {
    const overview = sampleOverview({
      live: {
        ...sampleOverview().live,
        workers: [
          { worker_id: 'w-offline-1', status: 'OFFLINE', active_jobs: 0, max_concurrency: 4, trusted: true },
          { worker_id: 'w-online-1', status: 'ONLINE', active_jobs: 1, max_concurrency: 4, trusted: true },
        ],
      },
      github: {
        deadline: null,
        requests: [],
        members: [{ github_id: 101, login: 'ada', member_id: 'ada', roles: ['admin'] }],
        legacy: [],
        audit: [],
      },
    });
    mockHost(
      adminBaseRoutes({
        '/api/admin/overview': { body: overview },
        '/api/verifiers': {
          body: {
            verifier_mode: 'remote',
            online_workers: 1,
            total_workers: 2,
            workers: [
              { worker_id: 'w-offline-1', status: 'OFFLINE', backend: 'lean', active_jobs: 0, max_concurrency: 4, jobs_completed: 99, jobs_failed: 0, trusted: true },
              { worker_id: 'w-online-1', status: 'ONLINE', backend: 'lean', active_jobs: 1, max_concurrency: 4, jobs_completed: 5, jobs_failed: 0, trusted: true },
            ],
            jobs: { QUEUED: 0, CLAIMED: 1, DONE: 104, FAILED: 0 },
          },
        },
      }),
    );

    renderAdmin('/admin?tab=verifiers');
    const workersTable = await screen.findByRole('region', { name: '已登记验证节点' });
    await within(workersTable).findByText('w-online-1');
    const rows = within(workersTable).getAllByRole('row').slice(1);
    expect(rows[0].textContent).toContain('w-online-1');
    expect(rows[1].textContent).toContain('w-offline-1');

    // Switch to GitHub tab: 0-count audit log remains visible & muted, and deactivate button uses danger styling.
    fireEvent.click(screen.getByRole('tab', { name: 'GitHub 团队' }));
    const auditSummary = await screen.findByText('最近团队管理审计日志');
    const auditDetails = auditSummary.closest('details')!;
    expect(auditDetails).toHaveAttribute('data-empty', 'true');
    expect(within(auditDetails).getByText('0 条')).toBeVisible();
    const membersRegion = screen.getByRole('region', { name: '已绑定 GitHub 成员' });
    expect(within(membersRegion).getByRole('button', { name: '停用成员' })).toHaveClass('button-danger');
  });
});

describe('Model directory management', () => {
  const row = { version: 'v1', model_id: 'example-model', tier: 'B', aliases: ['example-alias'] };
  const routes = (extra: Record<string, MockRoute> = {}) => adminBaseRoutes({
    'GET /api/admin/model-tiers': { body: { models: [row] } },
    ...extra,
  });

  function changingDirectory() {
    const current = {
      version: 4, digest: 'same-prefix-1', actor: 'first-admin', offline: false, legacy: false, overviewOffline: false,
    };
    const { calls } = mockHost(routes({
      'GET /api/admin/overview': () => current.overviewOffline ? { status: 503, body: { error: 'overview offline' } } : ({
        body: sampleOverview({
          tier_reload: current.legacy ? null : {
            version: current.version, digest: current.digest, global_rule_count: 1, member_rule_count: 0, member_count: 0,
          },
        }),
      }),
      'GET /api/admin/model-tiers': () => current.offline ? { status: 503, body: { error: 'directory offline' } } : { body: {
        models: [{ ...row, version: current.actor, source: 'override' }],
        audit: current.legacy ? undefined : [{ actor: current.actor, action: 'put', model_id: row.model_id, aliases: [], changed_at: NOW }],
      } },
    }));
    renderAdmin('/admin?tab=models');
    const reads = () => calls.filter(call => call.path === '/api/admin/model-tiers').length;
    const poll = () => act(async () => { await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS); });
    return { current, calls, reads, poll };
  }

  it('updates history for remote edits and cutovers without dropping drafts or polling an unchanged directory', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      const { current, calls, reads, poll } = changingDirectory();
      fireEvent.click(await screen.findByText('最近变更审计'));
      expect(screen.getByText('first-admin')).toBeVisible();
      fireEvent.click(screen.getByRole('button', { name: '编辑' }));
      const aliases = screen.getByLabelText('别名（逗号或换行分隔）');
      fireEvent.change(aliases, { target: { value: 'external-draft' } });
      await poll();
      expect(reads()).toBe(1);
      // Same process counter and same displayed prefix, different full digest.
      current.digest = 'same-prefix-2';
      current.actor = 'second-admin';
      await poll();
      expect(screen.getByText('second-admin')).toBeVisible();
      expect(screen.queryByText('first-admin')).toBeNull();
      expect(aliases).toHaveValue('external-draft');
      expect(screen.getByRole('button', { name: '保存修改' })).toBeDisabled();
      fireEvent.submit(aliases.closest('form')!);
      expect(calls.some(call => call.method === 'PUT')).toBe(false);
      // The version can decrease after a Host restart.
      current.version = 1;
      current.actor = 'third-admin';
      await poll();
      expect(screen.getByText('third-admin')).toBeVisible();
      expect(reads()).toBe(3);
      expect(aliases).toHaveValue('external-draft');
      await poll();
      expect(reads()).toBe(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(['restart', 'rollback'])('refreshes history once after a %s with the same version and digest', async (mode) => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      let switched = false;
      const { calls } = mockHost(routes({
        'GET /api/admin/overview': () => {
          const body = sampleOverview({
            tier_reload: { version: 1, digest: 'unchanged', global_rule_count: 0, member_rule_count: 0, member_count: 0 },
          });
          if (switched) body.live.runtime.host_started_at = NOW - 60;
          return { body };
        },
        'GET /api/admin/model-tiers': () => {
          if (switched && mode === 'rollback') return { body: { models: [row] } };
          // Adding and deleting a temporary model changes only the audit after restart.
          const audit = switched ? ['delete', 'put'].map(action => ({
            action, actor: 'other-admin', model_id: 'temporary-model', aliases: [], changed_at: NOW,
          })) : [];
          return { body: { models: [{ ...row, source: 'override' }], audit } };
        },
      }));
      renderAdmin('/admin?tab=models');
      fireEvent.click(await screen.findByText('最近变更审计'));
      fireEvent.click(screen.getByRole('button', { name: '编辑' }));
      const aliases = screen.getByLabelText('别名（逗号或换行分隔）');
      fireEvent.change(aliases, { target: { value: 'unsaved-alias' } });
      switched = true;
      await act(async () => { await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS); });
      if (mode === 'rollback') expect(screen.queryByText('最近变更审计')).toBeNull();
      else expect(screen.getAllByText('temporary-model')).toHaveLength(2);
      expect(aliases).toHaveValue('unsaved-alias');
      await act(async () => { await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS); });
      expect(calls.filter(call => call.path === '/api/admin/model-tiers')).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('marks stale history on a failed refresh and retries on the next overview, not in a loop', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      const { current, reads, poll } = changingDirectory();
      fireEvent.click(await screen.findByText('最近变更审计'));
      current.version += 1;
      current.actor = 'other-admin';
      current.offline = true;
      await poll();
      expect(screen.getByRole('alert')).toHaveTextContent('directory offline');
      expect(screen.getByRole('button', { name: '编辑' })).toBeDisabled();
      expect(reads()).toBe(2);
      current.offline = false;
      await poll();
      expect(screen.getByText('other-admin')).toBeVisible();
      expect(screen.getByRole('button', { name: '编辑' })).toBeEnabled();
      expect(reads()).toBe(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it('withdraws history when a cutover removes tier metadata and stays quiet on the legacy Host', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      const { current, reads, poll } = changingDirectory();
      fireEvent.click(await screen.findByText('最近变更审计'));
      current.legacy = true;
      await poll();
      expect(screen.queryByText('最近变更审计')).toBeNull();
      expect(screen.getByText('example-model')).toBeVisible();
      await poll();
      expect(reads()).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('recovers after a failed directory read on a Host without tier metadata', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      const { current, reads, poll } = changingDirectory();
      fireEvent.click(await screen.findByText('最近变更审计'));
      current.legacy = true;
      current.offline = true;
      await poll();
      expect(screen.getByRole('alert')).toHaveTextContent('directory offline');
      expect(screen.getByRole('button', { name: '编辑' })).toBeDisabled();
      current.offline = false;
      current.overviewOffline = true;
      await poll();
      expect(reads()).toBe(2);
      current.overviewOffline = false;
      await poll();
      expect(screen.queryByText('最近变更审计')).toBeNull();
      expect(screen.getByRole('button', { name: '编辑' })).toBeEnabled();
      await poll();
      expect(reads()).toBe(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([false, true])('reads a changed directory once after explicit refresh (overview fails: %s)', async (offline) => {
    const { current, reads } = changingDirectory();
    fireEvent.click(await screen.findByText('最近变更审计'));
    current.version += 1;
    current.actor = 'other-admin';
    current.overviewOffline = offline;
    const section = screen.getByRole('region', { name: '模型目录管理' });
    fireEvent.click(within(section).getByRole('button', { name: '刷新' }));
    expect(await screen.findByText('other-admin')).toBeVisible();
    expect(screen.getByText(offline ? 'v4' : 'v5')).toBeVisible();
    expect(screen.getByRole('button', { name: '编辑' })).toBeEnabled();
    expect(reads()).toBe(2);
  });

  it('keeps ordinary users out of the model management API', async () => {
    writeStoredToken('pm_mock_member');
    const { calls } = mockHost({
      'GET /api/web/bootstrap': { body: { github_enabled: true, github_username: 'member', github_bound: true, installer_origin: null } },
      '/api/health': { body: { ok: true, role: 'prover', roles: ['prover'], member_id: 'bob' } },
    });
    renderAdmin('/admin?tab=models');
    expect(await screen.findByText('当前账号没有管理员权限')).toBeInTheDocument();
    expect(calls.some((call) => call.path.includes('/api/admin/model-tiers'))).toBe(false);
  });

  it('reports an old Host as unavailable', async () => {
    mockHost(routes({ 'GET /api/admin/model-tiers': { status: 404, body: { error: 'not found' } } }));
    renderAdmin('/admin?tab=models');
    expect(await screen.findByText(/当前 Host 尚未提供模型目录管理接口/)).toBeInTheDocument();
  });

  it('renders an empty catalog', async () => {
    mockHost(routes({ 'GET /api/admin/model-tiers': { body: { models: [] } } }));
    renderAdmin('/admin?tab=models');
    expect(await screen.findByText('模型目录为空。')).toBeInTheDocument();
  });

  it.each(['changed', 'deleted'])('keeps the draft when another tab %s the model', async (change) => {
    let notify = () => {};
    vi.stubGlobal('BroadcastChannel', class {
      set onmessage(handler: () => void) { notify = handler; }
      close() {}
    });
    let models = [row];
    const { calls } = mockHost(routes({
      'GET /api/admin/model-tiers': () => ({ body: { models } }),
    }));
    renderAdmin('/admin?tab=models');
    fireEvent.click(await screen.findByRole('button', { name: '编辑' }));
    const aliases = screen.getByLabelText('别名（逗号或换行分隔）');
    fireEvent.change(aliases, { target: { value: 'my-draft' } });
    models = change === 'changed' ? [{ ...row, tier: 'C', version: 'v2' }] : [];
    act(notify);
    expect(await screen.findByText(/该模型已被修改或删除/)).toBeInTheDocument();
    expect(aliases).toHaveValue('my-draft');
    expect(screen.getByRole('button', { name: '保存修改' })).toBeDisabled();
    fireEvent.submit(aliases.closest('form')!);
    expect(calls.some((call) => call.method === 'PUT')).toBe(false);
  });

  it('notifies other tabs if the save completes after leaving the model panel', async () => {
    const sent = vi.fn();
    vi.stubGlobal('BroadcastChannel', class {
      closed = false;
      postMessage(value: string) { if (!this.closed) sent(value); }
      close() { this.closed = true; }
    });
    const { fetchMock } = mockHost(routes());
    renderAdmin('/admin?tab=models');
    fireEvent.click(await screen.findByRole('button', { name: '编辑' }));
    let finish!: (response: Response) => void;
    const pending = new Promise<Response>((resolve) => { finish = resolve; });
    fetchMock.mockReturnValueOnce(pending);
    fireEvent.click(screen.getByRole('button', { name: '保存修改' }));
    fireEvent.click(screen.getByRole('tab', { name: '总览与运维' }));
    await waitFor(() => expect(screen.queryByLabelText('规范 model_id')).toBeNull());
    expect(sent).not.toHaveBeenCalled();
    finish(new Response(JSON.stringify({ ...row, version: 'v2' })));
    await waitFor(() => expect(sent).toHaveBeenCalledWith('refresh'));
  });

  it('preserves a draft rejected by the Host after the last read', async () => {
    let models = [row];
    mockHost(routes({
      'GET /api/admin/model-tiers': () => ({ body: { models } }),
      'PUT /api/admin/model-tiers/example-model?version=v1': () => {
        models = [{ ...row, tier: 'C', version: 'v2' }];
        return { status: 409, body: { error: 'model version conflict' } };
      },
    }));
    renderAdmin('/admin?tab=models');
    fireEvent.click(await screen.findByRole('button', { name: '编辑' }));
    fireEvent.change(screen.getByLabelText('等级'), { target: { value: 'A' } });
    fireEvent.click(screen.getByRole('button', { name: '保存修改' }));
    expect(await screen.findByText(/该模型已被修改或删除/)).toBeInTheDocument();
    expect(screen.getByLabelText('等级')).toHaveValue('A');
    expect(screen.getByText('model version conflict')).toBeInTheDocument();
  });

  it('blocks stale actions after a successful create if refreshing fails', async () => {
    let saved = false;
    mockHost(routes({
      'GET /api/admin/model-tiers': () => saved
        ? { status: 500, body: { error: 'catalog offline' } }
        : { body: { models: [row] } },
      'PUT /api/admin/model-tiers/new-model?version=new': () => {
        saved = true;
        return { body: { ...row, model_id: 'new-model', version: 'v2' } };
      },
    }));
    renderAdmin('/admin?tab=models');
    fireEvent.change(await screen.findByLabelText('规范 model_id'), { target: { value: 'new-model' } });
    fireEvent.click(screen.getByRole('button', { name: '新增模型' }));
    expect(await screen.findByText('catalog offline')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '编辑' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '删除' })).toBeDisabled();
  });

  it('preserves a failed form and lets the admin cancel or confirm deletion and change tier', async () => {
    let savedBody: unknown;
    let models = [row];
    const { calls } = mockHost(routes({
      'PUT /api/admin/model-tiers/new-model?version=new': (init) => { savedBody = JSON.parse(String(init?.body)); return { status: 400, body: { error: 'alias conflict' } }; },
      'PUT /api/admin/model-tiers/example-model?version=v1': { body: { ...row, tier: 'S' } },
      'GET /api/admin/model-tiers': () => ({ body: { models } }),
      'DELETE /api/admin/model-tiers/example-model?version=v1': () => {
        models = [];
        return { status: 204 };
      },
    }));
    renderAdmin('/admin?tab=models');
    await screen.findByText('example-model');
    fireEvent.change(screen.getByLabelText('规范 model_id'), { target: { value: 'new-model' } });
    fireEvent.change(screen.getByLabelText('别名（逗号或换行分隔）'), { target: { value: 'new-alias' } });
    fireEvent.click(screen.getByRole('button', { name: '新增模型' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('alias conflict');
    expect(screen.getByLabelText('规范 model_id')).toHaveValue('new-model');
    expect(savedBody).toEqual({ tier: 'B', aliases: ['new-alias'] });

    fireEvent.click(screen.getByRole('button', { name: '编辑' }));
    fireEvent.change(screen.getByLabelText('等级'), { target: { value: 'S' } });
    fireEvent.click(screen.getByRole('button', { name: '保存修改' }));
    await waitFor(() => expect(calls.some((call) => call.method === 'PUT' && call.path.endsWith('/example-model?version=v1'))).toBe(true));
    expect(calls.find((call) => call.method === 'PUT' && call.path.endsWith('/example-model?version=v1'))?.body).toEqual({ tier: 'S', aliases: ['example-alias'] });

    fireEvent.click(screen.getByRole('button', { name: '删除' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('example-model');
    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }));
    expect(calls.some((call) => call.method === 'DELETE')).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: '删除' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: '确认删除' }));
    expect(await screen.findByText('模型目录为空。')).toBeInTheDocument();
  });

  it('renders source badges, override-only filter, and audit history when provided by Host', async () => {
    const models = [
      { version: 'v1', model_id: 'gpt-6.2-astra', tier: 'S', aliases: [], source: 'catalog' },
      { version: 'v2', model_id: 'custom-model', tier: 'A', aliases: ['custom-a'], source: 'override' },
      { version: 'v3', model_id: 'chatgpt-dot', tier: 'S', aliases: [], source: 'routing_default' },
    ];
    const audit = [
      {
        id: 11,
        actor: 'alice',
        changed_at: '2026-12-31T10:15:00Z',
        action: 'put',
        model_id: 'custom-model',
        tier: 'A',
        aliases: ['custom-a'],
      },
      {
        id: 10,
        actor: 'bob',
        changed_at: NOW - 600,
        action: 'delete',
        model_id: 'retired-model',
        tier: null,
        aliases: [],
      },
    ];
    mockHost(routes({ 'GET /api/admin/model-tiers': { body: { models, audit } } }));
    renderAdmin('/admin?tab=models');

    expect(await screen.findByText('gpt-6.2-astra')).toBeInTheDocument();
    expect(screen.getByText('评测基准')).toBeInTheDocument();
    expect(screen.getByText('人工覆盖')).toBeInTheDocument();
    expect(screen.getByText('路由默认')).toBeInTheDocument();

    const [catalogTable, auditTable] = screen.getAllByRole('table');
    const overrideCheckbox = screen.getByLabelText('仅看人工覆盖 (override)');
    fireEvent.click(overrideCheckbox);
    expect(within(catalogTable).getByText('custom-model')).toBeInTheDocument();
    expect(within(catalogTable).queryByText('gpt-6.2-astra')).toBeNull();
    expect(within(catalogTable).queryByText('chatgpt-dot')).toBeNull();

    fireEvent.click(overrideCheckbox);
    expect(within(catalogTable).getByText('gpt-6.2-astra')).toBeInTheDocument();

    expect(screen.getByText('最近变更审计')).toBeInTheDocument();
    expect(screen.getByText('2 条')).toBeInTheDocument();
    expect(within(auditTable).getByText('retired-model')).toBeInTheDocument();
    expect(within(auditTable).getByText('alice')).toBeInTheDocument();
  });

  it('omits source column and audit section cleanly when Host does not expose them', async () => {
    mockHost(routes());
    renderAdmin('/admin?tab=models');
    expect(await screen.findByText('example-model')).toBeInTheDocument();
    expect(screen.queryByLabelText('仅看人工覆盖 (override)')).toBeNull();
    expect(screen.queryByText('最近变更审计')).toBeNull();
  });

  it('displays tier_reload metadata, override priority notice, and updates summary across reload and Host cutover v4->v1', async () => {
    const sent = vi.fn();
    vi.stubGlobal('BroadcastChannel', class {
      postMessage(value: string) { sent(value); }
      close() {}
    });
    let currentTierReload = {
      version: 3,
      digest: 'abcdef1234567890',
      global_rule_count: 2,
      member_rule_count: 1,
      member_count: 1,
    };
    const buildOverview = () => sampleOverview({
      config: {
        ...sampleOverview().config,
        tier_reload_supported: true,
        tier_reload_status: 'ready',
      },
      tier_reload: { ...currentTierReload },
    });
    const { calls } = mockHost(routes({
      'GET /api/admin/overview': () => ({ body: buildOverview() }),
      'POST /api/admin/model-tiers/reload': () => {
        currentTierReload = {
          version: 4,
          digest: '9988776655443322',
          global_rule_count: 3,
          member_rule_count: 2,
          member_count: 2,
        };
        return { body: { ...currentTierReload } };
      },
    }));
    renderAdmin('/admin?tab=models');

    expect(await screen.findByText('v3')).toBeInTheDocument();
    expect(screen.getByText('abcdef123456')).toBeInTheDocument();
    expect(screen.getByText(/生效中的覆盖规则：成员精确规则 1 条（1 名成员） · 全局覆盖规则 2 条/)).toBeInTheDocument();
    expect(screen.getByText(/成员精确 > 全局精确 > 全局通配符 > 基础目录 > U/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '按身份试查' })).toHaveAttribute('href', '/monitor?tab=models');

    fireEvent.click(screen.getByRole('button', { name: '重载文件覆盖层' }));
    expect(await screen.findByText('v4')).toBeInTheDocument();
    expect(screen.getByText('998877665544')).toBeInTheDocument();
    expect(calls.some((call) => call.method === 'POST' && call.path === '/api/admin/model-tiers/reload')).toBe(true);
    expect(sent).toHaveBeenCalledWith('refresh');

    // Simulate blue/green cutover or Host restart where per-process version resets from v4 to v1
    // with a different digest and rule counts; subsequent successful overview must win.
    currentTierReload = {
      version: 1,
      digest: '0011223344556677',
      global_rule_count: 0,
      member_rule_count: 0,
      member_count: 0,
    };
    const modelsSection = screen.getByRole('region', { name: '模型目录管理' });
    fireEvent.click(within(modelsSection).getByRole('button', { name: '刷新' }));
    expect(await screen.findByText('v1')).toBeInTheDocument();
    expect(screen.getByText('001122334455')).toBeInTheDocument();
    expect(screen.queryByText('v4')).toBeNull();
    expect(screen.queryByText(/生效中的覆盖规则/)).toBeNull();
  });

  it('replaces a cached POST reload summary when subsequent overview arrives with lower version or new digest without manual refresh', async () => {
    let overviewStep = 0;
    const overviewSnapshots = [
      { version: 3, digest: 'aaaa111122223333', global_rule_count: 1, member_rule_count: 0, member_count: 0 },
      // Immediately after POST returns v4, overview comes back from a new Host slot at v1
      { version: 1, digest: 'bbbb444455556666', global_rule_count: 0, member_rule_count: 1, member_count: 1 },
      // Same version v1 but digest changed
      { version: 1, digest: 'cccc777788889999', global_rule_count: 2, member_rule_count: 1, member_count: 1 },
    ];
    mockHost(routes({
      'GET /api/admin/overview': () => {
        const snap = overviewSnapshots[Math.min(overviewStep, overviewSnapshots.length - 1)];
        overviewStep += 1;
        return {
          body: sampleOverview({
            config: { ...sampleOverview().config, tier_reload_supported: true, tier_reload_status: 'ready' },
            tier_reload: snap,
          }),
        };
      },
      'POST /api/admin/model-tiers/reload': {
        body: { version: 4, digest: '9999000011112222', global_rule_count: 4, member_rule_count: 0, member_count: 0 },
      },
    }));
    renderAdmin('/admin?tab=models');
    expect(await screen.findByText('v3')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '重载文件覆盖层' }));
    expect(await screen.findByText('v1')).toBeInTheDocument();
    expect(screen.getByText('bbbb44445555')).toBeInTheDocument();
    expect(screen.queryByText('v4')).toBeNull();

    const modelsSection = screen.getByRole('region', { name: '模型目录管理' });
    fireEvent.click(within(modelsSection).getByRole('button', { name: '刷新' }));
    expect(await screen.findByText('cccc77778888')).toBeInTheDocument();
  });

  it('matches only exact cutover 503, blocks writes including DELETE while read-only, and distinguishes generic 503', async () => {
    const overviewWithReload = sampleOverview({
      config: {
        ...sampleOverview().config,
        tier_reload_supported: true,
        tier_reload_status: 'ready',
      },
      tier_reload: {
        version: 2,
        digest: '1122334455667788',
        global_rule_count: 0,
        member_rule_count: 0,
        member_count: 0,
      },
    });
    let putStatus = 'generic-503';
    const { calls } = mockHost(routes({
      'GET /api/admin/overview': { body: overviewWithReload },
      'PUT /api/admin/model-tiers/example-model?version=v1': () => (
        putStatus === 'generic-503'
          ? { status: 503, body: { error: 'service_unavailable' } }
          : { status: 503, body: { error: 'model catalog writes paused during host cutover' } }
      ),
      'DELETE /api/admin/model-tiers/example-model?version=v1': {
        status: 503,
        body: { error: 'model catalog writes paused during host cutover' },
      },
      'POST /api/admin/model-tiers/reload': {
        status: 503,
        body: { error: 'model catalog writes paused during host cutover' },
      },
    }));
    renderAdmin('/admin?tab=models');

    // 1. Generic 503 must NOT show cutover banner and must keep write controls enabled.
    fireEvent.click(await screen.findByRole('button', { name: '编辑' }));
    const aliases = screen.getByLabelText('别名（逗号或换行分隔）');
    fireEvent.change(aliases, { target: { value: 'draft-during-cutover' } });
    fireEvent.click(screen.getByRole('button', { name: '保存修改' }));
    expect(await screen.findByText('service_unavailable')).toBeInTheDocument();
    expect(screen.queryByText('Host 正在发版切流，模型目录暂时只读')).toBeNull();
    expect(screen.getByRole('button', { name: '保存修改' })).toBeEnabled();
    expect(aliases).toHaveValue('draft-during-cutover');

    // 2. Exact cutover 503 on PUT preserves draft and disables Save/Edit/Delete/Reload.
    putStatus = 'cutover-503';
    fireEvent.click(screen.getByRole('button', { name: '保存修改' }));
    expect(await screen.findByText('Host 正在发版切流，模型目录暂时只读')).toBeInTheDocument();
    expect(aliases).toHaveValue('draft-during-cutover');
    expect(screen.getByRole('button', { name: '保存修改' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '编辑' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '删除' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '重载文件覆盖层' })).toBeDisabled();

    // 3. Refresh clears read-only pause while keeping draft intact.
    fireEvent.click(screen.getByRole('button', { name: '刷新重试' }));
    await waitFor(() => expect(screen.queryByText('Host 正在发版切流，模型目录暂时只读')).toBeNull());
    expect(aliases).toHaveValue('draft-during-cutover');
    expect(screen.getByRole('button', { name: '删除' })).toBeEnabled();

    // 4. Exact cutover 503 on DELETE blocks any subsequent DELETE confirm/request until refreshed.
    fireEvent.click(screen.getByRole('button', { name: '删除' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: '确认删除' }));
    expect(await screen.findByText('Host 正在发版切流，模型目录暂时只读')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '删除' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '删除' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(calls.filter((call) => call.method === 'DELETE')).toHaveLength(1);

    // 5. After refresh, reload cutover 503 also locks writes and keeps draft.
    fireEvent.click(screen.getByRole('button', { name: '刷新重试' }));
    await waitFor(() => expect(screen.queryByText('Host 正在发版切流，模型目录暂时只读')).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: '重载文件覆盖层' }));
    expect(await screen.findByText('Host 正在发版切流，模型目录暂时只读')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '重载文件覆盖层' })).toBeDisabled();
    expect(aliases).toHaveValue('draft-during-cutover');
  });
});
