import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import App from '../src/App';
import { hasUnsavedDrafts } from '../src/core/chunkRecovery';
import { writeStoredToken } from '../src/core/session';
import { mockHost, type Route } from './helpers';

const member = { roles: ['prover'], member_id: 'alice', role: 'prover' };
const session = {
  github_enabled: true, github_username: 'alice', github_bound: true, planner_flow: true,
  capabilities: ['planner'], installer_origin: 'https://host.example', installer_channel: 'stable',
};
const profile = {
  ...member, audit_status: 'none', is_planner: false, hourly_task_limit: 2, hourly_task_limit_overridden: false,
  used_in_last_hour: 0, remaining_this_hour: 2, next_reset_in_secs: 0, cooldown_until: null,
};
const active = { ...profile, roles: ['planner', 'prover'], is_planner: true, audit_status: 'provisional' };
const firstPage = '/api/me/feedback?limit=10&offset=0';
const secondPage = '/api/me/feedback?limit=10&offset=10';
const historyTickets = Array.from({ length: 11 }, (_, i) => ({
  ticket_id: String(i), category: 'general', title: `反馈记录 ${i}`, body: '问题说明',
  status: 'pending', created_at: 1797900000 - i,
}));

function open(path: string, routes: Record<string, Route> = {}) {
  history.replaceState({}, '', path);
  const host = mockHost({
    '/api/web/bootstrap': { body: session },
    '/api/health': { body: member },
    '/api/site-notices': { body: { notices: [] } },
    'POST /auth/github/account': { body: { ...member, login: 'alice' } },
    '/api/me/tokens': { body: [] },
    '/api/me/planner/status': { body: profile },
    'POST /api/me/planner/apply': { body: active },
    [firstPage]: { body: { tickets: [] } },
    ...routes,
  });
  render(<App />);
  return host.calls;
}

afterEach(() => {
  localStorage.clear();
  vi.unstubAllGlobals();
});

describe('Planner member flow', () => {
  it.each(['/account', '/join'])('opens Planner once and shows the distinct installer on %s', async (path) => {
    const calls = open(path);
    const panel = within(await screen.findByRole('region', { name: 'Planner 出题权限' }));
    const button = await panel.findByRole('button', { name: /一键开通 Planner/ });
    expect(panel.getByText(/默认每小时最多创建 2 题/)).toBeInTheDocument();
    fireEvent.click(button);
    expect(await panel.findByText('待后审')).toBeInTheDocument();
    expect(panel.getByText(/已用 0 \/ 2/)).toBeInTheDocument();
    expect(panel.getByText('proofmesh-planner')).toBeInTheDocument();
    expect(panel.getByRole('button', { name: /复制.*Planner 安装命令/ })).toBeInTheDocument();
    expect(calls.filter((c) => c.path === '/api/me/planner/apply')).toEqual([
      { method: 'POST', path: '/api/me/planner/apply', body: {} },
    ]);
  });

  it('keeps personal feedback available to a named verifier without offering role changes', async () => {
    writeStoredToken('test-member');
    const calls = open('/account?tab=feedback', {
      '/api/web/bootstrap': { body: { github_enabled: false, capabilities: ['planner_flow'] } },
      '/api/health': { body: { member_id: 'alice', role: 'draft_verifier', roles: ['draft_verifier'] } },
    });
    await screen.findByText(/纯验证身份无法申请/);
    expect(screen.queryByRole('button', { name: /一键开通/ })).not.toBeInTheDocument();
    expect(await screen.findByRole('region', { name: '我的反馈' })).toBeInTheDocument();
    expect(calls.some((c) => c.path === '/api/me/planner/apply')).toBe(false);
  });

  it('offers an appeal and prevents reapplication during cooldown', async () => {
    open('/join', {
      '/api/me/planner/status': { body: { ...profile, audit_status: 'revoked', cooldown_until: Date.now() / 1000 + 5000 } },
    });
    const appeal = await screen.findByRole('link', { name: '前往反馈申诉' });
    expect(screen.getByText(/冷却剩余/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /一键开通/ })).not.toBeInTheDocument();
    fireEvent.click(appeal);
    expect(await screen.findByRole('combobox', { name: '反馈类型' })).toHaveValue('planner_appeal');
  });

  it('uses the current clock on the first cooldown frame after an idle refresh', async () => {
    const now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
    try {
      let deadline: number | null = null;
      open('/join', {
        '/api/me/planner/status': () => ({ body: { ...profile, cooldown_until: deadline } }),
      });
      await screen.findByRole('button', { name: /一键开通 Planner/ });
      clock.mockReturnValue(now + 300_000);
      deadline = Date.now() / 1000 + 30;
      fireEvent.click(screen.getByRole('button', { name: '刷新配额' }));
      expect(await screen.findByText(/冷却剩余/)).toHaveTextContent('冷却剩余 30 秒');
    } finally {
      clock.mockRestore();
    }
  });

  it('only guards a quota-only draft while the request field is visible', async () => {
    open('/account?tab=feedback&category=quota_increase');
    const panel = within(await screen.findByRole('region', { name: '我的反馈' }));
    const category = panel.getByRole('combobox');
    fireEvent.change(panel.getByRole('spinbutton'), { target: { value: '4' } });
    expect(hasUnsavedDrafts()).toBe(true);
    fireEvent.change(category, { target: { value: 'general' } });
    expect(hasUnsavedDrafts()).toBe(false);
    fireEvent.change(category, { target: { value: 'quota_increase' } });
    expect(panel.getByRole('spinbutton')).toHaveValue(4);
    expect(hasUnsavedDrafts()).toBe(true);
  });

  it('rejects invalid requested quotas even on direct form submission and keeps the draft', async () => {
    const calls = open('/account?tab=feedback&category=quota_increase');
    const panel = within(await screen.findByRole('region', { name: '我的反馈' }));
    const amount = panel.getByRole('spinbutton');
    fireEvent.change(panel.getByLabelText('标题'), { target: { value: '提额' } });
    fireEvent.change(panel.getByLabelText('详细说明'), { target: { value: '请核实' } });
    for (const value of ['0', '1.5', '1000001', '1e2']) {
      fireEvent.change(amount, { target: { value } });
      fireEvent.submit(amount.closest('form')!);
      expect(calls.some((c) => c.method === 'POST' && c.path === '/api/me/feedback')).toBe(false);
      expect(panel.getByRole('alert')).toHaveTextContent(/整数/);
    }
    expect(hasUnsavedDrafts()).toBe(true);
  });

  it('keeps drafts across pages and displays new feedback on the first page after submitting', async () => {
    let tickets = historyTickets;
    const read = (offset: number) => () => ({
      body: { tickets: tickets.slice(offset, offset + 10), total: tickets.length, limit: 10, offset },
    });
    const calls = open('/account?tab=feedback', {
      [firstPage]: read(0),
      [secondPage]: read(10),
      'POST /api/me/feedback': () => {
        tickets = [{ ...tickets[0], title: '新工单', ticket_id: 'new' }, ...tickets];
        return { body: {} };
      },
    });
    const panel = within(await screen.findByRole('region', { name: '我的反馈' }));
    await panel.findByText('反馈记录 0');
    expect(panel.queryByText('反馈记录 10')).not.toBeInTheDocument();
    fireEvent.change(panel.getByLabelText('标题'), { target: { value: '新工单' } });
    fireEvent.click(panel.getByRole('button', { name: '下一页' }));
    await panel.findByText('反馈记录 10');
    expect(panel.queryByText('反馈记录 0')).not.toBeInTheDocument();
    expect(panel.getByLabelText('标题')).toHaveValue('新工单');
    expect(hasUnsavedDrafts()).toBe(true);
    fireEvent.change(panel.getByLabelText('详细说明'), { target: { value: '问题说明' } });
    fireEvent.click(panel.getByRole('button', { name: '提交反馈' }));
    await panel.findByText('新工单');
    expect(panel.getByRole('button', { name: '上一页' })).toBeDisabled();
    expect(hasUnsavedDrafts()).toBe(false);
    expect(calls.filter((c) => c.path.startsWith('/api/me/feedback')).map((c) => c.path))
      .toEqual([firstPage, secondPage, '/api/me/feedback', firstPage]);
  });

  it('can return to the first feedback page when the next page fails', async () => {
    open('/account?tab=feedback', {
      [firstPage]: { body: { tickets: historyTickets.slice(0, 10), total: 11, limit: 10, offset: 0 } },
      [secondPage]: { status: 503, body: { error: '请稍后重试' } },
    });
    const panel = within(await screen.findByRole('region', { name: '我的反馈' }));
    fireEvent.click(await panel.findByRole('button', { name: '下一页' }));
    await panel.findByRole('alert');
    expect(panel.queryByText('反馈记录 0')).not.toBeInTheDocument();
    fireEvent.click(panel.getByRole('button', { name: '返回反馈首页' }));
    await panel.findByText('反馈记录 0');
    expect(panel.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('shows the full ticket list from a legacy Host without advertising extra pages', async () => {
    open('/account?tab=feedback', { [firstPage]: { body: { tickets: historyTickets } } });
    const panel = within(await screen.findByRole('region', { name: '我的反馈' }));
    await panel.findByText('反馈记录 10');
    expect(panel.getByText('反馈记录 0')).toBeInTheDocument();
    expect(panel.queryByRole('navigation', { name: '分页' })).not.toBeInTheDocument();
  });

  it('submits a quota ticket and shows the actual operator reply and grant', async () => {
    let submitted = false;
    const ticket = {
      ticket_id: 'ticket-a', category: 'quota_increase', title: '周会课题', body: '请允许新增课题',
      status: 'approved', admin_reply: '已核实需求', granted_hourly_limit: 3, created_at: 1797900000,
    };
    const calls = open('/account', {
      '/api/me/planner/status': { body: active },
      [firstPage]: () => ({ body: { tickets: submitted ? [ticket] : [] } }),
      'POST /api/me/feedback': () => { submitted = true; return { body: {} }; },
    });
    fireEvent.click(await screen.findByRole('link', { name: '申请提额' }));
    const panel = within(await screen.findByRole('region', { name: '我的反馈' }));
    expect(hasUnsavedDrafts()).toBe(false);
    fireEvent.change(panel.getByRole('spinbutton'), { target: { value: '4' } });
    expect(hasUnsavedDrafts()).toBe(true);
    fireEvent.change(panel.getByLabelText('标题'), { target: { value: ' 周会课题 ' } });
    fireEvent.change(panel.getByLabelText('详细说明'), { target: { value: '请允许新增课题' } });
    fireEvent.click(panel.getByRole('button', { name: '提交反馈' }));
    expect(await panel.findByText('已通过')).toBeInTheDocument();
    expect(hasUnsavedDrafts()).toBe(false);
    expect(panel.getByText(/已核实需求/)).toBeInTheDocument();
    expect(panel.getByText('已批复每小时 3 题')).toBeInTheDocument();
    expect(calls.find((c) => c.method === 'POST' && c.path === '/api/me/feedback')?.body).toEqual({
      category: 'quota_increase', title: ticket.title, body: ticket.body, requested_hourly_limit: 4,
    });
  });

  it('accepts feedback from a token-bound non-planner with only the capability token', async () => {
    writeStoredToken('test-member');
    const calls = open('/account?tab=feedback&category=constructor', {
      '/api/web/bootstrap': { body: { github_enabled: false, capabilities: ['planner_flow'] } },
      'POST /api/me/feedback': { status: 429, body: { error: '请稍后再试' } },
    });
    const panel = within(await screen.findByRole('region', { name: '我的反馈' }));
    expect(panel.getByRole('combobox')).toHaveValue('general');
    fireEvent.change(panel.getByLabelText('标题'), { target: { value: '求助' } });
    fireEvent.change(panel.getByLabelText('详细说明'), { target: { value: '其他问题' } });
    fireEvent.click(panel.getByRole('button', { name: '提交反馈' }));
    await panel.findByRole('alert');
    expect(panel.getByLabelText('详细说明')).toHaveValue('其他问题');
    expect(hasUnsavedDrafts()).toBe(true);
    expect(calls.filter((c) => c.method === 'POST' && c.path === '/api/me/feedback')).toHaveLength(1);
  });

  it('does not put one member’s privileges or feedback on a different account', async () => {
    const calls = open('/account?tab=feedback', {
      'POST /auth/github/account': { body: { ...member, login: 'bob', member_id: 'bob' } },
    });
    await screen.findByText(/账号资料与当前身份不一致/);
    expect(screen.queryByRole('heading', { name: 'bob' })).toBeNull();
    expect(calls.some((c) => c.path.includes('/planner/') || c.path.includes('/feedback'))).toBe(false);
  });

  it('never probes unsupported paths on a pre-flow Host', async () => {
    const calls = open('/account?tab=feedback', {
      '/api/web/bootstrap': { body: { ...session, planner_flow: undefined } },
    });
    await screen.findByRole('region', { name: 'GitHub 账号' });
    expect(screen.queryByText('Planner 出题权限')).not.toBeInTheDocument();
    expect(calls.some((c) => c.path.includes('/planner/') || c.path.includes('/feedback'))).toBe(false);
  });
});
