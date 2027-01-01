import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import App from '../src/App';
import { ParityLabCliGuide } from '../src/features/research/ProjectWorkbenchControls';
import {
  PARITY_LAB_BENCH_ID,
  PARITY_LAB_DEFAULT_WORK,
  PARITY_LAB_MANIFEST,
  PARITY_LAB_PROJECT_ID,
  PARITY_LAB_TITLE,
} from '../src/features/research/parityLab';
import { mockHost } from './helpers';

const anonymousBootstrap = {
  github_enabled: true,
  github_username: null,
  github_bound: false,
  installer_origin: null,
};

const boundBootstrap = (username: string) => ({
  github_enabled: true,
  github_username: username,
  github_bound: true,
  installer_origin: null,
});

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

describe('Parity-Lab CLI guide host origin', () => {
  it('uses the configured API Host rather than the browser or a fixed domain', () => {
    window.__PROOFMESH_CONFIG__ = { api_base: 'https://stage-new.example/team' };
    render(<ParityLabCliGuide projectId={PARITY_LAB_PROJECT_ID} />);
    expect(screen.getByRole('region', { name: '725 算力机接入速查' })).toHaveTextContent(
      'https://stage-new.example/team/api/v4/projects/' + PARITY_LAB_PROJECT_ID + '/work?claimable=true',
    );
  });
});

describe('Parity-Lab 1218 workbench (#162)', () => {
  it('opens /projects/parity-lab-1218 directly (header is bench-agnostic per DEC-34 A) and shows read-only notice when uninitialized', async () => {
    window.__PROOFMESH_CONFIG__ = { bootstrap: anonymousBootstrap };
    mockHost({
      '/api/site-notices': { body: { notices: [] } },
      'GET /api/v4/projects': { body: { items: [], next_after: null } },
      [`GET /api/v4/projects/${PARITY_LAB_PROJECT_ID}`]: {
        status: 404,
        body: { error: 'project_resource_not_found' },
      },
    });

    renderAt(`/projects/${PARITY_LAB_PROJECT_ID}`);
    const nav = screen.getByRole('navigation', { name: '主导航' });
    expect(within(nav).queryByRole('link', { name: 'Parity-Lab 1218' })).not.toBeInTheDocument();

    expect(await screen.findByRole('heading', { level: 1, name: 'Parity-Lab 1218' })).toBeInTheDocument();
    expect(await screen.findByRole('heading', { name: PARITY_LAB_TITLE })).toBeInTheDocument();
    expect(await screen.findByRole('region', { name: '启动 Parity-Lab 1218 项目' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '启动 Parity-Lab 1218 项目' })).not.toBeInTheDocument();
    expect(within(nav).getByRole('link', { name: '研究项目' })).toHaveAttribute('aria-current', 'page');
  });

  it('separates the ambiguous 404 from explicit creation and transitions into the running workbench', async () => {
    window.__PROOFMESH_CONFIG__ = { bootstrap: boundBootstrap('ada') };
    let launched = false;
    let benchEnabled = true;
    let benchRevision = 1;
    const knowledgeEntries: Array<Record<string, unknown>> = [];

    const { calls } = mockHost({
      '/api/health': { body: { ok: true, role: 'admin', roles: ['admin', 'planner'], member_id: 'ada' } },
      '/api/site-notices': { body: { notices: [] } },
      [`GET /api/v4/projects/${PARITY_LAB_PROJECT_ID}`]: () =>
        launched
          ? {
              body: {
                project_id: PARITY_LAB_PROJECT_ID,
                title: PARITY_LAB_TITLE,
                owner_id: 'ada',
                visibility: 'public',
                benches: [
                  {
                    bench_id: PARITY_LAB_BENCH_ID,
                    manifest_version: PARITY_LAB_MANIFEST.version,
                    enabled: benchEnabled,
                    revision: benchRevision,
                    manifest: PARITY_LAB_MANIFEST,
                  },
                ],
              },
            }
          : { status: 404, body: { error: 'project_resource_not_found' } },
      'POST /api/v4/projects': (init) => {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        return {
          body: {
            project_id: body.project_id,
            owner_id: 'ada',
            visibility: body.visibility,
          },
        };
      },
      [`PUT /api/v4/projects/${PARITY_LAB_PROJECT_ID}/benches/${PARITY_LAB_BENCH_ID}`]: (init) => {
        const body = JSON.parse(String(init?.body)) as { expected_revision: number; enabled: boolean };
        launched = true;
        benchEnabled = body.enabled;
        benchRevision = body.expected_revision + 1;
        return {
          body: {
            project_id: PARITY_LAB_PROJECT_ID,
            bench_id: PARITY_LAB_BENCH_ID,
            revision: benchRevision,
            enabled: benchEnabled,
            manifest_version: PARITY_LAB_MANIFEST.version,
          },
        };
      },
      [`POST /api/v4/projects/${PARITY_LAB_PROJECT_ID}/work`]: (init) => {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        return {
          body: {
            project_id: PARITY_LAB_PROJECT_ID,
            work_id: body.work_id,
            bench_id: body.bench_id,
            manifest_version: body.manifest_version,
            source: null,
            sources: [],
          },
        };
      },
      [`GET /api/v4/projects/${PARITY_LAB_PROJECT_ID}/work`]: () => ({
        body: {
          items: [
            {
              project_id: PARITY_LAB_PROJECT_ID,
              work_id: PARITY_LAB_DEFAULT_WORK.work_id,
              title: PARITY_LAB_DEFAULT_WORK.title,
              kind: PARITY_LAB_DEFAULT_WORK.kind,
              bench_id: PARITY_LAB_BENCH_ID,
              manifest_version: PARITY_LAB_MANIFEST.version,
              work_version: 1,
              lease_epoch: 0,
              enabled: benchEnabled,
              status: 'OPEN',
              claimable: benchEnabled,
              delivery_id: null,
              source_delivery_id: null,
              source_version: null,
              verification_status: 'unverified',
            },
          ],
          next_after: null,
        },
      }),
      [`GET /api/v4/projects/${PARITY_LAB_PROJECT_ID}/work?claimable=true&limit=4`]: {
        body: { items: [], next_after: null },
      },
      [`GET /api/v4/projects/${PARITY_LAB_PROJECT_ID}/deliveries`]: {
        body: { items: [], next_after: null },
      },
      [`GET /api/v4/projects/${PARITY_LAB_PROJECT_ID}/deliveries?pending=true&limit=4`]: {
        body: { items: [], next_after: null },
      },
      [`GET /api/v4/projects/${PARITY_LAB_PROJECT_ID}/knowledge?limit=20`]: () => ({
        body: { items: knowledgeEntries, next_after: null },
      }),
      [`POST /api/v4/projects/${PARITY_LAB_PROJECT_ID}/knowledge`]: (init) => {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        knowledgeEntries.push({
          project_id: PARITY_LAB_PROJECT_ID,
          entry_id: body.entry_id,
          kind: body.kind,
          title: body.title,
          tags: body.tags,
          metadata: body.metadata,
          created_by: 'ada',
          created_at: 1797000100,
          content_preview: String(body.content).slice(0, 512),
        });
        return {
          body: {
            project_id: PARITY_LAB_PROJECT_ID,
            entry_id: body.entry_id,
            kind: body.kind,
            title: body.title,
            tags: body.tags,
            metadata: body.metadata,
            created_by: 'ada',
          },
        };
      },
    });

    renderAt(`/projects/${PARITY_LAB_PROJECT_ID}`);

    await screen.findByRole('heading', { name: '项目不存在或当前身份无权查看' });
    expect(screen.queryByRole('button', { name: '启动 Parity-Lab 1218 项目' })).toBeNull();
    expect(calls.every(({ method }) => method === 'GET')).toBe(true);
    fireEvent.click(await screen.findByRole('button', { name: /查看创建选项/ }));
    const launchBtn = await screen.findByRole('button', { name: '启动 Parity-Lab 1218 项目' });
    expect(screen.getByRole('radio', { name: /私有/ })).toBeChecked();
    fireEvent.click(screen.getByRole('radio', { name: /公开/ }));
    expect(screen.getByRole('checkbox', { name: /此工单只做人工复核/ })).toBeChecked();
    fireEvent.change(screen.getByLabelText(/初始协作成员 ID/), { target: { value: 'bob, carol' } });
    fireEvent.click(launchBtn);

    expect(await screen.findByText(/parity-725 · 修订 1 · 0.1.0 · 已启用/)).toBeInTheDocument();
    expect(await screen.findByRole('link', { name: PARITY_LAB_DEFAULT_WORK.title })).toBeInTheDocument();

    const createCall = calls.find((call) => call.method === 'POST' && call.path === '/api/v4/projects');
    expect(createCall?.body).toEqual({
      project_id: PARITY_LAB_PROJECT_ID,
      title: PARITY_LAB_TITLE,
      visibility: 'public',
      members: ['bob', 'carol'],
    });
    const bindCall = calls.find(
      (call) =>
        call.method === 'PUT' && call.path === `/api/v4/projects/${PARITY_LAB_PROJECT_ID}/benches/${PARITY_LAB_BENCH_ID}`,
    );
    expect(bindCall?.body).toEqual({
      expected_revision: 0,
      enabled: true,
      manifest: PARITY_LAB_MANIFEST,
    });
    expect(PARITY_LAB_MANIFEST.delivery_kinds.probe_report).toMatchObject({
      auto_verify_capability: 'lab725:holdout-check', auto_accept_on_verify_pass: false,
    });
    const work = calls.find((call) => call.method === 'POST' && call.path === `/api/v4/projects/${PARITY_LAB_PROJECT_ID}/work`);
    expect(work?.body).toMatchObject({
      work_id: 'probe-reflection-001',
      spec: { runner_verification: 'manual', split: 'explore', max_n: 1006 },
    });
    expect(work?.body).not.toHaveProperty('spec.runner_v1');

    // Pause parity-725 bench as project owner.
    fireEvent.click(screen.getByRole('button', { name: `暂停 ${PARITY_LAB_BENCH_ID}` }));
    expect(await screen.findByText(/parity-725 · 修订 2 · 0.1.0 · 已停用/)).toBeInTheDocument();

    // Record a knowledge entry in the Parity-Lab knowledge panel.
    const knowledgeSection = screen.getByRole('region', { name: '项目知识库' });
    fireEvent.click(within(knowledgeSection).getByRole('button', { name: '记录知识条目' }));
    fireEvent.change(within(knowledgeSection).getByLabelText('条目 ID'), { target: { value: 'barrier-001' } });
    fireEvent.change(within(knowledgeSection).getByLabelText('标题'), { target: { value: '奇偶墙基线说明' } });
    fireEvent.change(within(knowledgeSection).getByLabelText('正文'), { target: { value: '记录 reflection_small 负面结果边界。' } });
    fireEvent.click(within(knowledgeSection).getByRole('button', { name: '保存知识条目' }));
    expect(await within(knowledgeSection).findByText('奇偶墙基线说明')).toBeInTheDocument();
  });

  it.each(['project_exists', 'binding_revision_changed'])('stops before seeding on %s', async (conflict) => {
    window.__PROOFMESH_CONFIG__ = { bootstrap: boundBootstrap('ada') };
    const base = `/api/v4/projects/${PARITY_LAB_PROJECT_ID}`;
    const rejected = { status: 409, body: { error: conflict } };
    const { calls } = mockHost({
      '/api/health': { body: { ok: true, role: 'planner', roles: ['planner'], member_id: 'ada' } },
      [`GET ${base}`]: { status: 404, body: { error: 'project_resource_not_found' } },
      'POST /api/v4/projects': conflict === 'project_exists' ? rejected : { body: { project_id: PARITY_LAB_PROJECT_ID } },
      [`PUT ${base}/benches/parity-725`]: rejected,
    });
    renderAt(`/projects/${PARITY_LAB_PROJECT_ID}`);
    fireEvent.click(await screen.findByRole('button', { name: /查看创建选项/ }));
    fireEvent.click(await screen.findByRole('button', { name: '启动 Parity-Lab 1218 项目' }));
    expect(await screen.findByText(/已停止后续操作/)).toHaveTextContent(conflict);
    expect(calls.filter((c) => c.method === 'PUT')).toHaveLength(conflict === 'project_exists' ? 0 : 1);
    expect(calls.some((c) => c.method === 'POST' && c.path === `${base}/work`)).toBe(false);
  });

  it('reports an existing legacy starter without rewriting it or claiming launch success', async () => {
    window.__PROOFMESH_CONFIG__ = { bootstrap: boundBootstrap('ada') };
    const base = `/api/v4/projects/${PARITY_LAB_PROJECT_ID}`;
    const { calls } = mockHost({
      '/api/health': { body: { ok: true, role: 'planner', roles: ['planner'], member_id: 'ada' } },
      [`GET ${base}`]: { status: 404, body: { error: 'project_resource_not_found' } },
      'POST /api/v4/projects': { body: { project_id: PARITY_LAB_PROJECT_ID, owner_id: 'ada' } },
      [`PUT ${base}/benches/parity-725`]: { body: { revision: 1 } },
      [`POST ${base}/work`]: { status: 409, body: { error: 'work_id_conflict' } },
    });
    renderAt(`/projects/${PARITY_LAB_PROJECT_ID}`);
    fireEvent.click(await screen.findByRole('button', { name: /查看创建选项/ }));
    fireEvent.click(await screen.findByRole('button', { name: '启动 Parity-Lab 1218 项目' }));
    expect(await screen.findByText(/同名基线工单已存在/)).toBeVisible();
    expect(calls.filter((c) => c.method === 'POST' && c.path === `${base}/work`)).toHaveLength(1);
    expect(screen.getByText(/取消勾选可直接进入工作台/)).toBeVisible();
    fireEvent.click(screen.getByRole('checkbox', { name: /此工单只做人工复核/ }));
    fireEvent.click(screen.getByRole('button', { name: '启动 Parity-Lab 1218 项目' }));
    await waitFor(() => expect(calls.filter((c) => c.method === 'GET' && c.path === base).length).toBeGreaterThan(1));
    expect(calls.filter((c) => c.method === 'POST' || c.method === 'PUT')).toHaveLength(3);
  });

  it('supports claiming open work, submitting a 725 probe report, and non-author planner review', async () => {
    const cfgSha = '820f66619a2f0fdf94a934d4c3fd8c2aa7caa6f56d21c855d893798a18db3ad3';
    const contentSha = '9c846cfe9838ba1c04a3791244a5c127b7b07f12963d24c2bb188cb9bca7ad31';
    let workState: 'OPEN' | 'LEASED' | 'SUBMITTED' = 'OPEN';
    let leaseEpoch = 0;

    window.__PROOFMESH_CONFIG__ = { bootstrap: boundBootstrap('bob') };
    const { calls } = mockHost({
      '/api/health': { body: { ok: true, role: 'prover', roles: ['prover'], member_id: 'bob' } },
      '/api/site-notices': { body: { notices: [] } },
      [`GET /api/v4/projects/${PARITY_LAB_PROJECT_ID}`]: {
        body: {
          project_id: PARITY_LAB_PROJECT_ID,
          title: PARITY_LAB_TITLE,
          owner_id: 'ada',
          visibility: 'public',
          benches: [
            {
              bench_id: PARITY_LAB_BENCH_ID,
              manifest_version: '0.1.0',
              enabled: true,
              revision: 1,
              manifest: PARITY_LAB_MANIFEST,
            },
          ],
        },
      },
      [`GET /api/v4/projects/${PARITY_LAB_PROJECT_ID}/work/probe-reflection-001`]: () => ({
        body: {
          project_id: PARITY_LAB_PROJECT_ID,
          work_id: 'probe-reflection-001',
          work_version: 1,
          bench_id: PARITY_LAB_BENCH_ID,
          manifest_version: '0.1.0',
          manifest: PARITY_LAB_MANIFEST,
          enabled: true,
          kind: 'hypothesis_probe',
          title: PARITY_LAB_DEFAULT_WORK.title,
          spec: PARITY_LAB_DEFAULT_WORK.spec,
          verification_status: 'unverified',
          lease_epoch: leaseEpoch,
          status: workState,
          holder_id: workState === 'LEASED' ? 'bob' : null,
          expires_at: workState === 'LEASED' ? 1797001800 : null,
          delivery_id: workState === 'SUBMITTED' ? 'deliv-725-1' : null,
          source: null,
          events: [],
        },
      }),
      [`POST /api/v4/projects/${PARITY_LAB_PROJECT_ID}/work/probe-reflection-001/claim`]: () => {
        workState = 'LEASED';
        leaseEpoch = 1;
        return {
          body: {
            project_id: PARITY_LAB_PROJECT_ID,
            work_id: 'probe-reflection-001',
            bench_id: PARITY_LAB_BENCH_ID,
            manifest_version: '0.1.0',
            work_version: 1,
            holder_id: 'bob',
            lease_epoch: 1,
            expires_at: 1797001800,
          },
        };
      },
      [`POST /api/v4/projects/${PARITY_LAB_PROJECT_ID}/work/probe-reflection-001/deliveries`]: (init) => {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        workState = 'SUBMITTED';
        return {
          body: {
            project_id: PARITY_LAB_PROJECT_ID,
            work_id: 'probe-reflection-001',
            bench_id: PARITY_LAB_BENCH_ID,
            manifest_version: '0.1.0',
            work_version: 1,
            lease_epoch: 1,
            request_id: body.request_id,
            author_id: 'bob',
            delivery_id: 'deliv-725-1',
            version: 1,
            content_sha256: contentSha,
          },
        };
      },
    });

    const view = renderAt(`/projects/${PARITY_LAB_PROJECT_ID}/work/probe-reflection-001`);
    fireEvent.click(await screen.findByRole('button', { name: '认领工单' }));

    const contentBox = await screen.findByLabelText(/报告正文/);
    const excerptJson = JSON.stringify({
      candidate_id: 'goldbach-reflection-mobius-small',
      config_sha256: cfgSha,
      proof_status: 'numerical',
      rough_control_verdict: 'negative_finding',
    });
    fireEvent.change(contentBox, { target: { value: excerptJson } });

    expect(screen.getByLabelText(/^config_sha256/)).toHaveValue(cfgSha);
    expect(screen.getByLabelText(/^输入指纹/)).toHaveValue(`sha256:${cfgSha}`);

    fireEvent.click(screen.getByRole('button', { name: '提交交付' }));
    expect(await screen.findByText(/已提交交付/)).toBeInTheDocument();
    const deliveryCall = calls.find(
      (call) =>
        call.method === 'POST'
        && call.path === `/api/v4/projects/${PARITY_LAB_PROJECT_ID}/work/probe-reflection-001/deliveries`,
    );
    expect(deliveryCall?.body).toMatchObject({
      work_version: 1,
      lease_epoch: 1,
      kind: 'probe_report',
      config_sha256: cfgSha,
      input_fingerprint: `sha256:${cfgSha}`,
      evidence_level: 'numerical',
    });
    view.unmount();

    // Now test non-author planner review on delivery detail.
    let reviewStatus = 'pending';
    let reviewerId: string | null = null;
    window.__PROOFMESH_CONFIG__ = { bootstrap: boundBootstrap('ada') };
    mockHost({
      '/api/health': { body: { ok: true, role: 'planner', roles: ['planner'], member_id: 'ada' } },
      '/api/site-notices': { body: { notices: [] } },
      [`GET /api/v4/projects/${PARITY_LAB_PROJECT_ID}`]: {
        body: {
          project_id: PARITY_LAB_PROJECT_ID,
          title: PARITY_LAB_TITLE,
          owner_id: 'ada',
          visibility: 'public',
          benches: [],
        },
      },
      [`GET /api/v4/projects/${PARITY_LAB_PROJECT_ID}/deliveries/deliv-725-1`]: () => ({
        body: {
          project_id: PARITY_LAB_PROJECT_ID,
          work_id: 'probe-reflection-001',
          bench_id: PARITY_LAB_BENCH_ID,
          manifest_version: '0.1.0',
          verification_status: 'unverified',
          delivery_id: 'deliv-725-1',
          version: 1,
          author_id: 'bob',
          runner_verification: 'manual',
          request_id: 'req-1',
          lease_epoch: 1,
          kind: 'probe_report',
          input_fingerprint: `sha256:${cfgSha}`,
          config_sha256: cfgSha,
          content: excerptJson + '\n',
          content_sha256: contentSha,
          evidence_level: 'numerical',
          review_status: reviewStatus,
          reviewer_id: reviewerId,
          review_note: reviewStatus === 'accepted' ? '核对无误' : null,
        },
      }),
      [`POST /api/v4/projects/${PARITY_LAB_PROJECT_ID}/deliveries/deliv-725-1/review`]: (init) => {
        const body = JSON.parse(String(init?.body)) as { decision: string };
        reviewStatus = body.decision;
        reviewerId = 'ada';
        return {
          body: {
            delivery_id: 'deliv-725-1',
            version: 1,
            review_status: reviewStatus,
            reviewer_id: 'ada',
          },
        };
      },
    });

    renderAt(`/projects/${PARITY_LAB_PROJECT_ID}/deliveries/deliv-725-1`);
    expect(await screen.findByText('仅人工复核')).toBeVisible();
    fireEvent.change(await screen.findByLabelText('复核说明'), { target: { value: '核对无误' } });
    fireEvent.click(screen.getByRole('checkbox', { name: /我已查看上方报告原文/ }));
    fireEvent.click(screen.getByRole('button', { name: '通过' }));
    await waitFor(() => expect(screen.getAllByText('已通过').length).toBeGreaterThan(0));
  });
});

it('paginates knowledge within a search, resets cursors and reads a saved ID outside the page', async () => {
  window.__PROOFMESH_CONFIG__ = { bootstrap: boundBootstrap('ada') };
  const base = '/api/v4/projects/' + PARITY_LAB_PROJECT_ID;
  const path = base + '/knowledge';
  const item = {
    project_id: PARITY_LAB_PROJECT_ID, entry_id: 'note020', title: '记录', kind: 'barrier_note',
    tags: [], metadata: {}, created_by: 'ada', created_at: 1797000100, content_preview: 'baseline',
  };
  const next = { ...item, entry_id: 'note021' };
  const page = { body: { items: [item], next_after: 'note020' } };
  const { calls } = mockHost({
    '/api/health': { body: { ok: true, role: 'planner', roles: ['planner'], member_id: 'ada' } },
    [base]: { body: {
      project_id: PARITY_LAB_PROJECT_ID, title: PARITY_LAB_TITLE, owner_id: 'ada', visibility: 'public',
      benches: [{ bench_id: PARITY_LAB_BENCH_ID, enabled: true, manifest_version: '0.1.0' }],
    } },
    [path + '?limit=20']: page,
    [path + '?q=baseline&limit=20']: page,
    [path + '?q=baseline&limit=20&after=note020']: { body: { items: [next], next_after: null } },
    [path + '/note021']: { body: { ...next, content: 'baseline 全文' } },
    ['POST ' + path]: { body: next },
  });
  renderAt('/projects/' + PARITY_LAB_PROJECT_ID);
  const k = within(await screen.findByRole('region', { name: '项目知识库' }));
  await k.findByText('note020');
  fireEvent.click(k.getByText('记录知识条目'));
  for (const [label, value] of [['条目 ID', 'note021'], ['标题', '记录'], ['正文', 'baseline 全文']]) {
    fireEvent.change(k.getByLabelText(label), { target: { value } });
  }
  fireEvent.click(k.getByText('保存知识条目'));
  for (const label of ['条目 ID', '标题', '正文', /类型（kind）/, /标签（逗号/]) {
    expect(k.getByLabelText(label)).toBeDisabled();
  }
  expect(k.getByText('收起表单')).toBeDisabled();
  fireEvent.click(await k.findByText('查看已保存条目'));
  await k.findByText('baseline 全文');
  fireEvent.change(k.getByLabelText('检索知识库关键词'), { target: { value: 'baseline' } });
  fireEvent.click(k.getByText('检索'));
  fireEvent.click(await k.findByText('下一页'));
  await k.findByText('note021');
  expect(k.getByText('下一页')).toBeDisabled();
  expect(k.queryByText('baseline 全文')).toBeNull();
  fireEvent.click(k.getByText('上一页'));
  await k.findByText('note020');
  fireEvent.click(k.getByText('下一页'));
  await k.findByText('note021');
  fireEvent.click(k.getByText('清空'));
  await k.findByText('note020');
  expect(k.getByText('上一页')).toBeDisabled();
  expect(calls.filter(c => c.path.endsWith('?q=baseline&limit=20&after=note020'))).toHaveLength(2);
  fireEvent.change(k.getByLabelText('检索知识库关键词'), { target: { value: 'note021' } });
  fireEvent.click(k.getByText('按 ID 查看'));
  await k.findByText('baseline 全文');
});
