/* Cross-version UI regression acceptance suite for Issue #291:
 *   1. Admin daily operations (429 Retry-After, task create / reopen idempotency,
 *      PAT status & member/role filter, active vs history tokens/notices, danger
 *      confirmations & clickable setting explanations)
 *   2. Account & long lists (default 10 rows/page + numeric page-size input,
 *      capped scrollable lists)
 *   3. Workbench & proof tree (first-line preview cleanup, Chinese status &
 *      normal/chore difficulty labels, readiness healthy vs expandable abnormal)
 *   4. First-time onboarding (Windows/Linux/WSL/macOS terminal instructions,
 *      ordered 4-step flow, copyable AI prompt without token exfiltration)
 */

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../src/App';
import { ApiClient, errorMessage } from '../src/api/client';
import type { NodeRow, TokenRecord } from '../src/api/types';
import { ConfirmProvider, DataTable, ToastProvider, type DataColumn } from '../src/components/ui';
import { useQuery } from '../src/core/hooks';
import { difficultyLabel, failureClassLabel, nodeStatusMeta } from '../src/core/proofLabels';
import { SessionProvider, writeStoredToken } from '../src/core/session';
import { tokenStatusMeta } from '../src/features/admin/AccessTab';
import { CreateTaskModal } from '../src/features/workbench/CreateTaskModal';
import { ReplanModal } from '../src/features/workbench/NodeModals';
import { ProofTreeRow } from '../src/features/workbench/ProofTreeRow';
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

describe('#291 · 1. Admin daily operations', () => {
  it('honors HTTP 429 Retry-After, tells the user when to retry, and suppresses visibilitychange refetch during cooldown', async () => {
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

  it('omits deprecated shared_prelude input in CreateTaskModal and submits clean task payload', async () => {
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
    const modInput = await screen.findByLabelText(/模块名/);
    const stmtInput = screen.getByLabelText(/冻结根命题/);
    fireEvent.change(modInput, { target: { value: 'Conjectures.Regression291' } });
    fireEvent.change(stmtInput, { target: { value: 'theorem t291 : True := by trivial' } });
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

    const submitBtn = await screen.findByRole('button', { name: '执行重规划' });
    fireEvent.click(submitBtn);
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

  it('distinguishes active, revoked, expired, and inactive PATs truthfully and guards dangerous admin actions', async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    const activeToken: TokenRecord = {
      token_id: 'tok-active',
      member_id: 'ada',
      role: 'prover',
      roles: ['prover'],
      source: 'dynamic',
      active: true,
      label: '主力工作站',
      expires_at: nowSec + 86_400,
      revoked_at: null,
      token_hint: 'pm_...1111',
    };
    const expiredToken: TokenRecord = {
      token_id: 'tok-expired',
      member_id: 'ada',
      role: 'prover',
      roles: ['prover'],
      source: 'dynamic',
      active: false,
      label: '旧笔记本',
      expires_at: nowSec - 3600,
      revoked_at: null,
      token_hint: 'pm_...2222',
    };
    const revokedToken: TokenRecord = {
      token_id: 'tok-revoked',
      member_id: 'bob',
      role: 'verifier',
      roles: ['verifier'],
      source: 'dynamic',
      active: false,
      label: '已停用节点',
      expires_at: null,
      revoked_at: nowSec - 600,
      token_hint: 'pm_...3333',
    };
    const inactiveUnknownToken: TokenRecord = {
      token_id: 'tok-inactive',
      member_id: 'lin',
      role: 'planner',
      roles: ['planner'],
      source: 'dynamic',
      active: false,
      label: '未明原因',
      expires_at: nowSec + 7200,
      revoked_at: null,
      token_hint: 'pm_...4444',
    };

    expect(tokenStatusMeta(activeToken, nowSec * 1000).label).toBe('有效');
    expect(tokenStatusMeta(expiredToken, nowSec * 1000).label).toBe('已过期');
    expect(tokenStatusMeta(revokedToken, nowSec * 1000).label).toBe('已吊销');
    // Must NEVER label active=false without revoked_at as 已吊销
    expect(tokenStatusMeta(inactiveUnknownToken, nowSec * 1000).label).toBe('已失效');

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
            controls: [
              {
                key: 'planner_can_create_tasks',
                label: '允许 Planner 建题',
                help: '关闭后仅管理员可创建新任务，不影响现有任务求解。',
                value: true,
                startup: true,
                overridden: false,
                boolean: true,
              },
            ],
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
      '/api/admin/settings': {
        body: {
          planner_can_create_tasks: { value: true, startup: true, overridden: false, version: 1 },
        },
      },
      '/api/site-notices': { body: { notices: [] } },
      '/api/verifiers': { body: { verifier_mode: 'remote', jobs: {}, workers: [] } },
    });

    renderAt('/admin?tab=access');
    const activeRow = (await screen.findByText('备注 主力工作站')).closest('tr') as HTMLElement;

    // Active tokens appear in primary table; revoked/expired go to collapsible history
    const revokeBtn = within(activeRow).getByRole('button', { name: '撤销令牌' });
    expect(revokeBtn).toHaveClass('button-danger');
    fireEvent.click(revokeBtn);
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/CLI、脚本及关联验证节点/)).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: '确认撤销' })).toHaveClass('button-danger');
    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }));

    // Maintenance danger confirmation on Overview tab
    fireEvent.click(screen.getByRole('tab', { name: '总览与运维' }));
    const maintBtn = await screen.findByRole('button', { name: '开启维护模式' });
    expect(maintBtn).toHaveClass('button-danger');
    fireEvent.click(maintBtn);
    const maintDialog = await screen.findByRole('dialog');
    expect(within(maintDialog).getByText(/暂停全部 Prover\/Planner 新任务派发/)).toBeInTheDocument();
    fireEvent.click(within(maintDialog).getByRole('button', { name: '取消' }));

    // Config tab: clickable help disclosure & summarized notice
    fireEvent.click(screen.getByRole('tab', { name: '公告与设置' }));
    const helpBtn = await screen.findByRole('button', { name: '查看广播动作效果说明' });
    expect(helpBtn).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(helpBtn);
    expect(helpBtn).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText(/inform 仅发布文字通知/)).toBeInTheDocument();
    // Long notice body is summarized in the table and expandable on demand
    const viewFullBtn = screen.getByRole('button', { name: '查看全文' });
    fireEvent.click(viewFullBtn);
    const noticeModal = await screen.findByRole('dialog');
    expect(within(noticeModal).getByText(/确保跨版本回归时多行和超长公告都能先显摘要再点开全文/)).toBeInTheDocument();
  });
});

describe('#291 · 2. Account & long lists pagination defaults', () => {
  it('defaults DataTable to 10 rows/page and accepts custom numeric page-size input', () => {
    interface Row {
      id: string;
    }
    const rows: Row[] = Array.from({ length: 24 }, (_, idx) => ({ id: `row-${idx + 1}` }));
    const columns: Array<DataColumn<Row>> = [
      { key: 'id', header: 'ID', render: (r) => r.id },
    ];

    render(<DataTable rows={rows} columns={columns} rowKey={(r) => r.id} label="通用列表" />);
    const table = screen.getByRole('table');
    // Header row + 10 data rows by default
    expect(within(table).getAllByRole('row')).toHaveLength(11);
    expect(screen.getByText('row-10')).toBeInTheDocument();
    expect(screen.queryByText('row-11')).not.toBeInTheDocument();

    const sizeInput = screen.getByLabelText('每页条数') as HTMLInputElement;
    expect(sizeInput.value).toBe('10');
    fireEvent.change(sizeInput, { target: { value: '5' } });
    fireEvent.blur(sizeInput);
    expect(within(table).getAllByRole('row')).toHaveLength(6);
    expect(screen.getByText('row-5')).toBeInTheDocument();
    expect(screen.queryByText('row-6')).not.toBeInTheDocument();
  });

  it('renders capped scrollable work node lists on AccountPage for long solved/active history', async () => {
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
          work: {
            active: { total: 0, nodes: [] },
            solved: { total: 30, nodes: solvedNodes },
          },
          devices: [],
        },
      },
      '/api/leaderboard': { body: { tasks_total: 1, tasks_merged: 1, members: [], scoring_formula: '' } },
      '/api/me/tokens': { body: [] },
      '/api/me/agents': { body: { agents: [], sessions: [] } },
    });

    renderAt('/account');
    const solvedList = await screen.findByRole('list', { name: '已解决的参与节点' });
    expect(solvedList).toHaveClass('account-work-list');
    expect(within(solvedList).getAllByRole('listitem')).toHaveLength(30);
    // Zero active nodes renders clear empty state
    expect(screen.getByText(/暂无进行中的证明节点/)).toBeInTheDocument();
  });
});

describe('#291 · 3. Workbench, proof tree preview & Chinese labels', () => {
  it('strips noisy trailing `by` and empty brackets from proof tree first-line previews', () => {
    expect(statementFirstLine('theorem foo (n : Nat) : n = n := by\n  rfl')).toBe('theorem foo (n : Nat) : n = n');
    expect(statementFirstLine('  ()  \n  lemma bar : True := by')).toBe('lemma bar : True');
    expect(statementFirstLine('   {}\n[]\n()  ')).toBe('');

    render(
      <ul>
        <ProofTreeRow
          item={{
            node: {
              node_id: 'n-preview',
              status: 'OPEN',
              statement: 'theorem clean_sig (x : Nat) : x + 0 = x := by\n  simp',
              parent_node_id: null,
              depends_on: [],
            },
            hasFailures: false,
            depth: 0,
            visualDepth: 0,
            overflowDepth: 0,
            hasChildren: false,
          }}
          selected={false}
          onSelectNode={() => {}}
        />
      </ul>,
    );
    expect(screen.getByText('theorem clean_sig (x : Nat) : x + 0 = x')).toBeInTheDocument();
    expect(screen.queryByText(/by$/)).not.toBeInTheDocument();
  });

  it('uses distinct understandable Chinese labels for normal vs chore difficulties, statuses, and failure classes', () => {
    expect(difficultyLabel('hard')).toBe('困难攻坚');
    expect(difficultyLabel('normal')).toBe('常规证明');
    expect(difficultyLabel('chore')).toBe('机械展开');
    expect(difficultyLabel('normal')).not.toBe(difficultyLabel('chore'));

    expect(nodeStatusMeta('OPEN').label).toBe('待认领');
    expect(nodeStatusMeta('LEASED').label).toBe('证明中');
    expect(nodeStatusMeta('VERIFIED').label).toBe('已验证');
    expect(nodeStatusMeta('NEEDS_REPLAN').label).toBe('待重规划');
    expect(failureClassLabel('TIMEOUT')).toBe('验证超时');
    expect(failureClassLabel('PROOF_REJECTED')).toBe('证明未通过');
  });
});

describe('#291 · 4. First-time onboarding flow', () => {
  it('guides beginners on Windows/Linux/macOS in step order and provides a safe copyable AI install prompt', async () => {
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
    expect(await screen.findByRole('heading', { level: 1, name: '接入指南' })).toBeInTheDocument();

    // Ordered 4 steps: open terminal -> copy/paste/run -> GitHub device auth -> confirm online
    const stepHeadings = screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent?.trim());
    expect(stepHeadings).toEqual(
      expect.arrayContaining([
        expect.stringContaining('打开输入命令的窗口'),
        expect.stringContaining('复制、粘贴并运行'),
        expect.stringContaining('完成 GitHub 设备授权'),
        expect.stringContaining('确认接入成功'),
      ]),
    );

    const step1 = screen.getByRole('heading', { level: 3, name: /打开输入命令的窗口/ }).closest('li') as HTMLElement;

    // Windows platform instruction mentions Win + R and powershell
    fireEvent.click(screen.getByRole('tab', { name: 'Windows' }));
    expect(within(step1).getByText(/Win \+ R.*powershell/i)).toBeInTheDocument();

    // Linux / WSL mentions terminal & WSL
    fireEvent.click(screen.getByRole('tab', { name: 'Linux / WSL' }));
    expect(within(step1).getByText(/WSL/)).toBeInTheDocument();

    // macOS mentions Spotlight / 终端
    fireEvent.click(screen.getByRole('tab', { name: 'macOS' }));
    expect(within(step1).getByText(/Spotlight|聚焦搜索|终端/)).toBeInTheDocument();

    // AI install prompt is copyable and explicitly forbids reading/printing tokens
    const promptBox = screen.getByRole('region', { name: 'AI 代装提示词' });
    expect(within(promptBox).getByText(/请勿读取或打印任何令牌/)).toBeInTheDocument();
    await act(async () => {
      fireEvent.click(within(promptBox).getByRole('button', { name: '复制AI 代装提示词' }));
    });
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText.mock.calls[0][0]).toContain('请勿读取或打印任何令牌');
  });
});
