/**
 * BRK-5：Engine 把 `GET /api/health` 的 `allow_agent_approve_replan` 改名为
 * `planner_can_approve_replan` 且不留别名。控制台承诺兼容旧 Host 一个版本，
 * 这里同时验证读取优先级（新字段优先、旧字段回退、都缺为 false）与工作台
 * 「采纳重拆 / 拒绝」入口的可见性，避免兼容写反后入口静默丢失。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { canApproveProposals } from '@/core/session';
import { ProposalsPanel } from '@/features/workbench/Panels';
import type { HostHealth } from '@/api/types';
import type { ProposalRow } from '@/features/workbench/types';

const ui = vi.hoisted(() => ({ toast: vi.fn(), setStatus: vi.fn() }));

vi.mock('@/core/session', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/core/session')>();
  return {
    ...actual,
    /* 只为 ProposalsPanel 的 useApi/useSession 提供上下文；权限判定用真实实现。 */
    useApi: () => ({}),
    useSession: () => ({ token: 'dev-admin' }),
  };
});

vi.mock('@/core/ui', () => ({
  useUI: () => ({ toast: ui.toast, setStatus: ui.setStatus }),
}));

function health(overrides: Partial<HostHealth> = {}): HostHealth {
  return {
    ok: true,
    backend: 'mock',
    version: '3.0.0-mock',
    tools_fingerprint: '0f1e2d3c4b5a6978',
    l1_sandbox: 'none',
    verifier_mode: 'local',
    role: 'planner',
    roles: ['planner'],
    member_id: 'lin',
    ...overrides,
  };
}

const PROPOSAL: ProposalRow = {
  proposal_id: 'prop-1',
  target_node_id: 'child-1',
  proposer_member: 'bob',
  proposer_tier: 'A',
  keep_children: [],
  child_specs: [],
  rationale: '把 child-1 拆成两个子命题',
};

function renderEntry(canApprove: boolean) {
  return render(
    <ProposalsPanel
      taskId="L-task-001"
      proposals={[PROPOSAL]}
      nodes={[]}
      canManage
      canApprove={canApprove}
      onRefresh={() => {}}
    />,
  );
}

afterEach(cleanup);

describe('workbench approval entry across the BRK-5 health rename', () => {
  it('shows the entry when only the new field says yes', () => {
    const current = health({ planner_can_approve_replan: true });
    expect(canApproveProposals(current)).toBe(true);
    renderEntry(canApproveProposals(current));
    expect(screen.getByRole('button', { name: '采纳重拆' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '拒绝' })).toBeTruthy();
  });

  it('still shows the entry for an unupgraded Host that only returns the old field', () => {
    /* 旧 Host 不知道新字段，因此这里刻意不写 planner_can_approve_replan。 */
    const legacy = health({ allow_agent_approve_replan: true });
    expect('planner_can_approve_replan' in legacy).toBe(false);
    expect(canApproveProposals(legacy)).toBe(true);
    renderEntry(canApproveProposals(legacy));
    expect(screen.getByRole('button', { name: '采纳重拆' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '拒绝' })).toBeTruthy();
  });

  it('prefers the new field when both are present', () => {
    expect(
      canApproveProposals(
        health({ planner_can_approve_replan: false, allow_agent_approve_replan: true }),
      ),
    ).toBe(false);
    expect(
      canApproveProposals(
        health({ planner_can_approve_replan: true, allow_agent_approve_replan: false }),
      ),
    ).toBe(true);
  });

  it('hides the entry when neither field is present, without throwing', () => {
    const bare = health();
    expect(canApproveProposals(bare)).toBe(false);
    renderEntry(canApproveProposals(bare));
    expect(screen.queryByRole('button', { name: '采纳重拆' })).toBeNull();
    expect(screen.queryByRole('button', { name: '拒绝' })).toBeNull();
    expect(screen.getByText('待审重拆提案')).toBeTruthy();
  });

  it('treats a missing health response as no approval rights', () => {
    expect(canApproveProposals(null)).toBe(false);
    expect(canApproveProposals(undefined)).toBe(false);
    expect(canApproveProposals(health({ role: 'admin' }))).toBe(true);
    expect(canApproveProposals(health({ member_id: null }))).toBe(true);
  });
});
