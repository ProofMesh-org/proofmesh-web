import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { AdminView } from '../src/features/admin/AdminView';
import type { AdminOverview, AdminWorker } from '../src/features/admin/types';
import { formatTimestamp } from '../src/core/format';

const mocks = vi.hoisted(() => ({
  api: {},
  fetch: vi.fn(),
  prompt: vi.fn(),
  toast: vi.fn(),
  setStatus: vi.fn(),
  refresh: vi.fn(),
  mutate: vi.fn(),
  setToken: vi.fn(),
  forgetToken: vi.fn(),
  signOutGithub: vi.fn(),
}));

let currentOverview: AdminOverview | null = null;

vi.mock('@/core/session', () => ({
  useApi: () => mocks.api,
  useSession: () => ({
    token: 'admin-token',
    connected: true,
    authEpoch: 0,
    identity: 'admin',
    bootstrap: { github_enabled: false },
    setToken: mocks.setToken,
    forgetToken: mocks.forgetToken,
    signOutGithub: mocks.signOutGithub,
  }),
}));

vi.mock('@/core/hooks', () => ({
  useQuery: () => ({
    data: currentOverview,
    error: null,
    loading: false,
    updatedAt: 0,
    refresh: mocks.refresh,
    mutate: mocks.mutate,
  }),
}));

vi.mock('@/core/ui', () => ({
  useUI: () => ({
    toast: mocks.toast,
    setStatus: mocks.setStatus,
    prompt: mocks.prompt,
    confirm: vi.fn(),
    alert: vi.fn(),
  }),
}));

const STAMP = 1_767_225_600;
const originalSecureContext = Object.getOwnPropertyDescriptor(window, 'isSecureContext');

function makeWorker(workerId: string, overrides: AdminWorker = {}): AdminWorker {
  return {
    worker_id: workerId,
    status: 'ONLINE',
    trusted: true,
    active_jobs: 1,
    max_concurrency: 2,
    worker_version: '1.2.3',
    health_status: 'HEALTHY',
    ...overrides,
  };
}

function makeOverview(workers: AdminWorker[], advancedWorkerAuthorization = false): AdminOverview {
  return {
    config: {
      advanced_worker_authorization: advancedWorkerAuthorization,
      persistent: true,
      controls: [],
      deployment: [],
      goldbach_focus: {
        registered: false,
        candidates: [],
        editable: false,
        overridden: false,
        error: '测试环境未启用自动攻关',
        value: { enabled: false, focus_limit: 0, mode: 'manual', task_ids: [] },
      },
    },
    live: {
      workers,
      alerts: [],
      runtime: {
        server_time: STAMP,
        host_started_at: STAMP - 60,
        verify_runs_total: 0,
        verify_runs_passed: 0,
        verify_pass_rate_pct: 0,
        total_compile_seconds: 0,
      },
      online: {
        total_nodes: 0,
        role_counts: { planner: 0, prover: 0, verifier: workers.length, researcher: 0 },
        planners: { members: [] },
        provers: { count: 0, active_leased_nodes: 0, members: [] },
        verifiers: {
          mode: 'remote',
          backend: 'test',
          busy_slots: 0,
          total_slots: workers.length,
          jobs: {},
        },
      },
      outcomes: {
        tasks_active: 0,
        tasks_merged: 0,
        tasks_total: 0,
        leased_nodes: 0,
        open_nodes: 0,
        needs_replan_nodes: 0,
        pending_replan_proposals: 0,
        accepted_decompositions: 0,
        verified_leaves: 0,
        verified_lines: 0,
        assisted_handoffs: 0,
        useful_replan_triggers: 0,
      },
    },
    broadcasts: {
      schedule: { mode: 'normal', generation: 0, task_id: null },
      notices: [],
      leases: [],
    },
    gateway: null,
  };
}

function renderWorkers(workers: AdminWorker[], advancedWorkerAuthorization = false) {
  currentOverview = makeOverview(workers, advancedWorkerAuthorization);
  const result = render(<AdminView />);
  const table = result.container.querySelector<HTMLTableElement>('#admin-workers table');
  if (!table) throw new Error('#admin-workers table was not rendered');
  return { ...result, table };
}

function bodyRows(table: HTMLTableElement): HTMLTableRowElement[] {
  return Array.from(table.querySelectorAll<HTMLTableRowElement>('tbody tr'));
}

function headerLabels(table: HTMLTableElement): Array<string | null> {
  return Array.from(table.querySelectorAll('thead th'), (cell) => cell.textContent);
}

function expectNoBrokenText(value: string | null) {
  expect(value).not.toMatch(/undefined|null|\[object Object\]/);
}

function makeLayoutWorkers(): AdminWorker[] {
  return [
    makeWorker('worker-a', {
      member_id: 'member-a',
      advanced_admitted: true,
      advanced_authorized: true,
      last_selfcheck: { checks: { alpha: { ok: true, duration_ms: 11 } } },
      cooldown_until: STAMP,
    }),
    makeWorker('worker-b', {
      member_id: 'member-b',
      advanced_authorized: true,
      health_status: 'COOLDOWN',
      cooldown_reason: 'MANUAL',
      last_selfcheck: { checks: { beta: { ok: false, execution_class: 'FAILED', duration_ms: 22 } } },
      cooldown_until: STAMP + 60,
    }),
    makeWorker('worker-c', {
      member_id: 'member-c',
      last_selfcheck: { checks: { gamma: { lean_version: 'Lean test' } } },
      cooldown_until: null,
    }),
  ];
}

function expectCoreColumns(table: HTMLTableElement) {
  expect(headerLabels(table).slice(6, 9)).toEqual(['最近自检', '冷静期', '操作']);
  const rows = bodyRows(table);
  expect(rows).toHaveLength(3);

  const expected = [
    { selfcheck: 'alpha · 通过 · 11 ms', cooldown: formatTimestamp(STAMP), action: '设置冷静' },
    { selfcheck: 'beta · FAILED · 22 ms', cooldown: formatTimestamp(STAMP + 60), action: '解除冷静' },
    { selfcheck: 'gamma · Lean test', cooldown: '—', action: '设置冷静' },
  ];

  rows.forEach((row, index) => {
    const cells = Array.from(row.cells);
    expect(cells[6].textContent).toBe(expected[index].selfcheck);
    expect(cells[7].textContent).toBe(expected[index].cooldown);
    expect(cells[8].textContent).toBe(expected[index].action);
    expect(cells[8].querySelector('button')).toHaveTextContent(expected[index].action);
    expect(row.querySelectorAll('button')).toHaveLength(1);
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  Object.defineProperty(window, 'isSecureContext', { configurable: true, value: true });
  vi.stubGlobal('fetch', mocks.fetch);
  mocks.prompt.mockResolvedValue(null);
  currentOverview = makeOverview([]);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

afterAll(() => {
  if (originalSecureContext) Object.defineProperty(window, 'isSecureContext', originalSecureContext);
  else Reflect.deleteProperty(window, 'isSecureContext');
});

describe('AdminView #admin-workers', () => {
  it('renders complete selfcheck details, timestamp and pending state in order', () => {
    const { table } = renderWorkers([
      makeWorker('worker-full', {
        last_selfcheck: {
          at: STAMP,
          checks: {
            build: {
              ok: true,
              execution_class: 'SUCCESS_CLASS',
              duration_ms: 1234,
              lean_version: 'Lean 4.36.0',
              image_id: 'sha256:ok',
            },
            verify: {
              ok: false,
              execution_class: 'LEAN_ERROR',
              duration_ms: 567,
              lean_version: 'Lean 4.35.0',
              image_id: 'sha256:failed',
            },
          },
        },
        probe_pending: true,
      }),
    ]);

    const selfcheck = bodyRows(table)[0].cells[6].textContent;
    expect(selfcheck).toBe(
      `${formatTimestamp(STAMP)} / build · 通过 · 1,234 ms · Lean 4.36.0 · sha256:ok / ` +
        'verify · LEAN_ERROR · 567 ms · Lean 4.35.0 · sha256:failed / 等待上报',
    );
    expect(selfcheck).toContain('build');
    expect(selfcheck).toContain('verify');
    expect(selfcheck).toContain('通过');
    expect(selfcheck).not.toContain('SUCCESS_CLASS');
    expectNoBrokenText(selfcheck);
  });

  it('keeps a valid timestamp and probe pending useful when checks are empty', () => {
    const { table } = renderWorkers([
      makeWorker('worker-pending', {
        last_selfcheck: { at: STAMP, checks: {} },
        probe_pending: true,
      }),
    ]);

    expect(bodyRows(table)[0].cells[6].textContent).toBe(`${formatTimestamp(STAMP)} / 等待上报`);
  });

  it('skips missing and malformed fields without leaking placeholder text', () => {
    const malformed = {
      checks: {
        skippedNull: null,
        skippedString: 'bad-entry',
        partial: {
          ok: true,
          execution_class: null,
          duration_ms: null,
          lean_version: null,
          image_id: null,
        },
        timed: { duration_ms: 25, lean_version: 'Lean 4.36.0' },
        invalidFields: {
          duration_ms: Number.NaN,
          lean_version: { unexpected: true },
          image_id: ['not-a-string'],
        },
      },
    } as unknown as AdminWorker['last_selfcheck'];
    const { table } = renderWorkers([makeWorker('worker-partial', { last_selfcheck: malformed })]);

    const selfcheck = bodyRows(table)[0].cells[6].textContent;
    expect(selfcheck).toContain('partial · 通过');
    expect(selfcheck).toContain('timed · 25 ms · Lean 4.36.0');
    expect(selfcheck).toContain('invalidFields');
    expect(selfcheck).not.toContain('skippedNull');
    expect(selfcheck).not.toContain('skippedString');
    expectNoBrokenText(selfcheck);
  });

  it.each([
    { label: 'last_selfcheck 缺失', value: undefined },
    { label: 'last_selfcheck 为 null', value: null },
    { label: 'checks 缺失', value: {} },
    { label: 'checks 为 null', value: { checks: null } },
    { label: 'checks 为空', value: { checks: {} } },
    { label: 'checks 为数组', value: { checks: [] } },
    { label: 'checks 为非对象', value: { checks: 'broken' } },
    {
      label: '检查项全部异常',
      value: { checks: { nullEntry: null, stringEntry: 'bad', arrayEntry: [] } },
    },
    { label: 'at 非正数', value: { at: 0, checks: {} } },
    { label: 'at 非有限数', value: { at: Number.POSITIVE_INFINITY, checks: {} } },
    { label: 'at 类型异常', value: { at: String(STAMP), checks: {} } },
  ])('$label 时显示占位符且不崩溃', ({ value }) => {
    const lastSelfcheck = value as AdminWorker['last_selfcheck'];
    const { table } = renderWorkers([makeWorker('worker-empty', { last_selfcheck: lastSelfcheck })]);

    const rows = bodyRows(table);
    expect(rows).toHaveLength(1);
    expect(rows[0].cells).toHaveLength(9);
    expect(rows[0].cells[6].textContent).toBe('—');
    expectNoBrokenText(rows[0].cells[6].textContent);
  });

  it('uses nine columns without leaking authorization summaries in normal mode', () => {
    const { table } = renderWorkers(makeLayoutWorkers(), false);

    expect(headerLabels(table)).toEqual([
      '节点',
      '心跳',
      '信任',
      '占用 / 容量',
      '版本',
      '健康',
      '最近自检',
      '冷静期',
      '操作',
    ]);
    expectCoreColumns(table);
    for (const row of bodyRows(table)) expect(row.cells).toHaveLength(9);

    expect(table.textContent).not.toContain('整题证书权限');
    expect(table.textContent).not.toContain('高级 · 已准入');
    expect(table.textContent).not.toContain('已授权 · 待探针');
    for (const memberId of ['member-a', 'member-b', 'member-c']) {
      expect(table.textContent).not.toContain(memberId);
    }
  });

  it('appends exactly one authorization summary per row in advanced mode', () => {
    const { table } = renderWorkers(makeLayoutWorkers(), true);

    expect(headerLabels(table)).toEqual([
      '节点',
      '心跳',
      '信任',
      '占用 / 容量',
      '版本',
      '健康',
      '最近自检',
      '冷静期',
      '操作',
      '整题证书权限',
    ]);
    expectCoreColumns(table);

    const expectedSummaries = [
      ['member-a', 'member-a · 高级 · 已准入'],
      ['member-b', 'member-b · 已授权 · 待探针'],
      ['member-c', 'member-c · 普通'],
    ];
    bodyRows(table).forEach((row, index) => {
      expect(row.cells).toHaveLength(10);
      expect(row.cells[8].textContent).not.toContain(expectedSummaries[index][0]);
      expect(row.cells[9].textContent).toBe(expectedSummaries[index][1]);
      expect(row.cells[9].textContent?.split(expectedSummaries[index][0])).toHaveLength(2);
    });
  });

  it('keeps the cooldown action in its own column and opens the prompt', async () => {
    const { table } = renderWorkers([makeWorker('worker-action')]);
    const row = bodyRows(table)[0];
    const cells = Array.from(row.cells);
    const button = cells[8].querySelector('button');
    if (!button) throw new Error('cooldown action was not rendered');

    fireEvent.click(button);

    await waitFor(() => expect(mocks.prompt).toHaveBeenCalledTimes(1));
    expect(mocks.prompt).toHaveBeenCalledWith(
      expect.objectContaining({ title: '设置冷静期', confirmLabel: '设置冷静' }),
    );
    expect(row.querySelectorAll('button')).toHaveLength(1);
    expect(cells[8].contains(button)).toBe(true);
    expect(cells[8].textContent).toBe('设置冷静');
    expect(mocks.fetch).not.toHaveBeenCalled();
    expect(mocks.refresh).not.toHaveBeenCalled();
  });
});
