import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { commands } from '../src/api/endpoints';
import type { TaskDetail } from '../src/api/types';
import { ConfirmProvider, ToastProvider } from '../src/components/ui';
import { hasUnsavedDrafts } from '../src/core/chunkRecovery';
import { SessionProvider, useSession, writeStoredToken } from '../src/core/session';
import { WorkbenchPage } from '../src/pages/WorkbenchPage';
import { mockHost, type Route } from './helpers';

function makeTask(id: string): TaskDetail {
  return {
    task_id: id, module_name: 'Task.' + id, owner_planner: 'alice',
    status: 'ACTIVE', priority: 10, tags: ['base'], dispatch_enabled: true, pending_proposals: [],
    nodes: ['n1', 'n2'].map((node_id) => ({
      node_id, parent_node_id: null, version: 1, status: 'OPEN', depends_on: [],
      statement: 'example : True := by trivial',
    })),
  };
}

function ChangeIdentity() {
  const { setToken } = useSession();
  return <button onClick={() => setToken('other')}>切换成员</button>;
}

function openWorkbench(tab = 'draft', routes: Record<string, Route> = {}) {
  const task = makeTask('alpha');
  const second = makeTask('beta');
  writeStoredToken('first');
  const { calls } = mockHost({
    'GET /api/web/bootstrap': { body: { github_enabled: false } },
    'GET /api/health': (init) => ({ body: {
      ok: true, roles: ['admin', 'planner'], role: 'admin',
      member_id: new Headers(init?.headers).get('Authorization') === 'Bearer other' ? 'bob' : 'alice',
    } }),
    'GET /api/tasks': { body: [task, second] },
    'GET /api/tasks/alpha?include_proofs=0': () => ({ body: task }),
    'GET /api/tasks/beta?include_proofs=0': { body: second },
    'GET /api/tasks/alpha/notes?limit=50': { body: [] },
    'GET /api/tasks/beta/nodes/n1': { body: { ...second.nodes[0], task_id: 'beta' } },
    'GET /api/tasks/alpha/nodes/n1': { body: { ...task.nodes[0], task_id: 'alpha' } },
    ...routes,
  });
  const router = createMemoryRouter([
    { path: '/other', element: <h1>其他页面</h1> },
    {
      path: '/workbench/:taskId?',
      element: (
        <SessionProvider>
          <ToastProvider>
            <ConfirmProvider><ChangeIdentity /><WorkbenchPage /></ConfirmProvider>
          </ToastProvider>
        </SessionProvider>
      ),
    },
  ], { initialEntries: ['/other', '/workbench/alpha?tab=' + tab + '&node=n1'] });
  render(<RouterProvider router={router} />);
  return { router, task, calls };
}

function unloadBlocked() {
  const event = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
}

function edit(input: HTMLElement, value: string) {
  fireEvent.change(input, { target: { value } });
}

afterEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Workbench unsaved edits', () => {
  it('protects browser back and reload, restores focus on Escape and discards only on confirmation', async () => {
    const { router } = openWorkbench();
    const code = await screen.findByLabelText(/草稿 Lean 代码/);
    expect(unloadBlocked()).toBe(false);
    code.focus();
    edit(code, 'by trivial');
    expect(unloadBlocked()).toBe(true);
    await act(() => router.navigate(-1));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('Lean 草稿');
    expect(router.state.location.pathname).toBe('/workbench/alpha');
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(code).toHaveFocus();
    expect(code).toHaveValue('by trivial');
    await act(() => router.navigate(-1));
    fireEvent.click(await screen.findByRole('button', { name: '丢弃并离开' }));
    expect(await screen.findByText('其他页面')).toBeVisible();
    expect(unloadBlocked()).toBe(false);
    await act(() => router.navigate(1));
    expect(await screen.findByLabelText(/草稿 Lean 代码/)).toHaveValue('');
  });

  it('keeps every node and tab in memory and presents one confirmation for all three editors', async () => {
    const { router, calls } = openWorkbench();
    edit(await screen.findByLabelText(/草稿 Lean 代码/), 'private proof');
    edit(screen.getByLabelText(/辅助引理/), 'private helper');
    edit(screen.getByLabelText(/额外导入/), 'Mathlib');
    edit(screen.getByLabelText(/目标节点/), 'n2');
    expect(screen.getByLabelText(/草稿 Lean 代码/)).toHaveValue('');
    fireEvent.click(screen.getByRole('tab', { name: /笔记与公告/ }));
    edit(await screen.findByLabelText(/内容 \*/), 'private note');
    fireEvent.click(screen.getByRole('tab', { name: /提案与策略/ }));
    edit(await screen.findByLabelText(/任务标签/), 'private tags');
    await act(() => router.navigate(-1));
    expect(await screen.findByLabelText(/内容 \*/)).toHaveValue('private note');
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /返回目录/ }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent(/笔记.*Lean 草稿.*策略/);
    fireEvent.click(within(dialog).getByRole('button', { name: '留在任务' }));
    fireEvent.click(screen.getByRole('tab', { name: /提案与策略/ }));
    expect(screen.getByLabelText(/任务标签/)).toHaveValue('private tags');
    fireEvent.click(screen.getByRole('tab', { name: /草稿验证/ }));
    edit(screen.getByLabelText(/目标节点/), 'n1');
    expect(screen.getByLabelText(/草稿 Lean 代码/)).toHaveValue('private proof');
    expect(screen.getByLabelText(/辅助引理/)).toHaveValue('private helper');
    expect(screen.getByLabelText(/额外导入/)).toHaveValue('Mathlib');
    expect(JSON.stringify([localStorage, sessionStorage, router.state.location])).not.toContain('private');
    expect(calls.every(({ method }) => method === 'GET')).toBe(true);
  });

  it('blocks a task switch until accepted and never carries the previous task edits into a new one', async () => {
    const { router, calls } = openWorkbench('proposals');
    edit(await screen.findByLabelText(/任务标签/), 'edited');
    const select = await screen.findByLabelText('快速切换任务');
    edit(select, 'beta');
    fireEvent.click(await screen.findByRole('button', { name: '留在任务' }));
    expect(select).toHaveValue('alpha');
    expect(calls.some(({ path }) => path.startsWith('/api/tasks/beta'))).toBe(false);
    expect(screen.getByLabelText(/任务标签/)).toHaveValue('edited');
    edit(select, 'beta');
    fireEvent.click(await screen.findByRole('button', { name: '丢弃并离开' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/workbench/beta'));
    fireEvent.click(await screen.findByRole('tab', { name: /提案与策略/ }));
    expect(await screen.findByLabelText(/任务标签/)).toHaveValue('base');
    expect(unloadBlocked()).toBe(false);
  });

  it('prefetches no task data on pointer intent and retains edits during keyboard tab changes', async () => {
    const { calls } = openWorkbench('proposals');
    edit(await screen.findByLabelText(/任务标签/), 'still editing');
    const policy = screen.getByRole('tab', { name: /提案与策略/ });
    const notes = screen.getByRole('tab', { name: /笔记与公告/ });
    fireEvent.pointerEnter(notes);
    await act(async () => { notes.focus(); });
    expect(calls.filter(({ path }) => path.includes('/notes'))).toHaveLength(0);
    await act(async () => { policy.focus(); });
    fireEvent.keyDown(policy, { key: 'ArrowLeft' });
    expect(await screen.findByLabelText(/内容 \*/)).toBeVisible();
    expect(notes).toHaveFocus();
    expect(calls.filter(({ path }) => path.includes('/notes'))).toHaveLength(1);
    fireEvent.keyDown(notes, { key: 'ArrowRight' });
    expect(policy).toHaveFocus();
    expect(screen.getByLabelText(/任务标签/)).toHaveValue('still editing');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(unloadBlocked()).toBe(true);
  });

  it('keeps a newer revision after a late policy save and clears the guard when it is saved', async () => {
    const { task } = openWorkbench('proposals');
    let finish!: (value: TaskDetail) => void;
    const update = vi.spyOn(commands, 'updatePolicy')
      .mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }))
      .mockImplementationOnce(async () => ({ ...task, priority: 40 }));
    const priority = await screen.findByLabelText(/优先级（/);
    edit(priority, '25');
    fireEvent.click(screen.getByRole('button', { name: '保存任务策略' }));
    await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    edit(priority, '40');
    task.priority = 25;
    await act(async () => { finish({ ...task }); });
    expect(priority).toHaveValue(40);
    expect(hasUnsavedDrafts()).toBe(true);
    expect(unloadBlocked()).toBe(true);
    task.priority = 40;
    fireEvent.click(await screen.findByRole('button', { name: '保存任务策略' }));
    await waitFor(() => expect(update).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(unloadBlocked()).toBe(false));
    expect(hasUnsavedDrafts()).toBe(false);
  });

  it('detaches the guard when all fields are cleared and drops old inputs on a credential change', async () => {
    openWorkbench();
    const code = await screen.findByLabelText(/草稿 Lean 代码/);
    const helpers = screen.getByLabelText(/辅助引理/);
    edit(code, 'private proof');
    edit(helpers, 'private helper');
    edit(code, '');
    expect(unloadBlocked()).toBe(true);
    edit(helpers, '');
    expect(unloadBlocked()).toBe(false);
    edit(code, 'private proof');
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
    const changeMember = screen.getByRole('button', { name: '切换成员' });
    fireEvent.click(changeMember);
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('切换身份'));
    expect(code).toHaveValue('private proof');
    expect(unloadBlocked()).toBe(true);
    fireEvent.click(changeMember);
    expect(confirm).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(code).not.toBeInTheDocument());
    expect(await screen.findByLabelText(/草稿 Lean 代码/)).toHaveValue('');
    expect(unloadBlocked()).toBe(false);
    expect(hasUnsavedDrafts()).toBe(false);
  });

  it('resumes the requested navigation when a pending note has actually been published', async () => {
    const { router } = openWorkbench('notes');
    let finish!: () => void;
    vi.spyOn(commands, 'callMcpTool').mockImplementationOnce(() => new Promise((resolve) => {
      finish = () => resolve({ jsonrpc: '2.0', id: 1, result: { content: [], structuredContent: { ok: true } } });
    }));
    edit(await screen.findByLabelText(/内容 \*/), 'pending note');
    fireEvent.click(screen.getByRole('button', { name: '发布笔记' }));
    await act(() => router.navigate('/other'));
    expect(await screen.findByRole('dialog')).toHaveTextContent('未发布的笔记');
    await act(async () => finish());
    expect(await screen.findByText('其他页面')).toBeVisible();
    expect(unloadBlocked()).toBe(false);
  });

  it.each([null, { ok: false }, { note_id: 1, task_id: 'beta' }, { ok: true, note: { node_id: 'n2' } }])(
    'retains notes until a matching receipt is returned (initial response %j)', async (receipt) => {
      let response: unknown = receipt;
      openWorkbench('notes', {
        'POST /mcp': () => ({ body: { result: { content: [], structuredContent: response } } }),
      });
      edit(await screen.findByLabelText(/内容 \*/), 'my new note');
      fireEvent.click(screen.getByRole('button', { name: '发布笔记' }));
      expect(await screen.findByText(/已保留草稿/)).toBeVisible();
      expect(screen.getByLabelText(/内容 \*/)).toHaveValue('my new note');
      expect(unloadBlocked()).toBe(true);
      response = { note_id: 2, task_id: 'alpha', node_id: null, kind: 'proof_idea' };
      fireEvent.click(screen.getByRole('button', { name: '发布笔记' }));
      await waitFor(() => expect(screen.getByLabelText(/内容 \*/)).toHaveValue(''));
      expect(unloadBlocked()).toBe(false);
    },
  );

  it.each(['planner', 'mcp'])('rejects a %s queue belonging to another task', async (channel) => {
    const foreign = { task_id: 'beta', proposals: [{ proposal_id: 'wrong-id', rationale: 'wrong queue' }] };
    const { calls } = openWorkbench('proposals', {
      'GET /api/web/bootstrap': { body: { github_enabled: false, capabilities: ['tasks', channel] } },
      'GET /api/tasks/alpha?include_proofs=0': { body: { ...makeTask('alpha'), pending_proposals: undefined } },
      'GET /api/tasks/alpha/proposals?status=PENDING': { body: foreign },
      'POST /mcp': { body: { result: { content: [], structuredContent: foreign } } },
    });
    expect(await screen.findByText(/待审批提案与当前任务不匹配/)).toBeVisible();
    expect(screen.queryByText('wrong queue')).toBeNull();
    expect(calls.filter(({ method }) => method === 'POST')).toHaveLength(channel === 'mcp' ? 1 : 0);
  });
});
