import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes, Link } from 'react-router-dom';
import { SessionProvider, useSession } from '../src/core/session';
import { MemberProjects } from '../src/features/research/MemberProjects';
import { mockHost } from './helpers';

const base = '/api/v4/projects/alpha';
const jobs = base + '/work?claimable=true&limit=4';
const inbox = base + '/deliveries?pending=true&limit=4';
const health = { ok: true, role: 'prover', roles: ['prover'], member_id: 'Ada' };
const project = { project_id: 'alpha', title: '成员项目', owner_id: 'Plan', visibility: 'public', benches: [] };
// Fields follow the standalone PG16 Host responses for both filtered collections.
const work = {
  project_id: 'alpha', work_id: 'probe-00', bench_id: 'parity-725', manifest_version: '0.1.0',
  kind: 'hypothesis_probe', status: 'OPEN', enabled: true, claimable: true, title: '复查样本',
  work_version: 2, lease_epoch: 0, source_delivery_id: null, source_version: null,
  delivery_id: null, verification_status: 'unverified',
};
const delivery = {
  project_id: 'alpha', delivery_id: 'd-01', work_id: 'probe-08', bench_id: 'parity-725',
  manifest_version: '0.1.0', kind: 'probe_report', author_id: 'Author', version: 1,
  content_sha256: 'a'.repeat(64), evidence_level: 'numerical', is_current: true,
  review_status: 'pending', verification_status: 'unverified',
};
const empty = { items: [], next_after: null };
const defaults = {
  '/api/health': { body: health },
  [base]: { body: project },
  [base + '/work']: { body: empty },
  [base + '/deliveries']: { body: empty },
  [jobs]: { body: { items: [work], next_after: null } },
  [inbox]: { body: { items: [delivery], next_after: null } },
};

function SwitchMember() {
  const session = useSession();
  return <button onClick={() => session.setToken('test-member-two')}>切换成员</button>;
}

function show() {
  return render(
    <MemoryRouter initialEntries={['/projects/alpha']}>
      <SessionProvider>
        <SwitchMember />
        <Link to="/projects/beta">切换项目</Link>
        <Routes>
          <Route path="/projects/:projectId" element={<MemberProjects />} />
        </Routes>
      </SessionProvider>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  window.__PROOFMESH_CONFIG__ = {
    bootstrap: { github_enabled: true, github_username: 'Ada', github_bound: true, installer_origin: null },
  };
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete window.__PROOFMESH_CONFIG__;
});

it('pages each read independently and only reads summaries until the member refreshes', async () => {
  const { calls } = mockHost({
    ...defaults,
    [jobs]: { body: { items: [work], next_after: 'probe-00' } },
    [jobs + '&after=probe-00']: { body: { items: [{ ...work, work_id: 'probe-01', title: '第二项工作' }], next_after: null } },
    [inbox]: { body: { items: [delivery], next_after: 'd-01' } },
    [inbox + '&after=d-01']: { body: empty },
  });
  show();
  const available = within(await screen.findByRole('region', { name: '可认领工作' }));
  const pending = within(screen.getByRole('region', { name: '待复核交付' }));
  expect(await available.findByText('复查样本')).toBeVisible();
  expect(available.getByText(/租约轮次 0/)).toHaveTextContent('版本 2');
  expect(await pending.findByText('d-01')).toBeVisible();
  expect(pending.getByText(/未获可信确认/)).toBeVisible();
  expect(pending.getByRole('button', { name: '复制交付 ID d-01' })).toBeEnabled();
  fireEvent.click(available.getByRole('button', { name: '下一页' }));
  expect(await available.findByText('第二项工作')).toBeVisible();
  expect(pending.getByText('d-01')).toBeVisible();
  expect(calls.filter((c) => c.path === inbox)).toHaveLength(1);
  fireEvent.click(pending.getByRole('button', { name: '下一页' }));
  await pending.findByText('本页已无交付');
  expect(available.getByText('第二项工作')).toBeVisible();
  fireEvent.click(pending.getByRole('button', { name: '上一页' }));
  await pending.findByText('d-01');
  fireEvent.click(available.getByRole('button', { name: '刷新并返回首页' }));
  await available.findByText('复查样本');
  expect(calls.filter(({ path }) => path.startsWith(base)).every(({ method, path }) =>
    method === 'GET' && [base, base + '/work', base + '/deliveries', jobs, inbox, jobs + '&after=probe-00', inbox + '&after=d-01'].includes(path),
  )).toBe(true);
});

it.each([
  { verification_status: 'verified', label: '可信验证通过' },
  { verification_status: 'unverified', label: '未获可信确认' },
  { verification_status: 'pending', label: 'pending' },
  { verification_status: 'exhausted', label: 'exhausted' },
  { verification_status: 'infra_fault', label: 'infra_fault' },
])('labels delivery verification status $verification_status without conflating review', async ({ verification_status, label }) => {
  mockHost({ ...defaults, [inbox]: { body: { items: [{ ...delivery, verification_status }], next_after: null } } });
  show();
  const queue = within(await screen.findByRole('region', { name: '待复核交付' }));
  expect(await queue.findByText(/验证状态：/)).toHaveTextContent(`验证状态：${label}`);
  expect(queue.getByText(/复核状态：待复核/)).toBeVisible();
});

it('retries one failed collection without hiding or reloading its sibling', async () => {
  let reads = 0;
  const { calls } = mockHost({
    ...defaults,
    [jobs]: () => (++reads === 1 ? { status: 404, body: { error: 'project_resource_not_found' } } : { body: empty }),
  });
  show();
  await screen.findByRole('alert');
  expect(screen.getByText('d-01')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: '重试' }));
  expect(await screen.findByText('暂无可认领工作')).toBeVisible();
  expect(calls.filter((c) => c.path === inbox)).toHaveLength(1);
});

it.each([
  { items: [work], next_after: 'wrong-cursor' },
  { items: [{ ...work, project_id: 'beta' }], next_after: null },
  { items: [{ ...work, claimable: false }], next_after: null },
  { items: [{ ...work, lease_epoch: '1' }], next_after: null },
])('does not treat an inconsistent page as an empty or claimable list', async (body) => {
  mockHost({ ...defaults, [jobs]: { body }, [inbox]: { body: empty } });
  show();
  expect(await screen.findByRole('alert')).toHaveTextContent('响应格式');
  expect(screen.queryByText('复查样本')).toBeNull();
  expect(screen.queryByText('暂无可认领工作')).toBeNull();
  expect(screen.getByText('暂无待复核交付')).toBeVisible();
});

it.each([{ is_current: false }, { review_status: 'accepted' }, { project_id: 'beta' }])(
  'rejects deliveries outside the pending filter',
  async (invalid) => {
    mockHost({ ...defaults, [inbox]: { body: { items: [{ ...delivery, ...invalid }], next_after: null } } });
    show();
    expect(await screen.findByRole('alert')).toHaveTextContent('响应格式');
    expect(screen.queryByText('d-01')).toBeNull();
    expect(screen.getByText('复查样本')).toBeVisible();
  },
);

it('discards a late response and resets both pagers when moving to another project', async () => {
  const route = base.replace('alpha', 'beta');
  const { fetchMock, calls } = mockHost({
    ...defaults,
    [route]: { body: { ...project, project_id: 'beta', title: '另一个项目' } },
    [route + '/work']: { body: empty },
    [route + '/deliveries']: { body: empty },
    [jobs.replace('alpha', 'beta')]: { body: empty },
    [inbox.replace('alpha', 'beta')]: { body: empty },
  });
  const normal = fetchMock.getMockImplementation()!;
  let release!: (response: Response) => void;
  const waiting = new Promise<Response>((resolve) => { release = resolve; });
  fetchMock.mockImplementation((url, init) => String(url).includes(inbox) ? waiting : normal(url, init));
  show();
  await screen.findByText('复查样本');
  fireEvent.click(screen.getByText('切换项目'));
  await screen.findByText('另一个项目');
  await screen.findByText('暂无待复核交付');
  await act(async () => { release(Response.json({ items: [delivery], next_after: null })); });
  expect(screen.queryByText('复查样本')).toBeNull();
  expect(screen.queryByText('d-01')).toBeNull();
  expect(calls.some(({ path }) => path.startsWith(route + '/work?claimable=true'))).toBe(true);
});

it('clears both lists and the previous cursor on a member switch in the same project', async () => {
  const other = (init?: RequestInit) =>
    new Headers(init?.headers).get('Authorization') === 'Bearer test-member-two';
  const { calls } = mockHost({
    ...defaults,
    '/api/health': (init) => ({ body: other(init) ? { ...health, member_id: 'Bob' } : health }),
    [jobs]: (init) => ({ body: other(init) ? empty : { items: [work], next_after: 'probe-00' } }),
    [jobs + '&after=probe-00']: { body: { items: [{ ...work, work_id: 'probe-01', title: '旧成员工作' }], next_after: null } },
    [inbox]: (init) => ({ body: other(init) ? empty : defaults[inbox].body }),
  });
  show();
  await screen.findByText('d-01');
  fireEvent.click(screen.getByRole('button', { name: '下一页' }));
  await screen.findByText('旧成员工作');
  fireEvent.click(screen.getByRole('button', { name: '切换成员' }));
  await screen.findByText('暂无可认领工作');
  await screen.findByText('暂无待复核交付');
  expect(screen.queryByText('旧成员工作')).toBeNull();
  expect(screen.queryByText('d-01')).toBeNull();
  expect(calls.filter((c) => c.path === jobs + '&after=probe-00')).toHaveLength(1);
});

it('shows the pinned delivery version of a follow-up without fetching its content', async () => {
  const linked = { ...work, source_delivery_id: 'accepted-01', source_version: 3, kind: 'theorem_node', bench_id: 'lean4-proof' };
  const { calls } = mockHost({ ...defaults, [jobs]: { body: { items: [linked], next_after: null } } });
  show();
  expect((await screen.findByText('accepted-01')).parentElement).toHaveTextContent('版本 3');
  expect(calls.some(({ path }) => path.includes('/deliveries/'))).toBe(false);
});

it('revalidates the current page when returning to a visible tab', async () => {
  const second = jobs + '&after=probe-00';
  const { calls, fetchMock } = mockHost({
    ...defaults,
    [jobs]: { body: { items: [work], next_after: 'probe-00' } },
    [second]: { body: { items: [{ ...work, work_id: 'probe-01', title: '再次查看' }], next_after: null } },
  });
  show();
  fireEvent.click(await screen.findByRole('button', { name: '下一页' }));
  await screen.findByText('再次查看');
  const normal = fetchMock.getMockImplementation()!;
  let finish!: (response: Response) => void;
  const delayed = new Promise<Response>((resolve) => { finish = resolve; });
  fetchMock.mockImplementation((url, init) => String(url).endsWith(base) ? delayed : normal(url, init));
  await act(async () => {
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await act(async () => { finish(Response.json(project)); });
  expect(await screen.findByText('再次查看')).toBeVisible();
  expect(calls.filter(({ path }) => path === second)).toHaveLength(2);
});
