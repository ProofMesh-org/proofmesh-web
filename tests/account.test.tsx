import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../src/App';
import type { AgentsReport, GithubAccount, MemberPatRecord } from '../src/api/types';
import { writeStoredToken } from '../src/core/session';
import { mockHost, sampleSnapshot } from './helpers';

const signedInBootstrap = {
  'GET /api/web/bootstrap': {
    body: { github_enabled: true, github_username: 'octocat', github_bound: true, installer_origin: null },
  },
  '/api/health': { body: { ok: true, role: 'prover', roles: ['prover', 'planner'], member_id: 'octo' } },
  '/api/cluster/live?view=online': { body: sampleSnapshot() },
  '/api/cluster/live?omit=leaderboards': { body: sampleSnapshot() },
  '/api/site-notices': { body: { notices: [] } },
};

const anonymousBootstrap = {
  'GET /api/web/bootstrap': { status: 401, body: {} },
  '/api/runtime': { body: { github_login: true } },
  '/auth/github/session': { body: { login: null, bound: false } },
  '/api/site-notices': { body: { notices: [] } },
};

function sampleAgents(overrides: Partial<AgentsReport> = {}): AgentsReport {
  return {
    desired_count: 2,
    max_instances: 6,
    active_leases: 1,
    lease_limit: 4,
    online_count: 2,
    solved_hour: 5,
    agents: [
      {
        slot: 1,
        agent_id: 'octo:prover-1',
        status: 'working',
        node_id: 'L-task-001/child-3',
        enabled: true,
        last_seen_at: 1797010500,
        solved_hour: 4,
        access_id: 'acc_slot_1',
      },
      {
        slot: 2,
        agent_id: 'octo:prover-2',
        status: 'idle',
        node_id: null,
        enabled: true,
        last_seen_at: 1797010560,
        solved_hour: 1,
        access_id: 'acc_slot_2',
      },
      {
        slot: 3,
        agent_id: 'octo:prover-3',
        status: 'offline',
        node_id: null,
        enabled: false,
        last_seen_at: null,
        solved_hour: 0,
        access_id: null,
      },
    ],
    ...overrides,
  };
}

function sampleAccount(overrides: Partial<GithubAccount> = {}): GithubAccount {
  return {
    login: 'octocat',
    github_id: 4410,
    member_id: 'octo',
    pending: null,
    roles: ['prover', 'planner'],
    work: {
      solved: { total: 12, nodes: [{ task_id: 'L-task-001', node_id: 'child-7' }] },
      active: { total: 2, nodes: [{ task_id: 'L-task-001', node_id: 'child-3' }] },
    },
    devices: [
      {
        id: 1,
        name: 'laptop-linux',
        role: 'prover',
        created_at: 1796000000,
        last_used_at: 1797010000,
      },
      {
        id: 2,
        name: 'workstation-win',
        role: 'planner',
        created_at: 1796500000,
        last_used_at: null,
      },
    ],
    credits: {
      main_site: { points: 1280, source: 'goldbach-main-site', synced_at: 1797010000 },
      internal: { score: 303, share_pct: 21, rank: 2 },
    },
    ...overrides,
  };
}

function renderAt(path: string) {
  window.history.pushState({}, '', path);
  return render(<App />);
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

describe('account page', () => {
  it('lands OAuth callback on #welcome, renders summary, role badges, and credits breakdown', async () => {
    const { calls } = mockHost({
      ...signedInBootstrap,
      'POST /auth/github/account': { body: sampleAccount() },
      '/api/me/agents?activity=1': { body: sampleAgents() },
    });

    renderAt('/auth/github/account#welcome');

    expect(await screen.findByRole('heading', { level: 2, name: 'octocat' })).toBeInTheDocument();
    expect(screen.getByText('GitHub 登录成功。')).toBeInTheDocument();
    expect(screen.getByText('octo')).toBeInTheDocument();

    const rolesGroup = screen.getByLabelText('账号角色');
    expect(within(rolesGroup).getByText('prover')).toHaveClass('badge');
    expect(within(rolesGroup).getByText('planner')).toHaveClass('badge');

    expect(screen.getByText('12')).toBeInTheDocument();
    expect(screen.getByText('L-task-001 / child-7')).toBeInTheDocument();

    const credits = screen.getByLabelText('积分来源');
    expect(within(credits).getByText('主站积分')).toBeInTheDocument();
    expect(within(credits).getByText('1,280')).toBeInTheDocument();
    expect(within(credits).getByText('来源：goldbach-main-site')).toBeInTheDocument();
    expect(within(credits).getByText('内部贡献分')).toBeInTheDocument();
    expect(within(credits).getByText('303')).toBeInTheDocument();
    expect(within(credits).getByText('占比 21%')).toBeInTheDocument();
    expect(within(credits).getByText('排名 #2')).toBeInTheDocument();

    /* Dismissing the welcome banner works smoothly. */
    fireEvent.click(screen.getByRole('button', { name: '关闭欢迎提示' }));
    expect(screen.queryByText('GitHub 登录成功。')).not.toBeInTheDocument();

    const post = calls.find((call) => call.method === 'POST' && call.path === '/auth/github/account');
    expect(post?.body).toEqual({});
  });

  it('keeps a connected member-token identity separate from the GitHub cookie account', async () => {
    const { calls } = mockHost({
      ...signedInBootstrap,
      'GET /api/web/bootstrap': {
        body: { github_enabled: true, github_username: null, github_bound: false, installer_origin: null },
      },
      '/api/health': { body: { ok: true, role: 'admin', roles: ['admin', 'planner'], member_id: 'ada' } },
      'POST /auth/github/account': { status: 401, body: { error: 'GitHub login required' } },
      '/api/me/agents?activity=1': { body: sampleAgents() },
    });
    writeStoredToken('dev-admin');

    renderAt('/account');
    const tokenIdentity = await screen.findByRole('region', { name: '成员令牌身份' });
    expect(within(tokenIdentity).getByRole('heading', { name: 'ada' })).toBeInTheDocument();
    expect(within(tokenIdentity).getByText('令牌会话')).toBeInTheDocument();
    expect(calls.some((call) => call.path === '/auth/github/account')).toBe(false);
    expect(screen.queryByRole('heading', { name: 'octocat' })).not.toBeInTheDocument();
  });

  it('hides missing or malformed credits gracefully without rendering undefined or NaN', async () => {
    mockHost({
      ...signedInBootstrap,
      'POST /auth/github/account': {
        body: sampleAccount({
          credits: undefined,
        }),
      },
      '/api/me/agents?activity=1': { body: sampleAgents() },
    });

    renderAt('/account');
    expect(await screen.findByRole('heading', { level: 2, name: 'octocat' })).toBeInTheDocument();
    expect(screen.queryByLabelText('积分来源')).not.toBeInTheDocument();
    expect(document.body.textContent).not.toContain('undefined');
    expect(document.body.textContent).not.toContain('NaN');
  });

  it('renders only present credit sub-sources when partial credits are returned', async () => {
    mockHost({
      ...signedInBootstrap,
      'POST /auth/github/account': {
        body: sampleAccount({
          credits: {
            main_site: { points: 0, source: null, synced_at: null },
            internal: null,
          },
        }),
      },
      '/api/me/agents?activity=1': { body: sampleAgents() },
    });

    renderAt('/account');
    const credits = await screen.findByLabelText('积分来源');
    expect(within(credits).getByText('主站积分')).toBeInTheDocument();
    expect(within(credits).getByText('0')).toBeInTheDocument();
    expect(within(credits).queryByText('内部贡献分')).not.toBeInTheDocument();
    expect(document.body.textContent).not.toContain('undefined');
    expect(document.body.textContent).not.toContain('NaN');
  });

  it('shows pending binding status and lets the user re-check approval', async () => {
    let approved = false;
    mockHost({
      ...signedInBootstrap,
      'POST /auth/github/account': () => ({
        body: approved
          ? sampleAccount({ member_id: 'bob', pending: null, roles: ['prover'] })
          : { login: 'octocat', member_id: null, pending: 'bob', roles: [], devices: [] },
      }),
      '/api/me/agents?activity=1': { body: sampleAgents() },
    });

    renderAt('/account');
    expect(await screen.findByText('bob（待管理员核准）')).toBeInTheDocument();
    expect(screen.getByText('待管理员审批')).toBeInTheDocument();
    expect(screen.getByText('尚未分配')).toBeInTheDocument();

    approved = true;
    fireEvent.click(screen.getByRole('button', { name: '检查绑定状态' }));
    expect(await screen.findByText('已绑定成员')).toBeInTheDocument();
    expect(await screen.findByText('管理员已核准绑定，成员 ID：bob')).toBeInTheDocument();
  });

  it('offers GitHub sign-in when session is missing (Host 403)', async () => {
    mockHost({
      ...anonymousBootstrap,
      'POST /auth/github/account': { status: 403, body: { error: 'GitHub session expired' } },
    });
    renderAt('/account');
    expect(await screen.findByText(/尚未登录，或 GitHub 会话已过期/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '使用 GitHub 登录' })).toHaveAttribute('href', '/auth/github/start');
  });

  it('explains when GitHub login is disabled (Host 404) and allows token connection', async () => {
    mockHost({
      ...anonymousBootstrap,
      'POST /auth/github/account': { status: 404, body: { error: 'GitHub login is disabled' } },
    });
    renderAt('/account');
    expect(await screen.findByText(/此 Host 未开启 GitHub 登录/)).toBeInTheDocument();
    expect(screen.getByLabelText('成员令牌')).toHaveAttribute('type', 'password');
  });

  it('supports member-token mode (!github_enabled) with health identity, agents management, and sign-out', async () => {
    writeStoredToken('dev-prover-secret');
    mockHost({
      'GET /api/web/bootstrap': {
        body: { github_enabled: false, github_username: null, github_bound: false, installer_origin: null },
      },
      '/api/health': {
        body: { ok: true, version: '3.0.0', role: 'prover', roles: ['prover', 'verifier'], member_id: 'bob' },
      },
      '/api/me/agents?activity=1': { body: sampleAgents() },
      '/api/site-notices': { body: { notices: [] } },
    });

    renderAt('/account');

    expect(await screen.findByRole('heading', { level: 2, name: 'bob' })).toBeInTheDocument();
    const rolesGroup = screen.getByLabelText('账号角色');
    expect(within(rolesGroup).getByText('prover')).toBeInTheDocument();
    expect(within(rolesGroup).getByText('verifier')).toBeInTheDocument();
    expect(await screen.findByText('octo:prover-1')).toBeInTheDocument();

    /* Sign out clears token and shows the token sign-in card. */
    const identitySection = screen.getByLabelText('成员令牌身份');
    fireEvent.click(within(identitySection).getByRole('button', { name: '退出登录' }));
    expect(await screen.findByRole('heading', { level: 2, name: '成员令牌登录' })).toBeInTheDocument();
    expect(localStorage.length).toBe(0);
  });

  it('allows signing in from the token form when GitHub is disabled', async () => {
    mockHost({
      'GET /api/web/bootstrap': {
        body: { github_enabled: false, github_username: null, github_bound: false, installer_origin: null },
      },
      '/api/health': {
        body: { ok: true, role: 'prover', roles: ['prover'], member_id: 'bob' },
      },
      '/api/me/agents?activity=1': { body: sampleAgents() },
      '/api/site-notices': { body: { notices: [] } },
    });

    renderAt('/account');
    const tokenInput = await screen.findByLabelText('成员令牌');
    fireEvent.change(tokenInput, { target: { value: 'dev-prover' } });
    fireEvent.click(screen.getByRole('button', { name: '连接令牌' }));

    expect(await screen.findByRole('heading', { level: 2, name: 'bob' })).toBeInTheDocument();
    expect(await screen.findByText('octo:prover-1')).toBeInTheDocument();
  });

  it('controls parallel Prover count, stops a slot, and revokes agent access with confirmation', async () => {
    let agentsState = sampleAgents();
    const { calls } = mockHost({
      ...signedInBootstrap,
      'POST /auth/github/account': { body: sampleAccount() },
      '/api/me/agents?activity=1': () => ({ body: agentsState }),
      'POST /api/me/agents': (init) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as { count?: number; stop?: number[] };
        if (typeof body.count === 'number') {
          agentsState = {
            ...agentsState,
            desired_count: body.count,
            agents: agentsState.agents.map((a) => ({ ...a, enabled: a.slot <= body.count! })),
          };
        } else if (Array.isArray(body.stop)) {
          agentsState = {
            ...agentsState,
            desired_count: Math.max(0, agentsState.desired_count - body.stop.length),
            agents: agentsState.agents.map((a) => (body.stop!.includes(a.slot) ? { ...a, enabled: false } : a)),
          };
        }
        return { body: agentsState };
      },
      'POST /api/me/agents/revoke': (init) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as { agent_id: string };
        agentsState = {
          ...agentsState,
          online_count: 1,
          agents: agentsState.agents.map((a) =>
            a.agent_id === body.agent_id ? { ...a, status: 'offline', node_id: null, access_id: null } : a,
          ),
        };
        return { body: agentsState };
      },
    });

    renderAt('/account');
    expect(await screen.findByText('octo:prover-1')).toBeInTheDocument();
    expect(screen.getByText('工作中')).toBeInTheDocument();
    expect(screen.getByText('L-task-001/child-3')).toBeInTheDocument();

    /* Step up parallel count from 2 -> 3 and apply. */
    fireEvent.click(screen.getByRole('button', { name: '增加并行数量' }));
    fireEvent.click(screen.getByRole('button', { name: '应用并行数' }));

    await waitFor(() => {
      expect(calls.some((c) => c.method === 'POST' && c.path === '/api/me/agents' && (c.body as { count?: number }).count === 3)).toBe(true);
    });
    expect(await screen.findByText('已将期望并行 Prover 数量调整为 3')).toBeInTheDocument();

    /* Stop slot #1. */
    const row1 = screen.getByText('octo:prover-1').closest('tr')!;
    fireEvent.click(within(row1).getByRole('button', { name: '停止槽位' }));
    await waitFor(() => {
      expect(
        calls.some(
          (c) =>
            c.method === 'POST' &&
            c.path === '/api/me/agents' &&
            Array.isArray((c.body as { stop?: number[] }).stop) &&
            (c.body as { stop: number[] }).stop[0] === 1,
        ),
      ).toBe(true);
    });

    /* Revoke access for slot #1: first cancel, then confirm. */
    fireEvent.click(within(row1).getByRole('button', { name: '撤销授权' }));
    const cancelDialog = await screen.findByRole('dialog');
    fireEvent.click(within(cancelDialog).getByRole('button', { name: '取消' }));
    expect(calls.some((c) => c.path === '/api/me/agents/revoke')).toBe(false);

    fireEvent.click(within(row1).getByRole('button', { name: '撤销授权' }));
    const confirmDialog = await screen.findByRole('dialog');
    fireEvent.click(within(confirmDialog).getByRole('button', { name: '确认撤销' }));

    await waitFor(() => {
      expect(
        calls.find((c) => c.method === 'POST' && c.path === '/api/me/agents/revoke')?.body,
      ).toEqual({ agent_id: 'octo:prover-1', access_id: 'acc_slot_1' });
    });
    expect(await screen.findByText('已撤销 octo:prover-1 的访问授权')).toBeInTheDocument();
  });

  it('falls back to GET /api/me/agents when ?activity=1 is unsupported (404)', async () => {
    mockHost({
      ...signedInBootstrap,
      'POST /auth/github/account': { body: sampleAccount() },
      '/api/me/agents?activity=1': { status: 404, body: { error: 'unsupported' } },
      '/api/me/agents': { body: sampleAgents({ online_count: null, solved_hour: null }) },
    });

    renderAt('/account');
    expect(await screen.findByText('octo:prover-1')).toBeInTheDocument();
  });

  it('revokes an authorized device after confirmation and refreshes summary', async () => {
    let accountState = sampleAccount();
    const { calls } = mockHost({
      ...signedInBootstrap,
      'POST /auth/github/account': (init) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as { revoke_device?: number };
        if (body.revoke_device !== undefined) {
          accountState = {
            ...accountState,
            devices: (accountState.devices ?? []).filter((d) => d.id !== body.revoke_device),
          };
        }
        return { body: accountState };
      },
      '/api/me/agents?activity=1': { body: sampleAgents() },
    });

    renderAt('/account');
    expect(await screen.findByText('laptop-linux')).toBeInTheDocument();

    const deviceRow = screen.getByText('laptop-linux').closest('tr')!;
    fireEvent.click(within(deviceRow).getByRole('button', { name: '撤销设备' }));

    /* Cancel first: must not revoke. */
    const dialog1 = await screen.findByRole('dialog');
    fireEvent.click(within(dialog1).getByRole('button', { name: '取消' }));
    expect(calls.some((c) => c.path === '/auth/github/account' && (c.body as { revoke_device?: number })?.revoke_device === 1)).toBe(false);

    /* Confirm revocation. */
    fireEvent.click(within(deviceRow).getByRole('button', { name: '撤销设备' }));
    const dialog2 = await screen.findByRole('dialog');
    fireEvent.click(within(dialog2).getByRole('button', { name: '确认撤销' }));

    await waitFor(() => {
      expect(
        calls.some(
          (c) =>
            c.method === 'POST' &&
            c.path === '/auth/github/account' &&
            (c.body as { revoke_device?: number })?.revoke_device === 1,
        ),
      ).toBe(true);
    });
    expect(await screen.findByText('已撤销设备「laptop-linux」的授权')).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.queryByText('laptop-linux')).not.toBeInTheDocument();
    });
    expect(screen.getByText('workstation-win')).toBeInTheDocument();
  });

  it('binds a legacy member token without saving to storage, clears input immediately, and refreshes bootstrap', async () => {
    const secretLegacyToken = 'pm_legacy_super_secret_9876';
    let accountState: GithubAccount = {
      login: 'octocat',
      github_id: 4410,
      member_id: null,
      pending: null,
      roles: [],
      devices: [],
    };
    let bootstrapCalls = 0;

    const { calls } = mockHost({
      'GET /api/web/bootstrap': () => {
        bootstrapCalls += 1;
        return {
          body: { github_enabled: true, github_username: 'octocat', github_bound: false, installer_origin: null },
        };
      },
      '/api/site-notices': { body: { notices: [] } },
      'POST /auth/github/account': (init) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as { token?: string };
        if (body.token === secretLegacyToken) {
          accountState = { ...accountState, pending: 'legacy-bob' };
        }
        return { body: accountState };
      },
    });

    renderAt('/account');
    const tokenInput = (await screen.findByLabelText('旧成员令牌')) as HTMLInputElement;
    expect(tokenInput).toHaveAttribute('type', 'password');
    expect(tokenInput).toHaveAttribute('autocomplete', 'off');

    fireEvent.change(tokenInput, { target: { value: secretLegacyToken } });
    fireEvent.click(screen.getByRole('button', { name: '提交旧令牌绑定' }));

    /* Input is cleared immediately on submit and never persisted. */
    expect(tokenInput.value).toBe('');
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);

    expect(await screen.findByText('legacy-bob（待管理员核准）')).toBeInTheDocument();
    expect(await screen.findByText('已提交成员 legacy-bob 的绑定申请，等待管理员审批')).toBeInTheDocument();
    expect(bootstrapCalls).toBeGreaterThanOrEqual(2);
    expect(
      calls.some((c) => c.method === 'POST' && c.path === '/auth/github/account' && (c.body as { token?: string })?.token === secretLegacyToken),
    ).toBe(true);
    expect(document.body.textContent).not.toContain(secretLegacyToken);
  });

  it('never echoes the legacy token in error messages when binding fails', async () => {
    const secretLegacyToken = 'pm_bad_secret_token_4321';
    mockHost({
      'GET /api/web/bootstrap': {
        body: { github_enabled: true, github_username: 'octocat', github_bound: false, installer_origin: null },
      },
      '/api/site-notices': { body: { notices: [] } },
      'POST /auth/github/account': (init) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as { token?: string };
        if (body.token) {
          return { status: 403, body: { error: `rejected token ${body.token}` } };
        }
        return {
          body: { login: 'octocat', member_id: null, pending: null, roles: [], devices: [] },
        };
      },
    });

    renderAt('/account');
    const tokenInput = (await screen.findByLabelText('旧成员令牌')) as HTMLInputElement;
    fireEvent.change(tokenInput, { target: { value: secretLegacyToken } });
    fireEvent.click(screen.getByRole('button', { name: '提交旧令牌绑定' }));

    expect(tokenInput.value).toBe('');
    expect(await screen.findAllByText(/\[已隐藏凭据\]/)).not.toHaveLength(0);
    expect(document.body.textContent).not.toContain(secretLegacyToken);
  });

  it('joins without an invite, maps Researcher to Prover and appends Planner only with an advanced code', async () => {
    const requests: unknown[] = [];
    mockHost({
      ...signedInBootstrap,
      '/api/github/join': { body: { open_registration: true } },
      'POST /api/github/join': (init) => {
        requests.push(JSON.parse(String(init?.body)));
        return { body: { ok: true } };
      },
      'POST /auth/github/account': () => ({
        body: sampleAccount({
          member_id: requests.length ? 'octocat' : null,
          roles: requests.length ? ['prover', 'draft_verifier'] : [],
        }),
      }),
      '/api/me/agents?activity=1': { body: sampleAgents() },
    });
    renderAt('/account');
    expect(await screen.findByLabelText('邀请码（非高级链接可留空）')).not.toBeRequired();
    fireEvent.click(screen.getByLabelText(/researcher（探索者/));
    fireEvent.click(screen.getByLabelText('verifier（验证者）'));
    fireEvent.click(screen.getByRole('button', { name: '加入团队' }));
    await screen.findByRole('heading', { name: '追加身份' });
    expect(requests).toEqual([{ code: '', member_id: 'octocat', roles: ['prover', 'verifier'] }]);
    expect(screen.getByLabelText('期望成员 ID')).toHaveAttribute('readonly');
    expect(screen.getByLabelText('prover（证明者）')).toBeDisabled();
    expect(screen.getByLabelText('verifier（验证者）')).toBeChecked();
    fireEvent.click(screen.getByLabelText('planner（规划者）'));
    const code = screen.getByLabelText('邀请码');
    expect(code).toBeRequired();
    fireEvent.change(code, { target: { value: 'advanced-example' } });
    fireEvent.click(screen.getByRole('button', { name: '追加身份' }));
    await waitFor(() => expect(requests[1]).toEqual({
      code: 'advanced-example', member_id: 'octocat', roles: ['planner'],
    }));
  });

  it('keeps an invite and exposes a retry when join policy fails', async () => {
    let policyAttempts = 0;
    sessionStorage.setItem('proofmesh_github_invite', 'pmi_keep01');
    sessionStorage.setItem('proofmesh_github_invite_scope', 'prover');
    const { calls } = mockHost({
      'GET /api/web/bootstrap': {
        body: { github_enabled: true, github_username: 'octocat', github_bound: false, installer_origin: null },
      },
      '/api/health': { body: { ok: true, role: 'prover', roles: ['prover'], member_id: 'octo' } },
      '/api/site-notices': { body: { notices: [] } },
      '/api/github/join': () => {
        policyAttempts += 1;
        return policyAttempts === 1
          ? { status: 503, body: { error: 'join policy unavailable' } }
          : { body: { open_registration: true } };
      },
      'POST /auth/github/account': {
        body: { login: 'octocat', member_id: null, pending: null, roles: [], devices: [] },
      },
    });

    renderAt('/account');
    expect(await screen.findByRole('heading', { name: '无法读取加入方式' })).toBeInTheDocument();
    expect(screen.getByText(/读取加入方式失败/)).toBeInTheDocument();
    expect(sessionStorage.getItem('proofmesh_github_invite')).toBe('pmi_keep01');
    expect(screen.queryByLabelText('邀请码')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '重试读取加入方式' }));
    expect(await screen.findByRole('heading', { name: '选择成员身份' })).toBeInTheDocument();
    expect(screen.getByLabelText('邀请码（非高级链接可留空）')).not.toBeRequired();
    expect(sessionStorage.getItem('proofmesh_github_invite')).toBe('pmi_keep01');
    expect(calls.filter((call) => call.path === '/api/github/join')).toHaveLength(2);
  });

  it('lets an unbound GitHub user join with an invite code, member_id, and selected roles', async () => {
    let bound = false;
    let bootstrapCalls = 0;

    const { calls } = mockHost({
      'GET /api/web/bootstrap': () => {
        bootstrapCalls += 1;
        return {
          body: { github_enabled: true, github_username: 'octocat', github_bound: bound, installer_origin: null },
        };
      },
      '/api/health': { body: { ok: true, role: 'prover', roles: ['prover', 'planner'], member_id: 'alice_01' } },
      '/api/site-notices': { body: { notices: [] } },
      '/api/github/join': { body: {} },
      '/api/me/agents?activity=1': { body: sampleAgents() },
      'POST /auth/github/account': (init) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as { code?: string; member_id?: string; roles?: string[] };
        if (body.code) {
          bound = true;
          return {
            body: sampleAccount({ member_id: body.member_id ?? 'alice_01', roles: body.roles ?? ['prover'] }),
          };
        }
        return {
          body: bound
            ? sampleAccount({ member_id: 'alice_01', roles: ['prover', 'planner'] })
            : { login: 'octocat', member_id: null, pending: null, roles: [], devices: [] },
        };
      },
    });

    renderAt('/account');

    /* Both onboarding cards are visible side by side for unbound users. */
    expect(await screen.findByRole('heading', { level: 2, name: '凭邀请码加入' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: '绑定旧成员令牌' })).toBeInTheDocument();

    /* Client-side validation rejects invalid member_id. */
    fireEvent.change(screen.getByLabelText('邀请码'), { target: { value: 'pmi_invite_01' } });
    fireEvent.change(screen.getByLabelText('期望成员 ID'), { target: { value: 'BAD!' } });
    fireEvent.click(screen.getByRole('button', { name: '凭邀请码加入' }));
    expect(await screen.findByText(/成员 ID 格式不正确/)).toBeInTheDocument();
    expect(calls.some((c) => c.method === 'POST' && c.path === '/auth/github/account' && Boolean((c.body as { code?: string })?.code))).toBe(false);

    /* Valid submission with prover + planner roles. */
    fireEvent.change(screen.getByLabelText('期望成员 ID'), { target: { value: 'alice_01' } });
    fireEvent.click(screen.getByLabelText('planner（规划者）'));
    fireEvent.click(screen.getByRole('button', { name: '凭邀请码加入' }));

    await waitFor(() => {
      expect(
        calls.find((c) => c.method === 'POST' && c.path === '/auth/github/account' && Boolean((c.body as { code?: string })?.code))?.body,
      ).toEqual({
        code: 'pmi_invite_01',
        member_id: 'alice_01',
        roles: ['prover', 'planner'],
      });
    });

    expect(await screen.findByText('已加入团队，成员 ID：alice_01')).toBeInTheDocument();
    expect(bootstrapCalls).toBeGreaterThanOrEqual(2);
    expect(await screen.findByText('octo:prover-1')).toBeInTheDocument();
  });

  it('supports direct legacy token binding success and collapsible migration card for bound members', async () => {
    const secretLegacyToken = 'pm_direct_legacy_5555';
    let bound = false;
    let bootstrapCalls = 0;

    mockHost({
      'GET /api/web/bootstrap': () => {
        bootstrapCalls += 1;
        return {
          body: { github_enabled: true, github_username: 'octocat', github_bound: bound, installer_origin: null },
        };
      },
      '/api/health': { body: { ok: true, role: 'prover', roles: ['prover'], member_id: 'octo' } },
      '/api/site-notices': { body: { notices: [] } },
      '/api/me/agents?activity=1': { body: sampleAgents() },
      'POST /auth/github/account': (init) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as { token?: string };
        if (body.token === secretLegacyToken) {
          bound = true;
          return { body: sampleAccount({ member_id: 'octo', pending: null }) };
        }
        return {
          body: bound
            ? sampleAccount({ member_id: 'octo', pending: null })
            : { login: 'octocat', member_id: null, pending: null, roles: [], devices: [] },
        };
      },
    });

    renderAt('/account');
    const tokenInput = (await screen.findByLabelText('旧成员令牌')) as HTMLInputElement;
    fireEvent.change(tokenInput, { target: { value: secretLegacyToken } });
    fireEvent.click(screen.getByRole('button', { name: '提交旧令牌绑定' }));

    expect(tokenInput.value).toBe('');
    expect(await screen.findByText('已成功绑定团队成员 octo')).toBeInTheDocument();
    expect(bootstrapCalls).toBeGreaterThanOrEqual(2);
    expect(screen.getByText('绑定或迁移旧成员令牌')).toBeInTheDocument();
  });

  it('handles server errors on account and agents reads with working retry buttons', async () => {
    let accountAttempts = 0;
    let agentsAttempts = 0;
    mockHost({
      ...signedInBootstrap,
      'POST /auth/github/account': () => {
        accountAttempts += 1;
        if (accountAttempts === 1) return { status: 500, body: { error: 'upstream unavailable' } };
        return { body: sampleAccount() };
      },
      '/api/me/agents?activity=1': () => {
        agentsAttempts += 1;
        if (agentsAttempts === 1) return { status: 503, body: { error: 'agents store busy' } };
        return { body: sampleAgents() };
      },
    });

    renderAt('/account');
    expect(await screen.findByText(/暂时无法读取账号信息：upstream unavailable/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(await screen.findByRole('heading', { level: 2, name: 'octocat' })).toBeInTheDocument();

    expect(await screen.findByText(/暂时无法读取节点状态：agents store busy/)).toBeInTheDocument();
    const agentsSection = screen.getByLabelText('我的在线节点与 Agent 管理');
    fireEvent.click(within(agentsSection).getByRole('button', { name: '重试' }));
    expect(await screen.findByText('octo:prover-1')).toBeInTheDocument();
  });

  it('supports pmt_ PAT issuance, one-time plaintext hidden after reload, and single revoke without dropping Web Session (B1-2)', async () => {
    const mintedSecret = 'pmt_live_secret_once_0123456789abcdef0123456789ab';
    let patRows: MemberPatRecord[] = [
      {
        token_id: 'pat_old001',
        token_hint: 'pmt_old1…9999',
        label: '旧笔记本',
        member_id: 'octo',
        role: 'prover',
        roles: ['prover'],
        created_at: 1796000000,
        expires_at: null,
        revoked_at: 1796500000,
        last_used_at: 1796400000,
        active: false,
      },
    ];

    const setupMock = () =>
      mockHost({
        ...signedInBootstrap,
        'POST /auth/github/account': { body: sampleAccount({ roles: ['prover', 'draft_verifier'] }) },
        '/api/me/agents?activity=1': { body: sampleAgents() },
        'GET /api/me/tokens': () => ({ body: patRows }),
        'POST /api/me/tokens': (init) => {
          const body = JSON.parse(String(init?.body ?? '{}')) as {
            label?: string;
            roles?: string[];
            expires_hours?: number;
          };
          const record = {
            token_id: 'pat_new002',
            token_hint: 'pmt_live…89ab',
            label: body.label ?? '',
            member_id: 'octo',
            role: body.roles?.[0] ?? 'prover',
            roles: body.roles ?? ['prover', 'draft_verifier'],
            created_at: 1797010600,
            expires_at: body.expires_hours ? 1797010600 + body.expires_hours * 3600 : null,
            revoked_at: null,
            last_used_at: null,
            active: true,
          };
          patRows = [record, ...patRows];
          return {
            status: 201,
            body: {
              ...record,
              token: mintedSecret,
              notice: 'This token is shown only once. Save it in PROOFMESH_TOKEN.',
            },
          };
        },
        'POST /api/me/tokens/pat_new002/revoke': () => {
          patRows = patRows.map((row) =>
            row.token_id === 'pat_new002' ? { ...row, active: false, revoked_at: 1797010900 } : row,
          );
          return { body: patRows.find((row) => row.token_id === 'pat_new002') };
        },
      });

    const firstHost = setupMock();
    const firstRender = renderAt('/account');

    const patSection = await screen.findByRole('region', { name: '个人访问令牌' });
    expect(await within(patSection).findByText('pmt_old1…9999')).toBeInTheDocument();
    expect(within(patSection).getByText('已吊销')).toBeInTheDocument();

    /* Mint a new PAT with label, expiry, and narrowed role scope. */
    fireEvent.change(within(patSection).getByLabelText('令牌备注（可选）'), {
      target: { value: '725 算力机' },
    });
    fireEvent.change(within(patSection).getByLabelText('有效期'), {
      target: { value: '168' },
    });
    fireEvent.click(within(patSection).getByLabelText('draft_verifier'));
    fireEvent.click(within(patSection).getByRole('button', { name: '签发个人令牌' }));

    const secretRegion = await within(patSection).findByRole('region', { name: '新签发的个人令牌' });
    expect(within(secretRegion).getByTestId('created-pat-plaintext')).toHaveTextContent(mintedSecret);
    expect(within(secretRegion).getByRole('button', { name: '复制个人访问令牌' })).toBeInTheDocument();
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);

    const createCall = firstHost.calls.find((call) => call.method === 'POST' && call.path === '/api/me/tokens');
    expect(createCall?.body).toEqual({
      label: '725 算力机',
      roles: ['prover'],
      expires_hours: 168,
    });

    /* Simulate full page reload on `/account/tokens`: plaintext disappears, prefix remains. */
    firstRender.unmount();
    const reloadHost = setupMock();
    renderAt('/account/tokens');

    const reloadedSection = await screen.findByRole('region', { name: '个人访问令牌' });
    expect(await within(reloadedSection).findByText('pmt_live…89ab')).toBeInTheDocument();
    expect(within(reloadedSection).queryByRole('region', { name: '新签发的个人令牌' })).not.toBeInTheDocument();
    expect(document.body.textContent).not.toContain(mintedSecret);

    /* Revoke the single active PAT; Web Session stays intact. */
    fireEvent.click(within(reloadedSection).getByRole('button', { name: '吊销' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: '确认吊销' }));

    await waitFor(() => {
      expect(
        reloadHost.calls.some(
          (call) => call.method === 'POST' && call.path === '/api/me/tokens/pat_new002/revoke',
        ),
      ).toBe(true);
    });
    expect(await within(reloadedSection).findByText('有效 0 / 20')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: 'octocat' })).toBeInTheDocument();
    expect(reloadHost.calls.some((call) => call.path === '/auth/github/logout')).toBe(false);
  });

  it('validates PAT form inputs and recovers from list errors with retry', async () => {
    let attempts = 0;
    const { calls } = mockHost({
      ...signedInBootstrap,
      'POST /auth/github/account': { body: sampleAccount({ roles: ['prover', 'planner'] }) },
      '/api/me/agents?activity=1': { body: sampleAgents() },
      'GET /api/me/tokens': () => {
        attempts += 1;
        if (attempts === 1) return { status: 503, body: { error: 'tokens store busy' } };
        return { body: [] };
      },
    });

    renderAt('/account/tokens');
    const patSection = await screen.findByRole('region', { name: '个人访问令牌' });
    expect(await within(patSection).findByText(/暂时无法读取个人访问令牌列表：tokens store busy/)).toBeInTheDocument();

    fireEvent.click(within(patSection).getByRole('button', { name: '重试' }));
    expect(await within(patSection).findByText(/暂无个人访问令牌/)).toBeInTheDocument();

    /* Unchecking every role fails client-side validation before sending POST. */
    fireEvent.click(within(patSection).getByLabelText('prover'));
    fireEvent.click(within(patSection).getByLabelText('planner'));
    fireEvent.click(within(patSection).getByRole('button', { name: '签发个人令牌' }));
    expect(await within(patSection).findByText('请至少保留一个令牌角色。')).toBeInTheDocument();
    expect(calls.some((call) => call.method === 'POST' && call.path === '/api/me/tokens')).toBe(false);
  });

  it('hides retired /api/github/join, device list, and legacy migration UI on Cutover-1E bootstrap', async () => {
    const { calls } = mockHost({
      'GET /api/web/bootstrap': {
        body: {
          github_enabled: true,
          github_username: 'octocat',
          github_bound: true,
          installer_origin: null,
          open_registration: true,
          capabilities: ['core-read', 'core-write', 'github-web'],
        },
      },
      '/api/health': { body: { ok: true, role: 'prover', roles: ['prover'], member_id: 'octo' } },
      'POST /auth/github/account': { body: sampleAccount({ devices: [] }) },
      '/api/me/agents?activity=1': { body: sampleAgents() },
      'GET /api/me/tokens': { body: [] },
      '/api/site-notices': { body: { notices: [] } },
    });

    renderAt('/account');

    expect(await screen.findByRole('heading', { level: 2, name: 'octocat' })).toBeInTheDocument();
    expect(await screen.findByRole('region', { name: '个人访问令牌' })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: '已授权设备' })).not.toBeInTheDocument();
    expect(screen.queryByText('绑定或迁移旧成员令牌')).not.toBeInTheDocument();
    expect(calls.some((call) => call.path === '/api/github/join')).toBe(false);
  });

  it('shows inactive-membership guidance without invite or legacy-token forms when unbound on Cutover-1E', async () => {
    const { calls } = mockHost({
      'GET /api/web/bootstrap': {
        body: {
          github_enabled: true,
          github_username: 'octocat',
          github_bound: false,
          installer_origin: null,
          open_registration: true,
          capabilities: ['core-read', 'github-web'],
        },
      },
      'POST /auth/github/account': {
        body: { login: 'octocat', member_id: null, pending: null, roles: [], devices: [] },
      },
      '/api/site-notices': { body: { notices: [] } },
    });

    renderAt('/account');

    expect(await screen.findByRole('heading', { level: 2, name: '团队成员身份未激活' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { level: 2, name: '凭邀请码加入' })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { level: 2, name: '绑定旧成员令牌' })).not.toBeInTheDocument();
    expect(calls.some((call) => call.path === '/api/github/join')).toBe(false);
  });
});
