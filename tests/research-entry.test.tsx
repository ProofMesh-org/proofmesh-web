import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConfirmProvider } from '../src/components/ui';
import { SessionProvider } from '../src/core/session';
import { MemberProjects } from '../src/features/research/MemberProjects';
import { parseProjectMembers, validProjectResourceId } from '../src/features/research/projectAccess';
import { mockHost, type Route as HostRoute } from './helpers';

const api = '/api/v4/projects';
const sample = { project_id: 'lab', title: '公开实验室', owner_id: 'Lin', visibility: 'public' };
const planner = { ok: true, role: 'planner', roles: ['planner'], member_id: 'Ada' };
const queued = {
  project_id: 'lab', work_id: 'probe', delivery_id: 'result', version: 2, bench_id: 'lean4',
  kind: 'report', author_id: 'Lin', manifest_version: '1', verification_status: 'unverified',
  is_current: true, review_status: 'pending', evidence_level: 'numerical', content_sha256: 'a'.repeat(64),
};
const work = {
  project_id: 'lab', work_id: 'probe', title: '实验记录', bench_id: 'lean4', kind: 'probe',
  manifest_version: '1', status: 'SUBMITTED', enabled: true, work_version: 2, lease_epoch: 1,
  source_delivery_id: null, source_version: null, source: null,
  claimable: false, delivery_id: 'result', verification_status: 'unverified',
};
const empty = { body: { items: [], next_after: null } };
const pending = api + '/lab/deliveries?pending=true&limit=4';

function show(path: string, routes: Record<string, HostRoute> = {}) {
  const host = mockHost({
    '/api/health': { body: planner },
    [api]: { body: { items: [sample], next_after: null } },
    [api + '/lab']: { body: { ...sample, benches: [] } },
    [api + '/lab/work']: { body: { items: [work], next_after: null } },
    [api + '/lab/work?claimable=true&limit=4']: empty,
    [api + '/lab/deliveries']: { body: { items: [queued], next_after: null } },
    [api + '/lab/work/probe']: { body: { ...work, events: [] } },
    [api + '/lab/deliveries/result']: { body: {
      ...queued, content: '独立复核原文', lease_epoch: 1, request_id: 'r1', input_fingerprint: 'f',
      config_sha256: 'b'.repeat(64), reviewer_id: null, review_note: null,
    } },
    [pending]: { body: { items: [queued], next_after: null } },
    ...routes,
  });
  render(
    <MemoryRouter initialEntries={[path]}>
      <SessionProvider>
        <ConfirmProvider>
          <Routes>
            <Route path="/projects" element={<MemberProjects />} />
            <Route path="/projects/:projectId" element={<MemberProjects />} />
            <Route path="/projects/:projectId/work/:workId" element={<MemberProjects />} />
            <Route path="/projects/:projectId/deliveries/:deliveryId" element={<MemberProjects />} />
          </Routes>
        </ConfirmProvider>
      </SessionProvider>
    </MemoryRouter>,
  );
  return host.calls;
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  window.__PROOFMESH_CONFIG__ = {
    bootstrap: { github_enabled: true, github_bound: true, github_username: 'Ada', installer_origin: null },
  };
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  delete window.__PROOFMESH_CONFIG__;
});

const change = (element: HTMLElement, value: string) => fireEvent.change(element, { target: { value } });

async function newProject() {
  fireEvent.click(await screen.findByRole('button', { name: '新建项目' }));
  const form = within(screen.getByRole('dialog', { name: '新建项目' }));
  change(form.getByLabelText('项目 ID'), 'z:lab');
  change(form.getByLabelText('项目名称'), '私有研究');
  return {
    form,
    members: form.getByLabelText(/初始协作成员 ID/),
    create: form.getByRole('button', { name: '创建项目' }),
  };
}

describe('project creation and collaboration', () => {
  it('uses the distinct Host ID grammars and counts unique members other than the owner', () => {
    const ids = Array.from({ length: 128 }, (_, i) => 'M' + i);
    expect(parseProjectMembers('Ada ' + ids.join(',') + '；M0', 'Ada')).toEqual({ members: ids, error: null });
    expect(parseProjectMembers('Ada，Lin lin Lin\nA.B-c_4', 'Ada').members).toEqual(['Lin', 'lin', 'A.B-c_4']);
    for (const bad of ['-foo', 'X:Y', 'A'.repeat(33), '林']) {
      expect(parseProjectMembers(bad, null).error).toBeTruthy();
    }
    expect(validProjectResourceId('a:b')).toBe(true);
    for (const bad of ['a..b', 'A'.repeat(129), '../private', 'bad/path']) expect(validProjectResourceId(bad)).toBe(false);
  });

  it('preserves invalid inputs, handles cancellation and focuses the first invalid field', async () => {
    const calls = show('/projects');
    const { form, members, create } = await newProject();
    expect(form.getByText(/缺少独立复核人/)).toBeVisible();
    change(members, 'Ada Ada');
    expect(form.getByText(/缺少独立复核人/)).toBeVisible();
    change(members, 'Lin:foo');
    fireEvent.click(create);
    expect(members).toHaveFocus();
    expect(members).toHaveAttribute('aria-invalid', 'true');
    expect(form.getByText(/成员 ID 格式无效/)).toBeVisible();
    const tooMany = Array.from({ length: 129 }, (_, i) => 'M' + i).join(' ');
    change(members, tooMany);
    fireEvent.click(create);
    expect(form.getByText(/最多可添加 128/)).toBeVisible();
    fireEvent.keyDown(members, { key: 'Escape' });
    fireEvent.click(screen.getByRole('button', { name: '继续填写' }));
    expect(members).toHaveValue(tooMany);
    expect(form.getByLabelText('项目名称')).toHaveValue('私有研究');
    expect(calls.some((call) => call.method !== 'GET')).toBe(false);
  });

  it('creates once, deduplicates the roster and links directly to a private project even if catalogue refresh fails', async () => {
    let created = false;
    const result = { project_id: 'z:lab', owner_id: 'Ada', visibility: 'private' };
    const calls = show('/projects', {
      [api]: () => created ? { status: 503, body: { error: 'unavailable' } }
        : { body: { items: [sample], next_after: 'lab' } },
      ['POST ' + api]: () => { created = true; return { body: result }; },
      [api + '/z%3Alab']: { body: { ...result, title: '私有研究', benches: [] } },
    });
    await screen.findByText('公开实验室');
    const { members, create } = await newProject();
    change(members, 'Lin, Ada，Lin；Bo');
    fireEvent.click(create);
    fireEvent.click(create);
    const enter = await screen.findByRole('link', { name: '进入项目' });
    expect(enter).toHaveAttribute('href', '/projects/z%3Alab');
    expect(await screen.findByText('项目服务暂不可用')).toBeVisible();
    expect(enter).toBeVisible();
    expect(calls.filter((call) => call.method === 'POST').map((call) => call.body)).toEqual([{
      project_id: 'z:lab', title: '私有研究', visibility: 'private', members: ['Lin', 'Bo'],
    }]);
    fireEvent.click(enter);
    expect(await screen.findByRole('heading', { name: '私有研究' })).toBeVisible();
    expect(calls.some((call) => call.path.includes('after=') || call.path.includes('roster'))).toBe(false);
  });

  it('refuses a success receipt belonging to a different owner', async () => {
    show('/projects', { ['POST ' + api]: { body: { project_id: 'z:lab', owner_id: 'Other', visibility: 'private' } } });
    const { form, create } = await newProject();
    fireEvent.click(create);
    expect(await form.findByRole('alert')).toHaveTextContent('创建回执');
    expect(form.getByLabelText('项目 ID')).toHaveValue('z:lab');
    expect(screen.queryByRole('link', { name: '进入项目' })).toBeNull();
  });

  it('offers a read-only way to check an uncertain creation without retrying or dropping input', async () => {
    const calls = show('/projects', { ['POST ' + api]: { status: 503, body: { error: 'site_unavailable' } } });
    const { form, members, create } = await newProject();
    change(members, 'Lin');
    fireEvent.click(create);
    const lookup = await form.findByRole('link', { name: /核对项目 z:lab/ });
    expect(lookup).toHaveAttribute('href', '/projects/z%3Alab');
    expect(lookup).toHaveAttribute('target', '_blank');
    expect(members).toHaveValue('Lin');
    expect(calls.filter((call) => call.method === 'POST')).toHaveLength(1);
  });

  it.each([
    { member_id: 'Ada', allowed: true },
    { member_id: null, allowed: false },
  ])('requires a named actor even for a creation override (member $member_id)', async ({ member_id, allowed }) => {
    show('/projects', {
      '/api/health': { body: { ...planner, roles: ['admin'], member_id, planner_can_create_tasks: false } },
    });
    await screen.findByText('公开实验室');
    expect(Boolean(screen.queryByRole('button', { name: '新建项目' }))).toBe(allowed);
  });

  it('keeps a non-author planner eligible for review when creation is disabled', async () => {
    const calls = show('/projects', {
      '/api/health': { body: { ...planner, planner_can_create_tasks: false } },
    });
    const project = await screen.findByRole('link', { name: '公开实验室' });
    expect(screen.getByText(/已关闭规划者新建项目/)).toBeVisible();
    expect(screen.queryByRole('button', { name: '新建项目' })).toBeNull();
    fireEvent.click(project);
    expect(await screen.findByText(/尚不能确认你是否为项目成员/)).toBeVisible();
    const queue = within(await screen.findByRole('region', { name: '待复核交付' }));
    fireEvent.click(await queue.findByRole('link', { name: 'probe · 版本 2' }));
    expect(await screen.findByLabelText('复核说明')).toBeVisible();
    expect(calls.every((call) => call.method === 'GET')).toBe(true);
  });

  it.each([
    { id: 'Lin', role: 'planner', reason: '需他人复核' },
    { id: 'Other', role: 'prover', reason: '仅查看' },
  ])('explains read-only review for $id', async ({ id, role, reason }) => {
    const calls = show('/projects/lab', {
      '/api/health': { body: { ...planner, member_id: id, role, roles: [role] } },
    });
    const queue = within(await screen.findByRole('region', { name: '待复核交付' }));
    expect(await queue.findByText(new RegExp(reason))).toBeVisible();
    fireEvent.click(queue.getByRole('link', { name: 'probe · 版本 2' }));
    await screen.findByText('独立复核原文');
    expect(screen.queryByLabelText('复核说明')).toBeNull();
    expect(calls.every((call) => call.method === 'GET')).toBe(true);
  });
});

describe('project and resource discovery', () => {
  it('keeps page filtering local, blocks malformed IDs and opens the exact encoded ID without scanning pages', async () => {
    const calls = show('/projects', {
      [api]: { body: { items: [sample], next_after: 'lab' } },
      [api + '/third%3Alab']: { status: 404, body: { error: 'hidden_internal_name' } },
    });
    await screen.findByText('公开实验室');
    const input = screen.getByRole('searchbox', { name: /项目/ });
    change(input, '../private');
    const direct = screen.getByRole('button', { name: '按项目 ID 直达' });
    expect(direct).toBeDisabled();
    expect(screen.getByText(/本页没有匹配的项目/)).toBeVisible();
    change(input, 'third:lab');
    fireEvent.click(direct);
    expect(await screen.findByText('项目不存在或无权查看')).toBeVisible();
    expect(screen.queryByText('hidden_internal_name')).toBeNull();
    expect(calls.filter((call) => call.path.startsWith(api)).map((call) => call.path)).toEqual([api, api + '/third%3Alab']);
  });

  it('keeps the previous-page route available after a page failure', async () => {
    show('/projects', {
      [api]: { body: { items: [sample], next_after: 'lab' } },
      [api + '?after=lab']: { status: 503, body: { error: 'outage' } },
    });
    fireEvent.click(await screen.findByRole('button', { name: '下一页' }));
    await screen.findByText('项目服务暂不可用');
    fireEvent.click(screen.getByRole('button', { name: '上一页' }));
    expect(await screen.findByRole('link', { name: '公开实验室' })).toBeVisible();
  });

  it('restores catalogue and work-list filters through a second detail hop', async () => {
    show('/projects');
    const project = await screen.findByRole('link', { name: '公开实验室' });
    change(screen.getByRole('searchbox', { name: /项目/ }), '公开');
    fireEvent.click(project);
    const works = within(await screen.findByRole('region', { name: '工单列表' }));
    const row = await works.findByRole('link', { name: '实验记录' });
    change(works.getByRole('searchbox'), '记录');
    fireEvent.click(row);
    fireEvent.click(await screen.findByRole('link', { name: 'result' }));
    await screen.findByText('独立复核原文');
    fireEvent.click(screen.getByRole('link', { name: '返回项目' }));
    expect(await screen.findByRole('searchbox', { name: /工单/ })).toHaveValue('记录');
    await waitFor(() => expect(screen.getByRole('link', { name: '实验记录' })).toHaveFocus());
    fireEvent.click(screen.getByRole('link', { name: '全部项目' }));
    expect(await screen.findByRole('searchbox', { name: /项目/ })).toHaveValue('公开');
    expect(await screen.findByRole('link', { name: '公开实验室' })).toHaveFocus();
  });

  it('remembers independent page cursors and the originating queue for a multi-hop return', async () => {
    const entries = Array.from({ length: 45 }, (_, i) => ({
      ...sample, project_id: 'p' + String(i + 1).padStart(2, '0'), title: '公开项目 ' + (i + 1),
    }));
    const calls = show('/projects', {
      [api]: { body: { items: entries.slice(0, 20), next_after: 'p20' } },
      [api + '?after=p20']: { body: { items: entries.slice(20, 40), next_after: 'p40' } },
      [api + '?after=p40']: { body: { items: [...entries.slice(40, 44), sample], next_after: null } },
      [pending]: { body: { items: [{ ...queued, delivery_id: 'before' }], next_after: 'before' } },
      [pending + '&after=before']: { body: { items: [queued], next_after: null } },
      [api + '/lab/work']: { body: { items: [{ ...work, work_id: 'old' }], next_after: 'old' } },
      [api + '/lab/work?after=old']: { body: { items: [work], next_after: null } },
    });
    fireEvent.click(await screen.findByRole('button', { name: '下一页' }));
    await screen.findByText('公开项目 21');
    fireEvent.click(screen.getByRole('button', { name: '下一页' }));
    fireEvent.click(await screen.findByRole('link', { name: '公开实验室' }));
    const works = within(await screen.findByRole('region', { name: '工单列表' }));
    const queue = within(screen.getByRole('region', { name: '待复核交付' }));
    fireEvent.click(await works.findByRole('button', { name: '下一页' }));
    fireEvent.click(await queue.findByRole('button', { name: '下一页' }));
    await queue.findByText('result');
    fireEvent.click(queue.getByRole('link', { name: 'probe · 版本 2' }));
    const delivery = within(await screen.findByLabelText('交付详情'));
    fireEvent.click(delivery.getByRole('link', { name: 'probe' }));
    await screen.findByLabelText('工单详情');
    const back = screen.getByRole('link', { name: '返回项目' });
    expect(back).toHaveAccessibleDescription('待复核交付 · 第 2 页');
    fireEvent.click(back);
    const returned = within(await screen.findByRole('region', { name: '待复核交付' }));
    expect(await returned.findByRole('link', { name: 'probe · 版本 2' })).toHaveFocus();
    expect(calls.filter(({ path }) => path === api + '/lab/work?after=old')).toHaveLength(2);
    fireEvent.click(screen.getByRole('link', { name: '全部项目' }));
    expect(await screen.findByRole('link', { name: '公开实验室' })).toHaveFocus();
    expect(screen.getByText('第 3 页')).toBeVisible();
    expect(calls.every(({ method }) => method === 'GET')).toBe(true);
  });
});
