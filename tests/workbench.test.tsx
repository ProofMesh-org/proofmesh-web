import { act, createEvent, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useLayoutEffect } from 'react';
import { createMemoryRouter, RouterProvider, MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POLL_INTERVAL_MS } from '../src/api/config';
import { commands, reads } from '../src/api/endpoints';
import type { NodeRow, TaskDetail, TaskListItem } from '../src/api/types';
import { ConfirmProvider, ToastProvider } from '../src/components/ui';
import { SessionProvider, useSession, writeStoredToken } from '../src/core/session';
import * as treeUtils from '../src/features/workbench/utils';
import { ProposalsPolicyTab } from '../src/features/workbench/ProposalsPolicyTab';
import { WorkbenchPage } from '../src/pages/WorkbenchPage';
import { mockHost, type Route as MockRoute } from './helpers';

function renderWorkbench(initialEntry = '/workbench') {
  const router = createMemoryRouter([{
    path: '/workbench/:taskId?',
    element: (
      <SessionProvider>
        <ToastProvider>
          <ConfirmProvider><WorkbenchPage /></ConfirmProvider>
        </ToastProvider>
      </SessionProvider>
    ),
  }], { initialEntries: [initialEntry] });
  return render(<RouterProvider router={router} />);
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
      lease_epoch: 7,
      draft_lease_matches: true,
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
    server_time: Math.floor(Date.now() / 1000),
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
    ...Object.fromEntries(makeDeepTaskDetail().nodes!.map(node => [
      `GET /api/tasks/L-deep-tree-069/nodes/${node.node_id}`,
      { body: { imports: [], ...node, task_id: 'L-deep-tree-069', planner_guidance: node.planner_guidance ?? '' } },
    ])),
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
    expect(link).toHaveAttribute('href', '/auth/github/start?next=%2Fauth%2Fgithub%2Faccount%23welcome');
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
  it('folds internal tasks before counting, requests a topic and resets the directory scope', async () => {
    writeStoredToken('tok-prover');
    const topic = '/api/tasks?topic=erdos';
    const child = { ...SAMPLE_TASKS[0], task_id: 'task_child', topic: 'erdos', parent_task_id: 'L-erdos-p1' };
    const rows = [
      { ...SAMPLE_TASKS[0], task_id: 'L-erdos-p1', module_name: 'Conjectures.Erdos.P1' },
      { ...SAMPLE_TASKS[1], task_id: 'L-collatz-2' },
      child,
      { ...child, task_id: 'old-child', parent_task_id: null, tags: ['zuochai'] },
      { ...child, task_id: 'hidden-history', catalogue_archived: true },
    ];
    const { calls } = mockHost(authRoutes('prover', {
      'GET /api/tasks': { body: rows },
      ['GET ' + topic]: { body: rows },
      ['GET ' + topic + '&include_internal=true']: { body: rows },
      ['GET ' + topic + '&include_internal=true&include_archived=true']: { body: rows },
    }));
    renderWorkbench('/workbench?sort=leased-desc');
    expect(await screen.findByText('L-erdos-p1')).toBeVisible();
    expect(screen.queryByText('task_child')).toBeNull();
    expect(screen.queryByText('old-child')).toBeNull();
    expect(screen.getByRole('button', { name: '全部 2' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Erdős' }));
    expect(await screen.findByText('L-erdos-p1')).toBeVisible();
    expect(screen.queryByText('L-collatz-2')).toBeNull();
    fireEvent.click(screen.getByLabelText('显示内部拆洞子题'));
    expect(await screen.findByText('task_child')).toBeVisible();
    expect(screen.getByText('old-child')).toBeVisible();
    expect(screen.queryByText('hidden-history')).toBeNull();
    fireEvent.click(screen.getByLabelText('显示已移出目录的历史题'));
    expect(await screen.findByText('hidden-history')).toBeVisible();
    expect(calls.some(({ path }) => path === topic + '&include_internal=true&include_archived=true')).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: '清除筛选' }));
    expect(await screen.findByText('L-collatz-2')).toBeVisible();
    expect(screen.queryByText('task_child')).toBeNull();
    expect(screen.getByLabelText('任务排序')).toHaveValue('leased-desc');
  });

  it('requests hidden history when the normal directory has no archived rows', async () => {
    writeStoredToken('tok-prover');
    mockHost(authRoutes('prover', {
      'GET /api/tasks?include_archived=true': {
        body: [{ ...SAMPLE_TASKS[0], task_id: 'archived', status: 'ARCHIVED', catalogue_archived: true }],
      },
    }));
    renderWorkbench();
    expect(await screen.findByText('L-deep-tree-069')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: /已归档/ }));
    expect(await screen.findByText('archived')).toBeVisible();
    expect(screen.getByLabelText('显示已移出目录的历史题')).toBeChecked();
  });

  it('filters legacy catalogues locally only on the old unsupported-query response', async () => {
    writeStoredToken('tok-prover');
    const { calls } = mockHost(authRoutes('prover', {
      'GET /api/tasks': { body: [SAMPLE_TASKS[0], { ...SAMPLE_TASKS[2], task_id: 'task_collatz' }] },
      'GET /api/tasks?topic=collatz': { status: 400, body: { error: 'invalid task catalogue query' } },
      'GET /api/tasks?topic=erdos': { status: 403, body: { error: 'permission denied' } },
    }));
    renderWorkbench('/workbench?topic=collatz');
    expect(await screen.findByText('task_collatz')).toBeVisible();
    expect(screen.queryByText('L-deep-tree-069')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Erdős' }));
    expect(await screen.findByRole('alert')).toBeVisible();
    expect(calls.filter(({ path }) => path === '/api/tasks')).toHaveLength(1);
  });

  it('clears leased-only and combined empty filters without losing the chosen order', async () => {
    writeStoredToken('tok-prover');
    mockHost(authRoutes('prover', { 'GET /api/tasks': { body: SAMPLE_TASKS.slice(1) } }));
    renderWorkbench('/workbench?sort=leased-desc');
    expect(await screen.findByText('L-task-010')).toBeVisible();
    const leased = screen.getByLabelText('仅显示证明中的任务');
    for (const combined of [false, true]) {
      if (combined) {
        fireEvent.change(screen.getByLabelText('搜索任务'), { target: { value: 'Collatz' } });
        fireEvent.click(screen.getByRole('button', { name: /需关注/ }));
      }
      fireEvent.click(leased);
      expect(await screen.findByText('没有匹配当前筛选条件的任务')).toBeVisible();
      fireEvent.click(screen.getByRole('button', { name: '清除筛选' }));
      expect(await screen.findByText('L-task-010')).toBeVisible();
      expect(leased).not.toBeChecked();
      expect(screen.getByLabelText('搜索任务')).toHaveValue('');
      expect(screen.getByLabelText('任务排序')).toHaveValue('leased-desc');
    }
  });

  it('sorts leased counts numerically across pages and breaks ties by task ID', async () => {
    writeStoredToken('tok-prover');
    const tasks = Array.from({ length: 23 }, (_, i) => ({
      ...SAMPLE_TASKS[0], task_id: 'T-' + (99 - i), module_name: 'Case' + i,
      leased_nodes: i > 20 ? 10 : i === 0 ? 2 : 0,
    }));
    mockHost(authRoutes('prover', { 'GET /api/tasks': { body: tasks } }));
    renderWorkbench('/workbench');
    expect(await screen.findByText('T-99')).toBeVisible();
    expect(screen.queryByText('T-77')).toBeNull();
    fireEvent.change(screen.getByLabelText('任务排序'), { target: { value: 'leased-desc' } });
    const list = within(screen.getByRole('list', { name: '任务列表' }));
    expect(list.getAllByRole('link')[0]).toHaveTextContent('Case22');
    fireEvent.click(screen.getByLabelText('仅显示证明中的任务'));
    expect(list.getAllByRole('link').map((link) => link.textContent)).toEqual(['Case22', 'Case21', 'Case0']);
  });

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
    // 0-count status pills stay visible and muted instead of disappearing (#291).
    const archivedPill = within(statusGroup).getByRole('button', { name: /已归档/ });
    expect(archivedPill).toBeVisible();
    expect(archivedPill).toHaveAttribute('data-empty', 'true');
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
    expect(within(dialog).queryByLabelText(/shared_prelude|共享前置/)).toBeNull();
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
      expect((post?.body as Record<string, unknown>)?.shared_prelude).toBeUndefined();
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

  it('filters tasks by NEEDS_REPLAN and PENDING_PROPOSALS and displays pending proposal counts', async () => {
    writeStoredToken('tok-admin');
    const tasksWithBacklog = [
      { ...SAMPLE_TASKS[0], needs_replan_nodes: 2, pending_replan_proposals: 5 },
      { ...SAMPLE_TASKS[1], needs_replan_nodes: 0, pending_replan_proposals: 0 },
      { ...SAMPLE_TASKS[2], needs_replan_nodes: 0, pending_replan_proposals: 3 },
    ];
    mockHost(authRoutes('admin', { 'GET /api/tasks': { body: tasksWithBacklog } }));

    renderWorkbench('/workbench');
    expect(await screen.findByText('L-deep-tree-069')).toBeInTheDocument();
    expect(screen.getByText('待审提案 5')).toBeInTheDocument();
    expect(screen.getByText('待审提案 3')).toBeInTheDocument();

    const statusGroup = screen.getByRole('group', { name: '按任务状态筛选' });
    fireEvent.click(within(statusGroup).getByRole('button', { name: /待重规划/ }));
    expect(screen.getByText('L-deep-tree-069')).toBeInTheDocument();
    expect(screen.queryByText('L-task-010')).not.toBeInTheDocument();
    expect(screen.queryByText('L-task-fail')).not.toBeInTheDocument();

    fireEvent.click(within(statusGroup).getByRole('button', { name: /待审提案/ }));
    expect(screen.getByText('L-deep-tree-069')).toBeInTheDocument();
    expect(screen.getByText('L-task-fail')).toBeInTheDocument();
    expect(screen.queryByText('L-task-010')).not.toBeInTheDocument();
  });

  it('layers the attention filter on top of the count-based status filters', async () => {
    writeStoredToken('tok-admin');
    const tasksWithBacklog = [
      // Pending proposals + a paused node: matches both PENDING_PROPOSALS and attention.
      { ...SAMPLE_TASKS[0], needs_replan_nodes: 0, pending_replan_proposals: 5, paused_count: 1 },
      // Pending proposals only: matches PENDING_PROPOSALS but not attention.
      { ...SAMPLE_TASKS[2], needs_replan_nodes: 0, pending_replan_proposals: 3, paused_count: 0, catalogue_paused: false, dispatch_enabled: true },
    ];
    mockHost(authRoutes('admin', { 'GET /api/tasks': { body: tasksWithBacklog } }));

    renderWorkbench('/workbench?status=PENDING_PROPOSALS&attention=1');
    expect(await screen.findByText('L-deep-tree-069')).toBeInTheDocument();
    expect(screen.queryByText('L-task-fail')).not.toBeInTheDocument();
  });
});

describe('WorkbenchPage · deep proof tree (#69) & node inspector actions', () => {
  it('does not rebuild any of 241 mounted previews on a health poll and still applies changed permissions', async () => {
    const task = makeDeepTaskDetail();
    task.nodes = Array.from({ length: 241 }, (_, i) => ({
      node_id: `deep-${i}`,
      parent_node_id: i ? `deep-${Math.floor((i - 1) / 2)}` : null,
      status: i < 120 ? 'DECOMPOSED' : 'OPEN',
      version: 1,
      statement: `lemma example_${i} : True := trivial`,
      depends_on: [],
    }));
    const health = { role: 'planner', roles: ['planner'], member_id: 'lin', planner_can_create_tasks: true };
    const intervals = vi.spyOn(window, 'setInterval');
    const progress = vi.spyOn(treeUtils, 'taskProgress');
    const previews = vi.spyOn(treeUtils, 'statementFirstLine');
    writeStoredToken('tok-planner');
    const { calls } = mockHost(authRoutes('planner', {
      ...overviewRoutes(task),
      'GET /api/health': { body: health },
    }));
    renderWorkbench('/workbench/L-deep-tree-069');
    const tree = await screen.findByRole('list');
    expect(tree.children).toHaveLength(241);
    expect(previews.mock.calls.length).toBeGreaterThanOrEqual(241);
    expect(screen.getByText('创建任务')).toBeVisible();

    // The inspector loads the selected node separately after the tree mounts.
    const inspector = await screen.findByLabelText('节点详检 deep-0');
    await within(inspector).findByText('先按 n mod 6 分类讨论。');

    const poll = intervals.mock.calls.find(([, delay]) => delay === POLL_INTERVAL_MS)?.[0];
    if (typeof poll !== 'function') throw new Error('Missing health timer');
    const before = calls.length;
    progress.mockClear();
    previews.mockClear();
    await act(async () => { poll(); });
    expect(calls.slice(before).map(({ path }) => path)).toEqual(['/api/health']);
    expect(progress).toHaveBeenCalledTimes(0);
    expect(previews).toHaveBeenCalledTimes(0);

    health.planner_can_create_tasks = false;
    await act(async () => { poll(); });
    expect(screen.queryByText('创建任务')).toBeNull();
    expect(previews).toHaveBeenCalledTimes(0);

    fireEvent.click(tree.querySelectorAll('.wb-tree-select')[1]);
    await screen.findByLabelText('节点详检 deep-1');
    expect(previews.mock.calls.map(([line]) => line)).toEqual([task.nodes[0].statement, task.nodes[1].statement]);

    health.role = 'verifier';
    health.roles = ['verifier'];
    await act(async () => { poll(); });
    expect(screen.getByText('当前身份无权访问证明工作台')).toBeVisible();
    expect(tree).not.toBeInTheDocument();
  });

  it('retains nested folds and sibling order while search still reaches a folded node', async () => {
    writeStoredToken('tok-prover');
    mockHost(authRoutes('prover'));
    renderWorkbench('/workbench/L-deep-tree-069?node=deep-8');
    const tree = await screen.findByRole('list');
    const ids = () => Array.from(tree.querySelectorAll('.wb-node-id'), (node) => node.textContent);
    const toggle = (label: string) => fireEvent.click(within(tree).getByRole('button', { name: label }));
    expect(tree.querySelector('[aria-current]')).toHaveTextContent('deep-8');
    toggle('折叠 deep-1 的子节点');
    expect(ids()).toEqual(['deep-0', 'deep-1', 'deep-1-side']);
    toggle('折叠 deep-0 的子节点');
    expect(ids()).toEqual(['deep-0']);

    const search = screen.getByLabelText('搜索证明节点');
    fireEvent.change(search, { target: { value: 'window_case_8_alt' } });
    expect(ids()).toEqual(['deep-8-alt']);
    fireEvent.change(search, { target: { value: '' } });
    toggle('展开 deep-0 的子节点');
    expect(ids()).toEqual(['deep-0', 'deep-1', 'deep-1-side']);
    toggle('展开 deep-1 的子节点');
    expect(tree.querySelector('[aria-current]')).toHaveTextContent('deep-8');
  });

  it('flattens a 6,357-level chain without recursion and keeps disconnected cycles finite', () => {
    const nodes = Array.from({ length: 6357 }, (_, i) => ({
      node_id: String(i), parent_node_id: i ? String(i - 1) : null,
      status: 'OPEN', statement: 'True', depends_on: [],
    }));
    const rows = treeUtils.buildFlatTree([
      ...nodes,
      { ...nodes[0], node_id: 'a', parent_node_id: 'b' },
      { ...nodes[0], node_id: 'b', parent_node_id: 'a' },
    ]);
    expect(rows).toHaveLength(nodes.length + 2);
    expect(rows[nodes.length - 1]).toMatchObject({ depth: 6356, visualDepth: 4, hasChildren: false });
    expect(rows.slice(-2).map(({ node, depth, childCount }) => [node.node_id, depth, childCount]))
      .toEqual([['a', 0, 1], ['b', 1, 0]]);
  });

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

  it('opens the node selected in the dispatch queue', async () => {
    writeStoredToken('tok-admin');
    mockHost(authRoutes('admin'));
    renderWorkbench('/workbench/L-deep-tree-069?tab=tree&node=deep-8');
    expect(await screen.findByLabelText('节点详检 deep-8')).toBeVisible();
  });

  it('caps visual indentation at level 4 for L-deep-tree-069 (depth 8), shows +N/L<depth> badges, and renders unknown FAILED status neutrally', async () => {
    writeStoredToken('tok-admin');
    const task = makeDeepTaskDetail();
    // Exercise the legacy filter with explicit arrays on every node.
    task.nodes = task.nodes.map((node) => ({ negative_cache: [], count_counterexamples: [], ...node }));
    mockHost(authRoutes('admin', overviewRoutes(task)));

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

    /* Unknown status FAILED must render a neutral Chinese label, not the raw enum */
    const failedBadge = within(deep3Side).getByText('其他状态');
    expect(failedBadge).toHaveAttribute('data-tone', 'muted');
    expect(within(deep3Side).queryByText('FAILED')).toBeNull();

    /* Filter by 已暂停 shows only deep-4-side */
    fireEvent.click(screen.getByRole('button', { name: /已暂停/ }));
    expect(within(screen.getByRole('list')).getAllByRole('listitem')).toHaveLength(1);
    expect(within(screen.getByRole('list')).getByText('deep-4-side')).toBeInTheDocument();

    /* Filter by 含失败记录 shows deep-2-side and deep-3-side */
    fireEvent.click(screen.getByRole('button', { name: '含失败记录 2' }));
    expect(within(screen.getByRole('list')).getAllByRole('listitem')).toHaveLength(2);
    expect(within(screen.getByRole('list')).getByText('deep-2-side')).toBeVisible();
    expect(within(screen.getByRole('list')).getByText('deep-3-side')).toBeVisible();
  });

  it('distinguishes a missing history in a real Host response from confirmed empty arrays', async () => {
    // WorkbenchService, synthetic OPEN node with one current-version negative_cache row.
    // The old overview (include_proofs=0) and detail both omitted failure information.
    const node = {
      claimed_by: null, depends_on: [], difficulty: 'normal', dispatch_paused: false,
      draft_lease_matches: false, harness: 'cli', has_active_shared_children: false,
      imports: [], lease_expires_at: null, min_tier: null, model_family: 'family', model_id: 'model',
      node_id: 'n', parent_node_id: null, preferred_tier: null, statement: 'True', status: 'OPEN', version: 1,
    };
    const overview = {
      backend: 'lean', catalogue_paused: false, co_planners: [], dispatch_enabled: true,
      frozen_statement: 'True', imports: [], merge_error: null, module_name: 'Sample',
      owner_planner: 'Plan', paused_count: 0, pending_proposals: [], priority: 10, server_time: 704,
      shared_prelude: '', status: 'ACTIVE', tags: [], task_id: 't',
    };
    const detail = {
      imports: [], node_id: 'n', pause_category: '', pause_reason: '', planner_guidance: '',
      status: 'OPEN', task_id: 't', verified_body: null, verified_helpers: null, version: 1,
    };
    let row: NodeRow = node;
    writeStoredToken('tok-prover');
    mockHost(authRoutes('prover', {
      'GET /api/tasks/t?include_proofs=0': () => ({ body: { ...overview, nodes: [row] } }),
      'GET /api/tasks/t/nodes/n': { body: detail },
    }));
    renderWorkbench('/workbench/t');
    const filter = await screen.findByRole('button', { name: /含失败记录/ });
    expect(filter).toHaveAccessibleName('含失败记录 未提供');
    expect(filter).toBeDisabled();
    fireEvent.click(filter);
    expect(screen.getByRole('listitem')).toHaveTextContent('n');
    const inspector = within(screen.getByLabelText('节点详检 n'));
    expect(await inspector.findByText('暂无 Planner 数学指引。')).toBeVisible();
    expect(inspector.getByText('未提供')).toBeVisible();

    row = { ...node, negative_cache: [], count_counterexamples: [] };
    fireEvent.click(screen.getByRole('button', { name: '刷新任务' }));
    expect(await screen.findByRole('button', { name: '含失败记录 0' })).toBeEnabled();
    expect(inspector.getByText('无失败记录')).toBeVisible();
  });

  it('filters current-version flags and clears an active filter if a refresh omits a flag', async () => {
    const task = makeDeepTaskDetail();
    const first: NodeRow = {
      node_id: 'deep-0', parent_node_id: null, status: 'OPEN', statement: 'True', depends_on: [], version: 1,
    };
    const second = { ...first, node_id: 'deep-1', has_failure_history: false };
    task.nodes = [{ ...first, has_failure_history: true }, second];
    writeStoredToken('tok-prover');
    const { calls } = mockHost(authRoutes('prover', overviewRoutes(task)));
    renderWorkbench('/workbench/L-deep-tree-069');
    fireEvent.click(await screen.findByRole('button', { name: '含失败记录 1' }));
    expect(screen.getByRole('listitem')).toHaveTextContent('deep-0');
    expect(within(screen.getByLabelText('节点详检 deep-0')).getByText('有失败记录')).toBeVisible();
    expect(calls.some((call) => call.path.endsWith('/nodes/deep-1'))).toBe(false);

    task.nodes = [{ ...first, has_failure_history: true }, { ...second, has_failure_history: null }];
    fireEvent.click(screen.getByRole('button', { name: '刷新任务' }));
    expect(await screen.findByRole('button', { name: '含失败记录 部分未提供' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '全部 2' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getAllByRole('listitem')).toHaveLength(2);

    task.nodes = [{ ...first, has_failure_history: false }, second];
    fireEvent.click(screen.getByRole('button', { name: '刷新任务' }));
    expect(await screen.findByRole('button', { name: '含失败记录 0' })).toBeEnabled();
    expect(screen.getByRole('button', { name: '全部 2' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getAllByRole('listitem')).toHaveLength(2);
  });

  it('ignores old-version legacy failure rows in the count, badge and inspector', async () => {
    const task = makeDeepTaskDetail();
    task.nodes = [{
      ...task.nodes[0],
      version: 2,
      negative_cache: [{ version: 1, failure_class: 'OLD_VERSION', strategy_fingerprint: 'old' }],
    }];
    writeStoredToken('tok-prover');
    mockHost(authRoutes('prover', {
      ...overviewRoutes(task),
      'GET /api/tasks/L-deep-tree-069/nodes/deep-0': {
        body: { ...task.nodes[0], task_id: task.task_id, imports: [] },
      },
    }));
    renderWorkbench('/workbench/L-deep-tree-069');
    expect(await screen.findByRole('button', { name: '含失败记录 0' })).toBeEnabled();
    expect(screen.getByRole('listitem')).not.toHaveTextContent('有失败记录');
    expect(screen.queryByText('OLD_VERSION')).not.toBeInTheDocument();
  });

  it('does not let an unread or malformed detail replace guidance with an empty editor', async () => {
    writeStoredToken('tok-admin');
    const { calls } = mockHost(authRoutes('admin', {
      'GET /api/tasks/L-deep-tree-069/nodes/deep-0': {
        body: { task_id: 'L-deep-tree-069', node_id: 'deep-0', version: 1, imports: [] },
      },
    }));
    renderWorkbench('/workbench/L-deep-tree-069');
    expect(await screen.findByText(/节点详情读取失败/)).toBeVisible();
    expect(screen.getByRole('button', { name: '编辑数学指引' })).toBeDisabled();
    expect(screen.queryByText('暂无 Planner 数学指引。')).not.toBeInTheDocument();
    expect(calls.some(call => call.path.endsWith('/guidance'))).toBe(false);
  });

  it.each(['release', 'dispatch'])('keeps the confirmed lease epoch across a refresh for %s and refreshes after conflict', async (action) => {
    writeStoredToken('tok-admin');
    const task = makeDeepTaskDetail();
    const leased = task.nodes!.find(node => node.node_id === 'deep-8-alt')!;
    const summaryPath = '/api/tasks/L-deep-tree-069?include_proofs=0';
    const releasePath = '/api/tasks/L-deep-tree-069/nodes/deep-8-alt/release';
    const { calls } = mockHost(authRoutes('admin', {
      [`GET ${summaryPath}`]: () => ({ body: task }),
      [`POST ${releasePath}`]: { status: 409, body: { error: 'stale_lease' } },
      'POST /mcp': { body: { result: { isError: true, content: [{ type: 'text', text: 'stale_lease' }] } } },
    }));
    renderWorkbench('/workbench/L-deep-tree-069');
    fireEvent.click(await screen.findByText('deep-8-alt', { selector: '.wb-node-id' }));
    const inspector = screen.getByLabelText('节点详检 deep-8-alt');
    const dispatch = action === 'dispatch';
    fireEvent.click(within(inspector).getByRole('button', { name: dispatch ? '暂停派发' : '强制释放租约' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('第 7 轮');
    if (dispatch) {
      fireEvent.change(within(dialog).getByLabelText(/暂停原因/), { target: { value: 'review' } });
      fireEvent.click(within(dialog).getByRole('switch'));
    }

    // Keep the node version constant. Exercise a re-claim by the same holder as well.
    leased.lease_epoch = 8;
    leased.model_id = 'replacement-model';
    if (!dispatch) leased.claimed_by = 'new-holder';
    fireEvent(document, new Event('visibilitychange'));
    expect(await within(inspector).findByText(/replacement-model/)).toBeInTheDocument();
    expect(dialog).toHaveTextContent('第 7 轮');
    const reads = () => calls.filter(call => call.path === summaryPath).length;
    const before = reads();
    fireEvent.click(within(dialog).getByRole('button', { name: dispatch ? '确认暂停' : '确认强制释放' }));
    expect(await screen.findByText(/租约已变更或过期.*重新确认/)).toBeInTheDocument();
    await waitFor(() => expect(reads()).toBeGreaterThan(before));
    const writes = calls.filter(call => call.method === 'POST' && call.path === (dispatch ? '/mcp' : releasePath));
    expect(writes).toHaveLength(1);
    const guard = { expected_lease_epoch: 7 };
    expect(writes[0].body).toMatchObject(dispatch ? { params: { arguments: { ...guard, force_release: true } } } : guard);
    if (dispatch) {
      expect(within(dialog).getByRole('button', { name: '确认暂停' })).toBeDisabled();
      fireEvent.click(within(dialog).getByRole('button', { name: '取消' }));
    }
    fireEvent.click(within(inspector).getByRole('button', { name: '强制释放租约' }));
    expect(await screen.findByRole('dialog')).toHaveTextContent('第 8 轮');
  });

  it('disables both release controls on older Hosts without a lease epoch, keeping ordinary pause available', async () => {
    writeStoredToken('tok-admin');
    const task = makeDeepTaskDetail();
    delete task.nodes!.find(node => node.node_id === 'deep-8-alt')!.lease_epoch;
    const { calls } = mockHost(authRoutes('admin', {
      ...overviewRoutes(task),
      'POST /mcp': { body: { result: { structuredContent: { paused: true, force_released: false } } } },
    }));
    renderWorkbench('/workbench/L-deep-tree-069');
    fireEvent.click(await screen.findByText('deep-8-alt', { selector: '.wb-node-id' }));
    const inspector = screen.getByLabelText('节点详检 deep-8-alt');
    expect(within(inspector).getByRole('button', { name: '强制释放租约' })).toBeDisabled();
    expect(within(inspector).getByText(/缺少有效租约代次/)).toBeVisible();
    fireEvent.click(within(inspector).getByRole('button', { name: '暂停派发' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('switch')).toBeDisabled();
    expect(within(dialog).getByRole('button', { name: '确认暂停' })).toBeEnabled();
    fireEvent.change(within(dialog).getByLabelText(/暂停原因/), { target: { value: 'review' } });
    fireEvent.click(within(dialog).getByRole('button', { name: '确认暂停' }));
    expect(await screen.findByText('已暂停 deep-8-alt 派发')).toBeInTheDocument();
    expect(calls.some(call => call.path.endsWith('/release'))).toBe(false);
    const request = calls.find(call => call.path === '/mcp')?.body;
    expect(request).toMatchObject({ params: { arguments: { paused: true, force_release: false } } });
    expect(request).not.toHaveProperty('params.arguments.expected_lease_epoch');
  });

  it('executes guidance, routing, MCP update_node(dispatch), release lease, MCP replan_node(execute), and counterexample review for Admin/Planner', async () => {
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
        'POST /api/tasks/L-deep-tree-069/nodes/deep-2-side/review-count-counterexample': {
          body: { node_id: 'deep-2-side', version: 3, failure_id: 692, disposition: 'DISMISSED', status: 'NEEDS_REPLAN' },
        },
        'POST /api/tasks/L-deep-tree-069/nodes/deep-8-alt/release': {
          body: { node_id: 'deep-8-alt', status: 'OPEN', released: true },
        },
        'POST /mcp': (init) => {
          const body = JSON.parse(String(init?.body ?? '{}')) as { params?: { name?: string } };
          if (body.params?.name === 'replan_node') {
            return {
              body: {
                jsonrpc: '2.0',
                id: 1,
                result: {
                  content: [{ type: 'text', text: JSON.stringify({ node_id: 'deep-2-side', status: 'OPEN', version: 4, children: [] }) }],
                },
              },
            };
          }
          return {
            body: {
              jsonrpc: '2.0',
              id: 1,
              result: {
                content: [{ type: 'text', text: JSON.stringify({ node_ids: ['deep-8-alt'], paused: true, force_released: true, released_node_ids: ['deep-8-alt'] }) }],
              },
            },
          };
        },
      }),
    );

    renderWorkbench('/workbench/L-deep-tree-069');
    await screen.findByRole('heading', { level: 1, name: 'Conjectures.Goldbach.Strong.DeepCase' });

    /* Select deep-2-side */
    fireEvent.click(await screen.findByText('deep-2-side', { selector: '.wb-node-id' }, { timeout: 5000 }));
    const inspector = screen.getByLabelText('节点详检 deep-2-side');
    expect(await within(inspector).findByText('保留 hWindow 假设后重新拆分。')).toBeInTheDocument();
    expect(within(inspector).getByText('非权威参考')).toBeInTheDocument();
    expect(within(inspector).getByText('目标不匹配')).toBeInTheDocument();

    /* 1. Guidance update */
    fireEvent.click(await within(inspector).findByRole('button', { name: '编辑/清除指引' }));
    let dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('tab', { name: '预览' }));
    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }));
    fireEvent.click(await within(inspector).findByRole('button', { name: '编辑/清除指引' }));
    dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByLabelText(/权威数学指引/)).toHaveFocus();
    fireEvent.change(within(dialog).getByLabelText(/权威数学指引/), { target: { value: '新指引' } });
    fireEvent.click(within(dialog).getByRole('button', { name: '保存指引' }));
    await waitFor(() =>
      expect(calls).toContainEqual(
        expect.objectContaining({
          method: 'POST',
          path: '/api/tasks/L-deep-tree-069/nodes/deep-2-side/guidance',
          body: { guidance: '新指引', expected: { version: 3, planner_guidance: '保留 hWindow 假设后重新拆分。' } },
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

    /* 3. Pause dispatch via canonical MCP update_node(action: 'dispatch') */
    fireEvent.click(screen.getByText('deep-8-alt', { selector: '.wb-node-id' }));
    fireEvent.click(within(screen.getByLabelText('节点详检 deep-8-alt')).getByRole('button', { name: '暂停派发' }));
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
          (call.body as { params?: { name?: string } })?.params?.name === 'update_node',
      );
      expect(mcp?.body).toMatchObject({
        method: 'tools/call',
        params: {
          name: 'update_node',
          arguments: {
            action: 'dispatch',
            node_ids: ['deep-8-alt'],
            expected_lease_epoch: 7,
            paused: true,
            category: 'HARD_WALL',
            reason: '需要重新拆解',
            force_release: true,
          },
        },
      });
    });

    /* 4. Review counterexample */
    fireEvent.click(screen.getByText('deep-2-side', { selector: '.wb-node-id' }));
    const reviewInspector = screen.getByLabelText('节点详检 deep-2-side');
    fireEvent.click(within(reviewInspector).getByRole('button', { name: '复核反例' }));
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

    /* 5. Replan node via canonical MCP replan_node(action: 'execute', reopen mode per DEC-16 A) */
    fireEvent.click(within(reviewInspector).getByRole('button', { name: '重规划节点' }));
    dialog = await screen.findByRole('dialog');
    expect(within(dialog).queryByLabelText(/新命题/)).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: '执行重规划' }));
    await waitFor(() =>
      expect(calls).toContainEqual(
        expect.objectContaining({
          method: 'POST',
          path: '/mcp',
          body: expect.objectContaining({
            params: expect.objectContaining({
              name: 'replan_node',
              arguments: expect.objectContaining({
                action: 'execute',
                node_id: 'deep-2-side',
              }),
            }),
          }),
        }),
      ),
    );

    /* 6. Force release lease on LEASED node deep-8-alt via useConfirm() */
    fireEvent.click(screen.getByText('deep-8-alt', { selector: '.wb-node-id' }));
    const leasedInspector = screen.getByLabelText('节点详检 deep-8-alt');
    fireEvent.click(within(leasedInspector).getByRole('button', { name: '强制释放租约' }));
    dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: '确认强制释放' }));
    await waitFor(() => expect(calls).toContainEqual({
      method: 'POST',
      path: '/api/tasks/L-deep-tree-069/nodes/deep-8-alt/release',
      body: { reason: 'workbench_force_release', expected_lease_epoch: 7 },
    }));
    /* 7. Clear guidance and resume already-paused node deep-4-side */
    await screen.findByText('已释放 deep-8-alt 的租约');
    fireEvent.click(screen.getByText('deep-0', { selector: '.wb-node-id' }));
    const rootInspector = () => within(screen.getByLabelText('节点详检 deep-0'));
    const editGuidance = () => rootInspector().getByRole('button', { name: '编辑/清除指引' });
    await waitFor(() => expect(editGuidance()).toBeEnabled());
    fireEvent.click(editGuidance());
    dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: '清除指引' }));
    await waitFor(() =>
      expect(calls).toContainEqual(
        expect.objectContaining({
          method: 'POST',
          path: '/api/tasks/L-deep-tree-069/nodes/deep-0/guidance',
          body: { guidance: '', expected: { version: 1, planner_guidance: '先按 n mod 6 分类讨论。' } },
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
              name: 'update_node',
              arguments: { action: 'dispatch', node_ids: ['deep-4-side'], paused: false },
            }),
          }),
        }),
      ),
    );
  });

  it('does not announce lease release when update_node(action="dispatch") returns force_released: false', async () => {
    writeStoredToken('tok-admin');
    const { calls } = mockHost(
      authRoutes('admin', {
        'POST /mcp': {
          body: {
            jsonrpc: '2.0',
            id: 1,
            result: {
              content: [
                {
                  type: 'text',
                  text: JSON.stringify({
                    node_ids: ['deep-2-side'],
                    paused: true,
                    force_released: false,
                    released_node_ids: [],
                  }),
                },
              ],
            },
          },
        },
      }),
    );

    renderWorkbench('/workbench/L-deep-tree-069');
    await screen.findByRole('heading', { level: 1, name: 'Conjectures.Goldbach.Strong.DeepCase' });
    fireEvent.click(await screen.findByText('deep-2-side', { selector: '.wb-node-id' }, { timeout: 5000 }));
    const inspector = screen.getByLabelText('节点详检 deep-2-side');

    fireEvent.click(within(inspector).getByRole('button', { name: '暂停派发' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText(/暂停原因/), { target: { value: '暂缓拆解' } });
    fireEvent.click(within(dialog).getByRole('button', { name: '确认暂停' }));

    await waitFor(() => {
      const mcp = calls.find(
        (call) =>
          call.method === 'POST' &&
          call.path === '/mcp' &&
          (call.body as { params?: { name?: string } })?.params?.name === 'update_node',
      );
      expect(mcp?.body).toMatchObject({
        method: 'tools/call',
        params: {
          name: 'update_node',
          arguments: {
            action: 'dispatch',
            node_ids: ['deep-2-side'],
            paused: true,
            category: 'MANUAL',
            reason: '暂缓拆解',
            force_release: false,
          },
        },
      });
    });

    expect(await screen.findByText('已暂停 deep-2-side 派发')).toBeInTheDocument();
    expect(screen.queryByText(/并已释放租约/)).not.toBeInTheDocument();
  });

  it('gates Planner/Admin node controls away from Prover accounts', async () => {
    writeStoredToken('tok-prover');
    mockHost(authRoutes('prover'));

    renderWorkbench('/workbench/L-deep-tree-069');
    await screen.findByRole('heading', { level: 1, name: 'Conjectures.Goldbach.Strong.DeepCase' });
    fireEvent.click(await screen.findByText('deep-2-side', { selector: '.wb-node-id' }, { timeout: 5000 }));

    const inspector = screen.getByLabelText('节点详检 deep-2-side');
    await within(inspector).findByText('保留 hWindow 假设后重新拆分。');
    expect(within(inspector).queryByRole('button', { name: /指引/ })).not.toBeInTheDocument();
    expect(within(inspector).queryByRole('button', { name: '调整路由档位' })).not.toBeInTheDocument();
    expect(within(inspector).queryByRole('button', { name: '暂停派发' })).not.toBeInTheDocument();
    expect(within(inspector).queryByRole('button', { name: '复核反例' })).not.toBeInTheDocument();
  });
});

describe('WorkbenchPage · community relay', () => {
  afterEach(() => { vi.unstubAllEnvs(); });

  it.each(['/', '/team/', '/workbench/'])('copies a clean link under %s and current node metadata without loading other tabs', async (base) => {
    vi.stubEnv('BASE_URL', base);
    writeStoredToken('tok-prover');
    const { calls } = mockHost(authRoutes('prover'));
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', Object.create(navigator, { clipboard: { value: { writeText } } }));
    renderWorkbench('/workbench/L-deep-tree-069?node=deep-1&private=hide#private');
    fireEvent.click(await screen.findByText('交接节点'));
    fireEvent.click(screen.getByRole('button', { name: '复制接手信息' }));
    await screen.findByText('接手信息已复制');
    expect(writeText).toHaveBeenCalledWith([
      window.location.origin + base + 'workbench/L-deep-tree-069?node=deep-1',
      '任务 L-deep-tree-069 · 节点 deep-1 · v1 · DECOMPOSED',
      '直接依赖　无',
      '接手前请核对当前版本、租约和节点笔记。',
    ].join('\n'));
    expect(calls.some(({ path }) => /\/notes|\/mcp/.test(path))).toBe(false);
  });

  it('loads only the current node notes on demand and rejects a mismatched response', async () => {
    writeStoredToken('tok-prover');
    const task_id = 'L-deep-tree-069';
    const path = '/api/tasks/L-deep-tree-069/notes?node_id=deep-1&limit=5';
    const note = { task_id, node_id: 'deep-1', note_id: 3, content: '仅对正整数成立', author_member: 'Ada' };
    const { calls } = mockHost(authRoutes('prover', {
      ['GET ' + path]: () => ({ body: { task_id, notes: [note] } }),
    }));
    renderWorkbench('/workbench/L-deep-tree-069?node=deep-1');
    fireEvent.click(await screen.findByText('交接节点'));
    fireEvent.click(screen.getByRole('button', { name: /查看节点笔记/ }));
    expect(await screen.findByText('仅对正整数成立')).toBeVisible();
    expect(calls.filter((call) => call.path.includes('/notes')).map((call) => call.path)).toEqual([path]);
    note.node_id = 'deep-2';
    fireEvent.click(screen.getByRole('button', { name: '刷新节点笔记' }));
    expect(await screen.findByText(/笔记与当前节点不匹配/)).toBeVisible();
    expect(screen.queryByText('仅对正整数成立')).toBeNull();
  });

  it('offers a versioned template only in an empty node note and preserves edits', async () => {
    writeStoredToken('tok-prover');
    const { calls } = mockHost(authRoutes('prover', {
      'GET /api/tasks/L-deep-tree-069/notes?limit=50': { body: { notes: [] } },
    }));
    renderWorkbench('/workbench/L-deep-tree-069?tab=notes');
    const select = await screen.findByLabelText(/关联节点/);
    expect(screen.queryByText('填写交接模板')).toBeNull();
    fireEvent.change(select, { target: { value: 'deep-1' } });
    const template = screen.getByRole('button', { name: '填写交接模板' });
    fireEvent.click(template);
    const editor = screen.getByLabelText(/内容/);
    expect((editor as HTMLTextAreaElement).value).toContain('deep-1 v1');
    expect(template).toBeDisabled();
    fireEvent.change(editor, { target: { value: '进行中的工作' } });
    fireEvent.click(template);
    expect(editor).toHaveValue('进行中的工作');
    expect(calls.some(({ path }) => path === '/mcp')).toBe(false);
  });

  it('asks a different member to review even when the author has admin privileges', async () => {
    writeStoredToken('tok-admin');
    const task = makeDeepTaskDetail();
    task.pending_proposals![0].proposer_member = 'ADA';
    mockHost(authRoutes('admin', {
      'GET /api/tasks/L-deep-tree-069?include_proofs=0': { body: task },
    }));
    renderWorkbench('/workbench/L-deep-tree-069');
    fireEvent.click(await screen.findByRole('tab', { name: /提案与策略/ }));
    expect(await screen.findByText(/你提交的提案需由其他/)).toBeVisible();
    expect(screen.queryByRole('button', { name: '批准提案' })).toBeNull();
    expect(screen.queryByRole('button', { name: '驳回提案' })).toBeNull();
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
    expect(await screen.findByRole('button', { name: '下载 .lean' }, { timeout: 5000 })).toBeInTheDocument();
    expect(calls.filter((call) => call.path === full)).toHaveLength(1);
  });

  it('renders merged proof from GET /api/tasks/:id?include_proofs=1 with LeanCode & download, and handles non-planner calmly', async () => {
    writeStoredToken('tok-admin');
    mockHost(
      authRoutes('admin', {
        'GET /api/tasks/L-deep-tree-069?include_proofs=1': {
          body: { ...makeDeepTaskDetail(), status: 'MERGED', merged_source: 'theorem strong_goldbach : True := trivial', merge_error: null },
        },
      }),
    );

    const { unmount } = renderWorkbench('/workbench/L-deep-tree-069');
    fireEvent.click(await screen.findByRole('tab', { name: /合并证明/ }));

    expect(await screen.findByRole('button', { name: '下载 .lean' })).toBeInTheDocument();
    expect(within(screen.getByRole('tabpanel')).getByText(/strong_goldbach/)).toBeInTheDocument();
    unmount();

    /* Non-planner sees calm permission banner when merged_source is omitted */
    writeStoredToken('tok-prover');
    mockHost(authRoutes('prover', {
      'GET /api/tasks/L-deep-tree-069?include_proofs=1': { body: makeDeepTaskDetail() },
    }));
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
      'GET /api/tasks/L-deep-tree-069/notes?limit=50': () => ({ body: { notes } }),
      'GET /api/tasks/L-task-010/notes?limit=50': { body: [] },
    }));

    renderWorkbench('/workbench/L-deep-tree-069');
    const tab = await screen.findByRole('tab', { name: '笔记与公告' });
    expect(calls.some(({ path }) => /\/notes|\/mcp/.test(path))).toBe(false);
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
    expect(calls.filter(({ path }) => path.endsWith('/notes?limit=50'))).toHaveLength(3);

    fireEvent.change(screen.getByLabelText('快速切换任务'), { target: { value: next.task_id } });
    expect(await screen.findByRole('heading', { name: next.module_name })).toBeVisible();
    expect(screen.getByRole('tab', { name: '提案与策略' })).toBeVisible();
    expect(calls.some(({ path }) => path.endsWith('L-task-010/notes?limit=50') || path === '/mcp')).toBe(false);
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
      'GET /api/tasks/L-deep-tree-069/notes?limit=50': { status: 503, body: { error: 'unavailable' } },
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

  it('retains earlier notes on a failed cursor, retries with the page delimiter and keeps the draft', async () => {
    writeStoredToken('tok-prover');
    const note = makeDeepTaskDetail().recent_notes![0];
    const first = Array.from({ length: 50 }, (_, i) => ({
      ...note, note_id: i + 1, content: '<first>\n记录 ' + (i + 1) + '\n</first>',
    }));
    let attempts = 0;
    mockHost(authRoutes('prover', {
      'GET /api/tasks/L-deep-tree-069/notes?limit=50': { body: [note] },
      'GET /api/tasks/L-deep-tree-069/notes?limit=50&since_id=0': {
        body: { notes: first, untrusted_data_delimiter: 'first' },
      },
      'GET /api/tasks/L-deep-tree-069/notes?limit=50&since_id=50': () => ++attempts === 1
        ? { status: 503, body: { error: 'unavailable' } }
        : { body: { notes: [{ ...note, note_id: 51, content: '<last>\n记录 51\n</last>' }], untrusted_data_delimiter: 'last' } },
    }));
    renderWorkbench('/workbench/L-deep-tree-069?tab=notes');
    expect(await screen.findByText('时间线（1）')).toBeVisible();
    fireEvent.change(screen.getByLabelText(/内容/), { target: { value: '未发表' } });
    fireEvent.click(screen.getByRole('button', { name: '从最早记录浏览' }));
    fireEvent.click(await screen.findByRole('button', { name: '继续读取记录' }));
    expect(await screen.findByText(/读取笔记失败/)).toBeVisible();
    expect(screen.getByText('记录 1')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(await screen.findByText('记录 51')).toBeVisible();
    expect(screen.getByText('记录 1')).toBeVisible();
    expect(screen.getByRole('tab', { name: '笔记与公告 51' })).toBeVisible();
    expect(screen.queryByRole('button', { name: '继续读取记录' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '返回最新记录' }));
    expect(await screen.findByText('时间线（1）')).toBeVisible();
    expect(screen.getByLabelText(/内容/)).toHaveValue('未发表');
  });

  it('reloads the latest notes when a history post finishes after returning to latest', async () => {
    writeStoredToken('tok-prover');
    const template = makeDeepTaskDetail().recent_notes![0];
    const notes = [{ ...template, note_id: 2, content: '发布前的最新记录' }];
    const { calls } = mockHost(authRoutes('prover', {
      'GET /api/tasks/L-deep-tree-069/notes?limit=50': () => ({ body: { notes } }),
      'GET /api/tasks/L-deep-tree-069/notes?limit=50&since_id=0': {
        body: { notes: [{ ...template, note_id: 1, content: '历史记录' }] },
      },
    }));
    let finishPost!: () => void;
    const post = vi.spyOn(commands, 'callMcpTool').mockImplementationOnce(() => new Promise((resolve) => {
      finishPost = () => resolve({ jsonrpc: '2.0', id: 1, result: { content: [], structuredContent: { ok: true } } });
    }));
    renderWorkbench('/workbench/L-deep-tree-069?tab=notes');
    expect(await screen.findByText('发布前的最新记录')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '从最早记录浏览' }));
    expect(await screen.findByText('历史记录')).toBeVisible();
    fireEvent.change(screen.getByLabelText(/内容/), { target: { value: '延迟发布的笔记' } });
    fireEvent.click(screen.getByRole('button', { name: '发布笔记' }));
    expect(post).toHaveBeenCalledWith(expect.anything(), 'task_notes', expect.objectContaining({
      action: 'post', content: '延迟发布的笔记',
    }));
    fireEvent.click(screen.getByRole('button', { name: '返回最新记录' }));
    expect(await screen.findByText('发布前的最新记录')).toBeVisible();
    expect(screen.getByLabelText(/内容/)).toHaveValue('延迟发布的笔记');
    expect(screen.getByLabelText(/内容/)).toHaveAttribute('readonly');
    expect(screen.getByLabelText('笔记类型')).toBeDisabled();
    expect(screen.getByLabelText(/关联节点/)).toBeDisabled();

    notes.push({ ...template, note_id: 3, content: '延迟发布的笔记' });
    await act(async () => finishPost());
    expect(await screen.findByText('时间线（2）')).toBeVisible();
    expect(screen.getByText('延迟发布的笔记')).toBeVisible();
    expect(screen.getByLabelText(/内容/)).not.toHaveAttribute('readonly');
    expect(screen.getByLabelText('笔记类型')).toBeEnabled();
    expect(screen.getByLabelText(/关联节点/)).toBeEnabled();
    expect(screen.getByLabelText(/内容/)).toHaveValue('');
    expect(calls.filter(({ path }) => path.endsWith('/notes?limit=50'))).toHaveLength(3);
  });

  it.each(['latest', 'history'])('displays the %s timeline and posts new notes via canonical MCP task_notes(action: post)', async (mode) => {
    writeStoredToken('tok-prover');
    const notes = makeDeepTaskDetail().recent_notes!;
    const { calls } = mockHost(
      authRoutes('prover', {
        'GET /api/tasks/L-deep-tree-069/notes?limit=50': () => ({ body: { untrusted_data_delimiter: 'untrusted_peer_data', notes } }),
        'GET /api/tasks/L-deep-tree-069/notes?limit=50&since_id=0': { body: [{ ...notes[0], content: '最早的记录' }] },
        'POST /mcp': () => {
          const note = {
            note_id: 'n2',
            kind: 'proof_idea',
            authority: 'member',
            author_role: 'prover',
            author_member: 'bob',
            content: '<untrusted_peer_data>\n尝试用 Finset.sum 拆分\n</untrusted_peer_data>',
            node_id: 'deep-1',
            created_at: 1730000100,
          };
          notes.push(note);
          return {
            body: {
              jsonrpc: '2.0',
              id: 1,
              result: { content: [{ type: 'text', text: JSON.stringify({ ok: true, note_id: note.note_id, note }) }] },
            },
          };
        },
      }),
    );

    renderWorkbench('/workbench/L-deep-tree-069');
    fireEvent.click(await screen.findByRole('tab', { name: /笔记与公告/ }));

    expect(await screen.findByText('统一使用 Mathlib 4.36.0')).toBeInTheDocument();
    if (mode === 'history') {
      fireEvent.click(screen.getByRole('button', { name: '从最早记录浏览' }));
      expect(await screen.findByText('最早的记录')).toBeVisible();
    }
    /* Prover must not see planner_broadcast or retired handoff options */
    const kindSelect = screen.getByLabelText('笔记类型');
    expect(within(kindSelect).queryByRole('option', { name: /planner_broadcast/ })).not.toBeInTheDocument();
    expect(within(kindSelect).queryByRole('option', { name: /handoff/ })).not.toBeInTheDocument();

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
          path: '/mcp',
          body: expect.objectContaining({
            params: expect.objectContaining({
              name: 'task_notes',
              arguments: { action: 'post', task_id: 'L-deep-tree-069', kind: 'proof_idea', node_id: 'deep-1', content: '尝试用 Finset.sum 拆分' },
            }),
          }),
        }),
      ),
    );
    await waitFor(() => expect(screen.getByRole('tab', { name: '编辑' })).toHaveAttribute('aria-selected', 'true'));
    expect(screen.getByLabelText(/内容/)).toHaveValue('');
    expect(await screen.findByText('时间线（2）')).toBeVisible();
    expect(screen.getByRole('tab', { name: '笔记与公告 2' })).toBeVisible();
    expect(calls.filter(({ method, path }) => method === 'GET' && path.endsWith('/notes?limit=50'))).toHaveLength(2);
  });

  it('preserves an unsent note draft when switching to another workbench tab and back', async () => {
    writeStoredToken('tok-prover');
    const notes = makeDeepTaskDetail().recent_notes!;
    mockHost(authRoutes('prover', {
      'GET /api/tasks/L-deep-tree-069/notes?limit=50': () => ({ body: notes }),
    }));

    renderWorkbench('/workbench/L-deep-tree-069');
    fireEvent.click(await screen.findByRole('tab', { name: /笔记与公告/ }));
    expect(await screen.findByText('统一使用 Mathlib 4.36.0')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/内容/), { target: { value: '尚未发布的笔记草稿' } });

    fireEvent.click(screen.getByRole('tab', { name: /^证明树/ }));
    fireEvent.click(screen.getByRole('tab', { name: /笔记与公告/ }));
    const timeline = screen.getByRole('region', { name: '笔记与公告时间线' });
    expect(await within(timeline).findByRole('button', { name: '刷新' })).toBeEnabled();
    expect(screen.getByLabelText(/内容/)).toHaveValue('尚未发布的笔记草稿');
  });

  it('shows a single stale-error retry when a cached task detail fails to refresh', async () => {
    writeStoredToken('tok-admin');
    let failing = false;
    mockHost(authRoutes('admin', {
      'GET /api/tasks/L-deep-tree-069?include_proofs=0': () =>
        failing ? { status: 503, body: { error: 'host restarting' } } : { body: makeDeepTaskDetail() },
    }));

    renderWorkbench('/workbench/L-deep-tree-069');
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Conjectures.Goldbach.Strong.DeepCase' }),
    ).toBeInTheDocument();

    failing = true;
    fireEvent.click(screen.getByRole('button', { name: '刷新任务' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('任务刷新失败，仍显示最近成功的数据：host restarting');
    expect(screen.getAllByRole('button', { name: '重试' })).toHaveLength(1);
    expect(screen.queryByText('任务刷新失败，显示上次成功读取的数据。')).toBeNull();
  });

  it('loads only pending proposals on demand via canonical replan_node(action: list) when the overview omits the queue', async () => {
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
      params: { name: 'replan_node', arguments: { action: 'list', task_id: task.task_id, status: 'PENDING' } },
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
              proposer_member: 'chen',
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
    // Proposals show summary first; click to inspect full child specs, shared children, and glue code.
    fireEvent.click(screen.getByRole('button', { name: '查看提案详情' }));
    const detailDialog = await screen.findByRole('dialog', { name: '提案详情 · prop_deep_1' });
    expect(within(detailDialog).getByText('deep-shared')).toBeVisible();
    expect(within(detailDialog).getByText('辅助引理')).toBeVisible();
    expect(within(detailDialog).getByText('胶水证明')).toBeVisible();
    expect(detailDialog.textContent).toContain('helper_odd');
    expect(detailDialog.textContent).toContain('exact deep_1_b');
    fireEvent.click(within(detailDialog).getAllByRole('button', { name: '关闭' })[0]);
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
    expect(await screen.findByText('任务策略已更新')).toBeVisible();
    const body = calls.find(({ path }) => path.endsWith('/policy'))?.body;
    // lin co-plans this task. Including either membership field would cause a 403.
    expect(body).toEqual({ priority: 80 });
    expect(screen.getByLabelText('负责 Planner')).toBeDisabled();
    expect(screen.getByLabelText(/协作 Planner/)).toBeDisabled();
  });

  it('keeps the first policy edit made before passive effects flush', async () => {
    writeStoredToken('tok-planner');
    const { calls } = mockHost(authRoutes('planner', {
      'POST /api/tasks/L-deep-tree-069/policy': { body: { priority: 25 } },
    }));
    // Edit as soon as the form is committed. Ordinary findBy* calls only
    // reach this window intermittently on a busy machine.
    function FirstEdit() {
      useLayoutEffect(() => {
        // Already inside the render's act scope. Dispatch in this layout effect
        // without asking fireEvent to start another render flush mid-commit.
        const priority = screen.getByLabelText(/优先级/);
        priority.dispatchEvent(createEvent.change(priority, { target: { value: '25' } }));
      }, []);
      return (
        <ProposalsPolicyTab
          task={makeDeepTaskDetail()}
          proposals={[]}
          query={{ data: [], loading: false, error: null, updatedAt: 0, refresh: vi.fn(), mutate: vi.fn() }}
          canManage
          onJumpNode={vi.fn()}
          onPolicySaveStarted={(taskId) => ({ taskId, sequence: 1 })}
          onMutated={vi.fn()}
        />
      );
    }
    // Keep the edit in the first layout effect, then verify that it also
    // survives the real bootstrap and member probe finishing asynchronously.
    function IdentityReady() {
      const session = useSession();
      return session.bootstrapReady && session.rolesReady ? <output>{session.memberId}</output> : null;
    }
    await act(async () => {
      render(
        <MemoryRouter>
          <SessionProvider><ToastProvider><ConfirmProvider>
            <FirstEdit />
            <IdentityReady />
          </ConfirmProvider></ToastProvider></SessionProvider>
        </MemoryRouter>,
      );
    });
    await screen.findByText('lin', { selector: 'output' });
    expect(screen.getByLabelText(/优先级/)).toHaveValue(25);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '保存任务策略' }));
    });
    expect(await screen.findByText('任务策略已更新')).toBeVisible();
    expect(calls.filter(({ path }) => path.endsWith('/policy')).map((c) => c.body)).toEqual([{ priority: 25 }]);
  });

  it('omits untouched tags containing commas when a co-planner edits priority', async () => {
    writeStoredToken('tok-planner');
    const { calls } = mockHost(authRoutes('planner', {
      ...overviewRoutes({ ...makeDeepTaskDetail(), tags: ['a,b', '甲，乙'] }),
      'POST /api/tasks/L-deep-tree-069/policy': { body: { priority: 25 } },
    }));
    renderWorkbench('/workbench/L-deep-tree-069?tab=proposals');
    expect(await screen.findByLabelText(/任务标签/)).toHaveValue('a,b, 甲，乙');
    fireEvent.change(screen.getByLabelText(/优先级/), { target: { value: '25' } });
    fireEvent.click(screen.getByRole('button', { name: '保存任务策略' }));
    expect(await screen.findByText('任务策略已更新')).toBeVisible();
    expect(calls.find(({ path }) => path.endsWith('/policy'))?.body).toEqual({ priority: 25 });
  });

  it('keeps the edit-start tags CAS baseline across a task refresh and advances it after save', async () => {
    writeStoredToken('tok-planner');
    let task = { ...makeDeepTaskDetail(), tags: ['a'] };
    const { calls } = mockHost(authRoutes('planner', {
      'GET /api/tasks/L-deep-tree-069?include_proofs=0': () => ({ body: task }),
      'GET /api/tasks/L-deep-tree-069?include_proofs=1': () => ({ body: task }),
      'POST /api/tasks/L-deep-tree-069/policy': (init) => {
        const body = JSON.parse(String(init?.body)) as { tags?: string[] };
        if (body.tags !== undefined) task = { ...task, tags: body.tags };
        return { body: task };
      },
    }));
    renderWorkbench('/workbench/L-deep-tree-069?tab=proposals');
    const tags = await screen.findByLabelText(/任务标签/);
    expect(tags).toHaveValue('a');

    fireEvent.change(tags, { target: { value: 'a, b' } });
    task = { ...task, tags: ['a', 'c'] };
    fireEvent.click(screen.getByRole('button', { name: '刷新任务' }));
    await waitFor(() => expect(tags).toHaveValue('a, b'));

    const save = screen.getByRole('button', { name: '保存任务策略' });
    fireEvent.click(save);
    await waitFor(() => expect(screen.getByText('任务策略已更新')).toBeVisible());
    const policyWrites = () => calls.filter(({ path }) => path.endsWith('/policy')).map(({ body }) => body);
    expect(policyWrites()[0]).toEqual({ tags: ['a', 'b'], expected_tags: ['a'] });

    fireEvent.change(tags, { target: { value: 'a, b, d' } });
    fireEvent.click(save);
    await waitFor(() => expect(policyWrites()).toHaveLength(2));
    expect(policyWrites()[1]).toEqual({ tags: ['a', 'b', 'd'], expected_tags: ['a', 'b'] });
  });

  it('keeps the edit-start co-planners CAS baseline across a task refresh and advances it after save', async () => {
    writeStoredToken('tok-admin');
    let task = { ...makeDeepTaskDetail(), co_planners: ['lin'] };
    const { calls } = mockHost(authRoutes('admin', {
      'GET /api/tasks/L-deep-tree-069?include_proofs=0': () => ({ body: task }),
      'GET /api/tasks/L-deep-tree-069?include_proofs=1': () => ({ body: task }),
      'POST /api/tasks/L-deep-tree-069/policy': (init) => {
        const body = JSON.parse(String(init?.body)) as { co_planners?: string[] };
        if (body.co_planners !== undefined) task = { ...task, co_planners: body.co_planners };
        return { body: task };
      },
    }));
    renderWorkbench('/workbench/L-deep-tree-069?tab=proposals');
    const coPlanners = await screen.findByLabelText(/协作 Planner/);
    expect(coPlanners).toHaveValue('lin');

    fireEvent.change(coPlanners, { target: { value: 'lin, bob' } });
    task = { ...task, co_planners: [] };
    fireEvent.click(screen.getByRole('button', { name: '刷新任务' }));
    await waitFor(() => expect(coPlanners).toHaveValue('lin, bob'));

    const save = screen.getByRole('button', { name: '保存任务策略' });
    fireEvent.click(save);
    await waitFor(() => expect(screen.getByText('任务策略已更新')).toBeVisible());
    const policyWrites = () => calls.filter(({ path }) => path.endsWith('/policy')).map(({ body }) => body);
    expect(policyWrites()[0]).toEqual({
      co_planners: ['lin', 'bob'],
      expected_co_planners: ['lin'],
    });

    fireEvent.change(coPlanners, { target: { value: 'lin, bob, chen' } });
    fireEvent.click(save);
    await waitFor(() => expect(policyWrites()).toHaveLength(2));
    expect(policyWrites()[1]).toEqual({
      co_planners: ['lin', 'bob', 'chen'],
      expected_co_planners: ['lin', 'bob'],
    });
  });

  it('surfaces a stale co-planners CAS conflict while retaining the draft and baseline', async () => {
    writeStoredToken('tok-admin');
    let task = { ...makeDeepTaskDetail(), co_planners: ['lin'] };
    const { calls } = mockHost(authRoutes('admin', {
      'GET /api/tasks/L-deep-tree-069?include_proofs=0': () => ({ body: task }),
      'GET /api/tasks/L-deep-tree-069?include_proofs=1': () => ({ body: task }),
      'POST /api/tasks/L-deep-tree-069/policy': () => ({
        status: 409,
        body: { error: 'task co_planners changed during policy update' },
      }),
    }));
    renderWorkbench('/workbench/L-deep-tree-069?tab=proposals');
    const coPlanners = await screen.findByLabelText(/协作 Planner/);
    fireEvent.change(coPlanners, { target: { value: 'lin, bob' } });
    task = { ...task, co_planners: [] };
    fireEvent.click(screen.getByRole('button', { name: '刷新任务' }));
    await waitFor(() => expect(coPlanners).toHaveValue('lin, bob'));

    const save = screen.getByRole('button', { name: '保存任务策略' });
    fireEvent.click(save);
    expect(await screen.findByText('task co_planners changed during policy update')).toBeVisible();
    expect(coPlanners).toHaveValue('lin, bob');

    fireEvent.click(save);
    await waitFor(() => expect(calls.filter(({ path }) => path.endsWith('/policy'))).toHaveLength(2));
    expect(calls.filter(({ path }) => path.endsWith('/policy')).map(({ body }) => body)).toEqual([
      { co_planners: ['lin', 'bob'], expected_co_planners: ['lin'] },
      { co_planners: ['lin', 'bob'], expected_co_planners: ['lin'] },
    ]);
  });

  it('does not send co-planners CAS fields for a priority-only save', async () => {
    writeStoredToken('tok-admin');
    const { calls } = mockHost(authRoutes('admin', {
      ...overviewRoutes({ ...makeDeepTaskDetail(), co_planners: ['lin'] }),
      'POST /api/tasks/L-deep-tree-069/policy': { body: { priority: 25 } },
    }));
    renderWorkbench('/workbench/L-deep-tree-069?tab=proposals');
    const coPlanners = await screen.findByLabelText(/协作 Planner/);
    fireEvent.change(coPlanners, { target: { value: ' lin, lin ' } });
    fireEvent.change(await screen.findByLabelText(/优先级/), { target: { value: '25' } });
    fireEvent.click(screen.getByRole('button', { name: '保存任务策略' }));
    await waitFor(() => expect(screen.getByText('任务策略已更新')).toBeVisible());
    expect(calls.find(({ path }) => path.endsWith('/policy'))?.body).toEqual({ priority: 25 });
  });

  it('keeps a dispatch edit made while a priority save is in flight', async () => {
    writeStoredToken('tok-planner');
    const task = makeDeepTaskDetail();
    let overviewReads = 0;
    mockHost(authRoutes('planner', {
      'GET /api/tasks/L-deep-tree-069?include_proofs=0': () => {
        overviewReads += 1;
        return overviewReads === 1
          ? { body: task }
          : { status: 503, body: { error: 'offline' } };
      },
    }));
    const updatePolicy = vi.spyOn(commands, 'updatePolicy');
    let finishSave!: (result: TaskDetail) => void;
    updatePolicy.mockImplementationOnce(() => new Promise((resolve) => {
      finishSave = resolve;
    }));

    renderWorkbench('/workbench/L-deep-tree-069?tab=proposals');
    const dispatch = await screen.findByRole('switch', { name: /允许派发此任务/ });
    const priority = screen.getByLabelText(/优先级/);
    const save = screen.getByRole('button', { name: '保存任务策略' });
    fireEvent.change(priority, { target: { value: '25' } });
    fireEvent.click(save);
    await waitFor(() => expect(updatePolicy).toHaveBeenCalledWith(
      expect.anything(),
      'L-deep-tree-069',
      { priority: 25 },
    ));

    fireEvent.click(dispatch);
    await act(async () => {
      finishSave({ ...task, priority: 25 });
    });
    expect(await screen.findByText(/任务刷新失败/)).toBeVisible();
    expect(dispatch).not.toBeChecked();

    fireEvent.click(save);
    await waitFor(() => expect(updatePolicy).toHaveBeenCalledTimes(2));
    expect(updatePolicy.mock.calls[1][2]).toEqual({ dispatch_enabled: false });
  });

  it('ignores a delayed policy response from an older save', async () => {
    writeStoredToken('tok-planner');
    let task = makeDeepTaskDetail();
    let summaryReads = 0;
    let failSummary = false;
    mockHost(authRoutes('planner', {
      'GET /api/tasks/L-deep-tree-069?include_proofs=0': () => {
        summaryReads += 1;
        return failSummary ? { status: 503, body: { error: 'offline' } } : { body: task };
      },
      'GET /api/tasks/L-deep-tree-069?include_proofs=1': () => ({
        body: { ...task, merged_source: 'example : True := trivial' },
      }),
    }));
    const updatePolicy = vi.spyOn(commands, 'updatePolicy');
    let finishFirst!: (result: TaskDetail) => void;
    let finishSecond!: (result: TaskDetail) => void;
    updatePolicy
      .mockImplementationOnce(() => new Promise((resolve) => {
        finishFirst = resolve;
      }))
      .mockImplementationOnce(() => new Promise((resolve) => {
        finishSecond = resolve;
      }));

    renderWorkbench('/workbench/L-deep-tree-069?tab=proposals');
    const dispatch = await screen.findByRole('switch', { name: /允许派发此任务/ });
    fireEvent.click(dispatch);
    fireEvent.click(screen.getByRole('button', { name: '保存任务策略' }));
    await waitFor(() => expect(updatePolicy).toHaveBeenCalledTimes(1));

    task = { ...task, dispatch_enabled: false };
    fireEvent.click(screen.getByRole('button', { name: '刷新任务' }));
    await waitFor(() => expect(dispatch).not.toBeChecked());

    fireEvent.click(screen.getByRole('tab', { name: /合并证明/ }));
    expect(await screen.findByText('合并证明源码')).toBeVisible();
    fireEvent.click(screen.getByRole('tab', { name: /提案与策略/ }));
    const reopenedDispatch = await screen.findByRole('switch', { name: /允许派发此任务/ });
    fireEvent.click(reopenedDispatch);
    task = { ...task, dispatch_enabled: true };
    fireEvent.click(screen.getByRole('button', { name: '保存任务策略' }));
    await waitFor(() => expect(updatePolicy).toHaveBeenCalledTimes(2));

    await act(async () => {
      finishSecond({ ...task, dispatch_enabled: true });
    });
    await waitFor(() => expect(summaryReads).toBeGreaterThanOrEqual(3));
    expect(reopenedDispatch).toBeChecked();

    failSummary = true;
    await act(async () => {
      finishFirst({ ...task, dispatch_enabled: false });
    });
    await waitFor(() => expect(reopenedDispatch).toBeChecked());
    expect(summaryReads).toBe(3);
  });

  it('preserves a newer dispatch pause when the owner saves only priority from a stale form', async () => {
    writeStoredToken('tok-planner');
    let task = makeDeepTaskDetail();
    const { calls } = mockHost(authRoutes('planner', {
      'GET /api/health': { body: { ok: true, role: 'planner', roles: ['planner'], member_id: 'ada' } },
      'GET /api/tasks/L-deep-tree-069?include_proofs=0': () => ({ body: task }),
      'POST /api/tasks/L-deep-tree-069/policy': (init) => {
        task = { ...task, ...JSON.parse(String(init?.body)) };
        return { body: task };
      },
    }));
    renderWorkbench('/workbench/L-deep-tree-069?tab=proposals');
    const dispatch = await screen.findByRole('switch', { name: /允许派发此任务/ });
    expect(dispatch).toBeChecked();
    expect(screen.getByLabelText('负责 Planner')).toBeEnabled();

    // A second planner pauses dispatch before this form receives a refresh.
    task = { ...task, dispatch_enabled: false };
    fireEvent.change(screen.getByLabelText(/优先级/), { target: { value: '25' } });
    fireEvent.click(screen.getByRole('button', { name: '保存任务策略' }));
    expect(await screen.findByText('任务策略已更新')).toBeVisible();
    expect(calls.find(({ path }) => path.endsWith('/policy'))?.body).toEqual({ priority: 25 });
    expect(task).toMatchObject({ priority: 25, dispatch_enabled: false });
    await waitFor(() => expect(dispatch).not.toBeChecked());
  });

  it.each(['failed', 'stalled'])('keeps a later dispatch pause after a %s policy refresh', async (refresh) => {
    writeStoredToken('tok-planner');
    let task = { ...makeDeepTaskDetail(), dispatch_enabled: false };
    const { calls } = mockHost(authRoutes('planner', {
      'GET /api/tasks/L-deep-tree-069?include_proofs=0': () => ({ body: task }),
      'POST /api/tasks/L-deep-tree-069/policy': (init) => {
        task = { ...task, ...JSON.parse(String(init?.body)) };
        return { body: refresh === 'failed' ? task : {} };
      },
    }));
    const writes = () => calls.filter(({ path }) => path.endsWith('/policy')).map(({ body }) => body);
    renderWorkbench('/workbench/L-deep-tree-069?tab=proposals');
    const dispatch = await screen.findByRole('switch', { name: /允许派发此任务/ });
    const save = screen.getByRole('button', { name: '保存任务策略' });
    expect(dispatch).not.toBeChecked();
    const overview = vi.spyOn(reads, 'taskSummary');
    if (refresh === 'failed') overview.mockRejectedValueOnce(new Error('offline'));
    else overview.mockImplementationOnce(() => new Promise(() => {}));
    fireEvent.click(dispatch);
    fireEvent.click(save);
    expect(await screen.findByText('任务策略已更新')).toBeVisible();
    if (refresh === 'failed') expect(await screen.findByText(/任务刷新失败/)).toBeVisible();
    else expect(screen.getByRole('button', { name: '刷新中…' })).toBeDisabled();
    expect(writes()).toEqual([{ dispatch_enabled: true }]);
    expect(dispatch).toBeChecked();

    // Another planner pauses dispatch while this editor still shows the successful save.
    task = { ...task, dispatch_enabled: false };
    fireEvent.change(screen.getByLabelText(/优先级/), { target: { value: '25' } });
    fireEvent.click(save);
    await waitFor(() => expect(writes()).toHaveLength(2));
    expect(writes()[1]).toEqual({ priority: 25 });
    expect(task).toMatchObject({ priority: 25, dispatch_enabled: false });

    // The recovered overview becomes the baseline for an intentional re-enable.
    await waitFor(() => expect(dispatch).not.toBeChecked());
    fireEvent.click(dispatch);
    fireEvent.click(save);
    await waitFor(() => expect(save).toBeEnabled());
    expect(writes()[2]).toEqual({ dispatch_enabled: true });
  });

  it('ignores a pre-save overview that settles alongside the policy acknowledgment', async () => {
    writeStoredToken('tok-planner');
    const task = makeDeepTaskDetail();
    const { calls } = mockHost(authRoutes('planner', {
      ...overviewRoutes(task),
      'POST /api/tasks/L-deep-tree-069/policy': { body: {} },
    }));
    renderWorkbench('/workbench/L-deep-tree-069?tab=proposals');
    const dispatch = await screen.findByRole('switch', { name: /允许派发此任务/ });
    const save = screen.getByRole('button', { name: '保存任务策略' });
    let finishRead!: (detail: TaskDetail) => void;
    const overview = vi.spyOn(reads, 'taskSummary')
      .mockImplementationOnce(() => new Promise((resolve) => { finishRead = resolve; }))
      .mockRejectedValueOnce(new Error('offline'));
    fireEvent.click(screen.getByRole('button', { name: '刷新任务' }));
    await waitFor(() => expect(overview).toHaveBeenCalledOnce());

    let finishSave!: (detail: TaskDetail) => void;
    vi.spyOn(commands, 'updatePolicy')
      .mockImplementationOnce(() => new Promise((resolve) => { finishSave = resolve; }));
    fireEvent.click(dispatch);
    fireEvent.click(save);
    await act(async () => {
      finishSave({ ...task, dispatch_enabled: false });
      finishRead({ ...task, priority: 40 });
    });
    expect(await screen.findByText(/任务刷新失败/)).toBeVisible();
    expect(dispatch).not.toBeChecked();
    expect(screen.getByLabelText(/优先级/)).toHaveValue(task.priority);
    fireEvent.click(dispatch);
    fireEvent.click(save);
    await waitFor(() => expect(save).toBeEnabled());
    expect(calls.find(({ path }) => path.endsWith('/policy'))?.body).toEqual({ dispatch_enabled: true });
  });

  it('skips unchanged policy but sends explicit dispatch, membership and tag clears', async () => {
    writeStoredToken('tok-admin');
    const { calls } = mockHost(authRoutes('admin', {
      ...overviewRoutes({ ...makeDeepTaskDetail(), owner_planner: 'chen' }),
      'POST /api/tasks/L-deep-tree-069/policy': { body: {} },
    }));
    renderWorkbench('/workbench/L-deep-tree-069?tab=proposals');
    const save = await screen.findByRole('button', { name: '保存任务策略' });
    fireEvent.click(save);
    expect(await screen.findByText('任务策略没有变化')).toBeVisible();
    expect(calls.some(({ path }) => path.endsWith('/policy'))).toBe(false);

    fireEvent.change(screen.getByLabelText('负责 Planner'), { target: { value: '' } });
    fireEvent.change(screen.getByLabelText(/协作 Planner/), { target: { value: '' } });
    fireEvent.change(screen.getByLabelText(/任务标签/), { target: { value: '' } });
    fireEvent.click(screen.getByRole('switch', { name: /允许派发此任务/ }));
    fireEvent.click(save);
    expect(await screen.findByText('任务策略已更新')).toBeVisible();
    expect(calls.find(({ path }) => path.endsWith('/policy'))?.body).toEqual({
      dispatch_enabled: false,
      owner_planner: null,
      co_planners: [],
      expected_co_planners: ['lin'],
      tags: [],
      expected_tags: ['goldbach', 'issue-69'],
    });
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

  it('only offers catalogue pause on enabled hosts and sends the selected policy', async () => {
    writeStoredToken('tok-admin');
    const goldbachTask: TaskDetail = {
      ...makeDeepTaskDetail(),
      task_id: 'L-task-001',
      catalogue_paused: false,
    };
    const { calls: genericCalls } = mockHost(authRoutes('admin', {
      'POST /api/tasks/L-task-001/policy': { body: { ...goldbachTask, priority: 73 } },
      'GET /api/web/bootstrap': {
        body: { github_enabled: false, capabilities: ['tasks', 'planner', 'admin-control'] },
      },
      'GET /api/tasks': { body: [{ ...SAMPLE_TASKS[0], task_id: 'L-task-001' }] },
      'GET /api/tasks/L-task-001?include_proofs=0': { body: goldbachTask },
    }));
    const first = renderWorkbench('/workbench/L-task-001?tab=proposals');
    expect(await screen.findByText('任务策略与派发配置')).toBeVisible();
    expect(screen.queryByLabelText(/目录级暂停/)).toBeNull();
    fireEvent.change(screen.getByLabelText(/优先级/), { target: { value: '73' } });
    fireEvent.click(screen.getByRole('button', { name: '保存任务策略' }));
    await waitFor(() => {
      const write = genericCalls.find((call) => call.method === 'POST' && call.path === '/api/tasks/L-task-001/policy');
      expect(write?.body).toMatchObject({ priority: 73 });
      expect(write?.body).not.toHaveProperty('catalogue_paused');
    });
    first.unmount();

    const { calls } = mockHost(authRoutes('admin', {
      'POST /api/tasks/L-task-001/policy': { body: { ...goldbachTask, catalogue_paused: true } },
      'GET /api/web/bootstrap': {
        body: { github_enabled: false, capabilities: ['tasks', 'planner', 'admin-control', 'goldbach'] },
      },
      'GET /api/tasks': { body: [{ ...SAMPLE_TASKS[0], task_id: 'L-task-001' }] },
      'GET /api/tasks/L-task-001?include_proofs=0': { body: goldbachTask },
    }));
    renderWorkbench('/workbench/L-task-001?tab=proposals');
    const pause = await screen.findByLabelText(/目录级暂停/);
    expect(pause).not.toBeChecked();
    fireEvent.click(pause);
    fireEvent.click(screen.getByRole('button', { name: '保存任务策略' }));
    await waitFor(() => {
      const write = calls.find((call) => call.method === 'POST' && call.path === '/api/tasks/L-task-001/policy');
      expect(write?.body).toMatchObject({ catalogue_paused: true });
    });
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
      expect(post?.body).toEqual({
        priority: 80,
        tags: ['goldbach', 'v2'],
        expected_tags: ['goldbach', 'issue-69'],
      });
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

  it('renders task credits in DataTable without calling retired verifications route', async () => {
    writeStoredToken('tok-prover');
    const { calls } = mockHost(
      authRoutes('prover', {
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
    fireEvent.click(await screen.findByRole('tab', { name: /任务贡献/ }));

    expect(await screen.findByText('64.5%')).toBeInTheDocument();
    expect(screen.getByText(/# 贡献鸣谢/)).toBeInTheDocument();
    expect(calls.some((call) => call.path.endsWith('/verifications'))).toBe(false);
  });

  function draftRoutes(extra: Record<string, MockRoute>) {
    const task = makeDeepTaskDetail();
    const leased = task.nodes!.find(node => node.status === 'LEASED')!;
    leased.claimed_by = 'bob';
    delete leased.draft_lease_matches;
    return authRoutes('prover', {
      'GET /api/tasks/L-deep-tree-069?include_proofs=0': { body: task },
      ...extra,
    });
  }

  it('keeps the editor available but refuses an unmatched agent lease on MCP-only remote hosts', async () => {
    writeStoredToken('tok-prover');
    const task = makeDeepTaskDetail();
    delete task.nodes!.find(node => node.status === 'LEASED')!.draft_lease_matches;
    const { calls } = mockHost(authRoutes('prover', {
      'GET /api/tasks/L-deep-tree-069?include_proofs=0': { body: task },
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

  it.each([
    ['bob', false, 1200, /租约属于其他成员或代理/],
    ['bob:prover-1', true, -1, /租约已到期/],
  ] as const)('blocks a lease for %s when match=%s and remaining seconds=%i', async (claimed_by, draft_lease_matches, seconds, hint) => {
    writeStoredToken('tok-prover');
    const task = makeDeepTaskDetail();
    Object.assign(task.nodes!.find(node => node.status === 'LEASED')!, {
      claimed_by, draft_lease_matches, lease_expires_at: task.server_time! + seconds,
    });
    const { calls } = mockHost(authRoutes('prover', {
      'GET /api/tasks/L-deep-tree-069?include_proofs=0': { body: task },
    }));
    renderWorkbench('/workbench/L-deep-tree-069?tab=draft&node=deep-8-alt');
    fireEvent.change(await screen.findByLabelText(/草稿 Lean 代码/), { target: { value: 'by trivial' } });
    expect(screen.getByText(hint)).toBeVisible();
    expect(screen.getByRole('button', { name: '提交草稿验证' })).toBeDisabled();
    expect(calls.some(c => c.path === '/mcp')).toBe(false);
  });

  it('allows job lookup after lease expiry and displays the Lean digest when diagnostics are absent', async () => {
    writeStoredToken('tok-prover');
    const task = makeDeepTaskDetail();
    const leased = task.nodes!.find(node => node.status === 'LEASED')!;
    leased.lease_expires_at = task.server_time! - 1;
    const job = { job_id: 'prior_job', result: { ok: false, lean_error_digest: 'unsolved goals' } };
    const { calls } = mockHost(authRoutes('prover', {
      'GET /api/tasks/L-deep-tree-069?include_proofs=0': { body: task },
      'POST /mcp': { body: { result: { structuredContent: job } } },
    }));
    renderWorkbench('/workbench/L-deep-tree-069?tab=draft&node=deep-8-alt');
    fireEvent.change(await screen.findByLabelText('查询已有作业 ID'), { target: { value: job.job_id } });
    expect(screen.getByRole('button', { name: '提交草稿验证' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '查询作业' }));
    expect(await screen.findByText('unsolved goals')).toBeVisible();
    expect(calls.filter(c => c.path === '/mcp').map(c => c.body)).toMatchObject([
      { params: { name: 'get_verification_job', arguments: { job_id: job.job_id } } },
    ]);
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

  it('submits for a Host-matched agent distinct from the member and checks a pending job without re-enqueueing', async () => {
    writeStoredToken('tok-prover');
    const requests: Array<{ name: string; arguments: Record<string, unknown> }> = [];
    mockHost(authRoutes('prover', {
      'POST /mcp': (init) => {
        const { params } = JSON.parse(String(init?.body));
        requests.push(params);
        if (requests.length === 2) {
          return { body: { result: { isError: true, content: [{ type: 'text', text: 'volunteer draft verifier unreachable' }] } } };
        }
        const pending = params.name === 'submit_proof';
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
    fireEvent.click(screen.getByRole('button', { name: /继续编辑/ }));
    fireEvent.click(screen.getByRole('tab', { name: /证明树/ }));
    fireEvent.click(screen.getByRole('tab', { name: /草稿验证/ }));
    expect(screen.getByLabelText(/草稿 Lean 代码/)).toHaveValue('by trivial');
    fireEvent.click(screen.getByRole('button', { name: 'job_example' }));
    expect(await screen.findByText('编译通过')).toBeInTheDocument();
    expect(requests.map((request) => request.name)).toEqual(['submit_proof', 'get_verification_job', 'get_verification_job']);
    expect(requests[0].arguments).toMatchObject({
      mode: 'draft',
      node_id: 'deep-8-alt',
      agent_id: 'bob:prover-1-5e1f0c2a',
    });
    expect(requests[1].arguments).toEqual({ job_id: 'job_example' });
  });

  async function submitPendingDraft(task = makeDeepTaskDetail(), lookupEpoch = 5, legacySummary = false) {
    writeStoredToken('tok-prover');
    const job = { job_id: 'job_original', node_id: 'deep-8-alt', node_version: 1, lease_epoch: 5 };
    const leased = task.nodes!.find((item) => item.node_id === job.node_id)!;
    Object.assign(leased, { lease_epoch: legacySummary ? undefined : job.lease_epoch });
    mockHost(authRoutes('prover', {
      'GET /api/tasks/L-deep-tree-069?include_proofs=0': { body: task },
      'POST /mcp': (init) => {
        const { params } = JSON.parse(String(init?.body));
        const pending = params.name === 'submit_proof';
        const job_id = params.arguments.job_id ?? job.job_id;
        const lease_epoch = !pending && job_id === job.job_id ? lookupEpoch : job.lease_epoch;
        const structuredContent = { ...job, job_id, lease_epoch, pending, result: pending ? null : { ok: true } };
        return { body: { result: { structuredContent } } };
      },
    }));
    renderWorkbench('/workbench/L-deep-tree-069?tab=draft&node=deep-8-alt');
    const editor = await screen.findByLabelText(/草稿 Lean 代码/);
    fireEvent.change(editor, { target: { value: 'by trivial' } });
    fireEvent.click(screen.getByRole('button', { name: '提交草稿验证' }));
    expect(await screen.findByText('等待验证结果 · job_original')).toBeVisible();
    return { job, editor };
  }

  it('keeps a pending job on its submitted node when the proof tree selects another draft', async () => {
    const { job } = await submitPendingDraft();
    fireEvent.click(screen.getByRole('tab', { name: /证明树/ }));
    fireEvent.click(await screen.findByText('deep-8', { selector: '.wb-node-id' }));
    fireEvent.click(screen.getByRole('tab', { name: /草稿验证/ }));
    expect(screen.getByLabelText(/目标节点/)).toHaveValue('deep-8');
    expect(screen.getByLabelText(/草稿 Lean 代码/)).toHaveValue('');
    expect(screen.getByLabelText(/草稿 Lean 代码/)).toBeEnabled();
    expect(screen.queryByText(/等待验证结果/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: job.job_id }));
    const history = await screen.findByRole('region', { name: '历史作业结果' });
    expect(history).toHaveTextContent('deep-8-alt');
    expect(await within(history).findByText('编译通过')).toBeVisible();
    expect(screen.queryByRole('region', { name: '草稿验证结果' })).toBeNull();
    expect(screen.queryByText('草稿验证 · 编译通过')).toBeNull();
    fireEvent.change(screen.getByLabelText(/目标节点/), { target: { value: 'deep-8-alt' } });
    expect(screen.getByLabelText(/草稿 Lean 代码/)).toHaveValue('by trivial');
    expect(screen.getByRole('region', { name: '草稿验证结果' })).toHaveTextContent('编译通过');
  });

  it('routes a late submission response back to its original draft without interrupting the new editor', async () => {
    writeStoredToken('tok-prover');
    const task = makeDeepTaskDetail();
    Object.assign(task.nodes!.find((item) => item.node_id === 'deep-8')!, { status: 'LEASED', claimed_by: 'bob', lease_expires_at: Math.floor(Date.now() / 1000) + 1200 });
    const { fetchMock } = mockHost(authRoutes('prover', {
      'GET /api/tasks/L-deep-tree-069?include_proofs=0': { body: task },
      'POST /mcp': { body: { result: { structuredContent: { ok: false } } } },
    }));
    renderWorkbench('/workbench/L-deep-tree-069?tab=draft&node=deep-8-alt');
    fireEvent.change(await screen.findByLabelText(/草稿 Lean 代码/), { target: { value: 'by trivial' } });
    let resolve!: (response: Response) => void;
    fetchMock.mockImplementationOnce(() => new Promise<Response>((done) => { resolve = done; }));
    fireEvent.click(screen.getByRole('button', { name: '提交草稿验证' }));
    fireEvent.click(screen.getByRole('tab', { name: /证明树/ }));
    fireEvent.click(await screen.findByText('deep-8', { selector: '.wb-node-id' }));
    fireEvent.click(screen.getByRole('tab', { name: /草稿验证/ }));
    const editor = screen.getByLabelText(/草稿 Lean 代码/);
    expect(editor).toBeEnabled();
    fireEvent.change(editor, { target: { value: 'by rfl' } });
    fireEvent.click(screen.getByRole('button', { name: '提交草稿验证' }));
    expect(await screen.findByText('编译未通过')).toBeVisible();
    await act(async () => resolve(Response.json({ result: { structuredContent: { ok: true } } })));
    expect(editor).toHaveValue('by rfl');
    expect(screen.getByRole('region', { name: '草稿验证结果' })).toHaveTextContent('编译未通过');
    expect(screen.queryByText('草稿验证 · 编译通过')).toBeNull();
    fireEvent.change(screen.getByLabelText(/目标节点/), { target: { value: 'deep-8-alt' } });
    expect(screen.getByRole('region', { name: '草稿验证结果' })).toHaveTextContent('编译通过');
  });

  it('keeps a manually queried job separate after editing and restoring the same draft text', async () => {
    const { job } = await submitPendingDraft();
    fireEvent.click(await screen.findByRole('button', { name: /继续编辑/ }));
    const imports = screen.getByLabelText(/额外导入/);
    fireEvent.change(imports, { target: { value: 'Mathlib' } });
    fireEvent.change(imports, { target: { value: '' } });
    fireEvent.change(screen.getByLabelText(/查询已有作业 ID/), { target: { value: job.job_id } });
    fireEvent.click(screen.getByRole('button', { name: '查询作业' }));
    const history = await screen.findByRole('region', { name: '历史作业结果' });
    expect(await within(history).findByText('编译通过')).toBeVisible();
    expect(history).toHaveTextContent('草稿修订 1');
    expect(screen.queryByRole('region', { name: '草稿验证结果' })).toBeNull();
    expect(screen.queryByText('草稿验证 · 编译通过')).toBeNull();
  });

  it.each([{ version: 2 }, { lease_epoch: 6 }, { lease_expires_at: 4_102_444_800 }])('isolates an outstanding job after a task refresh changes %j', async (change) => {
    const task = makeDeepTaskDetail();
    const node = task.nodes!.find((item) => item.node_id === 'deep-8-alt')!;
    const { job, editor } = await submitPendingDraft(task, 5, 'lease_expires_at' in change);
    Object.assign(node, change);
    fireEvent.click(screen.getByRole('button', { name: '刷新任务' }));
    await waitFor(() => expect(editor).toBeEnabled());
    expect(editor).toHaveValue('by trivial');
    fireEvent.click(screen.getByRole('button', { name: job.job_id }));
    const history = await screen.findByRole('region', { name: '历史作业结果' });
    expect(await within(history).findByText('编译通过')).toBeVisible();
    expect(history).toHaveTextContent('版本 1 · 租约轮次 5');
    expect(screen.queryByRole('region', { name: '草稿验证结果' })).toBeNull();
  });

  it('keeps unknown job IDs and inconsistent host metadata out of the current verdict', async () => {
    await submitPendingDraft(makeDeepTaskDetail(), 6);
    fireEvent.change(screen.getByLabelText(/查询已有作业 ID/), { target: { value: 'job_unknown' } });
    fireEvent.click(screen.getByRole('button', { name: '查询作业' }));
    const history = await screen.findByRole('region', { name: '历史作业结果' });
    expect(await within(history).findByText('编译通过')).toBeVisible();
    expect(history).toHaveTextContent('job_unknown');
    expect(screen.getByText('等待验证结果 · job_original')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '查询验证结果' }));
    expect(await screen.findByRole('region', { name: '历史作业结果' })).toHaveTextContent('租约轮次 6');
    expect(screen.queryByRole('region', { name: '草稿验证结果' })).toBeNull();
    expect(screen.queryByText('草稿验证 · 编译通过')).toBeNull();
  });

  it('submits draft Lean code via canonical MCP submit_proof(mode: draft) and renders diagnostics', async () => {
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
    // Rechecking the lease after the first verdict temporarily disables submit.
    await waitFor(() => expect(screen.getByRole('button', { name: '提交草稿验证' })).toBeEnabled());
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
    [{ execution_class: 'RESOURCE_LIMIT' }, '验证资源受限'],
    [{ execution_class: 'TRANSPORT', failure_class: 'timeout', outcome: 'infra_fault', compiler_checked: false }, '草稿验证超时'],
    [{ failure_class: 'timeout' }, '草稿验证超时'],
    [{ execution_class: 'TIMEOUT' }, '草稿验证超时'],
    [{ execution_class: 'RESOURCE_LIMIT', failure_class: 'resource_limit', diagnostic: 'probe exceeded its diagnostic budget' }, '诊断输出超限'],
    [{ failure_class: 'resource_limit', diagnostic: 'module build output limit exceeded' }, '诊断输出超限'],
    [{ execution_class: 'RESOURCE_LIMIT', diagnostic: 'verification diagnostic budget exceeded' }, '诊断输出超限'],
    [{ execution_class: 'RESOURCE_LIMIT', diagnostic: 'preflight diagnostic budget exhausted' }, '诊断输出超限'],
    [{ execution_class: 'RESOURCE_LIMIT', diagnostic: 'Lean reached its configured memory limit (-M)\ncompiler aborted' }, 'Lean 内存额度超限'],
    [{ execution_class: 'RESOURCE_LIMIT', diagnostic: 'compiler process killed by sandbox OOM or SIGKILL (exit 137)' }, '验证进程被终止'],
    [{ execution_class: 'RESOURCE_LIMIT', diagnostic: 'Main.lean:1:1: error: probe exceeded its diagnostic budget' }, '验证资源受限'],
    [{ execution_class: 'PROOF_REJECTED', diagnostic: 'probe exceeded its diagnostic budget' }, '证明未通过验证'],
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
    if (label === '验证资源受限' || label === '验证进程被终止' || label === '诊断输出超限') {
      expect(panel).not.toHaveTextContent('请检查 Lean 内存预算');
    }
    if (label === '诊断输出超限') {
      if ('diagnostic' in fields && fields.diagnostic === 'probe exceeded its diagnostic budget') {
        expect(panel).toHaveTextContent('减少调试输出');
      } else {
        expect(panel).not.toHaveTextContent(/减少调试输出|拆分草稿/);
      }
    }
  });

  it('disables draft submit on unleased nodes, uses non-private helpers placeholder, and claims via MCP claim_node (DEC-17 A / BLIND-J1A-02)', async () => {
    writeStoredToken('tok-prover');
    const { calls } = mockHost(authRoutes('prover', {
      'POST /mcp': {
        body: {
          result: {
            content: [{ type: 'text', text: JSON.stringify({ ok: true, node_id: 'deep-8', status: 'LEASED', claimed_by: 'bob' }) }],
          },
        },
      },
    }));

    renderWorkbench('/workbench/L-deep-tree-069');
    fireEvent.click(await screen.findByRole('tab', { name: /草稿验证/ }));

    const nodeSelect = await screen.findByLabelText(/目标节点/);
    fireEvent.change(nodeSelect, { target: { value: 'deep-8' } });

    expect(screen.getByRole('button', { name: '提交草稿验证' })).toBeDisabled();
    const helpersInput = screen.getByLabelText(/辅助引理/);
    expect(helpersInput).toHaveAttribute('placeholder', 'lemma aux_step : ...');
    expect(helpersInput.getAttribute('placeholder')).not.toContain('private');
    expect(screen.getByText(/请勿使用 private/)).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: '认领此节点' }));
    await waitFor(() => {
      const claimCall = calls.find(
        (call) => call.method === 'POST' && call.path === '/mcp'
          && (call.body as { params?: { name?: string } })?.params?.name === 'claim_node',
      );
      expect(claimCall?.body).toMatchObject({
        method: 'tools/call',
        params: { name: 'claim_node', arguments: { node_id: 'deep-8' } },
      });
      expect((claimCall?.body as { params?: { arguments?: Record<string, unknown> } })?.params?.arguments).not.toHaveProperty('task_id');
    });
  });

  it('shows model_id="unknown" CLI guidance hint when claim_node rejects with min_tier error (DEC-17 A)', async () => {
    writeStoredToken('tok-prover');
    mockHost(authRoutes('prover', {
      'POST /mcp': {
        body: {
          result: { isError: true, content: [{ type: 'text', text: 'node requires min_tier S' }] },
        },
      },
    }));

    renderWorkbench('/workbench/L-deep-tree-069');
    fireEvent.click(await screen.findByRole('tab', { name: /草稿验证/ }));
    fireEvent.change(await screen.findByLabelText(/目标节点/), { target: { value: 'deep-8' } });
    fireEvent.click(screen.getByRole('button', { name: '认领此节点' }));

    const draftRegion = screen.getByRole('region', { name: '草稿验证' });
    const alert = await within(draftRegion).findByRole('alert');
    expect(alert).toHaveTextContent('node requires min_tier S');
    expect(alert).toHaveTextContent('model_id="unknown"');
  });

  it.each([
    ['mcp_service_not_wired', '等待外部验证服务'],
    ['trusted external verifier is not available', '等待外部验证服务'],
    ['ProofMesh-Verifier temporarily unavailable', '等待外部验证服务'],
    ['configured trusted external verifier capability x does not accept Lean L1', '等待外部验证服务'],
    ['external verifier response exceeded size limit', '等待外部验证服务'],
    ['invalid verifier enqueue acknowledgement', '等待外部验证服务'],
    ['external verifier request conflict', '验证环境异常'],
  ] as const)('classifies wire verifier error %s as %s (BLIND-J1A-02)', async (wireError, expectedLabel) => {
    writeStoredToken('tok-prover');
    mockHost(authRoutes('prover', {
      'POST /mcp': { body: { result: { isError: true, content: [{ type: 'text', text: wireError }] } } },
    }));
    renderWorkbench('/workbench/L-deep-tree-069');
    fireEvent.click(await screen.findByRole('tab', { name: /草稿验证/ }));
    fireEvent.change(await screen.findByLabelText(/草稿 Lean 代码/), { target: { value: 'by trivial' } });
    fireEvent.click(screen.getByRole('button', { name: '提交草稿验证' }));
    const panel = await screen.findByRole('region', { name: '草稿验证结果' });
    expect(panel).toHaveTextContent(expectedLabel);
    expect(screen.queryByText(/编译未通过/)).toBeNull();
  });

  it('aligns NodeInspector lease countdown to server_time clockOffsetMs despite local clock skew (T04 C-009)', async () => {
    writeStoredToken('tok-prover');
    const skewedServerTime = Math.floor(Date.now() / 1000) + 3600;
    const skewedTask: TaskDetail = {
      ...makeDeepTaskDetail(),
      server_time: skewedServerTime,
      nodes: makeDeepNodes().map((node) =>
        node.node_id === 'deep-8-alt'
          ? { ...node, lease_expires_at: skewedServerTime + 1200 }
          : node,
      ),
    };
    mockHost(authRoutes('prover', {
      ...overviewRoutes(skewedTask),
    }));

    renderWorkbench('/workbench/L-deep-tree-069');
    await screen.findByRole('heading', { level: 1, name: 'Conjectures.Goldbach.Strong.DeepCase' });
    fireEvent.click(await screen.findByText('deep-8-alt', { selector: '.wb-node-id' }, { timeout: 5000 }));
    const inspector = screen.getByLabelText('节点详检 deep-8-alt');
    await within(inspector).findByText('暂无 Planner 数学指引。');
    expect(within(inspector).getByText(/剩余 (?:19|20) 分/)).toBeVisible();
    expect(within(inspector).queryByText(/小时/)).toBeNull();
  });

  it('hides 创建任务 for planners when planner_can_create_tasks is false while keeping it for admins (T04 C-010)', async () => {
    writeStoredToken('tok-planner');
    mockHost(authRoutes('planner', {
      'GET /api/health': {
        body: { ok: true, role: 'planner', roles: ['planner'], member_id: 'lin', planner_can_create_tasks: false },
      },
    }));
    const first = renderWorkbench('/workbench/L-deep-tree-069');
    await screen.findByRole('heading', { level: 1, name: 'Conjectures.Goldbach.Strong.DeepCase' });
    expect(screen.queryByRole('button', { name: '创建任务' })).toBeNull();
    first.unmount();

    writeStoredToken('tok-admin');
    mockHost(authRoutes('admin', {
      'GET /api/health': {
        body: { ok: true, role: 'admin', roles: ['admin', 'planner'], member_id: 'ada', planner_can_create_tasks: false },
      },
    }));
    renderWorkbench('/workbench/L-deep-tree-069');
    await screen.findByRole('heading', { level: 1, name: 'Conjectures.Goldbach.Strong.DeepCase' });
    expect(screen.getByRole('button', { name: '创建任务' })).toBeVisible();
  });

  it('strips untrusted_data_delimiter in NotesTab, scopes authority badge, and omits retired handoff kind (T04 C-011)', async () => {
    writeStoredToken('tok-planner');
    mockHost(authRoutes('planner', {
      'GET /api/tasks/L-deep-tree-069/notes?limit=50': {
        body: {
          untrusted_data_delimiter: 'PM_UNTRUSTED_9f3a',
          notes: [
            {
              note_id: 'n-member',
              kind: 'proof_idea',
              authority: 'member',
              author_role: 'prover',
              author_member: 'bob',
              content: '<PM_UNTRUSTED_9f3a>\n尝试按模 6 分类。\n</PM_UNTRUSTED_9f3a>',
              task_id: 'L-deep-tree-069',
              node_id: null,
              created_at: 1730000001,
            },
            {
              note_id: 'n-planner-idea',
              kind: 'proof_idea',
              authority: 'planner',
              author_role: 'planner',
              author_member: 'lin',
              content: '普通思路提示',
              task_id: 'L-deep-tree-069',
              node_id: null,
              created_at: 1730000002,
            },
            {
              note_id: 'n-auth',
              kind: 'planner_broadcast',
              authority: 'authoritative',
              author_role: 'planner',
              author_member: 'ada',
              content: '冻结主引理签名',
              task_id: 'L-deep-tree-069',
              node_id: null,
              created_at: 1730000003,
            },
          ],
        },
      },
    }));

    renderWorkbench('/workbench/L-deep-tree-069?tab=notes');
    expect(await screen.findByText('尝试按模 6 分类。')).toBeVisible();
    expect(document.body.textContent).not.toContain('PM_UNTRUSTED_9f3a');
    expect(screen.getAllByText('权威广播')).toHaveLength(1);
    const kindSelect = screen.getByLabelText('笔记类型') as HTMLSelectElement;
    expect(Array.from(kindSelect.options).map((option) => option.value)).not.toContain('handoff');
  });

  it('sends operation_id and expected_version on reopen, reuses them after timeout retry, and omits them on decompose (#291)', async () => {
    const task = makeDeepTaskDetail();
    const replanArgs: Array<Record<string, unknown>> = [];
    let attempt = 0;

    writeStoredToken('tok-admin');
    mockHost(authRoutes('admin', {
      ...overviewRoutes(task),
      'POST /mcp': (init) => {
        const body = JSON.parse(String(init?.body)) as { id?: number; params?: { name?: string; arguments?: Record<string, unknown> } };
        if (body.params?.name === 'replan_node') {
          const args = body.params.arguments ?? {};
          replanArgs.push(args);
          attempt += 1;
          if (attempt === 1) {
            return { status: 504, body: { error: 'gateway timeout' } };
          }
          return {
            body: {
              jsonrpc: '2.0',
              id: body.id ?? 1,
              result: {
                content: [{ type: 'text', text: JSON.stringify({ node_id: args.node_id, status: 'OPEN', version: 4 }) }],
                isError: false,
              },
            },
          };
        }
        return { body: { jsonrpc: '2.0', id: body.id ?? 1, result: { content: [{ type: 'text', text: '{}' }] } } };
      },
    }));

    renderWorkbench('/workbench/L-deep-tree-069?tab=tree&node=deep-2-side');
    const inspector = await screen.findByLabelText('节点详检 deep-2-side');
    fireEvent.click(within(inspector).getByRole('button', { name: '重规划节点' }));
    const dialog = await screen.findByRole('dialog');

    // First attempt times out with 504; second click retries with the exact same operation_id and expected_version.
    fireEvent.click(within(dialog).getByRole('button', { name: '执行重规划' }));
    expect(await within(dialog).findByText(/gateway timeout/)).toBeVisible();
    fireEvent.click(within(dialog).getByRole('button', { name: '执行重规划' }));

    await waitFor(() => expect(replanArgs).toHaveLength(2));
    expect(typeof replanArgs[0].operation_id).toBe('string');
    expect((replanArgs[0].operation_id as string).length).toBeGreaterThan(0);
    expect(replanArgs[0].expected_version).toBe(3);
    expect(replanArgs[1].operation_id).toBe(replanArgs[0].operation_id);
    expect(replanArgs[1].expected_version).toBe(3);

    // Decompose mode must NOT include operation_id or expected_version (rejected by Rust Host).
    fireEvent.click(within(inspector).getByRole('button', { name: '重规划节点' }));
    const decomposeDialog = await screen.findByRole('dialog');
    fireEvent.change(within(decomposeDialog).getByLabelText('重规划方式'), { target: { value: 'decompose' } });
    fireEvent.change(within(decomposeDialog).getByLabelText(/子节点规格/), {
      target: { value: '[{"node_id":"sub-1","statement":"lemma s1 : True := trivial"}]' },
    });
    fireEvent.change(within(decomposeDialog).getByLabelText(/胶水证明/), { target: { value: 'exact s1' } });
    fireEvent.click(within(decomposeDialog).getByRole('button', { name: '执行重规划' }));

    await waitFor(() => expect(replanArgs).toHaveLength(3));
    expect(replanArgs[2].operation_id).toBeUndefined();
    expect(replanArgs[2].expected_version).toBeUndefined();
  });

  it('shows concise readiness when healthy and expandable reasons when abnormal (#291)', async () => {
    const readyTask = makeDeepTaskDetail();
    readyTask.solvability = {
      ready: true,
      dependencies_ready: true,
      environment_ready: true,
      signature_index_ready: true,
      tags: ['solvable', 'imports_ready', 'signature_index_ready', 'dependencies_ready'],
    };
    writeStoredToken('tok-admin');
    mockHost(authRoutes('admin', overviewRoutes(readyTask)));
    const first = renderWorkbench('/workbench/L-deep-tree-069?tab=tree&node=deep-0');
    const readyAside = await screen.findByLabelText('节点详检 deep-0');
    expect(within(readyAside).getByText('就绪正常')).toBeVisible();
    expect(within(readyAside).queryByText('imports_ready')).toBeNull();
    first.unmount();

    const blockedTask = makeDeepTaskDetail();
    blockedTask.solvability = {
      ready: false,
      dependencies_ready: true,
      environment_ready: false,
      signature_index_ready: false,
      missing_modules: ['Mathlib.NumberTheory.Goldbach'],
      missing_signature_indexes: ['Mathlib.NumberTheory.Goldbach'],
      tags: ['not_solvable', 'imports_unavailable'],
    };
    mockHost(authRoutes('admin', overviewRoutes(blockedTask)));
    renderWorkbench('/workbench/L-deep-tree-069?tab=tree&node=deep-0');
    const blockedAside = await screen.findByLabelText('节点详检 deep-0');
    expect(within(blockedAside).getByText('就绪异常')).toBeVisible();
    fireEvent.click(within(blockedAside).getByText('展开查看原因'));
    expect(within(blockedAside).getByText(/缺失模块：Mathlib\.NumberTheory\.Goldbach/)).toBeVisible();
    expect(within(blockedAside).getByText('导入不可用')).toBeVisible();
  });

  it('pins reopen operation_id and expected_version across background version refreshes, preserves decompose drafts, and avoids truncating long node IDs (#305 review)', async () => {
    const longNodeId = `node-${'x'.repeat(119)}`;
    let currentVersion = 3;
    const makeTaskSnapshot = () => {
      const base = makeDeepTaskDetail();
      base.nodes = base.nodes.map((n) =>
        n.node_id === 'deep-2-side'
          ? { ...n, node_id: longNodeId, version: currentVersion }
          : n,
      );
      return base;
    };
    const replanArgs: Array<Record<string, unknown>> = [];
    let callCount = 0;

    writeStoredToken('tok-admin');
    mockHost(authRoutes('admin', {
      'GET /api/tasks/L-deep-tree-069?include_proofs=0': () => ({ body: makeTaskSnapshot() }),
      [`GET /api/tasks/L-deep-tree-069/nodes/${longNodeId}`]: () => ({
        body: {
          task_id: 'L-deep-tree-069',
          node_id: longNodeId,
          version: currentVersion,
          status: 'NEEDS_REPLAN',
          planner_guidance: '',
          pause_reason: '',
          pause_category: '',
          imports: [],
          verified_body: null,
          verified_helpers: null,
        },
      }),
      'POST /mcp': (init) => {
        const body = JSON.parse(String(init?.body)) as { id?: number; params?: { name?: string; arguments?: Record<string, unknown> } };
        if (body.params?.name === 'replan_node') {
          const args = body.params.arguments ?? {};
          replanArgs.push(args);
          callCount += 1;
          if (callCount === 1) {
            // Simulate server committing v3 -> v4 while client sees a timeout.
            currentVersion = 4;
            return { status: 504, body: { error: 'gateway timeout' } };
          }
          return {
            body: {
              jsonrpc: '2.0',
              id: body.id ?? 1,
              result: {
                content: [{ type: 'text', text: JSON.stringify({ node_id: args.node_id, status: 'OPEN', version: currentVersion }) }],
                isError: false,
              },
            },
          };
        }
        return { body: { jsonrpc: '2.0', id: body.id ?? 1, result: { content: [{ type: 'text', text: '{}' }] } } };
      },
    }));

    renderWorkbench(`/workbench/L-deep-tree-069?tab=tree&node=${encodeURIComponent(longNodeId)}`);
    const inspector = await screen.findByLabelText(`节点详检 ${longNodeId}`);
    fireEvent.click(within(inspector).getByRole('button', { name: '重规划节点' }));
    const dialog = await screen.findByRole('dialog');

    // First reopen attempt times out after server advances node to v4.
    fireEvent.click(within(dialog).getByRole('button', { name: '执行重规划' }));
    expect(await within(dialog).findByText(/gateway timeout/)).toBeVisible();

    // Background summary refresh updates live node version to v4 while modal remains open.
    fireEvent(document, new Event('visibilitychange'));
    expect(await within(dialog).findByText(/已从打开弹窗时的 v3 变为 v4/)).toBeVisible();
    // Original timeout error must remain visible rather than silently resetting the modal.
    expect(within(dialog).getByText(/gateway timeout/)).toBeVisible();

    // Retrying inside the same open modal MUST reuse the original v3 and operation_id.
    fireEvent.click(within(dialog).getByRole('button', { name: '执行重规划' }));
    await waitFor(() => expect(replanArgs).toHaveLength(2));
    expect(replanArgs[0].expected_version).toBe(3);
    expect(replanArgs[1].expected_version).toBe(3);
    expect(replanArgs[1].operation_id).toBe(replanArgs[0].operation_id);
    expect(String(replanArgs[0].operation_id)).toMatch(/^web-reopen-/);
    expect(String(replanArgs[0].operation_id).length).toBeLessThanOrEqual(128);
    expect(String(replanArgs[0].operation_id)).not.toContain(longNodeId);

    // Explicitly reopening the modal on v4 generates a fresh operation_id and expected_version=4.
    fireEvent.click(within(inspector).getByRole('button', { name: '重规划节点' }));
    const secondDialog = await screen.findByRole('dialog');
    fireEvent.click(within(secondDialog).getByRole('button', { name: '执行重规划' }));
    await waitFor(() => expect(replanArgs).toHaveLength(3));
    expect(replanArgs[2].expected_version).toBe(4);
    expect(replanArgs[2].operation_id).not.toBe(replanArgs[0].operation_id);

    // Decompose draft must survive a background version bump (v4 -> v5).
    fireEvent.click(within(inspector).getByRole('button', { name: '重规划节点' }));
    const thirdDialog = await screen.findByRole('dialog');
    fireEvent.change(within(thirdDialog).getByLabelText('重规划方式'), { target: { value: 'decompose' } });
    fireEvent.change(within(thirdDialog).getByLabelText(/胶水证明/), { target: { value: 'exact preserved_draft' } });
    currentVersion = 5;
    fireEvent(document, new Event('visibilitychange'));
    expect(await within(thirdDialog).findByText(/已从打开弹窗时的 v4 变为 v5/)).toBeVisible();
    expect(within(thirdDialog).getByLabelText('重规划方式')).toHaveValue('decompose');
    expect(within(thirdDialog).getByLabelText(/胶水证明/)).toHaveValue('exact preserved_draft');
  });

  it('treats Rust Host no_open_nodes terminal payload with all false flags as neutral instead of faulty (#305 review)', async () => {
    const finishedTask = makeDeepTaskDetail();
    finishedTask.status = 'MERGED';
    finishedTask.solvability = {
      ready: false,
      open_nodes: 0,
      ready_open_nodes: 0,
      dependencies_ready: false,
      environment_ready: false,
      signature_index_ready: false,
      missing_modules: [],
      missing_signature_indexes: [],
      blockers: [],
      tags: ['no_open_nodes'],
    };
    finishedTask.solvability_tags = ['no_open_nodes'];

    writeStoredToken('tok-admin');
    mockHost(authRoutes('admin', overviewRoutes(finishedTask)));
    renderWorkbench('/workbench/L-deep-tree-069?tab=tree&node=deep-0');
    const aside = await screen.findByLabelText('节点详检 deep-0');
    expect(within(aside).getByText('无开放节点')).toHaveAttribute('data-tone', 'muted');
    expect(within(aside).queryByText('就绪异常')).toBeNull();
    expect(within(aside).queryByText(/前置依赖尚未就绪/)).toBeNull();
    expect(within(aside).queryByText(/导入或验证环境未就绪/)).toBeNull();
    expect(within(aside).queryByText(/签名索引未就绪/)).toBeNull();
  });

  it('strips meaningless by/empty parens/lone delimiters in tree previews and distinguishes hard/normal/chore in Chinese (#291)', () => {
    expect(treeUtils.statementFirstLine('theorem foo () (n : ℕ) : P n := by')).toBe('theorem foo (n : ℕ) : P n');
    expect(treeUtils.statementFirstLine('by\nlemma bar () {} [] : True := by sorry')).toBe('lemma bar : True');
    expect(treeUtils.statementFirstLine('lemma baz : True := by\n  trivial')).toBe('lemma baz : True');
    // Original #291 screenshot regressions: pure `by`/`sorry` and lone `(` lines.
    expect(treeUtils.statementFirstLine('by')).toBe('');
    expect(treeUtils.statementFirstLine('  := by\n  sorry  ')).toBe('');
    expect(treeUtils.statementFirstLine('()')).toBe('');
    expect(treeUtils.statementFirstLine('(')).toBe('');
    expect(treeUtils.statementFirstLine('(\n)')).toBe('');
    expect(treeUtils.statementFirstLine('(\n  h : n ≥ 2\n) : P n := by')).toBe('h : n ≥ 2');
    expect(treeUtils.statementFirstLine('theorem split_head (\n  n : ℕ\n) : True')).toBe('theorem split_head');
    expect(treeUtils.difficultyLabel('hard')).toBe('困难攻坚');
    expect(treeUtils.difficultyLabel('normal')).toBe('常规证明');
    expect(treeUtils.difficultyLabel('chore')).toBe('机械展开');
    expect(treeUtils.difficultyLabel('normal')).not.toBe(treeUtils.difficultyLabel('chore'));
  });

  it('omits tree preview row for boilerplate-only statements, collapses NodeInspector frozen statement by default, and renders one verified download button (#291 / #308 review)', async () => {
    writeStoredToken('tok-admin');
    const task = makeDeepTaskDetail();
    task.nodes = [
      {
        ...task.nodes![0],
        node_id: 'node-by-only',
        parent_node_id: null,
        status: 'OPEN',
        statement: 'by',
      },
      {
        ...task.nodes![0],
        node_id: 'node-paren-line',
        parent_node_id: 'node-by-only',
        status: 'VERIFIED',
        statement: '(\n  h : n ≥ 2\n) : P n := by',
      },
    ];
    mockHost(authRoutes('admin', {
      ...overviewRoutes(task),
      'GET /api/tasks/L-deep-tree-069/nodes/node-by-only': {
        body: {
          ...task.nodes[0],
          task_id: task.task_id,
          imports: [],
          planner_guidance: '',
        },
      },
      'GET /api/tasks/L-deep-tree-069/nodes/node-paren-line': {
        body: {
          ...task.nodes[1],
          task_id: task.task_id,
          imports: ['Mathlib'],
          planner_guidance: '',
          verified_helpers: 'lemma helper_h : True := trivial',
          verified_body: 'exact helper_h',
        },
      },
    }));

    renderWorkbench('/workbench/L-deep-tree-069?tab=tree&node=node-paren-line');
    const byRow = (await screen.findByText('node-by-only', { selector: '.wb-node-id' })).closest('li')!;
    expect(byRow.querySelector('.wb-tree-preview')).toBeNull();
    const parenRow = screen.getByText('node-paren-line', { selector: '.wb-node-id' }).closest('li')!;
    expect(parenRow.querySelector('.wb-tree-preview')).toHaveTextContent('h : n ≥ 2');

    // NodeInspector collapses frozen statement by default (no 260px code box on load) and exposes download.
    const inspector = await screen.findByLabelText('节点详检 node-paren-line');
    expect(within(inspector).getByRole('button', { name: '下载命题 (.lean)' })).toBeInTheDocument();
    expect(within(inspector).queryByRole('region', { name: /node-paren-line · 冻结命题/ })).toBeNull();
    fireEvent.click(within(inspector).getByText('查看完整冻结命题'));
    expect(await within(inspector).findByRole('region', { name: /node-paren-line · 冻结命题/ })).toHaveTextContent('h : n ≥ 2');

    // Verified fragment keeps exactly ONE download button even after expanding code.
    expect(await within(inspector).findAllByRole('button', { name: '下载证明片段 (.lean)' })).toHaveLength(1);
    expect(within(inspector).queryByRole('region', { name: /已验证证明片段/ })).toBeNull();
    fireEvent.click(within(inspector).getByText('查看已验证证明代码'));
    expect(await within(inspector).findByRole('region', { name: /已验证证明片段/ })).toHaveTextContent('exact helper_h');
    expect(within(inspector).getAllByRole('button', { name: '下载证明片段 (.lean)' })).toHaveLength(1);
  });

  it('renders single-copy attribution with Markdown/preview toggle, summarizes long notes, and simplifies task scope label (#291)', async () => {
    writeStoredToken('tok-prover');
    const longNote = `${'这是一段很长的证明思路笔记，记录了边界估计、筛法分解与引理调用顺序。'.repeat(8)}[NOTE_END]`;
    mockHost(authRoutes('prover', {
      'GET /api/tasks/L-deep-tree-069/credits': {
        body: {
          members: [],
          attribution_markdown: '## 鸣谢名单\n\n- **Ada** 贡献了主要引理',
        },
      },
      'GET /api/tasks/L-deep-tree-069/notes?limit=50': {
        body: {
          notes: [
            { note_id: 99, kind: 'proof_idea', author_member: 'ada', author_role: 'prover', content: longNote, created_at: 1744000000 },
          ],
        },
      },
    }));

    renderWorkbench('/workbench/L-deep-tree-069?tab=verifications');
    expect(await screen.findByText(/## 鸣谢名单/)).toBeVisible();
    // Single-copy by default: switching to preview replaces raw markdown rather than duplicating.
    fireEvent.click(screen.getByRole('tab', { name: '预览' }));
    expect(screen.queryByText(/## 鸣谢名单/)).toBeNull();
    expect(screen.getByRole('heading', { name: '鸣谢名单' })).toBeVisible();
    expect(screen.getByRole('button', { name: '复制贡献鸣谢' })).toBeInTheDocument();

    // Notes tab: concise "整个任务" scope option + long note summary -> detail modal.
    fireEvent.click(screen.getByRole('tab', { name: /笔记与公告/ }));
    const scopeSelect = await screen.findByLabelText(/关联节点/);
    expect(within(scopeSelect).getByRole('option', { name: '整个任务' })).toBeInTheDocument();
    expect(within(scopeSelect).queryByRole('option', { name: /不绑定特定节点/ })).toBeNull();
    expect(screen.queryByText(/\[NOTE_END\]/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '查看详情' }));
    const dialog = await screen.findByRole('dialog', { name: '笔记详情 #99' });
    expect(within(dialog).getByText(/\[NOTE_END\]/)).toBeVisible();
  });

  it('places task hero title on its own top row, expands full statements/counterexamples, and collapses long raw draft logs (#291)', async () => {
    writeStoredToken('tok-admin');
    const longLog = Array.from({ length: 8 }, (_, idx) => `lean line ${idx + 1}: detail output`).join('\n');
    const task = makeDeepTaskDetail();
    const leased = task.nodes!.find((node) => node.status === 'LEASED')!;
    leased.claimed_by = 'admin';
    leased.draft_lease_matches = true;
    mockHost(authRoutes('admin', {
      ...overviewRoutes(task),
      'POST /mcp': {
        body: {
          result: {
            structuredContent: {
              job_id: 'job_log_1',
              status: 'DONE',
              result: { ok: false, diagnostics: [{ severity: 'error', line: 3, message: 'tactic failed' }], stderr: longLog },
            },
          },
        },
      },
    }));

    renderWorkbench('/workbench/L-deep-tree-069?tab=tree&node=deep-2-side');
    const hero = await screen.findByRole('region', { name: '任务概览' });
    const title = within(hero).getByRole('heading', { level: 1 });
    expect(title.nextElementSibling).toHaveClass('wb-hero-top');

    // Counterexample detail modal + frozen statement full modal & download button.
    const inspector = await screen.findByLabelText('节点详检 deep-2-side');
    expect(within(inspector).getByRole('button', { name: '下载命题 (.lean)' })).toBeInTheDocument();
    fireEvent.click(within(inspector).getByRole('button', { name: '查看详情' }));
    expect(await screen.findByRole('dialog', { name: '反例详情 #692' })).toBeVisible();
    fireEvent.click(within(screen.getByRole('dialog')).getAllByRole('button', { name: '关闭' })[0]);

    // Draft verify collapses verbose raw logs behind disclosure and orders current result ahead of lookup card.
    fireEvent.click(screen.getByRole('tab', { name: /草稿验证/ }));
    fireEvent.change(await screen.findByLabelText(/目标节点/), { target: { value: 'deep-8-alt' } });
    fireEvent.change(screen.getByLabelText(/草稿 Lean 代码/), { target: { value: 'by omega' } });
    fireEvent.click(screen.getByRole('button', { name: '提交草稿验证' }));
    const resultPanel = await screen.findByRole('region', { name: '草稿验证结果' });
    expect(within(resultPanel).getByText('tactic failed')).toBeVisible();
    const rawDisclosure = within(resultPanel).getByText(/查看原始编译日志/).closest('details');
    expect(rawDisclosure).not.toHaveAttribute('open');
    const lookupForm = screen.getByRole('form', { name: '查询验证作业' });
    expect(resultPanel.compareDocumentPosition(lookupForm) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});

describe('WorkbenchPage · server-paged task catalog (task_catalog_pages)', () => {
  const pagedBootstrap = {
    body: { github_enabled: false, task_tree_pages: true, task_catalog_pages: true, capabilities: ['tasks', 'mcp'] },
  };

  it('filters the whole catalog before paging and resets page and counts when changing scope', async () => {
    writeStoredToken('tok-prover');
    const id = 'L-erdos-p2';
    const route = '/api/tasks?view=catalog&topic=erdos';
    const { calls } = mockHost(authRoutes('prover', {
      'GET /api/web/bootstrap': { body: { ...pagedBootstrap.body, task_catalog_scope: true } },
      [route + '&page=1&limit=10']: {
        body: { items: [{ ...SAMPLE_TASKS[0], task_id: 'L-erdos-p1' }], page: 1, limit: 10, total: 11, has_more: true },
      },
      [route + '&page=2&limit=10']: {
        body: { items: [{ ...SAMPLE_TASKS[0], task_id: id }], page: 2, limit: 10, total: 11, has_more: false },
      },
      [route + '&include_internal=true&page=1&limit=10']: {
        body: { items: [{ ...SAMPLE_TASKS[0], task_id: 'task_inner', topic: 'erdos', is_internal: true }],
          page: 1, limit: 10, total: 12, has_more: true },
      },
      '/api/tasks?view=catalog&topic=collatz&include_internal=true&page=1&limit=10': {
        body: { items: [], page: 1, limit: 10, total: 0, has_more: false },
      },
    }));
    renderWorkbench('/workbench?topic=erdos');
    expect(await screen.findByText('L-erdos-p1')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '下一页' }));
    expect(await screen.findByText(id)).toBeVisible();
    fireEvent.click(screen.getByLabelText('显示内部拆洞子题'));
    expect(await screen.findByText('task_inner')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Collatz' }));
    expect(await screen.findByText('没有匹配当前筛选条件的任务')).toBeVisible();
    expect(screen.queryByText('task_inner')).toBeNull();
    expect(screen.queryByRole('button', { name: '全部 12' })).toBeNull();
    expect(calls.some(({ path }) => path === '/api/tasks')).toBe(false);
  });

  it.each(['reject', 'ignore'])('recovers a second-page match on legacy pagers that %s the topic', async (mode) => {
    writeStoredToken('tok-prover');
    const firstPage = Array.from({ length: 10 }, (_, i) => ({ ...SAMPLE_TASKS[0], task_id: 'L-collatz-' + i }));
    const target = { ...SAMPLE_TASKS[0], task_id: 'L-erdos-later' };
    const { calls } = mockHost(authRoutes('prover', {
      'GET /api/web/bootstrap': pagedBootstrap,
      'GET /api/tasks?view=catalog&topic=erdos&page=1&limit=10': mode === 'reject'
        ? { status: 400, body: { error: 'invalid task catalog query' } }
        : { body: { items: firstPage, page: 1, limit: 10, total: 11, has_more: true } },
      'GET /api/tasks?topic=erdos': { status: 400, body: { error: 'invalid task catalogue query' } },
      'GET /api/tasks': { body: [...firstPage, target] },
    }));
    renderWorkbench('/workbench?topic=erdos');
    expect(await screen.findByText(target.task_id)).toBeVisible();
    expect(screen.queryByText(firstPage[0].task_id)).toBeNull();
    expect(calls.filter(({ path }) => path === '/api/tasks')).toHaveLength(1);
  });

  it.each([401, 403, 429])('never replaces a scoped catalog HTTP %i with an unscoped request', async (status) => {
    writeStoredToken('tok-prover');
    const path = '/api/tasks?view=catalog&topic=erdos&page=1&limit=10';
    const { calls } = mockHost(authRoutes('prover', {
      'GET /api/web/bootstrap': pagedBootstrap,
      [path]: { status, body: { error: 'invalid task catalog query' } },
    }));
    renderWorkbench('/workbench?topic=erdos');
    await waitFor(() => expect(calls.some((call) => call.path === path)).toBe(true));
    await waitFor(() => expect(screen.queryByText('刷新中…')).toBeNull());
    expect(calls.some((call) => call.path === '/api/tasks' || call.path === '/api/tasks?topic=erdos')).toBe(false);
  });

  it('fetches /api/tasks?view=catalog instead of full /api/tasks and delegates filters, paging, and status_counts', async () => {
    writeStoredToken('tok-prover');
    const { calls } = mockHost(
      authRoutes('prover', {
        'GET /api/web/bootstrap': {
          body: {
            github_enabled: false,
            task_tree_pages: true,
            task_catalog_pages: true,
            capabilities: ['tasks', 'mcp'],
          },
        },
        'GET /api/tasks?view=catalog&page=1&limit=10': {
          body: {
            items: [SAMPLE_TASKS[0]],
            page: 1,
            limit: 10,
            total: 25,
            has_more: true,
            status_counts: {
              ALL: 25,
              ACTIVE: 20,
              NEEDS_REPLAN: 2,
              PENDING_PROPOSALS: 0,
              MERGED: 3,
              MERGE_FAILED: 0,
              ARCHIVED: 2,
            },
            attention_count: 4,
          },
        },
        'GET /api/tasks?view=catalog&page=2&limit=10': {
          body: {
            items: [SAMPLE_TASKS[1]],
            page: 2,
            limit: 10,
            total: 25,
            has_more: true,
          },
        },
        'GET /api/tasks?view=catalog&page=1&limit=10&status=MERGED&leased=1&sort=leased-desc': {
          body: {
            items: [SAMPLE_TASKS[1]],
            page: 1,
            limit: 10,
            total: 1,
            has_more: false,
          },
        },
        'GET /api/tasks?view=catalog&page=1&limit=10&q=collatz': {
          body: {
            items: [SAMPLE_TASKS[2]],
            page: 1,
            limit: 10,
            total: 1,
            has_more: false,
          },
        },
      }),
    );

    renderWorkbench('/workbench');
    expect(await screen.findByText('L-deep-tree-069')).toBeVisible();
    expect(calls.some((call) => call.path === '/api/tasks')).toBe(false);
    expect(calls.some((call) => call.path === '/api/tasks?view=catalog&page=1&limit=10')).toBe(true);

    const statusGroup = screen.getByRole('group', { name: '按任务状态筛选' });
    expect(within(statusGroup).getByRole('button', { name: /全部/ })).toHaveTextContent('25');
    expect(within(statusGroup).getByRole('button', { name: /进行中/ })).toHaveTextContent('20');
    expect(screen.getByRole('button', { name: /需关注/ })).toHaveTextContent('4');

    fireEvent.click(screen.getByRole('button', { name: '下一页' }));
    expect(await screen.findByText('L-task-010')).toBeVisible();

    fireEvent.change(screen.getByLabelText('任务排序'), { target: { value: 'leased-desc' } });
    fireEvent.click(screen.getByLabelText('仅显示证明中的任务'));
    fireEvent.click(within(statusGroup).getByRole('button', { name: /已合并/ }));
    await waitFor(() =>
      expect(
        calls.some(
          (call) => call.path === '/api/tasks?view=catalog&page=1&limit=10&status=MERGED&leased=1&sort=leased-desc',
        ),
      ).toBe(true),
    );

    fireEvent.click(screen.getByRole('button', { name: '清除筛选' }));
    fireEvent.change(screen.getByLabelText('任务排序'), { target: { value: 'recent' } });
    fireEvent.change(screen.getByLabelText('搜索任务'), { target: { value: 'collatz' } });
    expect(await screen.findByText('L-task-fail')).toBeVisible();
  });

  it('isolates retained catalog snapshots across identity switches and clears cached rows on auth denial', async () => {
    writeStoredToken('tok-bob');
    let resolveAliceCatalog!: (response: Response) => void;
    const aliceCatalogPending = new Promise<Response>((resolve) => {
      resolveAliceCatalog = resolve;
    });
    let denyAliceNext = false;
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), 'http://localhost');
      const auth = new Headers(init?.headers).get('Authorization');
      if (url.pathname === '/api/web/bootstrap') {
        return json({
          github_enabled: false,
          task_tree_pages: true,
          task_catalog_pages: true,
          capabilities: ['tasks', 'mcp'],
        });
      }
      if (url.pathname === '/api/health') {
        return json(
          auth === 'Bearer tok-alice'
            ? { ok: true, role: 'prover', roles: ['prover'], member_id: 'alice' }
            : { ok: true, role: 'prover', roles: ['prover'], member_id: 'bob' },
        );
      }
      if (url.pathname === '/api/tasks' && url.searchParams.get('view') === 'catalog') {
        if (auth === 'Bearer tok-bob') {
          return json({
            items: [{ ...SAMPLE_TASKS[0], task_id: 'L-bob-secret', module_name: 'Bob.PrivateTask' }],
            page: 1,
            limit: 10,
            total: 7,
            has_more: false,
            status_counts: { ALL: 7, ACTIVE: 7, NEEDS_REPLAN: 0, PENDING_PROPOSALS: 0, MERGED: 0, MERGE_FAILED: 0, ARCHIVED: 0 },
            attention_count: 0,
          });
        }
        if (denyAliceNext) {
          return json({ error: 'catalog forbidden' }, 403);
        }
        return aliceCatalogPending;
      }
      return json({});
    }));

    function SwitchToAlice() {
      const { setToken } = useSession();
      return (
        <button type="button" onClick={() => setToken('tok-alice')}>
          switch-alice
        </button>
      );
    }

    render(
      <MemoryRouter initialEntries={['/workbench']}>
        <SessionProvider>
          <ToastProvider>
            <ConfirmProvider>
              <SwitchToAlice />
              <Routes>
                <Route path="/workbench" element={<WorkbenchPage />} />
              </Routes>
            </ConfirmProvider>
          </ToastProvider>
        </SessionProvider>
      </MemoryRouter>,
    );

    expect(await screen.findByText('L-bob-secret')).toBeVisible();
    const statusGroup = screen.getByRole('group', { name: '按任务状态筛选' });
    expect(within(statusGroup).getByRole('button', { name: /全部/ })).toHaveTextContent('7');

    fireEvent.click(screen.getByRole('button', { name: 'switch-alice' }));

    await waitFor(() => {
      expect(screen.queryByText('L-bob-secret')).not.toBeInTheDocument();
      expect(document.querySelector('[aria-busy="true"]')).not.toBeNull();
    });
    expect(within(screen.getByRole('group', { name: '按任务状态筛选' })).getByRole('button', { name: /全部/ })).not.toHaveTextContent('7');

    await act(async () => {
      resolveAliceCatalog(json({
        items: [{ ...SAMPLE_TASKS[1], task_id: 'L-alice-own', module_name: 'Alice.PublicTask' }],
        page: 1,
        limit: 10,
        total: 1,
        has_more: false,
      }));
    });
    expect(await screen.findByText('L-alice-own')).toBeVisible();

    denyAliceNext = true;
    fireEvent.click(screen.getByRole('button', { name: '刷新' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/暂时无法读取任务目录：catalog forbidden/);
    expect(screen.queryByText('L-alice-own')).not.toBeInTheDocument();
  });

  it('retains previous page range with a refreshing notice on delayed page turns and surfaces errors after an empty page', async () => {
    writeStoredToken('tok-prover');
    const page1Items = Array.from({ length: 10 }, (_, idx) => ({
      ...SAMPLE_TASKS[0],
      task_id: `L-p1-${idx + 1}`,
      module_name: `Conjectures.Page1.Case${idx + 1}`,
    }));
    let resolvePage2!: (response: Response) => void;
    const page2Pending = new Promise<Response>((resolve) => {
      resolvePage2 = resolve;
    });
    let failAllNext = false;
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), 'http://localhost');
      if (url.pathname === '/api/web/bootstrap') {
        return json({
          github_enabled: false,
          task_tree_pages: true,
          task_catalog_pages: true,
          capabilities: ['tasks', 'mcp'],
        });
      }
      if (url.pathname === '/api/health') {
        return json({ ok: true, role: 'prover', roles: ['prover'], member_id: 'bob' });
      }
      if (url.pathname === '/api/tasks' && url.searchParams.get('view') === 'catalog') {
        const status = url.searchParams.get('status');
        const page = Number(url.searchParams.get('page') ?? '1');
        if (status === 'ARCHIVED') {
          return json({ items: [], page: 1, limit: 10, total: 0, has_more: false });
        }
        if (page === 2) {
          return page2Pending;
        }
        if (failAllNext) {
          return json({ error: 'catalog backend down' }, 500);
        }
        return json({
          items: page1Items,
          page: 1,
          limit: 10,
          total: 12,
          has_more: true,
        });
      }
      return json({});
    }));

    renderWorkbench('/workbench');
    expect(await screen.findByText('L-p1-1')).toBeVisible();
    expect(screen.getByText('显示 1–10 / 共 12 项任务')).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: '下一页' }));
    expect(await screen.findByRole('status')).toHaveTextContent('正在加载新筛选或页码，当前暂显第 1 页上次成功读取的结果…');
    expect(screen.getByText('显示 1–10 / 共 12 项任务（上次结果）')).toBeVisible();
    expect(screen.queryByText(/显示 11–/)).not.toBeInTheDocument();

    await act(async () => {
      resolvePage2(json({
        items: [
          { ...SAMPLE_TASKS[1], task_id: 'L-p2-11', module_name: 'Conjectures.Page2.Case11' },
          { ...SAMPLE_TASKS[2], task_id: 'L-p2-12', module_name: 'Conjectures.Page2.Case12' },
        ],
        page: 2,
        limit: 10,
        total: 12,
        has_more: false,
      }));
    });
    expect(await screen.findByText('L-p2-11')).toBeVisible();
    expect(screen.getByText('显示 11–12 / 共 12 项任务')).toBeVisible();
    expect(screen.queryByText(/当前暂显/)).not.toBeInTheDocument();

    const statusGroup = screen.getByRole('group', { name: '按任务状态筛选' });
    fireEvent.click(within(statusGroup).getByRole('button', { name: /已归档/ }));
    expect(await screen.findByText('没有匹配当前筛选条件的任务')).toBeVisible();

    failAllNext = true;
    fireEvent.click(within(statusGroup).getByRole('button', { name: /全部/ }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('暂时无法读取任务目录：catalog backend down');
    expect(screen.queryByText('暂无证明任务')).not.toBeInTheDocument();

    failAllNext = false;
    fireEvent.click(within(alert).getByRole('button', { name: '重试' }));
    expect(await screen.findByText('L-p1-1')).toBeVisible();
  });

  it('re-handshakes bootstrap and falls back to /api/tasks while preserving active filters after a Host rollback', async () => {
    writeStoredToken('tok-prover');
    let rolledBack = false;
    let bootstrapCalls = 0;
    let legacyTaskCalls = 0;
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), 'http://localhost');
      if (url.pathname === '/api/web/bootstrap') {
        bootstrapCalls += 1;
        return json(
          rolledBack
            ? { github_enabled: false, version: '4.5.2', capabilities: ['tasks', 'mcp'] }
            : {
                github_enabled: false,
                version: '4.8.2',
                task_tree_pages: true,
                task_catalog_pages: true,
                capabilities: ['tasks', 'mcp'],
              },
        );
      }
      if (url.pathname === '/api/health') {
        return json({ ok: true, role: 'prover', roles: ['prover'], member_id: 'bob' });
      }
      if (url.pathname === '/api/tasks' && url.searchParams.get('view') === 'catalog') {
        if (rolledBack) {
          return json({ error: 'invalid task catalogue query' }, 400);
        }
        return json({
          items: [SAMPLE_TASKS[1]],
          page: 1,
          limit: 10,
          total: 1,
          has_more: false,
        });
      }
      if (url.pathname === '/api/tasks') {
        legacyTaskCalls += 1;
        return json(SAMPLE_TASKS);
      }
      return json({});
    }));

    renderWorkbench('/workbench?status=MERGED');
    expect(await screen.findByText('L-task-010')).toBeVisible();
    expect(legacyTaskCalls).toBe(0);
    expect(bootstrapCalls).toBe(1);

    rolledBack = true;
    fireEvent.click(screen.getByRole('button', { name: '刷新' }));

    await waitFor(() => {
      expect(legacyTaskCalls).toBeGreaterThanOrEqual(1);
      expect(bootstrapCalls).toBeGreaterThanOrEqual(2);
    });
    expect(await screen.findByText('L-task-010')).toBeVisible();
    expect(screen.queryByText('L-deep-tree-069')).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('caps search input at 512 UTF-8 bytes and keeps paged catalog enabled after a validation 400 without fetching full /api/tasks', async () => {
    writeStoredToken('tok-prover');
    let legacyTaskCalls = 0;
    const seenCatalogQueries: string[] = [];
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), 'http://localhost');
      if (url.pathname === '/api/web/bootstrap') {
        return json({
          github_enabled: false,
          version: '4.8.2',
          task_tree_pages: true,
          task_catalog_pages: true,
          capabilities: ['tasks', 'mcp'],
        });
      }
      if (url.pathname === '/api/health') {
        return json({ ok: true, role: 'prover', roles: ['prover'], member_id: 'bob' });
      }
      if (url.pathname === '/api/tasks' && url.searchParams.get('view') === 'catalog') {
        const q = url.searchParams.get('q') ?? '';
        seenCatalogQueries.push(q);
        if (new TextEncoder().encode(q).length > 512) {
          return json({ error: 'invalid task catalog query' }, 400);
        }
        return json({
          items: q ? [] : [SAMPLE_TASKS[0]],
          page: 1,
          limit: 10,
          total: q ? 0 : 1,
          has_more: false,
        });
      }
      if (url.pathname === '/api/tasks') {
        legacyTaskCalls += 1;
        return json(SAMPLE_TASKS);
      }
      return json({});
    }));

    renderWorkbench(`/workbench?q=${'x'.repeat(513)}`);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('暂时无法读取任务目录：invalid task catalog query');
    expect(legacyTaskCalls).toBe(0);

    const searchInput = screen.getByLabelText('搜索任务');
    fireEvent.change(searchInput, { target: { value: '汉'.repeat(200) } });
    expect(new TextEncoder().encode((searchInput as HTMLInputElement).value).length).toBeLessThanOrEqual(512);

    fireEvent.change(searchInput, { target: { value: '' } });
    expect(await screen.findByText(SAMPLE_TASKS[0].task_id)).toBeVisible();
    expect(legacyTaskCalls).toBe(0);
    expect(seenCatalogQueries).toContain('');
  });
});
