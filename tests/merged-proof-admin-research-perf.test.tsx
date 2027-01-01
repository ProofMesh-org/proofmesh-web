import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as UiModule from '../src/components/ui';
import { ConfirmProvider, ToastProvider } from '../src/components/ui';
import { SessionProvider, writeStoredToken } from '../src/core/session';
import { AttributionTab } from '../src/features/admin/AttributionTab';
import { FeedbackTab } from '../src/features/admin/FeedbackTab';
import { MergedProofTab } from '../src/features/workbench/MergedProofTab';
import type { TaskDetail } from '../src/api/types';
import { mockHost, type Route } from './helpers';

const BASE_TASK: TaskDetail = {
  task_id: 'L-erdos-p411',
  module_name: 'ProofMesh.ErdosP411',
  status: 'ACTIVE',
  priority: 10,
  dispatch_enabled: true,
  tags: [],
  owner_planner: 'plan-a',
  nodes: [],
};

function wrap(ui: React.ReactNode, initialEntry = '/') {
  return render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <SessionProvider>
        <ToastProvider>
          <ConfirmProvider>{ui}</ConfirmProvider>
        </ToastProvider>
      </SessionProvider>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  delete window.__PROOFMESH_CONFIG__;
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete window.__PROOFMESH_CONFIG__;
});

describe('MergedProofTab planner role gating & admin/research render isolation', () => {
  it('reuses inline merged_source without a duplicate ?include_proofs=1 fetch, overrides stale inline on null refresh, and hides source actions on 403', async () => {
    writeStoredToken('tok-planner');
    const inlineTask: TaskDetail = {
      ...BASE_TASK,
      status: 'MERGED',
      merged_source: 'theorem inline_demo : True := trivial',
      merge_error: 'old merge warning',
    };
    let refreshStep = 0;
    const host = mockHost({
      '/api/web/bootstrap': {
        body: { github_enabled: false, github_username: null, github_bound: false, installer_origin: null },
      },
      '/api/health': {
        body: { ok: true, role: 'planner', roles: ['planner'], member_id: 'plan-a' },
      },
      '/api/tasks/L-erdos-p411?include_proofs=1': () => {
        refreshStep += 1;
        if (refreshStep === 1) {
          // Task was replanned back to ACTIVE with explicit null merged_source.
          return {
            body: { ...BASE_TASK, status: 'ACTIVE', merged_source: null, merge_error: null },
          };
        }
        if (refreshStep === 2) {
          return {
            body: { ...BASE_TASK, status: 'MERGED', merged_source: 'theorem refreshed_demo : True := trivial', merge_error: null },
          };
        }
        // Role demoted: Host omits merged_source -> treated as 403 permission denial.
        return {
          body: { ...BASE_TASK, status: 'MERGED' },
        };
      },
    });

    wrap(<MergedProofTab task={inlineTask} />);
    expect(await screen.findByText(/inline_demo/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '下载 .lean' })).toBeInTheDocument();
    expect(
      host.calls.filter((call) => call.path === '/api/tasks/L-erdos-p411?include_proofs=1'),
    ).toHaveLength(0);

    // 1. Explicit refresh returning merged_source: null must clear stale inline source & actions.
    fireEvent.click(screen.getByRole('button', { name: '刷新' }));
    expect(
      await screen.findByText(/所有叶子验证完成并合入后将在此展示完整 Lean 源码/),
    ).toBeInTheDocument();
    expect(screen.queryByText(/inline_demo/)).toBeNull();
    expect(screen.queryByText(/old merge warning/)).toBeNull();
    expect(screen.queryByRole('button', { name: '下载 .lean' })).toBeNull();
    expect(screen.queryByRole('button', { name: /复制合并证明/ })).toBeNull();

    // 2. Refresh returning a new merged proof restores code and download actions.
    fireEvent.click(screen.getByRole('button', { name: '刷新' }));
    expect(await screen.findByText(/refreshed_demo/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '下载 .lean' })).toBeInTheDocument();

    // 3. Refresh denied (403 / omitted merged_source) clears cached source and hides Copy/Download.
    fireEvent.click(screen.getByRole('button', { name: '刷新' }));
    expect(await screen.findByText('当前身份无权查看完整合并源码')).toBeInTheDocument();
    expect(screen.queryByText(/refreshed_demo/)).toBeNull();
    expect(screen.queryByText(/inline_demo/)).toBeNull();
    expect(screen.queryByRole('button', { name: '下载 .lean' })).toBeNull();
    expect(screen.queryByRole('button', { name: /复制合并证明/ })).toBeNull();
    expect(
      host.calls.filter((call) => call.path === '/api/tasks/L-erdos-p411?include_proofs=1'),
    ).toHaveLength(3);
  });

  it('isolates AttributionTab history DataTable from keystrokes in contributor and reason inputs', async () => {
    const dataTableSpy = vi.spyOn(UiModule, 'DataTable');
    writeStoredToken('tok-admin');
    mockHost({
      '/api/web/bootstrap': {
        body: { github_enabled: false, github_username: null, github_bound: false, installer_origin: null },
      },
      '/api/health': {
        body: { ok: true, role: 'admin', roles: ['admin'], member_id: 'ops' },
      },
      '/api/admin/nodes/p375%3Aleaf': {
        body: {
          node_id: 'p375:leaf',
          task_id: 'p375',
          status: 'VERIFIED',
          difficulty: 'hard',
          contributor: 'Proxy:cli',
          canonical_member: 'Proxy',
          history: [
            {
              id: 1,
              at: 1744000100,
              actor: 'ops',
              old_contributor: null,
              new_contributor: 'Proxy:cli',
              reason: '初始入库',
            },
          ],
        },
      },
    } satisfies Record<string, Route>);

    wrap(<AttributionTab />, '/admin?tab=attribution');
    const idInput = await screen.findByLabelText('节点 ID');
    fireEvent.change(idInput, { target: { value: 'p375:leaf' } });
    fireEvent.click(screen.getByRole('button', { name: '查询节点' }));
    await screen.findByText('初始入库');

    const baselineCalls = dataTableSpy.mock.calls.length;
    expect(baselineCalls).toBeGreaterThan(0);

    const contributorInput = screen.getByLabelText('新贡献者');
    const reasonInput = screen.getByLabelText('更正原因（必填）');
    for (const value of ['A', 'Al', 'Ali', 'Alic', 'Alice:claude']) {
      fireEvent.change(contributorInput, { target: { value } });
    }
    for (const value of ['代', '代交', '原样代交核实无误']) {
      fireEvent.change(reasonInput, { target: { value } });
    }
    expect(screen.getByText('排行榜成员将显示为 Alice')).toBeInTheDocument();
    expect(dataTableSpy.mock.calls.length).toBe(baselineCalls);
  });

  it('retains AttributionTab draft across 409 -> transient 500 -> same-node retry with updated expected_contributor, and clears on 403', async () => {
    writeStoredToken('tok-admin');
    let readCount = 0;
    const { calls } = mockHost({
      '/api/web/bootstrap': {
        body: { github_enabled: false, github_username: null, github_bound: false, installer_origin: null },
      },
      '/api/health': {
        body: { ok: true, role: 'admin', roles: ['admin'], member_id: 'ops' },
      },
      'GET /api/admin/nodes/p375%3Aleaf': () => {
        readCount += 1;
        if (readCount === 1) {
          return {
            body: {
              node_id: 'p375:leaf',
              task_id: 'p375',
              status: 'VERIFIED',
              difficulty: 'hard',
              contributor: 'Proxy:cli',
              canonical_member: 'Proxy',
              history: [],
            },
          };
        }
        if (readCount === 2) {
          // Transient 500 during the automatic refresh triggered by 409 conflict.
          return { status: 500, body: { error: 'transient_db_error' } };
        }
        if (readCount === 3) {
          // Same-node manual retry succeeds with updated contributor.
          return {
            body: {
              node_id: 'p375:leaf',
              task_id: 'p375',
              status: 'VERIFIED',
              difficulty: 'hard',
              contributor: 'Bob:codex',
              canonical_member: 'Bob',
              history: [],
            },
          };
        }
        if (readCount === 4) {
          return { status: 403, body: { error: 'admin_required' } };
        }
        return {
          body: {
            node_id: 'p375:leaf',
            task_id: 'p375',
            status: 'VERIFIED',
            difficulty: 'hard',
            contributor: 'Bob:codex',
            canonical_member: 'Bob',
            history: [],
          },
        };
      },
      'POST /api/admin/nodes/p375%3Aleaf/contributor': {
        status: 409,
        body: { error: 'contributor_changed' },
      },
    });

    wrap(<AttributionTab />, '/admin?tab=attribution');
    fireEvent.change(await screen.findByLabelText('节点 ID'), { target: { value: 'p375:leaf' } });
    fireEvent.click(screen.getByRole('button', { name: '查询节点' }));
    await screen.findByText('Proxy:cli');

    fireEvent.change(screen.getByLabelText('新贡献者'), { target: { value: 'Alice:claude' } });
    fireEvent.change(screen.getByLabelText('更正原因（必填）'), { target: { value: '原样代交核实' } });
    fireEvent.click(screen.getByRole('button', { name: '提交更正' }));
    fireEvent.click(await screen.findByRole('button', { name: '确认更正' }));

    // 409 triggers refresh -> readCount=2 returns 500 -> card unmounts, showing error alert.
    expect(await screen.findByText(/本次未写入/)).toBeInTheDocument();
    expect(await screen.findByText(/transient_db_error/)).toBeInTheDocument();
    expect(screen.queryByLabelText('新贡献者')).toBeNull();

    // Same-node manual retry (readCount=3) restores draft and binds fresh expected_contributor (Bob:codex).
    fireEvent.click(screen.getByRole('button', { name: '查询节点' }));
    expect(await screen.findByText('Bob:codex')).toBeInTheDocument();
    expect(screen.getByLabelText('新贡献者')).toHaveValue('Alice:claude');
    expect(screen.getByLabelText('更正原因（必填）')).toHaveValue('原样代交核实');

    fireEvent.click(screen.getByRole('button', { name: '提交更正' }));
    expect(await screen.findByText('Bob:codex → Alice:claude')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    expect(calls.filter((call) => call.method === 'POST')).toHaveLength(1);

    // Auth denial (403 on readCount=4) must purge the retained draft so a later recovery starts clean.
    fireEvent.click(screen.getByRole('button', { name: '查询节点' }));
    expect(await screen.findByText(/admin_required/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '查询节点' }));
    expect(await screen.findByText('Bob:codex')).toBeInTheDocument();
    expect(screen.getByLabelText('新贡献者')).toHaveValue('');
    expect(screen.getByLabelText('更正原因（必填）')).toHaveValue('');
  });

  it('fetches once on FeedbackTab filter change and still refreshes when re-submitting identical filters', async () => {
    writeStoredToken('tok-admin');
    const emptyFeedback = { tickets: [], total: 0, provisional_planners: [], planner_total: 0 };
    const { calls } = mockHost({
      '/api/web/bootstrap': {
        body: { github_enabled: false, github_username: null, github_bound: false, installer_origin: null },
      },
      '/api/health': {
        body: { ok: true, role: 'admin', roles: ['admin'], member_id: 'ops' },
      },
      '/api/admin/feedback?limit=10&offset=0&planner_limit=10&planner_offset=0': {
        body: emptyFeedback,
      },
      '/api/admin/feedback?member_id=alice&limit=10&offset=0&planner_limit=10&planner_offset=0': {
        body: emptyFeedback,
      },
    });

    wrap(<FeedbackTab onRefreshOverview={() => {}} />, '/admin?tab=feedback');
    await screen.findByText('没有符合条件的工单。');
    expect(calls.filter((call) => call.path.startsWith('/api/admin/feedback'))).toHaveLength(1);

    fireEvent.change(screen.getByLabelText('成员 ID'), { target: { value: 'alice' } });
    fireEvent.click(screen.getByRole('button', { name: '筛选' }));
    await waitFor(() =>
      expect(
        calls.filter((call) =>
          call.path.startsWith('/api/admin/feedback?member_id=alice'),
        ),
      ).toHaveLength(1),
    );
    expect(calls.filter((call) => call.path.startsWith('/api/admin/feedback'))).toHaveLength(2);

    // Re-submitting identical filters explicitly triggers a fresh read.
    fireEvent.click(screen.getByRole('button', { name: '筛选' }));
    await waitFor(() =>
      expect(
        calls.filter((call) =>
          call.path.startsWith('/api/admin/feedback?member_id=alice'),
        ),
      ).toHaveLength(2),
    );
  });
});
