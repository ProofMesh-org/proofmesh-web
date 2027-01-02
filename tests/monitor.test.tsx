import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useNavigate, useParams } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../src/App';
import { POLL_INTERVAL_MS } from '../src/api/config';
import type { LiveSnapshot } from '../src/api/live';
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
  it('refreshes the catalog, current lookup and queue after an admin edit in another tab', async () => {
    let refresh = () => {};
    vi.stubGlobal('BroadcastChannel', class {
      set onmessage(handler: () => void) { refresh = handler; }
      close() {}
    });
    let tier = 'B';
    mockHost(authenticatedHost({ body: sampleSnapshot() }, {
      '/api/models/tiers': () => ({ body: { tiers: { [tier]: { models: [`model-${tier}`] } } } }),
      '/api/models/tiers?model_id=probe': () => ({ body: { classification: { model_id: 'probe', tier } } }),
      '/api/dispatch/queue?model_id=unknown': () => ({ body: { caller_tier: tier, queue: [] } }),
    }));
    renderMonitorIsolated('/monitor?tab=models');
    expect(await screen.findByText('调用档位：B')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('按 model_id 试查分级'), { target: { value: 'probe' } });
    fireEvent.click(screen.getByRole('button', { name: '查询分级' }));
    expect(await screen.findByText('B 档 · 标准')).toBeInTheDocument();
    tier = 'A';
    act(refresh);
    expect(await screen.findByText('A 档 · 强力')).toBeInTheDocument();
    expect(await screen.findByText('调用档位：A')).toBeInTheDocument();
    expect(await screen.findByText('model-A')).toBeInTheDocument();
  });

  it('treats an empty verifier compatibility projection as unknown, not zero online', async () => {
    const snapshot = sampleSnapshot();
    snapshot.online!.verifiers = {
      ...snapshot.online!.verifiers!,
      total_workers: 0,
      online_workers: 0,
    };
    mockHost(anonymousHost({ body: snapshot }));
    renderMonitor();

    const verifiers = await screen.findByRole('region', { name: '验证集群' });
    const workerStat = within(verifiers).getByText('在线 Worker').parentElement!;
    expect(workerStat).toHaveTextContent('—');
    expect(workerStat.querySelector('.stat-unit')).toBeNull();
    expect(within(verifiers).getByText('旧接口返回空池，无法据此判断独立 Verifier 在线数。')).toBeInTheDocument();
    expect(within(verifiers).queryByText('各验证档位')).toBeNull();
  });

  it('separates unreported capacity and queue counts from real zeroes', async () => {
    const snapshot = sampleSnapshot();
    const verifiers = {
      ...snapshot.online.verifiers,
      queued: { count: 7 },
      capacity: {
        L1: { reported: true, workers: 2, free_slots: 0, queued: 0, queue_reported: false },
        L2: { reported: false, workers: 0, free_slots: 0, queued: 0, queue_reported: false },
        AXIOMS: { reported: true, workers: 0, free_slots: 0, queued: 0, queue_reported: true },
      },
    };
    mockHost(anonymousHost({ body: { ...snapshot, online: { ...snapshot.online, verifiers } } }));
    renderMonitor();
    const panel = within(await screen.findByRole('region', { name: '验证集群' }));
    const table = within(await panel.findByRole('table', { name: '各验证档位' }));
    const cells = (tier: string) =>
      within(table.getByRole('rowheader', { name: tier }).closest('tr')!).getAllByRole('cell').map((cell) => cell.textContent);
    expect(cells('L1')).toEqual(['2', '0', '—']);
    expect(cells('L2')).toEqual(['未上报', '—']);
    expect(cells('AXIOMS')).toEqual(['0', '0', '0']);
    expect(panel.getByText('排队任务').parentElement).toHaveTextContent('7');
    expect(panel.getByText(/可能共用槽位/)).toHaveTextContent('未提供该档位的排队数');
    expect(panel.queryByText(/旧版数据/)).toBeNull();
  });

  it('keeps old numeric rows with a warning when reporting flags are absent', async () => {
    mockHost(anonymousHost({ body: sampleSnapshot() }));
    renderMonitor();
    const table = within(await screen.findByRole('table', { name: '各验证档位' }));
    expect(table.getByRole('row', { name: 'L1 6 13 0' })).toBeVisible();
    expect(table.getByRole('row', { name: 'L2 0 0 0' })).toBeVisible();
    expect(screen.getByText(/旧版数据未区分零值和未上报/)).toBeVisible();
  });

  it('explains the empty public model pool without requesting member data', async () => {
    const snapshot = sampleSnapshot();
    snapshot.online!.verifiers = { ...snapshot.online!.verifiers!, total_workers: 0, online_workers: 0, busy_slots: 0, total_slots: 0 };
    const { calls } = mockHost(anonymousHost({ body: snapshot }));
    renderMonitorIsolated('/monitor?tab=models');
    const panel = within(await screen.findByRole('region', { name: '验证集群健康摘要' }));
    expect(await panel.findByText(/旧接口返回空池/)).toBeVisible();
    expect(panel.getByText('在线节点').parentElement).toHaveTextContent('—');
    expect(panel.getByText('槽位占用').parentElement).toHaveTextContent('—');
    expect(calls.some(({ path }) => path === '/api/verifiers')).toBe(false);
  });

  it('keeps a reported zero online when the pool has registered workers', async () => {
    const snapshot = sampleSnapshot();
    snapshot.online!.verifiers = { ...snapshot.online!.verifiers!, total_workers: 3, online_workers: 0 };
    mockHost(anonymousHost({ body: snapshot }));
    renderMonitor();
    const region = await screen.findByRole('region', { name: '验证集群' });
    const workerStat = within(region).getByText('在线 Worker').parentElement!;
    expect(workerStat).toHaveTextContent(/0.*已登记 3/);
    expect(workerStat.querySelector('.stat-value')).toHaveTextContent('0个');
    expect(workerStat.querySelector('.stat-unit')).toHaveTextContent('个');
  });

  it('explains the signed-in compatibility pool without inferring an online count', async () => {
    mockHost(authenticatedHost({ body: sampleSnapshot() }, {
      '/api/models/tiers': { body: { tiers: {}, labels: {} } },
      '/api/dispatch/queue?model_id=unknown': { body: { queue: [] } },
      '/api/verifiers': { body: { workers: [], jobs: {} } },
    }));
    renderMonitorIsolated('/monitor?tab=models');
    expect(await screen.findByText(/旧接口返回空池/)).toBeVisible();
    expect(screen.queryByText('共 0 个')).toBeNull();
  });

  it('avoids placeholder worker counts and pool requests after verifier retirement', async () => {
    const { calls } = mockHost(authenticatedHost({ body: sampleSnapshot() }, {
      'GET /api/web/bootstrap': {
        body: { github_enabled: true, github_username: 'octocat', github_bound: true, capabilities: ['live'] },
      },
    }));
    renderMonitorIsolated();
    expect(await screen.findByText(/暂未提供独立验证节点/)).toBeVisible();
    expect(screen.queryByText('在线 Worker')).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: '模型与调度' }));
    await screen.findByRole('heading', { name: '模型分级指南' });
    expect(calls.some(({ path }) => path === '/api/verifiers')).toBe(false);
  });

  it('omits tasks_summary on the overview tab when live_task_status_counts is advertised and fetches task rows lazily on tab switch', async () => {
    const original = sampleSnapshot();
    const compactSnap = {
      ...original,
      tasks_summary: undefined,
      outcomes: {
        ...original.outcomes,
        tasks_total: 3,
        tasks_merged: 3,
        task_status_counts: { MERGED: 2, ARCHIVED: 1 },
      },
    };
    const { calls } = mockHost(
      anonymousHost(
        { body: original },
        {
          'GET /api/web/bootstrap': { body: { github_enabled: false, live_task_status_counts: true } },
          '/api/cluster/live?public=1&omit=tasks_summary%2Cleaderboards': { body: compactSnap },
        },
      ),
    );
    renderMonitorIsolated();
    const tasksRegion = await screen.findByRole('region', { name: '任务' });
    expect(within(tasksRegion).getByText('已合并').nextElementSibling).toHaveTextContent('2');
    expect(within(tasksRegion).getByText('已归档 1')).toBeVisible();
    expect(within(tasksRegion).getByText('进行中').nextElementSibling).toHaveTextContent('0');
    expect(calls.some((call) => call.path.includes('omit=tasks_summary%2Cleaderboards'))).toBe(true);
    expect(calls.some((call) => call.path.endsWith('omit=leaderboards'))).toBe(false);

    fireEvent.click(screen.getByRole('tab', { name: /任务进度/ }));
    await waitFor(() => expect(calls.some((call) => call.path.endsWith('omit=leaderboards'))).toBe(true));
  });

  it('temporarily falls back to the tasks snapshot when a lightweight summary lacks valid task_status_counts and resumes lightweight mode upon recovery', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'performance'] });
    try {
      const original = sampleSnapshot();
      let mode: 'missing' | 'mismatch' | 'recovered' = 'missing';
      const fullTasksSnap = {
        ...original,
        tasks_summary: [
          { task_id: 't1', status: 'MERGED' },
          { task_id: 't2', status: 'ACTIVE' },
          { task_id: 't3', status: 'ARCHIVED' },
        ],
        outcomes: {
          ...original.outcomes,
          tasks_total: 3,
          tasks_merged: 2,
        },
      };
      const { calls } = mockHost(
        anonymousHost(
          { body: fullTasksSnap },
          {
            'GET /api/web/bootstrap': { body: { github_enabled: false, live_task_status_counts: true } },
            '/api/cluster/live?public=1&omit=tasks_summary%2Cleaderboards': () => ({
              body: {
                ...original,
                tasks_summary: undefined,
                outcomes: {
                  ...original.outcomes,
                  tasks_total: 3,
                  tasks_merged: 2,
                  task_status_counts:
                    mode === 'missing'
                      ? undefined
                      : mode === 'mismatch'
                        ? { MERGED: 1 }
                        : { MERGED: 2, ARCHIVED: 1 },
                },
              },
            }),
            '/api/cluster/live?public=1&omit=leaderboards': { body: fullTasksSnap },
          },
        ),
      );

      renderMonitorIsolated();
      const tasksRegion = await screen.findByRole('region', { name: '任务' });
      await waitFor(() =>
        expect(calls.filter((call) => call.path.endsWith('omit=leaderboards')).length).toBe(1),
      );
      expect(within(tasksRegion).getByText('已合并').nextElementSibling).toHaveTextContent('1');
      expect(within(tasksRegion).getByText('已归档 1')).toBeVisible();

      mode = 'mismatch';
      await act(async () => {
        await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS);
      });
      expect(within(tasksRegion).getByText('已合并').nextElementSibling).toHaveTextContent('1');

      mode = 'recovered';
      await act(async () => {
        await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS);
      });
      await waitFor(() =>
        expect(within(tasksRegion).getByText('已合并').nextElementSibling).toHaveTextContent('2'),
      );
      const tasksCallsAtRecovery = calls.filter((call) => call.path.endsWith('omit=leaderboards')).length;

      await act(async () => {
        await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS);
      });
      expect(calls.filter((call) => call.path.endsWith('omit=leaderboards')).length).toBe(tasksCallsAtRecovery);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([0, 13])('uses %i current merges even when an archive retains its source', async (merged) => {
    const snap = sampleSnapshot();
    snap.tasks_summary = [
      ...Array.from({ length: merged }, (_, i) => ({ task_id: String(i), status: 'MERGED' })),
      { task_id: 'archive', status: 'ARCHIVED' },
    ];
    snap.outcomes = { ...snap.outcomes, tasks_total: merged + 1, tasks_active: 0, tasks_merged: merged + 1, verified_lines: 3167000 };
    mockHost(anonymousHost({ body: snap }));
    renderMonitor();
    const tasks = await screen.findByRole('region', { name: '任务' });
    expect(within(tasks).getByText('已合并').nextElementSibling).toHaveTextContent(String(merged));
    expect(within(tasks).getByText('已归档 1')).toBeVisible();
    if (merged) expect(within(tasks).getByText('已合并 13')).toBeVisible();
    const lines = screen.getByText('验证代码').nextElementSibling;
    expect(lines).toHaveTextContent('316.7 万行');
    expect(lines?.querySelector('.stat-value small')).toHaveTextContent('行');
    expect(screen.getByText(/更新于/)).toHaveTextContent(/GMT/);
  });

  it('renders aggregate counters from the public snapshot', async () => {
    mockHost(anonymousHost({ body: sampleSnapshot() }));
    renderMonitor();

    expect(await screen.findByRole('heading', { level: 1, name: '集群监控' })).toBeInTheDocument();
    const online = await screen.findByRole('region', { name: '在线' });
    expect(within(online).getByText('44')).toBeInTheDocument();
    expect(within(online).getByText('正在证明 28 个节点')).toBeInTheDocument();

    const tasks = screen.getByRole('region', { name: '任务' });
    expect(within(tasks).getByText('368')).toBeInTheDocument();
    expect(within(tasks).getByText('累计合并').nextElementSibling).toHaveTextContent('11');
    expect(within(tasks).getByText('以下为当前返回的 3 项任务')).toBeVisible();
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

    const alerts = screen.getByRole('region', { name: /项需要关注/ });
    expect(within(alerts).getByText('部分验证节点有可用升级')).toBeInTheDocument();
    expect(within(alerts).getByText('8 个节点等待 Planner 重规划')).toBeInTheDocument();
    expect(within(alerts).getByText('需要处理')).toBeInTheDocument();
    expect(within(alerts).getByRole('link', { name: '查看验证容量' })).toHaveAttribute('href', '/monitor?tab=models');
    expect(within(alerts).getByRole('link', { name: '查看任务工作台' })).toHaveAttribute('href', '/workbench');
    expect(screen.getByText('v3.0.0')).toBeInTheDocument();
  });

  it('omits stat units when a metric is not reported', async () => {
    const snapshot = sampleSnapshot();
    mockHost(
      anonymousHost({
        body: {
          ...snapshot,
          outcomes: {
            ...snapshot.outcomes,
            tasks_total: undefined,
            verified_lines: undefined,
          },
        },
      }),
    );
    renderMonitor();
    const tasks = await screen.findByRole('region', { name: '任务' });
    const totalStat = within(tasks).getByText('任务总数').parentElement!;
    expect(totalStat.querySelector('.stat-value')).toHaveTextContent('未上报');
    expect(totalStat.querySelector('.stat-unit')).toBeNull();

    const outcomes = screen.getByRole('region', { name: '成果' });
    const linesStat = within(outcomes).getByText('验证代码').parentElement!;
    expect(linesStat.querySelector('.stat-value')).toHaveTextContent('未上报');
    expect(linesStat.querySelector('small')).toBeNull();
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
    expect(screen.getByRole('button', { name: '重试读取快照' })).toBeEnabled();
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

  it('keeps a visited tab mounted and revalidates its leaderboard on return', async () => {
    const host = mockHost(
      authenticatedHost(
        { body: sampleSnapshot() },
        {
          '/api/models/tiers': { body: { tiers: { S: { models: ['gpt-6.2-astra'] } }, labels: { S: '前沿' } } },
          '/api/leaderboard': { body: { members: [] } },
        },
      ),
    );

    renderMonitor('/monitor');
    await screen.findByText('2,251');

    fireEvent.click(screen.getByRole('tab', { name: '排行榜与动态' }));
    const heading = await screen.findByRole('heading', { name: '贡献者排行榜' });
    await waitFor(() =>
      expect(host.calls.filter((call) => call.path === '/api/leaderboard')).toHaveLength(1),
    );

    fireEvent.click(screen.getByRole('tab', { name: '集群总览' }));
    fireEvent.click(screen.getByRole('tab', { name: '排行榜与动态' }));
    expect(screen.getByRole('heading', { name: '贡献者排行榜' })).toBe(heading);
    await waitFor(() =>
      expect(host.calls.filter((call) => call.path === '/api/leaderboard')).toHaveLength(2),
    );
  });
});

describe('monitor data freshness', () => {
  const queuePath = '/api/dispatch/queue?model_id=unknown';

  beforeEach(() => {
    // Only advance polling, leaving the transport's independent timeout alone.
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'performance'] });
    vi.advanceTimersByTime(1_000);
  });

  afterEach(() => vi.useRealTimers());

  it('clears revoked live tasks and does not fetch a member directory after a 403 refresh', async () => {
    let denied = false;
    const { calls } = mockHost(anonymousHost({ body: sampleSnapshot() }, {
      '/api/cluster/live?public=1&omit=leaderboards&topic=erdos': () => denied
        ? { status: 403, body: { error: 'unavailable' } }
        : { body: { ...sampleSnapshot(), tasks_summary: [{ task_id: 'L-erdos-revoked', status: 'ACTIVE' }] } },
    }));
    renderMonitorIsolated('/monitor?tab=tasks&topic=erdos');
    expect(await screen.findByText('L-erdos-revoked')).toBeVisible();
    denied = true;
    await poll();
    expect(screen.queryByText('L-erdos-revoked')).toBeNull();
    expect(screen.getByRole('alert')).toHaveTextContent('unavailable');
    expect(calls.some(({ path }) => path.startsWith('/api/tasks'))).toBe(false);
  });

  async function poll() {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS);
    });
  }

  it('refreshes independent sources, keeps the failed read time, and retries only that source', async () => {
    let generation = 0;
    let offline: 'queue' | 'pool' | null = null;
    const { calls } = mockHost(authenticatedHost({ body: sampleSnapshot() }, {
      '/api/models/tiers': { body: { tiers: {} } },
      [queuePath]: () => offline === 'queue'
        ? { status: 503, body: { error: 'offline' } }
        : { body: { queue: [{ task_id: `task-${generation}`, node_id: 'root' }] } },
      '/api/verifiers': () => offline === 'pool'
        ? { status: 503, body: { error: 'offline' } }
        : { body: { workers: [{ worker_id: `worker-${generation}` }] } },
    }));
    const count = (path: string) => calls.filter((call) => call.path === path).length;
    renderMonitorIsolated('/monitor?tab=models');
    await screen.findByText('task-0');
    await screen.findByText('worker-0');
    const initial = screen.getByText(/调度队列读取于/).textContent;
    const catalogReads = count('/api/models/tiers');
    expect(screen.getByText(/模型分级目录读取于/)).toHaveTextContent('GMT');
    expect(screen.queryByText('实时')).toBeNull();

    for (generation = 1; generation <= 3; generation++) await poll();
    expect(count('/api/health')).toBe(4);
    expect(count('/api/cluster/live?omit=tasks_summary%2Cleaderboards')).toBe(4);
    expect(count('/api/models/tiers')).toBe(catalogReads);
    expect(count(queuePath)).toBe(4);
    expect(count('/api/verifiers')).toBe(4);
    expect(screen.getByText('task-3')).toBeVisible();
    expect(screen.queryByText('task-0')).toBeNull();
    const queueTime = screen.getByText(/调度队列读取于/).textContent;
    expect(queueTime).not.toBe(initial);
    const workerTime = screen.getByText(/验证节点池读取于/).textContent;

    offline = 'queue';
    await poll();
    expect(count('/api/models/tiers')).toBe(catalogReads + 1);
    expect(screen.getByText('task-3')).toBeVisible();
    expect(screen.getByText('worker-4')).toBeVisible();
    expect(screen.getByText(/调度队列读取于/).textContent).toBe(queueTime);
    expect(screen.getByText(/验证节点池读取于/).textContent).not.toBe(workerTime);
    offline = null;
    fireEvent.click(screen.getByRole('button', { name: '重试读取调度队列' }));
    expect(await screen.findByText('task-4')).toBeVisible();
    expect(screen.queryByText(/刷新失败/)).toBeNull();
    expect(count('/api/verifiers')).toBe(5);
    generation++;
    fireEvent.click(screen.getByRole('button', { name: '筛选队列' }));
    expect(await screen.findByText('task-5')).toBeVisible();
    expect(count(queuePath)).toBe(7);
    offline = 'pool';
    await poll();
    expect(screen.getByText('worker-4')).toBeVisible();
    offline = null;
    fireEvent.click(screen.getByRole('button', { name: '重试读取验证节点池' }));
    expect(await screen.findByText('worker-5')).toBeVisible();
    expect(count(queuePath)).toBe(8);
  });

  it('skips overlapping queue reads, aborts on tab exit and keeps the draft separate from the applied filter', async () => {
    const path = '/api/dispatch/queue?model_id=test';
    const { fetchMock, calls } = mockHost(authenticatedHost({ body: sampleSnapshot() }, {
      '/api/models/tiers': { body: { tiers: {} } },
      '/api/verifiers': { body: { workers: [] } },
      [queuePath]: { body: { queue: [] } },
      [path]: { body: { queue: [{ task_id: 'filtered', node_id: 'root' }] } },
    }));
    const pending: AbortSignal[] = [];
    const lookups: AbortSignal[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith(path) && init?.signal) {
        pending.push(init.signal);
        await gate;
      }
      if (String(input).includes('/api/models/tiers?model_id=lookup') && init?.signal) {
        lookups.push(init.signal);
        await gate;
      }
      return fetchMock(input, init);
    });
    renderMonitorIsolated('/monitor?tab=models');
    await screen.findByText(/调度队列读取于/);
    const model = screen.getByLabelText(/模拟模型 ID/);
    fireEvent.change(model, { target: { value: ' test ' } });
    const submit = screen.getByRole('button', { name: '筛选队列' });
    fireEvent.click(submit);
    await poll();
    expect(submit).toBeDisabled();
    expect(pending).toHaveLength(1);
    expect(pending[0].aborted).toBe(false);

    fireEvent.change(model, { target: { value: 'new draft' } });
    fireEvent.change(screen.getByLabelText('按 model_id 试查分级'), { target: { value: 'lookup' } });
    fireEvent.click(screen.getByRole('button', { name: '查询分级' }));
    fireEvent.click(screen.getByRole('tab', { name: '集群总览' }));
    expect(pending[0].aborted).toBe(true);
    expect(lookups[0].aborted).toBe(true);
    const childCalls = () => calls.filter(({ path }) => path === '/api/verifiers' || path === '/api/models/tiers');
    const before = childCalls().length;
    fireEvent(document, new Event('visibilitychange'));
    await poll();
    expect(childCalls()).toHaveLength(before);
    expect(pending).toHaveLength(1);
    await act(async () => release());
    expect(screen.queryByText('filtered')).toBeNull();

    fireEvent.click(screen.getByRole('tab', { name: '模型与调度' }));
    expect(await screen.findByText('filtered')).toBeVisible();
    expect(pending).toHaveLength(2);
    expect(model).toHaveValue('new draft');
    expect(screen.getByRole('button', { name: '查询分级' })).toBeEnabled();
  });

  it('does not restore a withdrawn member sample on a later transient error', async () => {
    let status = 200;
    mockHost(authenticatedHost({ body: sampleSnapshot() }, {
      '/api/leaderboard': () => ({ status, body: { members: [{ member: 'retired-member' }] } }),
    }));
    renderMonitorIsolated('/monitor?tab=leaderboard');
    await screen.findByText('retired-member');
    status = 403;
    await poll();
    expect(screen.queryByText('retired-member')).toBeNull();
    expect(screen.getByText('当前身份无权查看贡献者排行榜。')).toBeVisible();
    expect(screen.getByRole('button', { name: '重试读取贡献者排行榜' })).toBeEnabled();
    status = 503;
    await poll();
    expect(screen.queryByText('retired-member')).toBeNull();
    expect(screen.queryByText(/贡献分读取于/)).toBeNull();
    expect(screen.getByText(/暂时无法读取排行榜/)).toBeVisible();
  });

  it('labels peak RSS as a per-task measurement, preserves zero, and omits missing or invalid samples', async () => {
    const snapshot: LiveSnapshot = sampleSnapshot();
    snapshot.recent_activity = {
      recent_verifications: [
        { run_id: 1, peak_rss_mb: 101.83 },
        { run_id: 2, peak_rss_mb: 0 },
        { run_id: 3, peak_rss_mb: null },
        { run_id: 4 },
        { run_id: 5, peak_rss_mb: -5 },
        { run_id: 6, peak_rss_mb: Number.NaN },
      ],
    };
    mockHost(authenticatedHost({ body: snapshot }));
    renderMonitorIsolated('/monitor?tab=leaderboard');
    const recent = await screen.findByRole('region', { name: '近期验证记录' });
    const rssEntries = within(recent).getAllByText(/任务峰值内存/);
    expect(rssEntries).toHaveLength(2);
    expect(rssEntries[0]).toHaveTextContent('任务峰值内存 101.83 MiB');
    expect(rssEntries[0]).toHaveAttribute('title', expect.stringContaining('峰值常驻内存'));
    expect(rssEntries[1]).toHaveTextContent('任务峰值内存 0 MiB');
  });

  it('recovers a missing snapshot separately from scores and stops refreshing a hidden board', async () => {
    const live = { status: 503, body: {} };
    let score = 152;
    let failed = false;
    const { calls } = mockHost(authenticatedHost(live, {
      '/api/leaderboard': () => failed
        ? { status: 503 }
        : { body: { members: [{ member: 'member-one', total_score: score }] } },
    }));
    const boardReads = () => calls.filter(({ path }) => path === '/api/leaderboard').length;
    renderMonitorIsolated('/monitor?tab=leaderboard');
    expect(await screen.findByText('member-one')).toBeVisible();
    expect(screen.queryByText('暂无模型效率统计')).toBeNull();
    expect(screen.queryByText('暂无近期验证记录')).toBeNull();
    live.status = 200;
    live.body = sampleSnapshot();
    fireEvent.click(await screen.findByRole('button', { name: '重试读取快照' }));
    expect(await screen.findByText('近期验证记录')).toBeVisible();
    expect(boardReads()).toBe(1);

    failed = true;
    const previous = screen.getByText(/贡献分读取于/).textContent;
    await poll();
    expect(screen.getByText('152')).toBeVisible();
    expect(screen.getByText(/贡献分读取于/).textContent).toBe(previous);
    failed = false;
    score = 354;
    fireEvent.click(screen.getByRole('button', { name: '重试读取贡献分' }));
    expect(await screen.findByText('354')).toBeVisible();
    expect(screen.queryByText(/刷新失败/)).toBeNull();
    expect(boardReads()).toBe(3);

    fireEvent.click(screen.getByRole('tab', { name: '集群总览' }));
    await poll();
    expect(boardReads()).toBe(3);
  });

  it('polls the task directory only while an active task view lacks a summary', async () => {
    const live = { body: { ...sampleSnapshot(), tasks_summary: undefined } };
    let reads = 0;
    mockHost(anonymousHost(live, {
      '/api/tasks': () => ({ body: [{ task_id: `fallback-${++reads}`, status: 'ACTIVE' }] }),
    }));
    renderMonitorIsolated('/monitor?tab=tasks');
    await screen.findByText('fallback-1');
    expect(screen.getByText(/任务目录读取于/)).toBeVisible();
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    await poll();
    expect(reads).toBe(1);
    hidden.mockReturnValue(false);
    await poll();
    expect(screen.getByText('fallback-2')).toBeVisible();
    fireEvent.click(screen.getByRole('tab', { name: '集群总览' }));
    await poll();
    expect(reads).toBe(2);
    fireEvent.click(screen.getByRole('tab', { name: /任务进度/ }));
    expect(await screen.findByText('fallback-3')).toBeVisible();
  });
});

describe('monitor tasks tab', () => {
  it.each([401, 403, 429])('does not request the member directory on scoped live HTTP %i', async (status) => {
    const { calls } = mockHost(anonymousHost({ body: sampleSnapshot() }, {
      '/api/cluster/live?public=1&omit=leaderboards&topic=erdos': { status, body: { error: 'unavailable' } },
    }));
    renderMonitorIsolated('/monitor?tab=tasks&topic=erdos');
    expect(await screen.findByRole('alert')).toHaveTextContent('unavailable');
    expect(calls.some(({ path }) => path.startsWith('/api/tasks'))).toBe(false);
  });

  it('scopes live rows and directory fallback alike, leaving the overview unfiltered', async () => {
    const rows = [
      { task_id: 'L-erdos-p1', status: 'ACTIVE' },
      { task_id: 'L-collatz-1', status: 'ACTIVE' },
      { task_id: 'task_inner', status: 'ACTIVE', topic: 'erdos', is_internal: true },
    ];
    const snapshot = { ...sampleSnapshot(), tasks_summary: rows };
    const scoped = '/api/cluster/live?public=1&omit=leaderboards&topic=erdos';
    const { calls } = mockHost(anonymousHost({ body: snapshot }, {
      [scoped]: { body: snapshot },
      [scoped + '&include_internal=true']: { body: { ...sampleSnapshot(), tasks_summary: undefined } },
      '/api/tasks?topic=erdos&include_internal=true': { body: rows },
    }));
    renderMonitorIsolated('/monitor?tab=tasks');
    expect(await screen.findByText('L-collatz-1')).toBeVisible();
    expect(screen.queryByText('task_inner')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Erdős' }));
    expect(await screen.findByText('L-erdos-p1')).toBeVisible();
    expect(screen.queryByText('L-collatz-1')).toBeNull();
    fireEvent.click(screen.getByLabelText('显示内部拆洞子题'));
    expect(await screen.findByText('task_inner')).toBeVisible();
    expect(screen.getByText('内部子题')).toBeVisible();
    expect(screen.queryByText('L-collatz-1')).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: '集群总览' }));
    await waitFor(() => expect(calls.filter(({ path }) => path === '/api/cluster/live?public=1&omit=leaderboards')).toHaveLength(2));
  });

  it.each(['', '&topic=other'])('keeps filtered empty summaries without retrying an anonymous directory query %s', async (scope) => {
    const { calls } = mockHost(anonymousHost({ body: sampleSnapshot() }, {
      ['/api/cluster/live?public=1&omit=leaderboards' + scope]: {
        body: { ...sampleSnapshot(), tasks_summary: [], tasks_summary_filtered: true },
      },
    }));
    renderMonitorIsolated('/monitor?tab=tasks' + scope);
    expect(await screen.findByText('暂无任务')).toBeVisible();
    expect(calls.some(({ path }) => path.startsWith('/api/tasks'))).toBe(false);
  });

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
        solvability_tags: ['no_open_nodes'],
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

    mockHost(anonymousHost({ body: snap }, {
      '/api/cluster/live?public=1&omit=leaderboards&include_archived=true': { body: snap },
    }));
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
    expect(await screen.findByText('L-old')).toBeInTheDocument();

    // Reset to all and search
    fireEvent.click(within(filterGroup).getByRole('button', { name: /全部/ }));
    const search = screen.getByRole('searchbox', { name: '搜索任务 ID、模块名或可解性标签…' });
    for (const value of ['无开放节点', 'no_open_nodes']) {
      fireEvent.change(search, { target: { value } });
      expect(screen.getByText('无开放节点')).toHaveAttribute('data-tone', 'muted');
      expect(screen.getByText('L-merged/1')).toBeInTheDocument();
      expect(screen.queryByText('L-alpha')).not.toBeInTheDocument();
    }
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
    expect(screen.getByRole('link', { name: '前往接入页' })).toHaveAttribute('href', '/join');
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
    expect(screen.getByRole('link', { name: '使用邀请码接入' })).toHaveAttribute('href', '/join');
    expect(
      screen.getByText('未登录公共视图仅展示集群聚合计数。登录后可查看各验证节点的健康状态、真实节点 ID 与负载分布。'),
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

  it('loads dispatch queue and verifier health with real worker_id when signed in', async () => {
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
                  solvability_tags: [
                    '依赖就绪',
                    'missing_signature_indexes',
                    'catalogue_paused',
                    'very_long_solvability_tag_name',
                  ],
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
                  display_name: '主验证节点',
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
                  display_name: '主验证节点',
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
                {
                  worker_id: 'worker-empty-name',
                  display_name: '   ',
                  status: 'STALE',
                  backend: 'lean',
                  active_jobs: 0,
                  max_concurrency: 1,
                  jobs_completed: 0,
                  jobs_failed: 0,
                  trusted: false,
                },
                {
                  worker_id: 'zzz-alpha-id',
                  display_name: 'Alpha Node',
                  status: 'ONLINE',
                  backend: 'lean',
                  active_jobs: 0,
                  max_concurrency: 1,
                  jobs_completed: 1,
                  jobs_failed: 0,
                  trusted: false,
                },
                {
                  worker_id: 'a-unset-name',
                  status: 'STALE',
                  backend: 'lean',
                  active_jobs: 0,
                  max_concurrency: 1,
                  jobs_completed: 0,
                  jobs_failed: 0,
                  trusted: false,
                },
              ],
            },
          },
        },
      ),
    );

    const { container } = renderMonitorIsolated('/monitor?tab=models');
    expect(await screen.findByText('L-q-01')).toBeInTheDocument();
    expect(screen.getByText('依赖就绪')).toBeVisible();
    expect(screen.getByText('3 项状态')).toBeVisible();
    expect(screen.queryByText('missing_signature_indexes')).not.toBeVisible();
    fireEvent.click(screen.getByText('3 项状态'));
    expect(screen.getByText('missing_signature_indexes')).toBeVisible();
    expect(screen.getByText('very_long_solvability_tag_name')).toBeVisible();
    fireEvent.click(screen.getByText('missing_signature_indexes'));
    expect(screen.queryByTestId('workbench-target')).not.toBeInTheDocument();
    expect(await screen.findByText('DESKTOP-SECRET-4569e074')).toBeInTheDocument();
    expect(screen.getByText('worker-secret-02')).toBeInTheDocument();
    expect(screen.getAllByText('主验证节点')).toHaveLength(2);
    const verifierTable = screen.getByRole('region', { name: '验证节点状态' });
    fireEvent.click(within(verifierTable).getByRole('button', { name: /验证节点/ }));
    const sortedRows = within(verifierTable).getAllByRole('row').slice(1);
    const rowIndex = (needle: string) => sortedRows.findIndex((row) => row.textContent?.includes(needle));
    const unsetNameIndex = rowIndex('a-unset-name');
    const displayNameIndex = rowIndex('Alpha Node');
    const emptyNameIndex = rowIndex('worker-empty-name');
    expect(unsetNameIndex).toBeGreaterThanOrEqual(0);
    expect(displayNameIndex).toBeGreaterThan(unsetNameIndex);
    expect(emptyNameIndex).toBeGreaterThan(displayNameIndex);
    expect(screen.getByText('16 核 · 32 GiB 内存')).toBeInTheDocument();
    expect(screen.queryByText('验证节点 #1')).not.toBeInTheDocument();
    expect(screen.queryByText('验证节点 #2')).not.toBeInTheDocument();

    // Signed-in views show real worker IDs, but member_id is never a monitor column
    expect(container.innerHTML).not.toContain('secret-worker-erin');

    // Apply model_id + ready_only filter
    fireEvent.change(screen.getByLabelText('模拟模型 ID（留空按 unknown 查询）'), {
      target: { value: 'gpt-6.2-astra' },
    });
    fireEvent.click(screen.getByRole('switch', { name: '仅看全部就绪' }));
    fireEvent.click(screen.getByRole('button', { name: '筛选队列' }));

    expect(await screen.findByText('L-q-ready')).toBeInTheDocument();
    await waitFor(() =>
      expect(calls.some((call) => call.path === '/api/dispatch/queue?model_id=gpt-6.2-astra&ready_only=true')).toBe(
        true,
      ),
    );
  });

  it('syncs the dispatch model input when the applied URL filter changes in place', async () => {
    const queue = (task_id: string) => ({
      caller_tier: 'U',
      blocked_by_min_tier: 0,
      paused_count: 0,
      queue: [{ task_id, node_id: 'n1', priority: 1, deps_ready: true, active_leased_in_task: 0 }],
    });
    mockHost(authenticatedHost({ body: sampleSnapshot() }, {
      '/api/models/tiers': { body: { tiers: {}, labels: {} } },
      '/api/dispatch/queue?model_id=first-model': { body: queue('L-first') },
      '/api/dispatch/queue?model_id=second-model': { body: queue('L-second') },
      '/api/verifiers': { body: { verifier_mode: 'remote', jobs: {}, workers: [] } },
    }));
    function QueueUrlControls() {
      const navigate = useNavigate();
      return (
        <button type="button" onClick={() => navigate('/monitor?tab=models&queue_model=second-model')}>
          切换历史筛选
        </button>
      );
    }
    render(
      <MemoryRouter initialEntries={['/monitor?tab=models&queue_model=first-model']}>
        <SessionProvider>
          <ToastProvider>
            <ConfirmProvider>
              <Routes>
                <Route path="/monitor" element={<><MonitorPage /><QueueUrlControls /></>} />
              </Routes>
            </ConfirmProvider>
          </ToastProvider>
        </SessionProvider>
      </MemoryRouter>,
    );
    const input = (await screen.findByLabelText('模拟模型 ID（留空按 unknown 查询）')) as HTMLInputElement;
    expect(await screen.findByText('L-first')).toBeVisible();
    expect(input.value).toBe('first-model');
    fireEvent.click(screen.getByRole('button', { name: '切换历史筛选' }));
    expect(await screen.findByText('L-second')).toBeVisible();
    expect(input.value).toBe('second-model');
  });

  it('deduplicates redundant dependency tags and prevents popover clicks from navigating the queue row', async () => {
    mockHost(
      authenticatedHost(
        { body: sampleSnapshot() },
        {
          '/api/models/tiers': { body: { tiers: {}, labels: {} } },
          '/api/dispatch/queue?model_id=unknown': {
            body: {
              caller_tier: 'U',
              blocked_by_min_tier: 0,
              paused_count: 0,
              queue: [
                {
                  task_id: 'L-q-multi',
                  node_id: 'child-multi',
                  priority: 50,
                  deps_ready: true,
                  active_leased_in_task: 0,
                  solvability_tags: [
                    '依赖就绪',
                    'missing_signature_indexes',
                    'missing_signature_indexes',
                    'very_long_solvability_tag_name',
                  ],
                },
                {
                  task_id: 'L-q-ready-only',
                  node_id: 'child-ready',
                  priority: 40,
                  deps_ready: true,
                  active_leased_in_task: 0,
                  solvability_tags: ['依赖就绪'],
                },
                {
                  task_id: 'L-q-empty',
                  node_id: 'child-empty',
                  priority: 30,
                  active_leased_in_task: 0,
                },
              ],
            },
          },
          '/api/verifiers': {
            body: { verifier_mode: 'remote', jobs: {}, workers: [] },
          },
        },
      ),
    );

    renderMonitorIsolated('/monitor?tab=models');
    expect(await screen.findByText('L-q-multi')).toBeInTheDocument();

    const queueRegion = screen.getByRole('region', { name: '调度队列列表' });
    const rows = within(queueRegion).getAllByRole('row').slice(1);
    const [multiRow, readyOnlyRow, emptyRow] = rows;

    // Row with extra tags deduplicates the primary badge label and duplicate tags.
    expect(within(multiRow).getByText('依赖就绪')).toBeVisible();
    const summaryPill = within(multiRow).getByText('2 项状态');
    expect(summaryPill).toBeVisible();
    expect(within(multiRow).queryByText('missing_signature_indexes')).not.toBeVisible();

    fireEvent.click(summaryPill);
    expect(screen.queryByTestId('workbench-target')).not.toBeInTheDocument();

    const popover = multiRow.querySelector('.queue-deps-popover');
    expect(popover).not.toBeNull();
    expect(within(popover as HTMLElement).queryByText('依赖就绪')).not.toBeInTheDocument();
    expect(within(popover as HTMLElement).getByText('missing_signature_indexes')).toBeVisible();
    expect(within(popover as HTMLElement).getByText('very_long_solvability_tag_name')).toBeVisible();

    // Clicking inside the expanded popover (container or badge) must not bubble to <tr>.
    fireEvent.click(popover as HTMLElement);
    fireEvent.click(within(popover as HTMLElement).getByText('missing_signature_indexes'));
    expect(screen.queryByTestId('workbench-target')).not.toBeInTheDocument();

    // Row whose only solvability tag duplicates the already-shown deps_ready badge skips the toggle.
    expect(within(readyOnlyRow).getByText('依赖就绪')).toBeVisible();
    expect(readyOnlyRow.querySelector('.queue-deps-details')).toBeNull();

    // Row with neither deps_ready nor tags shows the muted em-dash placeholder.
    expect(within(emptyRow).getAllByRole('cell')[4]).toHaveTextContent('—');

    // Clicking the queue row outside <details> still navigates to the task workbench.
    fireEvent.click(within(multiRow).getByText('L-q-multi'));
    expect(await screen.findByTestId('workbench-target')).toHaveTextContent('workbench:L-q-multi');
  });

  it('orders verifier rows online-first by completed jobs before paging and restores the default order after clearing a sort', async () => {
    const workers = [
      {
        worker_id: 'worker-offline-high',
        status: 'STALE',
        jobs_completed: 999,
      },
      {
        worker_id: 'worker-online-a',
        status: 'ONLINE',
        jobs_completed: 50,
      },
      {
        worker_id: 'worker-online-tie-first',
        status: 'ONLINE',
        jobs_completed: 80,
      },
      {
        worker_id: 'worker-online-tie-second',
        status: 'ONLINE',
        jobs_completed: 80,
      },
      {
        worker_id: 'worker-online-low',
        status: 'ONLINE',
        jobs_completed: 10,
      },
      {
        worker_id: 'worker-offline-mid',
        status: 'OFFLINE',
        jobs_completed: 200,
      },
      {
        worker_id: 'worker-online-b',
        status: 'ONLINE',
        jobs_completed: 60,
      },
      {
        worker_id: 'worker-online-c',
        status: 'ONLINE',
        jobs_completed: 70,
      },
      {
        worker_id: 'worker-online-d',
        status: 'ONLINE',
        jobs_completed: 40,
      },
      {
        worker_id: 'worker-online-e',
        status: 'ONLINE',
        jobs_completed: 30,
      },
      {
        worker_id: 'worker-online-f',
        status: 'ONLINE',
        jobs_completed: 20,
      },
      {
        worker_id: 'worker-online-g',
        status: 'ONLINE',
        jobs_completed: 15,
      },
      {
        worker_id: 'worker-offline-low',
        status: 'STALE',
        jobs_completed: 1,
      },
    ].map((worker) => ({
      backend: 'lean',
      active_jobs: 0,
      max_concurrency: 4,
      jobs_failed: 0,
      trusted: false,
      capabilities: { only_own: false },
      hardware: null,
      ...worker,
    }));

    mockHost(
      authenticatedHost(
        { body: sampleSnapshot() },
        {
          '/api/models/tiers': { body: { tiers: {}, labels: {} } },
          '/api/dispatch/queue?model_id=unknown': {
            body: { caller_tier: 'U', blocked_by_min_tier: 0, paused_count: 0, queue: [] },
          },
          '/api/verifiers': {
            body: { verifier_mode: 'remote', jobs: {}, workers },
          },
        },
      ),
    );

    renderMonitorIsolated('/monitor?tab=models');
    expect(await screen.findByText('worker-online-tie-first')).toBeInTheDocument();

    const region = screen.getByRole('region', { name: '验证节点状态' });
    const rowIds = () =>
      within(region)
        .getAllByRole('row')
        .slice(1)
        .map((row) => within(row).getAllByRole('cell')[0].textContent);

    const defaultFirstPage = [
      'worker-online-tie-first',
      'worker-online-tie-second',
      'worker-online-c',
      'worker-online-b',
      'worker-online-a',
      'worker-online-d',
      'worker-online-e',
      'worker-online-f',
      'worker-online-g',
      'worker-online-low',
    ];

    // Default order is applied before DataTable paging: online-first wins over
    // a higher jobs_completed count on offline workers, and ties stay stable.
    expect(rowIds()).toEqual(defaultFirstPage);
    expect(screen.queryByText('worker-offline-high')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '下一页' }));
    expect(rowIds()).toEqual(['worker-offline-high', 'worker-offline-mid', 'worker-offline-low']);
    fireEvent.click(screen.getByRole('button', { name: '上一页' }));
    expect(rowIds()).toEqual(defaultFirstPage);

    // Manual header sorting still works, and clearing it restores the default.
    const sortCompleted = () => fireEvent.click(screen.getByRole('button', { name: /完成 \/ 失败/ }));
    sortCompleted();
    expect(rowIds()[0]).toBe('worker-offline-low');

    sortCompleted();
    expect(rowIds().slice(0, 4)).toEqual([
      'worker-offline-high',
      'worker-offline-mid',
      'worker-online-tie-first',
      'worker-online-tie-second',
    ]);

    sortCompleted();
    expect(rowIds()).toEqual(defaultFirstPage);
    expect(screen.queryByText('worker-offline-high')).not.toBeInTheDocument();
  });

  it('renders degraded, cooldown, compiling capacity_expired, resource-limited, draining, quarantined, and offline verifier states accurately', async () => {
    mockHost(
      authenticatedHost(
        { body: sampleSnapshot() },
        {
          '/api/models/tiers': { body: { tiers: {}, labels: {} } },
          '/api/dispatch/queue?model_id=unknown': {
            body: { caller_tier: 'U', blocked_by_min_tier: 0, paused_count: 0, queue: [] },
          },
          '/api/verifiers': {
            body: {
              verifier_mode: 'remote',
              jobs: { QUEUED: 0, CLAIMED: 1, DONE: 10, FAILED: 0 },
              workers: [
                {
                  worker_id: 'mon-degraded',
                  status: 'ONLINE',
                  backend: 'lean',
                  active_jobs: 0,
                  max_concurrency: 4,
                  jobs_completed: 20,
                  jobs_failed: 2,
                  trusted: true,
                  health_status: 'DEGRADED',
                  degraded_reason: 'CHRONIC_ENV_FAULTS',
                },
                {
                  worker_id: 'mon-cooldown',
                  status: 'ONLINE',
                  backend: 'lean',
                  active_jobs: 0,
                  max_concurrency: 4,
                  jobs_completed: 15,
                  jobs_failed: 1,
                  trusted: true,
                  health_status: 'COOLDOWN',
                },
                {
                  worker_id: 'mon-compiling',
                  status: 'ONLINE',
                  backend: 'lean',
                  active_jobs: 1,
                  max_concurrency: 4,
                  jobs_completed: 10,
                  jobs_failed: 0,
                  trusted: true,
                  health_status: 'HEALTHY',
                  capacity_reason: 'capacity_expired',
                },
                {
                  worker_id: 'mon-dynmem',
                  status: 'ONLINE',
                  backend: 'lean',
                  active_jobs: 0,
                  max_concurrency: 4,
                  jobs_completed: 8,
                  jobs_failed: 0,
                  trusted: true,
                  health_status: 'HEALTHY',
                  capacity_reason: 'local resource reservation unavailable: DynamicMemory',
                },
                {
                  worker_id: 'mon-draining',
                  status: 'ONLINE',
                  backend: 'lean',
                  active_jobs: 0,
                  max_concurrency: 4,
                  jobs_completed: 5,
                  jobs_failed: 0,
                  trusted: false,
                  health_status: 'HEALTHY',
                  capacity_reason: 'draining',
                },
                {
                  worker_id: 'mon-quarantined',
                  status: 'ONLINE',
                  backend: 'lean',
                  active_jobs: 0,
                  max_concurrency: 2,
                  jobs_completed: 3,
                  jobs_failed: 1,
                  trusted: true,
                  quarantined: true,
                },
                {
                  worker_id: 'mon-probing-wire',
                  status: 'PROBING',
                  backend: 'lean',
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
                  worker_id: 'mon-offline',
                  status: 'OFFLINE',
                  backend: 'lean',
                  active_jobs: 0,
                  max_concurrency: 2,
                  jobs_completed: 1,
                  jobs_failed: 0,
                  trusted: false,
                },
              ],
            },
          },
        },
      ),
    );

    renderMonitorIsolated('/monitor?tab=models');
    const region = await screen.findByRole('region', { name: '验证节点状态' });
    const rowOf = (id: string) => within(region).getByText(id).closest('tr')!;

    expect(await within(region).findByText('mon-degraded')).toBeVisible();
    const degradedRow = rowOf('mon-degraded');
    expect(within(degradedRow).getByText('在线')).toHaveAttribute('data-tone', 'muted');
    expect(within(degradedRow).getByText('环境降级')).toHaveAttribute('data-tone', 'pit');

    const cooldownRow = rowOf('mon-cooldown');
    expect(within(cooldownRow).getByText('在线')).toHaveAttribute('data-tone', 'muted');
    expect(within(cooldownRow).getByText('冷静中')).toHaveAttribute('data-tone', 'pit');

    const compilingRow = rowOf('mon-compiling');
    expect(within(compilingRow).getByText('在线')).toHaveAttribute('data-tone', 'flesh');
    expect(within(compilingRow).getByText('编译中（容量待续报）')).toHaveAttribute('data-tone', 'skin');

    const dynMemRow = rowOf('mon-dynmem');
    expect(within(dynMemRow).getByText('在线')).toHaveAttribute('data-tone', 'muted');
    expect(within(dynMemRow).getByText('资源受限')).toHaveAttribute('data-tone', 'pit');

    const drainingRow = rowOf('mon-draining');
    expect(within(drainingRow).getByText('在线')).toHaveAttribute('data-tone', 'muted');
    expect(within(drainingRow).getByText('排空中')).toHaveAttribute('data-tone', 'muted');

    const quarantinedRow = rowOf('mon-quarantined');
    expect(within(quarantinedRow).getByText('已熔断隔离')).toHaveAttribute('data-tone', 'pit');
    expect(within(quarantinedRow).queryByText('可信算力')).toBeNull();

    const probingWireRow = rowOf('mon-probing-wire');
    expect(within(probingWireRow).getByText('在线')).toHaveAttribute('data-tone', 'muted');
    expect(within(probingWireRow).getByText('自检中')).toHaveAttribute('data-tone', 'muted');
    expect(within(probingWireRow).queryByText('离线')).toBeNull();
    expect(within(probingWireRow).queryByText('PROBING')).toBeNull();
    expect(within(probingWireRow).queryByText('STARTING')).toBeNull();

    const offlineRow = rowOf('mon-offline');
    expect(within(offlineRow).getByText('离线')).toHaveAttribute('data-tone', 'muted');
  });
});

describe('monitor leaderboard tab', () => {
  function leaderboardFixture(count: number, onlineAt: (index: number) => boolean | undefined) {
    const members = Array.from({ length: count }, (_, index) => ({
      member: `member-${String(index + 1).padStart(2, '0')}`,
      total_score: ((index + 1) * 37) % 101,
      share_pct: Math.round(10000 / (index + 1)) / 100,
      verified_leaves: index + 1,
      accepted_decompositions: index % 4,
      assisted_handoffs: index % 3,
      research_events: index % 5,
      active_minutes: 30 + index,
      verify_calls: 3,
      research_self_reported_tokens: 0,
      self_reported_tokens: 1000 + index,
    }));
    const snap = sampleSnapshot();
    (snap as Record<string, unknown>).leaderboards = {
      ...(sampleSnapshot().leaderboards as Record<string, unknown>),
      members: members.map((item, index) => {
        const online = onlineAt(index);
        return online === undefined ? { member: item.member } : { member: item.member, online };
      }),
    };
    const host = authenticatedHost(
      { body: snap },
      {
        '/api/leaderboard': {
          body: {
            tasks_total: 42,
            tasks_merged: 5,
            scoring_formula: 'score = verified_leaves',
            members,
          },
        },
      },
    );
    return { host, members };
  }

  function leaderboardCard() {
    return screen.getByRole('heading', { name: '贡献者排行榜' }).closest('section') as HTMLElement;
  }

  function memberRows(card: HTMLElement) {
    const table = within(card).getByRole('region', { name: '贡献者排行榜' });
    return within(table)
      .getAllByRole('row')
      .slice(1)
      .map((row) => {
        const cells = within(row).getAllByRole('cell');
        return {
          rank: cells[0].textContent,
          member: cells[1].textContent,
          status: cells[1].querySelector('.status-id')?.getAttribute('data-status') ?? null,
        };
      });
  }

  it('shows aggregates without requesting or displaying a protected member board anonymously', async () => {
    const snap = sampleSnapshot();
    (snap as Record<string, unknown>).leaderboards = {
      members: [{ member: 'secret-leader-dave' }],
      models: [{ model_id: 'gpt-6.2-astra', model_tier: 'S', verified_leaves: 30, self_reported_tokens: 1800000 }],
      harnesses: [{ harness: 'codex', verified_leaves: 24, self_reported_tokens: 1500000 }],
      verifiers: [{ worker_id: 'DESKTOP-SECRET-4569e074', status: 'ONLINE' }],
    };

    const { calls } = mockHost(anonymousHost({ body: snap }));

    const { container } = renderMonitorIsolated('/monitor?tab=leaderboard');
    expect(await screen.findByText('当前 Host 要求登录后查看贡献者排行榜。')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '前往接入页' })).toHaveAttribute('href', '/join');
    expect(await screen.findByText('gpt-6.2-astra')).toBeInTheDocument();
    expect(screen.getByText('codex')).toBeInTheDocument();
    expect(screen.getByText('2.59 亿')).toBeInTheDocument();
    expect(calls.some((call) => call.path === '/api/leaderboard')).toBe(false);

    for (const marker of SECRET_MARKERS) expect(container.innerHTML).not.toContain(marker);
  });

  it('requests the board when the Host explicitly allows tokenless access', async () => {
    mockHost(anonymousHost({ body: sampleSnapshot() }, {
      '/api/runtime': { body: { github_login: true, auth_required: false } },
      '/api/leaderboard': { body: { members: [{ member: 'tokenless-member' }] } },
    }));
    renderMonitorIsolated('/monitor?tab=leaderboard');
    expect(await screen.findByText('tokenless-member')).toBeInTheDocument();
  });

  it('still handles a protected board refusing a connected caller', async () => {
    const { calls } = mockHost(authenticatedHost({ body: sampleSnapshot() }, {
      '/api/leaderboard': { status: 401, body: { error: 'bearer token required' } },
    }));
    renderMonitorIsolated('/monitor?tab=leaderboard');
    expect(await screen.findByText('当前 Host 要求登录后查看贡献者排行榜。')).toBeInTheDocument();
    expect(calls.some((call) => call.path === '/api/leaderboard')).toBe(true);
  });

  it('keeps member results but does not show empty activity when the snapshot fails', async () => {
    mockHost(authenticatedHost({ status: 503, body: { error: 'offline' } }, {
      '/api/leaderboard': { body: { members: [{ member: 'independent' }] } },
    }));
    renderMonitorIsolated('/monitor?tab=leaderboard');
    expect(await screen.findByRole('button', { name: '重试读取模型与近期活动' })).toBeEnabled();
    expect(await screen.findByText('independent')).toBeVisible();
    expect(screen.queryByText('暂无模型效率统计')).toBeNull();
    expect(screen.queryByText('暂无近期验证记录')).toBeNull();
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
    const search = screen.getByRole('searchbox', { name: '搜索成员…' });
    fireEvent.change(search, { target: { value: '610' } });
    expect(screen.queryByText('ada')).toBeNull();
    fireEvent.change(search, { target: { value: 'ADA' } });
    expect(screen.getByText('ada')).toBeVisible();
  });

  it('merges snapshot presence into leaderboard member names with a text fallback', async () => {
    const snap = sampleSnapshot();
    (snap as Record<string, unknown>).leaderboards = {
      ...(sampleSnapshot().leaderboards as Record<string, unknown>),
      members: [
        { member: 'ada', online: true },
        { member: 'bob', online: false },
      ],
    };
    const credits = (member: string, total_score: number) => ({
      member,
      total_score,
      share_pct: member === 'ada' ? 55 : 45,
      verified_leaves: 12,
      accepted_decompositions: 3,
      assisted_handoffs: 1,
      research_events: 2,
      active_minutes: 90,
      verify_calls: 11,
      research_self_reported_tokens: 0,
      self_reported_tokens: 1200,
    });

    mockHost(
      authenticatedHost(
        { body: snap },
        {
          '/api/leaderboard': {
            body: {
              tasks_total: 42,
              tasks_merged: 5,
              scoring_formula: 'score = verified_leaves',
              members: [credits('ada', 320), credits('bob', 300), credits('charlie', 200)],
            },
          },
        },
      ),
    );

    const { container } = renderMonitorIsolated('/monitor?tab=leaderboard');
    const online = await screen.findByTitle('ada · 在线');
    const offline = screen.getByTitle('bob · 离线');
    expect(online).toHaveClass('status-id', 'is-online');
    expect(offline).toHaveClass('status-id', 'is-offline');
    expect(online).toHaveAttribute('aria-label', 'ada（在线）');
    expect(offline).toHaveAttribute('aria-label', 'bob（离线）');
    expect(container.querySelectorAll('.status-id')).toHaveLength(2);
    expect(screen.getByText('charlie')).toBeInTheDocument();
    expect(screen.queryByRole('columnheader', { name: '状态' })).toBeNull();
  });

  it('shows the online legend, counts true presence, and filters without renumbering or keeping the old page', async () => {
    const { host } = leaderboardFixture(24, (index) => index % 2 === 0);
    mockHost(host);
    renderMonitorIsolated('/monitor?tab=leaderboard');

    expect(await screen.findByText('member-01')).toBeInTheDocument();
    const card = leaderboardCard();
    const legend = within(card).getByRole('list', { name: '在线状态图例' });
    expect(within(legend).getByText('绿色 = 在线')).toHaveAttribute('data-status', 'online');
    expect(within(legend).getByText('红色 = 离线')).toHaveAttribute('data-status', 'offline');
    expect(within(legend).getByText('当前在线 12 人')).toBeInTheDocument();
    expect(card.querySelector('.pager-status')).toHaveTextContent('第 1 / 3 页 · 共 24 条');
    expect(memberRows(card).map((row) => row.rank)).toEqual(['1', '2', '3', '4', '5', '6', '7', '8', '9', '10']);
    expect(memberRows(card).slice(0, 2).map((row) => row.status)).toEqual(['online', 'offline']);

    fireEvent.click(within(card).getByRole('button', { name: '下一页' }));
    expect(card.querySelector('.pager-status')).toHaveTextContent('第 2 / 3 页');

    const onlyOnline = within(card).getByRole('button', { name: '只看在线' });
    expect(onlyOnline).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(onlyOnline);
    expect(onlyOnline).toHaveAttribute('aria-pressed', 'true');
    expect(card.querySelector('.pager-status')).toHaveTextContent('第 1 / 2 页 · 共 12 条');
    expect(memberRows(card).map((row) => row.rank)).toEqual(['1', '3', '5', '7', '9', '11', '13', '15', '17', '19']);
    expect(memberRows(card).every((row) => row.status === 'online')).toBe(true);

    fireEvent.click(within(card).getByRole('button', { name: '下一页' }));
    expect(memberRows(card).map((row) => row.rank)).toEqual(['21', '23']);

    fireEvent.click(onlyOnline);
    expect(onlyOnline).toHaveAttribute('aria-pressed', 'false');
    expect(card.querySelector('.pager-status')).toHaveTextContent('第 1 / 3 页 · 共 24 条');
    expect(memberRows(card).map((row) => row.rank)).toEqual(['1', '2', '3', '4', '5', '6', '7', '8', '9', '10']);
  });

  it('combines the online filter with keyword search and sorting, and shows a filtered empty state', async () => {
    const { host, members } = leaderboardFixture(24, (index) => index % 2 === 0);
    mockHost(host);
    renderMonitorIsolated('/monitor?tab=leaderboard');

    expect(await screen.findByText('member-01')).toBeInTheDocument();
    const card = leaderboardCard();
    fireEvent.click(within(card).getByRole('button', { name: '只看在线' }));
    const search = within(card).getByRole('searchbox', { name: '搜索成员…' });

    fireEvent.change(search, { target: { value: 'member-2' } });
    expect(card.querySelector('.pager-status')).toHaveTextContent('第 1 / 1 页 · 共 2 条');
    expect(memberRows(card).map((row) => [row.rank, row.member])).toEqual([
      ['21', 'member-21'],
      ['23', 'member-23'],
    ]);

    fireEvent.change(search, { target: { value: 'nobody' } });
    expect(within(card).getByText('未找到符合条件的在线成员')).toBeInTheDocument();

    fireEvent.change(search, { target: { value: '' } });
    const scoreButton = within(card).getByRole('button', { name: /得分/ });
    const onlineByRank = members
      .map((item, index) => ({ ...item, rank: index + 1 }))
      .filter((_, index) => index % 2 === 0);
    const ascending = [...onlineByRank].sort((a, b) => a.total_score - b.total_score);
    const descending = [...onlineByRank].sort((a, b) => b.total_score - a.total_score);
    fireEvent.click(scoreButton);
    expect(scoreButton.closest('th')).toHaveAttribute('aria-sort', 'ascending');
    expect(memberRows(card).slice(0, 3).map((row) => [row.rank, row.member])).toEqual(
      ascending.slice(0, 3).map((item) => [String(item.rank), item.member]),
    );
    expect(memberRows(card).every((row) => row.status === 'online')).toBe(true);
    fireEvent.click(scoreButton);
    expect(memberRows(card)[0]).toMatchObject({ rank: String(descending[0].rank), member: descending[0].member });
    expect(memberRows(card)[0].rank).not.toBe('1');
  });

  it('disables the online filter when no online booleans exist and never paints unknown members offline', async () => {
    const { host } = leaderboardFixture(3, () => undefined);
    mockHost(host);
    renderMonitorIsolated('/monitor?tab=leaderboard');

    expect(await screen.findByText('member-01')).toBeInTheDocument();
    const card = leaderboardCard();
    const onlyOnline = within(card).getByRole('button', { name: '只看在线' });
    expect(onlyOnline).toBeDisabled();
    expect(onlyOnline).toHaveAttribute('aria-pressed', 'false');
    expect(onlyOnline).toHaveAttribute('title', '实时在线状态暂不可用');
    expect(within(card).queryByText(/当前在线/)).toBeNull();
    expect(within(card).getByText('实时在线状态暂不可用')).toBeInTheDocument();
    expect(memberRows(card).map((row) => row.rank)).toEqual(['1', '2', '3']);
    expect(memberRows(card).every((row) => row.status === null)).toBe(true);
    fireEvent.click(onlyOnline);
    expect(memberRows(card)).toHaveLength(3);
    expect(onlyOnline).toHaveAttribute('aria-pressed', 'false');
  });

  it('hides the online-status-unavailable note until the leaderboard finishes loading', async () => {
    const { host } = leaderboardFixture(2, () => undefined);
    const { fetchMock } = mockHost(host);
    let releaseLeaderboard = () => {};
    const leaderboardGate = new Promise<void>((resolve) => {
      releaseLeaderboard = resolve;
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input).endsWith('/api/leaderboard')) await leaderboardGate;
        return fetchMock(input, init);
      }),
    );

    renderMonitorIsolated('/monitor?tab=leaderboard');
    const card = await screen.findByRole('heading', { name: '贡献者排行榜' }).then((heading) => heading.closest('section') as HTMLElement);
    expect(card.querySelector('.data-table-skeleton')).not.toBeNull();
    expect(within(card).queryByText('实时在线状态暂不可用')).toBeNull();

    await act(async () => {
      releaseLeaderboard();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(await screen.findByText('member-01')).toBeInTheDocument();
    expect(within(card).getByText('实时在线状态暂不可用')).toBeInTheDocument();
  });

  it('counts only true booleans and keeps undefined presence unknown in a mixed snapshot', async () => {
    const { host } = leaderboardFixture(4, (index) => [true, false, undefined, true][index]);
    mockHost(host);
    renderMonitorIsolated('/monitor?tab=leaderboard');

    expect(await screen.findByText('member-01')).toBeInTheDocument();
    const card = leaderboardCard();
    expect(within(card).getByText('当前在线 2 人')).toBeInTheDocument();
    expect(memberRows(card).map((row) => row.status)).toEqual(['online', 'offline', null, 'online']);
    fireEvent.click(within(card).getByRole('button', { name: '只看在线' }));
    expect(memberRows(card).map((row) => [row.rank, row.member, row.status])).toEqual([
      ['1', 'member-01', 'online'],
      ['4', 'member-04', 'online'],
    ]);
  });

  it('shows a clear empty state when no leaderboard member is online', async () => {
    const { host } = leaderboardFixture(3, () => false);
    mockHost(host);
    renderMonitorIsolated('/monitor?tab=leaderboard');

    expect(await screen.findByText('member-01')).toBeInTheDocument();
    const card = leaderboardCard();
    expect(within(card).getByText('当前在线 0 人')).toBeInTheDocument();
    const onlyOnline = within(card).getByRole('button', { name: '只看在线' });
    expect(onlyOnline).toBeEnabled();
    fireEvent.click(onlyOnline);
    expect(within(card).getByText('当前暂无在线成员')).toBeInTheDocument();
    expect(card.querySelector('.pager')).toBeNull();
    fireEvent.click(onlyOnline);
    expect(memberRows(card)).toHaveLength(3);
  });

  it('loads historical all-time leaderboard on demand via scope=historical and renders fractional S1 scores', async () => {
    const { calls } = mockHost(
      authenticatedHost(
        { body: sampleSnapshot() },
        {
          '/api/leaderboard': {
            body: {
              scoring_source: 'proofmesh-points',
              tasks_total: 120,
              tasks_merged: 45,
              scoring_formula: 'Dynamic Pool & Incentive Engine (3h Price-Locked)',
              historical_available: true,
              historical_members_total: 2,
              members: [
                {
                  member: 'ada',
                  online: true,
                  total_score: 15.36,
                  solve_score: 12.5,
                  compute_score: 2.86,
                  share_pct: 98.3,
                  verified_leaves: 2,
                  accepted_decompositions: 1,
                  assisted_handoffs: 0,
                  research_events: 0,
                  active_minutes: 0,
                  verify_calls: 0,
                  research_self_reported_tokens: 0,
                  self_reported_tokens: 0,
                },
                {
                  member: 'qiudaozhe',
                  online: false,
                  total_score: 0.27,
                  solve_score: 0.1,
                  compute_score: 0.17,
                  share_pct: 1.7,
                  verified_leaves: 1,
                  accepted_decompositions: 0,
                  assisted_handoffs: 0,
                  research_events: 0,
                  active_minutes: 0,
                  verify_calls: 0,
                  research_self_reported_tokens: 0,
                  self_reported_tokens: 0,
                },
              ],
            },
          },
          '/api/leaderboard?scope=historical': {
            body: {
              scoring_source: 'legacy',
              tasks_total: 120,
              tasks_merged: 45,
              scoring_formula: 'legacy impact formula',
              members: [
                {
                  member: 'grace',
                  online: true,
                  total_score: 420,
                  share_pct: 80,
                  verified_leaves: 60,
                  accepted_decompositions: 12,
                  assisted_handoffs: 8,
                  research_events: 2,
                  active_minutes: 512,
                  verify_calls: 95,
                  research_self_reported_tokens: 1500,
                  self_reported_tokens: 60000,
                },
                {
                  member: 'ada',
                  online: true,
                  total_score: 105,
                  share_pct: 20,
                  verified_leaves: 18,
                  accepted_decompositions: 4,
                  assisted_handoffs: 5,
                  research_events: 1,
                  active_minutes: 145,
                  verify_calls: 31,
                  research_self_reported_tokens: 400,
                  self_reported_tokens: 15000,
                },
              ],
            },
          },
        },
      ),
    );

    renderMonitorIsolated('/monitor?tab=leaderboard');
    expect(await screen.findByText('ada')).toBeInTheDocument();
    const card = leaderboardCard();
    // Fractional dynamic scores (0.27, 15.36) are rendered accurately instead of rounding to 0
    expect(within(card).getByText('15.36')).toBeInTheDocument();
    expect(within(card).getByText('0.27')).toBeInTheDocument();
    expect(within(card).queryByText('协助交接')).toBeNull();
    expect(within(card).queryByText('活跃分钟')).toBeNull();
    expect(within(card).queryByText('自报 Token')).toBeNull();
    expect(within(card).getByRole('cell', { name: '12.5' })).not.toHaveClass('hide-mobile');
    expect(within(card).getByRole('cell', { name: '2.86' })).not.toHaveClass('hide-mobile');
    fireEvent.click(within(card).getByRole('button', { name: '算力分' }));
    expect(memberRows(card).map((row) => row.member)).toEqual(['qiudaozhe', 'ada']);
    expect(within(card).queryByText('grace')).toBeNull();
    expect(within(card).getByText('Dynamic Pool & Incentive Engine (3h Price-Locked)')).toBeInTheDocument();
    // Historical board is NOT fetched until the user switches tabs
    expect(calls.some((call) => call.path === '/api/leaderboard?scope=historical')).toBe(false);

    const switcher = within(card).getByRole('group', { name: '排行榜口径' });
    const seasonBtn = within(switcher).getByRole('button', { name: /S1 动态积分榜/ });
    const histBtn = within(switcher).getByRole('button', { name: /历史总贡献榜/ });
    expect(seasonBtn).toHaveAttribute('aria-pressed', 'true');
    expect(histBtn).toHaveAttribute('aria-pressed', 'false');

    fireEvent.click(histBtn);
    expect(histBtn).toHaveAttribute('aria-pressed', 'true');
    expect(seasonBtn).toHaveAttribute('aria-pressed', 'false');
    expect(await within(card).findByText('grace')).toBeInTheDocument();
    expect(calls.some((call) => call.path === '/api/leaderboard?scope=historical')).toBe(true);
    expect(within(card).getByText('420')).toBeInTheDocument();
    expect(within(card).getByText('legacy impact formula')).toBeInTheDocument();
    expect(within(card).queryByText('求解分')).toBeNull();
    expect(within(card).queryByText('算力分')).toBeNull();
    expect(within(card).getByText('协助交接')).toBeInTheDocument();
    expect(within(card).getByText('活跃分钟')).toBeInTheDocument();
    expect(within(card).getByText('自报 Token')).toBeInTheDocument();
    expect(within(card).getByText('512')).toBeInTheDocument();
    fireEvent.click(seasonBtn);
    expect(within(card).getByText('求解分')).toBeInTheDocument();
    expect(within(card).queryByText('活跃分钟')).toBeNull();
  });

  it('keeps the board scope switcher available when scope=historical fails so users can return to S1', async () => {
    mockHost(
      authenticatedHost(
        { body: sampleSnapshot() },
        {
          '/api/leaderboard': {
            body: {
              scoring_source: 'proofmesh-points',
              tasks_total: 12,
              tasks_merged: 3,
              scoring_formula: 'S1 formula',
              historical_available: true,
              historical_members_total: 50,
              members: [
                {
                  member: 'ada',
                  online: true,
                  total_score: 9.85,
                  share_pct: 100,
                  verified_leaves: 1,
                  accepted_decompositions: 0,
                  assisted_handoffs: 0,
                  research_events: 0,
                  active_minutes: 0,
                  verify_calls: 0,
                  research_self_reported_tokens: 0,
                  self_reported_tokens: 0,
                },
              ],
            },
          },
          '/api/leaderboard?scope=historical': { status: 503, body: { error: 'historical unavailable' } },
        },
      ),
    );

    renderMonitorIsolated('/monitor?tab=leaderboard');
    expect(await screen.findByText('ada')).toBeInTheDocument();
    const card = leaderboardCard();
    const switcher = within(card).getByRole('group', { name: '排行榜口径' });
    fireEvent.click(within(switcher).getByRole('button', { name: /历史总贡献榜/ }));
    expect(await within(card).findByText(/暂时无法读取排行榜/)).toBeInTheDocument();
    // Switcher stays mounted outside the DataTable error state so user can switch back to S1
    const stillVisibleSwitcher = within(card).getByRole('group', { name: '排行榜口径' });
    fireEvent.click(within(stillVisibleSwitcher).getByRole('button', { name: /S1 动态积分榜/ }));
    expect(await within(card).findByText('ada')).toBeInTheDocument();
    expect(within(card).getByText('9.85')).toBeInTheDocument();
  });

  it('retains single-board experience on older points Hosts without historical_available capability flag', async () => {
    const { calls } = mockHost(
      authenticatedHost(
        { body: sampleSnapshot() },
        {
          '/api/leaderboard': {
            body: {
              scoring_source: 'proofmesh-points',
              tasks_total: 10,
              tasks_merged: 2,
              scoring_formula: 'S1 formula',
              members: [
                {
                  member: 'ada',
                  total_score: 0.42,
                  solve_score: 0,
                  share_pct: 100,
                  verified_leaves: 1,
                  accepted_decompositions: 0,
                  assisted_handoffs: 0,
                  research_events: 0,
                  active_minutes: 0,
                  verify_calls: 0,
                  research_self_reported_tokens: 0,
                  self_reported_tokens: 0,
                },
              ],
            },
          },
        },
      ),
    );

    renderMonitorIsolated('/monitor?tab=leaderboard');
    expect(await screen.findByText('ada')).toBeInTheDocument();
    const card = leaderboardCard();
    expect(within(card).getByText('0.42')).toBeInTheDocument();
    expect(within(card).getByText(/展示本赛季的求解分和算力分/)).toBeInTheDocument();
    expect(within(card).getByText('求解分')).toBeInTheDocument();
    expect(within(card).getByText('算力分')).toBeInTheDocument();
    const row = within(card).getByRole('row', { name: /ada/ });
    expect(within(row).getAllByRole('cell').slice(-2).map((cell) => cell.textContent)).toEqual(['0', '未上报']);
    expect(within(card).queryByText('协助交接')).toBeNull();
    expect(within(card).queryByRole('group', { name: '排行榜口径' })).toBeNull();
    expect(calls.some((call) => call.path.includes('scope=historical'))).toBe(false);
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
    expect(alertLabel({ code: 'CAPACITY_LOW' })).toBe('集群状态发生变化，需要关注');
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
