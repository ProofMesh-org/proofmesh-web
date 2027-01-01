import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConfirmProvider, ToastProvider } from '../src/components/ui';
import { SessionProvider } from '../src/core/session';
import { AdminPage } from '../src/pages/AdminPage';
// Load the two lazy chunks before timing assertions about the live page.
import '../src/features/admin/ConfigTab';
import '../src/features/admin/GithubTab';
import { mockHost, type Route } from './helpers';

const settingKey = 'planner_hourly_task_limit_default';
const quotaPath = '/api/admin/members/lin/quota';

function openTab(tab: 'github' | 'config', extra: Record<string, Route> = {}, enabled = true) {
  const member = { member_id: 'lin', github_id: 3, login: 'test-lin', roles: ['planner'], hourly_task_limit: 5, profile_version: 3 };
  const host = mockHost({
    '/api/web/bootstrap': { body: {
      github_enabled: true, github_bound: true, github_username: 'ada', installer_origin: null,
      capabilities: ['admin-control', 'planner_flow', ...(enabled ? ['planner_flow_admin'] : [])],
    } },
    '/api/health': { body: { ok: true, member_id: 'ada', role: 'admin', roles: ['admin'] } },
    '/api/admin/overview': { body: {
      github: { members: [member] },
      config: { controls: [{ key: settingKey, label: 'Planner 默认每小时建题上限', value: 2, version: 7 }] },
    } },
    '/api/site-notices': { body: { notices: [] } },
    '/api/admin/settings': { body: { [settingKey]: { value: 2, startup: 2, overridden: false, version: 7 } } },
    [`POST ${quotaPath}`]: { body: { ok: true } },
    ...extra,
  });

  render(
    <MemoryRouter initialEntries={[`/admin?tab=${tab}`]}>
      <SessionProvider>
        <ToastProvider>
          <ConfirmProvider>
            <AdminPage />
          </ConfirmProvider>
        </ToastProvider>
      </SessionProvider>
    </MemoryRouter>,
  );
  return host.calls;
}

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe('Planner 建题配额', () => {
  it.each([0, 8, null])('sends the exact member override %s and refreshes the team', async (limit) => {
    const calls = openTab('github');
    const edit = await screen.findByRole('button', { name: '调整 lin 的建题配额' });
    expect(edit).toHaveTextContent('5/小时');
    fireEvent.click(edit);
    await screen.findByText(/全局默认每小时 2 题/);
    expect(calls.some((call) => call.path === '/api/admin/settings')).toBe(false);
    const dialog = within(screen.getByRole('dialog'));
    const input = dialog.getByRole('spinbutton', { name: '每小时建题上限' });
    expect(input).toHaveValue(5);
    if (limit === null) {
      fireEvent.click(dialog.getByRole('button', { name: '恢复全局默认' }));
    } else {
      const save = dialog.getByRole('button', { name: '保存配额' });
      for (const value of ['', '-1', '1.5', '1000001']) {
        fireEvent.change(input, { target: { value } });
        expect(save).toBeDisabled();
      }
      fireEvent.change(input, { target: { value: String(limit) } });
      fireEvent.click(save);
    }
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(calls.filter((call) => call.method === 'POST')).toEqual([
      { method: 'POST', path: quotaPath, body: { hourly_task_limit: limit, expected_profile_version: 3 } },
    ]);
    await waitFor(() => expect(calls.filter((call) => call.path === '/api/admin/overview')).toHaveLength(2));
  });

  it('keeps a rejected member quota draft open without reporting success', async () => {
    openTab('github', { [`POST ${quotaPath}`]: { status: 409, body: { error: 'quota conflict' } } });
    fireEvent.click(await screen.findByRole('button', { name: '调整 lin 的建题配额' }));
    const dialog = within(screen.getByRole('dialog'));
    const input = dialog.getByRole('spinbutton');
    fireEvent.change(input, { target: { value: '13' } });
    fireEvent.click(dialog.getByRole('button', { name: '保存配额' }));
    expect(await dialog.findByRole('alert')).toHaveTextContent(/quota conflict/);
    expect(input).toHaveValue(13);
    expect(dialog.getByRole('button', { name: '保存配额' })).toBeDisabled();
    expect(dialog.getByRole('button', { name: '恢复全局默认' })).toBeDisabled();
  });

  it('keeps Planner privileges on a verifier-only edit of a mixed role payload', async () => {
    const member = {
      member_id: 'lin', github_id: 3, login: 'test-lin', roles: ['prover', 'planner'], hourly_task_limit: null,
    };
    const calls = openTab('github', {
      '/api/admin/overview': { body: { github: { members: [member] } } },
      'POST /api/admin/github': (init) => {
        member.roles = JSON.parse(String(init?.body)).roles;
        return { body: { ok: true } };
      },
    });
    fireEvent.click(await screen.findByRole('button', { name: '调整角色' }));
    const dialog = within(screen.getByRole('dialog'));
    expect(dialog.getByRole('combobox', { name: '成员主角色' })).toHaveValue('planner');
    fireEvent.change(dialog.getByRole('combobox', { name: '验证算力角色' }), { target: { value: 'draft_verifier' } });
    fireEvent.click(dialog.getByRole('button', { name: '保存角色' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(calls.find((call) => call.path === '/api/admin/github')?.body).toEqual({
      action: 'roles', github_id: 3, expected_roles: ['prover', 'planner'], roles: ['planner', 'draft_verifier'],
    });
  });

  it('prevents overwriting a newer quota observed during editing', async () => {
    const member = { member_id: 'lin', github_id: 3, login: 'test-lin', roles: ['planner'], hourly_task_limit: 3 };
    const calls = openTab('github', {
      '/api/admin/overview': { body: { github: { members: [member] } } },
    });
    fireEvent.click(await screen.findByRole('button', { name: '调整 lin 的建题配额' }));
    const dialog = within(screen.getByRole('dialog'));
    fireEvent.change(dialog.getByRole('spinbutton'), { target: { value: '7' } });
    member.hourly_task_limit = 10;
    fireEvent(document, new Event('visibilitychange'));
    expect(await dialog.findByRole('alert')).toHaveTextContent('配额已更新');
    expect(dialog.getByRole('button', { name: '保存配额' })).toBeDisabled();
    expect(dialog.getByRole('button', { name: '恢复全局默认' })).toBeDisabled();
    expect(calls.some((call) => call.path === quotaPath)).toBe(false);
  });

  it('updates the versioned default without turning a blank field into a ban', async () => {
    const calls = openTab('config', {
      'POST /api/admin/settings': { body: { value: 0, version: 8 } },
    });
    await screen.findByRole('button', { name: '保存设置' });
    const input = screen.getByRole('spinbutton', { name: 'Planner 默认每小时建题上限' });
    expect(input).toHaveValue(2);
    const form = input.closest('form')!;
    for (const value of ['', '-1', '0.5', '1000001']) {
      fireEvent.change(input, { target: { value } });
      fireEvent.submit(form);
    }
    expect(calls.filter((call) => call.method === 'POST')).toHaveLength(0);
    fireEvent.change(input, { target: { value: '0' } });
    fireEvent.click(within(form).getByRole('button', { name: '保存设置' }));
    expect(calls.filter((call) => call.method === 'POST')).toHaveLength(0);
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: '确认保存设置' }));
    await waitFor(() => expect(calls.filter((call) => call.method === 'POST')).toEqual([
      { method: 'POST', path: '/api/admin/settings', body: { key: settingKey, expected: 7, value: 0 } },
    ]));
  });

  it('hides the quota action when the Host only advertises member self-service', async () => {
    const calls = openTab('github', {}, false);
    await screen.findByText('@test-lin');
    expect(screen.queryByRole('button', { name: /建题配额/ })).not.toBeInTheDocument();
    expect(calls.some((call) => call.path === quotaPath || call.path === '/api/admin/settings')).toBe(false);
  });
});
