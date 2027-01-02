import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TaskListItem } from '../src/api/types';
import { ConfirmProvider, ToastProvider } from '../src/components/ui';
import { SessionProvider, useSession, writeStoredToken } from '../src/core/session';
import { WorkbenchPage } from '../src/pages/WorkbenchPage';
import { mockHost } from './helpers';

const tasks: TaskListItem[] = Array.from({ length: 27 }, (_, index) => ({
  task_id: `T${index}`,
  module_name: `Module.${index}`,
  owner_planner: index === 0 ? 'other' : 'private-owner',
  status: 'ACTIVE',
  leased_nodes: index + 1,
  paused_count: 1,
}));

function SwitchMember() {
  const { setToken } = useSession();
  return <button onClick={() => setToken('other-token')}>切换身份</button>;
}

function openDirectory(entry = '/workbench', basename = '/') {
  writeStoredToken('member-token');
  let rows = tasks;
  const { calls } = mockHost({
    '/api/web/bootstrap': { body: { github_enabled: false, tokenless_workbench: false } },
    '/api/health': (init) => ({
      body: {
        role: 'prover', roles: ['prover'],
        member_id: new Headers(init?.headers).get('Authorization') === 'Bearer other-token' ? 'second' : 'first',
      },
    }),
    '/api/tasks': () => ({ body: rows }),
    ...Object.fromEntries(tasks.map((task) => [
      `/api/tasks/${task.task_id}?include_proofs=0`,
      { body: { ...task, nodes: [], frozen_statement: 'True', pending_proposals: [] } },
    ])),
  });
  const router = createMemoryRouter([{
    path: '/workbench/:taskId?',
    element: (
      <SessionProvider>
        <ToastProvider>
          <ConfirmProvider>
            <SwitchMember />
            <WorkbenchPage />
          </ConfirmProvider>
        </ToastProvider>
      </SessionProvider>
    ),
  }], { basename, initialEntries: [entry] });
  const visited: string[] = [];
  router.subscribe(({ location }) => visited.push(JSON.stringify(location)));
  render(<RouterProvider router={router} />);
  return { router, calls, visited, updateRows: (next: TaskListItem[]) => { rows = next; } };
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('workbench directory navigation', () => {
  it.each(['/', '/team/'])('restores a private search, public filters and the clicked row after a manual return under %s', async (base) => {
    const { router, calls, visited } = openDirectory(base + 'workbench', base);
    await screen.findByRole('link', { name: 'Module.0' });
    fireEvent.change(screen.getByLabelText('搜索任务'), { target: { value: 'private-owner' } });
    expect(screen.getByRole('button', { name: /进行中/ })).toHaveTextContent('进行中26');
    expect(screen.getByRole('button', { name: /需关注/ })).toHaveTextContent('需关注26');
    fireEvent.change(screen.getByLabelText('任务排序'), { target: { value: 'leased-desc' } });
    fireEvent.click(screen.getByRole('button', { name: /进行中/ }));
    fireEvent.click(screen.getByRole('button', { name: /需关注/ }));
    fireEvent.click(screen.getByLabelText('仅显示证明中的任务'));
    fireEvent.change(screen.getByLabelText('每页条数'), { target: { value: '5' } });
    fireEvent.click(screen.getByRole('button', { name: '下一页' }));
    fireEvent.click(screen.getByRole('button', { name: '下一页' }));
    const search = '?status=ACTIVE&attention=1&leased=1&sort=leased-desc&page=3&pageSize=5';
    expect(router.state.location.search).toBe(search);
    expect(calls.filter((call) => call.path === '/api/tasks')).toHaveLength(1);
    const source = screen.getByRole('link', { name: 'Module.15' });
    expect(source).toHaveAttribute('href', base + 'workbench/T15');
    vi.spyOn(source, 'getBoundingClientRect').mockReturnValue({ top: 100 } as DOMRect);
    fireEvent.click(source);
    await screen.findByRole('heading', { name: 'Module.15', level: 1 });
    fireEvent.click(screen.getByRole('tab', { name: /任务贡献/ }));
    expect(router.state.location.search).toContain('tab=verifications');
    const scroll = vi.spyOn(window, 'scrollTo');
    vi.spyOn(HTMLAnchorElement.prototype, 'getBoundingClientRect').mockReturnValue({ top: 350 } as DOMRect);
    fireEvent.click(screen.getByRole('button', { name: /← 返回目录/ }));
    await waitFor(() => expect(screen.getByRole('link', { name: 'Module.15' })).toHaveFocus());
    expect(scroll).toHaveBeenCalledWith(0, 250);
    expect(router.state.location.pathname).toBe(base + 'workbench');
    expect(router.state.location.search).toBe(search);
    expect(screen.getByLabelText('搜索任务')).toHaveValue('private-owner');
    expect(screen.getByLabelText('每页条数')).toHaveValue(5);
    expect(screen.getByLabelText('仅显示证明中的任务')).toBeChecked();
    expect(screen.getByLabelText('任务排序')).toHaveValue('leased-desc');
    expect(visited.join('')).not.toMatch(/private-owner|member-token/);
    expect(JSON.stringify([localStorage, sessionStorage])).not.toContain('private-owner');
  });

  it('honors an old search bookmark, strips untrusted parameters and clamps only after the first read', async () => {
    const { router, calls } = openDirectory('/workbench?q=private-owner&status=bad&sort=invalid&page=40&pageSize=6&next=https://example.com/');
    await screen.findByRole('link', { name: 'Module.26' });
    // Rows use the clamped page during render. The URL follows in useDirectoryRestore's effect.
    await waitFor(() => expect(router.state.location.search).toBe('?page=5&pageSize=6'));
    expect(JSON.stringify(router.state.location.state)).not.toContain('private-owner');
    expect(screen.getByLabelText('搜索任务')).toHaveValue('private-owner');
    fireEvent.click(screen.getByRole('button', { name: '清除筛选' }));
    expect(router.state.location.search).toBe('?pageSize=6');
    expect(screen.getByRole('link', { name: 'Module.0' })).toBeVisible();
    expect(calls.filter((call) => call.path === '/api/tasks')).toHaveLength(1);
  });

  it('restores the same list entry on Back and Forward, with no history entries for edits', async () => {
    const { router } = openDirectory();
    await screen.findByRole('link', { name: 'Module.0' });
    fireEvent.change(screen.getByLabelText('搜索任务'), { target: { value: 'private-owner' } });
    fireEvent.click(screen.getByRole('button', { name: '下一页' }));
    fireEvent.click(screen.getByRole('link', { name: 'Module.12' }));
    await screen.findByRole('heading', { name: 'Module.12', level: 1 });
    for (const repeat of [false, true]) {
      if (repeat) await act(() => router.navigate(1));
      expect(router.state.location.pathname).toBe('/workbench/T12');
      await act(() => router.navigate(-1));
      await waitFor(() => expect(screen.getByRole('link', { name: 'Module.12' })).toHaveFocus());
      expect(screen.getByLabelText('搜索任务')).toHaveValue('private-owner');
      expect(router.state.location.search).toBe('?page=2');
    }
    await act(() => router.navigate(-1));
    expect(router.state.location.search).toBe('?page=2');
  });

  it('starts a narrower search on page one and keeps the page size when fewer pages match', async () => {
    const { router, calls } = openDirectory('/workbench?page=4&pageSize=6');
    await screen.findByRole('link', { name: 'Module.22' });
    const input = screen.getByLabelText('搜索任务');
    input.focus();
    fireEvent.change(input, { target: { value: 'Module.1' } });
    expect(router.state.location.search).toBe('?pageSize=6');
    expect(screen.getByRole('link', { name: 'Module.1' })).toBeVisible();
    expect(input).toHaveFocus();
    expect(calls.filter((call) => call.path === '/api/tasks')).toHaveLength(1);
  });

  it.each([true, false])('locates a moved task or focuses the directory heading after removal (present=%s)', async (present) => {
    const { router, updateRows, calls } = openDirectory('/workbench?page=3');
    fireEvent.click(await screen.findByRole('link', { name: 'Module.22' }));
    await screen.findByRole('heading', { name: 'Module.22', level: 1 });
    updateRows(present ? [tasks[22], ...tasks.slice(0, 15)] : tasks.slice(0, 15));
    fireEvent.click(screen.getByRole('button', { name: '刷新任务' }));
    await waitFor(() => expect(calls.filter((call) => call.path === '/api/tasks').length).toBeGreaterThan(1));
    fireEvent.click(screen.getByRole('button', { name: /← 返回目录/ }));
    if (present) {
      await waitFor(() => expect(screen.getByRole('link', { name: 'Module.22' })).toHaveFocus());
      expect(router.state.location.search).toBe('');
    } else {
      await waitFor(() => expect(screen.getByRole('heading', { level: 1 })).toHaveFocus());
      expect(router.state.location.search).toBe('?page=2');
    }
  });

  it('does not seize focus after visitors start interacting during restoration', async () => {
    const { router } = openDirectory();
    fireEvent.click(await screen.findByRole('link', { name: 'Module.2' }));
    await screen.findByRole('heading', { name: 'Module.2', level: 1 });
    const frames: FrameRequestCallback[] = [];
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => frames.push(callback));
    await act(() => router.navigate(-1));
    const input = screen.getByLabelText('搜索任务');
    input.focus();
    fireEvent.keyDown(input, { key: 'ArrowLeft' });
    act(() => { frames.forEach((callback) => callback(1)); });
    expect(input).toHaveFocus();
  });

  it('does not revive text or a focus anchor under another identity', async () => {
    const { router } = openDirectory();
    await screen.findByRole('link', { name: 'Module.0' });
    fireEvent.change(screen.getByLabelText('搜索任务'), { target: { value: 'private-owner' } });
    fireEvent.click(screen.getByRole('link', { name: 'Module.2' }));
    await screen.findByRole('heading', { name: 'Module.2', level: 1 });
    fireEvent.click(screen.getByRole('button', { name: '切换身份' }));
    await screen.findByRole('heading', { name: 'Module.2', level: 1 });
    await act(() => router.navigate(-1));
    const list = await screen.findByRole('list', { name: '任务列表' });
    expect(screen.getByLabelText('搜索任务')).toHaveValue('');
    expect(within(list).getByRole('link', { name: 'Module.0' })).toBeVisible();
    expect(within(list).getByRole('link', { name: 'Module.2' })).not.toHaveFocus();
  });
});
