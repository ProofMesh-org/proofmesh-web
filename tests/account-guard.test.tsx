import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import App from '../src/App';
import type { AgentsReport, MemberPatRecord } from '../src/api/types';
import { writeStoredToken } from '../src/core/session';
import { mockHost, type Route } from './helpers';

const tokenBootstrap = { github_enabled: false, github_username: null, github_bound: false };
const health = { ok: true, member_id: 'ada', role: 'prover', roles: ['prover'] };
const github = {
  '/api/web/bootstrap': { body: { github_enabled: true, github_username: 'ada-gh', github_bound: true } },
  'POST /auth/github/account': { body: { login: 'ada-gh', member_id: 'ada', roles: ['prover'] } },
};
const pat: MemberPatRecord = {
  token_id: 'pat-a', token_hint: 'pmt_ab…3456', member_id: 'ada', label: '便携电脑',
  role: 'prover', roles: ['prover'], active: true, last_used_at: null, created_at: 1797010000,
  expires_at: null, revoked_at: null,
};

function legacyRef(id: string) {
  return `…${id.slice(-6)}`;
}

function slots(desired = 2): AgentsReport {
  return {
    desired_count: desired, max_instances: 4, active_leases: 1, lease_limit: 3, online_count: 2,
    agents: [1, 2].map((slot) => ({
      slot, agent_id: `ada:prover-${slot}`, access_id: `access-${slot}`, enabled: slot <= desired,
      status: slot === 1 ? 'working' : 'idle', node_id: slot === 1 ? 'task/leaf' : null,
      last_seen_at: 1797010000,
    })),
  };
}

function openAccount(routes: Record<string, Route> = {}, token = 'static-member') {
  if (token) writeStoredToken(token);
  const host = mockHost({
    '/api/web/bootstrap': { body: tokenBootstrap },
    '/api/health': { body: health },
    '/api/site-notices': { body: { notices: [] } },
    '/api/me/agents?activity=1': { body: slots() },
    '/api/me/tokens': { body: [pat] },
    ...routes,
  });
  window.history.pushState({}, '', '/account');
  render(<App />);
  return host.calls;
}

afterEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  vi.unstubAllGlobals();
});

describe('Agent controls', () => {
  it.each(['working', 'idle', 'offline', 'numeric access', 'lost reply'])(
    'confirms a single %s authorization, cancel leaves the Host unchanged and repeated confirmation writes once',
    async (path) => {
      const report = slots();
      const target = report.agents[path === 'idle' ? 1 : 0];
      if (path === 'offline') Object.assign(target, { status: 'offline', node_id: null, solved_hour: 0 });
      if (path === 'numeric access') target.access_id = 120;
      const expected = { agent_id: target.agent_id, access_id: target.access_id };
      const calls = openAccount({
        '/api/me/agents?activity=1': () => ({ body: report }),
        'POST /api/me/agents/revoke': () => {
          Object.assign(target, { status: 'offline', node_id: null, access_id: null });
          return path === 'lost reply' ? { status: 503, body: {} } : { body: report };
        },
      });
      const agentLabel = legacyRef(target.agent_id);
      if (path === 'offline') {
        const filter = await screen.findByRole('checkbox', { name: /显示仍有授权的离线/ });
        expect(screen.queryByText(agentLabel)).toBeNull();
        fireEvent.click(filter);
      }
      const row = (await screen.findByText(agentLabel)).closest('tr')!;
      expect(screen.queryByRole('spinbutton', { name: '并行 Prover 数量' })).toBeNull();
      const submit = () => fireEvent.click(within(row).getByRole('button', { name: '撤销授权' }));
      submit();
      const dialog = await screen.findByRole('dialog');
      expect(dialog).toHaveTextContent(agentLabel);
      if (target.node_id) expect(dialog).toHaveTextContent(legacyRef(target.node_id));
      expect(dialog).not.toHaveTextContent(String(expected.access_id));
      fireEvent.click(within(dialog).getByRole('button', { name: '取消' }));
      expect(calls.filter((item) => item.method === 'POST' && item.path.startsWith('/api/me/agents'))).toHaveLength(0);
      submit();
      const confirm = await screen.findByRole('button', { name: '确认撤销' });
      fireEvent.click(confirm);
      fireEvent.click(confirm);
      await waitFor(() => {
        expect(screen.queryByText(agentLabel)).toBeNull();
        expect(screen.getAllByRole('button', { name: '撤销授权' })).toHaveLength(1);
      });
      expect(calls.filter((item) => item.method === 'POST' && item.path.startsWith('/api/me/agents'))).toEqual([
        { method: 'POST', path: '/api/me/agents/revoke', body: expected },
      ]);
      expect(calls.filter((item) => item.path === '/api/me/agents?activity=1').length).toBeGreaterThan(1);
      if (path === 'lost reply') {
        expect(screen.getByText(/撤销结果待确认/)).toBeVisible();
        expect(screen.queryByText(/已撤销 .* 的访问授权/)).toBeNull();
      }
    },
  );

  it('rejects a stale authorization without posting to a reconnected slot', async () => {
    const report = slots();
    const calls = openAccount({ '/api/me/agents?activity=1': () => ({ body: report }) });
    const row = (await screen.findByText(legacyRef('ada:prover-1'))).closest('tr')!;
    fireEvent.click(within(row).getByRole('button', { name: '撤销授权' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent(legacyRef('task/leaf'));
    expect(dialog).not.toHaveTextContent('access-1');
    report.agents[0].access_id = 'access-new';
    report.agents[1].access_id = null;
    fireEvent.click(screen.getByRole('button', { name: '刷新活动' }));
    await waitFor(() => expect(screen.getAllByRole('button', { name: '撤销授权' })).toHaveLength(1));
    fireEvent.click(within(dialog).getByRole('button', { name: '确认撤销' }));
    expect(await screen.findByText(/该 Agent 的授权或任务已变化/)).toBeInTheDocument();
    expect(calls.some((item) => item.path === '/api/me/agents/revoke')).toBe(false);
  });

  it('hides the old agent report after a resource 403 without signing out the member', async () => {
    let denied = false;
    openAccount({
      '/api/me/agents?activity=1': () => denied ? { status: 403, body: {} } : { body: slots() },
    });
    expect(await screen.findByText(legacyRef('ada:prover-1'))).toBeVisible();
    denied = true;
    fireEvent.click(screen.getByRole('button', { name: '刷新活动' }));
    expect(await screen.findByText(/当前账号角色无权查看租约与 Agent 活动/)).toBeVisible();
    expect(screen.queryByText(legacyRef('ada:prover-1'))).toBeNull();
    expect(screen.getByRole('region', { name: '成员令牌身份' })).toHaveTextContent('ada');
    expect(screen.getByRole('button', { name: '签发个人令牌' })).toBeEnabled();
  });
});

describe('Personal credentials', () => {
  it('keeps list and emergency revocation for PAT login, then rechecks the current identity and leases', async () => {
    let revoked = false;
    const secret = 'pmt_abcd-private-3456';
    const calls = openAccount({
      '/api/web/bootstrap': { body: { github_enabled: true, github_username: 'unbound', github_bound: false } },
      '/api/health': () => revoked ? { status: 401, body: { error: secret } } : { body: health },
      '/api/me/tokens': () => ({ body: [{ ...pat, active: !revoked }] }),
      'POST /api/me/tokens/pat-a/revoke': () => {
        revoked = true;
        return { body: { ...pat, active: false, revoked_at: 1797010600 } };
      },
    }, secret);
    const revoke = await screen.findByRole('button', { name: '吊销' });
    expect(screen.queryByRole('button', { name: '签发个人令牌' })).toBeNull();
    expect(screen.getByText(/当前使用个人访问令牌/)).toBeVisible();
    expect(screen.getByText(/另有 GitHub 会话/)).toBeVisible();
    fireEvent.click(revoke);
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('若本页正使用这枚令牌');
    expect(dialog).toHaveTextContent('未见其他有效的解题令牌');
    expect(dialog).toHaveTextContent('所有 Agent');
    expect(dialog).toHaveTextContent('已进入核验');
    fireEvent.click(within(dialog).getByRole('button', { name: '确认吊销' }));
    expect(await screen.findByRole('heading', { name: '身份鉴权失效' })).toBeVisible();
    expect(document.body.textContent).not.toContain(secret);
    expect(screen.queryByRole('button', { name: '吊销' })).toBeNull();
    const reads = calls.slice(calls.findIndex((item) => item.path.endsWith('/revoke')) + 1);
    expect(reads.map((item) => item.path)).toEqual(expect.arrayContaining([
      '/api/health', '/api/me/tokens', '/api/me/agents?activity=1',
    ]));
    expect(calls.some((item) => item.path.startsWith('/auth/github/'))).toBe(false);
  });

  it('distinguishes a replacement PAT from the current browser session and keeps cancellation read-only', async () => {
    const calls = openAccount({
      ...github,
      '/api/me/tokens': { body: [pat, { ...pat, token_id: 'pat-b', roles: ['planner'], role: 'planner' }] },
    }, '');
    expect(await screen.findByText(/退出此浏览器会结束当前 GitHub 会话/)).toBeVisible();
    fireEvent.click((await screen.findAllByRole('button', { name: '吊销' }))[0]);
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('列表中还有其他有效的解题令牌');
    expect(dialog).not.toHaveTextContent('若本页正使用这枚令牌');
    expect(document.body.textContent).not.toContain('网页登录会话不受影响');
    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }));
    expect(calls.some((item) => item.path.endsWith('/revoke') || item.path.endsWith('/logout'))).toBe(false);
  });

  it('retains permitted static member operations after a mint-only 403', async () => {
    openAccount({ 'POST /api/me/tokens': { status: 403, body: { error: 'mint denied' } } });
    fireEvent.click(await screen.findByRole('button', { name: '签发个人令牌' }));
    expect(await screen.findByText(/Host 拒绝了签发请求/)).toBeVisible();
    expect(screen.queryByRole('button', { name: '签发个人令牌' })).toBeNull();
    expect(screen.getByRole('button', { name: '吊销' })).toBeEnabled();
  });

  it('does not query restricted account surfaces for a named verifier-only identity', async () => {
    const calls = openAccount({
      '/api/health': { body: { ...health, role: 'trusted_verifier', roles: ['trusted_verifier'] } },
    });
    expect(await screen.findByRole('heading', { name: '当前凭据仅限核验' })).toBeVisible();
    expect(screen.getByRole('region', { name: '成员令牌身份' })).toHaveTextContent('ada');
    expect(calls.some((item) => item.path.startsWith('/api/me/'))).toBe(false);
  });

  it.each([401, 403, 503])('recovers after health %i before starting privileged reads', async (status) => {
    let ready = false;
    const calls = openAccount({
      '/api/health': () => ready ? { body: health } : { status, body: { error: 'unavailable' } },
    });
    const retry = await screen.findByRole('button', { name: '重试校验' });
    expect(calls.some((item) => item.path.startsWith('/api/me/'))).toBe(false);
    expect(screen.queryByText('已连接成员令牌')).toBeNull();
    ready = true;
    fireEvent.click(retry);
    expect(await screen.findByText(legacyRef('ada:prover-1'))).toBeVisible();
    expect(await screen.findByRole('button', { name: '签发个人令牌' })).toBeEnabled();
  });

  it('removes the one-time secret and old controls on a role change', async () => {
    const secret = 'pmt_once_for_test_only';
    let roles = ['prover'];
    openAccount({
      ...github,
      '/api/health': () => ({ body: { ...health, role: roles[0], roles } }),
      'POST /auth/github/account': () => ({ body: { login: 'ada-gh', member_id: 'ada', roles } }),
      'POST /api/me/tokens': { status: 201, body: { ...pat, token: secret } },
    }, '');
    fireEvent.click(await screen.findByRole('button', { name: '签发个人令牌' }));
    expect(await screen.findByTestId('created-pat-plaintext')).toHaveTextContent(secret);
    roles = ['verifier'];
    fireEvent.click(within(screen.getByRole('region', { name: 'GitHub 账号' })).getByRole('button', { name: '刷新' }));
    expect(await screen.findByRole('heading', { name: '当前凭据仅限核验' })).toBeVisible();
    expect(document.body.textContent).not.toContain(secret);
    expect(screen.queryByRole('button', { name: '吊销' })).toBeNull();
  });

  it('dismisses a pending revocation when the signed-in member changes', async () => {
    let member = 'ada';
    const calls = openAccount({
      ...github,
      '/api/health': () => ({ body: { ...health, member_id: member } }),
      'POST /auth/github/account': () => ({ body: { login: member, member_id: member, roles: ['prover'] } }),
      '/api/me/tokens': () => ({ body: member === 'ada' ? [pat] : [] }),
    }, '');
    fireEvent.click(await screen.findByRole('button', { name: '吊销' }));
    expect(await screen.findByRole('dialog')).toHaveTextContent('pat-a');
    member = 'beth';
    fireEvent.click(within(screen.getByRole('region', { name: 'GitHub 账号' })).getByRole('button', { name: '刷新' }));
    expect(await screen.findByRole('heading', { name: 'beth' })).toBeVisible();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.body.textContent).not.toContain('pat-a');
    expect(calls.some((item) => item.path.endsWith('/revoke'))).toBe(false);
  });

  it('keeps unbound GitHub logins distinct from pending applications and avoids member operations', async () => {
    const calls = openAccount({
      '/api/web/bootstrap': { body: { github_enabled: true, github_username: 'ada-gh', github_bound: false } },
      'POST /auth/github/account': { body: { login: 'ada-gh', member_id: null, pending: null, roles: [] } },
    }, '');
    expect(await screen.findByText(/GitHub 已登录，尚无成员身份/)).toBeVisible();
    expect(screen.queryByText('待管理员审批')).toBeNull();
    expect(screen.getByRole('button', { name: '检查绑定状态' })).toBeEnabled();
    expect(calls.some((item) => item.path.startsWith('/api/me/'))).toBe(false);
  });
});
