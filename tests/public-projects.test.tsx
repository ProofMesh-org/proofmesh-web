import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import App from '../src/App';
import { mockHost, type Route } from './helpers';

const publicProject = { project_id: 'sample', title: 'Synthetic', owner_id: 'Plan', visibility: 'public' };
const privateProject = { project_id: 'hidden', title: 'Hidden Lab', owner_id: 'lin', visibility: 'private' };
const bench = {
  bench_id: 'parity-725', manifest_version: '0.1.0', enabled: true, revision: 1,
  manifest: { schema_version: 1, bench_id: 'parity-725', version: '0.1.0', display_name: 'Parity 725' },
};
const workOpen = {
  project_id: 'sample', work_id: 'probe-01', title: '复查样本间距', kind: 'hypothesis_probe',
  bench_id: 'parity-725', manifest_version: '0.1.0', work_version: 1, lease_epoch: 0,
  enabled: true, status: 'OPEN', claimable: true, delivery_id: null,
  source_delivery_id: null, source_version: null, verification_status: 'unverified',
};
const workSubmitted = {
  ...workOpen, work_id: 'probe-02', title: '样本间距报告', status: 'SUBMITTED', claimable: false,
  lease_epoch: 1, delivery_id: 'delivery-01',
};
const delivery = {
  project_id: 'sample', delivery_id: 'delivery-01', work_id: 'probe-02', version: 1,
  bench_id: 'parity-725', manifest_version: '0.1.0', kind: 'probe_report', author_id: 'bob',
  review_status: 'pending', evidence_level: 'numerical', content_sha256: 'a'.repeat(64),
  is_current: true, verification_status: 'unverified',
};
const workDetail = {
  project_id: 'sample', work_id: 'probe-01', work_version: 1,
  bench_id: 'parity-725', manifest_version: '0.1.0', manifest: bench.manifest,
  enabled: true, kind: 'hypothesis_probe', title: '复查样本间距',
  spec: { hypothesis: '样本间距在小 N 下稳定', samples: [16, 32] },
  verification_status: 'unverified', lease_epoch: 0, status: 'OPEN',
  holder_id: null, expires_at: null, delivery_id: null, source: null,
  events: [
    { event_id: 1, event_kind: 'work.created', actor_id: 'Plan', work_version: 1, lease_epoch: 0, delivery_id: null, created_at: 1797000000 },
  ],
};
const deliveryDetail = {
  project_id: 'sample', work_id: 'probe-02', bench_id: 'parity-725', manifest_version: '0.1.0',
  verification_status: 'unverified', delivery_id: 'delivery-01', version: 1, author_id: 'bob',
  request_id: 'req-sample-1', lease_epoch: 1, kind: 'probe_report',
  input_fingerprint: 'sha256:' + 'b'.repeat(64), config_sha256: 'c'.repeat(64),
  content: '# 样本间距复查报告\n\n- 结果：数值探针通过片段校验。\n',
  content_sha256: 'a'.repeat(64), evidence_level: 'numerical',
  review_status: 'pending', reviewer_id: null, review_note: null,
};
const anonymousBootstrap = {
  github_enabled: true, github_username: null, github_bound: false, installer_origin: null,
};
const unboundBootstrap = {
  github_enabled: true, github_username: 'newbie', github_bound: false, installer_origin: null,
};
const boundBootstrap = (username: string) => ({
  github_enabled: true, github_username: username, github_bound: true, installer_origin: null,
});
const plannerHealth = { ok: true, role: 'planner', roles: ['planner'], member_id: 'lin' };
const proverHealth = { ok: true, role: 'prover', roles: ['prover'], member_id: 'bob' };

function projectsRoutes(overrides: Record<string, Route> = {}): Record<string, Route> {
  return {
    'GET /api/v4/projects': { body: { items: [publicProject], next_after: null } },
    'GET /api/v4/projects/sample': { body: { ...publicProject, benches: [bench] } },
    'GET /api/v4/projects/sample/work': { body: { items: [workOpen, workSubmitted], next_after: null } },
    'GET /api/v4/projects/sample/deliveries': { body: { items: [delivery], next_after: null } },
    ...overrides,
  };
}

function renderAt(path: string) {
  window.history.pushState({}, '', path);
  return render(<App />);
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  delete window.__PROOFMESH_CONFIG__;
});
afterEach(() => {
  cleanup();
  delete window.__PROOFMESH_CONFIG__;
  localStorage.clear();
  sessionStorage.clear();
});

describe('public read-only project browsing (#878)', () => {
  it('lets an anonymous visitor read /projects, the project detail and both collections', async () => {
    window.__PROOFMESH_CONFIG__ = { bootstrap: anonymousBootstrap };
    const { calls } = mockHost(projectsRoutes());

    renderAt('/projects');

    const link = await screen.findByRole('link', { name: 'Synthetic' });
    expect(link).toHaveAttribute('href', '/projects/sample');
    expect(screen.getByText('公开 · public')).toBeInTheDocument();
    const notice = screen.getByLabelText('公开只读说明');
    expect(within(notice).getByRole('heading', { name: '公开只读浏览' })).toBeInTheDocument();
    expect(within(notice).getByRole('link', { name: '使用 GitHub 登录' })).toHaveAttribute(
      'href',
      '/auth/github/start',
    );
    expect(screen.queryByRole('button', { name: '新建项目' })).not.toBeInTheDocument();
    expect(calls.some((call) => call.path === '/api/health')).toBe(false);
    expect(calls.some((call) => call.path === '/api/v4/projects')).toBe(true);

    fireEvent.click(link);

    expect(await screen.findByText(/parity-725 · 修订 1 · 0.1.0 · 已启用/)).toBeInTheDocument();
    const works = within(await screen.findByRole('region', { name: '工单列表' }));
    const openLink = await works.findByRole('link', { name: '复查样本间距' });
    expect(openLink).toHaveAttribute('href', '/projects/sample/work/probe-01');
    expect(works.getByText('开放')).toBeInTheDocument();
    expect(works.getByRole('link', { name: 'delivery-01' })).toHaveAttribute(
      'href',
      '/projects/sample/deliveries/delivery-01',
    );

    const deliveries = within(screen.getByRole('region', { name: '交付列表' }));
    const deliveryLink = await deliveries.findByRole('link', { name: 'probe-02 · 版本 1' });
    expect(deliveryLink).toHaveAttribute('href', '/projects/sample/deliveries/delivery-01');
    expect(deliveries.getAllByText('待复核').length).toBeGreaterThan(0);
    expect(deliveries.getByText('数值证据 · 尚未验证')).toBeInTheDocument();

    expect(screen.queryByRole('region', { name: '可认领工作' })).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: '待复核交付' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '新建项目' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /认领|提交交付|复核/ })).not.toBeInTheDocument();
  });

  it('opens a work detail by URL with read-only fields, spec and events', async () => {
    window.__PROOFMESH_CONFIG__ = { bootstrap: anonymousBootstrap };
    const { calls } = mockHost(projectsRoutes({
      'GET /api/v4/projects/sample/work/probe-01': { body: workDetail },
    }));

    renderAt('/projects/sample/work/probe-01');

    const articleEl = await screen.findByLabelText('工单详情');
    const article = within(articleEl);
    expect(article.getByRole('heading', { name: '复查样本间距' })).toBeInTheDocument();
    expect(article.getByText('hypothesis_probe')).toBeInTheDocument();
    expect(article.getByText('parity-725 · 清单 0.1.0')).toBeInTheDocument();
    expect(article.getByText('开放')).toBeInTheDocument();
    expect(article.getByText('尚未验证')).toBeInTheDocument();
    expect(article.getByText('work.created')).toBeInTheDocument();
    expect(article.getByText(/执行者 Plan/)).toBeInTheDocument();
    expect(article.getByText(/版本 1 · 轮次 0/)).toBeInTheDocument();
    expect(articleEl).toHaveTextContent('"hypothesis": "样本间距在小 N 下稳定"');
    expect(screen.getByRole('link', { name: '返回项目' })).toHaveAttribute('href', '/projects/sample');
    expect(screen.queryByRole('button', { name: /认领|提交|复核/ })).not.toBeInTheDocument();
    expect(calls.some((call) => call.path === '/api/v4/projects/sample/work/probe-01')).toBe(true);
    expect(calls.some((call) => call.path === '/api/health')).toBe(false);
  });

  it('opens a delivery detail by URL without requiring a session and keeps it unverified', async () => {
    window.__PROOFMESH_CONFIG__ = { bootstrap: anonymousBootstrap };
    const { calls } = mockHost(projectsRoutes({
      'GET /api/v4/projects/sample/deliveries/delivery-01': { body: deliveryDetail },
    }));

    renderAt('/projects/sample/deliveries/delivery-01');

    const articleEl = await screen.findByLabelText('交付详情');
    const article = within(articleEl);
    expect(article.getByRole('heading', { name: '交付 delivery-01' })).toBeInTheDocument();
    expect(article.getByRole('link', { name: 'probe-02' })).toHaveAttribute(
      'href',
      '/projects/sample/work/probe-02',
    );
    expect(article.getByText('bob')).toBeInTheDocument();
    expect(article.getByText('数值证据')).toBeInTheDocument();
    expect(article.getByText('尚未验证')).toBeInTheDocument();
    expect(article.getByText('报告原文')).toBeInTheDocument();
    expect(articleEl).toHaveTextContent('样本间距复查报告');
    expect(screen.queryByRole('button', { name: /提交|复核|认领/ })).not.toBeInTheDocument();
    expect(calls.some((call) => call.path === '/api/v4/projects/sample/deliveries/delivery-01')).toBe(true);
  });

  it('lets a signed-in but unbound GitHub account browse and offers member binding', async () => {
    window.__PROOFMESH_CONFIG__ = { bootstrap: unboundBootstrap };
    const { calls } = mockHost(projectsRoutes());

    renderAt('/projects/sample');

    expect(await screen.findByRole('region', { name: '工单列表' })).toBeInTheDocument();
    const notice = screen.getByLabelText('公开只读说明');
    expect(within(notice).getByRole('heading', { name: 'GitHub 已登录，尚未绑定 ProofMesh 成员身份' }))
      .toBeInTheDocument();
    expect(within(notice).getByRole('link', { name: '完成加入团队' })).toHaveAttribute('href', '/account');
    expect(document.querySelector('a[href="/auth/github/start"]')).toBeNull();
    expect(screen.queryByRole('link', { name: '使用 GitHub 登录' })).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: '可认领工作' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '新建项目' })).not.toBeInTheDocument();
    expect(calls.some((call) => call.path === '/api/health')).toBe(false);
    expect(await screen.findByRole('link', { name: '复查样本间距' })).toBeVisible();
  });

  it('keeps a private project hidden behind the uniform 404 and leaks nothing', async () => {
    window.__PROOFMESH_CONFIG__ = { bootstrap: anonymousBootstrap };
    mockHost(projectsRoutes({
      'GET /api/v4/projects/hidden': { status: 404, body: { error: 'project_resource_not_found' } },
      'GET /api/v4/projects/hidden/work/hidden-01': { status: 404, body: { error: 'project_resource_not_found' } },
    }));

    renderAt('/projects/hidden/work/hidden-01');

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('项目不存在或无权查看');
    expect(alert).toHaveTextContent('不泄露项目是否存在');
    expect(screen.queryByText('Hidden Lab')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('工单详情')).not.toBeInTheDocument();
  });

  it('lets a bound planner create a private project by default and a public project when chosen', async () => {
    window.__PROOFMESH_CONFIG__ = { bootstrap: boundBootstrap('lin') };
    const created: Array<{ project_id: string; title: string; visibility: string }> = [];
    const { calls } = mockHost(projectsRoutes({
      'GET /api/health': { body: plannerHealth },
      'GET /api/v4/projects': { body: { items: [], next_after: null } },
      'POST /api/v4/projects': (init) => {
        const body = JSON.parse(String(init?.body)) as { project_id: string; title: string; visibility: string };
        created.push(body);
        return { body: { project_id: body.project_id, owner_id: 'lin', visibility: body.visibility } };
      },
    }));

    renderAt('/projects');

    const openCreate = await screen.findByRole('button', { name: '新建项目' });
    fireEvent.click(openCreate);
    let dialog = within(screen.getByRole('dialog', { name: '新建项目' }));
    expect(dialog.getByRole('radio', { name: /私有（private）/ })).toBeChecked();
    expect(dialog.getByRole('radio', { name: /公开（public）/ })).not.toBeChecked();
    fireEvent.change(dialog.getByLabelText('项目 ID'), { target: { value: 'private-lab' } });
    fireEvent.change(dialog.getByLabelText('项目名称'), { target: { value: 'Private Lab' } });
    fireEvent.click(dialog.getByRole('button', { name: '创建项目' }));

    await waitFor(() => expect(created).toHaveLength(1));
    expect(created[0]).toEqual({ project_id: 'private-lab', title: 'Private Lab', visibility: 'private' });
    expect(await screen.findByText('Private Lab')).toBeInTheDocument();
    expect(screen.getByText('私有 · private')).toBeInTheDocument();
    expect(screen.getByText('已创建项目 Private Lab（私有）。')).toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: '新建项目' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '新建项目' }));
    dialog = within(screen.getByRole('dialog', { name: '新建项目' }));
    fireEvent.change(dialog.getByLabelText('项目 ID'), { target: { value: 'public-lab' } });
    fireEvent.change(dialog.getByLabelText('项目名称'), { target: { value: 'Public Lab' } });
    fireEvent.click(dialog.getByRole('radio', { name: /公开（public）/ }));
    expect(dialog.getByRole('radio', { name: /公开（public）/ })).toBeChecked();
    fireEvent.click(dialog.getByRole('button', { name: '创建项目' }));

    await waitFor(() => expect(created).toHaveLength(2));
    expect(created[1]).toEqual({ project_id: 'public-lab', title: 'Public Lab', visibility: 'public' });
    expect(await screen.findByText('Public Lab')).toBeInTheDocument();
    expect(screen.getByText('公开 · public')).toBeInTheDocument();
    expect(calls.filter((call) => call.method === 'POST' && call.path === '/api/v4/projects')).toHaveLength(2);
  });

  it('does not offer project creation to an unbound or non-planner identity', async () => {
    window.__PROOFMESH_CONFIG__ = { bootstrap: boundBootstrap('bob') };
    mockHost(projectsRoutes({
      'GET /api/health': { body: proverHealth },
      'GET /api/v4/projects': { body: { items: [privateProject], next_after: null } },
    }));

    renderAt('/projects');

    expect(await screen.findByText('Hidden Lab')).toBeInTheDocument();
    expect(screen.getByText('私有 · private')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '新建项目' })).not.toBeInTheDocument();
  });

  it('waits for /api/health before firing project requests for a connected verifier-only session and surfaces HealthRecoveryCard on health failure', async () => {
    window.__PROOFMESH_CONFIG__ = { bootstrap: boundBootstrap('ver') };
    let resolveHealth!: (res: Response) => void;
    const { calls, fetchMock } = mockHost(projectsRoutes());
    const normal = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith('/api/health')) {
        return new Promise<Response>((resolve) => { resolveHealth = resolve; });
      }
      return normal(input, init);
    });

    const view = renderAt('/projects');
    expect(await screen.findByText('正在校验身份…')).toBeInTheDocument();
    expect(calls.some((call) => call.path.startsWith('/api/v4/projects'))).toBe(false);

    resolveHealth(Response.json({ ok: true, role: 'draft_verifier', roles: ['draft_verifier'], member_id: 'ver' }));
    expect(await screen.findByText(/仅持有验证节点（verifier）角色/)).toBeInTheDocument();
    expect(calls.some((call) => call.path.startsWith('/api/v4/projects'))).toBe(false);
    view.unmount();

    mockHost(projectsRoutes({
      'GET /api/health': { status: 503, body: { error: 'temporarily unavailable' } },
    }));
    renderAt('/projects');
    expect(await screen.findByRole('button', { name: /重试/ })).toBeInTheDocument();
  });
});
