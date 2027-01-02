import { act, fireEvent, getConfig, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SessionProvider, useSession } from '../src/core/session';
import { POLL_INTERVAL_MS } from '../src/api/config';
import { MonitorPage } from '../src/pages/MonitorPage';
import { mockHost, sampleSnapshot, type Route } from './helpers';

const page = (n: number) => `/api/cluster/live?public=1&view=task_page&page=${n}&limit=50`;
const full = '/api/cluster/live?public=1&omit=leaderboards';
const rows = Array.from({ length: 51 }, (_, i) => ({
  task_id: `task-${i + 1}`, status: i === 50 ? 'MERGED' : 'ACTIVE', owner_planner: 'secret-owner',
}));

function reply(n: number, scope = rows, status?: string) {
  const counts: Record<string, number> = { ALL: scope.length };
  for (const row of scope) counts[row.status] = (counts[row.status] ?? 0) + 1;
  const matches = status ? scope.filter(row => row.status === status) : scope;
  return { body: {
    outcomes: { tasks_total: 998 },
    tasks_summary_filtered: true,
    tasks_summary: matches.slice((n - 1) * 50, n * 50),
    tasks_page: { page: n, limit: 50, total: matches.length, status_counts: counts },
  } };
}

function open(routes: Record<string, Route>, path = '/monitor?tab=tasks') {
  const { calls } = mockHost({
    '/api/web/bootstrap': { body: { github_enabled: false, live_task_pages: true } },
    [page(1)]: reply(1),
    [page(2)]: reply(2),
    ...routes,
  });
  render(<MemoryRouter initialEntries={[path]}><SessionProvider><MonitorPage /></SessionProvider></MemoryRouter>);
  return () => calls.map(({ path }) => path).filter(path => path.startsWith('/api/cluster/live') || path.startsWith('/api/tasks'));
}

beforeEach(() => localStorage.clear());
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

// RTL waitFor polls with the frozen setInterval, and a probe need not mutate
// the DOM. Vitest polls on a real timer. A zero step keeps Retry-After exact.
const waitForProbe = (check: () => void) =>
  vi.waitFor(check, { interval: 0, timeout: getConfig().asyncUtilTimeout });

describe('anonymous live task pages', () => {
  const boot = '/api/web/bootstrap';
  const enabled = { body: { github_enabled: false, live_task_pages: true, live_task_other_status: true } };

  it('rechecks bootstrap after a rollback and uses the confirmed legacy view', async () => {
    let probes = 0;
    const old = { body: sampleSnapshot() };
    const requests = open({
      [boot]: () => ++probes === 1 ? enabled : { body: { github_enabled: false } },
      [page(1)]: old,
      [full]: old,
    });
    expect(await screen.findByText('L-a')).toBeVisible();
    expect(probes).toBe(2);
    expect(requests()).toEqual([page(1), full]);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('ignores a delayed rollback probe after a successful retry, including later polls', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    let probes = 0, pages = 0;
    const old = { body: sampleSnapshot() };
    const { calls, fetchMock } = mockHost({
      [boot]: () => ++probes === 1 ? enabled : { body: { github_enabled: false } },
      [page(1)]: () => ++pages === 1 ? old : reply(1, rows.slice(0, 1)),
      [full]: old,
    });
    let release!: () => void;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const result = await fetchMock(input, init);
      if (String(input).endsWith(boot) && probes === 2) await pending;
      return result;
    });
    render(<MemoryRouter initialEntries={['/monitor?tab=tasks']}><SessionProvider><MonitorPage /></SessionProvider></MemoryRouter>);
    await screen.findByRole('alert');
    await waitForProbe(() => expect(probes).toBe(2));
    fireEvent.click(await screen.findByRole('button', { name: '重试读取快照' }));
    expect(await screen.findByText('task-1')).toBeVisible();
    await act(async () => { release(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS); });
    expect(calls.map(call => call.path)).not.toContain(full);
    expect(pages).toBe(3);
    expect(screen.getByText('task-1')).toBeVisible();
  });

  function limitedRollback() {
    const probe = vi.fn()
      .mockReturnValueOnce(enabled)
      .mockReturnValueOnce({ status: 429, headers: { 'Retry-After': '90' }, body: {} })
      .mockReturnValue({ body: { github_enabled: false } });
    const old = { body: sampleSnapshot() };
    mockHost({
      [boot]: probe,
      [page(1)]: old,
      [full]: old,
      '/api/health': { body: { ok: true, role: 'prover', roles: ['prover'], member_id: 'bob' } },
      '/api/cluster/live?omit=leaderboards': { body: { ...sampleSnapshot(), tasks_summary: [rows[0]] } },
    });
    return probe;
  }

  it('keeps the bootstrap deadline across monitor remounts and retries at expiry', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    const probe = limitedRollback();
    const view = (show: boolean) => (
      <MemoryRouter initialEntries={['/monitor?tab=tasks']}>
        <SessionProvider>{show && <MonitorPage />}</SessionProvider>
      </MemoryRouter>
    );
    const { rerender } = render(view(true));
    await screen.findByRole('alert');
    await waitForProbe(() => expect(probe).toHaveBeenCalledTimes(2));
    rerender(view(false));
    rerender(view(true));
    await screen.findByRole('alert');
    for (let elapsed = 0; elapsed < 90_000; elapsed += POLL_INTERVAL_MS) {
      expect(probe).toHaveBeenCalledTimes(2);
      await act(async () => { await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS); });
    }
    expect(probe).toHaveBeenCalledTimes(3);
    expect(await screen.findByText('L-a')).toBeVisible();
  });

  it('does not carry probe deadlines across identity changes', async () => {
    const probe = limitedRollback();
    function Toggle() {
      const { setToken, connected } = useSession();
      return <button onClick={() => setToken(connected ? '' : 'test-member')}>切换身份</button>;
    }
    render(<MemoryRouter initialEntries={['/monitor?tab=tasks']}>
      <SessionProvider><Toggle /><MonitorPage /></SessionProvider>
    </MemoryRouter>);
    await screen.findByRole('alert');
    await waitFor(() => expect(probe).toHaveBeenCalledTimes(2));
    fireEvent.click(screen.getByText('切换身份'));
    expect(await screen.findByText('task-1')).toBeVisible();
    fireEvent.click(screen.getByText('切换身份'));
    expect(await screen.findByText('L-a')).toBeVisible();
    expect(probe).toHaveBeenCalledTimes(3);
  });

  it('does not repeatedly probe or cache a legacy response under a page URL during cutover', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    let probes = 0;
    const validators: Array<string | null> = [];
    const requests = open({
      [boot]: () => { probes++; return enabled; },
      [page(1)]: (init) => {
        validators.push(new Headers(init?.headers).get('if-none-match'));
        return validators.length <= 2
          ? { body: sampleSnapshot(), headers: { ETag: '"full"' } } : reply(1);
      },
    });
    expect(await screen.findByRole('alert')).toHaveTextContent(/分页/);
    await waitForProbe(() => expect(probes).toBe(2));
    for (let i = 0; i < 2; i++) await act(async () => { await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS); });
    expect(await screen.findByText('task-1')).toBeVisible();
    expect(validators).toEqual([null, null, null]);
    expect(probes).toBe(2);
    expect(requests()).not.toContain(full);
  });
  it('groups historical statuses in paged and full views without changing the original rows', async () => {
    const historic = ['GOLDBACH_PROVED', 'GOLDBACH_STANDBY'].map(status => ({ ...rows[0], task_id: status, status }));
    const mixed = [rows[0], ...historic];
    const current = (other: boolean) => ({ body: {
      ...reply(1, other ? historic : mixed).body,
      tasks_page: { page: 1, limit: 50, total: other ? 2 : 3, status_counts: { ALL: 3, ACTIVE: 1, OTHER: 2 } },
    } });
    const otherPath = page(1) + '&status=OTHER';
    const requests = open({
      [boot]: enabled,
      [page(1)]: current(false),
      [otherPath]: current(true),
      [full]: { body: { ...sampleSnapshot(), tasks_summary: mixed } },
    });
    expect(await screen.findByText('task-1')).toBeVisible();
    const button = screen.getByRole('button', { name: /其他状态/ });
    expect(button).toHaveTextContent('2');
    fireEvent.click(button);
    await waitFor(() => expect(requests()).toEqual([page(1), otherPath]));
    expect(await screen.findByText('GOLDBACH_STANDBY')).toBeVisible();
    expect(screen.queryByText('task-1')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /加载全部/ }));
    expect(await screen.findByText('GOLDBACH_PROVED')).toBeVisible();
    expect(screen.getByRole('button', { name: /其他状态/ })).toHaveTextContent('2');
    expect(screen.queryByText('task-1')).toBeNull();
  });

  it('never sends OTHER to a paged Host without the new filter capability', async () => {
    const requests = open({}, '/monitor?tab=tasks&status=OTHER');
    expect(await screen.findByText('task-1')).toBeVisible();
    expect(screen.queryByRole('button', { name: /其他状态/ })).toBeNull();
    expect(requests()).toEqual([page(1)]);
  });

  it('recovers if the Host keeps paging but rolls back the OTHER filter', async () => {
    let probes = 0;
    const path = page(1) + '&status=OTHER';
    const requests = open({
      [boot]: () => ++probes === 1 ? enabled : { body: { github_enabled: false, live_task_pages: true } },
      [path]: { status: 400, body: { error: 'invalid_live_task_page' } },
      [full]: { body: sampleSnapshot() },
    }, '/monitor?tab=tasks&status=OTHER');
    expect(await screen.findByText('task-1')).toBeVisible();
    expect(requests()).toEqual([path, page(1)]);
    expect(probes).toBe(2);
    fireEvent.click(screen.getByRole('button', { name: /加载全部/ }));
    expect(await screen.findByText('L-a')).toBeVisible();
    expect(screen.getByRole('button', { name: /其他状态/ })).toHaveAttribute('aria-pressed', 'false');
  });

  it('honors an HTTP-date before rechecking a withdrawn OTHER filter and stays paged', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    vi.setSystemTime(new Date('2027-01-02T00:00:00Z'));
    const other = page(1) + '&status=OTHER';
    const retryAfter = new Date(Date.now() + 90_000).toUTCString();
    let probes = 0;
    const requests = open({
      [boot]: () => {
        probes++;
        if (probes === 1) return enabled;
        if (probes === 2) return { status: 503, headers: { 'Retry-After': retryAfter }, body: {} };
        return { body: { github_enabled: false, live_task_pages: true } };
      },
      [other]: { status: 400, body: { error: 'invalid_live_task_page' } },
    }, '/monitor?tab=tasks&status=OTHER');
    expect(await screen.findByRole('alert')).toHaveTextContent(/分页/);
    await waitForProbe(() => expect(probes).toBe(2));
    for (let elapsed = 0; elapsed < 90_000; elapsed += POLL_INTERVAL_MS) {
      expect(probes).toBe(2);
      await act(async () => { await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS); });
    }
    expect(await screen.findByText('task-1')).toBeVisible();
    expect(probes).toBe(3);
    expect(requests().at(-1)).toBe(page(1));
    expect(requests()).not.toContain(full);
  });

  it.each([429, 503])('does not enable unbounded reads if bootstrap fails with %i', async status => {
    let probes = 0;
    const requests = open({
      [boot]: () => ++probes === 1 ? enabled : { status, body: {} },
      [page(1)]: { body: sampleSnapshot() },
    });
    expect(await screen.findByRole('alert')).toHaveTextContent(/分页/);
    await waitFor(() => expect(probes).toBe(2));
    fireEvent.click(screen.getByRole('button', { name: '重试读取快照' }));
    await waitFor(() => expect(requests()).toEqual([page(1), page(1)]));
    expect(probes).toBe(2);
  });

  it.each([
    ['temporary outage', { status: 503, body: {} }, 60],
    ['rate limit', { status: 429, headers: { 'Retry-After': '90' }, body: {} }, 90],
    ['mixed deployment', enabled, 60],
  ] as const)('rechecks a persistent mismatch after a %s without probing on every poll', async (_, second, seconds) => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    let probes = 0;
    const old = { body: sampleSnapshot() };
    const requests = open({
      [boot]: () => {
        probes++;
        if (probes === 1) return enabled;
        return probes === 2 ? second : { body: { github_enabled: false } };
      },
      [page(1)]: old,
      [full]: old,
    });
    expect(await screen.findByRole('alert')).toHaveTextContent(/分页/);
    await waitForProbe(() => expect(probes).toBe(2));
    for (let elapsed = 0; elapsed < seconds * 1000; elapsed += POLL_INTERVAL_MS) {
      expect(probes).toBe(2);
      expect(requests()).not.toContain(full);
      await act(async () => { await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS); });
    }
    expect(probes).toBe(3);
    expect(await screen.findByText('L-a')).toBeVisible();
    expect(requests().filter(path => path === full)).toHaveLength(1);
  });

  it('requests one page at a time and keeps global and scoped counts distinct', async () => {
    const merged = page(1) + '&status=MERGED';
    const requests = open({ [merged]: reply(1, rows, 'MERGED') });
    expect(await screen.findByText('task-50')).toBeVisible();
    expect(screen.queryByText('task-51')).toBeNull();
    expect(screen.getByRole('tab', { name: /任务进度/ })).toHaveTextContent('998');
    expect(screen.getByRole('button', { name: /已合并/ })).toHaveTextContent('1');
    expect(requests()).toEqual([page(1)]);
    fireEvent.click(screen.getByRole('button', { name: '下一页' }));
    expect(await screen.findByText('task-51')).toBeVisible();
    expect(screen.queryByText('task-1')).toBeNull();
    expect(screen.queryByText(/secret-owner/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /已合并/ }));
    await waitFor(() => expect(requests()).toEqual([page(1), page(2), merged]));
    expect(await screen.findByText(/第 1 \/ 1 页/)).toBeVisible();
  });

  it('resets to the first page on topic changes and respects an empty scope', async () => {
    const scoped = page(1) + '&topic=erdos';
    const requests = open({ [scoped]: reply(1, []) }, '/monitor?tab=tasks&task_page=2');
    expect(await screen.findByText('task-51')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Erdős' }));
    expect(await screen.findByText('暂无任务')).toBeVisible();
    expect(requests()).toEqual([page(2), scoped]);
  });

  it('loads the full scope for cross-page search only on request', async () => {
    const requests = open({ [full]: { body: { ...sampleSnapshot(), tasks_summary: rows } } });
    fireEvent.click(await screen.findByRole('button', { name: /加载全部/ }));
    fireEvent.change(await screen.findByRole('searchbox'), { target: { value: 'task-51' } });
    expect(await screen.findByText('task-51')).toBeVisible();
    expect(requests()).toContain(full);
    fireEvent.click(screen.getByRole('button', { name: /返回分页/ }));
    expect(await screen.findByText('task-1')).toBeVisible();
  });

  it.each([reply(1), { status: 503, body: {} }])('never falls back to full reads after a wrong or failed page %#', async bad => {
    let probes = 0;
    const requests = open({ [page(2)]: bad, [boot]: () => { probes++; return enabled; } });
    fireEvent.click(await screen.findByRole('button', { name: '下一页' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/分页/);
    expect(screen.queryByText('task-1')).toBeNull();
    expect(requests()).toEqual([page(1), page(2)]);
    expect(probes).toBe(1);
  });

  it('recovers when the requested last page disappears', async () => {
    const fewer = rows.slice(0, 50);
    const requests = open({ [page(2)]: reply(2, fewer), [page(1)]: reply(1, fewer) }, '/monitor?tab=tasks&task_page=2');
    expect(await screen.findByText('task-1')).toBeVisible();
    expect(requests()).toEqual([page(2), page(1)]);
  });

  it.each([false, true])('retains legacy snapshots for older Hosts and signed-in users (connected=%s)', async connected => {
    const path = connected ? '/api/cluster/live?omit=leaderboards' : full;
    const requests = open({
      '/api/web/bootstrap': { body: connected
        ? { github_enabled: true, github_bound: true, github_username: 'user', live_task_pages: true }
        : { github_enabled: false } },
      '/api/health': { body: { ok: true, role: 'prover', roles: ['prover'], member_id: 'bob' } },
      [path]: { body: sampleSnapshot() },
    });
    expect(await screen.findByText('L-a')).toBeVisible();
    expect(requests()).toEqual([path]);
  });
});
