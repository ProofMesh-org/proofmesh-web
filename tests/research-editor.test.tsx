import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import App from '../src/App';
import { hasUnsavedDrafts } from '../src/core/chunkRecovery';
import { mockHost, type Route } from './helpers';

const base = '/api/v4/projects/lab';
const work = {
  project_id: 'lab', work_id: 'w1', work_version: 3, bench_id: 'parity-725', manifest_version: '0.1.0',
  enabled: true, kind: 'hypothesis_probe', title: '核对数据', spec: {}, verification_status: 'unverified',
  lease_epoch: 7, status: 'LEASED', holder_id: 'lin', expires_at: 2_000_000_000, delivery_id: null,
  sources: [{ delivery_id: 'd1', version: 2 }, { delivery_id: 'd2', version: 2 }], events: [],
};
const delivery = {
  project_id: 'lab', work_id: 'w1', bench_id: work.bench_id, manifest_version: work.manifest_version,
  verification_status: 'unverified', delivery_id: 'd1', version: 2, author_id: 'bob', request_id: 'old',
  lease_epoch: 2, kind: 'probe_report', input_fingerprint: 'x', config_sha256: 'b'.repeat(64),
  content: '实验报告', content_sha256: 'a'.repeat(64), evidence_level: 'numerical',
  review_status: 'pending', reviewer_id: null, review_note: null,
};
const project = { project_id: 'lab', title: '研究室', owner_id: 'lin', visibility: 'public', benches: [] };
const planner = { ok: true, role: 'planner', roles: ['planner'], member_id: 'lin', planner_can_create_tasks: false };
const report = JSON.stringify({ private: 'unpublished-work', config_sha256: 'a'.repeat(64) });

function open(path: string, overrides: Record<string, Route> = {}) {
  window.__PROOFMESH_CONFIG__ = {
    bootstrap: { github_enabled: true, github_bound: true, github_username: 'lin', installer_origin: null },
  };
  const host = mockHost({
    '/api/health': { body: planner },
    '/api/site-notices': { body: { notices: [] } },
    '/api/v4/projects': { body: { items: [project], next_after: null } },
    [base]: { body: project },
    [base + '/work/w1']: { body: work },
    [base + '/deliveries/d1']: { body: delivery },
    [base + '/deliveries/d2']: { body: { ...delivery, delivery_id: 'd2' } },
    ...overrides,
  });
  window.history.pushState({}, '', '/projects/' + path);
  render(<App />);
  return host;
}

afterEach(() => {
  cleanup();
  delete window.__PROOFMESH_CONFIG__;
  localStorage.clear();
  sessionStorage.clear();
});

const change = (field: HTMLElement, value: string) => fireEvent.change(field, { target: { value } });
const refresh = () => fireEvent(document, new Event('visibilitychange'));
const keep = async () => fireEvent.click(await screen.findByRole('button', { name: '保留草稿并继续' }));
const check = () => screen.getByRole('checkbox', { name: /我已查看上方报告原文/ });

describe('research editor lifecycle', () => {
  it('guards source links, reload, history back and project exit without persisting private text', async () => {
    const { calls } = open('lab/work/w1');
    change(await screen.findByLabelText(/报告正文/), report);
    change(screen.getByLabelText(/幂等请求 ID/), 'req-55');
    expect(hasUnsavedDrafts()).toBe(true);
    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    fireEvent.click(screen.getByRole('link', { name: 'd1' }));
    expect(await screen.findByRole('link', { name: /另开标签页/ })).toHaveAttribute('target', '_blank');
    fireEvent.click(screen.getByRole('button', { name: '留在这里' }));
    expect(screen.getByLabelText(/报告正文/)).toHaveValue(report);
    fireEvent.click(screen.getByRole('link', { name: 'd1' }));
    await keep();
    change(await screen.findByLabelText('复核说明'), 'private-review');
    fireEvent.click(check());
    await act(async () => window.history.back());
    await keep();
    expect(await screen.findByLabelText(/报告正文/)).toHaveValue(report);
    expect(screen.getByLabelText(/幂等请求 ID/)).toHaveValue('req-55');
    fireEvent.click(screen.getByRole('link', { name: 'd2' }));
    await keep();
    expect(await screen.findByLabelText('复核说明')).toHaveValue('');
    expect(check()).not.toBeChecked();
    fireEvent.click(screen.getByRole('link', { name: /返回草稿 · d1/ }));
    await waitFor(() => expect(screen.getByLabelText('复核说明')).toHaveValue('private-review'));
    expect(check()).not.toBeChecked();
    expect(JSON.stringify([localStorage, sessionStorage, history.state, location.href])).not.toMatch(/private-review|unpublished-work|req-55/);
    fireEvent.click(screen.getByRole('link', { name: '全部项目' }));
    expect(await screen.findByRole('dialog')).toBeVisible();
    expect(screen.queryByRole('button', { name: '保留草稿并继续' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '丢弃并离开' }));
    await waitFor(() => expect(location.pathname).toBe('/projects'));
    await waitFor(() => expect(hasUnsavedDrafts()).toBe(false));
    expect(calls.every(({ method }) => method === 'GET')).toBe(true);
  });

  it.each(['project', 'work'])('retains input during transient %s read failure and isolates a changed lease', async (scope) => {
    let failed = false;
    let epoch = 7;
    const outage = { status: 503, body: { error: 'unavailable' } };
    open('lab/work/w1', {
      [base]: () => failed && scope === 'project' ? outage : { body: project },
      [base + '/work/w1']: () => failed && scope === 'work' ? outage : { body: { ...work, lease_epoch: epoch } },
    });
    change(await screen.findByLabelText(/报告正文/), report);
    failed = true;
    refresh();
    await screen.findByText(/刷新失败/);
    expect(screen.getByText('提交交付')).toBeDisabled();
    expect(screen.getByLabelText(/报告正文/)).toHaveValue(report);
    failed = false;
    fireEvent.click(screen.getByRole('button', { name: '重新读取' }));
    await waitFor(() => expect(screen.getByText('提交交付')).toBeEnabled());
    expect(screen.getByLabelText(/报告正文/)).toHaveValue(report);
    epoch++;
    refresh();
    await screen.findByText(/工单或租约已变化/);
    expect(screen.getByLabelText(/报告正文/)).toHaveValue('');
    expect(screen.getByLabelText(/幂等请求 ID/)).toHaveValue('w1-v3-e8-lin');
    expect(screen.getByText('提交交付')).toBeDisabled();
  });

  it('keeps a verified receipt and stops a second submission if the follow-up GET fails', async () => {
    let sent = false;
    const { calls } = open('lab/work/w1', {
      [base + '/work/w1']: () => sent ? { status: 503 } : { body: work },
      ['POST ' + base + '/work/w1/deliveries']: () => {
        sent = true;
        return { body: {
          project_id: 'lab', work_id: 'w1', work_version: 3, lease_epoch: 7, author_id: 'lin',
          request_id: 'w1-v3-e7-lin', delivery_id: 'result-22', version: 3, content_sha256: 'c'.repeat(64),
        } };
      },
    });
    change(await screen.findByLabelText(/报告正文/), report);
    fireEvent.click(screen.getByText('提交交付'));
    await screen.findByText(/工单刷新失败/);
    expect(screen.getByRole('link', { name: 'result-22' })).toBeVisible();
    expect(screen.queryByText('提交交付')).toBeNull();
    expect(hasUnsavedDrafts()).toBe(false);
    expect(calls.filter(({ method }) => method === 'POST')).toHaveLength(1);
  });

  it('clears approval on revision change and keeps independent review available when creation is off', async () => {
    let sha = 'a';
    const { calls } = open('lab/deliveries/d1', {
      [base + '/deliveries/d1']: () => ({ body: { ...delivery, content_sha256: sha.repeat(64) } }),
      ['POST ' + base + '/deliveries/d1/review']: {
        body: { delivery_id: 'd1', version: 2, reviewer_id: 'lin', review_status: 'accepted' },
      },
    });
    change(await screen.findByLabelText('复核说明'), 'old');
    fireEvent.click(check());
    sha = 'b';
    refresh();
    await screen.findByText(/查看旧复核说明/);
    expect(check()).not.toBeChecked();
    expect(screen.getByLabelText('复核说明')).toHaveValue('');
    expect(screen.getByText('通过')).toBeDisabled();
    change(screen.getByLabelText('复核说明'), 'new');
    fireEvent.click(check());
    fireEvent.click(screen.getByText('通过'));
    await screen.findByText(/复核已记录/);
    expect(calls.filter(({ method }) => method === 'POST').map(({ body }) => body))
      .toEqual([{ version: 2, decision: 'accepted', note: 'new' }]);
  });

  it.each([403, 404])('evicts a denied review after a %i even if the resource reappears', async (status) => {
    let denied = false;
    open('lab/deliveries/d1', {
      [base + '/deliveries/d1']: () => denied ? { status } : { body: delivery },
    });
    change(await screen.findByLabelText('复核说明'), 'private-review');
    fireEvent.click(check());
    denied = true;
    refresh();
    await screen.findByRole('button', { name: '重新读取' });
    expect(screen.queryByDisplayValue('private-review')).toBeNull();
    denied = false;
    fireEvent.click(screen.getByRole('button', { name: '重新读取' }));
    expect(await screen.findByLabelText('复核说明')).toHaveValue('');
    expect(check()).not.toBeChecked();
  });

  it('drops member drafts and prevents author and ordinary-member review', async () => {
    let health = planner;
    open('lab/deliveries/d1', { '/api/health': () => ({ body: health }) });
    change(await screen.findByLabelText('复核说明'), 'private-review');
    health = { ...planner, member_id: 'bob' };
    refresh();
    await screen.findByText(/当前交付由你提交/);
    expect(screen.queryByDisplayValue('private-review')).toBeNull();
    expect(screen.queryByText('通过')).toBeNull();
    health = { ...planner, role: 'prover', roles: ['prover'] };
    refresh();
    await screen.findByText(/你可查看报告和复核记录/);
    expect(screen.queryByText('通过')).toBeNull();
    health = planner;
    refresh();
    expect(await screen.findByLabelText('复核说明')).toHaveValue('');
  });

  it('shows one owner-only binding option when seeding is forbidden', async () => {
    const { calls } = open('parity-lab-1218', {
      '/api/v4/projects/parity-lab-1218': { body: { ...project, project_id: 'parity-lab-1218' } },
    });
    await screen.findByRole('button', { name: '仅绑定 parity-725 研究台' });
    expect(screen.queryByText('绑定 parity-725 v0.1.0')).toBeNull();
    expect(screen.queryByRole('checkbox', { name: /同步发布/ })).toBeNull();
    expect(calls.every(({ method }) => method === 'GET')).toBe(true);
  });

  it('applies a late receipt only to the submitted lease, leaving a new draft intact', async () => {
    let epoch = 7;
    const { fetchMock } = open('lab/work/w1', {
      [base + '/work/w1']: () => ({ body: { ...work, lease_epoch: epoch } }),
    });
    const normal = fetchMock.getMockImplementation()!;
    let finish!: (response: Response) => void;
    fetchMock.mockImplementation((input, init) => init?.method === 'POST'
      ? new Promise<Response>((resolve) => { finish = resolve; })
      : normal(input, init));
    change(await screen.findByLabelText(/报告正文/), report);
    fireEvent.click(screen.getByText('提交交付'));
    expect(screen.getByLabelText(/报告正文/)).toBeDisabled();
    epoch++;
    refresh();
    await screen.findByText(/工单或租约已变化/);
    change(screen.getByLabelText(/报告正文/), 'different lease');
    await act(async () => finish(Response.json({
      project_id: 'lab', work_id: 'w1', work_version: 3, lease_epoch: 7, author_id: 'lin',
      request_id: 'w1-v3-e7-lin', delivery_id: 'result-22', version: 3, content_sha256: 'c'.repeat(64),
    })));
    expect(screen.getByLabelText(/报告正文/)).toHaveValue('different lease');
    expect(hasUnsavedDrafts()).toBe(true);
    expect(screen.queryByRole('link', { name: 'result-22' })).toBeNull();
  });

  it('does not offer creation for a generic route 404', async () => {
    const { calls } = open('parity-lab-1218', {
      '/api/health': { body: { ...planner, planner_can_create_tasks: true } },
      '/api/v4/projects/parity-lab-1218': { status: 404, body: { error: 'unknown_route' } },
    });
    await screen.findByRole('heading', { name: '项目不存在或当前身份无权查看' });
    expect(screen.queryByRole('button', { name: /查看创建选项|启动 Parity/ })).toBeNull();
    expect(calls.every(({ method }) => method === 'GET')).toBe(true);
  });

  it('rechecks the starter after partial success and retries only the missing work', async () => {
    const id = 'parity-lab-1218';
    const path = '/api/v4/projects/' + id;
    const bench = { project_id: id, bench_id: 'parity-725', revision: 1, enabled: true, manifest_version: '0.1.0' };
    let bound = false;
    let attempts = 0;
    const { calls } = open(id, {
      '/api/health': { body: { ...planner, planner_can_create_tasks: true } },
      [path]: () => ({ body: { ...project, project_id: id, benches: bound ? [bench] : [] } }),
      ['PUT ' + path + '/benches/parity-725']: () => {
        bound = true;
        return { body: bench };
      },
      [path + '/work/probe-reflection-001']: { status: 404, body: { error: 'project_resource_not_found' } },
      ['POST ' + path + '/work']: () => ++attempts === 1 ? { status: 503, body: { error: 'offline' } }
        : { body: { work_id: 'probe-reflection-001', project_id: id } },
    });
    fireEvent.click(await screen.findByRole('checkbox', { name: /同步发布/ }));
    fireEvent.click(screen.getByRole('button', { name: '绑定并发布首单' }));
    await screen.findByText(/offline/);
    expect(screen.getByRole('button', { name: '仅重试发布首单' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '重新检查' }));
    await screen.findByRole('heading', { name: '首单尚未确认' });
    const retry = await screen.findByRole('button', { name: '仅重试发布首单' });
    await waitFor(() => expect(retry).toBeEnabled());
    expect(calls.some((c) => c.path === path + '/work/probe-reflection-001')).toBe(true);
    fireEvent.click(retry);
    await waitFor(() => expect(attempts).toBe(2));
    expect(calls.filter(({ method }) => method === 'PUT')).toHaveLength(1);
    expect(calls.filter(({ method }) => method === 'POST')).toHaveLength(2);
  });
});
