import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import App from '../src/App';
import { mockHost, type Route } from './helpers';

const publicProject = { project_id: 'sample', title: 'Synthetic', owner_id: 'Plan', visibility: 'public' };
const privateProject = { project_id: 'hidden', title: 'Hidden Lab', owner_id: 'lin', visibility: 'private' };
const bench = {
  bench_id: 'parity-725', manifest_version: '0.1.0', enabled: true, revision: 1,
  manifest: { schema_version: 1, bench_id: 'parity-725', version: '0.1.0', display_name: 'LAMPAS' },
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
    expect(screen.getByText('公开')).toBeInTheDocument();
    const notice = screen.getByLabelText('公开只读说明');
    expect(within(notice).getByRole('heading', { name: '公开只读浏览' })).toBeInTheDocument();
    expect(within(notice).getByRole('link', { name: '使用 GitHub 登录' })).toHaveAttribute(
      'href',
      '/auth/github/start?next=%2Fauth%2Fgithub%2Faccount%23welcome',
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
    expect(deliveries.getByText('数值证据 · 未获可信确认')).toBeInTheDocument();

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
    expect(article.getByText('假设探针')).toBeInTheDocument();
    expect(article.getByText('parity-725 · 清单 0.1.0')).toBeInTheDocument();
    expect(article.getByText('开放')).toBeInTheDocument();
    expect(article.getByText('未获可信确认')).toBeInTheDocument();
    expect(article.getByText('查看工单规格原始 JSON').closest('details')).not.toHaveAttribute('open');
    expect(article.getByText('查看事件历史（1 条）').closest('details')).not.toHaveAttribute('open');
    expect(article.getByText('创建工单')).toBeInTheDocument();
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
    expect(article.queryByText('实验复核方式')).toBeNull();
    expect(article.getByRole('link', { name: 'probe-02' })).toHaveAttribute(
      'href',
      '/projects/sample/work/probe-02',
    );
    expect(article.getByText('bob')).toBeInTheDocument();
    expect(article.getByText('数值证据')).toBeInTheDocument();
    expect(article.getByText('未获可信确认')).toBeInTheDocument();
    expect(article.getByText('报告原文')).toBeInTheDocument();
    expect(articleEl).toHaveTextContent('样本间距复查报告');
    expect(screen.queryByRole('button', { name: /提交|复核|认领/ })).not.toBeInTheDocument();
    expect(calls.some((call) => call.path === '/api/v4/projects/sample/deliveries/delivery-01')).toBe(true);
  });

  it('refreshes a Runner receipt without inferring verification or human acceptance', async () => {
    window.__PROOFMESH_CONFIG__ = { bootstrap: anonymousBootstrap };
    let done = false;
    const { calls } = mockHost(projectsRoutes({
      'GET /api/v4/projects/sample/deliveries/delivery-01': () => ({
        body: {
          ...deliveryDetail,
          runner_verification: 'automatic',
          runner_dispatch_state: done ? 'completed' : 'pending_dispatch',
          runner_outcome: done ? 'passed' : null,
        },
      }),
    }));
    renderAt('/projects/sample/deliveries/delivery-01');
    expect(await screen.findByText(/派发状态 待派发/)).toBeVisible();
    expect(screen.queryByText(/结果 通过/)).toBeNull();
    done = true;
    fireEvent.click(screen.getByRole('button', { name: '刷新复算状态' }));
    expect(await screen.findByText(/派发状态 已完成/)).toBeVisible();
    expect(screen.getByText(/结果 通过/)).toBeVisible();
    expect(screen.getByText('未获可信确认')).toBeVisible();
    expect(screen.getAllByText('待复核').length).toBeGreaterThan(0);
    expect(screen.queryByText('刷新复算状态')).toBeNull();
    expect(calls.some((c) => c.method !== 'GET')).toBe(false);
  });

  it('explains a trusted delivery verdict independently of pending human review', async () => {
    window.__PROOFMESH_CONFIG__ = { bootstrap: anonymousBootstrap };
    mockHost(projectsRoutes({
      'GET /api/v4/projects/sample/deliveries/delivery-01': {
        body: { ...deliveryDetail, review_status: 'pending', verification_status: 'verified' },
      },
    }));
    renderAt('/projects/sample/deliveries/delivery-01');
    const article = within(await screen.findByLabelText('交付详情'));
    expect(article.getByText('可信验证通过')).toBeVisible();
    expect(article.getAllByText('待复核').length).toBeGreaterThan(0);
    fireEvent.click(article.getByText('验证状态说明'));
    for (const status of ['pending', 'completed + verified', 'completed + unverified', 'exhausted', 'infra_fault', 'untrusted']) {
      expect(article.getByText(status)).toBeVisible();
    }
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
    expect(document.querySelector('a[href^="/auth/github/start"]')).toBeNull();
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

    await screen.findByText('当前没有可见的研究项目');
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
    expect(screen.getByText('私有')).toBeInTheDocument();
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
    expect(screen.getByText('公开')).toBeInTheDocument();
    expect(calls.filter((call) => call.method === 'POST' && call.path === '/api/v4/projects')).toHaveLength(2);
  });

  it('keeps a created project and existing entries when an earlier catalogue read finishes late', async () => {
    window.__PROOFMESH_CONFIG__ = { bootstrap: boundBootstrap('lin') };
    let created = false;
    let release!: () => void;
    const delayed = new Promise<void>((resolve) => { release = resolve; });
    const { calls, fetchMock } = mockHost(projectsRoutes({
      'GET /api/health': { body: plannerHealth },
      'GET /api/v4/projects': () => ({
        body: { items: created ? [privateProject, publicProject] : [publicProject], next_after: null },
      }),
      'POST /api/v4/projects': () => {
        created = true;
        return { body: privateProject };
      },
    }));
    const normal = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (input, init) => {
      const hold = !created && (init?.method ?? 'GET') === 'GET' && String(input).endsWith('/api/v4/projects');
      const response = await normal(input, init);
      if (hold) await delayed;
      return response;
    });

    renderAt('/projects');
    fireEvent.click(await screen.findByRole('button', { name: '新建项目' }));
    const dialog = within(screen.getByRole('dialog', { name: '新建项目' }));
    fireEvent.change(dialog.getByLabelText('项目 ID'), { target: { value: privateProject.project_id } });
    fireEvent.change(dialog.getByLabelText('项目名称'), { target: { value: privateProject.title } });
    expect(screen.getByText('正在读取项目目录…')).toBeInTheDocument();
    fireEvent.click(dialog.getByRole('button', { name: '创建项目' }));
    expect(await screen.findByText('已创建项目 Hidden Lab（私有）。')).toBeVisible();
    await act(async () => { release(); });

    expect(await screen.findByRole('link', { name: 'Synthetic' })).toBeVisible();
    expect(screen.getByRole('link', { name: 'Hidden Lab' })).toHaveAttribute('href', '/projects/hidden');
    expect(calls.filter((call) => call.method === 'POST')).toHaveLength(1);
  });

  it('does not offer project creation to an unbound or non-planner identity', async () => {
    window.__PROOFMESH_CONFIG__ = { bootstrap: boundBootstrap('bob') };
    mockHost(projectsRoutes({
      'GET /api/health': { body: proverHealth },
      'GET /api/v4/projects': { body: { items: [privateProject], next_after: null } },
    }));

    renderAt('/projects');

    expect(await screen.findByText('Hidden Lab')).toBeInTheDocument();
    expect(screen.getByText('私有')).toBeInTheDocument();
    expect(screen.queryByText(/网页端只展示读取结果/)).toBeNull();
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

describe('research workbench refresh and delivery provenance', () => {
  it('requires an explicit LAMPAS mode and preserves automatic inputs when a lane is unavailable', async () => {
    window.__PROOFMESH_CONFIG__ = { bootstrap: boundBootstrap('lin') };
    const path = '/api/v4/projects/sample/work';
    const { calls } = mockHost(projectsRoutes({
      '/api/health': { body: plannerHealth },
      ['POST ' + path]: { status: 409, body: { error: 'runner_route_missing' } },
    }));
    renderAt('/projects/sample');
    fireEvent.click(await screen.findByText('发布实验工单'));
    fireEvent.click(screen.getByText(/填入 LAMPAS 基线探针模板/));
    const spec = screen.getByLabelText(/工单规格/) as HTMLTextAreaElement;
    expect(JSON.parse(spec.value)).toMatchObject({ runner_verification: 'manual' });
    const submit = screen.getByText('提交工单');
    const posts = () => calls.filter((c) => c.method === 'POST' && c.path === path);
    fireEvent.change(spec, { target: { value: '{}' } });
    fireEvent.click(submit);
    expect(screen.getByText(/请在规格中明确指定/)).toBeVisible();
    fireEvent.change(spec, { target: { value: '{"runner_verification":"automatic"}' } });
    fireEvent.click(submit);
    expect(screen.getByText(/自动复算需要冻结/)).toBeVisible();
    fireEvent.change(spec, { target: { value: '{"runner_verification":"manual","runner_v1":{}}' } });
    fireEvent.click(submit);
    expect(screen.getByText(/人工复核不会执行/)).toBeVisible();
    expect(posts()).toHaveLength(0);
    fireEvent.click(screen.getByText('填入 LAMPAS 自动复算模板'));
    const original = spec.value;
    fireEvent.click(submit);
    expect(await screen.findByText(/自动复算暂不可用（runner_route_missing）/)).toBeVisible();
    expect(posts()).toHaveLength(1);
    expect(posts()[0].body).toMatchObject({
      bench_id: 'parity-725', manifest_version: '0.1.0',
      spec: {
        runner_verification: 'automatic',
        runner_v1: {
          runner_kind: 'parity_725', timeout_secs: 10,
          params: { split: 'explore', max_n: 1006, candidate_path: 'rust/crates/pm-parity-lab/tests/fixtures/reflection_small.v02.json' },
          resource_limits: { network: 'none', max_cpus: 1, max_memory_mb: 256, max_output_bytes: 65536 },
        },
      },
    });
    expect(spec).toHaveValue(original);
    expect(submit).toBeEnabled();
  });

  it('isolates work and knowledge drafts when a cookie changes member during a project outage', async () => {
    window.__PROOFMESH_CONFIG__ = { bootstrap: boundBootstrap('lin') };
    const id = 'parity-lab-1218';
    const path = '/api/v4/projects/' + id;
    let member = 'lin';
    let healthFailed = false;
    let unavailable = false;
    const { calls } = mockHost({
      '/api/health': () => healthFailed
        ? { status: 503, body: { error: 'health unavailable' } }
        : { body: { ...plannerHealth, member_id: member } },
      [path]: () => unavailable
        ? { status: 503, body: { error: 'project unavailable' } }
        : { body: { ...privateProject, project_id: id, benches: [bench] } },
      [path + '/knowledge?limit=20']: { body: { items: [], next_after: null } },
    });
    renderAt('/projects/' + id);
    fireEvent.click(await screen.findByText('发布实验工单'));
    fireEvent.click(screen.getByText('记录知识条目'));
    const drafts = [
      ['工单 ID', 'lin-work'], ['工单标题', 'Lin 的草稿'], [/工单规格/, '{"statement":"private"}'],
      ['条目 ID', 'lin-note'], ['标题', 'Lin 的条目'], ['正文', 'Lin 的正文'],
    ] as const;
    for (const [label, value] of drafts) fireEvent.change(screen.getByLabelText(label), { target: { value } });

    healthFailed = true;
    fireEvent(document, new Event('visibilitychange'));
    await screen.findByText('身份校验失败');
    expect(screen.getByLabelText('正文')).not.toBeVisible();
    expect(screen.getByText('提交工单')).toBeDisabled();
    expect(screen.getByText('保存知识条目')).toBeDisabled();
    healthFailed = false;
    fireEvent.click(screen.getByText('重试校验'));
    await waitFor(() => expect(screen.getByText('提交工单')).toBeEnabled());
    for (const [label, value] of drafts) expect(screen.getByLabelText(label)).toHaveValue(value);

    member = 'mei';
    unavailable = true;
    fireEvent(document, new Event('visibilitychange'));
    await screen.findByText('项目服务暂不可用');
    for (const [, value] of drafts) expect(screen.queryByDisplayValue(value)).toBeNull();
    unavailable = false;
    fireEvent.click(screen.getByText('重新读取'));
    fireEvent.click(await screen.findByText('发布实验工单'));
    fireEvent.click(screen.getByText('记录知识条目'));
    await waitFor(() => {
      for (const name of ['可认领工作', '待复核交付', '工单列表', '交付列表', '项目知识库']) {
        expect(screen.getByRole('region', { name, busy: false })).toBeInTheDocument();
      }
    });
    for (const [label, value] of drafts) expect(screen.getByLabelText(label)).not.toHaveValue(value);
    fireEvent.click(screen.getByText('提交工单'));
    fireEvent.click(screen.getByText('保存知识条目'));
    expect(calls.filter(({ method }) => method === 'POST')).toEqual([]);
  });

  it('keeps the original draft and bench through a bind, failed revalidation and retry, but clears on 403', async () => {
    window.__PROOFMESH_CONFIG__ = { bootstrap: boundBootstrap('lin') };
    const lean = { ...bench, bench_id: 'lean', manifest: { work_kinds: { theorem: {} } } };
    let benches: Array<typeof bench | typeof lean> = [lean];
    let status = 200;
    mockHost(projectsRoutes({
      '/api/health': { body: plannerHealth },
      'GET /api/v4/projects/sample': () => status === 200
        ? { body: { ...publicProject, owner_id: 'lin', benches } }
        : { status, body: { error: 'host_maintenance' } },
      'PUT /api/v4/projects/sample/benches/parity-725': () => {
        benches = [bench, lean];
        return { body: bench };
      },
    }));
    renderAt('/projects/sample');
    fireEvent.click(await screen.findByText('发布实验工单'));
    const spec = '{"statement":"theorem demo : True"}';
    fireEvent.change(screen.getByLabelText('工单 ID'), { target: { value: 'work-25' } });
    fireEvent.change(screen.getByLabelText('工单标题'), { target: { value: '原工单' } });
    fireEvent.change(screen.getByLabelText(/工单规格/), { target: { value: spec } });
    fireEvent.click(screen.getByText('绑定 LAMPAS v0.1.0'));
    await screen.findByText('暂停 parity-725');
    expect(screen.getByLabelText('目标研究台')).toHaveValue('lean');
    status = 503;
    fireEvent(document, new Event('visibilitychange'));
    await screen.findByText(/项目刷新失败/);
    expect(screen.getByText('提交工单')).toBeDisabled();
    expect(screen.getByLabelText('工单标题')).toHaveValue('原工单');
    status = 200;
    fireEvent.click(screen.getByText('重新读取'));
    await waitFor(() => expect(screen.getByText('提交工单')).toBeEnabled());
    expect(screen.getByLabelText('工单 ID')).toHaveValue('work-25');
    expect(screen.getByLabelText(/工单规格/)).toHaveValue(spec);
    expect(screen.getByLabelText('目标研究台')).toHaveValue('lean');
    status = 403;
    fireEvent(document, new Event('visibilitychange'));
    await screen.findByText('当前身份无权访问');
    expect(screen.queryByDisplayValue('原工单')).toBeNull();
    status = 503;
    fireEvent.click(screen.getByText('重新读取'));
    await screen.findByText('项目服务暂不可用');
    expect(screen.queryByText('规划者操作')).toBeNull();
  });

  it('preserves a valid, bounded request ID on claim, retry and reopening a long work ID', async () => {
    window.__PROOFMESH_CONFIG__ = { bootstrap: boundBootstrap('bob') };
    const id = 'w'.repeat(128);
    const path = '/api/v4/projects/sample/work/' + id;
    let claimed = false;
    const { calls } = mockHost(projectsRoutes({
      '/api/health': { body: proverHealth },
      ['GET ' + path]: () => ({ body: {
        ...workDetail, work_id: id, status: claimed ? 'LEASED' : 'OPEN',
        holder_id: claimed ? 'bob' : null, lease_epoch: claimed ? 7 : 0,
      } }),
      ['POST ' + path + '/claim']: () => {
        claimed = true;
        return { body: { work_version: 1, lease_epoch: 7, holder_id: 'bob' } };
      },
      ['POST ' + path + '/deliveries']: { status: 409, body: { error: 'retry_delivery' } },
    }));
    const view = renderAt('/projects/sample/work/' + id);
    fireEvent.click(await screen.findByText('认领工单'));
    const req = await screen.findByLabelText<HTMLInputElement>(/幂等请求 ID/);
    const first = req.value;
    expect(first).toMatch(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/);
    fireEvent.change(screen.getByLabelText(/报告正文/), {
      target: { value: JSON.stringify({ config_sha256: 'a'.repeat(64) }) },
    });
    fireEvent.click(screen.getByText('提交交付'));
    await screen.findByText('retry_delivery');
    fireEvent.click(screen.getByText('提交交付'));
    await screen.findByText('retry_delivery');
    expect(calls.filter(c => c.path === path + '/deliveries').map(c => c.body))
      .toEqual([expect.objectContaining({ request_id: first }), expect.objectContaining({ request_id: first })]);
    view.unmount();
    renderAt('/projects/sample/work/' + id);
    expect(await screen.findByLabelText(/幂等请求 ID/)).toHaveValue(first);
  });

  it.each([false, true])('shows every source exactly once, including legacy aliases (multi=%s)', async (multi) => {
    window.__PROOFMESH_CONFIG__ = { bootstrap: anonymousBootstrap };
    const source = { ...delivery, review_status: 'accepted', reviewer_id: 'lin' };
    const second = { ...source, delivery_id: 'delivery-02', version: 3, reviewer_id: 'eve' };
    mockHost(projectsRoutes({
      'GET /api/v4/projects/sample/work/probe-01': {
        body: { ...workDetail, source, ...(multi ? { sources: [source, second] } : {}) },
      },
    }));
    renderAt('/projects/sample/work/probe-01');
    const sources = within(await screen.findByRole('region', { name: '来源交付' }));
    expect(sources.getAllByRole('link')).toHaveLength(multi ? 2 : 1);
    expect(sources.getByRole('link', { name: 'delivery-01' })).toHaveAttribute('href', '/projects/sample/deliveries/delivery-01');
    if (multi) {
      expect(sources.getByRole('link', { name: 'delivery-02' })).toHaveAttribute('href', '/projects/sample/deliveries/delivery-02');
      expect(sources.getByText(/复核者 eve/)).toBeInTheDocument();
    }
  });
});
