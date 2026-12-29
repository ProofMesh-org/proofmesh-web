import { fireEvent, render, screen, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../src/App';
import type { AgentsReport, GithubAccount, NodeRow, TaskDetail } from '../src/api/types';
import { ConfirmProvider, ToastProvider } from '../src/components/ui';
import { SessionProvider, writeStoredToken } from '../src/core/session';
import { normalizeAgentQuotaSummary, verifyingQuotaMeta } from '../src/features/account/format';
import {
  applyObservedNodeDetail,
  formatNodeLeaseRemaining,
  isNodeClaimable,
  isNodeVerifying,
  nodeStatusMeta,
  releaseEpoch,
} from '../src/features/workbench/utils';
import { WorkbenchPage } from '../src/pages/WorkbenchPage';
import { mockHost, sampleSnapshot } from './helpers';

const signedInBootstrap = {
  'GET /api/web/bootstrap': {
    body: {
      github_enabled: true,
      github_username: 'octocat',
      github_bound: true,
      installer_origin: null,
      capabilities: ['agents', 'mcp', 'planner'],
    },
  },
  '/api/health': { body: { ok: true, role: 'prover', roles: ['prover', 'planner'], member_id: 'octo' } },
  '/api/cluster/live?view=online': { body: sampleSnapshot() },
  '/api/cluster/live?omit=leaderboards': { body: sampleSnapshot() },
  '/api/site-notices': { body: { notices: [] } },
};

function sampleAccount(): GithubAccount {
  return {
    login: 'octocat',
    github_id: 4410,
    member_id: 'octo',
    pending: null,
    roles: ['prover', 'planner'],
    devices: [],
  };
}

function renderAppAt(path: string) {
  window.history.pushState({}, '', path);
  return render(<App />);
}

function renderWorkbench(initialEntry: string) {
  const router = createMemoryRouter(
    [
      {
        path: '/workbench/:taskId?',
        element: (
          <SessionProvider>
            <ToastProvider>
              <ConfirmProvider>
                <WorkbenchPage />
              </ConfirmProvider>
            </ToastProvider>
          </SessionProvider>
        ),
      },
    ],
    { initialEntries: [initialEntry] },
  );
  return render(<RouterProvider router={router} />);
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
});

afterEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  vi.unstubAllGlobals();
});

describe('normalizeAgentQuotaSummary', () => {
  it('computes split quota and verifying entries accurately for ProofMesh#1377 Host payloads', () => {
    const summary = normalizeAgentQuotaSummary({
      lease_limit: 4,
      active_leases: 2,
      solving_count: 1,
      verifying_count: 2,
      remaining_leases: 2,
      verifying: [
        { node_id: 'n-1', claimed_by: 'member:prover-1-abc', quota_occupied: true },
        { node_id: 'n-2', claimed_by: 'member:prover-1-abc', quota_occupied: false },
      ],
    });

    expect(summary.supportsVerifyingSplit).toBe(true);
    expect(summary.activeLeases).toBe(2);
    expect(summary.leaseLimit).toBe(4);
    expect(summary.solvingCount).toBe(1);
    expect(summary.verifyingCount).toBe(2);
    expect(summary.verifyingOccupiedCount).toBe(1);
    expect(summary.verifyingReleasedCount).toBe(1);
    expect(summary.remainingLeases).toBe(2);
    expect(summary.verifying).toEqual([
      { node_id: 'n-1', claimed_by: 'member:prover-1-abc', quota_occupied: true, task_id: null },
      { node_id: 'n-2', claimed_by: 'member:prover-1-abc', quota_occupied: false, task_id: null },
    ]);
  });

  it('handles new Host payloads with zero verifying jobs without losing split support', () => {
    const summary = normalizeAgentQuotaSummary({
      lease_limit: 4,
      active_leases: 1,
      solving_count: 1,
      verifying_count: 0,
      remaining_leases: 3,
      verifying: [],
    });

    expect(summary.supportsVerifyingSplit).toBe(true);
    expect(summary.solvingCount).toBe(1);
    expect(summary.verifyingCount).toBe(0);
    expect(summary.verifyingOccupiedCount).toBe(0);
    expect(summary.verifyingReleasedCount).toBe(0);
    expect(summary.remainingLeases).toBe(3);
    expect(summary.verifying).toEqual([]);
  });

  it('falls back cleanly on legacy Hosts without fabricating zero solving/verifying counts', () => {
    const summary = normalizeAgentQuotaSummary({
      lease_limit: 4,
      active_leases: 3,
    });

    expect(summary.supportsVerifyingSplit).toBe(false);
    expect(summary.activeLeases).toBe(3);
    expect(summary.leaseLimit).toBe(4);
    expect(summary.solvingCount).toBeNull();
    expect(summary.verifyingCount).toBeNull();
    expect(summary.verifyingOccupiedCount).toBeNull();
    expect(summary.verifyingReleasedCount).toBeNull();
    expect(summary.remainingLeases).toBe(1);
    expect(summary.verifying).toEqual([]);
  });

  it('clamps remaining leases at zero and filters blank verifying entries', () => {
    const summary = normalizeAgentQuotaSummary({
      lease_limit: 2,
      active_leases: 5,
      verifying: [
        { node_id: '  ', claimed_by: 'member:p1', quota_occupied: true },
        { node_id: 'n-valid', claimed_by: '  ', quota_occupied: false, task_id: 'L-task-001' },
      ],
    });

    expect(summary.supportsVerifyingSplit).toBe(true);
    expect(summary.remainingLeases).toBe(0);
    expect(summary.verifyingCount).toBe(1);
    expect(summary.verifying).toEqual([
      { node_id: 'n-valid', claimed_by: null, quota_occupied: false, task_id: 'L-task-001' },
    ]);
  });

  it('maps verifying quota occupation to restrained semantic badges', () => {
    expect(verifyingQuotaMeta(true)).toEqual({ label: '占名额', tone: 'pit' });
    expect(verifyingQuotaMeta(false)).toEqual({ label: '已归还名额', tone: 'skin' });
  });
});

describe('VERIFYING node status helpers', () => {
  it('gives VERIFYING a distinct tone from LEASED and VERIFIED and never treats it as claimable or expired', () => {
    const leased = nodeStatusMeta('LEASED');
    const verifying = nodeStatusMeta('VERIFYING');
    const verified = nodeStatusMeta('VERIFIED');

    expect(verifying.tone).not.toBe(leased.tone);
    expect(verifying.tone).not.toBe(verified.tone);
    expect(isNodeVerifying('VERIFYING')).toBe(true);
    expect(isNodeVerifying('LEASED')).toBe(false);

    expect(isNodeClaimable({ status: 'OPEN', dispatch_paused: false })).toBe(true);
    expect(isNodeClaimable({ status: 'OPEN', dispatch_paused: true })).toBe(false);
    expect(isNodeClaimable({ status: 'VERIFYING', dispatch_paused: false })).toBe(false);
    expect(isNodeClaimable({ status: 'LEASED', dispatch_paused: false })).toBe(false);
    expect(isNodeClaimable({ status: 'VERIFIED', dispatch_paused: false })).toBe(false);

    // Even if a VERIFYING row carries a past lease_expires_at, it must never derive "已到期".
    const stalePastSec = 1_700_000_000;
    const nowMs = 1_797_010_000_000;
    expect(formatNodeLeaseRemaining({ status: 'VERIFYING', lease_expires_at: stalePastSec }, nowMs)).toBeNull();
    expect(formatNodeLeaseRemaining({ status: 'LEASED', lease_expires_at: stalePastSec }, nowMs)).toBe('已到期');

    const verifyingNode: NodeRow = {
      node_id: 'n-lock',
      parent_node_id: 'root',
      status: 'VERIFYING',
      statement: 'theorem t : True := trivial',
      claimed_by: 'octo:prover-1',
      lease_epoch: 3,
      lease_expires_at: stalePastSec,
      depends_on: [],
    };
    expect(releaseEpoch(verifyingNode)).toBeNull();
  });
});

describe('AgentsSection verifying quota UI', () => {
  it('renders solving/verifying/remaining metrics and verifying list with quota_occupied states', async () => {
    const newHostAgents: AgentsReport = {
      desired_count: 2,
      max_instances: 32,
      lease_limit: 4,
      active_leases: 2,
      solving_count: 1,
      verifying_count: 2,
      remaining_leases: 2,
      online_count: 2,
      solved_hour: 3,
      verifying: [
        { node_id: 'n-1', claimed_by: 'octo:prover-1-abc', quota_occupied: true },
        { node_id: 'n-2', claimed_by: 'octo:prover-1-abc', quota_occupied: false },
      ],
      agents: [
        {
          slot: 1,
          agent_id: 'octo:prover-1-abc',
          status: 'working',
          node_id: 'L-task-001/n-3',
          enabled: true,
          last_seen_at: 1797010500,
          solved_hour: 3,
          access_id: 'acc_1',
        },
      ],
    };

    mockHost({
      ...signedInBootstrap,
      'POST /auth/github/account': { body: sampleAccount() },
      '/api/me/agents?activity=1': { body: newHostAgents },
      'GET /api/me/tokens': { body: [] },
    });

    renderAppAt('/account');
    const agentsSection = await screen.findByRole('region', { name: '我的在线节点与 Agent 管理' });
    await within(agentsSection).findByText('octo:prover-1-abc', { selector: 'td' });

    const solvingLabel = within(agentsSection).getByText('解题中');
    expect(solvingLabel.parentElement).toHaveTextContent('1');
    const verifyingLabel = within(agentsSection).getByText('验证中');
    expect(verifyingLabel.parentElement).toHaveTextContent('2');
    const remainingLabel = within(agentsSection).getByText('可用名额');
    expect(remainingLabel.parentElement).toHaveTextContent('2 / 4');

    const verifyingList = within(agentsSection).getByRole('list', { name: '验证中节点列表' });
    const rows = within(verifyingList).getAllByRole('listitem');
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent('n-1');
    expect(rows[0]).toHaveTextContent('占名额');
    expect(rows[1]).toHaveTextContent('n-2');
    expect(rows[1]).toHaveTextContent('已归还名额');
  });

  it('omits fake solving/verifying zeros and verifying list on legacy Host payloads', async () => {
    const legacyAgents: AgentsReport = {
      desired_count: 2,
      max_instances: 6,
      lease_limit: 4,
      active_leases: 1,
      online_count: 1,
      solved_hour: 2,
      agents: [
        {
          slot: 1,
          agent_id: 'octo:legacy-1',
          status: 'working',
          node_id: 'L-task-001/child-1',
          enabled: true,
          last_seen_at: 1797010500,
          solved_hour: 2,
          access_id: 'acc_legacy',
        },
      ],
    };

    mockHost({
      ...signedInBootstrap,
      'POST /auth/github/account': { body: sampleAccount() },
      '/api/me/agents?activity=1': { body: legacyAgents },
      'GET /api/me/tokens': { body: [] },
    });

    renderAppAt('/account');
    const agentsSection = await screen.findByRole('region', { name: '我的在线节点与 Agent 管理' });
    await within(agentsSection).findByText('octo:legacy-1');

    expect(within(agentsSection).queryByText('解题中')).toBeNull();
    expect(within(agentsSection).queryByText('验证中')).toBeNull();
    expect(within(agentsSection).queryByRole('list', { name: '验证中节点列表' })).toBeNull();

    const activeLabel = within(agentsSection).getByText('活跃租约');
    expect(activeLabel.parentElement).toHaveTextContent('1 / 4');
    const remainingLabel = within(agentsSection).getByText('可用名额');
    expect(remainingLabel.parentElement).toHaveTextContent('3 / 4');
  });
});

describe('Workbench VERIFYING non-claimability and expiry protection', () => {
  it('never shows a VERIFYING node with a past lease_expires_at as expired or claimable in inspector or draft tab', async () => {
    writeStoredToken('dev-planner');
    const stalePastSec = 1_700_000_000;
    const task: TaskDetail = {
      task_id: 'L-verify-1353',
      module_name: 'Goldbach.Verify1353',
      owner_planner: 'octo',
      status: 'ACTIVE',
      priority: 10,
      dispatch_enabled: true,
      catalogue_paused: false,
      tags: [],
      verified_leaves: 0,
      total_leaves: 2,
      open_nodes: 1,
      leased_nodes: 0,
      verifying_nodes: 1,
      needs_replan_nodes: 0,
      paused_count: 0,
      nodes: [
        {
          node_id: 'root',
          parent_node_id: null,
          status: 'DECOMPOSED',
          statement: 'theorem root : True := trivial',
          version: 1,
          depends_on: [],
        },
        {
          node_id: 'n-verifying',
          parent_node_id: 'root',
          status: 'VERIFYING',
          statement: 'lemma pending_lean : True := trivial',
          version: 1,
          claimed_by: 'octo:prover-1',
          lease_epoch: 4,
          lease_expires_at: stalePastSec,
          depends_on: [],
        },
        {
          node_id: 'n-open',
          parent_node_id: 'root',
          status: 'OPEN',
          statement: 'lemma open_leaf : True := trivial',
          version: 1,
          depends_on: [],
        },
      ],
    };

    mockHost({
      'GET /api/web/bootstrap': {
        body: {
          github_enabled: false,
          github_username: null,
          github_bound: false,
          installer_origin: null,
          remote_verifier: true,
          capabilities: ['mcp', 'planner'],
        },
      },
      '/api/health': { body: { ok: true, role: 'planner', roles: ['planner', 'prover'], member_id: 'octo' } },
      '/api/site-notices': { body: { notices: [] } },
      '/api/tasks': { body: [task] },
      '/api/tasks/L-verify-1353?include_proofs=0': { body: task },
      '/api/tasks/L-verify-1353/nodes/n-verifying': {
        body: {
          task_id: 'L-verify-1353',
          node_id: 'n-verifying',
          version: 1,
          status: 'VERIFYING',
          statement: 'lemma pending_lean : True := trivial',
          depends_on: [],
          planner_guidance: '',
          pause_reason: '',
          pause_category: '',
          imports: [],
          verified_body: null,
          verified_helpers: null,
        },
      },
    });

    renderWorkbench('/workbench/L-verify-1353?node=n-verifying');

    const aside = await screen.findByRole('complementary', { name: '节点详检 n-verifying' });
    expect(aside).toHaveTextContent('核验中');
    expect(aside).toHaveTextContent('原题保持锁定，核验结束前不可认领');
    expect(aside).not.toHaveTextContent('已到期');
    expect(aside).not.toHaveTextContent('强制释放租约');
    expect(aside).not.toHaveTextContent('草稿验证');

    // Switch to Draft Verify tab and select the VERIFYING node: must never offer claim_node.
    fireEvent.click(screen.getByRole('tab', { name: /草稿验证/ }));
    const select = await screen.findByLabelText('目标节点 *');
    fireEvent.change(select, { target: { value: 'n-verifying' } });
    expect(
      await screen.findByText(/该节点已提交正式证明并进入核验锁定，核验结束前不可认领或运行草稿验证/),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /认领此节点/ })).toBeNull();
  });

  it('propagates observed VERIFYING detail from NodeInspector to ProofTreeRow and DraftVerifyTab when summary was stale OPEN', async () => {
    writeStoredToken('dev-planner');
    const task: TaskDetail = {
      task_id: 'L-stale-open',
      module_name: 'Goldbach.StaleOpen',
      owner_planner: 'octo',
      status: 'ACTIVE',
      priority: 10,
      dispatch_enabled: true,
      catalogue_paused: false,
      tags: [],
      verified_leaves: 0,
      total_leaves: 1,
      open_nodes: 1,
      leased_nodes: 0,
      verifying_nodes: 0,
      needs_replan_nodes: 0,
      paused_count: 0,
      nodes: [
        {
          node_id: 'n-stale-open',
          parent_node_id: null,
          status: 'OPEN',
          statement: 'lemma stale_open_leaf : True := trivial',
          version: 1,
          depends_on: [],
        },
      ],
    };

    const { calls } = mockHost({
      'GET /api/web/bootstrap': {
        body: {
          github_enabled: false,
          github_username: null,
          github_bound: false,
          installer_origin: null,
          remote_verifier: true,
          capabilities: ['mcp', 'planner'],
        },
      },
      '/api/health': { body: { ok: true, role: 'planner', roles: ['planner', 'prover'], member_id: 'octo' } },
      '/api/site-notices': { body: { notices: [] } },
      '/api/tasks': { body: [task] },
      '/api/tasks/L-stale-open?include_proofs=0': { body: task },
      '/api/tasks/L-stale-open/nodes/n-stale-open': {
        body: {
          task_id: 'L-stale-open',
          node_id: 'n-stale-open',
          version: 1,
          status: 'VERIFYING',
          statement: 'lemma stale_open_leaf : True := trivial',
          depends_on: [],
          planner_guidance: '',
          pause_reason: '',
          pause_category: '',
          imports: [],
          verified_body: null,
          verified_helpers: null,
        },
      },
    });

    renderWorkbench('/workbench/L-stale-open?node=n-stale-open');

    const aside = await screen.findByRole('complementary', { name: '节点详检 n-stale-open' });
    await within(aside).findByText(/原题保持锁定，核验结束前不可认领/);

    // Tree row must reflect the observed VERIFYING state rather than stale OPEN.
    const rowButton = (await screen.findByText('lemma stale_open_leaf : True := trivial')).closest('button')!;
    expect(rowButton).toHaveTextContent('核验中');
    expect(rowButton).not.toHaveTextContent('待认领');

    // Switching to DraftVerifyTab must see the propagated VERIFYING lock and never offer claim_node.
    fireEvent.click(screen.getByRole('tab', { name: /草稿验证/ }));
    expect(
      await screen.findByText(/该节点已提交正式证明并进入核验锁定，核验结束前不可认领或运行草稿验证/),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /认领此节点/ })).toBeNull();
    expect(calls.some((call) => call.path === '/mcp')).toBe(false);
  });

  it('propagates observed VERIFYING detail when summary had an owned expired LEASED node so DraftVerifyTab shows VERIFYING lock instead of expired lease', async () => {
    writeStoredToken('dev-planner');
    const stalePastSec = 1_700_000_000;
    const task: TaskDetail = {
      task_id: 'L-stale-leased',
      module_name: 'Goldbach.StaleLeased',
      owner_planner: 'octo',
      status: 'ACTIVE',
      priority: 10,
      dispatch_enabled: true,
      catalogue_paused: false,
      tags: [],
      verified_leaves: 0,
      total_leaves: 1,
      open_nodes: 0,
      leased_nodes: 1,
      verifying_nodes: 0,
      needs_replan_nodes: 0,
      paused_count: 0,
      nodes: [
        {
          node_id: 'n-stale-leased',
          parent_node_id: null,
          status: 'LEASED',
          statement: 'lemma stale_leased_leaf : True := trivial',
          version: 2,
          claimed_by: 'octo',
          draft_lease_matches: true,
          lease_epoch: 5,
          lease_expires_at: stalePastSec,
          depends_on: [],
        },
      ],
    };

    mockHost({
      'GET /api/web/bootstrap': {
        body: {
          github_enabled: false,
          github_username: null,
          github_bound: false,
          installer_origin: null,
          remote_verifier: true,
          capabilities: ['mcp', 'planner'],
        },
      },
      '/api/health': { body: { ok: true, role: 'planner', roles: ['planner', 'prover'], member_id: 'octo' } },
      '/api/site-notices': { body: { notices: [] } },
      '/api/tasks': { body: [task] },
      '/api/tasks/L-stale-leased?include_proofs=0': { body: task },
      '/api/tasks/L-stale-leased/nodes/n-stale-leased': {
        body: {
          task_id: 'L-stale-leased',
          node_id: 'n-stale-leased',
          version: 2,
          status: 'VERIFYING',
          statement: 'lemma stale_leased_leaf : True := trivial',
          depends_on: [],
          planner_guidance: '',
          pause_reason: '',
          pause_category: '',
          imports: [],
          verified_body: null,
          verified_helpers: null,
        },
      },
    });

    renderWorkbench('/workbench/L-stale-leased?node=n-stale-leased');

    const aside = await screen.findByRole('complementary', { name: '节点详检 n-stale-leased' });
    await within(aside).findByText(/原题保持锁定，核验结束前不可认领/);

    const rowButton = (await screen.findByText('lemma stale_leased_leaf : True := trivial')).closest('button')!;
    expect(rowButton).toHaveTextContent('核验中');
    expect(rowButton).not.toHaveTextContent('认领：octo');

    // Switching to DraftVerifyTab must display the VERIFYING lock and never an expired-lease message.
    fireEvent.click(screen.getByRole('tab', { name: /草稿验证/ }));
    expect(
      await screen.findByText(/该节点已提交正式证明并进入核验锁定，核验结束前不可认领或运行草稿验证/),
    ).toBeInTheDocument();
    expect(screen.queryByText(/租约已到期/)).toBeNull();
    expect(screen.queryByRole('button', { name: /认领此节点/ })).toBeNull();
  });

  it('applyObservedNodeDetail ignores older versions and preserves reference when unchanged', () => {
    const base: TaskDetail = {
      task_id: 'L-unit',
      module_name: 'Unit',
      owner_planner: 'octo',
      status: 'ACTIVE',
      priority: 10,
      dispatch_enabled: true,
      tags: [],
      open_nodes: 0,
      leased_nodes: 1,
      verifying_nodes: 0,
      nodes: [
        {
          node_id: 'n-1',
          parent_node_id: null,
          status: 'LEASED',
          statement: 'theorem t : True := trivial',
          version: 3,
          claimed_by: 'octo',
          lease_epoch: 2,
          lease_expires_at: 1_700_000_000,
          depends_on: [],
        },
      ],
    };

    const older = applyObservedNodeDetail(base, {
      task_id: 'L-unit',
      node_id: 'n-1',
      version: 2,
      status: 'VERIFYING',
      planner_guidance: '',
      pause_reason: '',
      pause_category: '',
      imports: [],
      verified_body: null,
      verified_helpers: null,
    });
    expect(older).toBe(base);

    const updated = applyObservedNodeDetail(base, {
      task_id: 'L-unit',
      node_id: 'n-1',
      version: 3,
      status: 'VERIFYING',
      planner_guidance: '',
      pause_reason: '',
      pause_category: '',
      imports: [],
      verified_body: null,
      verified_helpers: null,
    });
    expect(updated).not.toBe(base);
    expect(updated.nodes[0].status).toBe('VERIFYING');
    expect(updated.nodes[0].claimed_by).toBeNull();
    expect(updated.nodes[0].lease_expires_at).toBeNull();
    expect(updated.leased_nodes).toBe(0);
    expect(updated.verifying_nodes).toBe(1);

    const idempotent = applyObservedNodeDetail(updated, {
      task_id: 'L-unit',
      node_id: 'n-1',
      version: 3,
      status: 'VERIFYING',
      planner_guidance: '',
      pause_reason: '',
      pause_category: '',
      imports: [],
      verified_body: null,
      verified_helpers: null,
    });
    expect(idempotent).toBe(updated);
  });
});
