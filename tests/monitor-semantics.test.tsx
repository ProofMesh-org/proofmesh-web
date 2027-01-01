import type { ReactNode } from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { reads } from '../src/api/endpoints';
import type { ModelCatalog } from '../src/api/types';
import { SessionProvider, useSession, writeStoredToken } from '../src/core/session';
import { LeaderboardTab } from '../src/features/monitor/LeaderboardTab';
import { ModelsTab } from '../src/features/monitor/ModelsTab';
import { OverviewTab } from '../src/features/monitor/OverviewTab';
import { TasksTab } from '../src/features/monitor/TasksTab';
import { mockHost, type Route } from './helpers';

const queuePath = '/api/dispatch/queue?model_id=unknown';

function ChangeIdentity() {
  const { setToken } = useSession();
  return <button onClick={() => setToken('other-test-token')}>更换测试身份</button>;
}

function renderTab(tab: ReactNode, routes: Record<string, Route> = {}, anonymous = false) {
  if (!anonymous) writeStoredToken('mock-member-token');
  const host = mockHost({
    '/api/web/bootstrap': {
      body: { github_enabled: false, github_username: null, github_bound: false, installer_origin: null },
    },
    '/api/health': { body: { ok: true, role: 'prover', roles: ['prover'], member_id: 'tester' } },
    '/api/models/tiers': { body: { tiers: {} } },
    '/api/verifiers': { body: { jobs: {}, workers: [] } },
    [queuePath]: { body: { queue: [] } },
    ...routes,
  });
  render(
    <MemoryRouter initialEntries={['/monitor']}>
      <SessionProvider>
        <ChangeIdentity />
        <div className="monitor">{tab}</div>
      </SessionProvider>
    </MemoryRouter>,
  );
  return host;
}

beforeEach(() => localStorage.clear());
afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('monitor source boundaries', () => {
  it('keeps primary role totals, overlapping activity, leases and compatibility zeroes separate', async () => {
    const snapshot = {
      online: {
        total_nodes: 3,
        role_counts: { prover: 0, researcher: 2, verifier: 1 },
        provers: { count: 1, working_count: 1, connected_count: 0, active_leased_nodes: 0, members: [{ member: 'hidden' }] },
        verifiers: { total_workers: 0, queued: { count: 0 } },
      },
      outcomes: { tasks_total: 2, tasks_merged: 2, task_status_counts: { MERGED: 1, ARCHIVED: 1 } },
      alerts: [{ code: 'NEEDS_REPLAN', task_ids: ['hidden-task'] }],
    };
    await act(async () => { renderTab(<OverviewTab snapshot={snapshot} />, {}, true); });
    expect(screen.getByText('在线节点').parentElement).toHaveTextContent('3个');
    expect(screen.getByText('Prover').parentElement).toHaveTextContent('0人');
    expect(screen.getByText('证明活动与连接 1 人')).toBeVisible();
    expect(screen.getByText('解题中 1')).toBeVisible();
    expect(screen.getByText('正在证明 0 个节点')).toBeVisible();
    expect(screen.getByText('排队任务').parentElement).toHaveTextContent('未上报');
    expect(screen.getByText('已合并').parentElement).toHaveTextContent('1项');
    expect(document.body.innerHTML).not.toContain('hidden-task');
    expect(screen.queryByText('hidden')).toBeNull();
  });

  it('marks inconsistent state counts and falls back to partial rows when groups do not add up', async () => {
    const snapshot = {
      online: { provers: { count: 4, working_count: 1, connected_count: 1 } },
      outcomes: { tasks_total: 10, tasks_merged: 3, task_status_counts: { MERGED: 1 } },
      tasks_summary: [{ task_id: 'task-1', status: 'ACTIVE' }],
      alerts: [{ code: 'NEEDS_REPLAN', task_ids: ['task/1'] }],
    };
    await act(async () => { renderTab(<OverviewTab snapshot={snapshot} />); });
    expect(screen.getByText(/状态分项与参与人数不一致/)).toBeVisible();
    expect(screen.queryByLabelText('Prover 在线状态分布')).toBeNull();
    expect(screen.getByText('累计合并').parentElement).toHaveTextContent('3项');
    expect(screen.getByText('以下为当前返回的 1 项任务')).toBeVisible();
    fireEvent.click(screen.getByText('涉及 1 个任务'));
    expect(screen.getByRole('link', { name: 'task/1' })).toHaveAttribute('href', '/workbench/task%2F1');
  });

  it('scopes task search, supports preflight filters and compares actual leaf counts', async () => {
    const snapshot = {
      outcomes: { tasks_total: 10 },
      tasks_summary: [
        { task_id: 'almost', status: 'PREFLIGHT_PASSED', total_leaves: 200, verified_leaves: 199, owner_planner: 'private-owner' },
        { task_id: 'done', status: 'MERGED', total_leaves: 200, verified_leaves: 200 },
        { task_id: 'missing', status: 'PREFLIGHT_FAILED', total_leaves: 20 },
      ],
    };
    await act(async () => {
      renderTab(<TasksTab active snapshot={snapshot} snapshotLoading={false} />, {}, true);
    });
    expect(screen.getByText('已返回 3 项 · 快照总数 10')).toBeVisible();
    expect(screen.getByText('99.5%')).toBeVisible();
    expect(screen.getByText('100%')).toBeVisible();
    expect(document.querySelectorAll('[data-complete="true"]')).toHaveLength(1);
    expect(screen.getByText('已验证数未上报 / 20')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: /预检通过/ }));
    expect(screen.queryByText('done')).toBeNull();
    expect(screen.getByText('almost')).toBeVisible();
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'private-owner' } });
    expect(screen.getByText('本次结果中没有匹配的任务')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '清除筛选' }));
    expect(screen.getByRole('searchbox')).toHaveValue('');
    expect(screen.getByText('done')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: /预检失败/ }));
    expect(screen.getByText('missing')).toBeVisible();
  });
});

describe('monitor dispatch and pool', () => {
  it.each([49, 50, 80])('reports only the returned preview with %i underlying candidates', async (count) => {
    const queue = Array.from({ length: count }, (_, i) => ({
      task_id: 'q/' + i, node_id: 'child #' + i, deps_ready: true,
      solvability: { ready: i > 1, signature_index_ready: i !== 0, environment_ready: i !== 1 },
    }));
    renderTab(<ModelsTab active snapshot={null} />, {
      [queuePath]: { body: { queue: queue.slice(0, 50) } },
      [queuePath + '&ready_only=true']: { body: { queue: queue.slice(2, 52) } },
    });
    const region = within(screen.getByRole('region', { name: '调度队列' }));
    expect(await region.findByText(`调度预览 · 已返回 ${Math.min(count, 50)} 条，最多 50 条`)).toBeVisible();
    expect(region.getByText(/Host 未提供候选总数/)).toBeVisible();
    const row = within(region.getByRole('link', { name: 'child #0' }).closest('tr')!);
    expect(row.getByText('依赖就绪')).toBeVisible();
    expect(row.getByText('尚未就绪')).toBeVisible();
    expect(row.getByText('签名索引未就绪')).toBeVisible();
    expect(region.getByText('验证环境未就绪')).toBeVisible();
    expect(row.getByRole('link', { name: 'child #0' })).toHaveAttribute('href', '/workbench/q%2F0?tab=tree&node=child%20%230');
    fireEvent.click(region.getByRole('button', { name: '下一页' }));
    expect(region.getByText('q/10')).toBeVisible();
    fireEvent.click(region.getByRole('switch', { name: '仅看全部就绪' }));
    expect(await region.findByText('q/2')).toBeVisible();
    expect(region.queryByText('尚未就绪')).toBeNull();
  });

  it('keeps aggregate capacity with no worker rows and does not add overlapping slots', async () => {
    renderTab(<ModelsTab active snapshot={null} />, {
      '/api/verifiers': { body: {
        online_workers: 3, total_workers: 10, workers: [], jobs: { QUEUED: 9 },
        queued_trusted_jobs: 9, available_trusted_slots: 0, queued_draft_jobs: 0, available_draft_slots: 3,
      } },
    });
    expect(await screen.findByText(/本次未返回节点明细/)).toBeVisible();
    expect(screen.getByText('在线节点').parentElement).toHaveTextContent(/3.*已登记 10/);
    expect(screen.getByText('正式验证').parentElement).toHaveTextContent(/排队 9.*可用槽位 0.*等待槽位/);
    expect(screen.getByText('草稿验证').parentElement).toHaveTextContent(/排队 0.*可用槽位 3/);
    expect(screen.getAllByText('有任务等待槽位')).toHaveLength(1);
    expect(screen.getByText(/两类可用量不能相加/)).toBeVisible();
  });

  it('distinguishes trusted registration from readiness and missing capacity from zero', async () => {
    renderTab(<ModelsTab active snapshot={null} />, {
      '/api/verifiers': { body: {
        online_workers: 0, total_workers: 10, queued_trusted_jobs: 2, jobs: { QUEUED: 2 },
        workers: [{ worker_id: 'offline-worker', trusted: true, status: 'OFFLINE', trusted_dispatch: true }],
      } },
    });
    const worker = within((await screen.findByText('offline-worker')).closest('tr')!);
    expect(worker.getByText('登记可信')).toBeVisible();
    expect(worker.getByText('正式派发暂停')).toBeVisible();
    expect(screen.getByText('正式验证').parentElement).toHaveTextContent(/排队 2.*可用槽位 未上报/);
    expect(screen.queryByText('有任务等待槽位')).toBeNull();
  });

  it('resets completed member lookups on an identity change and cancels pending ones on clear', async () => {
    renderTab(<ModelsTab active snapshot={null} />, {
      '/api/models/tiers?model_id=first': { body: { classification: { model_id: 'first', tier: 'A', source: 'private-rule' } } },
    });
    await screen.findByText(/验证节点池读取于/);
    const input = () => screen.getByLabelText('按 model_id 试查分级');
    const lookup = (model: string) => {
      fireEvent.change(input(), { target: { value: model } });
      fireEvent.click(screen.getByRole('button', { name: '查询分级' }));
    };
    lookup('first');
    await screen.findByText(/private-rule/);
    fireEvent.click(screen.getByRole('button', { name: '更换测试身份' }));
    expect(screen.queryByText(/private-rule/)).toBeNull();
    expect(input()).toHaveValue('');
    await screen.findByText(/模型分级目录读取于/);
    let finish!: (value: ModelCatalog) => void;
    const pending = new Promise<ModelCatalog>((resolve) => { finish = resolve; });
    const tiers = vi.spyOn(reads, 'modelTiers').mockReturnValueOnce(pending);
    lookup('second');
    fireEvent.click(screen.getByRole('button', { name: '清除' }));
    expect(tiers.mock.calls[0][2]?.aborted).toBe(true);
    await act(async () => { finish({ tiers: {}, classification: { model_id: 'second', tier: 'S', source: 'late-rule' } }); });
    expect(screen.queryByText(/late-rule/)).toBeNull();
    expect(input()).toHaveValue('');
  });
});

describe('contribution sources', () => {
  it('prefers explicit board presence, keeps fractional scores and never labels array positions ranks', async () => {
    const snapshot = {
      leaderboards: { members: [{ member: 'alias', online: true }, { member: 'alternate', online: true }] },
      online: { provers: { members: [{ member: 'alias', state: 'working' }] } },
      tokens: { self_reported_total: 120, self_reported_output: 45 },
    };
    renderTab(<LeaderboardTab active snapshot={snapshot} failed={false} retry={vi.fn()} />, {
      '/api/leaderboard': { body: {
        members: [
          { member: 'alias', online: false, total_score: 1.4 },
          { member: 'alternate', total_score: 1.2 },
          { member: 'unknown' },
        ],
        totals: { self_reported_input: 75 },
      } },
    });
    const alias = within((await screen.findByTitle('alias · 离线')).closest('tr')!);
    expect(alias.getByText('1.4')).toBeVisible();
    expect(alias.queryByText('解题中')).toBeNull();
    expect(screen.getByText('1.2')).toBeVisible();
    expect(screen.getByTitle('alternate · 在线')).toBeVisible();
    expect(screen.getByText('状态未知 1 人')).toBeVisible();
    expect(screen.getByRole('button', { name: /序号/ })).toBeVisible();
    expect(screen.getByText(/无法据此确定全局名次/)).toBeVisible();
    expect(screen.getByText(/仅有部分 Token 数据/)).toBeVisible();
    expect(screen.getByText('会话输入').parentElement).toHaveTextContent('未上报');
    expect(document.querySelector('.token-bar')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '只看在线' }));
    expect(screen.queryByText('alias')).toBeNull();
    expect(screen.getByText('alternate')).toBeVisible();
  });

  it('retains server ties and authorized aggregates independently of failed activity reads', async () => {
    renderTab(<LeaderboardTab active snapshot={null} failed retry={vi.fn()} />, {
      '/api/leaderboard': { body: {
        members: [
          { member: 'one', online: true, rank: 9, total_score: 1.4 },
          { member: 'two', online: false, rank: 9, total_score: 1.4 },
        ],
        models: [{ model_id: 'known-model' }], harnesses: [{ harness: 'known-client' }],
      } },
    });
    await screen.findByText('one');
    expect(screen.getByRole('button', { name: /名次/ })).toBeVisible();
    for (const member of ['one', 'two']) {
      const row = within(screen.getByText(member).closest('tr')!);
      expect(row.getAllByRole('cell')[0]).toHaveTextContent('9');
    }
    expect(screen.getByText('known-model')).toBeVisible();
    expect(screen.getByText('known-client')).toBeVisible();
    expect(screen.getByText(/近期活动暂不可用/)).toBeVisible();
    expect(screen.queryByText('暂无近期成果记录')).toBeNull();
  });
});
