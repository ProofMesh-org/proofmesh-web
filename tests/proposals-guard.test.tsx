import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { commands } from '../src/api/endpoints';
import type { HostHealth, ProposalRow, TaskDetail } from '../src/api/types';
import { ConfirmProvider, ToastProvider } from '../src/components/ui';
import { hasUnsavedDrafts } from '../src/core/chunkRecovery';
import { SessionProvider, useSession, writeStoredToken } from '../src/core/session';
import {
  ProposalsPolicyTab, type ProposalsPolicyTabProps,
} from '../src/features/workbench/ProposalsPolicyTab';
import { mockHost, type Reply } from './helpers';

const task: TaskDetail = {
  task_id: 'T', module_name: 'Demo', priority: 10, dispatch_enabled: true, tags: ['alpha'],
  owner_planner: 'owner', co_planners: ['lin'], status: 'ACTIVE',
  nodes: [{ node_id: 'N', parent_node_id: null, status: 'NEEDS_REPLAN', statement: 'True', depends_on: [], version: 2 }],
};
const proposal = {
  proposal_id: 'P', task_id: 'T', status: 'PENDING', proposer_member: 'author',
  target_node_id: 'N', target_version: 2, rationale: '拆分', keep_children: ['N1'], glue_proof: 'exact h',
};
const health: HostHealth = {
  member_id: 'lin', role: 'planner', roles: ['planner'], planner_can_approve_replan: true, ok: true,
};
const approved = {
  proposal_id: 'P', task_id: 'T', node_id: 'N', status: 'DECOMPOSED', proposal_status: 'APPROVED',
  version: 3, reviewed_by: 'lin',
};
const path = '/api/tasks/T/proposals/P/review';
const button = (name: string) => screen.getByRole('button', { name });

function Ready(props: ProposalsPolicyTabProps) {
  return useSession().health ? <ProposalsPolicyTab {...props} /> : null;
}

async function mount({
  identity = health, rows = [proposal], review = { body: approved }, current = task,
}: { identity?: HostHealth; rows?: ProposalRow[]; review?: Reply; current?: TaskDetail } = {}) {
  writeStoredToken('test-planner');
  const { calls } = mockHost({
    'GET /api/web/bootstrap': { body: { github_enabled: false, capabilities: ['tasks', 'planner'] } },
    'GET /api/health': { body: identity },
    [`POST ${path}`]: review,
  });
  const dirty = vi.fn();
  const refresh = vi.fn();
  const props: ProposalsPolicyTabProps = {
    task: current, proposals: rows, canManage: true, setStrategyDirty: dirty,
    query: { data: rows, loading: false, error: null, updatedAt: 0, refresh: vi.fn(), mutate: vi.fn() },
    onJumpNode: vi.fn(), onMutated: refresh, onPolicySaveStarted: (taskId) => ({ taskId, sequence: 1 }),
  };
  const view = () => (
    <SessionProvider><ToastProvider><ConfirmProvider>
      <Ready {...props} />
    </ConfirmProvider></ToastProvider></SessionProvider>
  );
  const { rerender } = render(view());
  await screen.findByText('任务策略与派发配置');
  return {
    dirty, refresh, writes: () => calls.filter((call) => call.path === path), props,
    update(patch: Partial<ProposalsPolicyTabProps>) {
      Object.assign(props, patch);
      rerender(view());
    },
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe('proposal eligibility and review receipts', () => {
  it.each([null, '   '])('keeps policy available for unnamed credentials (%s) but blocks both decisions', async (member_id) => {
    const { writes } = await mount({ identity: { ...health, member_id } });
    expect(screen.getByText(/审批需要具名成员/)).toBeVisible();
    expect(screen.queryByRole('button', { name: /^(批准|驳回)提案$/ })).toBeNull();
    expect(button('保存任务策略')).toBeEnabled();
    expect(writes()).toHaveLength(0);
  });

  it('checks task ownership even when a global approval flag and the caller permit management', async () => {
    const { update } = await mount({ current: { ...task, co_planners: [] } });
    expect(screen.getByText(/没有此任务的审批权限/)).toBeVisible();
    expect(screen.queryByRole('button', { name: /^(批准|驳回)提案$/ })).toBeNull();
    update({ task: { ...task, owner_planner: null } });
    expect(button('批准提案')).toBeEnabled();
    expect(button('驳回提案')).toBeEnabled();
  });

  it('checks proposer, membership, status and full details separately on each row', async () => {
    const rows = [
      proposal,
      { ...proposal, proposal_id: 'own', proposer_member: '  LIN ' },
      { ...proposal, proposal_id: 'other', task_id: 'B' },
      { ...proposal, proposal_id: 'done', status: 'SUPERSEDED' },
      { ...proposal, proposal_id: 'summary', keep_children: undefined, glue_proof: undefined },
    ];
    await mount({ rows, identity: { ...health, role: 'admin', roles: ['admin'] }, current: { ...task, co_planners: [] } });
    expect(button('批准提案')).toBeEnabled();
    expect(button('驳回提案')).toBeEnabled();
    for (const card of screen.getAllByRole('article').slice(1)) {
      expect(within(card).queryByRole('button', { name: /^(批准|驳回)提案$/ })).toBeNull();
    }
  });

  it('rechecks the open proposal after refresh and retains notes when the row is replaced, fails or disappears', async () => {
    const { update, writes, props } = await mount();
    fireEvent.click(button('批准提案'));
    fireEvent.change(screen.getByLabelText(/审批说明/), { target: { value: '保留' } });
    for (const patch of [
      { proposals: [{ ...proposal, rationale: '新的方案' }] },
      { proposals: [proposal], query: { ...props.query, error: new Error('offline') } },
      { proposals: [], query: props.query },
    ]) {
      update(patch);
      expect(button('确认批准')).toBeDisabled();
      expect(screen.getByLabelText(/审批说明/)).toHaveValue('保留');
      fireEvent.submit(screen.getByLabelText(/审批说明/).closest('form')!);
    }
    expect(writes()).toHaveLength(0);
  });

  it('blocks old approval after a version change but allows reviewed rejection with evidence', async () => {
    const { update, writes, dirty } = await mount({ review: {
      body: { task_id: 'T', proposal_id: 'P', target_node_id: 'N', status: 'REJECTED', reviewed_by: 'lin' },
    } });
    fireEvent.click(button('批准提案'));
    fireEvent.change(screen.getByLabelText(/审批说明/), { target: { value: '已升版' } });
    expect(dirty).toHaveBeenLastCalledWith(true);
    update({ active: false });
    expect(screen.queryByRole('dialog')).toBeNull();
    update({ active: true, task: { ...task, nodes: [{ ...task.nodes[0], version: 3 }] } });
    expect(button('确认批准')).toBeDisabled();
    fireEvent.click(button('改为驳回'));
    expect(screen.getByLabelText(/审批说明/)).toHaveValue('已升版');
    expect(button('确认驳回')).toBeDisabled();
    fireEvent.click(screen.getByLabelText(/已核对版本信息/));
    fireEvent.change(screen.getByLabelText(/小例核验记录/), { target: { value: 'n = 6' } });
    fireEvent.click(button('确认驳回'));
    expect(await screen.findByText('已驳回提案 P')).toBeVisible();
    expect(writes().map((call) => call.body)).toEqual([{ decision: 'reject', review_note: '已升版', small_case: 'n = 6' }]);
    expect(dirty).toHaveBeenLastCalledWith(false);
  });

  it.each(['VERIFIED', 'PRUNED'])('allows reviewed rejection for a %s target even without a version change', async (status) => {
    const { writes } = await mount({ current: { ...task, nodes: [{ ...task.nodes[0], status }] } });
    expect(button('批准提案')).toBeDisabled();
    fireEvent.click(button('驳回提案'));
    expect(button('确认驳回')).toBeDisabled();
    fireEvent.click(screen.getByLabelText(/已核对版本信息/));
    expect(button('确认驳回')).toBeEnabled();
    fireEvent.change(screen.getByLabelText(/审批说明/), { target: { value: '   ' } });
    fireEvent.click(button('确认驳回'));
    expect(await screen.findByText(/必须填写审批说明/)).toBeVisible();
    expect(writes()).toHaveLength(0);
  });

  it('prevents a second write while an approval without a note is waiting in the background', async () => {
    const { dirty, update } = await mount();
    let finish!: () => void;
    const submit = vi.spyOn(commands, 'reviewProposal').mockImplementationOnce(() => new Promise((resolve) => {
      finish = () => resolve({ ...approved, reviewed_at: 123, review_note: '' });
    }));
    fireEvent.click(button('批准提案'));
    fireEvent.click(button('确认批准'));
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(dirty).toHaveBeenLastCalledWith(true);
    update({ active: false });
    update({ active: true });
    expect(button('批准提案')).toBeDisabled();
    expect(button('驳回提案')).toBeDisabled();
    fireEvent.click(button('查看审批进度'));
    expect(button('提交中…')).toBeDisabled();
    await act(async () => finish());
    expect(await screen.findByText('已批准提案 P')).toBeVisible();
    expect(submit).toHaveBeenCalledOnce();
    expect(dirty).toHaveBeenLastCalledWith(false);
  });

  it.each([
    ['named_member_required', /审批需要具名成员/],
    ['self_review_forbidden', /其他有权限的成员复核/],
  ] as const)('explains %s without discarding the note', async (error, reason) => {
    const { writes } = await mount({ review: { status: 403, body: { error } } });
    fireEvent.click(button('驳回提案'));
    fireEvent.change(screen.getByLabelText(/审批说明/), { target: { value: '保留意见' } });
    fireEvent.click(button('确认驳回'));
    expect(await screen.findByText(reason)).toBeVisible();
    expect(screen.getByLabelText(/审批说明/)).toHaveValue('保留意见');
    expect(button('确认驳回')).toBeDisabled();
    expect(writes()).toHaveLength(1);
  });

  it.each([
    { status: 503, body: { error_code: 'REPLAN_VERIFICATION_PENDING', proposal_id: 'P', pending: true } },
    { body: { ...approved, task_id: 'wrong-task' } },
    { body: { ...approved, decision: 'reject' } },
    { body: { ...approved, proposal_id: 'other-proposal' } },
  ])('requires readback and does not claim success for $body', async (review) => {
    const { writes, refresh, update, props } = await mount({ review });
    fireEvent.click(button('批准提案'));
    fireEvent.change(screen.getByLabelText(/审批说明/), { target: { value: '保留原说明' } });
    fireEvent.click(button('确认批准'));
    expect(await screen.findByText(/仍在核验|审批结果待核对/)).toBeVisible();
    expect(refresh).toHaveBeenCalledOnce();
    expect(screen.queryByText('已批准提案 P')).toBeNull();
    expect(button('确认批准')).toBeDisabled();
    expect(screen.getByLabelText(/审批说明/)).toHaveValue('保留原说明');
    update({ query: { ...props.query, updatedAt: performance.now() + 1 } });
    expect(button('确认批准')).toBeEnabled();
    expect(writes()).toHaveLength(1);
  });

  it('accepts a native decomposed receipt from a co-planner and blocks repeated approval while refreshing', async () => {
    const { refresh, writes } = await mount();
    fireEvent.click(button('批准提案'));
    fireEvent.click(button('确认批准'));
    expect(await screen.findByText('已批准提案 P')).toBeVisible();
    expect(refresh).toHaveBeenCalledOnce();
    expect(screen.queryByRole('button', { name: '批准提案' })).toBeNull();
    expect(writes()).toHaveLength(1);
  });
});

describe('strategy revisions', () => {
  it('does not clear edited policy when the save receipt names another task', async () => {
    const { dirty, refresh } = await mount();
    vi.spyOn(commands, 'updatePolicy').mockResolvedValueOnce({ ...task, task_id: 'other', priority: 30 });
    const priority = screen.getByLabelText(/优先级/);
    fireEvent.change(priority, { target: { value: '30' } });
    fireEvent.click(button('保存任务策略'));
    expect(await screen.findByText(/策略回执与当前任务不符/)).toBeVisible();
    expect(priority).toHaveValue(30);
    expect(dirty).toHaveBeenLastCalledWith(true);
    expect(refresh).toHaveBeenCalledWith();
  });

  it('preserves an in-flight edit through unrelated reads and only clears dirty for the saved value', async () => {
    const { update, dirty, refresh } = await mount();
    let resolve!: (result: TaskDetail) => void;
    vi.spyOn(commands, 'updatePolicy').mockImplementationOnce(() => new Promise((done) => { resolve = done; }));
    const priority = screen.getByLabelText(/优先级/);
    fireEvent.change(priority, { target: { value: '30' } });
    expect(hasUnsavedDrafts()).toBe(true);
    expect(dirty).toHaveBeenLastCalledWith(true);
    fireEvent.click(button('保存任务策略'));
    const refreshed = { ...task, dispatch_enabled: false };
    update({ task: refreshed });
    expect(priority).toHaveValue(30);
    fireEvent.change(priority, { target: { value: '40' } });
    update({ active: false });
    await act(async () => resolve({ ...task, priority: 30 }));
    await waitFor(() => expect(refresh).toHaveBeenCalledOnce());
    update({ task: refresh.mock.calls[0][0](refreshed), active: true });
    expect(priority).toHaveValue(40);
    expect(screen.getByRole('switch', { name: /允许派发/ })).not.toBeChecked();
    expect(dirty).toHaveBeenLastCalledWith(true);
    fireEvent.change(priority, { target: { value: '30' } });
    expect(hasUnsavedDrafts()).toBe(false);
    expect(dirty).toHaveBeenLastCalledWith(false);
  });
});
