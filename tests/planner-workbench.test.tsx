import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { POLL_INTERVAL_MS } from '../src/api/config';
import { ConfirmProvider, ToastProvider } from '../src/components/ui';
import { hasUnsavedDrafts } from '../src/core/chunkRecovery';
import { SessionProvider, useSession, writeStoredToken } from '../src/core/session';
import { WorkbenchPage } from '../src/pages/WorkbenchPage';
import { mockHost, type Reply, type Route } from './helpers';

const quota = { hourly_task_limit: 3, used_in_last_hour: 1, remaining_this_hour: 2 };
const task = {
  task_id: 'demo-013', module_name: 'Example.Demo', status: 'ACTIVE', owner_planner: 'ada',
  priority: 10, nodes: [], frozen_statement: 'theorem demo : True',
};

async function openCreate({
  result = { body: task }, status = { body: quota }, legacy = false, role = 'planner',
  health = { ok: true, role, roles: [role], member_id: 'ada' },
}: { result?: Reply; status?: Route; legacy?: boolean; role?: string; health?: Record<string, unknown> } = {}) {
  writeStoredToken('test-planner');
  const { calls } = mockHost({
    '/api/web/bootstrap': { body: {
      github_enabled: false, tokenless_workbench: false,
      capabilities: legacy ? ['planner'] : ['planner', 'planner_flow'],
    } },
    '/api/health': { body: health },
    '/api/tasks': { body: [] },
    '/api/tasks/demo-013?include_proofs=0': { body: task },
    '/api/me/planner/status': status,
    'POST /api/tasks': result,
  });
  const router = createMemoryRouter([
    { path: '/workbench', element: <WorkbenchPage /> },
    { path: '/workbench/:taskId', element: <WorkbenchPage /> },
  ], { initialEntries: ['/workbench'] });
  let rotateToken!: () => void;
  function SessionControl() {
    const { setToken } = useSession();
    rotateToken = () => setToken('test-renewed');
    return null;
  }
  render(
    <SessionProvider>
      <SessionControl />
      <ToastProvider>
        <ConfirmProvider><RouterProvider router={router} /></ConfirmProvider>
      </ToastProvider>
    </SessionProvider>,
  );
  fireEvent.click(await screen.findByRole('button', { name: '创建任务' }));
  const modal = within(await screen.findByRole('dialog'));
  fireEvent.change(modal.getByLabelText(/模块名/), { target: { value: task.module_name } });
  fireEvent.change(modal.getByLabelText(/冻结根命题/), { target: { value: task.frozen_statement } });
  return { calls, modal, submit: modal.getByRole('button', { name: '创建任务' }), rotateToken, router };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe('Planner workbench creation', () => {
  it('keeps a draft and blocks all submits while a health poll suspends creation', async () => {
    const health = { role: 'planner', roles: ['planner'], member_id: 'ada', planner_can_create_tasks: true };
    const intervals = vi.spyOn(window, 'setInterval');
    const { calls, modal, submit } = await openCreate({ health });
    const poll = intervals.mock.calls.find(([, delay]) => delay === POLL_INTERVAL_MS)?.[0];
    if (typeof poll !== 'function') throw new Error('Missing health timer');
    const statement = `theorem longGoal (n : ℕ) : ${'n = n ∧ '.repeat(200)}True`;
    fireEvent.change(modal.getByLabelText(/冻结根命题/), { target: { value: statement } });
    fireEvent.change(modal.getByLabelText(/默认导入/), { target: { value: 'Init' } });
    fireEvent.click(modal.getByRole('switch'));

    health.planner_can_create_tasks = false;
    await act(async () => { poll(); });
    expect(screen.getByRole('dialog')).toBeVisible();
    expect(modal.getByRole('alert')).toHaveTextContent(/暂时无法提交/);
    expect(hasUnsavedDrafts()).toBe(true);
    expect(submit).toBeDisabled();
    fireEvent.click(submit);
    fireEvent.submit(modal.getByLabelText(/模块名/).closest('form')!);
    health.planner_can_create_tasks = true;
    await act(async () => { poll(); });
    expect(modal.queryByRole('alert')).toBeNull();
    expect(submit).toBeEnabled();
    expect(modal.getByLabelText(/模块名/)).toHaveValue(task.module_name);
    expect(modal.getByLabelText(/冻结根命题/)).toHaveValue(statement);
    expect(modal.getByLabelText(/默认导入/)).toHaveValue('Init');
    expect(modal.getByRole('switch')).not.toBeChecked();
    expect(calls.filter(call => call.method === 'POST')).toHaveLength(0);
    await act(async () => { fireEvent.click(submit); });
    expect(calls.filter(call => call.method === 'POST').map(call => call.body)).toEqual([
      expect.objectContaining({ frozen_statement: statement, imports: ['Init'], dispatch_enabled: false }),
    ]);
  });

  it.each(['member', 'credential'])('drops the draft when the %s changes', async (kind) => {
    const health = { role: 'planner', roles: ['planner'], member_id: 'ada' };
    const intervals = vi.spyOn(window, 'setInterval');
    const { calls, rotateToken } = await openCreate({ health });
    if (kind === 'member') {
      const poll = intervals.mock.calls.find(([, delay]) => delay === POLL_INTERVAL_MS)?.[0];
      if (typeof poll !== 'function') throw new Error('Missing health timer');
      health.member_id = 'lin';
      await act(async () => { poll(); });
    } else {
      const discard = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
      await act(async () => { rotateToken(); });
      expect(screen.getByRole('dialog')).toBeVisible();
      expect(hasUnsavedDrafts()).toBe(true);
      await act(async () => { rotateToken(); });
      expect(discard).toHaveBeenCalledTimes(2);
    }
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(hasUnsavedDrafts()).toBe(false);
    fireEvent.click(await screen.findByRole('button', { name: '创建任务' }));
    const next = within(await screen.findByRole('dialog'));
    expect(next.getByLabelText(/冻结根命题/)).toHaveValue('');
    expect(next.getByLabelText(/负责 Planner/)).toHaveValue(health.member_id);
    expect(calls.filter(call => call.method === 'POST')).toHaveLength(0);
  });

  it('shows remaining quota, respects the 429 countdown and never resubmits a draft automatically', async () => {
    const { modal, submit, calls } = await openCreate({
      result: { status: 429, body: {
        error: 'PLANNER_TASK_RATE_LIMITED', retry_after_seconds: 20,
        feedback_url: 'https://invalid.example/not-our-account',
      } },
    });
    expect(await modal.findByText(/剩余 2 题/)).toBeVisible();
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    await act(async () => { fireEvent.click(submit); });
    expect(modal.getByRole('timer')).toHaveTextContent('20 秒');
    expect(modal.getByRole('link', { name: '前往反馈通道申请提额' }))
      .toHaveAttribute('href', '/account?tab=feedback&category=quota_increase');
    expect(submit).toBeDisabled();
    act(() => { vi.advanceTimersByTime(10_000); });
    expect(modal.getByRole('timer')).toHaveTextContent('10 秒');
    act(() => { vi.advanceTimersByTime(10_000); });
    expect(submit).toBeEnabled();
    expect(modal.getByLabelText(/冻结根命题/)).toHaveValue(task.frozen_statement);
    expect(calls.filter(call => call.method === 'POST')).toHaveLength(1);
  });

  it('keeps generic 429 errors distinct from Planner quota exhaustion', async () => {
    const { modal, submit } = await openCreate({ result: { status: 429, body: { error: 'too_many_requests' } } });
    fireEvent.click(submit);
    expect(await modal.findByRole('alert')).toHaveTextContent('too_many_requests');
    expect(modal.queryByRole('link', { name: /申请提额/ })).toBeNull();
  });

  it('does not suggest a timed retry if a quota is revoked after opening the form', async () => {
    const { modal, submit } = await openCreate({
      result: { status: 429, body: { error: 'PLANNER_TASK_RATE_LIMITED', limit_per_hour: 0, retry_after_seconds: 0 } },
    });
    expect(await modal.findByText(/剩余 2 题/)).toBeVisible();
    fireEvent.click(submit);
    expect(await modal.findByRole('alert')).toHaveTextContent('申请恢复配额');
    expect(modal.queryByRole('timer')).toBeNull();
    expect(submit).toBeDisabled();
  });

  it('can refresh a zero allowance after a quota grant without discarding the form', async () => {
    let granted = false;
    const { modal, submit } = await openCreate({
      status: () => ({ body: granted ? quota : { hourly_task_limit: 0, used_in_last_hour: 0, remaining_this_hour: 0 } }),
    });
    expect(await modal.findByText(/上限为 0/)).toBeVisible();
    expect(submit).toBeDisabled();
    granted = true;
    fireEvent.click(modal.getByRole('button', { name: '刷新配额' }));
    expect(await modal.findByText(/剩余 2 题/)).toBeVisible();
    expect(submit).toBeEnabled();
    expect(modal.getByLabelText(/冻结根命题/)).toHaveValue(task.frozen_statement);
  });

  it('copies the next steps for the new task with no proof contents or credentials', async () => {
    const writeText = vi.fn(async () => undefined);
    vi.stubGlobal('navigator', Object.create(navigator, { clipboard: { value: { writeText } } }));
    const { submit } = await openCreate();
    fireEvent.click(submit);
    const guide = within(await screen.findByRole('region', { name: '首轮拆题引导' }));
    fireEvent.click(guide.getByRole('button', { name: '复制首轮拆题提示词' }));
    expect(writeText).toHaveBeenCalledWith(expect.stringMatching(/proofmesh-planner.*inspect_task.*demo-013.*decompose_node/));
    expect(writeText).not.toHaveBeenCalledWith(expect.stringMatching(/test-planner|theorem demo/));
    fireEvent.click(guide.getByRole('button', { name: '收起引导' }));
    expect(screen.queryByRole('region', { name: '首轮拆题引导' })).toBeNull();
  });

  it('avoids member-only quota reads for an exempt admin', async () => {
    const { modal, calls } = await openCreate({ role: 'admin' });
    expect(modal.getByText(/管理员不受/)).toBeVisible();
    expect(calls.some(call => call.path === '/api/me/planner/status')).toBe(false);
  });

  it('still creates tasks on a legacy Host without sending any Planner Flow requests', async () => {
    const { calls, submit } = await openCreate({ legacy: true });
    fireEvent.click(submit);
    expect(await screen.findByRole('heading', { level: 1, name: task.module_name })).toBeVisible();
    expect(screen.queryByRole('region', { name: '首轮拆题引导' })).toBeNull();
    expect(calls.some(call => call.path === '/api/me/planner/status')).toBe(false);
  });
});
