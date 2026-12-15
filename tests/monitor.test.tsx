import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useParams } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../src/App';
import { ConfirmProvider, ToastProvider } from '../src/components/ui';
import { SessionProvider } from '../src/core/session';
import { hardwareSummary } from '../src/features/monitor/types';
import { MonitorPage, alertLabel, parseMonitorTab, taskStatusCounts } from '../src/pages/MonitorPage';
import { SECRET_MARKERS, mockHost, sampleSnapshot, type Route as MockRoute } from './helpers';

function anonymousHost(live: { status?: number; body?: unknown }, extra: Record<string, MockRoute> = {}) {
  return {
    'GET /api/web/bootstrap': { status: 401, body: {} },
    '/api/runtime': { body: { github_login: true } },
    '/auth/github/session': { body: { login: null, bound: false } },
    '/api/cluster/live?public=1&omit=leaderboards': live,
    '/api/cluster/live?public=1&omit=tasks_summary': live,
    '/api/cluster/live?public=1&omit=tasks_summary%2Cleaderboards': live,
    ...extra,
  };
}

function authenticatedHost(live: { status?: number; body?: unknown }, extra: Record<string, MockRoute> = {}) {
  return {
    'GET /api/web/bootstrap': {
      body: {
        github_enabled: true,
        github_username: 'octocat',
        github_bound: true,
        installer_origin: 'https://proofmesh.goldbach.tech',
      },
    },
    '/api/health': { body: { ok: true, role: 'prover', roles: ['prover'], member_id: 'bob' } },
    '/api/cluster/live?public=1&omit=leaderboards': live,
    '/api/cluster/live?public=1&omit=tasks_summary': live,
    '/api/cluster/live?public=1&omit=tasks_summary%2Cleaderboards': live,
    '/api/cluster/live?omit=leaderboards': live,
    '/api/cluster/live?omit=tasks_summary': live,
    '/api/cluster/live?omit=tasks_summary%2Cleaderboards': live,
    ...extra,
  };
}

function renderMonitor(path = '/monitor') {
  window.history.pushState({}, '', path);
  return render(<App />);
}

function WorkbenchSpy() {
  const { taskId } = useParams();
  return <div data-testid="workbench-target">{`workbench:${taskId}`}</div>;
}

function renderMonitorIsolated(initialPath = '/monitor') {
  return render(
    <MemoryRouter initialEntries={[initialPath]}>
      <SessionProvider>
        <ToastProvider>
          <ConfirmProvider>
            <Routes>
              <Route path="/monitor" element={<MonitorPage />} />
              <Route path="/workbench/:taskId" element={<WorkbenchSpy />} />
              <Route path="/join" element={<div>join-page</div>} />
            </Routes>
          </ConfirmProvider>
        </ToastProvider>
      </SessionProvider>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('monitor page', () => {
  it('renders aggregate counters from the public snapshot', async () => {
    mockHost(anonymousHost({ body: sampleSnapshot() }));
    renderMonitor();

    expect(await screen.findByRole('heading', { level: 1, name: '集群监控' })).toBeInTheDocument();
    const online = await screen.findByRole('region', { name: '在线' });
    expect(within(online).getByText('44')).toBeInTheDocument();
    expect(within(online).getByText('领取中 28 个节点')).toBeInTheDocument();

    const tasks = screen.getByRole('region', { name: '任务' });
    expect(within(tasks).getByText('368')).toBeInTheDocument();
    expect(within(tasks).getByText('进行中 2')).toBeInTheDocument();
    expect(within(tasks).getByText('已合并 1')).toBeInTheDocument();

    expect(within(screen.getByRole('region', { name: '成果' })).getByText('2,251')).toBeInTheDocument();
    const verifiers = screen.getByRole('region', { name: '验证集群' });
    expect(within(verifiers).getByText('48.8%')).toBeInTheDocument();
    expect(within(verifiers).getByText('1 / 17')).toBeInTheDocument();
    expect(within(verifiers).getByRole('rowheader', { name: 'L1' })).toBeInTheDocument();
    expect(within(verifiers).getByText('最近 2 次验证')).toBeInTheDocument();
    expect(within(verifiers).getByText('通过 1')).toBeInTheDocument();
    expect(within(verifiers).getByText('失败 1')).toBeInTheDocument();

    const alerts = screen.getByRole('region', { name: '提醒' });
    expect(within(alerts).getByText('部分验证节点有可用升级')).toBeInTheDocument();
    expect(within(alerts).getByText('8 个节点等待 Planner 重规划')).toBeInTheDocument();
    expect(screen.getByText('v3.0.0')).toBeInTheDocument();
  });

  it('never renders member names, worker ids or raw alert messages', async () => {
    mockHost(anonymousHost({ body: sampleSnapshot() }));
    const { container } = renderMonitor();
    await screen.findByText('2,251');
    const html = container.innerHTML;
    for (const marker of SECRET_MARKERS) expect(html).not.toContain(marker);
    expect(html).not.toContain('验证节点可升级：');
  });

  it('shows a retryable error when the snapshot cannot be read', async () => {
    mockHost(anonymousHost({ status: 503, body: { error: 'Host 正在重载配置' } }));
    renderMonitor();
    expect(await screen.findByText('暂时无法读取集群快照：Host 正在重载配置')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '重试' })).toBeInTheDocument();
  });

  it('flags Host maintenance', async () => {
    mockHost(anonymousHost({ body: { ...sampleSnapshot(), maintenance: true } }));
    renderMonitor();
    expect(await screen.findByText('Host 正在维护，部分数据可能暂停更新。')).toBeInTheDocument();
  });

  it('switches sub-tabs and syncs URL ?tab= query parameter', async () => {
    mockHost(
      anonymousHost(
        { body: sampleSnapshot() },
        {
          '/api/models/tiers': { body: { tiers: { S: { models: ['gpt-6.2-astra'] } }, labels: { S: '前沿' } } },
          '/api/leaderboard': { status: 401, body: { error: 'bearer token required' } },
        },
      ),
    );
    renderMonitor('/monitor');
    await screen.findByText('2,251');

    fireEvent.click(screen.getByRole('tab', { name: /任务进度/ }));
    expect(location.search).toBe('?tab=tasks');
    expect(await screen.findByRole('heading', { level: 2, name: '任务进度' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: '模型与调度' }));
    expect(location.search).toBe('?tab=models');
    expect(await screen.findByRole('heading', { level: 2, name: '模型分级指南' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: '排行榜与动态' }));
    expect(location.search).toBe('?tab=leaderboard');
    expect(await screen.findByRole('heading', { level: 2, name: '贡献者排行榜' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: '集群总览' }));
    expect(location.search).toBe('');
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  });

  it('keeps the loaded view and task-count badge while another tab view is loading', async () => {
    const host = mockHost(
      anonymousHost(
        { body: sampleSnapshot() },
        {
          '/api/models/tiers': { body: { tiers: { S: { models: ['gpt-6.2-astra'] } }, labels: { S: '前沿' } } },
          '/api/leaderboard': { status: 401, body: { error: 'bearer token required' } },
        },
      ),
    );
    let releaseSummary = () => {};
    const summaryGate = new Promise<void>((resolve) => {
      releaseSummary = resolve;
    });
    const originalFetch = host.fetchMock;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input).includes('public=1') && String(input).includes('omit=tasks_summary')) {
          await summaryGate;
        }
        return originalFetch(input, init);
      }),
    );

    renderMonitor('/monitor');
    await screen.findByText('2,251');
    expect(screen.getByRole('tab', { name: /任务进度/ })).toHaveTextContent('368');

    fireEvent.click(screen.getByRole('tab', { name: '模型与调度' }));
    await screen.findByRole('heading', { name: '模型分级指南' });
    // The new view is still waiting for its request, but the tasks badge must
    // not disappear and reappear (which is what made the tab row jitter).
    expect(screen.getByRole('tab', { name: /任务进度/ })).toHaveTextContent('368');

    fireEvent.click(screen.getByRole('tab', { name: /任务进度/ }));
    expect(screen.getByRole('heading', { name: '任务进度' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /任务进度/ })).toHaveTextContent('368');

    await act(async () => {
      releaseSummary();
      await Promise.resolve();
    });
  });

  it('keeps a visited tab mounted so its child query is not restarted on return', async () => {
    const host = mockHost(
      anonymousHost(
        { body: sampleSnapshot() },
        {
          '/api/models/tiers': { body: { tiers: { S: { models: ['gpt-6.2-astra'] } }, labels: { S: '前沿' } } },
          '/api/leaderboard': { status: 401, body: { error: 'bearer token required' } },
        },
      ),
    );

    renderMonitor('/monitor');
    await screen.findByText('2,251');

    fireEvent.click(screen.getByRole('tab', { name: '排行榜与动态' }));
    await screen.findByRole('heading', { name: '贡献者排行榜' });
    await waitFor(() =>
      expect(host.calls.filter((call) => call.path === '/api/leaderboard')).toHaveLength(1),
    );

    fireEvent.click(screen.getByRole('tab', { name: '集群总览' }));
    fireEvent.click(screen.getByRole('tab', { name: '排行榜与动态' }));
    expect(screen.getByRole('heading', { name: '贡献者排行榜' })).toBeInTheDocument();
    expect(host.calls.filter((call) => call.path === '/api/leaderboard')).toHaveLength(1);

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  });
});

describe('monitor tasks tab', () => {
  it('filters snapshot tasks, shows progress & solvability, navigates on click, and protects public privacy', async () => {
    const snap = sampleSnapshot();
    snap.tasks_summary = [
      {
        task_id: 'L-alpha',
        module_name: 'Conjectures.Alpha',
        status: 'ACTIVE',
        owner_planner: 'secret-owner-carol',
        verified_leaves: 3,
        total_leaves: 4,
        open_nodes: 2,
        leased_nodes: 1,
        priority: 20,
        solvability_tags: ['依赖就绪'],
      } as never,
      {
        task_id: 'L-merged/1',
        module_name: 'Conjectures.Beta',
        status: 'MERGED',
        verified_leaves: 5,
        total_leaves: 5,
        open_nodes: 0,
        leased_nodes: 0,
        priority: 10,
      } as never,
      {
        task_id: 'L-failed',
        module_name: 'Conjectures.Gamma',
        status: 'MERGE_FAILED',
        verified_leaves: 1,
        total_leaves: 3,
        needs_replan_nodes: 2,
        solvability_tags: ['缺少前置引理'],
      } as never,
      {
        task_id: 'L-old',
        module_name: 'Conjectures.Old',
        status: 'ARCHIVED',
      } as never,
    ];

    mockHost(anonymousHost({ body: snap }));
    const { container } = renderMonitorIsolated('/monitor?tab=tasks');

    expect(await screen.findByText('L-alpha')).toBeInTheDocument();
    expect(screen.getByText('3 / 4')).toBeInTheDocument();
    expect(screen.getByText('75%')).toBeInTheDocument();
    expect(screen.getByText('依赖就绪')).toBeInTheDocument();
    expect(screen.getByText('缺少前置引理')).toBeInTheDocument();
    expect(screen.getByText('待重规划 2')).toBeInTheDocument();

    // Anonymous public view must never leak owner_planner or any secret markers
    for (const marker of SECRET_MARKERS) expect(container.innerHTML).not.toContain(marker);

    // Status filter pills
    const filterGroup = screen.getByRole('group', { name: '按状态筛选任务' });
    fireEvent.click(within(filterGroup).getByRole('button', { name: /已合并/ }));
    expect(screen.getByText('L-merged/1')).toBeInTheDocument();
    expect(screen.queryByText('L-alpha')).not.toBeInTheDocument();

    fireEvent.click(within(filterGroup).getByRole('button', { name: /合并失败/ }));
    expect(screen.getByText('L-failed')).toBeInTheDocument();

    fireEvent.click(within(filterGroup).getByRole('button', { name: /已归档/ }));
    expect(screen.getByText('L-old')).toBeInTheDocument();

    // Reset to all and search
    fireEvent.click(within(filterGroup).getByRole('button', { name: /全部/ }));
    fireEvent.change(screen.getByRole('searchbox', { name: '搜索任务 ID、模块名或可解性标签…' }), {
      target: { value: 'L-merged/1' },
    });
    expect(screen.getByText('L-merged/1')).toBeInTheDocument();
    expect(screen.queryByText('L-alpha')).not.toBeInTheDocument();

    // Clicking row navigates to /workbench/<encoded task_id>
    fireEvent.click(screen.getByText('L-merged/1'));
    expect(await screen.findByTestId('workbench-target')).toHaveTextContent('workbench:L-merged/1');
  });

  it('falls back to GET /api/tasks when snapshot omits tasks_summary', async () => {
    const snap = sampleSnapshot();
    delete (snap as { tasks_summary?: unknown }).tasks_summary;

    const { calls } = mockHost(
      authenticatedHost(
        { body: snap },
        {
          '/api/tasks': {
            body: [
              {
                task_id: 'L-fallback-01',
                module_name: 'Conjectures.Fallback',
                owner_planner: 'ada',
                status: 'ACTIVE',
                verified_leaves: 2,
                total_leaves: 10,
                open_nodes: 4,
                leased_nodes: 1,
                priority: 50,
                solvability: { ready: true, tags: ['依赖就绪'] },
              },
            ],
          },
        },
      ),
    );

    renderMonitorIsolated('/monitor?tab=tasks');
    expect(await screen.findByText('L-fallback-01')).toBeInTheDocument();
    expect(screen.getByText('2 / 10')).toBeInTheDocument();
    expect(screen.getByText('20%')).toBeInTheDocument();
    expect(calls.some((call) => call.path === '/api/tasks')).toBe(true);
  });

  it('shows sign-in guidance when fallback GET /api/tasks answers 401', async () => {
    const snap = sampleSnapshot();
    delete (snap as { tasks_summary?: unknown }).tasks_summary;

    mockHost(
      anonymousHost(
        { body: snap },
        {
          '/api/tasks': { status: 401, body: { error: 'bearer token required' } },
        },
      ),
    );

    renderMonitorIsolated('/monitor?tab=tasks');
    expect(
      await screen.findByText('当前快照未包含任务明细，且此 Host 要求登录后查看任务目录。'),
    ).toBeInTheDocument();
  });
});

describe('monitor models & dispatch tab', () => {
  it('shows model tiers, supports model_id lookup, and gates dispatch/verifiers for anonymous visitors', async () => {
    const { calls } = mockHost(
      anonymousHost(
        { body: sampleSnapshot() },
        {
          '/api/models/tiers': {
            body: {
              sources: ['FrontierMath v2', 'MathArena'],
              labels: { S: '前沿', A: '强力', B: '标准' },
              descriptions: { S: '前沿攻坚', A: '主力模型', B: '标准模型' },
              tiers: {
                S: { models: ['gpt-6.2-astra'] },
                A: { models: ['claude-opus-5'] },
                B: { models: ['kimi-k3.1-pro'] },
              },
            },
          },
          '/api/models/tiers?model_id=claude-opus-5': {
            body: {
              tiers: { A: { models: ['claude-opus-5'] } },
              labels: { A: '强力' },
              classification: { model_id: 'claude-opus-5', tier: 'A', source: 'catalog' },
            },
          },
        },
      ),
    );

    const { container } = renderMonitorIsolated('/monitor?tab=models');
    expect(await screen.findByText('gpt-6.2-astra')).toBeInTheDocument();
    expect(screen.getByText('登录后可按指定模型查看实时调度队列与档位阻塞情况。')).toBeInTheDocument();
    expect(
      screen.getByText('未登录公共视图仅展示集群聚合计数。登录后可查看各验证节点的脱敏健康状态与负载分布。'),
    ).toBeInTheDocument();

    // Must not call protected endpoints or leak worker_id when anonymous
    expect(calls.some((call) => call.path.startsWith('/api/verifiers'))).toBe(false);
    expect(calls.some((call) => call.path.startsWith('/api/dispatch/queue'))).toBe(false);
    for (const marker of SECRET_MARKERS) expect(container.innerHTML).not.toContain(marker);

    // Interactive model_id lookup
    fireEvent.change(screen.getByLabelText('按 model_id 试查分级'), {
      target: { value: 'claude-opus-5' },
    });
    fireEvent.click(screen.getByRole('button', { name: '查询分级' }));

    expect(await screen.findByText('A 档 · 强力')).toBeInTheDocument();
    expect(screen.getByText('匹配来源：catalog')).toBeInTheDocument();
  });

  it('loads dispatch queue and anonymized verifier health without exposing raw worker_id when signed in', async () => {
    const { calls } = mockHost(
      authenticatedHost(
        { body: sampleSnapshot() },
        {
          '/api/models/tiers': { body: { tiers: { S: { models: ['gpt-6.2-astra'] } }, labels: { S: '前沿' } } },
          '/api/dispatch/queue?model_id=unknown': {
            body: {
              caller_tier: 'U',
              blocked_by_min_tier: 3,
              paused_count: 1,
              blocked_by_skeleton_scope: 2,
              queue: [
                {
                  task_id: 'L-q-01',
                  node_id: 'child-1',
                  priority: 30,
                  deps_ready: true,
                  active_leased_in_task: 1,
                  difficulty: 'normal',
                  min_tier: 'B',
                  solvability_tags: ['依赖就绪', 'missing_signature_indexes', 'catalogue_paused', 'very_long_solvability_tag_name'],
                },
              ],
            },
          },
          '/api/dispatch/queue?model_id=gpt-6.2-astra&ready_only=true': {
            body: {
              caller_tier: 'S',
              blocked_by_min_tier: 0,
              paused_count: 0,
              queue: [
                {
                  task_id: 'L-q-ready',
                  node_id: 'child-9',
                  priority: 90,
                  deps_ready: true,
                  active_leased_in_task: 0,
                  difficulty: 'hard',
                  min_tier: 'S',
                },
              ],
            },
          },
          '/api/verifiers': {
            body: {
              verifier_mode: 'remote',
              jobs: { QUEUED: 2, CLAIMED: 1, DONE: 42, FAILED: 3 },
              workers: [
                {
                  worker_id: 'DESKTOP-SECRET-4569e074',
                  status: 'ONLINE',
                  backend: 'lean',
                  member_id: 'secret-worker-erin',
                  active_jobs: 1,
                  max_concurrency: 4,
                  jobs_completed: 120,
                  jobs_failed: 3,
                  total_compile_ms: 112800,
                  trusted: true,
                  capabilities: { only_own: false },
                  hardware: {
                    cpu: { logical_cores: 16 },
                    memory: { total_bytes: 32 * 1024 ** 3 },
                    container: { memory_max_bytes: null },
                  },
                },
                {
                  worker_id: 'worker-secret-02',
                  status: 'STALE',
                  backend: 'lean',
                  active_jobs: 0,
                  max_concurrency: 2,
                  jobs_completed: 5,
                  jobs_failed: 1,
                  trusted: false,
                  capabilities: { only_own: true },
                  hardware: {
                    cpu: { logical_cores: null },
                    memory: { total_bytes: null },
                    container: { memory_max_bytes: null },
                  },
                },
              ],
            },
          },
        },
      ),
    );

    const { container } = renderMonitorIsolated('/monitor?tab=models');
    expect(await screen.findByText('L-q-01')).toBeInTheDocument();
    expect(screen.getAllByText('依赖就绪')[0]).toBeVisible();
    expect(screen.getByText('4 项状态')).toBeVisible();
    expect(screen.queryByText('missing_signature_indexes')).not.toBeVisible();
    fireEvent.click(screen.getByText('4 项状态'));
    expect(screen.getByText('missing_signature_indexes')).toBeVisible();
    expect(screen.getByText('very_long_solvability_tag_name')).toBeVisible();
    expect(await screen.findByText('验证节点 #1')).toBeInTheDocument();
    expect(screen.getByText('验证节点 #2')).toBeInTheDocument();
    expect(screen.getByText('16 核 · 32 GiB 内存')).toBeInTheDocument();

    // Raw worker_id and member_id must never appear even in authenticated monitor view
    expect(container.innerHTML).not.toContain('DESKTOP-SECRET-4569e074');
    expect(container.innerHTML).not.toContain('worker-secret-02');
    expect(container.innerHTML).not.toContain('secret-worker-erin');

    // Apply model_id + ready_only filter
    fireEvent.change(screen.getByLabelText('模拟模型 ID（留空按 unknown 查询）'), {
      target: { value: 'gpt-6.2-astra' },
    });
    fireEvent.click(screen.getByRole('switch', { name: '仅看依赖就绪' }));
    fireEvent.click(screen.getByRole('button', { name: '筛选队列' }));

    expect(await screen.findByText('L-q-ready')).toBeInTheDocument();
    await waitFor(() =>
      expect(calls.some((call) => call.path === '/api/dispatch/queue?model_id=gpt-6.2-astra&ready_only=true')).toBe(
        true,
      ),
    );
  });
});

describe('monitor leaderboard tab', () => {
  it('handles 401 from /api/leaderboard gracefully without crashing or leaking secret markers', async () => {
    const snap = sampleSnapshot();
    (snap as Record<string, unknown>).leaderboards = {
      members: [{ member: 'secret-leader-dave' }],
      models: [{ model_id: 'gpt-6.2-astra', model_tier: 'S', verified_leaves: 30, self_reported_tokens: 1800000 }],
      harnesses: [{ harness: 'codex', verified_leaves: 24, self_reported_tokens: 1500000 }],
      verifiers: [{ worker_id: 'DESKTOP-SECRET-4569e074', status: 'ONLINE' }],
    };

    mockHost(
      anonymousHost(
        { body: snap },
        {
          '/api/leaderboard': { status: 401, body: { error: 'bearer token required' } },
        },
      ),
    );

    const { container } = renderMonitorIsolated('/monitor?tab=leaderboard');
    expect(await screen.findByText('当前 Host 要求登录后查看贡献者排行榜。')).toBeInTheDocument();
    expect(screen.getByText('gpt-6.2-astra')).toBeInTheDocument();
    expect(screen.getByText('codex')).toBeInTheDocument();
    expect(screen.getByText('2.59 亿')).toBeInTheDocument();

    for (const marker of SECRET_MARKERS) expect(container.innerHTML).not.toContain(marker);
  });

  it('renders canonical leaderboard members, formula and efficiency tables when authorized', async () => {
    const snap = sampleSnapshot();
    (snap as Record<string, unknown>).tokens = {
      self_reported_input: 1840000,
      self_reported_output: 604000,
      self_reported_exploration: 124000,
      self_reported_total: 2568000,
    };

    mockHost(
      authenticatedHost(
        { body: snap },
        {
          '/api/leaderboard': {
            body: {
              tasks_total: 42,
              tasks_merged: 5,
              scoring_formula: 'score = 4*verified_leaves + 2*accepted_decompositions',
              members: [
                {
                  member: 'ada',
                  total_score: 320,
                  share_pct: 42.5,
                  verified_leaves: 40,
                  accepted_decompositions: 9,
                  assisted_handoffs: 4,
                  research_events: 12,
                  active_minutes: 610,
                  verify_calls: 55,
                  research_self_reported_tokens: 120000,
                  self_reported_tokens: 2440000,
                },
              ],
            },
          },
        },
      ),
    );

    const { container } = renderMonitorIsolated('/monitor?tab=leaderboard');
    expect(await screen.findByText('ada')).toBeInTheDocument();
    expect(screen.getByText('320')).toBeInTheDocument();
    expect(screen.getByText('42.5%')).toBeInTheDocument();
    expect(screen.getByText('score = 4*verified_leaves + 2*accepted_decompositions')).toBeInTheDocument();
    // Verifier worker_ids, recent_completions[].member_key and verification node_ids must stay hidden
    expect(container.innerHTML).not.toContain('DESKTOP-SECRET-4569e074');
    expect(container.innerHTML).not.toContain('secret-completion-frank');
    expect(container.innerHTML).not.toContain('secret-node-x');
  });
});

describe('monitor helpers', () => {
  it('counts task statuses, largest first', () => {
    expect(taskStatusCounts([{ status: 'MERGED' }, { status: 'ACTIVE' }, { status: 'ACTIVE' }, {}])).toEqual([
      { status: 'ACTIVE', count: 2 },
      { status: 'MERGED', count: 1 },
      { status: 'UNKNOWN', count: 1 },
    ]);
  });

  it('labels alerts by code only', () => {
    expect(alertLabel({ code: 'NEEDS_REPLAN' })).toBe('有节点等待 Planner 重规划');
    expect(alertLabel({ code: 'EXPIRING_LEASES' })).toBe('部分节点租约即将到期');
    expect(alertLabel({ code: 'CAPACITY_LOW' })).toBe('集群提醒 CAPACITY_LOW');
    expect(alertLabel({ code: '<script>' })).toBe('集群提醒');
    expect(alertLabel({})).toBe('集群提醒');
  });

  it('parses tab query safely and never converts null hardware into 0', () => {
    expect(parseMonitorTab('tasks')).toBe('tasks');
    expect(parseMonitorTab('models')).toBe('models');
    expect(parseMonitorTab('leaderboard')).toBe('leaderboard');
    expect(parseMonitorTab('overview')).toBe('overview');
    expect(parseMonitorTab('anything-else')).toBe('overview');
    expect(parseMonitorTab(null)).toBe('overview');

    expect(hardwareSummary(null)).toBe('—');
    expect(
      hardwareSummary({
        cpu: { logical_cores: null, physical_cores: null },
        memory: { total_bytes: null },
        container: { memory_max_bytes: null },
      }),
    ).toBe('—');
    expect(
      hardwareSummary({
        cpu: { logical_cores: 8 },
        memory: { total_bytes: 16 * 1024 ** 3 },
        container: { memory_max_bytes: 8 * 1024 ** 3 },
      }),
    ).toBe('8 核 · 16 GiB 内存 · 容器限额 8 GiB');
  });
});
