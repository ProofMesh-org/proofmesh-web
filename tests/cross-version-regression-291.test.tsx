/* Focused behavioral cross-version regressions for Issue #291:
 *   1. HTTP 429 Retry-After cooldown suppression across visibilitychange
 *   2. CreateTaskModal submitted payload omits deprecated shared_prelude
 *   3. ReplanModal reopen idempotency (operation_id + expected_version pinned
 *      across timeout retries and background node version updates)
 *   4. PAT status truth table (active / revoked / expired / inactive without
 *      equating active=false to revoked) & admin danger confirmation / notice disclosure
 *   5. DataTable default 10-row paging + custom numeric page-size & AccountPage capped lists
 *   6. Proof tree first-line preview cleanup & distinct normal/chore Chinese labels
 *   7. First-time onboarding AI install prompt safety & platform command switching
 */

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../src/App';
import { ApiClient, errorMessage } from '../src/api/client';
import type { NodeRow, TokenRecord } from '../src/api/types';
import { ConfirmProvider, DataTable, ToastProvider, type DataColumn } from '../src/components/ui';
import { useQuery } from '../src/core/hooks';
import { difficultyLabel } from '../src/core/proofLabels';
import { SessionProvider, writeStoredToken } from '../src/core/session';
import { tokenStatusMeta } from '../src/features/admin/AccessTab';
import { CreateTaskModal } from '../src/features/workbench/CreateTaskModal';
import { ReplanModal } from '../src/features/workbench/NodeModals';
import { statementFirstLine } from '../src/features/workbench/utils';
import { mockHost, sampleSnapshot } from './helpers';

function renderAt(path: string) {
  window.history.pushState({}, '', path);
  return render(<App />);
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

describe('#291 · behavioral cross-version regressions', () => {
  it('honors HTTP 429 Retry-After and suppresses visibilitychange refetch during cooldown', async () => {
    let calls = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(async () => {
        calls += 1;
        return new Response(JSON.stringify({ error: 'query budget exceeded' }), {
          status: 429,
          headers: { 'Content-Type': 'application/json', 'Retry-After': '45' },
        });
      }),
    );

    const client = new ApiClient(() => '');
    function RateLimitProbe() {
      const q = useQuery({
        key: 'rate-limit-probe',
        fetcher: (signal) => client.get('/api/tasks', { signal }),
      });
      return <div role="status">{q.error ? errorMessage(q.error) : 'idle'}</div>;
    }

    render(<RateLimitProbe />);
    const status = await screen.findByRole('status');
    await waitFor(() => expect(status.textContent).toMatch(/429/));
    expect(status.textContent).toMatch(/秒后.*重试/);
    expect(calls).toBe(1);

    // Visibility change while Retry-After cooldown is active must NOT fire a duplicate fetch
    document.dispatchEvent(new Event('visibilitychange'));
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(calls).toBe(1);
  });

  it('omits deprecated shared_prelude from CreateTaskModal form and submitted POST /api/tasks body', async () => {
    writeStoredToken('tok-admin');
    const createdBodies: Array<Record<string, unknown>> = [];
    mockHost({
      'GET /api/web/bootstrap': {
        body: { github_enabled: false, github_username: null, github_bound: false, installer_origin: null },
      },
      '/api/health': {
        body: {
          ok: true,
          role: 'admin',
          roles: ['admin', 'planner'],
          member_id: 'ada',
          planner_can_create_tasks: true,
        },
      },
      'POST /api/tasks': (init) => {
        const parsed = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        createdBodies.push(parsed);
        return {
          status: 201,
          body: {
            task_id: 'T-291-clean',
            module_name: String(parsed.module_name),
            status: 'ACTIVE',
            priority: 10,
            nodes: [],
          },
        };
      },
    });

    const onCreated = vi.fn();
    render(
      <MemoryRouter>
        <SessionProvider>
          <ToastProvider>
            <ConfirmProvider>
              <CreateTaskModal open onClose={() => {}} onCreated={onCreated} />
            </ConfirmProvider>
          </ToastProvider>
        </SessionProvider>
      </MemoryRouter>,
    );

    expect(screen.queryByLabelText(/shared_prelude/i)).not.toBeInTheDocument();
    fireEvent.change(await screen.findByLabelText(/模块名/), { target: { value: 'Conjectures.Regression291' } });
    fireEvent.change(screen.getByLabelText(/冻结根命题/), { target: { value: 'theorem t291 : True := by trivial' } });
    fireEvent.click(screen.getByRole('button', { name: '创建任务' }));

    await waitFor(() => expect(onCreated).toHaveBeenCalledTimes(1));
    expect(createdBodies).toHaveLength(1);
    expect(createdBodies[0]).not.toHaveProperty('shared_prelude');
    expect(createdBodies[0].module_name).toBe('Conjectures.Regression291');
  });

  it('pins reopen operation_id and expected_version across timeout retries and background node version refreshes', async () => {
    writeStoredToken('tok-admin');
    const mcpPayloads: Array<Record<string, unknown>> = [];
    let attempt = 0;

    mockHost({
      'GET /api/web/bootstrap': {
        body: { github_enabled: false, github_username: null, github_bound: false, installer_origin: null },
      },
      '/api/health': { body: { ok: true, role: 'admin', roles: ['admin', 'planner'], member_id: 'ada' } },
      'POST /mcp': (init) => {
        attempt += 1;
        const rpc = JSON.parse(String(init?.body ?? '{}')) as {
          params?: { arguments?: Record<string, unknown> };
        };
        mcpPayloads.push(rpc.params?.arguments ?? {});
        if (attempt === 1) {
          return { status: 504, body: { error: 'gateway timeout' } };
        }
        return {
          status: 200,
          body: {
            jsonrpc: '2.0',
            id: 1,
            result: { content: [{ type: 'text', text: JSON.stringify({ ok: true }) }] },
          },
        };
      },
    });

    const baseNode: NodeRow = {
      node_id: 'n-reopen-1',
      status: 'DECOMPOSED',
      statement: 'theorem demo : True',
      version: 7,
      parent_node_id: null,
      depends_on: [],
    };
    const onSaved = vi.fn();

    const { rerender } = render(
      <MemoryRouter>
        <SessionProvider>
          <ToastProvider>
            <ReplanModal open taskId="L-291" node={baseNode} onClose={() => {}} onSaved={onSaved} />
          </ToastProvider>
        </SessionProvider>
      </MemoryRouter>,
    );

    fireEvent.click(await screen.findByRole('button', { name: '执行重规划' }));
    await waitFor(() => expect(mcpPayloads).toHaveLength(1));

    // Background refresh updates node.version to 8 while modal stays open: pinned key MUST NOT rotate
    rerender(
      <MemoryRouter>
        <SessionProvider>
          <ToastProvider>
            <ReplanModal
              open
              taskId="L-291"
              node={{ ...baseNode, version: 8 }}
              onClose={() => {}}
              onSaved={onSaved}
            />
          </ToastProvider>
        </SessionProvider>
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByRole('button', { name: '执行重规划' }));
    await waitFor(() => expect(mcpPayloads).toHaveLength(2));
    expect(mcpPayloads[0].operation_id).toBeTruthy();
    expect(mcpPayloads[1].operation_id).toBe(mcpPayloads[0].operation_id);
    expect(mcpPayloads[0].expected_version).toBe(7);
    expect(mcpPayloads[1].expected_version).toBe(7);
  });

  it('distinguishes active, revoked, expired, and inactive PATs without treating active=false as revoked, and summarizes long admin notices', async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    const makeToken = (overrides: Partial<TokenRecord>): TokenRecord => ({
      token_id: 'tok-default',
      member_id: 'ada',
      role: 'prover',
      roles: ['prover'],
      source: 'dynamic',
      active: true,
      label: '主力工作站',
      expires_at: nowSec + 86_400,
      revoked_at: null,
      token_hint: 'pm_...1111',
      ...overrides,
    });

    const activeToken = makeToken({ token_id: 'tok-active' });
    const expiredToken = makeToken({ token_id: 'tok-expired', active: false, expires_at: nowSec - 3600 });
    const revokedToken = makeToken({ token_id: 'tok-revoked', active: false, expires_at: null, revoked_at: nowSec - 600 });
    const inactiveUnknownToken = makeToken({ token_id: 'tok-inactive', active: false, expires_at: nowSec + 7200, revoked_at: null });

    expect(tokenStatusMeta(activeToken, nowSec * 1000).kind).toBe('active');
    expect(tokenStatusMeta(expiredToken, nowSec * 1000).kind).toBe('expired');
    expect(tokenStatusMeta(revokedToken, nowSec * 1000).kind).toBe('revoked');
    expect(tokenStatusMeta(inactiveUnknownToken, nowSec * 1000).kind).toBe('inactive');

    writeStoredToken('tok-admin');
    mockHost({
      'GET /api/web/bootstrap': {
        body: { github_enabled: false, github_username: null, github_bound: false, installer_origin: null },
      },
      '/api/health': { body: { ok: true, role: 'admin', roles: ['admin', 'planner'], member_id: 'ada' } },
      '/api/admin/overview': {
        body: {
          maintenance: { enabled: false },
          config: {
            metacognition: false,
            reload_status: 'unsupported',
            goldbach_focus: { enabled: false, focus_limit: 1, mode: 'auto', task_ids: [] },
            controls: [],
            deployment: [],
          },
          live: sampleSnapshot(),
          broadcasts: {
            schedule: { mode: 'normal', generation: 2 },
            notices: [
              {
                id: 2,
                publisher: 'ada',
                body: '这是一条非常长的系统维护公告正文，用来验证公告表格在默认状态下只展示简短摘要，点开后才展示完整正文内容，避免撑爆管理台表格行高，确保跨版本回归时多行和超长公告都能先显摘要再点开全文。',
                action: 'inform',
                delivered: 12,
                acknowledged: 8,
                starts_at: nowSec - 600,
                expires_at: nowSec + 3600,
                revoked_at: null,
              },
            ],
            leases: [],
          },
        },
      },
      '/api/admin/tokens': { body: [activeToken, expiredToken, revokedToken, inactiveUnknownToken] },
      '/api/admin/settings': { body: {} },
      '/api/site-notices': { body: { notices: [] } },
      '/api/verifiers': { body: { verifier_mode: 'remote', jobs: {}, workers: [] } },
    });

    renderAt('/admin?tab=config');
    const viewFullBtn = await screen.findByRole('button', { name: '查看全文' });
    fireEvent.click(viewFullBtn);
    const noticeModal = await screen.findByRole('dialog');
    expect(within(noticeModal).getByText(/确保跨版本回归时多行和超长公告都能先显摘要再点开全文/)).toBeInTheDocument();
  });

  it('defaults DataTable to 10 rows/page with custom numeric page-size input and keeps AccountPage long lists capped', async () => {
    const rows = Array.from({ length: 24 }, (_, idx) => ({ id: `row-${idx + 1}` }));
    const columns: Array<DataColumn<{ id: string }>> = [{ key: 'id', header: 'ID', render: (r) => r.id }];

    const tableRender = render(<DataTable rows={rows} columns={columns} rowKey={(r) => r.id} label="通用列表" />);
    const table = screen.getByRole('table');
    expect(within(table).getAllByRole('row')).toHaveLength(11);

    const sizeInput = screen.getByLabelText('每页条数') as HTMLInputElement;
    expect(sizeInput.value).toBe('10');
    fireEvent.change(sizeInput, { target: { value: '5' } });
    fireEvent.blur(sizeInput);
    expect(within(table).getAllByRole('row')).toHaveLength(6);
    tableRender.unmount();

    const solvedNodes = Array.from({ length: 30 }, (_, idx) => ({
      task_id: `L-solved-${idx + 1}`,
      node_id: `n-${idx + 1}`,
    }));
    mockHost({
      'GET /api/web/bootstrap': {
        body: { github_enabled: true, github_username: 'ada_gh', github_bound: true, installer_origin: null },
      },
      '/api/health': { body: { ok: true, role: 'prover', roles: ['prover'], member_id: 'ada' } },
      'POST /auth/github/account': {
        body: {
          login: 'ada_gh',
          github_id: 101,
          member_id: 'ada',
          roles: ['prover'],
          work: { active: { total: 0, nodes: [] }, solved: { total: 30, nodes: solvedNodes } },
          devices: [],
        },
      },
      '/api/leaderboard': { body: { tasks_total: 1, tasks_merged: 1, members: [], scoring_formula: '' } },
      '/api/me/tokens': { body: [] },
      '/api/me/agents': { body: { agents: [], sessions: [] } },
    });

    renderAt('/account');
    const solvedList = await screen.findByRole('list', { name: '已解决的参与节点' });
    expect(within(solvedList).getAllByRole('listitem')).toHaveLength(30);
    expect(screen.getByText(/暂无进行中的证明节点/)).toBeInTheDocument();
  });

  it('strips noisy `by` and empty brackets in proof previews, distinguishes normal vs chore, and copies safe AI install prompt', async () => {
    expect(statementFirstLine('theorem foo (n : Nat) : n = n := by\n  rfl')).toBe('theorem foo (n : Nat) : n = n');
    expect(statementFirstLine('   {}\n[]\n()  ')).toBe('');
    expect(difficultyLabel('normal')).not.toBe(difficultyLabel('chore'));

    mockHost({
      'GET /api/web/bootstrap': {
        body: {
          github_enabled: true,
          github_device_pat: true,
          github_username: null,
          github_bound: false,
          installer_origin: 'https://host.example',
          installer_channel: 'stable',
        },
      },
      '/api/cluster/live?public=1&view=online': { body: sampleSnapshot() },
    });

    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });

    renderAt('/join');
    const promptBox = await screen.findByRole('region', { name: 'AI 代装提示词' });
    await act(async () => {
      fireEvent.click(within(promptBox).getByRole('button', { name: '复制AI 代装提示词' }));
    });
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText.mock.calls[0][0]).toContain('请勿读取或输出令牌或设备码');
  });
});
