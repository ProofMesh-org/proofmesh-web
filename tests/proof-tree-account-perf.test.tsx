import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NodeRow, TaskDetail } from '../src/api/types';
import { ConfirmProvider, ToastProvider } from '../src/components/ui';
import { SessionProvider, writeStoredToken } from '../src/core/session';
import * as accountFormat from '../src/features/account/format';
import { PersonalTokensSection } from '../src/features/account/PersonalTokensSection';
import { ProofTreeTab } from '../src/features/workbench/ProofTreeTab';
import { mockHost } from './helpers';

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('ProofTreeTab · pre-indexed search & O(1) node selection', () => {
  it('filters >300 local proof nodes across incremental keystrokes and status pills without losing selection', async () => {
    writeStoredToken('tok-prover');
    const nodes: NodeRow[] = Array.from({ length: 340 }, (_, i) => ({
      node_id: `leaf-${i}`,
      parent_node_id: i === 0 ? null : `leaf-${Math.floor((i - 1) / 2)}`,
      status: i % 5 === 0 ? 'LEASED' : 'OPEN',
      version: 1,
      statement:
        i === 325
          ? 'lemma unique_goldbach_residue_target : 2 + 2 = 4'
          : `lemma generic_step_${i} : True`,
      claimed_by: i === 325 ? 'alice:worker-1' : null,
      dispatch_paused: i === 325,
      pause_reason: i === 325 ? 'awaiting manual split check' : null,
      depends_on: [],
    }));
    const task: TaskDetail = {
      task_id: 'L-perf-tree',
      module_name: 'Conjectures.PerfTree',
      owner_planner: 'ada',
      status: 'ACTIVE',
      priority: 80,
      dispatch_enabled: true,
      tags: [],
      nodes,
    };

    mockHost({
      'GET /api/web/bootstrap': { body: { github_enabled: false } },
      'GET /api/health': { body: { ok: true, role: 'prover', roles: ['prover'], member_id: 'alice' } },
      'GET /api/tasks/L-perf-tree/nodes/leaf-325': {
        body: {
          ...nodes[325],
          task_id: 'L-perf-tree',
          imports: [],
          planner_guidance: '',
        },
      },
    });

    const onSelectNode = vi.fn();
    render(
      <MemoryRouter>
        <SessionProvider>
          <ToastProvider>
            <ConfirmProvider>
              <ProofTreeTab
                task={task}
                taskUpdatedAt={1}
                refreshOverview={vi.fn()}
                selectedNodeId="leaf-325"
                onSelectNode={onSelectNode}
                canManage={false}
                canVerifyDraft={false}
                isPlannerNonOwner={false}
                onOpenDraft={vi.fn()}
                onMutated={vi.fn()}
              />
            </ConfirmProvider>
          </ToastProvider>
        </SessionProvider>
      </MemoryRouter>,
    );

    expect(await screen.findByLabelText('节点详检 leaf-325')).toBeVisible();
    const search = screen.getByLabelText('搜索证明节点');
    fireEvent.change(search, { target: { value: 'goldbach_residue' } });

    await waitFor(() => {
      const treeList = screen.getByRole('list');
      expect(within(treeList).getAllByRole('listitem')).toHaveLength(1);
      expect(within(treeList).getByText('leaf-325')).toBeVisible();
    });

    // Layering PAUSED status pill reuses pre-computed search index accurately.
    const filterGroup = screen.getByRole('group', { name: '按节点状态筛选' });
    fireEvent.click(within(filterGroup).getByRole('button', { name: /已暂停/ }));
    expect(within(screen.getByRole('list')).getAllByRole('listitem')).toHaveLength(1);

    // Clearing search restores all 340 nodes immediately.
    fireEvent.click(within(filterGroup).getByRole('button', { name: /全部/ }));
    fireEvent.change(search, { target: { value: '' } });
    await waitFor(() => {
      expect(within(screen.getByRole('list')).getAllByRole('listitem')).toHaveLength(340);
    });
  });
});

describe('Account sections · form input isolation from DataTable re-renders', () => {
  it('isolates PAT form typing and role toggles from PersonalTokensSection DataTable row re-renders', async () => {
    writeStoredToken('tok-member');
    mockHost({
      'GET /api/web/bootstrap': {
        body: { github_enabled: true, capabilities: ['agents', 'tasks'] },
      },
      'GET /api/health': {
        body: { ok: true, role: 'planner', roles: ['planner', 'prover'], member_id: 'alice' },
      },
      'GET /api/me/tokens': {
        body: [
          {
            token_id: 'pat_1',
            token_hint: 'pmt_abcd...1234',
            label: 'Workstation',
            role: 'prover',
            roles: ['prover'],
            active: true,
            created_at: 1730000000,
            last_used_at: 1730003600,
            expires_at: null,
            revoked_at: null,
          },
        ],
      },
      'POST /api/me/tokens': {
        body: {
          token_id: 'pat_2',
          token_hint: 'pmt_efgh...5678',
          token: 'pmt_secret_plaintext_once',
          label: 'Cluster725',
          role: 'prover',
          roles: ['prover'],
          active: true,
          created_at: 1730007200,
          last_used_at: null,
          expires_at: 1730093600,
          revoked_at: null,
        },
      },
    });

    const formatSpy = vi.spyOn(accountFormat, 'formatTimestamp');
    render(
      <MemoryRouter>
        <SessionProvider>
          <ToastProvider>
            <ConfirmProvider>
              <PersonalTokensSection
                identityKey="token:0:alice"
                onRevoked={vi.fn()}
                availableRoles={['planner', 'prover']}
              />
            </ConfirmProvider>
          </ToastProvider>
        </SessionProvider>
      </MemoryRouter>,
    );

    expect(await screen.findByText('pmt_abcd...1234')).toBeVisible();
    formatSpy.mockClear();

    // Typing in label, changing expiry, and toggling role checkboxes must not re-render existing PAT table rows.
    const labelInput = screen.getByLabelText('令牌备注（可选）');
    fireEvent.change(labelInput, { target: { value: 'C' } });
    fireEvent.change(labelInput, { target: { value: 'Cluster' } });
    fireEvent.change(labelInput, { target: { value: 'Cluster725' } });
    fireEvent.change(screen.getByLabelText('有效期'), { target: { value: '24' } });
    fireEvent.click(screen.getByRole('checkbox', { name: 'planner' }));
    expect(formatSpy).toHaveBeenCalledTimes(0);

    // Submitting still mints the token and updates the parent banner + table.
    fireEvent.click(screen.getByRole('button', { name: '签发个人令牌' }));
    expect(await screen.findByTestId('created-pat-plaintext')).toHaveTextContent(
      'pmt_secret_plaintext_once',
    );
  });
});
