import { fireEvent, render, screen, waitFor } from '@testing-library/react';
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

function routes(extra: Record<string, unknown> = {}) {
  return {
    'GET /api/web/bootstrap': { body: { github_enabled: false, tokenless_workbench: false } },
    'GET /api/health': {
      body: { ok: true, role: 'prover', roles: ['prover'], member_id: 'ada', version: '3.3.0' },
    },
    'GET /api/runtime': { body: { github_login: false, version: '3.3.0' } },
    'GET /api/research/projects': { body: catalog },
    'GET /api/tasks/L-task-a?include_proofs=0': { body: task },
    [`GET ${closeoutPath}`]: { body: closeout },
    ...extra,
  };
}

function renderWorkspace(path = '/projects/parity-725') {
  window.history.pushState({}, '', path);
  return render(<App />);
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('ProjectWorkbenchPage #725 E2', () => {
  it('shows open work, unknown claimable count, and peer-review actions for a member', async () => {
    writeStoredToken('tok-prover');
    const { calls } = mockHost(routes());
    renderWorkspace();

    expect(await screen.findByRole('heading', { name: 'ProofMesh #725 · Parity-Lab 1218' })).toBeInTheDocument();
    expect(await screen.findByText(/可领数：未知/)).toBeInTheDocument();
    expect(await screen.findByText('leaf-open')).toBeInTheDocument();
    expect(screen.getByText(/lemma open-one/)).toBeInTheDocument();
    expect(screen.getByText(/等待人工确认范围/)).toBeInTheDocument();
    expect(screen.queryByText(/lemma leased-one/)).not.toBeInTheDocument();
    expect(screen.getByText(/claim_next_node/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /认领|领取/ })).not.toBeInTheDocument();

    // bob's pending delivery can be reviewed by ada; ada's own repair delivery
    // only offers retraction (no self-review).
    expect(await screen.findByRole('button', { name: '通过' })).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: '通过' })).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: '退修' })).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: '争议' })).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: '撤回' })).toHaveLength(1);

    fireEvent.click(screen.getByRole('button', { name: '通过' }));
    await waitFor(() => {
      const posted = calls.filter((call) => call.path === '/api/research/closeout/deliveries/decision');
      expect(posted).toHaveLength(1);
      expect(posted[0].body).toEqual({ delivery_id: 11, epoch: 2, action: 'accepted' });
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
      expect(posted[0].body).toEqual({ delivery_id: 12, epoch: 3, action: 'retracted' });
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
    expect(await screen.findByText('leaf-open')).toBeInTheDocument();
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
});
