import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POLL_INTERVAL_MS } from '../src/api/config';
import { ConfirmProvider, ToastProvider } from '../src/components/ui';
import { SessionProvider } from '../src/core/session';
import { AdminPage } from '../src/pages/AdminPage';
import verifierHost from './fixtures/verifier-host-4.7.json';
import { mockHost, type Route } from './helpers';

const worker = {
  worker_id: 'test-worker', status: 'ONLINE', trusted: true, trusted_dispatch: true, ready: true,
  active_jobs: 1, max_concurrency: 4, available_slots: 2, available_trusted_slots: 4, available_draft_slots: 4,
};
const pool = {
  workers: [worker], jobs: { QUEUED: 7 }, queued_trusted_jobs: 7, queued_draft_jobs: 0,
  available_trusted_slots: 0, available_draft_slots: 3,
};

function mount(tab: string, overrides: Record<string, Route>) {
  const host = mockHost({
    '/api/web/bootstrap': { body: { github_enabled: true, github_bound: true, github_username: 'operator' } },
    '/api/health': { body: { ok: true, roles: ['admin'], role: 'admin', member_id: 'operator' } },
    '/api/admin/overview': { body: { live: { workers: [] }, config: { controls: [] }, maintenance: { enabled: false } } },
    '/api/site-notices': { body: { notices: [] } },
    '/api/admin/settings': { body: {} },
    ...overrides,
  });
  render(
    <MemoryRouter initialEntries={[`/admin?tab=${tab}`]}>
      <SessionProvider><ToastProvider><ConfirmProvider><AdminPage /></ConfirmProvider></ToastProvider></SessionProvider>
    </MemoryRouter>,
  );
  return {
    count: (path: string) => host.calls.filter((item) => item.path === path && item.method === 'GET').length,
    writes: () => host.calls.filter((item) => item.method === 'POST'),
  };
}

beforeEach(() => {
  localStorage.clear();
  delete window.__PROOFMESH_CONFIG__;
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Admin verifier sources', () => {
  it.each([
    [{}, '正式上报 3（待确认） · 草稿可用 3'],
    [{ available_trusted_slots: 0, trusted_dispatch: false }, '正式上报 0（当前不可接） · 草稿可用 3'],
    [{ trusted_dispatch: true, capacity_expires_at: 1 }, '正式上报 3（当前不可接） · 草稿上报 3（当前不可接）'],
  ] as const)('treats capacity_reason=ok as ready without overriding dispatch restrictions: %j', async (patch, expected) => {
    const { overview, verifiers } = verifierHost;
    mount('verifiers', {
      '/api/admin/overview': { body: overview },
      '/api/verifiers': { body: { ...verifiers, workers: [{ ...verifiers.workers[0], ...patch }] } },
    });
    const row = (await screen.findByText(expected)).closest('tr')!;
    expect(row).toHaveTextContent('example-worker');
    expect(row).not.toHaveTextContent('资源受限：ok');
  });

  it.each([
    [{}, '草稿可用 3'],
    [{ trusted_dispatch: true, available_trusted_slots: 3, available_slots: 2 }, '草稿可用 2'],
    [{ available_draft_slots: 0 }, '草稿可用 0'],
    [{ available_draft_slots: undefined }, '草稿未上报'],
    [{ capacity_expires_at: 1 }, '草稿上报 3（当前不可接）'],
    [{ ready: false }, '草稿上报 3（当前不可接）'],
    [{ probe_pending: true }, '草稿上报 3（当前不可接）'],
    [{ capacity_reason: 'draining' }, '草稿上报 3（当前不可接）'],
    [{ capacity_reason: 'insufficient_memory' }, '草稿上报 3（当前不可接）'],
  ] as const)('scopes formal_limited to formal claims while respecting shared restrictions: %j', async (patch, expected) => {
    const { verifiers } = verifierHost;
    const limited = { ...verifiers.workers[0], capacity_reason: 'formal_limited', available_trusted_slots: 0, ...patch };
    mount('verifiers', { '/api/verifiers': { body: { ...verifiers, workers: [limited] } } });
    const row = (await screen.findByText('example-worker')).closest('tr')!;
    expect(row).toHaveTextContent(`正式上报 ${limited.available_trusted_slots}（当前不可接） · ${expected}`);
    expect(row).not.toHaveTextContent('可接正式 L1');
  });

  it('offers the pool without admin-control and never calls the disabled overview', async () => {
    const { count, writes } = mount('overview', {
      '/api/web/bootstrap': { body: { github_enabled: true, github_bound: true, github_username: 'operator',
        capabilities: ['verifiers'] } },
      '/api/verifiers': { body: pool },
    });
    fireEvent.click(await screen.findByRole('button', { name: '查看验证节点' }));
    expect(await screen.findByText('正式排队 7')).toBeVisible();
    expect(count('/api/admin/overview')).toBe(0);
    expect(writes()).toEqual([]);
  });

  it('keeps an explicitly disabled pool off the network and leaves the overview reachable', async () => {
    const { count } = mount('verifiers', {
      '/api/web/bootstrap': { body: { github_enabled: true, github_bound: true, github_username: 'operator',
        capabilities: ['admin-control'] } },
    });
    fireEvent.click(await screen.findByRole('button', { name: '返回管理总览' }));
    expect(await screen.findByRole('heading', { name: '运行时状态' })).toBeVisible();
    expect(count('/api/verifiers')).toBe(0);
  });

  it('polls while visible, keeps a stale pool separate from the overview, and recovers without losing filters', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    let failed = false;
    const { count } = mount('verifiers', {
      '/api/verifiers': () => failed ? { status: 500, body: { error: 'pool offline' } } : { body: pool },
    });
    expect(await screen.findByText('正式排队 7')).toBeVisible();
    expect(screen.getByText(/节点池读取于/)).toBeVisible();
    expect(screen.getByText(/总览读取于/)).toBeVisible();
    expect(screen.getByText('正式可用 2 · 草稿可用 2')).toBeVisible();
    const input = screen.getByRole('searchbox', { name: '按节点名或成员筛选…' });
    fireEvent.change(input, { target: { value: 'test-' } });
    fireEvent.click(screen.getByRole('button', { name: '刷新总览' }));
    await waitFor(() => expect(count('/api/admin/overview')).toBe(2));
    expect(count('/api/verifiers')).toBe(1);
    failed = true;
    await act(async () => { await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS); });
    expect(count('/api/verifiers')).toBe(2);
    expect(screen.getByText(/节点池刷新失败/)).toHaveTextContent('pool offline');
    expect(screen.getByText('正式排队 7')).toBeVisible();
    expect(screen.queryByText(/当前没有可用/)).toBeNull();
    expect(screen.queryByText('可接正式 L1')).toBeNull();
    failed = false;
    await act(async () => { await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS); });
    expect(count('/api/verifiers')).toBe(3);
    expect(screen.queryByText(/节点池刷新失败/)).toBeNull();
    expect(input).toHaveValue('test-');
    expect(screen.getByText(/当前没有可用的正式槽位/)).toBeVisible();
    fireEvent.click(screen.getByRole('tab', { name: '总览与运维' }));
    await act(async () => { await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS); });
    expect(count('/api/verifiers')).toBe(3);
  });

  it('keeps an overview-only row on a failed initial pool read without manufacturing counters or dispatch', async () => {
    mount('verifiers', {
      '/api/admin/overview': { body: { live: { workers: [{ worker_id: 'overview-only', status: 'ONLINE' }] } } },
      '/api/verifiers': { status: 502, body: { error: 'missing' } },
    });
    expect(await screen.findByText(/仅有总览/)).toBeVisible();
    const row = screen.getByText('overview-only').closest('tr')!;
    expect(row).toHaveTextContent('运行 未上报 / 有效上限 未上报');
    expect(row).toHaveTextContent('完成 未上报 · 失败 未上报');
    expect(row).toHaveTextContent('可信状态未上报');
    expect(screen.getByText('执行中').parentElement).toHaveTextContent('未上报');
    expect(screen.queryByText('正式可用槽位')).toBeNull();
  });

  it('separates probing, blocked trusted dispatch and missing reports from real zeroes', async () => {
    const reason = 'temporary restriction '.repeat(8) + 'end-of-reason';
    mount('verifiers', { '/api/verifiers': { body: {
      workers: [
        { ...worker, worker_id: 'probe', probe_pending: true },
        { ...worker, worker_id: 'paused', trusted_dispatch: false },
        { ...worker, worker_id: 'no-sample', active_jobs: 0, available_trusted_slots: undefined, available_draft_slots: undefined },
        { ...worker, worker_id: 'long', capacity_reason: reason },
      ],
      jobs: { QUEUED: 4, CLAIMED: 0 }, queued_trusted_jobs: 4, queued_draft_jobs: 0,
    } } });
    const probe = (await screen.findByText('probe')).closest('tr')!;
    expect(probe).toHaveTextContent('等待自检');
    expect(probe).toHaveTextContent('当前不可接');
    expect(probe).not.toHaveTextContent('正式可用');
    const paused = screen.getByText('paused').closest('tr')!;
    expect(paused).toHaveTextContent('草稿可用 2');
    expect(paused).not.toHaveTextContent('正式可用');
    expect(screen.getByText('no-sample').closest('tr')).not.toHaveTextContent('正式可用');
    expect(screen.getByText('执行中').parentElement).toHaveTextContent('0');
    expect(screen.getByText('正式可用槽位').parentElement).toHaveTextContent('未上报');
    expect(screen.queryByText(/当前没有可用/)).toBeNull();
    fireEvent.click(screen.getByText('查看完整原因'));
    expect(screen.getByText(/end-of-reason/)).toBeVisible();
  });

  it('suppresses legacy empty-pool compatibility zeroes and drops old rows after access is withdrawn', async () => {
    let step = 0;
    mount('verifiers', { '/api/verifiers': () => [
      { body: { workers: [], total_workers: 0, online_workers: 0, jobs: { QUEUED: 0, CLAIMED: 0 } } },
      { body: pool },
      { status: 404, body: { error: 'gone' } },
    ][step++] });
    await screen.findByText(/旧接口返回空池/);
    expect(screen.getByText('排队作业').parentElement).toHaveTextContent('未上报');
    fireEvent.click(screen.getByRole('button', { name: '刷新节点' }));
    await screen.findByText('test-worker');
    fireEvent.click(screen.getByRole('button', { name: '刷新节点' }));
    await screen.findByText(/未启用验证池能力组/);
    expect(screen.queryByText('test-worker')).toBeNull();
    expect(screen.queryByText('正式排队 7')).toBeNull();
  });
});

describe('Admin high-impact actions', () => {
  it('does not write if a verifier token changes while being confirmed', async () => {
    let active = true;
    const { writes } = mount('access', {
      '/api/admin/tokens': () => ({ body: [{
        token_id: 'id43', member_id: 'alice', source: 'pat', active, roles: ['verifier'],
      }] }),
    });
    fireEvent.click(await screen.findByRole('button', { name: '设为可信算力' }));
    active = false;
    fireEvent.click(screen.getByRole('button', { name: '确认设为可信' }));
    expect(await screen.findByText(/令牌或可信状态已变化/)).toBeVisible();
    expect(writes()).toEqual([]);
  });

  it('keeps the recovery route separate and avoids a guessed maintenance state on an incomplete overview', async () => {
    const { writes } = mount('overview', { '/api/admin/overview': { body: { live: {} } } });
    expect(await screen.findByText('状态待确认')).toBeVisible();
    expect(screen.getByRole('button', { name: '开启维护模式' })).toBeDisabled();
    expect(screen.queryByText('运行正常')).toBeNull();
    expect(writes()).toEqual([]);
  });

  it('confirms both trust directions, returns focus on Escape, and reports a mismatched readback', async () => {
    let trusted = false;
    const token = { token_id: 'id42', token_hint: 'pm_…42', participant_worker_id: 'node-42',
      source: 'pat', member_id: 'alice', active: true };
    const { writes, count } = mount('access', {
      '/api/admin/tokens': () => ({ body: [{ ...token, roles: trusted ? ['trusted_verifier'] : ['verifier'] }] }),
      'POST /api/admin/tokens/id42/trust': () => { trusted = true; return { body: { ok: true } }; },
    });
    const trigger = await screen.findByRole('button', { name: '设为可信算力' });
    trigger.focus();
    fireEvent.click(trigger);
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('pm_…42');
    expect(dialog).toHaveTextContent('同一令牌下的所有验证实例');
    expect(within(dialog).getByRole('button', { name: '取消' })).toHaveFocus();
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(trigger).toHaveFocus();
    expect(writes()).toEqual([]);
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole('button', { name: '确认设为可信' }));
    expect(await screen.findByText(/已回读 node-42 的令牌/)).toBeVisible();
    expect(count('/api/admin/tokens')).toBe(3);
    fireEvent.click(screen.getByRole('button', { name: '取消可信' }));
    fireEvent.click(screen.getByRole('button', { name: '确认取消可信' }));
    expect(await screen.findByText(/回读结果与预期不符/)).toBeVisible();
    expect(writes().map((item) => item.body)).toEqual([{ trusted: true }, { trusted: false }]);
  });

  it('retires a pending notice after a draft edit and scopes the retry key to all effective fields', async () => {
    const { writes, count } = mount('config', {
      'POST /api/admin/notices': { status: 502, body: { error: 'unknown' } },
    });
    const text = await screen.findByLabelText('公告正文');
    const publish = screen.getByRole('button', { name: '发布公告' });
    fireEvent.change(text, { target: { value: 'Line one\nLine two' } });
    publish.focus();
    fireEvent.click(publish);
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByLabelText('待发布正文').textContent).toBe('Line one\nLine two');
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(publish).toHaveFocus();
    expect(writes()).toEqual([]);
    fireEvent.click(publish);
    fireEvent.change(text, { target: { value: 'Edited' } });
    fireEvent.click(screen.getByRole('button', { name: '确认发布' }));
    await screen.findByText(/操作对象或内容已变更/);
    expect(writes()).toEqual([]);
    const send = async (n: number) => {
      fireEvent.click(publish);
      fireEvent.click(screen.getByRole('button', { name: '确认发布' }));
      await waitFor(() => expect(writes()).toHaveLength(n));
      await waitFor(() => expect(count('/api/site-notices')).toBeGreaterThanOrEqual(n + 1));
      await waitFor(() => expect(publish).toBeEnabled());
      expect(screen.getByText(/发布结果尚未确认/)).toBeVisible();
      return (writes()[n - 1].body as { request_key: string }).request_key;
    };
    const key = await send(1);
    expect(await send(2)).toBe(key);
    fireEvent.change(screen.getByLabelText('生效时间（可选）'), { target: { value: '2099-03-04T05:06' } });
    const timed = await send(3);
    expect(timed).not.toBe(key);
    fireEvent.click(screen.getByRole('switch', { name: /匿名访客可见/ }));
    expect(await send(4)).not.toBe(timed);
  });

  it('returns to an unchanged settings draft on Escape and adds no undeclared concurrency control', async () => {
    const { writes } = mount('config', {
      '/api/admin/settings': { body: { planner_can_create_tasks: { value: true, startup: false, overridden: true, version: 3 } } },
    });
    const setting = (await screen.findByText('planner_can_create_tasks')).closest('article')!;
    expect(screen.queryByText('max_concurrency')).toBeNull();
    fireEvent.click(within(setting).getByRole('switch'));
    const save = within(setting).getByRole('button', { name: '保存设置' });
    save.focus();
    fireEvent.click(save);
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('提交版本v3');
    expect(dialog).toHaveTextContent('目标值关闭');
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(save).toHaveFocus();
    expect(within(setting).getByRole('switch')).not.toBeChecked();
    expect(writes()).toEqual([]);
  });
});
