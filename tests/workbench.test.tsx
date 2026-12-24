import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NodeRow, TaskDetail, TaskListItem } from '../src/api/types';
import { ConfirmProvider, ToastProvider } from '../src/components/ui';
import { SessionProvider, useSession, writeStoredToken } from '../src/core/session';
import { WorkbenchPage } from '../src/pages/WorkbenchPage';
import { mockHost, type Route as MockRoute } from './helpers';

function renderWorkbench(initialEntry = '/workbench') {
  return render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <SessionProvider>
        <ToastProvider>
          <ConfirmProvider>
            <Routes>
              <Route path="/workbench" element={<WorkbenchPage />} />
              <Route path="/workbench/:taskId" element={<WorkbenchPage />} />
            </Routes>
          </ConfirmProvider>
        </ToastProvider>
      </SessionProvider>
    </MemoryRouter>,
  );
}

function makeDeepNodes(): NodeRow[] {
  const nodes: NodeRow[] = [];
  for (let depth = 0; depth <= 8; depth += 1) {
    const leaf = depth === 8;
    nodes.push({
      node_id: `deep-${depth}`,
      parent_node_id: depth === 0 ? null : `deep-${depth - 1}`,
      status: leaf ? 'OPEN' : 'DECOMPOSED',
      statement: `lemma window_case_${depth} (n : ℕ) (h : 4 < n) :\n    ∃ p q : ℕ, p.Prime ∧ q.Prime ∧ n = p + q`,
      version: 1,
      difficulty: depth < 3 ? 'hard' : 'normal',
      min_tier: depth === 0 ? 'S' : null,
      preferred_tier: null,
      dispatch_paused: false,
      pause_reason: null,
      pause_category: null,
      glue_check: leaf ? null : 'LEAN_CHECKED',
      leaf_check: leaf ? 'UNVERIFIED' : null,
      claimed_by: null,
      contributor: null,
      lease_expires_at: null,
      depends_on: [],
      hypothesis_changes: [],
      count_counterexamples: [],
      negative_cache: [],
      planner_guidance: depth === 0 ? '先按 n mod 6 分类讨论。' : null,
    });
  }
  nodes.push(
    {
      node_id: 'deep-1-side',
      parent_node_id: 'deep-0',
      status: 'VERIFIED',
      statement: 'lemma window_side_1 : True := trivial',
      version: 1,
      difficulty: 'hard',
      leaf_check: 'LEAN_CHECKED',
      contributor: 'bob',
      depends_on: [],
    },
    {
      node_id: 'deep-2-side',
      parent_node_id: 'deep-1',
      status: 'NEEDS_REPLAN',
      statement: 'lemma window_side_2 (n : ℕ) : n = n',
      version: 3,
      difficulty: 'normal',
      leaf_check: 'COUNTEREXAMPLE_REPORTED',
      planner_guidance: '保留 hWindow 假设后重新拆分。',
      depends_on: [],
      negative_cache: [{ failure_class: 'GOAL_MISMATCH', strategy_fingerprint: 'fp-deep-2a', attempts: 2 }],
      count_counterexamples: [
        {
          failure_id: 692,
          disposition: 'PENDING',
          instance: 'n = 38',
          lhs_lower_bound: '1',
          rhs_upper_bound: '0',
          reproduction: 'by decide',
          reviewed_by: null,
          review_note: null,
        },
      ],
    },
    {
      node_id: 'deep-3-side',
      parent_node_id: 'deep-2',
      status: 'FAILED',
      statement: 'lemma window_side_3 : True := trivial',
      version: 2,
      difficulty: 'normal',
      depends_on: [],
      negative_cache: [{ failure_class: 'TACTIC_TIMEOUT', strategy_fingerprint: 'fp-deep-3', attempts: 4 }],
    },
    {
      node_id: 'deep-4-side',
      parent_node_id: 'deep-3',
      status: 'OPEN',
      statement: 'lemma window_side_4 : True := trivial',
      version: 1,
      difficulty: 'normal',
      dispatch_paused: true,
      pause_reason: '等待复核是否与 deep-4 重复',
      pause_category: 'DUPLICATE_LEMMA',
      depends_on: [],
    },
    {
      node_id: 'deep-6-side',
      parent_node_id: 'deep-5',
      status: 'OPEN',
      statement: 'lemma window_side_6 : True := trivial',
      version: 1,
      difficulty: 'hard',
      min_tier: 'S',
      preferred_tier: 'A',
      depends_on: ['deep-1-side'],
    },
    {
      node_id: 'deep-8-alt',
      parent_node_id: 'deep-7',
      status: 'LEASED',
      statement: 'lemma window_case_8_alt : True := trivial',
      version: 1,
      difficulty: 'chore',
      claimed_by: 'bob:prover-1-5e1f0c2a',
      lease_expires_at: Math.floor(Date.now() / 1000) + 1200,
      model_id: 'kimi-k3.1-pro',
      harness: 'codex',
      depends_on: [],
    },
  );
  return nodes;
}

const SAMPLE_TASKS: TaskListItem[] = [
  {
    task_id: 'L-deep-tree-069',
    module_name: 'Conjectures.Goldbach.Strong.DeepCase',
    owner_planner: 'ada',
    co_planners: ['lin'],
    status: 'ACTIVE',
    priority: 95,
    dispatch_enabled: true,
    tags: ['goldbach', 'issue-69'],
    open_nodes: 3,
    leased_nodes: 1,
    verified_leaves: 2,
    total_leaves: 6,
    needs_replan_nodes: 1,
    paused_count: 1,
  },
  {
    task_id: 'L-task-010',
    module_name: 'Conjectures.Goldbach.Weak',
    owner_planner: 'lin',
    status: 'MERGED',
    priority: 50,
    dispatch_enabled: true,
    tags: ['goldbach'],
    open_nodes: 0,
    leased_nodes: 0,
    verified_leaves: 5,
    total_leaves: 5,
    needs_replan_nodes: 0,
    paused_count: 0,
  },
  {
    task_id: 'L-task-fail',
    module_name: 'Conjectures.Collatz.Cycle',
    owner_planner: 'ada',
    status: 'MERGE_FAILED',
    priority: 30,
    dispatch_enabled: false,
    tags: ['mathlib'],
    open_nodes: 0,
    leased_nodes: 0,
    verified_leaves: 1,
    total_leaves: 2,
    needs_replan_nodes: 0,
    paused_count: 0,
  },
];

function makeDeepTaskDetail(): TaskDetail {
  return {
    ...SAMPLE_TASKS[0],
    status: 'ACTIVE',
    priority: 95,
    dispatch_enabled: true,
    tags: ['goldbach', 'issue-69'],
    backend: 'mock',
    frozen_statement: 'theorem strong_goldbach_window (n : ℕ) : True := trivial',
    shared_prelude: 'import Mathlib',
    imports: ['Mathlib'],
    merge_version: 0,
    solvability: { ready: true, tags: ['依赖就绪', '深层拆解'] },
    solvability_tags: ['依赖就绪', '深层拆解'],
    nodes: makeDeepNodes(),
    pending_proposals: [
      {
        proposal_id: 'prop_deep_1',
        target_node_id: 'deep-2-side',
        proposer_member: 'chen',
        proposer_tier: 'A',
        keep_children: [],
        child_specs: [
          { node_id: 'deep-2-side-a', statement: 'lemma window_side_2a : True := trivial', leaf_check: 'UNVERIFIED' },
        ],
        rationale: '按 n mod 4 拆分，保留 hWindow。',
        glue_check: 'MOCK_CHECKED',
      },
    ],
    recent_notes: [
      {
        note_id: 'n1',
        kind: 'planner_broadcast',
        authority: 'planner',
        author_role: 'planner',
        author_member: 'ada',
        content: '统一使用 Mathlib 4.36.0',
        task_id: 'L-deep-tree-069',
        node_id: null,
        created_at: 1730000000,
      },
    ],
    exploration: { enabled: true, max_active: 3, drafts_used: 1, draft_limit: 12, pending_decisions: 1 },
  };
}

// Exercise the same fixtures with full and proof-free task overviews.
function overviewRoutes(task: TaskDetail) {
  const path = `GET /api/tasks/${task.task_id}?include_proofs=1`;
  return {
    [path]: { body: task },
    [`GET /api/tasks/${task.task_id}?include_proofs=0`]: { body: task },
  };
}

function authRoutes(
  role: 'admin' | 'planner' | 'prover' | 'verifier',
  extra: Record<string, MockRoute> = {},
): Record<string, MockRoute> {
  const healthMap = {
    admin: { ok: true, role: 'admin', roles: ['admin', 'planner'], member_id: 'ada', planner_can_approve_replan: true },
    planner: { ok: true, role: 'planner', roles: ['planner'], member_id: 'lin', planner_can_approve_replan: true },
    prover: { ok: true, role: 'prover', roles: ['prover'], member_id: 'bob', planner_can_approve_replan: false },
    verifier: { ok: true, role: 'verifier', roles: ['verifier'], member_id: 'vera' },
  };
  return {
    'GET /api/web/bootstrap': { body: { github_enabled: false, tokenless_workbench: false } },
    'GET /api/health': { body: healthMap[role] },
    'GET /api/tasks': { body: SAMPLE_TASKS },
    'GET /api/tasks/L-deep-tree-069?include_proofs=0': { body: makeDeepTaskDetail() },
    ...extra,
  };
}

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('WorkbenchPage · auth gate & role boundaries', () => {
  it('blocks anonymous visitors without calling /api/tasks and unlocks on token login', async () => {
    const { calls } = mockHost({
      'GET /api/web/bootstrap': { body: { github_enabled: false, tokenless_workbench: false } },
      'GET /api/health': { body: { ok: true, role: 'prover', roles: ['prover'], member_id: 'bob' } },
      'GET /api/tasks': { body: SAMPLE_TASKS },
    });

    renderWorkbench('/workbench');
    expect(await screen.findByText('登录后进入证明工作台')).toBeInTheDocument();
    expect(calls.some((call) => call.path === '/api/tasks')).toBe(false);

    fireEvent.change(screen.getByLabelText('成员访问令牌'), { target: { value: 'pm-test-secret' } });
    fireEvent.click(screen.getByRole('button', { name: '令牌登录' }));

    expect(await screen.findByText('L-deep-tree-069')).toBeInTheDocument();
  });

  it('offers GitHub login link when github_enabled is true', async () => {
    mockHost({
      'GET /api/web/bootstrap': { body: { github_enabled: true, tokenless_workbench: false } },
    });

    renderWorkbench('/workbench');
    const link = await screen.findByRole('link', { name: '使用 GitHub 登录' });
    expect(link).toHaveAttribute('href', '/auth/github/start');
  });

  it('waits for /api/health roles before requesting /api/tasks', async () => {
    writeStoredToken('tok-verifier');
    let resolveHealth!: (response: Response) => void;
    const pendingHealth = new Promise<Response>((resolve) => {
      resolveHealth = resolve;
    });
    const calls: string[] = [];
    const json = (body: unknown) =>
      new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), 'http://localhost');
      calls.push(url.pathname + url.search);
      if (url.pathname === '/api/web/bootstrap') {
        return json({ github_enabled: false, tokenless_workbench: false });
      }
      if (url.pathname === '/api/health') return pendingHealth;
      if (url.pathname === '/api/tasks') return json([]);
      return json({});
    }));

    renderWorkbench('/workbench');
    await waitFor(() => expect(calls).toContain('/api/health'));
    await act(async () => {
      await Promise.resolve();
    });
    expect(calls.some((path) => path.startsWith('/api/tasks'))).toBe(false);

    resolveHealth(json({ ok: true, role: 'verifier', roles: ['verifier'], member_id: 'vera' }));
    expect(await screen.findByText('当前身份无权访问证明工作台')).toBeInTheDocument();
    expect(calls.some((path) => path.startsWith('/api/tasks'))).toBe(false);
  });

  it('waits for delayed /api/health without flashing the empty task directory', async () => {
    writeStoredToken('tok-prover');
    let resolveHealth!: (response: Response) => void;
    const pendingHealth = new Promise<Response>((resolve) => {
      resolveHealth = resolve;
    });
    const calls: string[] = [];
    const json = (body: unknown) =>
      new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), 'http://localhost');
      calls.push(url.pathname + url.search);
      if (url.pathname === '/api/web/bootstrap') {
        return json({ github_enabled: false, tokenless_workbench: false });
      }
      if (url.pathname === '/api/health') return pendingHealth;
      if (url.pathname === '/api/tasks') return json(SAMPLE_TASKS);
      return json({});
    }));

    renderWorkbench('/workbench');
    await waitFor(() => expect(calls).toContain('/api/health'));
    await act(async () => {
      await Promise.resolve();
    });
    expect(calls.some((path) => path.startsWith('/api/tasks'))).toBe(false);
    expect(screen.queryByText('暂无证明任务')).not.toBeInTheDocument();

    resolveHealth(json({ ok: true, role: 'prover', roles: ['prover'], member_id: 'bob' }));
    expect(await screen.findByText('L-deep-tree-069')).toBeInTheDocument();
  });

  it('shows a recoverable health card on /workbench after a failed health check', async () => {
    writeStoredToken('tok-prover');
    let failures = 1;
    mockHost(authRoutes('prover', {
      'GET /api/health': () => {
        if (failures > 0) {
          failures -= 1;
          return { status: 503, body: { error: 'health unavailable' } };
        }
        return { body: { ok: true, role: 'prover', roles: ['prover'], member_id: 'bob' } };
      },
    }));

    renderWorkbench('/workbench');
    expect(await screen.findByRole('heading', { name: '身份校验失败' })).toBeInTheDocument();
    expect(screen.queryByText('暂无证明任务')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '重试校验' }));
    expect(await screen.findByText('L-deep-tree-069')).toBeInTheDocument();
  });

  it('keeps the tokenless workbench readable for anonymous visitors', async () => {
    const { calls } = mockHost({
      'GET /api/web/bootstrap': { body: { github_enabled: false, tokenless_workbench: true } },
      'GET /api/tasks': { body: SAMPLE_TASKS },
      'GET /api/tasks/L-deep-tree-069?include_proofs=0': { body: makeDeepTaskDetail() },
    });

    renderWorkbench('/workbench');
    expect(await screen.findByText('L-deep-tree-069')).toBeInTheDocument();
    expect(calls.some((call) => call.path === '/api/health')).toBe(false);
  });

  it('does not issue 403 task reads when switching from prover to a verifier token', async () => {
    writeStoredToken('tok-prover');
    const taskAuth: Array<string | null> = [];
    const healthAuth: Array<string | null> = [];
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), 'http://localhost');
      const auth = new Headers(init?.headers).get('Authorization');
      const json = (body: unknown) =>
        new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
      if (url.pathname === '/api/web/bootstrap') {
        return json({ github_enabled: false, tokenless_workbench: false });
      }
      if (url.pathname === '/api/health') {
        healthAuth.push(auth);
        return json(
          auth === 'Bearer tok-verifier'
            ? { ok: true, role: 'verifier', roles: ['verifier'], member_id: 'vera' }
            : { ok: true, role: 'prover', roles: ['prover'], member_id: 'bob' },
        );
      }
      if (url.pathname === '/api/tasks') {
        taskAuth.push(auth);
        return json(SAMPLE_TASKS);
      }
      return json({});
    }));

    function SwitchToken() {
      const { setToken } = useSession();
      return (
        <button type="button" onClick={() => setToken('tok-verifier')}>
          switch-verifier
        </button>
      );
    }

    render(
      <MemoryRouter initialEntries={['/workbench']}>
        <SessionProvider>
          <ToastProvider>
            <ConfirmProvider>
              <SwitchToken />
              <Routes>
                <Route path="/workbench" element={<WorkbenchPage />} />
              </Routes>
            </ConfirmProvider>
          </ToastProvider>
        </SessionProvider>
      </MemoryRouter>,
    );

    expect(await screen.findByText('L-deep-tree-069')).toBeInTheDocument();
    expect(taskAuth.every((value) => value === 'Bearer tok-prover')).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: 'switch-verifier' }));
    expect(await screen.findByText('当前身份无权访问证明工作台')).toBeInTheDocument();
    await act(async () => {
      await Promise.resolve();
    });
    expect(healthAuth).toContain('Bearer tok-verifier');
    expect(taskAuth.every((value) => value === 'Bearer tok-prover')).toBe(true);
  });

  it('blocks verifier-only credentials without requesting /api/tasks', async () => {
    writeStoredToken('tok-verifier');
    const { calls } = mockHost(authRoutes('verifier'));

    renderWorkbench('/workbench');
    expect(await screen.findByText('当前身份无权访问证明工作台')).toBeInTheDocument();
    expect(calls.some((call) => call.path === '/api/tasks')).toBe(false);
  });
});

describe('WorkbenchPage · task directory & creation', () => {
  it('filters tasks by status and query, and allows Planner/Admin to create a task with CreateTaskBody', async () => {
    writeStoredToken('tok-admin');
    const createdTask: TaskDetail = {
      ...makeDeepTaskDetail(),
      task_id: 'L-new-demo',
      module_name: 'Conjectures.New.Demo',
      frozen_statement: 'theorem demo_new : True := trivial',
    };
    const { calls } = mockHost(
      authRoutes('admin', {
        'POST /api/tasks': { status: 201, body: createdTask },
        'GET /api/tasks/L-new-demo?include_proofs=0': { body: createdTask },
      }),
    );

    renderWorkbench('/workbench');
    expect(await screen.findByText('L-deep-tree-069')).toBeInTheDocument();
    expect(screen.getByText('L-task-010')).toBeInTheDocument();

    /* Status filter pill */
    const statusGroup = screen.getByRole('group', { name: '按任务状态筛选' });
    fireEvent.click(within(statusGroup).getByRole('button', { name: /已合并/ }));
    expect(screen.getByText('L-task-010')).toBeInTheDocument();
    expect(screen.queryByText('L-deep-tree-069')).not.toBeInTheDocument();

    /* Search filter */
    fireEvent.click(within(statusGroup).getByRole('button', { name: /全部/ }));
    fireEvent.change(screen.getByLabelText('搜索任务'), { target: { value: 'Collatz' } });
    expect(screen.getByText('L-task-fail')).toBeInTheDocument();
    expect(screen.queryByText('L-deep-tree-069')).not.toBeInTheDocument();

    /* Create task modal */
    fireEvent.click(screen.getByRole('button', { name: '创建任务' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText(/模块名/), { target: { value: 'Conjectures.New.Demo' } });
    fireEvent.change(within(dialog).getByLabelText(/任务 ID/), { target: { value: 'L-new-demo' } });
    fireEvent.change(within(dialog).getByLabelText(/冻结根命题/), {
      target: { value: 'theorem demo_new : True := trivial' },
    });
    fireEvent.change(within(dialog).getByLabelText(/默认导入/), {
      target: { value: 'Mathlib, Mathlib.Data.Nat.Prime.Basic' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: '创建任务' }));

    await waitFor(() => {
      const post = calls.find((call) => call.method === 'POST' && call.path === '/api/tasks');
      expect(post?.body).toMatchObject({
        task_id: 'L-new-demo',
        module_name: 'Conjectures.New.Demo',
        frozen_statement: 'theorem demo_new : True := trivial',
        imports: ['Mathlib', 'Mathlib.Data.Nat.Prime.Basic'],
        priority: 10,
        dispatch_enabled: true,
      });
    });

    /* Navigates to newly created task detail */
    expect(await screen.findByRole('heading', { level: 1, name: 'Conjectures.New.Demo' })).toBeInTheDocument();
  });

  it('hides Create Task button for Prover users', async () => {
    writeStoredToken('tok-prover');
    mockHost(authRoutes('prover'));

    renderWorkbench('/workbench');
    expect(await screen.findByText('L-deep-tree-069')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '创建任务' })).not.toBeInTheDocument();
  });
});

describe('WorkbenchPage · deep proof tree (#69) & node inspector actions', () => {
  it('shows a neutral label for a finished task without open leaves', async () => {
    const task = makeDeepTaskDetail();
    task.status = 'MERGED';
    task.solvability = { ready: false, tags: ['no_open_nodes'] };
    task.solvability_tags = ['no_open_nodes'];
    writeStoredToken('tok-admin');
    mockHost(authRoutes('admin', overviewRoutes(task)));
    renderWorkbench('/workbench/L-deep-tree-069');
    expect(await screen.findByText('无开放节点')).toHaveAttribute('data-tone', 'muted');
    expect(screen.queryByText('no_open_nodes')).toBeNull();
  });

  it('caps visual indentation at level 4 for L-deep-tree-069 (depth 8), shows +N/L<depth> badges, and renders unknown FAILED status neutrally', async () => {
    writeStoredToken('tok-admin');
    mockHost(authRoutes('admin'));

    renderWorkbench('/workbench/L-deep-tree-069');
    expect(await screen.findByRole('heading', { level: 1, name: 'Conjectures.Goldbach.Strong.DeepCase' })).toBeInTheDocument();

    const treeList = await screen.findByRole('list', {}, { timeout: 5000 });
    const rows = within(treeList).getAllByRole('listitem');

    const rowFor = (nodeId: string) =>
      rows.find((row) => within(row).queryByText(nodeId, { selector: '.wb-node-id' }) !== null);

    const deep4 = rowFor('deep-4')!;
    const deep5 = rowFor('deep-5')!;
    const deep8 = rowFor('deep-8')!;
    const deep8Alt = rowFor('deep-8-alt')!;
    const deep3Side = rowFor('deep-3-side')!;

    expect(deep4).toHaveAttribute('data-depth', '4');
    expect(deep4).toHaveAttribute('data-visual-depth', '4');

    expect(deep5).toHaveAttribute('data-depth', '5');
    expect(deep5).toHaveAttribute('data-visual-depth', '4');
    expect(within(deep5).getByText('L5 +1')).toBeInTheDocument();

    expect(deep8).toHaveAttribute('data-depth', '8');
    expect(deep8).toHaveAttribute('data-visual-depth', '4');
    expect(within(deep8).getByText('L8 +4')).toBeInTheDocument();

    expect(within(deep8).getByRole('button', { name: /第 8 级，超出缩进上限 4 级/ })).toBeInTheDocument();

    expect(deep8Alt).toHaveAttribute('data-depth', '8');
    expect(deep8Alt).toHaveAttribute('data-visual-depth', '4');
    expect(within(deep8Alt).getByText('L8 +4')).toBeInTheDocument();

    /* Unknown status FAILED must render neutrally with muted tone */
    const failedBadge = within(deep3Side).getByText('FAILED');
    expect(failedBadge).toHaveAttribute('data-tone', 'muted');

    /* Filter by PAUSED shows only deep-4-side */
    fireEvent.click(screen.getByRole('button', { name: /PAUSED/ }));
    expect(within(screen.getByRole('list')).getAllByRole('listitem')).toHaveLength(1);
    expect(within(screen.getByRole('list')).getByText('deep-4-side')).toBeInTheDocument();

    /* Filter by 含失败记录 shows deep-2-side and deep-3-side */
    fireEvent.click(screen.getByRole('button', { name: /含失败记录/ }));
    expect(within(screen.getByRole('list')).getAllByRole('listitem')).toHaveLength(2);
  });

  it('executes guidance, routing, MCP set_node_dispatch, release lease, replan, and counterexample review for Admin/Planner', async () => {
    writeStoredToken('tok-admin');
    const { calls } = mockHost(
      authRoutes('admin', {
        'POST /api/tasks/L-deep-tree-069/nodes/deep-0/guidance': {
          body: { node_id: 'deep-0', planner_guidance: '' },
        },
        'POST /api/tasks/L-deep-tree-069/nodes/deep-2-side/guidance': {
          body: { node_id: 'deep-2-side', planner_guidance: '新指引' },
        },
        'POST /api/tasks/L-deep-tree-069/nodes/deep-2-side/routing': {
          body: { node_id: 'deep-2-side', difficulty: 'hard', min_tier: 'S', preferred_tier: 'A' },
        },
        'POST /api/tasks/L-deep-tree-069/nodes/deep-2-side/replan': {
          body: { node_id: 'deep-2-side', status: 'OPEN', version: 4, children: [] },
        },
        'POST /api/tasks/L-deep-tree-069/nodes/deep-2-side/review-count-counterexample': {
          body: { node_id: 'deep-2-side', version: 3, failure_id: 692, disposition: 'DISMISSED', status: 'NEEDS_REPLAN' },
        },
        'POST /api/tasks/L-deep-tree-069/nodes/deep-8-alt/release': {
          body: { node_id: 'deep-8-alt', status: 'OPEN', released: true },
        },
        'POST /mcp': {
          body: {
            jsonrpc: '2.0',
            id: 1,
            result: {
              content: [{ type: 'text', text: JSON.stringify({ node_ids: ['deep-2-side'], paused: true, force_released: true, released_node_ids: [] }) }],
            },
          },
        },
      }),
    );

    renderWorkbench('/workbench/L-deep-tree-069');
    await screen.findByRole('heading', { level: 1, name: 'Conjectures.Goldbach.Strong.DeepCase' });

    /* Select deep-2-side */
    fireEvent.click(await screen.findByText('deep-2-side', { selector: '.wb-node-id' }, { timeout: 5000 }));
    const inspector = screen.getByLabelText('节点详检 deep-2-side');
    expect(within(inspector).getByText('保留 hWindow 假设后重新拆分。')).toBeInTheDocument();
    expect(within(inspector).getByText('非权威参考')).toBeInTheDocument();
    expect(within(inspector).getByText('GOAL_MISMATCH')).toBeInTheDocument();

    /* 1. Guidance update */
    fireEvent.click(within(inspector).getByRole('button', { name: '编辑/清除指引' }));
    let dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('tab', { name: '预览' }));
    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }));
    fireEvent.click(within(inspector).getByRole('button', { name: '编辑/清除指引' }));
    dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByLabelText(/权威数学指引/)).toHaveFocus();
    fireEvent.change(within(dialog).getByLabelText(/权威数学指引/), { target: { value: '新指引' } });
    fireEvent.click(within(dialog).getByRole('button', { name: '保存指引' }));
    await waitFor(() =>
      expect(calls).toContainEqual(
        expect.objectContaining({
          method: 'POST',
          path: '/api/tasks/L-deep-tree-069/nodes/deep-2-side/guidance',
          body: { guidance: '新指引' },
        }),
      ),
    );

    /* 2. Routing update */
    fireEvent.click(within(inspector).getByRole('button', { name: '调整路由档位' }));
    dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText(/节点难度/), { target: { value: 'hard' } });
    fireEvent.change(within(dialog).getByLabelText(/最低模型档位/), { target: { value: 'S' } });
    fireEvent.change(within(dialog).getByLabelText(/推荐模型档位/), { target: { value: 'A' } });
    fireEvent.click(within(dialog).getByRole('button', { name: '保存路由' }));
    await waitFor(() =>
      expect(calls).toContainEqual(
        expect.objectContaining({
          method: 'POST',
          path: '/api/tasks/L-deep-tree-069/nodes/deep-2-side/routing',
          body: { difficulty: 'hard', min_tier: 'S', preferred_tier: 'A' },
        }),
      ),
    );

    /* 3. Pause dispatch via MCP set_node_dispatch */
    fireEvent.click(within(inspector).getByRole('button', { name: '暂停派发' }));
    dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText(/暂停类别/), { target: { value: 'HARD_WALL' } });
    fireEvent.change(within(dialog).getByLabelText(/暂停原因/), { target: { value: '需要重新拆解' } });
    fireEvent.click(within(dialog).getByRole('switch'));
    fireEvent.click(within(dialog).getByRole('button', { name: '确认暂停' }));
    await waitFor(() => {
      const mcp = calls.find(
        (call) =>
          call.method === 'POST' &&
          call.path === '/mcp' &&
          (call.body as { params?: { name?: string } })?.params?.name === 'set_node_dispatch',
      );
      expect(mcp?.body).toMatchObject({
        method: 'tools/call',
        params: {
          name: 'set_node_dispatch',
          arguments: {
            task_id: 'L-deep-tree-069',
            node_ids: ['deep-2-side'],
            paused: true,
            category: 'HARD_WALL',
            reason: '需要重新拆解',
            force_release: true,
          },
        },
      });
    });

    /* 4. Review counterexample */
    fireEvent.click(within(inspector).getByRole('button', { name: '复核反例' }));
    dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText(/裁决结论/), { target: { value: 'dismiss' } });
    fireEvent.change(within(dialog).getByLabelText(/复核说明/), { target: { value: '38 = 7 + 31 成立' } });
    fireEvent.click(within(dialog).getByRole('button', { name: '驳回反例' }));
    await waitFor(() =>
      expect(calls).toContainEqual(
        expect.objectContaining({
          method: 'POST',
          path: '/api/tasks/L-deep-tree-069/nodes/deep-2-side/review-count-counterexample',
          body: { failure_id: 692, decision: 'dismiss', review_note: '38 = 7 + 31 成立' },
        }),
      ),
    );

    /* 5. Replan node */
    fireEvent.click(within(inspector).getByRole('button', { name: '重规划节点' }));
    dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText(/新命题/), { target: { value: 'lemma v4 : True := trivial' } });
    fireEvent.click(within(dialog).getByRole('button', { name: '执行重规划' }));
    await waitFor(() =>
      expect(calls).toContainEqual(
        expect.objectContaining({
          method: 'POST',
          path: '/api/tasks/L-deep-tree-069/nodes/deep-2-side/replan',
          body: { new_statement: 'lemma v4 : True := trivial' },
        }),
      ),
    );

    /* 6. Force release lease on LEASED node deep-8-alt via useConfirm() */
    fireEvent.click(screen.getByText('deep-8-alt', { selector: '.wb-node-id' }));
    const leasedInspector = screen.getByLabelText('节点详检 deep-8-alt');
    fireEvent.click(within(leasedInspector).getByRole('button', { name: '强制释放租约' }));
    dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: '确认强制释放' }));
    /* 7. Clear guidance and resume already-paused node deep-4-side */
    fireEvent.click(screen.getByText('deep-0', { selector: '.wb-node-id' }));
    const rootInspector = screen.getByLabelText('节点详检 deep-0');
    fireEvent.click(within(rootInspector).getByRole('button', { name: '编辑/清除指引' }));
    dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: '清除指引' }));
    await waitFor(() =>
      expect(calls).toContainEqual(
        expect.objectContaining({
          method: 'POST',
          path: '/api/tasks/L-deep-tree-069/nodes/deep-0/guidance',
          body: { guidance: '' },
        }),
      ),
    );

    fireEvent.click(screen.getByText('deep-4-side', { selector: '.wb-node-id' }));
    const pausedInspector = screen.getByLabelText('节点详检 deep-4-side');
    expect(within(pausedInspector).getByText('等待复核是否与 deep-4 重复')).toBeInTheDocument();
    fireEvent.click(within(pausedInspector).getByRole('button', { name: '恢复派发' }));
    dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: '确认恢复' }));
    await waitFor(() =>
      expect(calls).toContainEqual(
        expect.objectContaining({
          method: 'POST',
          path: '/mcp',
          body: expect.objectContaining({
            params: expect.objectContaining({
              name: 'set_node_dispatch',
              arguments: { task_id: 'L-deep-tree-069', node_ids: ['deep-4-side'], paused: false },
            }),
          }),
        }),
      ),
    );
  });

  it('gates Planner/Admin node controls away from Prover accounts', async () => {
    writeStoredToken('tok-prover');
    mockHost(authRoutes('prover'));

    renderWorkbench('/workbench/L-deep-tree-069');
    await screen.findByRole('heading', { level: 1, name: 'Conjectures.Goldbach.Strong.DeepCase' });
    fireEvent.click(await screen.findByText('deep-2-side', { selector: '.wb-node-id' }, { timeout: 5000 }));

    const inspector = screen.getByLabelText('节点详检 deep-2-side');
    expect(within(inspector).queryByRole('button', { name: /指引/ })).not.toBeInTheDocument();
    expect(within(inspector).queryByRole('button', { name: '调整路由档位' })).not.toBeInTheDocument();
    expect(within(inspector).queryByRole('button', { name: '暂停派发' })).not.toBeInTheDocument();
    expect(within(inspector).queryByRole('button', { name: '复核反例' })).not.toBeInTheDocument();
  });
});

describe('WorkbenchPage · sub-tabs (merged, notes, proposals/policy, explorations, verifications, draft, toolkit)', () => {
  it('loads planner source only when opening the proof tab on an overview-only Host', async () => {
    writeStoredToken('tok-admin');
    const full = '/api/tasks/L-deep-tree-069?include_proofs=1';
    const { calls } = mockHost(authRoutes('admin', {
      [full]: { body: { ...makeDeepTaskDetail(), merged_source: 'example : True := trivial' } },
    }));
    renderWorkbench('/workbench/L-deep-tree-069');
    const tab = await screen.findByRole('tab', { name: /合并证明/ });
    expect(calls.some((call) => call.path === full)).toBe(false);
    fireEvent.click(tab);
    expect(await screen.findByRole('button', { name: '下载 .lean' })).toBeInTheDocument();
    expect(calls.filter((call) => call.path === full)).toHaveLength(1);
  });

  it('renders merged proof with LeanCode & download, and handles 403 calmly', async () => {
    writeStoredToken('tok-admin');
    mockHost(
      authRoutes('admin', {
        'GET /api/tasks/L-deep-tree-069/merged': {
          body: { status: 'MERGED', merged_source: 'theorem strong_goldbach : True := trivial', merge_error: null },
        },
      }),
    );

    const { unmount } = renderWorkbench('/workbench/L-deep-tree-069');
    fireEvent.click(await screen.findByRole('tab', { name: /合并证明/ }));

    expect(await screen.findByRole('button', { name: '下载 .lean' })).toBeInTheDocument();
    expect(within(screen.getByRole('tabpanel')).getByText(/strong_goldbach/)).toBeInTheDocument();
    unmount();

    /* Non-planner 403 renders calm permission banner */
    writeStoredToken('tok-prover');
    mockHost(
      authRoutes('prover', {
        'GET /api/tasks/L-deep-tree-069/merged': {
          status: 403,
          body: { error: '只有 Planner 或管理员可以查看合并证明' },
        },
      }),
    );
    renderWorkbench('/workbench/L-deep-tree-069');
    fireEvent.click(await screen.findByRole('tab', { name: /合并证明/ }));
    expect(await screen.findByText('当前身份无权查看完整合并源码')).toBeInTheDocument();
  });

  it('uses the timeline count when refreshing and switching tasks (#104)', async () => {
    writeStoredToken('tok-prover');
    const task = makeDeepTaskDetail();
    const note = task.recent_notes![0];
    const notes = Array.from({ length: 20 }, (_, index) => ({ ...note, note_id: index }));
    const { task_id, module_name } = SAMPLE_TASKS[1];
    const next = { ...task, task_id, module_name, recent_notes: undefined, pending_proposals: undefined };
    const { calls } = mockHost(authRoutes('prover', {
      ...overviewRoutes({ ...task, recent_notes: [] }),
      ...overviewRoutes(next),
      'GET /api/tasks/L-deep-tree-069/notes': () => ({ body: { notes } }),
      'GET /api/tasks/L-task-010/notes': { body: [] },
    }));

    renderWorkbench('/workbench/L-deep-tree-069');
    const tab = await screen.findByRole('tab', { name: '笔记与公告' });
    expect(screen.getByRole('tab', { name: '探索工单' })).toBeVisible();
    expect(calls.some(({ path }) => /\/notes|\/explorations|\/mcp/.test(path))).toBe(false);
    fireEvent.click(tab);
    expect(await screen.findByText('时间线（20）')).toBeVisible();
    expect(tab).toHaveAccessibleName('笔记与公告 20');

    notes.pop();
    fireEvent.click(screen.getByRole('button', { name: '刷新' }));
    expect(await screen.findByText('时间线（19）')).toBeVisible();
    expect(tab).toHaveAccessibleName('笔记与公告 19');
    notes.pop();
    fireEvent.click(screen.getByRole('button', { name: '刷新任务' }));
    expect(await screen.findByText('时间线（18）')).toBeVisible();
    expect(tab).toHaveAccessibleName('笔记与公告 18');
    expect(calls.filter(({ path }) => path.endsWith('/notes'))).toHaveLength(3);

    fireEvent.change(screen.getByLabelText('快速切换任务'), { target: { value: next.task_id } });
    expect(await screen.findByRole('heading', { name: next.module_name })).toBeVisible();
    expect(screen.getByRole('tab', { name: '提案与策略' })).toBeVisible();
    expect(calls.some(({ path }) => path.endsWith('L-task-010/notes') || path === '/mcp')).toBe(false);
    fireEvent.click(screen.getByRole('tab', { name: '笔记与公告' }));
    expect(await screen.findByText('时间线（0）')).toBeVisible();
    expect(screen.getByRole('tab', { name: '笔记与公告 0' })).toBeVisible();
  });

  it('keeps fallback notes uncounted and avoids MCP on a tokenless workbench', async () => {
    const task = makeDeepTaskDetail();
    const { calls } = mockHost({
      'GET /api/web/bootstrap': { body: { github_enabled: false, tokenless_workbench: true } },
      'GET /api/tasks': { body: SAMPLE_TASKS },
      ...overviewRoutes({ ...task, pending_proposals: undefined }),
      'GET /api/tasks/L-deep-tree-069/notes': { status: 503, body: { error: 'unavailable' } },
    });
    renderWorkbench('/workbench/L-deep-tree-069');
    const notes = await screen.findByRole('tab', { name: '笔记与公告' });
    fireEvent.click(notes);
    expect(await screen.findByText(/读取笔记失败/)).toBeVisible();
    expect(screen.getByText('统一使用 Mathlib 4.36.0')).toBeVisible();
    expect(notes).toHaveAccessibleName('笔记与公告');
    fireEvent.click(screen.getByRole('tab', { name: '提案与策略' }));
    expect(await screen.findByText('任务详情未提供待审批提案列表。', {}, { timeout: 5000 })).toBeVisible();
    expect(calls.some(({ path }) => path === '/mcp')).toBe(false);
  });

  it('displays the timeline and updates its count after posting a new note', async () => {
    writeStoredToken('tok-prover');
    const notes = makeDeepTaskDetail().recent_notes!;
    const { calls } = mockHost(
      authRoutes('prover', {
        'GET /api/tasks/L-deep-tree-069/notes': () => ({ body: notes }),
        'POST /api/tasks/L-deep-tree-069/notes': () => {
          const note = {
            note_id: 'n2',
            kind: 'proof_idea',
            authority: 'member',
            author_role: 'prover',
            author_member: 'bob',
            content: '尝试用 Finset.sum 拆分',
            node_id: 'deep-1',
            created_at: 1730000100,
          };
          notes.push(note);
          return { body: { ok: true, note_id: note.note_id, note } };
        },
      }),
    );

    renderWorkbench('/workbench/L-deep-tree-069');
    fireEvent.click(await screen.findByRole('tab', { name: /笔记与公告/ }));

    expect(await screen.findByText('统一使用 Mathlib 4.36.0')).toBeInTheDocument();
    /* Prover must not see planner_broadcast option */
    const kindSelect = screen.getByLabelText('笔记类型');
    expect(within(kindSelect).queryByRole('option', { name: /planner_broadcast/ })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: '预览' }));
    fireEvent.click(screen.getByRole('button', { name: '发布笔记' }));
    expect(await screen.findByText('请输入笔记内容')).toBeVisible();
    fireEvent.click(screen.getByRole('tab', { name: '编辑' }));
    fireEvent.change(screen.getByLabelText(/关联节点/), { target: { value: 'deep-1' } });
    fireEvent.change(screen.getByLabelText(/内容/), { target: { value: '尝试用 Finset.sum 拆分' } });
    fireEvent.click(screen.getByRole('tab', { name: '预览' }));
    fireEvent.click(screen.getByRole('button', { name: '发布笔记' }));

    await waitFor(() =>
      expect(calls).toContainEqual(
        expect.objectContaining({
          method: 'POST',
          path: '/api/tasks/L-deep-tree-069/notes',
          body: { kind: 'proof_idea', node_id: 'deep-1', content: '尝试用 Finset.sum 拆分' },
        }),
      ),
    );
    await waitFor(() => expect(screen.getByRole('tab', { name: '编辑' })).toHaveAttribute('aria-selected', 'true'));
    expect(screen.getByLabelText(/内容/)).toHaveValue('');
    expect(await screen.findByText('时间线（2）')).toBeVisible();
    expect(screen.getByRole('tab', { name: '笔记与公告 2' })).toBeVisible();
    expect(calls.filter(({ method, path }) => method === 'GET' && path.endsWith('/notes'))).toHaveLength(2);
  });

  it('loads only pending proposals on demand when the overview omits the queue', async () => {
    writeStoredToken('tok-admin');
    const task = makeDeepTaskDetail();
    const proposals = [{ proposal_id: 'p1', proposer_member: 'lin', target_node_id: 'deep-1', rationale: '按奇偶拆分' }];
    const { calls } = mockHost(authRoutes('admin', {
      ...overviewRoutes({ ...task, pending_proposals: undefined }),
      'POST /mcp': () => ({ body: { result: { content: [{ type: 'text', text: JSON.stringify({ proposals }) }] } } }),
    }));
    renderWorkbench('/workbench/L-deep-tree-069');
    const tab = await screen.findByRole('tab', { name: '提案与策略' });
    expect(calls.some(({ path }) => path === '/mcp')).toBe(false);
    fireEvent.click(tab);
    expect(await screen.findByText('待审批重规划提案（1）')).toBeVisible();
    expect(tab).toHaveAccessibleName('提案与策略 1');
    expect(calls.find(({ path }) => path === '/mcp')?.body).toMatchObject({
      params: { name: 'list_replan_proposals', arguments: { task_id: task.task_id, status: 'PENDING' } },
    });
    expect(screen.queryByRole('button', { name: '批准提案' })).not.toBeInTheDocument();
    proposals.pop();
    fireEvent.click(screen.getByRole('button', { name: '刷新任务' }));
    expect(await screen.findByText('待审批重规划提案（0）')).toBeVisible();
    expect(tab).toHaveAccessibleName('提案与策略 0');
  });

  it('saves native task policy without exploration settings and enables proposal review via REST for named planners', async () => {
    writeStoredToken('tok-planner');
    const task = makeDeepTaskDetail();
    let reviewAttempts = 0;
    const { calls } = mockHost(authRoutes('planner', {
      ...overviewRoutes({ ...task, pending_proposals: undefined }),
      'GET /api/web/bootstrap': { body: { github_enabled: false, capabilities: ['tasks', 'planner'] } },
      'GET /api/tasks/L-deep-tree-069/proposals?status=PENDING': {
        body: {
          task_id: 'L-deep-tree-069',
          proposals: [
            {
              proposal_id: 'prop_deep_1',
              proposer_member: 'lin',
              target_node_id: 'deep-1',
              target_version: 1,
              rationale: '按奇偶拆分',
              keep_children: ['deep-1-a'],
              shared_child_ids: ['deep-shared'],
              child_specs: [
                {
                  node_id: 'deep-1-b',
                  statement: 'theorem b : True',
                  difficulty: 'hard',
                  min_tier: 'A',
                  depends_on: ['deep-1-a'],
                },
              ],
              glue_helpers: 'lemma helper_odd : True := trivial',
              glue_proof: 'exact deep_1_b',
            },
          ],
        },
      },
      'POST /api/tasks/L-deep-tree-069/proposals/prop_deep_1/review': () => {
        reviewAttempts += 1;
        if (reviewAttempts === 1) {
          return {
            status: 422,
            body: {
              ok: false,
              error: 'glue verification failed',
              diagnostic: "unknown identifier 'deep_1_b'",
              errors: ["unknown identifier 'deep_1_b'"],
            },
          };
        }
        return {
          body: { proposal_id: 'prop_deep_1', proposal_status: 'APPROVED', status: 'DECOMPOSED' },
        };
      },
      'POST /api/tasks/L-deep-tree-069/policy': { body: { priority: 80 } },
    }));
    renderWorkbench('/workbench/L-deep-tree-069?tab=proposals');
    expect(await screen.findByText('prop_deep_1')).toBeVisible();
    expect(screen.getByText('目标 v1')).toBeVisible();
    expect(screen.getByText('deep-shared')).toBeVisible();
    expect(screen.getByText('辅助引理（glue_helpers）')).toBeVisible();
    expect(screen.getByText('胶水证明（glue_proof）')).toBeVisible();
    expect(document.body.textContent).toContain('helper_odd');
    expect(document.body.textContent).toContain('exact deep_1_b');
    expect(calls.some(({ path }) => path === '/mcp')).toBe(false);
    expect(screen.queryByLabelText(/探索并行上限/)).toBeNull();

    // Approve modal hides reject-only small_case/counterexample fields and surfaces 422 Lean diagnostic.
    fireEvent.click(screen.getByRole('button', { name: '批准提案' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).queryByLabelText(/小例核验记录/)).toBeNull();
    expect(within(dialog).queryByLabelText(/反例记录/)).toBeNull();
    fireEvent.change(within(dialog).getByLabelText(/审批说明/), { target: { value: 'v4 原生审批' } });
    fireEvent.click(within(dialog).getByRole('button', { name: '确认批准' }));
    expect(await within(dialog).findByText("unknown identifier 'deep_1_b'")).toBeVisible();

    // Retry succeeds cleanly.
    fireEvent.click(within(dialog).getByRole('button', { name: '确认批准' }));
    await waitFor(() =>
      expect(calls).toContainEqual(
        expect.objectContaining({
          method: 'POST',
          path: '/api/tasks/L-deep-tree-069/proposals/prop_deep_1/review',
          body: { decision: 'approve', review_note: 'v4 原生审批' },
        }),
      ),
    );
    fireEvent.change(screen.getByLabelText(/优先级/), { target: { value: '80' } });
    fireEvent.click(screen.getByRole('button', { name: '保存任务策略' }));
    await waitFor(() => expect(calls.some(({ path }) => path.endsWith('/policy'))).toBe(true));
    const body = calls.find(({ path }) => path.endsWith('/policy'))?.body;
    expect(body).toMatchObject({ priority: 80, dispatch_enabled: expect.any(Boolean) });
    expect(body).not.toHaveProperty('exploration_enabled');
    expect(body).not.toHaveProperty('exploration_active_limit');
    expect(body).not.toHaveProperty('exploration_draft_limit');
  });

  it('keeps proposals read-only when bootstrap capabilities omit planner', async () => {
    writeStoredToken('tok-admin');
    mockHost(authRoutes('admin', {
      'GET /api/web/bootstrap': { body: { github_enabled: false, capabilities: ['tasks', 'mcp'] } },
    }));
    renderWorkbench('/workbench/L-deep-tree-069?tab=proposals');
    expect(await screen.findByText('prop_deep_1')).toBeVisible();
    expect(screen.queryByRole('button', { name: '批准提案' })).toBeNull();
    expect(screen.getByText('站点暂不支持审批')).toBeVisible();
  });

  it('shows attribution without scores and skips unavailable workbench endpoints', async () => {
    writeStoredToken('tok-prover');
    const { calls } = mockHost(authRoutes('prover', {
      'GET /api/web/bootstrap': { body: { github_enabled: false, capabilities: ['tasks', 'planner', 'mcp'] } },
      'GET /api/tasks/L-deep-tree-069/credits': {
        body: {
          contributors: [
            { contributor: 'Ada', model_id: 'model-a', model_family: 'a', harness: 'Agent', harness_version: null, verified_leaves: 3, decompositions: 2 },
            { contributor: 'Ada', model_id: 'model-b', model_family: 'b', harness: 'Agent', harness_version: '2', verified_leaves: 1, decompositions: 0 },
          ],
          attribution_markdown: 'Attribution example',
        },
      },
    }));
    renderWorkbench('/workbench/L-deep-tree-069?tab=explorations');
    const tab = await screen.findByRole('tab', { name: '任务贡献' });
    expect(screen.queryByRole('tab', { name: /探索工单|草稿验证/ })).toBeNull();
    expect(screen.getByRole('tab', { name: /证明树/ })).toHaveAttribute('aria-selected', 'true');
    fireEvent.click(tab);
    expect(await screen.findByText('Attribution example')).toBeVisible();
    expect(screen.getAllByText('Ada')).toHaveLength(2);
    expect(screen.getByText('Agent 2')).toBeVisible();
    expect(screen.queryByText('总分')).toBeNull();
    expect(calls.some(({ path }) => /\/(explorations|verifications)/.test(path))).toBe(false);
  });

  it('approves proposals when allowed and updates task policy', async () => {
    writeStoredToken('tok-admin');
    const { calls } = mockHost(
      authRoutes('admin', {
        'POST /api/tasks/L-deep-tree-069/proposals/prop_deep_1/review': {
          body: { proposal_id: 'prop_deep_1', status: 'APPROVED', decision: 'approve', children: ['deep-2-side-a'] },
        },
        'POST /api/tasks/L-deep-tree-069/policy': {
          body: { task_id: 'L-deep-tree-069', priority: 80, dispatch_enabled: true, tags: ['goldbach', 'v2'] },
        },
      }),
    );

    renderWorkbench('/workbench/L-deep-tree-069');
    fireEvent.click(await screen.findByRole('tab', { name: /提案与策略/ }));

    expect(await screen.findByText('prop_deep_1')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: '提案与策略 1' })).toBeVisible();
    expect(calls.some(({ path }) => path === '/mcp')).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: '批准提案' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText(/审批说明/), { target: { value: '拆解合理' } });
    fireEvent.click(within(dialog).getByRole('button', { name: '确认批准' }));

    await waitFor(() =>
      expect(calls).toContainEqual(
        expect.objectContaining({
          method: 'POST',
          path: '/api/tasks/L-deep-tree-069/proposals/prop_deep_1/review',
          body: { decision: 'approve', review_note: '拆解合理' },
        }),
      ),
    );

    /* Save policy */
    fireEvent.change(screen.getByLabelText(/优先级/), { target: { value: '80' } });
    fireEvent.change(screen.getByLabelText(/任务标签/), { target: { value: 'goldbach, v2' } });
    fireEvent.click(screen.getByRole('button', { name: '保存任务策略' }));

    await waitFor(() => {
      const post = calls.find((call) => call.method === 'POST' && call.path === '/api/tasks/L-deep-tree-069/policy');
      expect(post?.body).toMatchObject({
        priority: 80,
        tags: ['goldbach', 'v2'],
        expected_tags: ['goldbach', 'issue-69'],
      });
      // Unchanged exploration fields must be omitted so pure-Rust v4 Hosts do not reject with 501.
      const body = post?.body as Record<string, unknown>;
      expect(body).not.toHaveProperty('exploration_enabled');
      expect(body).not.toHaveProperty('exploration_active_limit');
      expect(body).not.toHaveProperty('exploration_draft_limit');
    });
  });

  it('hides proposal review buttons when planner_can_approve_replan is false', async () => {
    writeStoredToken('tok-planner');
    mockHost({
      'GET /api/web/bootstrap': { body: { github_enabled: false, tokenless_workbench: false } },
      'GET /api/health': {
        body: { ok: true, role: 'planner', roles: ['planner'], member_id: 'lin', planner_can_approve_replan: false },
      },
      'GET /api/tasks': { body: SAMPLE_TASKS },
      'GET /api/tasks/L-deep-tree-069?include_proofs=0': { body: makeDeepTaskDetail() },
    });

    renderWorkbench('/workbench/L-deep-tree-069');
    fireEvent.click(await screen.findByRole('tab', { name: /提案与策略/ }));

    expect(await screen.findByText('prop_deep_1')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '批准提案' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '驳回提案' })).not.toBeInTheDocument();
  });

  it('lists explorations safely as plain text and lets Admin adopt a candidate after confirmation', async () => {
    writeStoredToken('tok-admin');
    const { calls } = mockHost(
      authRoutes('admin', {
        'GET /api/tasks/L-deep-tree-069/explorations?limit=50': {
          body: {
            untrusted_data_delimiter: 'untrusted_peer_data',
            orders: [
              {
                work_id: 11,
                status: 'OPEN',
                node_id: 'deep-1',
                version: 1,
                direction: '按奇偶拆分',
                delegated_by: 'ada',
                planner_agent: 'ada:planner',
                minutes: 5,
                tokens_used: 0,
              },
              {
                work_id: 12,
                status: 'CANDIDATE',
                node_id: 'deep-3-side',
                version: 2,
                direction: '分段 decide 方案',
                delegated_by: 'ada',
                planner_agent: 'ada:planner',
                operator: 'bob',
                agent: 'bob:research',
                minutes: 25,
                tokens_used: 9000,
              },
            ],
            events: [
              {
                event_id: 3,
                work_id: 12,
                kind: 'candidate',
                operator: 'bob',
                agent: 'bob:research',
                content: '<untrusted_peer_data>\n<script>alert("xss")</script>lemma safe : True := trivial\n</untrusted_peer_data>',
              },
            ],
          },
        },
        'POST /api/admin/explorations/12/candidates/3/adopt': {
          body: { ok: true, adopted: true },
        },
      }),
    );

    renderWorkbench('/workbench/L-deep-tree-069');
    fireEvent.click(await screen.findByRole('tab', { name: /探索工单/ }));

    expect(await screen.findByText(/lemma safe : True := trivial/)).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: '探索工单 2' })).toBeVisible();
    expect(screen.getByText('探索工单（2）')).toBeVisible();
    expect(screen.getByText('待裁决障碍').parentElement).toHaveTextContent('待裁决障碍1');
    const order = screen.getByRole('article', { name: '工单 #12 CANDIDATE' });
    expect(order).toHaveTextContent('25 分钟 · 已申报 Token');
    expect(order).toHaveTextContent('分段 decide 方案');
    fireEvent.click(within(order).getByRole('button', { name: '筛选事件' }));
    expect(within(order).getByRole('button', { name: '取消筛选' })).toBeInTheDocument();
    /* Ensure script tag was rendered as inert plain text, never injected as DOM <script> */
    expect(document.querySelector('script')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '采纳候选' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: '确认采纳' }));

    await waitFor(() =>
      expect(calls).toContainEqual(
        expect.objectContaining({
          method: 'POST',
          path: '/api/admin/explorations/12/candidates/3/adopt',
        }),
      ),
    );
  });

  it('renders verification runs and credits in DataTables', async () => {
    writeStoredToken('tok-prover');
    mockHost(
      authRoutes('prover', {
        'GET /api/tasks/L-deep-tree-069/verifications': {
          body: [
            { run_id: 901, node_id: 'deep-1-side', tier: 'B', backend: 'lean', ok: true, duration_ms: 820, peak_rss_mb: 412, created_at: 1730000000 },
          ],
        },
        'GET /api/tasks/L-deep-tree-069/credits': {
          body: {
            members: [
              {
                member: 'ada',
                total_score: 320,
                share_pct: 64.5,
                verified_leaves: 17,
                accepted_decompositions: 4,
                assisted_handoffs: 2,
                research_events: 5,
                active_minutes: 120,
                verify_calls: 33,
                research_self_reported_tokens: 1000,
                self_reported_tokens: 50000,
              },
            ],
            attribution_markdown: '# 贡献鸣谢\n\n- ada · 17 个叶子',
          },
        },
      }),
    );

    renderWorkbench('/workbench/L-deep-tree-069');
    fireEvent.click(await screen.findByRole('tab', { name: /验证与贡献/ }));

    expect(await screen.findByText('#901')).toBeInTheDocument();
    expect(screen.getByText('820 ms')).toBeInTheDocument();
    expect(await screen.findByText('64.5%')).toBeInTheDocument();
    expect(screen.getByText(/# 贡献鸣谢/)).toBeInTheDocument();
  });

  function draftRoutes(extra: Record<string, MockRoute>) {
    const task = makeDeepTaskDetail();
    const leased = task.nodes!.find(node => node.status === 'LEASED')!;
    leased.claimed_by = 'bob';
    return authRoutes('prover', {
      'GET /api/tasks/L-deep-tree-069?include_proofs=0': { body: task },
      ...extra,
    });
  }

  it('keeps the editor available but refuses an unmatched agent lease on MCP-only remote hosts', async () => {
    writeStoredToken('tok-prover');
    const { calls } = mockHost(authRoutes('prover', {
      'GET /api/web/bootstrap': { body: { github_enabled: false, capabilities: ['tasks', 'mcp'], remote_verifier: true } },
    }));
    renderWorkbench('/workbench/L-deep-tree-069?tab=draft');
    const select = await screen.findByLabelText(/目标节点/);
    fireEvent.change(select, { target: { value: 'deep-8-alt' } });
    expect(screen.getByText(/租约属于其他成员或代理/)).toBeVisible();
    fireEvent.change(screen.getByLabelText(/草稿 Lean 代码/), { target: { value: 'by trivial' } });
    expect(screen.getByRole('button', { name: '提交草稿验证' })).toBeDisabled();
    expect(calls.some(c => c.path === '/mcp')).toBe(false);
  });

  it('shows the native compiler error once when both error fields carry it', async () => {
    writeStoredToken('tok-prover');
    const diagnostic = 'proof.lean:8:4: error: type mismatch';
    const job = { status: 'DONE', result: { ok: false, execution_class: 'PROOF_REJECTED', errors: [diagnostic], diagnostic } };
    mockHost(draftRoutes({ 'POST /mcp': { body: { result: { structuredContent: job } } } }));
    renderWorkbench('/workbench/L-deep-tree-069?tab=draft');
    fireEvent.change(await screen.findByLabelText(/草稿 Lean 代码/), { target: { value: 'by trivial' } });
    fireEvent.click(screen.getByRole('button', { name: '提交草稿验证' }));
    expect(await screen.findByText(diagnostic)).toBeVisible();
  });

  it('checks a pending Host job by ID without enqueueing the draft twice', async () => {
    writeStoredToken('tok-prover');
    const requests: Array<{ name: string; arguments: Record<string, unknown> }> = [];
    mockHost(draftRoutes({
      'POST /mcp': (init) => {
        const { params } = JSON.parse(String(init?.body));
        requests.push(params);
        if (requests.length === 2) {
          return { body: { result: { isError: true, content: [{ type: 'text', text: 'volunteer draft verifier unreachable' }] } } };
        }
        const pending = params.name === 'verify_draft';
        const job = { job_id: 'job_example', pending, result: pending ? null : { ok: true } };
        return { body: { result: { content: [{ type: 'text', text: JSON.stringify(job) }] } } };
      },
    }));
    renderWorkbench('/workbench/L-deep-tree-069');
    fireEvent.click(await screen.findByRole('tab', { name: /草稿验证/ }));
    fireEvent.change(await screen.findByLabelText(/草稿 Lean 代码/, {}, { timeout: 5000 }), { target: { value: 'by trivial' } });
    fireEvent.click(screen.getByRole('button', { name: '提交草稿验证' }));
    expect(await screen.findByText(/等待验证结果 · job_example/)).toBeInTheDocument();
    expect(screen.queryByText('编译未通过')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '查询验证结果' }));
    expect(await screen.findByRole('region', { name: '草稿验证结果' })).toHaveTextContent('等待外部验证服务');
    expect(screen.getByText(/等待验证结果 · job_example/)).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '查询验证结果' }));
    expect(await screen.findByText('编译通过')).toBeInTheDocument();
    expect(requests.map((request) => request.name)).toEqual(['verify_draft', 'get_verification_job', 'get_verification_job']);
    expect(requests[1].arguments).toEqual({ job_id: 'job_example' });
  });

  it('submits draft Lean code via MCP verify_draft and renders diagnostics', async () => {
    writeStoredToken('tok-prover');
    const { calls } = mockHost(
      draftRoutes({
        'POST /mcp': (init) => {
          const parsed = JSON.parse(String(init?.body ?? '{}')) as { params?: { arguments?: { proof_body?: string } } };
          const code = parsed.params?.arguments?.proof_body ?? '';
          const ok = !/\bsorry\b/.test(code);
          return {
            body: {
              jsonrpc: '2.0',
              id: 1,
              result: {
                content: [
                  {
                    type: 'text',
                    text: JSON.stringify({
                      ok,
                      backend: 'mock',
                      duration_ms: 420,
                      diagnostics: ok ? [] : [{ severity: 'error', line: 2, message: "declaration uses 'sorry'" }],
                    }),
                  },
                ],
              },
            },
          };
        },
      }),
    );

    renderWorkbench('/workbench/L-deep-tree-069');
    fireEvent.click(await screen.findByRole('tab', { name: /草稿验证/ }));

    fireEvent.change(await screen.findByLabelText(/草稿 Lean 代码/, {}, { timeout: 5000 }), { target: { value: 'by\n  sorry' } });
    fireEvent.click(screen.getByRole('button', { name: '提交草稿验证' }));

    expect(await screen.findByText('编译未通过')).toBeInTheDocument();
    expect(screen.getByText("declaration uses 'sorry'")).toBeInTheDocument();
    expect(screen.getByText('第 2 行')).toBeInTheDocument();

    /* Now submit a passing proof */
    fireEvent.change(screen.getByLabelText(/草稿 Lean 代码/), { target: { value: 'by\n  trivial' } });
    fireEvent.click(screen.getByRole('button', { name: '提交草稿验证' }));

    expect(await screen.findByText('编译通过')).toBeInTheDocument();
    expect(screen.getByText(/仍为未受信任草稿/)).toBeInTheDocument();
    expect(calls.some((call) => call.method === 'POST' && call.path === '/mcp')).toBe(true);
  });

  it.each([
    'built-in verifier queue retired; dispatch verification via external ProofMesh-Verifier',
    'volunteer draft verifier is not configured',
    'external verifier request failed',
    'volunteer draft verifier submit failed with HTTP 503',
  ])('shows an external-service wait state for %s', async (message) => {
    writeStoredToken('tok-prover');
    mockHost(draftRoutes({
      'POST /mcp': { body: { jsonrpc: '2.0', id: 1, result: { isError: true, content: [{ type: 'text', text: message }] } } },
    }));
    renderWorkbench('/workbench/L-deep-tree-069');
    fireEvent.click(await screen.findByRole('tab', { name: /草稿验证/ }));
    fireEvent.change(await screen.findByLabelText(/草稿 Lean 代码/), { target: { value: 'by trivial' } });
    fireEvent.click(screen.getByRole('button', { name: '提交草稿验证' }));
    expect(await screen.findByRole('region', { name: '草稿验证结果' })).toHaveTextContent('等待外部验证服务');
    expect(screen.queryByText(/编译未通过/)).not.toBeInTheDocument();
  });

  it.each([
    [503, 'Service Unavailable', true],
    [502, 'Bad Gateway', true],
    [503, 'host_maintenance', false],
  ] as const)('distinguishes a gateway outage from explicit Host errors (%d %s)', async (status, error, waiting) => {
    writeStoredToken('tok-prover');
    mockHost(draftRoutes({ 'POST /mcp': { status, body: { error } } }));
    renderWorkbench('/workbench/L-deep-tree-069');
    fireEvent.click(await screen.findByRole('tab', { name: /草稿验证/ }));
    fireEvent.change(await screen.findByLabelText(/草稿 Lean 代码/), { target: { value: 'by trivial' } });
    fireEvent.click(screen.getByRole('button', { name: '提交草稿验证' }));
    if (waiting) {
      const panel = await screen.findByRole('region', { name: '草稿验证结果' });
      expect(panel).toHaveTextContent('等待外部验证服务');
      expect(panel).toHaveTextContent(error);
    } else {
      expect((await screen.findAllByText(error)).length).toBeGreaterThan(0);
      expect(screen.queryByText('等待外部验证服务')).toBeNull();
    }
    expect(screen.queryByText(/编译未通过/)).toBeNull();
  });

  it.each([
    [{ ok: true, verified: false, trusted: false, draft_only: true, outcome: 'passed', compiler_checked: true }, '编译通过'],
    [{ ok: true, verified: true, trusted: true, diagnostics: [{ severity: 'warning', message: 'unused' }] }, '编译通过'],
    [{ execution_class: 'PROOF_REJECTED', error: 'external verifier unavailable' }, '证明未通过验证'],
    [{ execution_class: 'ENV_FAULT', error: 'volunteer draft verifier is no longer configured' }, '等待外部验证服务'],
    [{ execution_class: 'ENV_FAULT', error: 'external verifier exhausted retry attempts' }, '外部验证重试耗尽'],
    [{ execution_class: 'ENV_FAULT', error: 'Lean path not configured' }, '验证环境异常'],
    [{ execution_class: 'RESOURCE_LIMIT' }, '验证资源不足'],
    [{ outcome: 'infra_fault', compiler_checked: false }, '验证环境异常'],
    [{ execution_class: 'TRANSPORT' }, '等待外部验证服务'],
  ] as const)('matches the panel and toast for draft result %j', async (fields, label) => {
    writeStoredToken('tok-prover');
    const job = { status: 'completed', pending: false, result: { ok: false, ...fields } };
    mockHost(draftRoutes({
      'POST /mcp': { body: { result: { structuredContent: job } } },
    }));
    renderWorkbench('/workbench/L-deep-tree-069');
    fireEvent.click(await screen.findByRole('tab', { name: /草稿验证/ }));
    fireEvent.change(await screen.findByLabelText(/草稿 Lean 代码/), { target: { value: 'by trivial' } });
    fireEvent.click(screen.getByRole('button', { name: '提交草稿验证' }));
    const panel = await screen.findByRole('region', { name: '草稿验证结果' });
    expect(panel).toHaveTextContent(label);
    expect(screen.getByText(`草稿验证 · ${label}`)).toBeVisible();
    expect(screen.queryByText(/草稿编译未通过|可信验证通过/)).toBeNull();
    if (label === '编译通过') expect(panel).toHaveTextContent('仍为未受信任草稿');
  });

  it('searches toolkit catalog with only_importable, global scope, pagination, and handles available:false', async () => {
    writeStoredToken('tok-prover');
    mockHost(
      draftRoutes({
        'GET /api/toolkit/search?query=prime&limit=10&offset=0&only_importable=1&task_id=L-deep-tree-069': {
          body: {
            available: true,
            lean_toolchain: 'leanprover/lean4:v4.36.0',
            revision: '0c1d2e3f4051',
            task_id: 'L-deep-tree-069',
            entries: [
              {
                id: 'nat-prime-basics',
                kind: 'kit',
                stage: 'stable',
                summary: 'Basic facts about Nat.Prime',
                import: 'Mathlib.Data.Nat.Prime.Basic',
                symbols: ['Nat.Prime.two_le'],
                importable_in_task: true,
                verifier_ready: true,
                reuse_mode: 'direct_import',
              },
            ],
            next_offset: 10,
          },
        },
        'GET /api/toolkit/search?query=prime&limit=10&offset=10&only_importable=1&task_id=L-deep-tree-069': {
          body: {
            available: true,
            task_id: 'L-deep-tree-069',
            entries: [
              {
                id: 'prime-counting',
                kind: 'kit',
                stage: 'stable',
                summary: 'Prime counting function π(n)',
                import: 'Mathlib.NumberTheory.PrimeCounting',
                importable_in_task: true,
                reuse_mode: 'direct_import',
              },
            ],
            next_offset: null,
          },
        },
        'GET /api/toolkit/search?query=offline&limit=10&offset=0&only_importable=0': {
          body: {
            available: false,
            task_id: null,
            entries: [],
            next_offset: null,
            hint: 'No toolkit catalog is configured on this Host.',
          },
        },
      }),
    );

    renderWorkbench('/workbench/L-deep-tree-069');
    fireEvent.click(await screen.findByRole('tab', { name: /工具库检索/ }));

    /* Scoped only_importable search + pagination */
    fireEvent.change(await screen.findByLabelText('工具库关键词', {}, { timeout: 5000 }), { target: { value: 'prime' } });
    fireEvent.click(screen.getByRole('button', { name: '检索' }));

    expect(await screen.findByText('nat-prime-basics')).toBeInTheDocument();
    expect(screen.getByText('import Mathlib.Data.Nat.Prime.Basic')).toBeInTheDocument();
    expect(screen.getByText('Nat.Prime.two_le')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '下一页' }));
    expect(await screen.findByText('prime-counting')).toBeInTheDocument();

    /* Global search returning available: false */
    fireEvent.click(screen.getByLabelText(/仅当前任务可导入/));
    fireEvent.click(screen.getByLabelText(/全局检索/));
    fireEvent.change(screen.getByLabelText('工具库关键词'), { target: { value: 'offline' } });
    fireEvent.click(screen.getByRole('button', { name: '检索' }));

    expect(await screen.findByText('当前 Host 未启用离线工具库目录')).toBeInTheDocument();
    expect(screen.getByText('No toolkit catalog is configured on this Host.')).toBeInTheDocument();
  });
});
