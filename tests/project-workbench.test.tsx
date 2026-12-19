import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../src/App';
import { writeStoredToken } from '../src/core/session';
import type { ResearchProjectCatalog } from '../src/api/types';
import { mockHost } from './helpers';

const project = {
  project_id: 'parity-725',
  display_name: 'ProofMesh #725 · Parity-Lab 1218',
  status: 'active' as const,
  version: '2026-12-18',
  summary: '围绕强哥德巴赫猜想的两条工程主线。',
  directions: [
    { id: 'A', label: '大规模组合搜索，绕过奇偶墙', description: '反向拆出条件。' },
    { id: 'B', label: '发明工具，正面突破奇偶墙', description: '寻找共同缺口。' },
  ],
  maintainers: ['ProofMesh 维护者'],
  cost_hint: '默认手动单次参与。',
  acceptance: ['先核对权限'],
  recent_results: ['阶段一只读检查'],
  binding_status: 'configured' as const,
  binding_note: '任务已按服务端配置关联；可见性、资格、预算与租约仍以原任务页为准。',
  task_bindings: [
    {
      task_id: 'L-task-a',
      node_scope: [],
      authorization_source: 'test-fixture',
      allowed_work_types: ['exploration', 'proof'],
      max_concurrent: 1,
      enabled: true,
    },
  ],
  claimable_count: null,
  work_count_status: 'not_evaluated' as const,
  scope_note: '本接口只读。',
};

const catalog: ResearchProjectCatalog = {
  schema_version: 1,
  read_only: true,
  catalog_version: ['2026-12-18'],
  projects: [project],
};

const task = {
  task_id: 'L-task-a',
  module_name: 'Task.A',
  owner_planner: 'PlanA',
  status: 'ACTIVE',
  backend: 'lean',
  priority: 10,
  dispatch_enabled: true,
  tags: [],
  open_nodes: 2,
  leased_nodes: 1,
  verified_leaves: 1,
  total_leaves: 4,
  catalogue_paused: false,
  frozen_statement: 'theorem demo : True := trivial',
  nodes: [
    { node_id: 'root', parent_node_id: null, status: 'DECOMPOSED', statement: 'root', depends_on: [] },
    {
      node_id: 'leaf-open',
      parent_node_id: 'root',
      status: 'OPEN',
      statement: 'lemma open-one',
      difficulty: 'normal',
      min_tier: 'A',
      depends_on: [],
    },
    {
      node_id: 'leaf-paused',
      parent_node_id: 'root',
      status: 'OPEN',
      statement: 'lemma paused-one',
      dispatch_paused: true,
      pause_reason: '等待人工确认范围',
      pause_category: 'MANUAL',
      depends_on: [],
    },
    {
      node_id: 'leaf-leased',
      parent_node_id: 'root',
      status: 'LEASED',
      statement: 'lemma leased-one',
      claimed_by: 'bob:1',
      depends_on: [],
    },
  ],
};

const closeout = {
  scoped_to_member: true,
  deliveries: [
    {
      delivery_id: 11,
      project_id: 'parity-725',
      task_id: 'L-task-a',
      target_version: 1,
      direction: 'A',
      input_fingerprint: 'ctx-bob',
      attempt_purpose: 'new',
      work_id: 7,
      member_id: 'bob',
      instance_id: 'bob:inst',
      epoch: 2,
      event_ids: [3],
      status: 'delivered_pending_review',
      created_at: 100,
      updated_at: 100,
    },
    {
      delivery_id: 12,
      project_id: 'parity-725',
      task_id: 'L-task-a',
      target_version: 1,
      direction: 'B',
      input_fingerprint: 'ctx-ada',
      attempt_purpose: 'new',
      work_id: 8,
      member_id: 'ada',
      instance_id: 'ada:inst',
      epoch: 3,
      event_ids: [4],
      status: 'repair',
      created_at: 110,
      updated_at: 110,
    },
  ],
};

const closeoutPath = '/api/research/closeout/deliveries?project_id=parity-725&task_id=L-task-a';
const explorationsPath = '/api/tasks/L-task-a/explorations?limit=50';

const explorations = {
  untrusted_data_delimiter: 'PM_UNTRUSTED_DEMO',
  orders: [
    {
      work_id: 21,
      status: 'OPEN',
      node_id: 'leaf-open',
      version: 2,
      direction: '<PM_UNTRUSTED_DEMO>\nExplore A/B bridge via Vaughan kit\n</PM_UNTRUSTED_DEMO>',
      delegated_by: 'PlanA',
      planner_agent: 'PlanA:1',
      assigned_to: null,
      operator: null,
      agent: null,
      epoch: 0,
      minutes: 30,
      tokens_used: 0,
    },
    {
      work_id: 22,
      status: 'LEASED',
      node_id: 'leaf-paused',
      version: 2,
      direction: 'Assigned probe for bob',
      delegated_by: 'PlanA',
      planner_agent: 'PlanA:1',
      assigned_to: 'bob',
      operator: 'bob',
      agent: 'bob:1',
      epoch: 4,
      minutes: 45,
      tokens_used: 1200,
    },
  ],
  events: [],
};

function routes(extra: Record<string, unknown> = {}) {
  return {
    'GET /api/web/bootstrap': { body: { github_enabled: false, tokenless_workbench: false } },
    'GET /api/health': {
      body: { ok: true, role: 'prover', roles: ['prover'], member_id: 'ada', version: '3.3.0' },
    },
    'GET /api/runtime': { body: { github_login: false, version: '3.3.0' } },
    'GET /api/research/projects': { body: catalog },
    'GET /api/tasks/L-task-a?include_proofs=0': { body: task },
    [`GET ${explorationsPath}`]: { body: explorations },
    [`GET ${closeoutPath}`]: { body: closeout },
    ...extra,
  };
}

function renderWorkspace(path = '/projects/parity-725') {
  window.history.pushState({}, '', path);
  return render(<App />);
}

beforeEach(() => {
  window.__PROOFMESH_CONFIG__ = { project_api: 'legacy' };
  localStorage.clear();
  sessionStorage.clear();
});

afterEach(() => {
  delete window.__PROOFMESH_CONFIG__;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('ProjectWorkbenchPage #725 E2', () => {
  it('shows open work, exploration orders, unknown claimable count, and hides unauthorized review buttons for a plain member', async () => {
    writeStoredToken('tok-prover');
    mockHost(routes());
    renderWorkspace();

    expect(await screen.findByRole('heading', { name: 'ProofMesh #725 · Parity-Lab 1218' })).toBeInTheDocument();
    await waitFor(() =>
      expect(document.title).toBe('ProofMesh #725 · Parity-Lab 1218 · 研究项目 · ProofMesh'),
    );
    expect((await screen.findAllByText(/可领数：未知/)).length).toBeGreaterThan(0);
    expect((await screen.findAllByText('leaf-open')).length).toBeGreaterThan(0);
    expect(screen.getByText(/lemma open-one/)).toBeInTheDocument();
    expect(screen.getByText(/等待人工确认范围/)).toBeInTheDocument();
    expect(screen.queryByText(/lemma leased-one/)).not.toBeInTheDocument();
    expect(screen.getByText(/claim_next_node/)).toBeInTheDocument();
    expect(screen.getByText(/claim_next_exploration/)).toBeInTheDocument();
    expect(screen.getByText(/claim_exploration/)).toBeInTheDocument();
    expect(screen.getByText('#21')).toBeInTheDocument();
    expect(screen.getByText('公开')).toBeInTheDocument();
    expect(screen.getByText('已定向分配给 bob')).toBeInTheDocument();
    expect(screen.getByText('Explore A/B bridge via Vaughan kit')).toBeInTheDocument();
    expect(document.body.textContent).not.toContain('PM_UNTRUSTED_DEMO');
    expect(screen.getByRole('link', { name: '探索工单与事件' })).toHaveAttribute(
      'href',
      '/workbench/L-task-a?tab=explorations',
    );
    expect(screen.queryByRole('button', { name: /认领|领取/ })).not.toBeInTheDocument();

    // Plain prover without reviewer role/assignment cannot review bob's delivery,
    // and only sees retract on their own repair delivery (no self-review).
    expect(await screen.findByText('需授权复核角色或指定复核者处理')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '通过' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '退修' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '争议' })).not.toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: '撤回' })).toHaveLength(1);
  });

  it('allows an assigned reviewer or planner to submit a review decision and blocks self-review', async () => {
    writeStoredToken('tok-prover');
    const { calls } = mockHost(
      routes({
        [`GET ${closeoutPath}`]: {
          body: {
            ...closeout,
            deliveries: [
              { ...closeout.deliveries[0], assigned_reviewer: 'ada' },
              { ...closeout.deliveries[1], can_review: true },
            ],
          },
        },
      }),
    );
    renderWorkspace();

    expect(await screen.findByRole('button', { name: '通过' })).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: '通过' })).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: '通过' }));
    await waitFor(() => {
      const posted = calls.filter((call) => call.path === '/api/research/closeout/deliveries/decision');
      expect(posted).toHaveLength(1);
      expect(posted[0].body).toEqual({
        delivery_id: 11,
        epoch: 2,
        action: 'accepted',
        expected_status: 'delivered_pending_review',
      });
    });
  });

  it('offers author retraction on the author own delivery and posts retracted', async () => {
    writeStoredToken('tok-prover');
    const { calls } = mockHost(routes());
    renderWorkspace();

    const retract = await screen.findByRole('button', { name: '撤回' });
    fireEvent.click(retract);
    await waitFor(() => {
      const posted = calls.filter((call) => call.path === '/api/research/closeout/deliveries/decision');
      expect(posted).toHaveLength(1);
      expect(posted[0].body).toEqual({
        delivery_id: 12,
        epoch: 3,
        action: 'retracted',
        expected_status: 'repair',
      });
    });
  });

  it('keeps the page usable when the closeout ledger is not enabled on the Host', async () => {
    writeStoredToken('tok-prover');
    mockHost(
      routes({
        [`GET ${closeoutPath}`]: { status: 503, body: { error: 'research closeout service is not wired' } },
      }),
    );
    renderWorkspace();
    expect(await screen.findByText(/交付复核服务未启用或暂不可用/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '重试读取交付回执' })).toBeInTheDocument();
    // Task discovery still renders independently.
    expect((await screen.findAllByText('leaf-open')).length).toBeGreaterThan(0);
  });

  it('shows a retryable notice when the task service fails', async () => {
    writeStoredToken('tok-prover');
    mockHost(
      routes({
        'GET /api/tasks/L-task-a?include_proofs=0': { status: 503, body: { error: 'task service unavailable' } },
      }),
    );
    renderWorkspace();
    expect(await screen.findByText(/任务服务暂不可用/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '重试读取任务' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '打开任务工作台' })).toBeInTheDocument();
  });

  it('shows a planner identity badge and the full-task review scope', async () => {
    writeStoredToken('tok-planner');
    mockHost(
      routes({
        'GET /api/health': {
          body: { ok: true, role: 'planner', roles: ['planner'], member_id: 'PlanA', version: '3.3.0' },
        },
        [`GET ${closeoutPath}`]: { body: { ...closeout, scoped_to_member: false } },
      }),
    );
    renderWorkspace();
    expect(await screen.findByText('Planner')).toBeInTheDocument();
    expect(await screen.findByText('当前身份 PlanA')).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: '通过' })).toBeInTheDocument();
  });

  it('shows a restricted-role gate for verifier-only identities', async () => {
    writeStoredToken('tok-verifier');
    const { calls } = mockHost(
      routes({
        'GET /api/health': {
          body: { ok: true, role: 'verifier', roles: ['verifier'], member_id: 'Vera', version: '3.3.0' },
        },
      }),
    );
    renderWorkspace();
    expect(await screen.findByText('当前身份无权访问证明工作台')).toBeInTheDocument();
    expect(calls.some((call) => call.path === '/api/research/projects')).toBe(false);
    expect(calls.some((call) => call.path.startsWith('/api/tasks/'))).toBe(false);
  });

  it('gates anonymous visitors without calling the project, task or closeout APIs', async () => {
    const { calls } = mockHost(routes());
    renderWorkspace();
    expect(await screen.findByText('登录后进入证明工作台')).toBeInTheDocument();
    expect(calls.some((call) => call.path === '/api/research/projects')).toBe(false);
    expect(calls.some((call) => call.path.startsWith('/api/tasks/'))).toBe(false);
    expect(calls.some((call) => call.path.includes('/api/research/closeout/'))).toBe(false);
  });

  it('reports an unknown project id without inventing data', async () => {
    writeStoredToken('tok-prover');
    mockHost(routes());
    renderWorkspace('/projects/not-a-project');
    expect(await screen.findByRole('heading', { name: '未找到该项目' })).toBeInTheDocument();
    expect(screen.queryByText(/可领数：/)).not.toBeInTheDocument();
  });

  it('degrades explorations independently when the Host omits the REST explorations route', async () => {
    writeStoredToken('tok-prover');
    mockHost(
      routes({
        [`GET ${explorationsPath}`]: { status: 404, body: { error: 'not found' } },
      }),
    );
    renderWorkspace();
    expect(await screen.findByText(/探索工单服务暂不可用/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '重试读取探索工单' })).toBeInTheDocument();
    expect(await screen.findByText(/lemma open-one/)).toBeInTheDocument();
  });

  it('enforces allowed_work_types for exploration-only bindings and hides proof claim guidance', async () => {
    writeStoredToken('tok-prover');
    const expOnlyCatalog: ResearchProjectCatalog = {
      ...catalog,
      projects: [
        {
          ...project,
          task_bindings: [{ ...project.task_bindings[0], allowed_work_types: ['exploration'] }],
        },
      ],
    };
    mockHost(routes({ 'GET /api/research/projects': { body: expOnlyCatalog } }));
    renderWorkspace();
    expect(await screen.findByText(/当前项目绑定未允许证明节点领取/)).toBeInTheDocument();
    expect(screen.queryByText(/claim_next_node/)).not.toBeInTheDocument();
    expect(screen.getByText(/claim_next_exploration/)).toBeInTheDocument();
    expect(await screen.findByText('#21')).toBeInTheDocument();
  });

  it('skips fetching explorations for proof-only bindings', async () => {
    writeStoredToken('tok-prover');
    const proofOnlyCatalog: ResearchProjectCatalog = {
      ...catalog,
      projects: [
        {
          ...project,
          task_bindings: [{ ...project.task_bindings[0], allowed_work_types: ['proof'] }],
        },
      ],
    };
    const { calls } = mockHost(routes({ 'GET /api/research/projects': { body: proofOnlyCatalog } }));
    renderWorkspace();
    expect(await screen.findByText(/lemma open-one/)).toBeInTheDocument();
    expect(calls.some((call) => call.path.includes('/explorations'))).toBe(false);
    expect(screen.queryByText(/探索工单（Researcher）/)).not.toBeInTheDocument();
  });

  it('filters subtree node_scope and disables whole-task auto-claim guidance', async () => {
    writeStoredToken('tok-prover');
    const scopedCatalog: ResearchProjectCatalog = {
      ...catalog,
      projects: [
        {
          ...project,
          task_bindings: [{ ...project.task_bindings[0], node_scope: ['leaf-open'] }],
        },
      ],
    };
    mockHost(routes({ 'GET /api/research/projects': { body: scopedCatalog } }));
    renderWorkspace();
    expect(await screen.findByText(/当前为子树范围绑定，禁止整题自动领取/)).toBeInTheDocument();
    expect(await screen.findByText('超出当前项目节点范围')).toBeInTheDocument();
    expect(await screen.findByText(/已省略 1 个超出当前 node_scope 子树范围的开放节点/)).toBeInTheDocument();
    expect(screen.queryByText(/claim_next_exploration/)).not.toBeInTheDocument();
    expect(screen.queryByText(/claim_next_node/)).not.toBeInTheDocument();
  });

  it('shows truncation hint, collapsible long direction, and paused claim notice', async () => {
    writeStoredToken('tok-planner');
    const longDir = 'D'.repeat(300);
    const pausedCatalog: ResearchProjectCatalog = {
      ...catalog,
      projects: [{ ...project, status: 'paused' }],
    };
    mockHost(
      routes({
        'GET /api/health': {
          body: { ok: true, role: 'planner', roles: ['planner'], member_id: 'PlanA', version: '3.3.0' },
        },
        'GET /api/research/projects': { body: pausedCatalog },
        [`GET ${closeoutPath}`]: {
          body: {
            scoped_to_member: false,
            truncated: true,
            deliveries: [{ ...closeout.deliveries[0], direction: longDir }],
          },
        },
      }),
    );
    renderWorkspace();
    expect(await screen.findByText(/当前交付回执列表已截断/)).toBeInTheDocument();
    expect(screen.getByText(/展开全文/)).toBeInTheDocument();
    expect((await screen.findAllByText(/停止新领取/)).length).toBeGreaterThan(0);
    expect(
      screen.getByText('项目已暂停/归档或绑定未启用，当前仅支持只读查看。'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '通过' })).not.toBeInTheDocument();
  });

  it('opens the WorkbenchPage explorations tab directly when ?tab=explorations is provided', async () => {
    writeStoredToken('tok-prover');
    mockHost(routes());
    renderWorkspace('/workbench/L-task-a?tab=explorations');
    const tab = await screen.findByRole('tab', { name: /探索工单/ });
    expect(tab).toHaveAttribute('aria-selected', 'true');
  });

  it('allows resolving disputed deliveries to accepted or repair and sends expected_review_version', async () => {
    writeStoredToken('tok-planner');
    const { calls } = mockHost(
      routes({
        'GET /api/health': {
          body: { ok: true, role: 'planner', roles: ['planner'], member_id: 'PlanA', version: '3.3.0' },
        },
        [`GET ${closeoutPath}`]: {
          body: {
            scoped_to_member: false,
            has_more: false,
            next_after_delivery_id: null,
            deliveries: [
              {
                ...closeout.deliveries[0],
                status: 'disputed',
                review_version: 2,
                direction_sha256: 'a'.repeat(64),
              },
            ],
          },
        },
      }),
    );
    renderWorkspace();

    expect(await screen.findByRole('button', { name: '通过' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '退修' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '争议' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '退修' }));
    await waitFor(() => {
      const posted = calls.filter((call) => call.path === '/api/research/closeout/deliveries/decision');
      expect(posted).toHaveLength(1);
      expect(posted[0].body).toEqual({
        delivery_id: 11,
        epoch: 2,
        action: 'repair',
        expected_status: 'disputed',
        expected_review_version: 2,
      });
    });
  });

  it('hides closeout decision and retract buttons when project is archived or binding is disabled', async () => {
    writeStoredToken('tok-planner');
    const archivedCatalog: ResearchProjectCatalog = {
      ...catalog,
      projects: [{ ...project, status: 'archived' }],
    };

    mockHost(
      routes({
        'GET /api/health': {
          body: { ok: true, role: 'planner', roles: ['planner'], member_id: 'ada', version: '3.3.0' },
        },
        'GET /api/research/projects': { body: archivedCatalog },
      }),
    );
    const archivedView = renderWorkspace();
    expect(
      await screen.findByText('项目已暂停/归档或绑定未启用，当前仅支持只读查看。'),
    ).toBeInTheDocument();
    expect(await screen.findByText(/交付 #11/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '通过' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '退修' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '争议' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '撤回' })).not.toBeInTheDocument();
    expect(screen.queryByText('已获授权复核')).not.toBeInTheDocument();
    archivedView.unmount();

    const disabledBindingCatalog: ResearchProjectCatalog = {
      ...catalog,
      projects: [
        {
          ...project,
          task_bindings: [{ ...project.task_bindings[0], enabled: false }],
        },
      ],
    };
    mockHost(
      routes({
        'GET /api/health': {
          body: { ok: true, role: 'planner', roles: ['planner'], member_id: 'ada', version: '3.3.0' },
        },
        'GET /api/research/projects': { body: disabledBindingCatalog },
      }),
    );
    renderWorkspace();
    expect(
      await screen.findByText('项目已暂停/归档或绑定未启用，当前仅支持只读查看。'),
    ).toBeInTheDocument();
    expect(await screen.findByText(/交付 #12/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '通过' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '撤回' })).not.toBeInTheDocument();
  });

  it('loads additional closeout delivery pages via after_delivery_id cursor and deduplicates', async () => {
    writeStoredToken('tok-planner');
    const page2Path = `${closeoutPath}&after_delivery_id=12`;
    const { calls } = mockHost(
      routes({
        'GET /api/health': {
          body: { ok: true, role: 'planner', roles: ['planner'], member_id: 'PlanA', version: '3.3.0' },
        },
        [`GET ${closeoutPath}`]: {
          body: {
            ...closeout,
            scoped_to_member: false,
            has_more: true,
            next_after_delivery_id: 12,
          },
        },
        [`GET ${page2Path}`]: {
          body: {
            scoped_to_member: false,
            has_more: false,
            next_after_delivery_id: null,
            deliveries: [
              closeout.deliveries[1],
              {
                ...closeout.deliveries[0],
                delivery_id: 15,
                work_id: 9,
                direction: 'C',
                status: 'accepted',
              },
            ],
          },
        },
      }),
    );
    renderWorkspace();

    const loadMore = await screen.findByRole('button', { name: '加载更多交付回执' });
    expect(screen.queryByText(/当前交付回执列表已截断/)).not.toBeInTheDocument();
    fireEvent.click(loadMore);

    expect(await screen.findByText(/交付 #15/)).toBeInTheDocument();
    expect(screen.getAllByText(/交付 #12/)).toHaveLength(1);
    expect(screen.queryByRole('button', { name: '加载更多交付回执' })).not.toBeInTheDocument();
    expect(calls.some((call) => call.path === page2Path)).toBe(true);
  });

  it('includes descendants of node_scope roots for open proof nodes and exploration orders', async () => {
    writeStoredToken('tok-prover');
    const subtreeCatalog: ResearchProjectCatalog = {
      ...catalog,
      projects: [
        {
          ...project,
          task_bindings: [{ ...project.task_bindings[0], node_scope: ['branch-a'] }],
        },
      ],
    };
    const subtreeTask = {
      ...task,
      nodes: [
        { node_id: 'root', parent_node_id: null, status: 'DECOMPOSED', statement: 'root', depends_on: [] },
        { node_id: 'branch-a', parent_node_id: 'root', status: 'DECOMPOSED', statement: 'branch-a', depends_on: [] },
        { node_id: 'leaf-a', parent_node_id: 'branch-a', status: 'OPEN', statement: 'lemma inside-subtree', depends_on: [] },
        { node_id: 'branch-b', parent_node_id: 'root', status: 'DECOMPOSED', statement: 'branch-b', depends_on: [] },
        { node_id: 'leaf-b', parent_node_id: 'branch-b', status: 'OPEN', statement: 'lemma outside-subtree', depends_on: [] },
      ],
    };
    const subtreeExplorations = {
      orders: [
        { ...explorations.orders[0], work_id: 31, node_id: 'leaf-a', direction: 'inside branch-a' },
        { ...explorations.orders[1], work_id: 32, node_id: 'leaf-b', direction: 'outside branch-a' },
      ],
      events: [],
    };
    mockHost(
      routes({
        'GET /api/research/projects': { body: subtreeCatalog },
        'GET /api/tasks/L-task-a?include_proofs=0': { body: subtreeTask },
        [`GET ${explorationsPath}`]: { body: subtreeExplorations },
      }),
    );
    renderWorkspace();

    expect(await screen.findByText(/lemma inside-subtree/)).toBeInTheDocument();
    expect(screen.queryByText(/lemma outside-subtree/)).not.toBeInTheDocument();
    expect(screen.getByText(/已省略 1 个超出当前 node_scope 子树范围的开放节点/)).toBeInTheDocument();
    expect((await screen.findAllByText(/所列节点或其同任务后代子树内/)).length).toBeGreaterThan(0);

    const insideRow = (await screen.findByText('#31')).closest('li')!;
    const outsideRow = (await screen.findByText('#32')).closest('li')!;
    expect(insideRow.textContent).not.toContain('超出当前项目节点范围');
    expect(outsideRow.textContent).toContain('超出当前项目节点范围');
  });

  it('does not flag exploration orders as out of scope before task nodes finish loading', async () => {
    writeStoredToken('tok-prover');
    const subtreeCatalog: ResearchProjectCatalog = {
      ...catalog,
      projects: [
        {
          ...project,
          task_bindings: [{ ...project.task_bindings[0], node_scope: ['branch-a'] }],
        },
      ],
    };
    let resolveTask!: (res: Response) => void;
    const taskPromise = new Promise<Response>((resolve) => {
      resolveTask = resolve;
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = new URL(String(input), 'http://localhost');
        if (url.pathname === '/api/web/bootstrap') {
          return new Response(JSON.stringify({ github_enabled: false, tokenless_workbench: false }), { status: 200 });
        }
        if (url.pathname === '/api/health') {
          return new Response(JSON.stringify({ ok: true, role: 'prover', roles: ['prover'], member_id: 'ada', version: '3.3.0' }), { status: 200 });
        }
        if (url.pathname === '/api/runtime') {
          return new Response(JSON.stringify({ github_login: false, version: '3.3.0' }), { status: 200 });
        }
        if (url.pathname === '/api/research/projects') {
          return new Response(JSON.stringify(subtreeCatalog), { status: 200 });
        }
        if (url.pathname === '/api/tasks/L-task-a') {
          return taskPromise;
        }
        if (url.pathname === '/api/tasks/L-task-a/explorations') {
          return new Response(
            JSON.stringify({
              orders: [
                { ...explorations.orders[0], work_id: 31, node_id: 'leaf-a', direction: 'inside branch-a' },
                { ...explorations.orders[1], work_id: 32, node_id: 'leaf-b', direction: 'outside branch-a' },
              ],
              events: [],
            }),
            { status: 200 },
          );
        }
        if (url.pathname === '/api/research/closeout/deliveries') {
          return new Response(JSON.stringify(closeout), { status: 200 });
        }
        return new Response(JSON.stringify({ error: 'not found' }), { status: 404 });
      }),
    );

    renderWorkspace();
    expect(await screen.findByText('#31')).toBeInTheDocument();
    expect(screen.getByText('#32')).toBeInTheDocument();
    expect(screen.queryByText('超出当前项目节点范围')).not.toBeInTheDocument();

    resolveTask(
      new Response(
        JSON.stringify({
          ...task,
          nodes: [
            { node_id: 'root', parent_node_id: null, status: 'DECOMPOSED', statement: 'root', depends_on: [] },
            { node_id: 'branch-a', parent_node_id: 'root', status: 'DECOMPOSED', statement: 'branch-a', depends_on: [] },
            { node_id: 'leaf-a', parent_node_id: 'branch-a', status: 'OPEN', statement: 'leaf-a', depends_on: [] },
            { node_id: 'leaf-b', parent_node_id: 'root', status: 'OPEN', statement: 'leaf-b', depends_on: [] },
          ],
        }),
        { status: 200 },
      ),
    );
    await waitFor(() => {
      expect(screen.getAllByText('超出当前项目节点范围')).toHaveLength(1);
    });
    expect(screen.getByText('#31').closest('li')!.textContent).not.toContain('超出当前项目节点范围');
    expect(screen.getByText('#32').closest('li')!.textContent).toContain('超出当前项目节点范围');
  });

  it('shows auth-failure and retryable error states when /api/health fails on the workbench', async () => {
    writeStoredToken('tok-bad');
    mockHost(
      routes({
        'GET /api/health': { status: 401, body: { error: 'unauthorized' } },
      }),
    );
    renderWorkspace();
    expect(await screen.findByRole('heading', { name: '身份鉴权失效' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '重新读取' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '清理令牌' }));
    expect(await screen.findByText('登录后进入证明工作台')).toBeInTheDocument();
  });

  it('disables sibling review actions for the same delivery while a decision is in flight', async () => {
    writeStoredToken('tok-planner');
    let resolveDecision!: (res: Response) => void;
    const decisionPromise = new Promise<Response>((resolve) => {
      resolveDecision = resolve;
    });
    const decisionCalls: unknown[] = [];
    const { fetchMock } = mockHost(
      routes({
        'GET /api/health': {
          status: 200,
          body: { ok: true, role: 'planner', roles: ['planner'], member_id: 'PlanA', version: '3.3.0' },
        },
      }),
    );
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input), 'http://localhost');
        if (init?.method === 'POST' && url.pathname === '/api/research/closeout/deliveries/decision') {
          decisionCalls.push(init.body ? JSON.parse(String(init.body)) : undefined);
          return decisionPromise;
        }
        return fetchMock(input, init);
      }),
    );

    renderWorkspace();
    const acceptBtn = await screen.findByRole('button', { name: '通过' });
    const row = within(acceptBtn.closest('li')!);
    const repairBtn = row.getByRole('button', { name: '退修' });
    const disputeBtn = row.getByRole('button', { name: '争议' });

    fireEvent.click(acceptBtn);
    await waitFor(() => expect(acceptBtn).toBeDisabled());
    expect(repairBtn).toBeDisabled();
    expect(disputeBtn).toBeDisabled();

    fireEvent.click(repairBtn);
    expect(decisionCalls).toHaveLength(1);

    resolveDecision(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    await waitFor(() => expect(acceptBtn).not.toBeDisabled());
  });
});
