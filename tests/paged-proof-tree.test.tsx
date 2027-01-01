import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../src/api/client';
import { POLL_INTERVAL_MS } from '../src/api/config';
import { reads } from '../src/api/endpoints';
import * as treeUtils from '../src/features/workbench/utils';
import type { TreeOverview, TreePage, TreePath, TreeRow } from '../src/api/taskTree';
import { ConfirmProvider, ToastProvider } from '../src/components/ui';
import { SessionProvider, writeStoredToken } from '../src/core/session';
import { WorkbenchPage } from '../src/pages/WorkbenchPage';
import { mockHost, type Route } from './helpers';

const taskId = 'T-pages';
const base = `/api/tasks/${taskId}`;
const tree = `${base}/tree`;
const nodes = `${base}/nodes`;
const branch = (id: string, after = '') =>
  `${nodes}?parent_node_id=${id}&limit=50${after ? '&after=' + after : ''}`;
const path = (id: string) => `${nodes}/${id}/path?limit=50`;
const row = (node_id: string, parent_node_id: string | null, has_children = false): TreeRow => ({
  node_id, parent_node_id, has_children, is_shared: false, version: 1,
  statement: `Preview ${node_id}`, status: has_children ? 'DECOMPOSED' : 'OPEN',
});
const root = row('root', null, true);
const left = row('left', 'root', true);
const right = row('right', 'root', true);
const overview: TreeOverview = {
  task_id: taskId, module_name: 'Demo', owner_planner: 'Planner', tags: [],
  priority: 10, status: 'ACTIVE', dispatch_enabled: true, root,
  total_leaves: 8462, verified_leaves: 8306, open_nodes: 154, leased_nodes: 0,
  needs_replan_nodes: 1, paused_count: 1,
  counts: { ALL: 8723, OPEN: 155, LEASED: 0, NEEDS_REPLAN: 1, DECOMPOSED: 261, VERIFIED: 8306, PAUSED: 1 },
};
const page = (items: TreeRow[], next_cursor: string | null = null) => ({
  body: { task_id: taskId, items, next_cursor },
});
const segment = (items: TreeRow[], next_parent_id: string | null = null) => ({
  body: { task_id: taskId, items, next_parent_id },
});
const detail = (node: TreeRow, depends_on: string[] = []) => ({
  body: {
    ...node, task_id: taskId, statement: `Full ${node.node_id}`, depends_on,
    imports: [], planner_guidance: '', pause_category: '', pause_reason: '',
  },
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

function open(
  extra: Record<string, Route> = {},
  search = '',
  initialEntry = `/workbench/${taskId}${search}`,
) {
  writeStoredToken('synthetic');
  const { calls } = mockHost({
    '/api/web/bootstrap': { body: { github_enabled: false, task_tree_pages: true } },
    '/api/health': { body: { ok: true, role: 'prover', roles: ['prover'], member_id: 'Member' } },
    [tree]: { body: overview },
    [branch('root')]: page([left, right], 'r1'),
    ...extra,
  });
  const router = createMemoryRouter([{
    path: '/workbench/:taskId?',
    element: (
      <SessionProvider>
        <ToastProvider><ConfirmProvider><WorkbenchPage /></ConfirmProvider></ToastProvider>
      </SessionProvider>
    ),
  }], { initialEntries: [initialEntry] });
  render(<RouterProvider router={router} />);
  return {
    router,
    taskReads: () => calls.map((call) => call.path).filter((s) => s.startsWith('/api/tasks')),
  };
}

function pager(id: string, action: string) {
  const name = id ? `${id} 的子节点分页` : '搜索结果分页';
  return within(screen.getByRole('group', { name })).getByRole('button', { name: action });
}

function toggle(id: string, expand = true) {
  fireEvent.click(screen.getByRole('button', { name: `${expand ? '展开' : '折叠'} ${id} 的子节点` }));
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
});

async function expandFullStatement(nodeId: string) {
  const aside = await screen.findByRole('complementary', { name: `节点详检 ${nodeId}` });
  const summary = await within(aside).findByText('查看完整冻结命题');
  const details = summary.closest('details')!;
  if (!details.open) fireEvent.click(summary);
  const region = await within(aside).findByRole('region', { name: new RegExp(`${nodeId} · 冻结命题`) });
  expect(region).toHaveTextContent(`Full ${nodeId}`);
  return region;
}

describe('paged proof tree on the workbench route', () => {
  it('reads exactly one page without row details, uses global counts, and defers context, directory and merged source', async () => {
    const { taskReads } = open({
      [branch('root')]: page(Array.from({ length: 50 }, (_, i) => row(`n${i}`, 'root')), 'next'),
      [`${tree}?include_context=1`]: { body: { ...overview, shared_prelude: 'DeferredPrelude' } },
      '/api/tasks': { body: [overview] },
      [`${base}?include_proofs=1`]: { body: { ...overview, merged_source: 'MergedDemo', nodes: [] } },
    });
    await screen.findByText('n49');
    expect(taskReads()).toEqual([tree, branch('root')]);
    expect(document.querySelectorAll('.wb-tree-row')).toHaveLength(51);
    expect(screen.getByText('全题 8,723 节点')).toBeVisible();
    expect(screen.getByRole('tab', { name: /证明树/ })).toHaveTextContent('8,723');
    expect(screen.getByRole('region', { name: '任务概览' })).toHaveTextContent('8,306 / 8,462');
    expect(screen.getByRole('button', { name: /含失败记录/ })).toBeDisabled();
    expect(screen.getByRole('button', { name: /^待认领/ })).toHaveTextContent('155');
    expect(screen.getByText('第 1 页 · 本页 50 条')).toBeVisible();

    fireEvent.click(screen.getByText('查看根冻结命题与共享前置代码'));
    expect(await screen.findByText('DeferredPrelude')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '快速切换任务' }));
    await screen.findByRole('combobox', { name: '快速切换任务' });
    fireEvent.click(screen.getByRole('tab', { name: '合并证明' }));
    await screen.findByText('MergedDemo');
    expect(taskReads()).toEqual([tree, branch('root'), `${tree}?include_context=1`, '/api/tasks', `${base}?include_proofs=1`]);
  });

  it('keeps separate branch cursors, shared children, collapse, scroll and last-page controls', async () => {
    const { taskReads } = open({
      [branch('left')]: page([row('a1', 'left')], 'a2'),
      [branch('left', 'a2')]: page([row('a2', 'left')], 'a3'),
      [branch('left', 'a3')]: page([row('a3', 'left')]),
      [branch('right')]: page([{ ...row('a1', 'left'), is_shared: true }]),
      [branch('root', 'r1')]: page([row('r1', 'root')]),
    });
    await screen.findByText('left');
    toggle('left');
    toggle('right');
    await screen.findByText('共享依赖');
    const panel = screen.getByRole('region', { name: '证明树列表' });
    panel.scrollTop = 35;
    fireEvent.click(pager('left', '下一页'));
    await screen.findByText('a2');
    fireEvent.click(pager('left', '下一页'));
    await screen.findByText('a3');
    expect(pager('left', '下一页')).toBeDisabled();
    expect(screen.getByText('共享依赖')).toBeVisible();
    expect(panel.scrollTop).toBe(35);
    toggle('left', false);
    expect(screen.queryByText('a3')).toBeNull();
    toggle('left');
    expect(await screen.findByText('a3')).toBeVisible();
    fireEvent.click(pager('root', '下一页'));
    await screen.findByText('r1');
    fireEvent.click(pager('root', '上一页'));
    await screen.findByText('a3');
    fireEvent.click(pager('left', '上一页'));
    await screen.findByText('a2');
    expect(taskReads().filter((p) => p === branch('right'))).toHaveLength(1);
    expect(taskReads().filter((p) => p === branch('left', 'a3'))).toHaveLength(1);
  });

  it.each([1, 2])('refreshes a shared subtree once when its second window is on page %i', async (secondPage) => {
    const subtree = row('subtree', 'left', true);
    let changed = false;
    const { taskReads } = open({
      [branch('left')]: page([subtree]),
      [branch('right')]: page([{ ...subtree, is_shared: true }]),
      [branch('subtree')]: () => changed
        ? page([row('replacement', 'subtree')])
        : page([row('pruned', 'subtree')], 'expired'),
      [branch('subtree', 'expired')]: () => changed
        ? { status: 409, body: { error: 'cursor expired' } }
        : page([row('later', 'subtree')]),
    });
    await screen.findByText('left');
    toggle('left');
    toggle('right');
    await screen.findByText('共享依赖');
    const toggles = screen.getAllByRole('button', { name: '展开 subtree 的子节点' });
    toggles.forEach((button) => fireEvent.click(button));
    await waitFor(() => expect(screen.getAllByText('Preview pruned')).toHaveLength(2));
    const [first, second] = screen.getAllByRole('group', { name: 'subtree 的子节点分页' });
    if (secondPage === 2) {
      fireEvent.click(within(second).getByRole('button', { name: '下一页' }));
      await screen.findByText('Preview later');
    }
    changed = true;
    fireEvent.click(within(first).getByRole('button', { name: '下一页' }));
    await waitFor(() => expect(screen.getAllByText('Preview replacement')).toHaveLength(2));
    expect(screen.queryByText('Preview pruned')).toBeNull();
    expect(screen.queryByText('Preview later')).toBeNull();
    expect(taskReads().filter((p) => p === tree)).toHaveLength(2);
    expect(taskReads().filter((p) => p === branch('left'))).toHaveLength(2);
    expect(taskReads().filter((p) => p === branch('right'))).toHaveLength(2);
    expect(taskReads().filter((p) => p === branch('root'))).toHaveLength(1);
    expect(taskReads().filter((p) => p === branch('subtree'))).toHaveLength(4);
  });

  it('does not commit a late response from another shared window after refresh', async () => {
    const lateShared = deferred<TreePage>();
    const original = reads.taskNodes;
    let sharedCalls = 0;
    let sharedPending: AbortSignal | undefined;
    vi.spyOn(reads, 'taskNodes').mockImplementation((api, task, scope, after, signal) => {
      if (scope.parent_node_id === 'subtree') {
        sharedCalls += 1;
        if (sharedCalls === 1) return Promise.resolve(page([row('old-child', 'subtree')]).body);
        if (sharedCalls === 2) {
          sharedPending = signal;
          return lateShared.promise;
        }
        return Promise.resolve(page([row('new-child', 'subtree')]).body);
      }
      return original(api, task, scope, after, signal);
    });
    open({
      [branch('left')]: page([row('subtree', 'left', true)]),
      [branch('right')]: page([{ ...row('subtree', 'left', true), is_shared: true }]),
    });
    await screen.findByText('Preview left');
    toggle('left');
    toggle('right');
    await screen.findByText('共享依赖');
    await waitFor(() => expect(screen.getAllByRole('button', { name: '展开 subtree 的子节点' })).toHaveLength(2));
    screen.getAllByRole('button', { name: '展开 subtree 的子节点' }).forEach((button) => fireEvent.click(button));
    await screen.findByText('Preview old-child');
    await waitFor(() => expect(sharedCalls).toBe(2));

    const [first] = screen.getAllByRole('group', { name: 'subtree 的子节点分页' });
    fireEvent.click(within(first).getByRole('button', { name: '刷新' }));
    await waitFor(() => expect(sharedCalls).toBe(4));
    await waitFor(() => expect(screen.getAllByText('Preview new-child')).toHaveLength(2));
    await act(async () => lateShared.resolve(page([row('old-child', 'subtree')]).body));

    expect(sharedPending?.aborted).toBe(true);
    expect(screen.queryByText('Preview old-child')).toBeNull();
  });

  it('resolves a deep selection by bounded segments, then follows a canonical parent and an unloaded dependency', async () => {
    const target = row('deep', 'parent');
    const parent = row('parent', 'high', true);
    const high = row('high', 'root', true);
    const dep = row('dep', 'right');
    const { taskReads, router } = open({
      [path('deep')]: segment([target, parent], 'high'),
      [path('high')]: segment([high, root]),
      [path('parent')]: segment([parent, high, root]),
      [path('dep')]: segment([dep, right, root]),
      [`${nodes}/deep`]: detail(target, ['dep']),
      [`${nodes}/dep`]: detail(dep),
      [`${nodes}/parent`]: detail(parent),
      [branch('parent')]: page([target]),
    }, '?node=deep');
    await expandFullStatement('deep');
    const inspector = within(screen.getByRole('complementary', { name: '节点详检 deep' }));
    expect(inspector.getByText('L≥2')).toBeVisible();
    expect(taskReads().filter((s) => s.includes('/path'))).toEqual([path('deep')]);
    expect(screen.queryByText(/找不到节点/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '继续上溯' }));
    await screen.findByText('L3');
    expect(taskReads().filter((s) => s.includes('/path'))).toEqual([path('deep'), path('high')]);
    fireEvent.click(inspector.getByRole('button', { name: 'parent' }));
    await expandFullStatement('parent');
    expect(router.state.location.search).toBe('?node=parent');
    const list = screen.getByRole('region', { name: '证明树列表' });
    fireEvent.scroll(list, { target: { scrollTop: 120 } });
    fireEvent.click(screen.getByRole('button', { name: '浏览此分支' }));
    await screen.findByText('Preview deep');
    expect(list.scrollTop).toBe(0);
    fireEvent.click(screen.getByText('Preview deep'));
    await expandFullStatement('deep');
    fireEvent.click(screen.getByRole('button', { name: 'dep' }));
    await expandFullStatement('dep');
    expect(router.state.location.search).toBe('?node=dep');
    fireEvent.click(screen.getByRole('button', { name: '返回根节点' }));
    expect(list.scrollTop).toBe(120);
    expect(taskReads()).not.toContain(`${base}?include_proofs=0`);
  });

  it('runs paged whole-task search and filters, cancels a stale result and shows canonical paths', async () => {
    const delayed = deferred<TreePage>();
    const hit = { ...row('unseen', 'p'), ancestor_ids: ['a', 'p'], ancestors_truncated: true };
    const search = `${nodes}?q=needle+%26+%25&status=OPEN&limit=50`;
    const { taskReads } = open({
      [search]: page([hit], 's1'),
      [`${search}&after=s1`]: page([{ ...row('second', 'right'), ancestor_ids: ['root', 'right'] }]),
      [path('unseen')]: segment([hit], 'p'),
      [`${nodes}/unseen`]: detail(hit),
    });
    await screen.findByText('left');
    const list = screen.getByRole('region', { name: '证明树列表' });
    fireEvent.scroll(list, { target: { scrollTop: 1351 } });
    const request = vi.spyOn(reads, 'taskNodes').mockReturnValueOnce(delayed.promise);
    fireEvent.click(screen.getByRole('button', { name: /^待认领/ }));
    expect(list.scrollTop).toBe(0);
    await waitFor(() => expect(request).toHaveBeenCalled());
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: ' needle & % ' } });
    await screen.findByText('unseen');
    expect(request.mock.calls[0][4]?.aborted).toBe(true);
    expect(screen.getByText('… › a › p')).toBeVisible();
    await act(async () => delayed.resolve(page([row('obsolete', 'root')]).body));
    expect(screen.queryByText('obsolete')).toBeNull();
    fireEvent.click(screen.getByText('Preview unseen'));
    await expandFullStatement('unseen');
    fireEvent.click(pager('', '下一页'));
    await screen.findByText('second');
    expect(screen.getByText('Full unseen')).toBeVisible();
    fireEvent.click(pager('', '上一页'));
    await screen.findByText('Preview unseen');
    fireEvent.scroll(list, { target: { scrollTop: 23 } });
    fireEvent.click(screen.getByRole('button', { name: '清除筛选' }));
    await screen.findByText('left');
    expect(list.scrollTop).toBe(1351);
    expect(taskReads().filter((p) => p.includes('status=OPEN'))).toEqual([search, `${search}&after=s1`, search]);
  });

  it.each(['resolve', 'reject'])('keeps the VERIFIED cursor when an old OPEN read settles late (%s)', async (outcome) => {
    const delayed = deferred<TreePage>();
    const verified = nodes + '?status=VERIFIED&limit=50';
    const { taskReads } = open({
      [verified]: page([{ ...row('current', 'root'), status: 'VERIFIED' }], 'fresh'),
      [verified + '&after=fresh']: page([{ ...row('next', 'root'), status: 'VERIFIED' }]),
    });
    await screen.findByText('Preview left');
    const request = vi.spyOn(reads, 'taskNodes').mockReturnValueOnce(delayed.promise);
    fireEvent.click(screen.getByRole('button', { name: /^待认领/ }));
    expect(request.mock.calls[0][2]).toEqual({ q: '', status: 'OPEN' });
    fireEvent.click(screen.getByRole('button', { name: /^已验证/ }));
    await screen.findByText('Preview current');
    await act(async () => {
      if (outcome === 'resolve') delayed.resolve(page([row('obsolete', 'root')], 'old').body);
      else delayed.reject(new ApiError('denied', { status: 403, path: nodes }));
    });
    expect(request.mock.calls[0][4]?.aborted).toBe(true);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText('Preview obsolete')).toBeNull();
    expect(screen.getByText('Preview current')).toBeVisible();
    expect(pager('', '刷新')).toBeEnabled();
    fireEvent.click(pager('', '下一页'));
    await screen.findByText('Preview next');
    fireEvent.click(screen.getByRole('button', { name: '清除筛选' }));
    await screen.findByText('Preview left');
    expect(taskReads().filter(p => p === branch('root'))).toHaveLength(1);
  });

  it.each(['resolve', 'reject'])('retires a pending child read when a parent refresh changes its version (%s)', async (outcome) => {
    const delayed = deferred<TreePage>();
    let changed = false;
    const { taskReads } = open({
      [branch('root')]: () => page([changed ? { ...left, version: 2, statement: 'Updated left' } : left, right]),
      [branch('left')]: page([row('replacement', 'left')], 'fresh'),
      [branch('left', 'fresh')]: page([row('next', 'left')]),
      [branch('right')]: page([row('unaffected', 'right')]),
    });
    await screen.findByText('Preview left');
    toggle('right');
    await screen.findByText('Preview unaffected');
    const request = vi.spyOn(reads, 'taskNodes').mockReturnValueOnce(delayed.promise);
    toggle('left');
    expect(request.mock.calls[0][2]).toEqual({ parent_node_id: 'left' });
    changed = true;
    fireEvent.click(pager('root', '刷新'));
    await screen.findByText('Preview replacement');
    expect(screen.getByText('Updated left')).toBeVisible();
    await act(async () => {
      if (outcome === 'resolve') delayed.resolve(page([row('pruned', 'left')], 'old').body);
      else delayed.reject(new ApiError('pruned', { status: 404, path: branch('left') }));
    });
    expect(screen.queryByText('Preview pruned')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(request.mock.calls[0][4]?.aborted).toBe(true);
    expect(screen.getByText('Preview replacement')).toBeVisible();
    toggle('left', false);
    toggle('left');
    fireEvent.click(pager('left', '下一页'));
    await screen.findByText('Preview next');
    expect(taskReads().filter(p => p === branch('left'))).toHaveLength(1);
    expect(taskReads().filter(p => p === branch('right'))).toHaveLength(1);
  });

  it.each(['resolve', 'reject'])('keeps page one after a task refresh hits 409 and the old page two settles (%s)', async (outcome) => {
    const delayed = deferred<TreePage>();
    let changed = false;
    const { taskReads } = open({
      [branch('left')]: () => changed ? page([row('fresh', 'left')]) : page([row('before', 'left')], 'old'),
      [branch('left', 'old')]: { status: 409, body: { error: 'expired' } },
    });
    await screen.findByText('Preview left');
    toggle('left');
    await screen.findByText('Preview before');
    const request = vi.spyOn(reads, 'taskNodes').mockReturnValueOnce(delayed.promise);
    fireEvent.click(pager('left', '下一页'));
    expect(request.mock.calls[0][3]).toBe('old');
    changed = true;
    fireEvent.click(screen.getByRole('button', { name: '刷新任务' }));
    await screen.findByText('Preview fresh');
    expect(screen.getByText(/分页位置已失效/)).toBeVisible();
    expect(request.mock.calls[0][4]?.aborted).toBe(true);
    await act(async () => {
      if (outcome === 'resolve') delayed.resolve(page([row('pruned', 'left')], 'obsolete').body);
      else delayed.reject(new ApiError('expired', { status: 409, path: branch('left', 'old') }));
    });
    expect(screen.getByText('Preview fresh')).toBeVisible();
    expect(screen.queryByText('Preview pruned')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(pager('left', '上一页')).toBeDisabled();
    expect(pager('left', '下一页')).toBeDisabled();
    expect(pager('left', '刷新')).toBeEnabled();
    // Even a late 409 must not start a second recovery.
    expect(taskReads().filter(p => p === branch('left'))).toHaveLength(2);
  });

  it.each(['resolve', 'reject'])('keeps the selected path after a local 409 supersedes its lookup (%s)', async (outcome) => {
    const delayed = deferred<TreePath>();
    const lookup = vi.spyOn(reads, 'taskNodePath').mockReturnValueOnce(delayed.promise);
    const kept = row('kept', 'right');
    let changed = false;
    const { router, taskReads } = open({
      [branch('root')]: () => changed ? page([right]) : page([left], 'old'),
      [branch('root', 'old')]: { status: 409, body: { error: 'expired' } },
      [path('kept')]: segment([kept, right, root]),
      [nodes + '/kept']: detail(kept),
    }, '?node=kept');
    await screen.findByText('Preview left');
    expect(lookup).toHaveBeenCalledTimes(1);
    changed = true;
    fireEvent.click(pager('root', '下一页'));
    await expandFullStatement('kept');
    expect(lookup.mock.calls[0][3]?.aborted).toBe(true);
    await act(async () => {
      if (outcome === 'resolve') delayed.resolve(segment([row('kept', 'left'), left, root]).body);
      else delayed.reject(new ApiError('pruned', { status: 404, path: path('kept') }));
    });
    const chain = screen.getByRole('navigation', { name: '所选节点路径' });
    expect(chain).toHaveTextContent('right');
    expect(chain).not.toHaveTextContent('left');
    expect(screen.getByText('Full kept')).toBeVisible();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(router.state.location.search).toBe('?node=kept');
    expect(taskReads().filter(p => p === nodes + '/kept')).toHaveLength(1);
  });

  it('isolates pending pages and paths across tasks with identical node IDs', async () => {
    const delayedPage = deferred<TreePage>();
    const delayedPath = deferred<TreePath>();
    const request = vi.spyOn(reads, 'taskNodes').mockReturnValueOnce(delayedPage.promise);
    const lookup = vi.spyOn(reads, 'taskNodePath').mockReturnValueOnce(delayedPath.promise);
    const other = 'T-other';
    const otherTask = (url: string) => url.replace(taskId, other);
    const { router } = open({
      [otherTask(tree)]: { body: { ...overview, task_id: other } },
      [otherTask(branch('root'))]: { body: { ...page([right]).body, task_id: other } },
      [otherTask(path('right'))]: { body: { ...segment([right, root]).body, task_id: other } },
      [otherTask(nodes + '/right')]: { body: { ...detail(right).body, task_id: other } },
    }, '?node=right');
    await screen.findByText('Preview root');
    expect(request.mock.calls[0][1]).toBe(taskId);
    expect(lookup.mock.calls[0][1]).toBe(taskId);
    await act(async () => { await router.navigate('/workbench/' + other + '?node=right'); });
    await expandFullStatement('right');
    await act(async () => {
      delayedPage.resolve(page([left], 'old').body);
      delayedPath.reject(new ApiError('missing', { status: 404, path: path('right') }));
    });
    expect(request.mock.calls[0][4]?.aborted).toBe(true);
    expect(lookup.mock.calls[0][3]?.aborted).toBe(true);
    expect(screen.queryByText('Preview left')).toBeNull();
    expect(screen.getByText('Preview right')).toBeVisible();
    expect(screen.getByText('Full right')).toBeVisible();
    expect(pager('root', '下一页')).toBeDisabled();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('recovers a stale cursor locally, updates the parent and totals, and keeps another branch and its selection', async () => {
    let replanned = false;
    const kept = row('kept', 'right');
    const { taskReads, router } = open({
      [tree]: () => ({ body: replanned ? { ...overview, counts: { ...overview.counts, ALL: 8663 } } : overview }),
      [branch('root')]: () => page([replanned ? { ...row('left', 'root'), version: 2 } : left, right]),
      [branch('left')]: () => replanned ? page([]) : page([row('stale', 'left')], 'old'),
      [branch('left', 'old')]: { status: 409, body: { error: 'cursor expired' } },
      [branch('right')]: page([kept]),
      [path('kept')]: segment([kept, right, root]),
      [`${nodes}/kept`]: detail(kept),
    }, '?node=kept');
    await expandFullStatement('kept');
    toggle('right');
    toggle('left');
    await screen.findByText('Preview stale');
    await screen.findByText('Preview kept');
    const before = taskReads().length;
    replanned = true;
    fireEvent.click(pager('left', '下一页'));
    await screen.findByText('全题 8,663 节点');
    await expandFullStatement('kept');
    expect(await screen.findByText('Preview kept')).toBeVisible();
    expect(screen.queryByRole('button', { name: '展开 left 的子节点' })).toBeNull();
    expect(screen.queryByRole('button', { name: '折叠 left 的子节点' })).toBeNull();
    expect(screen.getByText('Preview left').closest('button')).toHaveTextContent('待认领');
    expect(router.state.location.search).toBe('?node=kept');
    expect(taskReads().slice(before).sort()).toEqual([
      branch('left', 'old'), branch('left'), branch('root'), tree, path('kept'), `${nodes}/kept`,
    ].sort());
  });

  it('does not show an obsolete page after a collapse, even when its response ignores abort', async () => {
    const delayed = deferred<TreePage>();
    open({ [branch('left')]: page([]) });
    await screen.findByText('left');
    const request = vi.spyOn(reads, 'taskNodes').mockReturnValueOnce(delayed.promise);
    toggle('left');
    await waitFor(() => expect(request).toHaveBeenCalled());
    toggle('left', false);
    expect(request.mock.calls[0][4]?.aborted).toBe(true);
    toggle('left');
    await screen.findByText('该节点暂无子节点');
    await act(async () => delayed.resolve(page([row('late', 'left')]).body));
    expect(screen.queryByText('Preview late')).toBeNull();
    expect(pager('left', '上一页')).toBeDisabled();
    expect(pager('left', '下一页')).toBeDisabled();
  });

  it('revalidates a focused branch when its parent disappears and avoids stale rows after a path 404', async () => {
    let pruned = false;
    const missing = { status: 404, body: { error: 'pruned' } };
    const { taskReads } = open({
      [branch('root')]: () => page(pruned ? [right] : [left, right]),
      [path('left')]: () => pruned ? missing : segment([left, root]),
      [`${nodes}/left`]: detail(left),
      [branch('left')]: () => pruned ? missing : page([row('to-prune', 'left')]),
    }, '?node=left');
    await expandFullStatement('left');
    await screen.findByText('right');
    fireEvent.click(screen.getByRole('button', { name: '浏览此分支' }));
    await screen.findByText('Preview to-prune');
    pruned = true;
    fireEvent.click(pager('left', '刷新'));
    await screen.findByText('节点 left 不存在或已剪枝。');
    await screen.findByText('Preview right');
    expect(screen.queryByText('Preview left')).toBeNull();
    expect(screen.queryByText('Full left')).toBeNull();
    expect(screen.queryByText('Preview to-prune')).toBeNull();
    expect(taskReads().filter((request) => request === `${nodes}/left`)).toHaveLength(1);
  });

  it('loads the editor list only on demand and preserves a draft while refreshing the tree', async () => {
    const target = row('off-page', 'right');
    const summary = `${base}?include_proofs=0`;
    const { taskReads } = open({
      [summary]: { body: { ...overview, nodes: [{ ...target, statement: 'Editor target', depends_on: [] }] } },
      [path('off-page')]: segment([target, right, root]),
      [`${nodes}/off-page`]: detail(target),
    }, '?node=off-page');
    await expandFullStatement('off-page');
    expect(screen.getByRole('region', { name: /off-page · 冻结命题/ })).toHaveTextContent('Full off-page');
    expect(taskReads()).not.toContain(summary);
    fireEvent.click(screen.getByRole('tab', { name: '草稿验证' }));
    const editor = await screen.findByLabelText(/草稿 Lean 代码/);
    fireEvent.change(editor, { target: { value: 'unsaved test draft' } });
    expect(screen.getByLabelText(/目标节点/)).toHaveValue('off-page');
    fireEvent.click(screen.getByRole('tab', { name: /证明树/ }));
    await expandFullStatement('off-page');
    expect(screen.getByRole('region', { name: /off-page · 冻结命题/ })).toHaveTextContent('Full off-page');
    fireEvent.click(screen.getByRole('button', { name: '刷新任务' }));
    await waitFor(() => expect(taskReads().filter((p) => p === tree)).toHaveLength(2));
    await expandFullStatement('off-page');
    expect(screen.getByRole('region', { name: /off-page · 冻结命题/ })).toHaveTextContent('Full off-page');
    expect(taskReads().filter((p) => p === summary)).toHaveLength(1);
    fireEvent.click(screen.getByRole('tab', { name: '草稿验证' }));
    expect(await screen.findByLabelText(/草稿 Lean 代码/)).toHaveValue('unsaved test draft');
  });

  it('keeps sibling requests and rendered rows mounted while their parent page is revalidated', async () => {
    const delayed = deferred<TreePage>();
    const parent = deferred<TreePage>();
    const original = reads.taskNodes;
    let pendingSibling: AbortSignal | undefined;
    let pendingParent = false;
    let replan = false;
    vi.spyOn(reads, 'taskNodes').mockImplementation((api, task, scope, after, signal) => {
      if (scope.parent_node_id === 'right') {
        pendingSibling = signal;
        return delayed.promise;
      }
      if (scope.parent_node_id === 'root' && replan) {
        pendingParent = true;
        return parent.promise;
      }
      return original(api, task, scope, after, signal);
    });
    open({
      [branch('left')]: () => replan ? page([]) : page([row('stale', 'left')], 'old'),
      [branch('left', 'old')]: { status: 409, body: { error: 'cursor expired' } },
    });
    const rightRow = await screen.findByText('Preview right');
    toggle('right');
    toggle('left');
    await screen.findByText('Preview stale');
    replan = true;
    fireEvent.click(pager('left', '下一页'));
    await waitFor(() => expect(pendingParent).toBe(true));
    expect(rightRow).toBeInTheDocument();
    expect(pendingSibling?.aborted).toBe(false);
    await act(async () => parent.resolve(page([row('left', 'root'), right]).body));
    await act(async () => delayed.resolve(page([row('valid', 'right')]).body));
    expect(rightRow).toBeInTheDocument();
    expect(screen.getByText('Preview valid')).toBeVisible();
  });

  it('does not re-read or reformat the page on a same-identity health poll', async () => {
    const intervals = vi.spyOn(window, 'setInterval');
    const previews = vi.spyOn(treeUtils, 'statementFirstLine');
    const { taskReads } = open({
      [path('right')]: segment([right, root]),
      [`${nodes}/right`]: detail(right),
    });
    await screen.findByText('Preview right');
    const poll = intervals.mock.calls.find(([, delay]) => delay === POLL_INTERVAL_MS)?.[0];
    if (typeof poll !== 'function') throw new Error('Missing health timer');
    previews.mockClear();
    await act(async () => { poll(); });
    expect(taskReads()).toEqual([tree, branch('root')]);
    expect(previews).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('Preview right'));
    await expandFullStatement('right');
    expect(previews.mock.calls.map(([line]) => line)).toEqual(['Preview right']);
  });

  it('keeps an acknowledged policy in both paged and editor views if revalidation fails', async () => {
    const initial = { ...overview, pending_proposals: [], co_planners: ['lin'] };
    const offline = { status: 503, body: { error: 'offline' } };
    let saved = false;
    open({
      '/api/health': { body: { ok: true, role: 'planner', roles: ['planner'], member_id: 'Planner' } },
      [tree]: () => saved ? offline : { body: initial },
      [`${base}?include_proofs=0`]: () => saved ? offline : { body: { ...initial, nodes: [] } },
      [`POST ${base}/policy`]: () => {
        saved = true;
        return { body: { co_planners: ['lin', 'bob'], dispatch_enabled: false } };
      },
    }, '?tab=proposals');
    const coPlanners = await screen.findByLabelText(/协作 Planner/);
    fireEvent.change(coPlanners, { target: { value: 'lin, bob' } });
    fireEvent.click(screen.getByRole('switch', { name: /允许派发此任务/ }));
    fireEvent.click(screen.getByRole('button', { name: '保存任务策略' }));
    await screen.findByText(/任务刷新失败/);
    const hero = screen.getByRole('region', { name: '任务概览' });
    expect(hero).toHaveTextContent('协作：lin、bob');
    expect(hero).toHaveTextContent('已停派');
    expect(coPlanners).toHaveValue('lin, bob');
    fireEvent.click(screen.getByRole('tab', { name: /证明树/ }));
    await screen.findByText('Preview left');
    expect(hero).toHaveTextContent('协作：lin、bob');
  });

  it.each([
    [{ body: { ...overview, root: null, counts: { ...overview.counts, ALL: 0 } } }, /该任务暂无证明节点/],
    [{ status: 503, body: { error: 'unavailable' } }, /无法加载任务/],
  ] as const)('stops after the overview for an empty or unavailable tree (%#)', async (response, message) => {
    const { taskReads } = open({ [tree]: response });
    await screen.findByText(message);
    expect(taskReads()).toEqual([tree]);
  });
});

describe('task tree Host compatibility and incomplete-response guards', () => {
  it('uses only legacy reads on a Host without the capability flag', async () => {
    const { taskReads } = open({
      '/api/web/bootstrap': { body: { github_enabled: false } },
      '/api/tasks': { body: [overview] },
      [base + '?include_proofs=0']: {
        body: { ...overview, nodes: [root, left].map(n => ({ ...n, depends_on: [] })) },
      },
      [nodes + '/root']: detail(root),
      [nodes + '/left']: detail(left),
    }, '?node=left');
    await screen.findByText('Preview left');
    expect(taskReads()).toContain(base + '?include_proofs=0');
    expect(taskReads().some(p => p.includes('/tree') || p.includes('/path?') || p.includes('/nodes?'))).toBe(false);
  });

  it('does not restore a previously visible branch from memory after a forbidden refresh', async () => {
    let denied = false;
    const { taskReads } = open({
      [branch('left')]: () => denied ? { status: 403, body: { error: 'no task access' } } :
        page([row('previously-visible', 'left')]),
    });
    await screen.findByText('left');
    toggle('left');
    await screen.findByText('Preview previously-visible');
    denied = true;
    fireEvent.click(pager('left', '刷新'));
    await screen.findByText(/读取节点失败/);
    expect(screen.queryByText('Preview previously-visible')).toBeNull();
    toggle('left', false);
    toggle('left');
    await screen.findByText(/读取节点失败/);
    expect(screen.queryByText('Preview previously-visible')).toBeNull();
    expect(taskReads().filter(path => path === branch('left'))).toHaveLength(3);
  });

  it('rejects a disconnected deep-link path before requesting the wrong detail', async () => {
    const item = row('deep', 'expected');
    const { taskReads } = open({
      [path('deep')]: segment([item, row('wrong-parent', 'root'), root]),
      [nodes + '/deep']: detail(item),
    }, '?node=deep');
    await screen.findByText(/读取节点路径失败/);
    expect(screen.queryByText('wrong-parent')).toBeNull();
    expect(taskReads()).not.toContain(nodes + '/deep');
  });

  it('keeps the committed page when a server returns a previously used next cursor', async () => {
    const { taskReads } = open({
      [branch('root', 'r1')]: page([row('uncommitted', 'root')], 'r1'),
    });
    await screen.findByText('left');
    fireEvent.click(pager('root', '下一页'));
    await screen.findByText(/读取节点失败/);
    expect(screen.queryByText('Preview uncommitted')).toBeNull();
    expect(screen.getByText('Preview left')).toBeVisible();
    expect(taskReads().filter(p => p === branch('root', 'r1'))).toHaveLength(1);
  });

  it('rejects unrelated rows on one branch but allows shared children', async () => {
    open({ [branch('left')]: page([row('stray', 'right')]) });
    await screen.findByText('left');
    toggle('left');
    await screen.findByText(/读取节点失败/);
    expect(screen.queryByText('Preview stray')).toBeNull();
  });
});

describe('VERIFYING locks in the paged and legacy workbench', () => {
  // Counts from the isolated #1355 + #1377 + #1356 PG experiment; IDs are synthetic.
  const counts = { ALL: 3, DECOMPOSED: 1, FAILED_HISTORY: 0, LEASED: 0, NEEDS_REPLAN: 0,
    OPEN: 1, PAUSED: 0, VERIFIED: 0, VERIFYING: 1 };
  const pending = { ...row('waiting', 'root'), status: 'VERIFYING' };
  const free = row('free', 'root');
  const head = { ...overview, counts, total_leaves: 2, verified_leaves: 0, open_nodes: 1,
    leased_nodes: 0, needs_replan_nodes: 0, paused_count: 0 };
  const query = nodes + '?status=VERIFYING&limit=50';
  const filter = () => screen.getByRole('button', { name: /^核验中/ });

  it('shows and filters the lock without treating it as OPEN, LEASED or VERIFIED', async () => {
    const { taskReads } = open({
      [tree]: { body: head },
      [branch('root')]: page([pending, free]),
      [query]: page([{ ...pending, ancestor_ids: ['root'] }]),
      [path('waiting')]: segment([pending, root]),
      [nodes + '/waiting']: detail(pending),
    }, '?node=waiting');
    const rowButton = (await screen.findByText('Preview waiting')).closest('button')!;
    expect(rowButton).toHaveTextContent('核验中');
    expect(rowButton).not.toHaveTextContent('待认领');
    const hero = screen.getByRole('region', {name: '任务概览'});
    expect(hero).toHaveTextContent('待认领 1');
    expect(hero).toHaveTextContent('证明中 0');
    expect(hero).toHaveTextContent('核验中 1');
    expect(hero).toHaveTextContent('0 / 2');
    expect(filter()).toHaveTextContent('1');
    const aside = await screen.findByRole('complementary', {name: '节点详检 waiting'});
    expect(aside).toHaveTextContent('原题保持锁定，核验结束前不可认领');
    expect(aside).not.toHaveTextContent('当前无活跃租约');
    expect(aside).not.toHaveTextContent('强制释放租约');
    expect(aside).not.toHaveTextContent('重规划节点');
    fireEvent.click(filter());
    await waitFor(() => expect(taskReads()).toContain(query));
    await screen.findByText('第 1 页 · 本页 1 条');
    expect(screen.queryByText('Preview free')).toBeNull();
    expect(screen.getByText('Preview waiting')).toBeVisible();
  });

  it('uses the newer verification lock when the selected path still showed a lease', async () => {
    const prior = { ...pending, status: 'LEASED', claimed_by: 'OldHolder', lease_epoch: 2 };
    open({
      [tree]: { body: head },
      [branch('root')]: page([{ ...pending, claimed_by: 'OldHolder' }, free]),
      [path('waiting')]: segment([prior, root]),
      [nodes + '/waiting']: detail(pending),
    }, '?node=waiting');
    const aside = await screen.findByRole('complementary', {name: '节点详检 waiting'});
    await within(aside).findByText(/原题保持锁定/);
    expect(aside).not.toHaveTextContent('OldHolder');
    expect(aside).not.toHaveTextContent('强制释放租约');
    expect(aside).not.toHaveTextContent('当前无活跃租约');
    expect((await screen.findByText('Preview waiting')).closest('button')).not.toHaveTextContent('OldHolder');
  });

  it('treats an explicit zero as supported, then drops the selection if an older Host replaces it', async () => {
    const settled = { ...head, counts: { ...counts, VERIFYING: 0, VERIFIED: 1 }, verified_leaves: 1 };
    let previous = false;
    const { taskReads } = open({
      [tree]: () => ({ body: previous ? overview : settled }),
      [branch('root')]: page([free]),
      [query]: page([]),
    });
    await screen.findByText('Preview free');
    expect(filter()).toHaveTextContent('0');
    fireEvent.click(filter());
    await screen.findByText('没有匹配当前筛选条件的节点');
    previous = true;
    fireEvent(document, new Event('visibilitychange'));
    await waitFor(() => expect(screen.queryByRole('button', {name: /^核验中/})).toBeNull());
    expect(await screen.findByText('Preview free')).toBeVisible();
    expect(taskReads().filter(p => p === query)).toHaveLength(1);
  });

  it('keeps the old paged host free of unsupported filters and guessed counts', async () => {
    const { taskReads } = open();
    await screen.findByText('Preview left');
    expect(screen.queryByRole('button', { name: /^核验中/ })).toBeNull();
    expect(screen.getByRole('region',{name:'任务概览'})).not.toHaveTextContent('核验中');
    expect(taskReads()).toEqual([tree, branch('root')]);
  });

  it('filters locally when a legacy full list contains a verification lock', async () => {
    const { taskReads } = open({
      '/api/web/bootstrap': { body: { github_enabled: false } },
      '/api/tasks': { body: [head] },
      [base + '?include_proofs=0']: {
        body: { ...head, nodes: [root, pending, free].map(n => ({ ...n, depends_on: [] })) },
      },
      [nodes + '/root']: detail(root),
    });
    await screen.findByText('Preview waiting');
    expect(filter()).toHaveTextContent('1');
    fireEvent.click(filter());
    expect(screen.queryByText('Preview free')).toBeNull();
    expect(screen.getByText('Preview waiting')).toBeVisible();
    expect(taskReads().some(p => p.includes('/nodes?'))).toBe(false);
  });

  it('obeys Retry-After on HTTP 429 during manual paging and re-enables retry after cooldown (#291)', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-12-30T00:30:00Z'));
      let pageTwoAttempts = 0;
      open({
        [branch('root')]: page([left], 'cursor-p2'),
        [branch('root', 'cursor-p2')]: () => {
          pageTwoAttempts += 1;
          if (pageTwoAttempts === 1) {
            return {
              status: 429,
              headers: { 'Retry-After': '4' },
              body: { error: 'query rate limit exceeded', retry_after_seconds: 4 },
            };
          }
          return page([right]);
        },
      });

      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(screen.getByText('Preview left')).toBeVisible();

      const pager = screen.getByRole('group', { name: 'root 的子节点分页' });
      fireEvent.click(within(pager).getByRole('button', { name: '下一页' }));
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });

      const alert = screen.getByRole('alert');
      expect(alert).toHaveTextContent('429');
      expect(alert).toHaveTextContent('4 秒后');
      expect(within(alert).getByRole('button', { name: /请等待 4 秒后重试/ })).toBeDisabled();
      expect(within(pager).getByRole('button', { name: '下一页' })).toBeDisabled();

      // Advance past Retry-After cooldown -> retry button unlocks and succeeds.
      await act(async () => {
        vi.advanceTimersByTime(4_000);
      });
      const retryBtn = within(alert).getByRole('button', { name: '重试' });
      expect(retryBtn).toBeEnabled();
      fireEvent.click(retryBtn);
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(screen.getByText('Preview right')).toBeVisible();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('STAGED first-proof siblings on the workbench route', () => {
  const waiting = { ...row('sibling', 'root'), status: 'STAGED', leaf_check: 'STAGED' };
  const kept = { ...row('retained', 'root'), status: 'VERIFYING' };
  const head = {
    ...overview, total_leaves: 2, verified_leaves: 0, open_nodes: 0, leased_nodes: 0,
    needs_replan_nodes: 0, paused_count: 0,
    counts: { ALL: 3, OPEN: 0, DECOMPOSED: 1, LEASED: 0, NEEDS_REPLAN: 0,
      PAUSED: 0, VERIFIED: 0, VERIFYING: 1, STAGED: 1 },
  };
  const query = nodes + '?status=STAGED&limit=50';
  const filter = () => screen.queryByRole('button', { name: /^等待首证/ });
  const admin = { body: { ok: true, role: 'admin', roles: ['admin'], member_id: 'Planner' } };
  const common = {
    [tree]: { body: head },
    [branch('root')]: page([kept, waiting]),
    [path('sibling')]: segment([waiting, root]),
    [nodes + '/sibling']: detail(waiting),
    [query]: page([{ ...waiting, ancestor_ids: ['root'] }]),
  };

  it('counts STAGED separately and filters by status without exposing management or lease actions', async () => {
    const old = { ...waiting, claimed_by: 'ExpiredHolder', lease_epoch: 1 };
    const { taskReads } = open({
      ...common, '/api/health': admin,
      [branch('root')]: page([kept, old]),
      [path('sibling')]: segment([{ ...old, status: 'LEASED' }, root]),
    }, '?node=sibling');
    const button = (await screen.findByText('Preview sibling')).closest('button');
    expect(button).toHaveTextContent('等待首证');
    expect(button).not.toHaveTextContent(/ExpiredHolder|待认领/);
    const hero = screen.getByRole('region', { name: '任务概览' });
    for (const text of ['等待首证 1', '核验中 1', '待认领 0', '证明中 0', '0 / 2']) {
      expect(hero).toHaveTextContent(text);
    }
    const aside = await screen.findByRole('complementary', { name: '节点详检 sibling' });
    await within(aside).findByText(/本节点暂存，不可认领/);
    expect(aside).not.toHaveTextContent(/ExpiredHolder|强制释放租约|重规划节点|交接节点/);
    expect(within(aside).queryByRole('button', { name: '草稿验证' })).toBeNull();
    expect(filter()).toHaveTextContent('1');
    fireEvent.click(filter()!);
    await screen.findByText('第 1 页 · 本页 1 条');
    expect(taskReads()).toContain(query);
    expect(screen.queryByText('Preview retained')).toBeNull();
  });

  it('never requests the STAGED filter from a legacy paged server that omits its count', async () => {
    const { taskReads } = open({ ...common, [tree]: { body: { ...head, counts: { ...head.counts, STAGED: undefined } } } });
    expect((await screen.findByText('Preview sibling')).closest('button')).toHaveTextContent('等待首证');
    expect(filter()).toBeNull();
    expect(taskReads()).not.toContain(query);
  });

  it('uses local counts and keeps draft submission and claim locked on a complete list', async () => {
    const { taskReads } = open({
      '/api/web/bootstrap': { body: { github_enabled: false } },
      '/api/tasks': { body: [head] },
      [base + '?include_proofs=0']: {
        body: { ...head, nodes: [root, kept, waiting].map(n => ({ ...n, depends_on: [] })) },
      },
      [nodes + '/sibling']: detail(waiting),
    }, '?node=sibling');
    await screen.findByText('Preview sibling');
    expect(filter()).toHaveTextContent('1');
    fireEvent.click(filter()!);
    expect(screen.queryByText('Preview retained')).toBeNull();
    expect(taskReads()).not.toContain(query);
    fireEvent.click(screen.getByRole('tab', { name: '草稿验证' }));
    expect(await screen.findByLabelText(/目标节点/)).toHaveValue('sibling');
    expect(screen.getByRole('button', { name: '提交草稿验证' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: '认领此节点' })).toBeNull();
    expect(screen.getByText(/本节点暂存，不可认领/)).toBeVisible();
  });

  it('on retained proof success exposes the sibling only after Host reports OPEN', async () => {
    let settled = false;
    const released = row('sibling', 'root');
    const verified = { ...kept, status: 'VERIFIED' };
    const { taskReads } = open({
      ...common,
      [tree]: () => ({ body: settled ? {
        ...head, open_nodes: 1, verified_leaves: 1,
        counts: { ...head.counts, STAGED: undefined, OPEN: 1, VERIFIED: 1, VERIFYING: 0 },
      } : head }),
      [query]: () => page(settled ? [] : [{ ...waiting, ancestor_ids: ['root'] }]),
      [branch('root')]: () => page(settled ? [verified, released] : [kept, waiting]),
      [path('sibling')]: () => segment([settled ? released : waiting, root]),
      [nodes + '/sibling']: () => detail(settled ? released : waiting),
    }, '?node=sibling');
    await screen.findByText(/本节点暂存，不可认领/);
    fireEvent.click(filter()!);
    await screen.findByText('第 1 页 · 本页 1 条');
    settled = true;
    fireEvent.click(screen.getByRole('button', { name: '刷新任务' }));
    await waitFor(() => expect(filter()).toBeNull());
    await waitFor(() => expect(screen.getByText('Preview sibling').closest('button')).toHaveTextContent('待认领'));
    expect(screen.getByRole('region', { name: '任务概览' })).toHaveTextContent('待认领 1');
    expect(screen.getByRole('region', { name: '任务概览' })).toHaveTextContent('1 / 2');
    // Manual refresh revalidates the active page alongside the overview. Once
    // the overview drops STAGED, the next refresh must use the root scope.
    const offset = taskReads().length;
    fireEvent.click(screen.getByRole('button', { name: '刷新任务' }));
    await waitFor(() => expect(taskReads().slice(offset)).toContain(branch('root')));
    expect(taskReads().slice(offset)).not.toContain(query);
  });

  it('recovers the next parent version after a failed first proof without opening its pruned siblings', async () => {
    let failed = false;
    const reopened = { ...row('root', null), version: root.version + 1 };
    open({
      ...common,
      [tree]: () => ({ body: failed ? {
        ...head, root: reopened, total_leaves: 1, open_nodes: 1,
        counts: { ...head.counts, STAGED: undefined, ALL: 1, OPEN: 1, DECOMPOSED: 0, VERIFYING: 0 },
      } : head }),
      [path('sibling')]: () => failed ? { status: 404, body: { error: 'pruned' } } : segment([waiting, root]),
      [path('root')]: segment([reopened]),
      [nodes + '/root']: detail(reopened),
    }, '?node=sibling');
    await screen.findByText(/本节点暂存，不可认领/);
    failed = true;
    fireEvent.click(screen.getByRole('button', { name: '刷新任务' }));
    await screen.findByText('节点 sibling 不存在或已剪枝。');
    expect(screen.queryByText('Preview sibling')).toBeNull();
    expect(screen.queryByText('Preview retained')).toBeNull();
    expect(filter()).toBeNull();
    expect(screen.getByRole('region', { name: '任务概览' })).toHaveTextContent('待认领 1');
    fireEvent.click(screen.getByText('Preview root'));
    const aside = await screen.findByRole('complementary', { name: '节点详检 root' });
    expect(aside).toHaveTextContent('v2');
    expect(aside).toHaveTextContent('待认领');
  });

  it.each([['OPEN', '待认领'], ['LEASED', '证明中']])(
    'uses %s from the newer detail without carrying over any staged-path lease',
    async (status, label) => {
      const oldPath = { ...waiting, claimed_by: 'ExpiredHolder', lease_epoch: 7 };
      open({
        ...common, '/api/health': admin,
        [path('sibling')]: segment([oldPath, root]),
        [nodes + '/sibling']: detail({ ...row('sibling', 'root'), status }),
      }, '?node=sibling');
      const aside = await screen.findByRole('complementary', { name: '节点详检 sibling' });
      await waitFor(() => expect(aside).toHaveTextContent(label));
      expect(aside).not.toHaveTextContent(/等待首证|ExpiredHolder|本节点暂存/);
      const release = within(aside).queryByRole('button', { name: '强制释放租约' });
      if (status === 'LEASED') expect(release).toBeDisabled();
      else expect(release).toBeNull();
    },
  );

  it.each(['强制释放租约', '暂停派发'])('warns that %s on the retained lease can roll back the split', async (action) => {
    const retained = { ...kept, status: 'LEASED', claimed_by: 'Member', lease_epoch: 4 };
    open({
      ...common, '/api/health': admin,
      [tree]: { body: { ...head, leased_nodes: 1, counts: { ...head.counts, VERIFYING: 0, LEASED: 1 } } },
      [branch('root')]: page([retained, waiting]),
      [path('retained')]: segment([retained, root]),
      [nodes + '/retained']: detail(retained),
    }, '?node=retained');
    const aside = await screen.findByRole('complementary', { name: '节点详检 retained' });
    fireEvent.click(await within(aside).findByRole('button', { name: action }));
    const dialog = await screen.findByRole('dialog');
    if (action === '暂停派发') {
      expect(dialog).not.toHaveTextContent('拆分回滚');
      fireEvent.click(within(dialog).getByRole('switch'));
    }
    expect(dialog).toHaveTextContent(/首证.*拆分回滚.*父节点/);
    expect(dialog).not.toHaveTextContent('重新变为待认领');
  });

  it.each(['设置数学指引', '调整路由档位', '暂停派发', '复核反例', '重规划节点', '强制释放租约'])(
    'cancels stale %s actions when a retained lease becomes STAGED mid-dialog',
    async (action) => {
      const leased = {
        ...kept, status: 'LEASED', claimed_by: 'Member', lease_epoch: 4,
        count_counterexamples: [{
          failure_id: 1, disposition: 'PENDING', instance: 'n=2',
          lhs_lower_bound: '2', rhs_upper_bound: '1', reproduction: 'demo',
        }],
      };
      let retained = leased;
      const { taskReads } = open({
        '/api/web/bootstrap': { body: { github_enabled: false } },
        '/api/health': admin,
        '/api/tasks': { body: [head] },
        [base + '?include_proofs=0']: () => ({
          body: { ...head, nodes: [root, retained, waiting].map(n => ({ ...n, depends_on: [] })) },
        }),
        [nodes + '/retained']: () => detail(retained),
      }, '?node=retained');
      const aside = await screen.findByRole('complementary', { name: '节点详检 retained' });
      await within(aside).findByRole('button', { name: '设置数学指引' });
      const refresh = screen.getByRole('button', { name: '刷新任务' });
      fireEvent.click(within(aside).getByRole('button', { name: action }));
      const dialog = await screen.findByRole('dialog');
      retained = { ...leased, status: 'STAGED' };
      fireEvent.click(refresh);
      await within(aside).findByText(/本节点暂存，不可认领/);
      if (action === '强制释放租约') {
        fireEvent.click(within(dialog).getByRole('button', { name: '确认强制释放' }));
        await screen.findByText(/节点状态已变化，未执行释放/);
        expect(taskReads()).not.toContain(nodes + '/retained/release');
      }
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      retained = leased;
      fireEvent.click(refresh);
      await within(aside).findByRole('button', { name: '设置数学指引' });
      expect(screen.queryByRole('dialog')).toBeNull();
    },
  );

  it('explains a pending retained child when changing routing without reporting a stale lease', async () => {
    open({
      ...common, '/api/health': admin,
      [path('root')]: segment([root]),
      [nodes + '/root']: detail(root),
      ['POST ' + nodes + '/root/routing']: { status: 409, body: { error: 'FIRST_PROOF_PENDING: wait for rollback' } },
    }, '?node=root');
    const aside = await screen.findByRole('complementary', { name: '节点详检 root' });
    fireEvent.click(await within(aside).findByRole('button', { name: '调整路由档位' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: '保存路由' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(/等待首证.*拆分回滚.*刷新任务/);
    expect(dialog).not.toHaveTextContent(/重新确认租约|重规划|FIRST_PROOF_PENDING/);
  });

  it('explains FIRST_PROOF_PENDING for a parent replan and never auto-retries the write', async () => {
    let writes = 0;
    open({
      ...common, '/api/health': admin,
      [path('root')]: segment([root]),
      [nodes + '/root']: detail(root),
      'POST /mcp': () => {
        writes += 1;
        return { body: { jsonrpc: '2.0', id: 1, result: {
          isError: true, content: [{ type: 'text', text: 'FIRST_PROOF_PENDING: wait for rollback' }],
        } } };
      },
    }, '?node=root');
    const aside = await screen.findByRole('complementary', { name: '节点详检 root' });
    const replan = within(aside).getByRole('button', { name: '重规划节点' });
    await waitFor(() => expect(replan).toBeEnabled());
    fireEvent.click(replan);
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: '执行重规划' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(/等待首证.*拆分回滚.*刷新任务/);
    expect(writes).toBe(1);
    expect(screen.queryByText(/重规划已提交/)).toBeNull();
  });

  it('uses lightweight view=editor, view=switcher, on-demand draft node detail, and caps >300 select options', async () => {
    const bulkTasks = Array.from({ length: 420 }, (_, i) => ({
      task_id: i === 0 ? taskId : `T-bulk-${i}`,
      module_name: i === 419 ? 'Conjectures.TargetTail' : `Conjectures.Bulk.M${i}`,
    }));
    const bulkEditorNodes = Array.from({ length: 450 }, (_, i) => ({
      node_id: i === 449 ? 'leaf_tail_target' : `node_${i}`,
      version: 1,
      status: i === 0 ? 'LEASED' : 'OPEN',
      ...(i === 0
        ? {
            claimed_by: 'Member:cli',
            draft_lease_matches: true,
            lease_epoch: 3,
            lease_expires_at: Math.floor(Date.now() / 1000) + 3600,
          }
        : {}),
    }));
    const { taskReads } = open(
      {
        '/api/web/bootstrap': {
          body: {
            github_enabled: false,
            remote_verifier: true,
            capabilities: ['tasks', 'mcp'],
            task_tree_pages: true,
            task_editor_index: true,
            task_switcher: true,
          },
        },
        [`${tree}?view=editor`]: {
          body: { task_id: taskId, server_time: Math.floor(Date.now() / 1000), nodes: bulkEditorNodes },
        },
        '/api/tasks?view=switcher': { body: bulkTasks },
        [`${nodes}/node_0`]: {
          body: {
            task_id: taskId,
            node_id: 'node_0',
            version: 1,
            status: 'LEASED',
            statement: 'theorem leased_head_goal : True',
            depends_on: [],
            imports: [],
          },
        },
        [`${nodes}/leaf_tail_target`]: {
          body: {
            task_id: taskId,
            node_id: 'leaf_tail_target',
            version: 1,
            status: 'OPEN',
            statement: 'theorem tail_target_goal : 1 + 1 = 2',
            depends_on: [],
            imports: [],
          },
        },
      },
      '?tab=draft',
    );

    expect(await screen.findByText(/leased_head_goal/)).toBeVisible();
    expect(taskReads()).not.toContain(`${base}?include_proofs=0`);
    expect(taskReads()).toContain(`${tree}?view=editor`);
    expect(taskReads()).toContain(`${nodes}/node_0`);

    const draftSelect = screen.getByLabelText('目标节点 *') as HTMLSelectElement;
    expect(draftSelect.options.length).toBe(50);
    fireEvent.change(screen.getByLabelText('搜索目标节点 *'), { target: { value: 'leaf_tail_target' } });
    await waitFor(() =>
      expect(Array.from(draftSelect.options).some((opt) => opt.value === 'leaf_tail_target')).toBe(true),
    );
    fireEvent.change(draftSelect, { target: { value: 'leaf_tail_target' } });
    expect(await screen.findByText(/tail_target_goal/)).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: '快速切换任务' }));
    const switcherSelect = (await screen.findByRole('combobox', { name: '快速切换任务' })) as HTMLSelectElement;
    expect(taskReads()).toContain('/api/tasks?view=switcher');
    expect(taskReads()).not.toContain('/api/tasks');
    expect(switcherSelect.options.length).toBe(300);
    fireEvent.change(screen.getByLabelText('筛选切换任务'), { target: { value: 'TargetTail' } });
    await waitFor(() =>
      expect(Array.from(switcherSelect.options).some((opt) => opt.value === 'T-bulk-419')).toBe(true),
    );
  });

  it('verifies draft node detail task_id + node_id + version, refreshes stale editor index, and surfaces detail read errors with retry', async () => {
    let editorVersion = 1;
    let failLeafDetail = true;
    const leaseExpiry = Math.floor(Date.now() / 1000) + 3600;
    const { taskReads } = open(
      {
        '/api/web/bootstrap': {
          body: {
            github_enabled: false,
            remote_verifier: true,
            capabilities: ['tasks', 'mcp'],
            task_tree_pages: true,
            task_editor_index: true,
            task_switcher: true,
          },
        },
        [`${tree}?view=editor`]: () => {
          const currentVersion = editorVersion;
          // Advance the server index right after the initial v1 read so the automatic refresh resolves v2.
          editorVersion = 2;
          return {
            body: {
              task_id: taskId,
              server_time: Math.floor(Date.now() / 1000),
              nodes: [
                {
                  node_id: 'node_0',
                  version: currentVersion,
                  status: 'LEASED',
                  claimed_by: 'Member:cli',
                  draft_lease_matches: true,
                  lease_epoch: currentVersion === 1 ? 3 : 4,
                  lease_expires_at: leaseExpiry,
                },
                {
                  node_id: 'node_err',
                  version: 1,
                  status: 'OPEN',
                },
              ],
            },
          };
        },
        [`${nodes}/node_0`]: () => ({
          body: {
            task_id: taskId,
            node_id: 'node_0',
            version: 2,
            status: 'LEASED',
            statement: 'theorem node_0_v2_statement : 2 + 2 = 4',
            depends_on: [],
            imports: [],
          },
        }),
        [`${nodes}/node_err`]: () => {
          if (failLeafDetail) {
            return { status: 502, body: { error: 'node detail upstream timeout' } };
          }
          return {
            body: {
              task_id: taskId,
              node_id: 'node_err',
              version: 1,
              status: 'OPEN',
              statement: 'theorem node_err_recovered : True',
              depends_on: [],
              imports: [],
            },
          };
        },
      },
      '?tab=draft',
    );

    // Initial v1 editor index detects v2 detail mismatch, triggers view=editor refresh, and then displays v2 cleanly.
    expect(await screen.findByText(/node_0_v2_statement/)).toBeVisible();
    expect(taskReads().filter((p) => p === `${tree}?view=editor`).length).toBeGreaterThanOrEqual(2);

    // Selecting node_err when detail read fails must show an explicit alert and retry button (never silently empty).
    fireEvent.change(screen.getByLabelText('目标节点 *'), { target: { value: 'node_err' } });
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('读取目标节点冻结命题失败');
    expect(alert).toHaveTextContent('node detail upstream timeout');

    failLeafDetail = false;
    fireEvent.click(within(alert).getByRole('button', { name: '重试读取命题' }));
    expect(await screen.findByText(/node_err_recovered/)).toBeVisible();
  });

  it('clears leftover select filters when a >300 node/task list shrinks back to <=300 after refresh', async () => {
    let shrink = false;
    open(
      {
        '/api/web/bootstrap': {
          body: {
            github_enabled: false,
            remote_verifier: true,
            capabilities: ['tasks', 'mcp'],
            task_tree_pages: true,
            task_editor_index: true,
            task_switcher: true,
          },
        },
        [`${tree}?view=editor`]: () => ({
          body: {
            task_id: taskId,
            server_time: Math.floor(Date.now() / 1000),
            nodes: Array.from({ length: shrink ? 12 : 340 }, (_, i) => ({
              node_id: i === 0 ? 'keep_only_target' : `small_node_${i}`,
              version: 1,
              status: 'OPEN',
            })),
          },
        }),
        '/api/tasks?view=switcher': () => ({
          body: Array.from({ length: shrink ? 8 : 320 }, (_, i) => ({
            task_id: i === 0 ? taskId : `T-shrink-${i}`,
            module_name: i === 1 ? 'Conjectures.OnlyMatch' : `Conjectures.Other.${i}`,
          })),
        }),
        [`${nodes}/keep_only_target`]: {
          body: {
            task_id: taskId,
            node_id: 'keep_only_target',
            version: 1,
            status: 'OPEN',
            statement: 'theorem keep_only_goal : True',
            depends_on: [],
            imports: [],
          },
        },
      },
      '?tab=draft',
    );

    expect(await screen.findByText(/keep_only_goal/)).toBeVisible();
    fireEvent.change(screen.getByLabelText('搜索目标节点 *'), { target: { value: 'keep_only_target' } });
    const draftSelect = screen.getByLabelText('目标节点 *') as HTMLSelectElement;
    await waitFor(() => expect(draftSelect.options.length).toBe(1));

    fireEvent.click(screen.getByRole('button', { name: '快速切换任务' }));
    const switcherSelect = (await screen.findByRole('combobox', { name: '快速切换任务' })) as HTMLSelectElement;
    fireEvent.change(screen.getByLabelText('筛选切换任务'), { target: { value: 'OnlyMatch' } });
    await waitFor(() => expect(switcherSelect.options.length).toBe(2));

    // Shrink both lists below 300 and refresh: filter inputs disappear AND all items become selectable again.
    shrink = true;
    fireEvent.click(screen.getByRole('button', { name: '刷新任务' }));
    await waitFor(() => {
      expect(screen.queryByLabelText('搜索目标节点 *')).not.toBeInTheDocument();
      expect(screen.queryByLabelText('筛选切换任务')).not.toBeInTheDocument();
      expect((screen.getByLabelText('目标节点 *') as HTMLSelectElement).options.length).toBe(12);
      expect((screen.getByRole('combobox', { name: '快速切换任务' }) as HTMLSelectElement).options.length).toBe(8);
    });
  });

  it('reuses directory cache on first switcher open and fetches lightweight /api/tasks?view=switcher on explicit refresh', async () => {
    let remoteUpdated = false;
    const { taskReads } = open(
      {
        '/api/web/bootstrap': {
          body: {
            github_enabled: false,
            remote_verifier: true,
            capabilities: ['tasks', 'mcp'],
            task_tree_pages: true,
            task_editor_index: true,
            task_switcher: true,
          },
        },
        '/api/tasks': {
          body: [
            head,
            { ...head, task_id: 'T-peer-1', module_name: 'Conjectures.Peer.Initial' },
          ],
        },
        '/api/tasks?view=switcher': () => ({
          body: remoteUpdated
            ? [
                { task_id: taskId, module_name: head.module_name },
                { task_id: 'T-peer-1', module_name: 'Conjectures.Peer.Renamed' },
                { task_id: 'T-peer-2', module_name: 'Conjectures.Peer.NewlyCreated' },
              ]
            : [
                { task_id: taskId, module_name: head.module_name },
                { task_id: 'T-peer-1', module_name: 'Conjectures.Peer.Initial' },
              ],
        }),
      },
      '',
      '/workbench',
    );

    // 1. Directory loads full /api/tasks once, then user enters task detail.
    const taskLink = await screen.findByRole('link', { name: head.module_name });
    expect(taskReads().filter((p) => p === '/api/tasks').length).toBe(1);
    fireEvent.click(taskLink);
    await screen.findByRole('heading', { level: 1, name: head.module_name });

    // 2. First open of quick switcher reuses cached directory with 0 extra network requests.
    fireEvent.click(screen.getByRole('button', { name: '快速切换任务' }));
    const switcherSelect = (await screen.findByRole('combobox', { name: '快速切换任务' })) as HTMLSelectElement;
    expect(Array.from(switcherSelect.options).map((o) => o.textContent)).toContain(
      'Conjectures.Peer.Initial · T-peer-1',
    );
    expect(taskReads()).not.toContain('/api/tasks?view=switcher');
    expect(taskReads().filter((p) => p === '/api/tasks').length).toBe(1);

    // 3. Another member renames T-peer-1 and creates T-peer-2; clicking refresh fetches lightweight view=switcher only.
    remoteUpdated = true;
    fireEvent.click(screen.getByRole('button', { name: '刷新任务' }));
    await waitFor(() => {
      const texts = Array.from(
        (screen.getByRole('combobox', { name: '快速切换任务' }) as HTMLSelectElement).options,
      ).map((o) => o.textContent);
      expect(texts).toContain('Conjectures.Peer.Renamed · T-peer-1');
      expect(texts).toContain('Conjectures.Peer.NewlyCreated · T-peer-2');
    });
    expect(taskReads().filter((p) => p === '/api/tasks?view=switcher').length).toBe(1);
    expect(taskReads().filter((p) => p === '/api/tasks').length).toBe(1);
  });
});
