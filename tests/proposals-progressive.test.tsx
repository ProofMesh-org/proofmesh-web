import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import App from '../src/App';
import { mockHost } from './helpers';

afterEach(() => {
  localStorage.clear();
  vi.unstubAllGlobals();
});

describe('ProposalsPolicyTab progressive rendering & Map version lookup', () => {
  it('renders large proposal queues in 30/60 slices and resolves stale versions in O(1)', async () => {
    const nodes = Array.from({ length: 500 }, (_, idx) => ({
      node_id: `n-${idx}`,
      task_id: 'T-bulk',
      parent_node_id: idx === 0 ? null : 'n-0',
      status: idx === 0 ? 'DECOMPOSED' : 'OPEN',
      statement: `lemma n_${idx} : True`,
      version: idx === 420 ? 3 : 1,
      depends_on: [],
    }));

    const proposals = Array.from({ length: 95 }, (_, idx) => ({
      proposal_id: `prop-${String(idx).padStart(3, '0')}`,
      task_id: 'T-bulk',
      target_node_id: idx === 0 ? 'n-420' : `n-${idx % 500}`,
      target_version: 1,
      proposer_member: 'bob',
      proposer_tier: 'S',
      status: 'PENDING',
      rationale: `拆分提案 #${idx}`,
      child_specs: [{ id: `c-${idx}`, statement: 'True' }],
      created_at: 1700000000 + idx,
    }));

    history.replaceState({}, '', '/workbench/T-bulk?tab=proposals');
    mockHost({
      '/api/web/bootstrap': {
        body: {
          github_enabled: true,
          github_username: 'alice',
          github_bound: true,
          capabilities: ['planner'],
        },
      },
      '/api/health': {
        body: {
          member_id: 'alice',
          role: 'planner',
          roles: ['planner', 'prover'],
          can_approve_proposals: true,
        },
      },
      '/api/site-notices': { body: { notices: [] } },
      '/api/tasks': { body: [] },
      '/api/tasks/T-bulk/tree': {
        body: {
          task_id: 'T-bulk',
          title: '批量提案压测题',
          root_node_id: 'n-0',
          status: 'ACTIVE',
          node_count: nodes.length,
          open_count: nodes.length - 1,
          leased_count: 0,
          verified_count: 0,
        },
      },
      '/api/tasks/T-bulk?include_proofs=0': {
        body: {
          task_id: 'T-bulk',
          title: '批量提案压测题',
          root_node_id: 'n-0',
          status: 'ACTIVE',
          priority: 50,
          dispatch_enabled: true,
          owner_planner: 'alice',
          co_planners: [],
          tags: [],
          nodes,
        },
      },
      '/api/tasks/T-bulk?include_proofs=1': {
        body: {
          task_id: 'T-bulk',
          title: '批量提案压测题',
          root_node_id: 'n-0',
          status: 'ACTIVE',
          priority: 50,
          dispatch_enabled: true,
          owner_planner: 'alice',
          co_planners: [],
          tags: [],
          nodes,
        },
      },
      '/api/tasks/T-bulk/proposals?status=PENDING': {
        body: { proposals },
      },
      '/api/tasks/T-bulk/proposals': {
        body: { proposals },
      },
    });

    render(<App />);

    expect(await screen.findByText('prop-000')).toBeInTheDocument();
    expect(screen.getByText('版本已过期（提案 v1 / 当前 v3）')).toBeInTheDocument();
    expect(screen.getByText('prop-029')).toBeInTheDocument();
    expect(screen.queryByText('prop-030')).not.toBeInTheDocument();

    const loadMore60 = screen.getByRole('button', { name: '继续加载 60 条提案' });
    fireEvent.click(loadMore60);

    expect(screen.getByText('prop-089')).toBeInTheDocument();
    expect(screen.queryByText('prop-090')).not.toBeInTheDocument();

    const loadMore5 = screen.getByRole('button', { name: '继续加载 5 条提案' });
    fireEvent.click(loadMore5);

    expect(screen.getByText('prop-094')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /继续加载/ })).not.toBeInTheDocument();
  });
});
