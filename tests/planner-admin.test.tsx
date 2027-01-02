import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConfirmProvider, ToastProvider } from '../src/components/ui';
import { hasUnsavedDrafts } from '../src/core/chunkRecovery';
import { SessionProvider } from '../src/core/session';
import { AdminPage } from '../src/pages/AdminPage';
import { mockHost, type Route } from './helpers';

const list = '/api/admin/feedback?limit=10&offset=0&planner_limit=10&planner_offset=0';
const resolve = '/api/admin/feedback/test%20id/resolve';
const audit = '/api/admin/planner/audit';
const ticket = {
  ticket_id: 'test id', profile_version: 0, member_id: 'alice', category: 'quota_increase', status: 'pending',
  title: '研究题批量建题', body: '计划增加例题', requested_hourly_limit: 7, created_at: 1798531000,
};
const planner = {
  member_id: 'alice', profile_version: 4, github_login: 'example', audit_status: 'provisional', applied_at: 1798532000,
  hourly_task_limit: 2, hourly_task_limit_overridden: false,
};
const page = { tickets: [ticket], total: 1, provisional_planners: [planner], planner_total: 1 };

function mount(extra: Record<string, Route> = {}, caps = ['admin-control', 'planner_flow_admin']) {
  const { calls } = mockHost({
    '/api/web/bootstrap': { body: {
      github_enabled: true, github_bound: true, github_username: 'admin', installer_origin: null,
      capabilities: caps,
    } },
    '/api/health': { body: { ok: true, role: 'admin', roles: ['admin'], member_id: 'owner' } },
    '/api/admin/overview': { body: {} },
    [list]: { body: page },
    ...extra,
  });
  render(
    <MemoryRouter initialEntries={['/admin?tab=feedback']}>
      <SessionProvider>
        <ToastProvider><ConfirmProvider><AdminPage /></ConfirmProvider></ToastProvider>
      </SessionProvider>
    </MemoryRouter>,
  );
  return calls;
}

afterEach(() => { vi.unstubAllGlobals(); });

describe('Planner administration', () => {
  it('does not request the admin queue for a non-admin on an upgraded host', async () => {
    const calls = mount({ '/api/health': { body: {
      ok: true, role: 'planner', roles: ['planner'], member_id: 'alice',
    } } });
    expect(await screen.findByText(/当前账号没有管理员权限/)).toBeInTheDocument();
    expect(calls.some((call) => call.path.startsWith('/api/admin/'))).toBe(false);
  });

  it('does not fetch or render the queue on a legacy host even with the planner capability', async () => {
    const calls = mount({}, ['admin-control', 'planner', 'planner_flow']);
    expect(await screen.findByText(/未启用反馈与审核/)).toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: '反馈与审核' })).not.toBeInTheDocument();
    expect(calls.some((call) => call.path.includes('feedback'))).toBe(false);
  });

  it('applies the grant and reply in one write then displays the refreshed decision', async () => {
    let handled = false;
    const calls = mount({
      [list]: () => ({ body: handled ? { ...page, tickets: [{
        ...ticket, status: 'approved', granted_hourly_limit: 6, admin_reply: '已核准',
      }] } : page }),
      [`POST ${resolve}`]: () => { handled = true; return { body: {} }; },
    });
    fireEvent.click(await screen.findByText(ticket.title));
    expect(hasUnsavedDrafts()).toBe(false);
    fireEvent.change(screen.getByLabelText('回复成员'), { target: { value: ' 已核准 ' } });
    expect(hasUnsavedDrafts()).toBe(true);
    fireEvent.change(screen.getByLabelText('处理结果'), { target: { value: 'approved' } });
    fireEvent.change(screen.getByLabelText(/批复每小时上限/), { target: { value: '6' } });
    fireEvent.click(screen.getByRole('button', { name: '通过并更新配额' }));
    expect(await screen.findByText('已批上限为每小时 6 题')).toBeInTheDocument();
    expect(screen.queryByLabelText('回复成员')).not.toBeInTheDocument();
    expect(hasUnsavedDrafts()).toBe(false);
    await waitFor(() => expect(calls.filter((call) => call.path === '/api/admin/overview')).toHaveLength(2));
    expect(calls.filter((call) => call.method === 'POST')).toEqual([{
      method: 'POST', path: resolve, body: { admin_reply: '已核准', status: 'approved', grant_hourly_limit: 6, expected_profile_version: 0 },
    }]);
  });

  it('only guards a grant-only draft while the grant field is visible', async () => {
    mount();
    fireEvent.click(await screen.findByText(ticket.title));
    const status = screen.getByLabelText('处理结果');
    fireEvent.change(status, { target: { value: 'approved' } });
    fireEvent.change(screen.getByLabelText(/批复每小时上限/), { target: { value: '0' } });
    expect(hasUnsavedDrafts()).toBe(true);
    fireEvent.change(status, { target: { value: 'rejected' } });
    expect(hasUnsavedDrafts()).toBe(false);
    fireEvent.change(status, { target: { value: 'approved' } });
    expect(screen.getByLabelText(/批复每小时上限/)).toHaveValue(0);
    expect(hasUnsavedDrafts()).toBe(true);
  });

  it('blocks invalid grants even on direct submission but accepts an explicit zero', async () => {
    const calls = mount({ [`POST ${resolve}`]: { body: {} } });
    fireEvent.click(await screen.findByText(ticket.title));
    fireEvent.change(screen.getByLabelText('回复成员'), { target: { value: '暂停建题' } });
    fireEvent.change(screen.getByLabelText('处理结果'), { target: { value: 'approved' } });
    const amount = screen.getByLabelText(/批复每小时上限/);
    for (const value of ['-1', '1.5', '1000001', '1e2']) {
      fireEvent.change(amount, { target: { value } });
      fireEvent.submit(amount.closest('form')!);
      expect(calls.some((call) => call.path === resolve)).toBe(false);
      expect(screen.getByRole('alert')).toHaveTextContent(/整数/);
    }
    fireEvent.change(amount, { target: { value: '0' } });
    fireEvent.click(screen.getByRole('button', { name: '通过并更新配额' }));
    await screen.findByText('工单已处理');
    expect(calls.find((call) => call.path === resolve)?.body).toMatchObject({ grant_hourly_limit: 0 });
  });

  it('does not send a hidden grant after a change to rejected, retaining the reply on failure', async () => {
    const calls = mount({
      [`POST ${resolve}`]: { status: 409, body: { error: '状态已更新' } },
    });
    fireEvent.click(await screen.findByText(ticket.title));
    fireEvent.change(screen.getByLabelText('回复成员'), { target: { value: '请补全材料' } });
    fireEvent.change(screen.getByLabelText('处理结果'), { target: { value: 'approved' } });
    fireEvent.change(screen.getByLabelText(/批复每小时上限/), { target: { value: '7' } });
    fireEvent.change(screen.getByLabelText('处理结果'), { target: { value: 'rejected' } });
    fireEvent.click(screen.getByRole('button', { name: '提交处理结果' }));
    expect(await screen.findByText(/状态已更新/)).toBeInTheDocument();
    expect(screen.getByLabelText('回复成员')).toHaveValue('请补全材料');
    expect(calls.find((call) => call.path === resolve)?.body).toEqual({
      admin_reply: '请补全材料', status: 'rejected',
    });
    await waitFor(() => expect(calls.filter((call) => call.path === list)).toHaveLength(2));
  });

  it('approves provisional members with one action', async () => {
    const calls = mount({ [`POST ${audit}`]: { body: {} } });
    fireEvent.click(await screen.findByRole('button', { name: '审核通过（转正）' }));
    expect(await screen.findByText('Planner 已转正')).toBeInTheDocument();
    expect(calls.find((call) => call.path === audit)?.body).toEqual({ member_id: 'alice', action: 'approve', expected_profile_version: 4 });
  });

  it('drops the old reviewer draft after a conflict and never retries the decision automatically', async () => {
    let version = 4;
    const calls = mount({
      [list]: () => ({ body: { ...page, provisional_planners: [{ ...planner, profile_version: version }] } }),
      [`POST ${audit}`]: () => {
        version = 6;
        return { status: 409, body: { error: 'profile changed' } };
      },
    });
    const article = within(await screen.findByRole('article', { name: 'alice' }));
    fireEvent.click(article.getByText('驳回并回收权限'));
    fireEvent.change(article.getByLabelText(/审核说明/), { target: { value: '旧申请的意见' } });
    expect(hasUnsavedDrafts()).toBe(true);
    fireEvent.click(article.getByRole('button', { name: '确认回收权限' }));
    await screen.findByText(/记录已变更/);
    await waitFor(() => expect(screen.getByLabelText(/审核说明/)).toHaveValue(''));
    expect(hasUnsavedDrafts()).toBe(false);
    expect(calls.filter((call) => call.method === 'POST')).toHaveLength(1);
    expect(calls.find((call) => call.path === audit)?.body).toMatchObject({ expected_profile_version: 4 });
  });

  it('shows each available risk signal without treating a missing source as zero', async () => {
    mount({ [list]: { body: {
      ...page,
      provisional_planners: [
        { ...planner, low_quality_split_count: 0, low_quality_split_penalty: null, reflector_rejection_count: 2 },
        { ...planner, member_id: 'bob', low_quality_split_count: null, low_quality_split_penalty: 5, reflector_rejection_count: null },
      ],
      planner_total: 2,
    } } });
    const first = within(await screen.findByRole('article', { name: 'alice' }));
    expect(first.getByText('低质量拆分举报记录 0 次')).toBeInTheDocument();
    expect(first.getByText('语义探针拒绝 2 次')).toBeInTheDocument();
    expect(first.queryByText(/拆题惩罚参数/)).not.toBeInTheDocument();
    const next = within(screen.getByRole('article', { name: 'bob' }));
    expect(next.getByText('拆题惩罚参数 5（用于计算返分）')).toBeInTheDocument();
    expect(next.queryByText(/举报记录|语义探针/)).not.toBeInTheDocument();
  });

  it('requires an explicit revocation step and permits a custom cooldown', async () => {
    const calls = mount({ [`POST ${audit}`]: { body: {} } });
    const article = within(await screen.findByRole('article', { name: 'alice' }));
    fireEvent.click(article.getByText('驳回并回收权限'));
    expect(calls.some((call) => call.method === 'POST')).toBe(false);
    fireEvent.change(article.getByLabelText(/冷却时长/), { target: { value: '36' } });
    fireEvent.change(article.getByLabelText(/审核说明/), { target: { value: '重复出题' } });
    fireEvent.click(article.getByRole('button', { name: '确认回收权限' }));
    expect(await screen.findByText('Planner 权限已回收')).toBeInTheDocument();
    expect(calls.find((call) => call.path === audit)?.body).toEqual({
      action: 'revoke', member_id: 'alice', expected_profile_version: 4, review_note: '重复出题', cooldown_hours: 36,
    });
  });

  it('keeps an open ticket and its draft when paging the Planner queue', async () => {
    mount({
      [list]: { body: { ...page, planner_total: 11 } },
      [list.replace('planner_offset=0', 'planner_offset=10')]: { body: {
        ...page, planner_total: 11, provisional_planners: [{ ...planner, member_id: 'bob' }],
      } },
    });
    fireEvent.click((await screen.findByText(ticket.title)).closest('summary')!);
    fireEvent.change(screen.getByLabelText('回复成员'), { target: { value: '待核对' } });
    fireEvent.change(screen.getByLabelText('处理结果'), { target: { value: 'approved' } });
    fireEvent.change(screen.getByLabelText(/批复每小时上限/), { target: { value: '0' } });
    fireEvent.click(screen.getByRole('button', { name: '下一页' }));
    await screen.findByRole('article', { name: 'bob' });
    expect(screen.getByLabelText('回复成员')).toHaveValue('待核对');
    expect(screen.getByLabelText(/批复每小时上限/)).toHaveValue(0);
    expect(screen.getByLabelText('回复成员').closest('details')).toHaveAttribute('open');
    expect(hasUnsavedDrafts()).toBe(true);
  });

  it('keeps the Planner review draft when paging tickets', async () => {
    mount({
      [list]: { body: { ...page, total: 11 } },
      [list.replace('&offset=0', '&offset=10')]: { body: {
        ...page, total: 11, tickets: [{ ...ticket, ticket_id: 'second', title: '第二页' }],
      } },
    });
    fireEvent.click(await screen.findByText('驳回并回收权限'));
    fireEvent.change(screen.getByLabelText(/审核说明/), { target: { value: '核查记录' } });
    fireEvent.change(screen.getByLabelText(/冷却时长/), { target: { value: '24' } });
    fireEvent.click(screen.getByRole('button', { name: '下一页' }));
    await screen.findByText('第二页');
    expect(screen.getByLabelText(/审核说明/)).toHaveValue('核查记录');
    expect(screen.getByLabelText(/冷却时长/)).toHaveValue(24);
    expect(hasUnsavedDrafts()).toBe(true);
  });

  it('locks retained editors on a page error and resets them when the version changes', async () => {
    let retry = false;
    const calls = mount({
      [list]: { body: { ...page, total: 11 } },
      [list.replace('&offset=0', '&offset=10')]: () => retry
        ? { body: { ...page, total: 11, provisional_planners: [{ ...planner, profile_version: 5 }] } }
        : { status: 503, body: { error: 'try later' } },
    });
    fireEvent.click(await screen.findByText('驳回并回收权限'));
    fireEvent.change(screen.getByLabelText(/审核说明/), { target: { value: '旧版本' } });
    fireEvent.click(screen.getByRole('button', { name: '下一页' }));
    await screen.findByText(/读取失败，暂停审核/);
    const note = screen.getByLabelText(/审核说明/);
    expect(note).toHaveValue('旧版本');
    expect(note).toBeDisabled();
    fireEvent.submit(note.closest('form')!);
    expect(calls.some((call) => call.method === 'POST')).toBe(false);
    retry = true;
    fireEvent.click(screen.getByRole('button', { name: '刷新列表' }));
    await waitFor(() => expect(screen.getByLabelText(/审核说明/)).toHaveValue(''));
    expect(hasUnsavedDrafts()).toBe(false);
  });

  it('clears the retained ticket and its draft if paging is denied', async () => {
    mount({
      [list]: { body: { ...page, planner_total: 11 } },
      [list.replace('planner_offset=0', 'planner_offset=10')]: { status: 403, body: { error: 'denied' } },
    });
    fireEvent.click((await screen.findByText(ticket.title)).closest('summary')!);
    fireEvent.change(screen.getByLabelText('回复成员'), { target: { value: '草稿' } });
    expect(hasUnsavedDrafts()).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: '下一页' }));
    await waitFor(() => expect(screen.queryByText(ticket.title)).not.toBeInTheDocument());
    expect(hasUnsavedDrafts()).toBe(false);
  });

  it('uses server filtering and pages tickets independently of the review queue', async () => {
    const path = '/api/admin/feedback?status=pending&category=quota_increase&member_id=alice&q=A%26B&limit=10&offset=0&planner_limit=10&planner_offset=0';
    const calls = mount({
      [path]: { body: { ...page, total: 11 } },
      [path.replace('&offset=0', '&offset=10')]: {
        body: { ...page, total: 11, tickets: [{ ...ticket, title: '下一张工单' }] },
      },
    });
    await screen.findByText(ticket.title);
    fireEvent.change(screen.getByLabelText('工单状态'), { target: { value: 'pending' } });
    fireEvent.change(screen.getByLabelText('工单类型'), { target: { value: 'quota_increase' } });
    fireEvent.change(screen.getByLabelText('成员 ID'), { target: { value: 'alice' } });
    fireEvent.change(screen.getByLabelText('搜索标题或正文'), { target: { value: 'A&B' } });
    fireEvent.click(screen.getByRole('button', { name: '筛选' }));
    fireEvent.click(await screen.findByRole('button', { name: '下一页' }));
    expect(await screen.findByText('下一张工单')).toBeInTheDocument();
    expect(calls.some((call) => call.path === path)).toBe(true);
  });
});
