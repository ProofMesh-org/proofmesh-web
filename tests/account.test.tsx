import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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
    expect(within(screen.getByLabelText('参与节点')).getByText('L-task-001 / child-7')).toBeInTheDocument();

    const credits = screen.getByLabelText('积分来源');
    expect(within(credits).getByText('主站积分')).toBeInTheDocument();
    expect(within(credits).getByText('1,280')).toBeInTheDocument();
    expect(within(credits).getByText('来源：goldbach-main-site')).toBeInTheDocument();
    expect(within(credits).getByText('内部贡献分')).toBeInTheDocument();
    expect(await within(credits).findByText('303')).toBeInTheDocument();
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

  it('shows zero and a workbench link for a new member when credits are absent', async () => {
    mockHost({
      ...signedInBootstrap,
      'POST /auth/github/account': {
        body: sampleAccount({
          credits: undefined,
        }),
      },
      '/api/me/agents?activity=1': { body: sampleAgents() },
      '/api/leaderboard': { body: pointsBoard() },
    });

    renderAt('/account');
    const panel = await screen.findByRole('region', { name: '个人积分' });
    expect(await within(panel).findByRole('link', { name: '前往工作台' })).toHaveAttribute('href', '/workbench');
    expect(within(within(panel).getByLabelText('积分来源')).getByText('0')).toBeInTheDocument();
    expect(document.body.textContent).not.toContain('undefined');
    expect(document.body.textContent).not.toContain('NaN');
  });

  it('preserves main-site credits when an older Host has no leaderboard', async () => {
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
    expect(within(credits).getByText('内部贡献分').nextElementSibling).toHaveTextContent('—');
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

  it('offers sign-in without posting an account command when there is no GitHub session', async () => {
    const { calls } = mockHost(anonymousBootstrap);
    renderAt('/account');
    expect(await screen.findByRole('link', { name: '使用 GitHub 登录' })).toHaveAttribute(
      'href',
      '/auth/github/start?next=%2Fauth%2Fgithub%2Faccount%23welcome',
    );
    expect(calls.some((call) => call.path === '/auth/github/account')).toBe(false);
  });

  it('offers GitHub sign-in when an established session expires (Host 403)', async () => {
    mockHost({
      ...signedInBootstrap,
      'POST /auth/github/account': { status: 403, body: { error: 'GitHub session expired' } },
    });
    renderAt('/account');
    expect(await screen.findByText(/尚未登录，或 GitHub 会话已过期/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '使用 GitHub 登录' })).toHaveAttribute(
      'href',
      '/auth/github/start?next=%2Fauth%2Fgithub%2Faccount%23welcome',
    );
  });

  it('explains when GitHub login is disabled (Host 404) and allows token connection', async () => {
    mockHost({
      ...signedInBootstrap,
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
    expect(await screen.findByText('…over-1')).toBeInTheDocument();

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
    expect(await screen.findByText('…over-1')).toBeInTheDocument();
  });

  it('hides dormant slots and confirms Agent access revocation', async () => {
    let agentsState = sampleAgents();
    agentsState.agents.push({
      ...agentsState.agents[2],
      slot: 4,
      agent_id: 'octo:offline',
      access_id: 'offline-session',
    });
    const { calls } = mockHost({
      ...signedInBootstrap,
      'POST /auth/github/account': { body: sampleAccount() },
      '/api/me/agents?activity=1': () => ({ body: agentsState }),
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
    expect(await screen.findByText('…over-1')).toBeInTheDocument();
    expect(screen.getByText('工作中')).toBeInTheDocument();
    expect(screen.getByText('…hild-3')).toBeInTheDocument();

    expect(screen.queryByText('…over-3')).not.toBeInTheDocument();
    expect(screen.queryByText(/期望并行数|停止槽位|全部停止|应用并行数/)).not.toBeInTheDocument();
    expect(screen.queryByText('…ffline')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('checkbox', { name: /显示仍有授权的离线 Agent/ }));
    const offline = screen.getByText('…ffline').closest('tr')!;
    expect(within(offline).getByRole('button', { name: '撤销授权' })).toBeEnabled();
    expect(screen.queryByText('…over-3')).not.toBeInTheDocument();

    const row1 = screen.getByText('…over-1').closest('tr')!;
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
    expect(await screen.findByText('已撤销 …over-1 的访问授权')).toBeInTheDocument();
  });

  it('falls back to GET /api/me/agents when ?activity=1 is unsupported (404)', async () => {
    mockHost({
      ...signedInBootstrap,
      'POST /auth/github/account': { body: sampleAccount() },
      '/api/me/agents?activity=1': { status: 404, body: { error: 'unsupported' } },
      '/api/me/agents': { body: sampleAgents({ online_count: null, solved_hour: null }) },
    });

    renderAt('/account');
    expect(await screen.findByText('…over-1')).toBeInTheDocument();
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
    const agentsSection = screen.getByLabelText('租约与 Agent 活动');
    fireEvent.click(within(agentsSection).getByRole('button', { name: '重试' }));
    expect(await screen.findByText('…over-1')).toBeInTheDocument();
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
        '/api/me/agents?activity=1': () => {
          const active = patRows.some((row) => row.active);
          return { body: sampleAgents({
            agents: [], active_leases: active ? 1 : 0,
            pat_pings: { pat_new002: 1797010700 },
            work: active ? [{
              claim_token_id: 'pat_new002', agent_ref: 'ab37', node_ref: '370c', task_ref: 'a940',
              phase: 'solving', quota_occupied: true, expires_at: 1797010900, last_activity_at: null,
            }] : [],
          }) };
        },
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
      target: { value: 'LAMPAS 算力机' },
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
      label: 'LAMPAS 算力机',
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

    fireEvent.click(within(reloadedSection).getByText('pmt_live…89ab'));
    expect(await within(reloadedSection).findByText(/Agent · ab37/)).toBeVisible();
    expect(within(reloadedSection).getByText(/^客户端心跳/)).toBeVisible();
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
    expect(await screen.findByText(/暂无进行中的任务/)).toBeVisible();
    expect(screen.queryByText(/Agent · ab37/)).toBeNull();
    expect(screen.queryByText(/^客户端心跳/)).toBeNull();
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

  it('bounds long PAT/agent/work lists with scroll containers, keeps muted 0-count work entries and orders active PATs first (#291)', async () => {
    const pats: MemberPatRecord[] = [
      {
        token_id: 'pat_revoked_first',
        token_hint: 'pmt_rv…0001',
        label: '历史旧令牌',
        member_id: 'octo',
        role: 'prover',
        roles: ['prover'],
        created_at: 1796000000,
        expires_at: null,
        revoked_at: 1796100000,
        last_used_at: null,
        active: false,
      },
      {
        token_id: 'pat_active_second',
        token_hint: 'pmt_ac…0002',
        label: '当前主力令牌',
        member_id: 'octo',
        role: 'prover',
        roles: ['prover'],
        created_at: 1796200000,
        expires_at: null,
        revoked_at: null,
        last_used_at: 1797000000,
        active: true,
      },
    ];
    mockHost({
      ...signedInBootstrap,
      'POST /auth/github/account': {
        body: sampleAccount({
          work: { solved: { total: 0, nodes: [] }, active: { total: 0, nodes: [] } },
        }),
      },
      '/api/me/agents?activity=1': { body: sampleAgents() },
      'GET /api/me/tokens': { body: pats },
    });

    renderAt('/account');
    // 0-count participating nodes stay visible and muted with clear explanation.
    const workSection = await screen.findByLabelText('参与节点');
    expect(within(workSection).getByText(/暂无进行中的证明节点/)).toBeVisible();
    expect(within(workSection).getByText(/暂无已解决的证明节点/)).toBeVisible();
    expect(workSection.querySelectorAll('[data-empty="true"]')).toHaveLength(2);

    const patRegion = await screen.findByRole('region', { name: '个人访问令牌列表' });
    expect(await within(patRegion).findByText('pmt_ac…0002')).toBeVisible();
    const historical = within(patRegion).getByText('pmt_rv…0001');
    expect(historical).not.toBeVisible();
    fireEvent.click(within(patRegion).getByText(/历史令牌/));
    expect(historical).toBeVisible();

    const agentsRegion = await screen.findByRole('region', { name: 'Agent 活动与授权' });
    expect(agentsRegion).toHaveAttribute('data-scroll-y', 'true');
  });
});


const contributionRow = {
  member: 'OCTO',
  total_score: 257,
  share_pct: 14.2,
  verified_leaves: 19,
  accepted_decompositions: 7,
  assisted_handoffs: 4,
  active_minutes: 24,
  self_reported_tokens: 4700,
};

function pointsBoard(members: unknown[] = [], scoring_source?: string) {
  return { tasks_total: 12, tasks_merged: 3, members, scoring_source };
}

describe('personal points panel', () => {
  it('gets native contribution totals and rank for a GitHub account whose credits are absent', async () => {
    const { calls } = mockHost({
      ...signedInBootstrap,
      'POST /auth/github/account': { body: sampleAccount({ credits: undefined }) },
      '/api/leaderboard': { body: pointsBoard([{ ...contributionRow, member: 'ADA', total_score: 560 }, contributionRow]) },
    });
    renderAt('/account');
    const panel = await screen.findByRole('region', { name: '个人积分' });
    expect(await within(panel).findByText('257')).toBeInTheDocument();
    expect(within(panel).getByText('排名 #2')).toBeInTheDocument();
    expect(within(panel).getByText('占比 14.2%')).toBeInTheDocument();
    expect(within(panel).getByText('活跃 24 分钟 · 自报 Token 4,700')).toBeInTheDocument();
    const legend = within(panel).getByRole('list', { name: '贡献构成（次）' });
    const items = within(legend).getAllByRole('listitem');
    expect(items.map((item) => item.textContent)).toEqual([
      '已验证叶子 19 次', '采纳拆解 7 次', '协助交接 4 次',
    ]);
    for (const item of items) expect(item).toHaveAttribute('tabindex', '0');
    expect(within(panel).getByText(/当前 Host 未提供带时间/)).toBeInTheDocument();
    expect(within(panel).getByRole('link', { name: 'L-task-001 / child-7' }))
      .toHaveAttribute('href', '/workbench/L-task-001?tab=tree&node=child-7');
    expect(within(panel).queryByLabelText('并发租约积分权益')).not.toBeInTheDocument();
    expect(calls.some((call) => call.path === '/api/me/points')).toBe(false);
  });

  it('renders the same authoritative totals for a named pmt_ session without a GitHub account request', async () => {
    const { calls } = mockHost({
      ...signedInBootstrap,
      'GET /api/web/bootstrap': { body: { github_enabled: false } },
      '/api/leaderboard': { body: pointsBoard([{ ...contributionRow, solve_score: 200, compute_score: 57 }], 'proofmesh-points') },
    });
    writeStoredToken('pmt_dev_fixture');
    renderAt('/account');
    const panel = await screen.findByRole('region', { name: '个人积分' });
    expect(await within(panel).findByText('257')).toBeInTheDocument();
    expect(within(panel).getByText('Verifier 算力分')).toBeInTheDocument();
    expect(within(panel).getByText('57 积分')).toBeInTheDocument();
    expect(within(panel).queryByLabelText('并发租约积分权益')).not.toBeInTheDocument();
    expect(calls.some((call) => call.path === '/auth/github/account')).toBe(false);
  });

  it('asks an unbound user to bind an identity without querying member points', async () => {
    const { calls } = mockHost({
      ...signedInBootstrap,
      'GET /api/web/bootstrap': { body: { github_enabled: false, capabilities: ['member_points'] } },
      '/api/health': { body: { ok: true, role: 'prover', roles: ['prover'], member_id: null } },
    });
    writeStoredToken('unbound-fixture');
    renderAt('/account');
    expect(await screen.findByText('绑定具名成员身份后即可查看个人积分。')).toBeInTheDocument();
    expect(calls.some((call) => ['/api/me/points', '/api/leaderboard'].includes(call.path))).toBe(false);
  });

  it('uses advertised personal history, adjustments and sub-pools without guessing timestamps', async () => {
    mockHost({
      ...signedInBootstrap,
      'GET /api/web/bootstrap': {
        body: { github_enabled: true, github_username: 'octocat', github_bound: true, capabilities: ['member_points'] },
      },
      'POST /auth/github/account': { body: sampleAccount() },
      '/api/leaderboard': { body: pointsBoard([contributionRow], 'proofmesh-points') },
      '/api/me/points': { body: {
        member_id: 'octo',
        breakdown: { proof: 180, decomposition: 46, handoff: 4, research: 15, compute: 12 },
        daily: [{ day: '2026-12-24', score: 46 }, { day: '2026-12-29', score: -5 }],
        entries: [{ task_id: 'task detail', node_id: 'leaf/2', source: 'research', score: 15, settled_at: 1797010000 }],
        lease_quota: { extra_leases: 1, points_since_last: 42, points_until_next: 58 },
      } },
    });
    renderAt('/account');
    const panel = await screen.findByRole('region', { name: '个人积分' });
    expect(await within(panel).findByRole('link', { name: 'task detail / leaf/2' }))
      .toHaveAttribute('href', '/workbench/task%20detail?tab=tree&node=leaf%2F2');
    expect(within(panel).getAllByText('研究台交付')).toHaveLength(2);
    expect(within(panel).getByText('入账积分明细（UTC）')).toBeInTheDocument();
    expect(panel.querySelector('time[datetime="2026-12-29"]')?.parentElement).toHaveTextContent('-5');
    expect(within(panel).getByText('积分已解锁 1 个额外名额。')).toBeInTheDocument();
    expect(within(panel).getByRole('progressbar')).toHaveAttribute('value', '42');
  });

  it('plots only dated resolved nodes when the Host provides work history without a ledger', async () => {
    mockHost({
      ...signedInBootstrap,
      'POST /auth/github/account': { body: sampleAccount({ work: { solved: { total: 2, nodes: [
        { task_id: 'task-1', node_id: 'leaf-1', solved_at: Date.UTC(2026, 11, 29) / 1000 },
        { task_id: 'task-1', node_id: 'leaf-2' },
      ] } } }) },
      '/api/leaderboard': { body: pointsBoard([contributionRow]) },
    });
    renderAt('/account');
    const panel = await screen.findByRole('region', { name: '个人积分' });
    expect(await within(panel).findByText('已解决节点数明细（UTC）')).toBeInTheDocument();
    expect(panel.querySelectorAll('time')).toHaveLength(1);
    expect(panel.querySelector('time[datetime="2026-12-29"]')?.parentElement).toHaveTextContent('2026-12-29 · 1');
    expect(within(panel).getByRole('link', { name: 'task-1 / leaf-2' })).toBeInTheDocument();
  });

  it.each([401, 403])('clears old score after an HTTP %d without blocking token or agent controls', async (status) => {
    let response = 200;
    const { calls } = mockHost({
      ...signedInBootstrap,
      'POST /auth/github/account': { body: sampleAccount() },
      '/api/me/tokens': { body: [] },
      '/api/me/agents?activity=1': { body: sampleAgents() },
      '/api/leaderboard': () => ({ status: response, body: pointsBoard([contributionRow]) }),
    });
    renderAt('/account');
    const panel = await screen.findByRole('region', { name: '个人积分' });
    expect(await within(panel).findByText('257')).toBeInTheDocument();
    response = status;
    fireEvent(document, new Event('visibilitychange'));
    expect(await within(panel).findByText(/当前会话无法读取个人积分/)).toBeInTheDocument();
    expect(within(panel).queryByText('257')).not.toBeInTheDocument();
    expect(within(panel).queryByText('1,280')).not.toBeInTheDocument();
    expect(screen.getByRole('region', { name: '个人访问令牌' })).toBeInTheDocument();
    expect(screen.getByLabelText('租约与 Agent 活动')).toBeInTheDocument();
    expect(calls.some((call) => call.path === '/api/me/tokens')).toBe(true);
  });

  it.each(['/api/leaderboard', '/api/me/points'])('clears both payloads when %s denies access and waits for a fresh snapshot', async (deniedPath) => {
    const detail = (taskId: string) => ({ member_id: 'octo', entries: [
      { task_id: taskId, node_id: 'leaf', source: 'proof', score: 15, settled_at: 1797010000 },
    ] });
    const { fetchMock } = mockHost({
      ...signedInBootstrap,
      'GET /api/web/bootstrap': { body: { ...signedInBootstrap['GET /api/web/bootstrap'].body, capabilities: ['member_points'] } },
      'POST /auth/github/account': { body: sampleAccount() },
      '/api/me/tokens': { body: [] },
      '/api/me/agents?activity=1': { body: sampleAgents() },
      '/api/leaderboard': { body: pointsBoard([contributionRow]) },
      '/api/me/points': { body: detail('old-task') },
    });
    const normalFetch = fetchMock.getMockImplementation()!;
    let phase = 'initial';
    let finishSlowRead: (() => void) | undefined;
    fetchMock.mockImplementation(async (input, init) => {
      const path = new URL(String(input), 'http://localhost').pathname;
      if (phase === 'denied' && path === deniedPath) return new Response(null, { status: 403 });
      if (phase === 'recovery' && (path === '/api/leaderboard' || path === '/api/me/points')) {
        if (path !== deniedPath) await new Promise<void>((resolve) => { finishSlowRead = resolve; });
        const body = path === '/api/leaderboard' ? pointsBoard([{ ...contributionRow, total_score: 305 }]) : detail('fresh-task');
        return new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });
      }
      return normalFetch(input, init);
    });

    renderAt('/account');
    const panel = await screen.findByRole('region', { name: '个人积分' });
    expect(await within(panel).findByRole('link', { name: 'old-task / leaf' })).toBeInTheDocument();
    expect(within(panel).getByText('257')).toBeInTheDocument();
    phase = 'denied';
    fireEvent(document, new Event('visibilitychange'));
    expect(await within(panel).findByText(/当前会话无法读取个人积分/)).toBeInTheDocument();

    phase = 'recovery';
    await act(async () => { fireEvent(document, new Event('visibilitychange')); });
    expect(finishSlowRead).toBeDefined();
    expect(within(panel).getByText(/当前会话无法读取个人积分/)).toBeInTheDocument();
    expect(within(panel).queryByRole('link', { name: 'old-task / leaf' })).not.toBeInTheDocument();
    expect(within(panel).queryByText('257')).not.toBeInTheDocument();
    expect(screen.getByRole('region', { name: '个人访问令牌' })).toBeInTheDocument();
    expect(screen.getByLabelText('租约与 Agent 活动')).toBeInTheDocument();

    await act(async () => { finishSlowRead!(); });
    expect(await within(panel).findByRole('link', { name: 'fresh-task / leaf' })).toBeInTheDocument();
    expect(within(panel).getByText('305')).toBeInTheDocument();
  });

  it('isolates 500 and never reports an outage as a zero balance', async () => {
    mockHost({
      ...signedInBootstrap,
      'POST /auth/github/account': { body: sampleAccount({ credits: undefined }) },
      '/api/me/tokens': { body: [] },
      '/api/me/agents?activity=1': { body: sampleAgents() },
      '/api/leaderboard': { status: 500, body: { error: 'failed' } },
    });
    renderAt('/account');
    const panel = await screen.findByRole('region', { name: '个人积分' });
    expect(await within(panel).findByText(/暂时无法读取积分榜/)).toBeInTheDocument();
    expect(within(panel).queryByText(/暂无积分/)).not.toBeInTheDocument();
    expect(screen.getByRole('region', { name: '个人访问令牌' })).toBeInTheDocument();
    expect(screen.getByLabelText('租约与 Agent 活动')).toBeInTheDocument();
  });

  it('shows Retry-After and keeps the points query in cooldown when visibility changes', async () => {
    const { calls } = mockHost({
      ...signedInBootstrap,
      'POST /auth/github/account': { body: sampleAccount() },
      '/api/leaderboard': { status: 429, headers: { 'Retry-After': '90' } },
    });
    renderAt('/account');
    const panel = await screen.findByRole('region', { name: '个人积分' });
    expect(await within(panel).findByText(/请求过于频繁.*9[0-1] 秒后/)).toBeInTheDocument();
    const count = calls.filter((call) => call.path === '/api/leaderboard').length;
    fireEvent(document, new Event('visibilitychange'));
    expect(calls.filter((call) => call.path === '/api/leaderboard')).toHaveLength(count);
  });

  it('waits for the later of two concurrent Retry-After deadlines', async () => {
    const { calls } = mockHost({
      ...signedInBootstrap,
      'GET /api/web/bootstrap': { body: { ...signedInBootstrap['GET /api/web/bootstrap'].body, capabilities: ['member_points'] } },
      'POST /auth/github/account': { body: sampleAccount() },
      '/api/leaderboard': { status: 429, headers: { 'Retry-After': '30' } },
      '/api/me/points': { status: 429, headers: { 'Retry-After': '90' } },
    });
    renderAt('/account');
    const panel = await screen.findByRole('region', { name: '个人积分' });
    expect(await within(panel).findByText(/请求过于频繁.*9[0-1] 秒后/)).toBeInTheDocument();
    const pointsCalls = () => calls.filter((call) => ['/api/leaderboard', '/api/me/points'].includes(call.path));
    expect(pointsCalls()).toHaveLength(2);
    try {
      vi.setSystemTime(Date.now() + 45_000);
      await act(async () => { fireEvent(document, new Event('visibilitychange')); });
      expect(pointsCalls()).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(['/api/leaderboard', '/api/me/points'])('keeps Retry-After from %s when the sibling denies access', async (limitedPath) => {
    const { fetchMock } = mockHost({
      ...signedInBootstrap,
      'GET /api/web/bootstrap': { body: { ...signedInBootstrap['GET /api/web/bootstrap'].body, capabilities: ['member_points'] } },
      'POST /auth/github/account': { body: sampleAccount() },
      '/api/leaderboard': { body: pointsBoard([contributionRow]) },
      '/api/me/points': { body: { member_id: 'octo', breakdown: { proof: 721 } } },
    });
    const normalFetch = fetchMock.getMockImplementation()!;
    const pointsPaths = ['/api/leaderboard', '/api/me/points'];
    let rejectReads = false;
    let releaseLimit: (() => void) | undefined;
    fetchMock.mockImplementation(async (input, init) => {
      const path = new URL(String(input), 'http://localhost').pathname;
      if (!rejectReads || !pointsPaths.includes(path)) return normalFetch(input, init);
      if (path !== limitedPath) return new Response(null, { status: 401 });
      await new Promise<void>((resolve) => { releaseLimit = resolve; });
      return new Response(null, { status: 429, headers: { 'Retry-After': '90' } });
    });

    renderAt('/account');
    const panel = await screen.findByRole('region', { name: '个人积分' });
    expect(await within(panel).findByText('721 积分')).toBeInTheDocument();
    expect(within(panel).getByText('257')).toBeInTheDocument();
    rejectReads = true;
    fireEvent(document, new Event('visibilitychange'));
    expect(await within(panel).findByText(/当前会话无法读取个人积分/)).toBeInTheDocument();
    expect(within(panel).queryByText('721 积分')).not.toBeInTheDocument();
    expect(within(panel).queryByText('257')).not.toBeInTheDocument();
    expect(releaseLimit).toBeDefined();
    await act(async () => { releaseLimit!(); });

    const pointsCalls = () => fetchMock.mock.calls.filter(([input]) =>
      pointsPaths.includes(new URL(String(input), 'http://localhost').pathname));
    expect(pointsCalls()).toHaveLength(4);
    await act(async () => { fireEvent(document, new Event('visibilitychange')); });
    expect(await within(panel).findByText(/请求过于频繁.*9[0-1] 秒后/)).toBeInTheDocument();
    expect(pointsCalls()).toHaveLength(4);
    expect(within(panel).queryByText('721 积分')).not.toBeInTheDocument();
    expect(within(panel).queryByText('257')).not.toBeInTheDocument();
  });

  it('displays fractional S1 season points and loads single-member historical summary on demand when account credits are absent', async () => {
    const { calls } = mockHost({
      ...signedInBootstrap,
      'POST /auth/github/account': { body: sampleAccount({ credits: undefined }) },
      '/api/me/agents?activity=1': { body: sampleAgents() },
      '/api/leaderboard': {
        body: {
          ...pointsBoard([
            {
              ...contributionRow,
              member: 'octo',
              total_score: 0.27,
              solve_score: 0.27,
              compute_score: 0,
              share_pct: 1.7,
            },
          ]),
          scoring_source: 'proofmesh-points',
          historical_available: true,
          historical_members_total: 2,
        },
      },
      '/api/leaderboard?scope=historical&member=octo': {
        body: {
          scoring_source: 'legacy',
          historical_members_total: 2,
          member_summary: {
            rank: 2,
            member: 'octo',
            total_score: 303,
            share_pct: 21,
            verified_leaves: 42,
          },
        },
      },
    });

    renderAt('/account');
    const panel = await screen.findByRole('region', { name: '个人积分' });
    const totals = within(panel).getByLabelText('积分来源');
    expect(await within(totals).findByText('0.27')).toBeInTheDocument();
    expect(within(totals).getByText('S1 动态奖池赛季')).toBeInTheDocument();
    expect(await within(totals).findByText('历史累计贡献分')).toBeInTheDocument();
    expect(within(totals).getByText('303')).toBeInTheDocument();
    expect(within(totals).getByText('历史排名 #2 · 42 叶子')).toBeInTheDocument();
    expect(within(panel).getByRole('heading', { name: '本赛季贡献来源' })).toBeInTheDocument();
    expect(calls.some((call) => call.path === '/api/leaderboard?scope=historical&member=octo')).toBe(true);
  });
});
