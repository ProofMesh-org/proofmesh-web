import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { reads } from '../src/api/endpoints';
import type { TreeOverview, TreeRow } from '../src/api/taskTree';
import { ConfirmProvider, ToastProvider } from '../src/components/ui';
import { SessionProvider, useSession, writeStoredToken } from '../src/core/session';
import { WorkbenchPage } from '../src/pages/WorkbenchPage';
import { mockHost, type Route } from './helpers';

const id = 'T-projected';
const base = `/api/tasks/${id}`;
const tree = base + '/tree';
const index = tree + '?view=editor';
const summary = base + '?include_proofs=0';
const detailPath = base + '/nodes/leaf';
const path = detailPath + '/path?limit=50';
const switcher = '/api/tasks?view=switcher';
const page = (parent: string) => `${base}/nodes?parent_node_id=${parent}&limit=50`;
const row = (node_id: string, parent_node_id: string | null, has_children = false): TreeRow => ({
  node_id, parent_node_id, has_children, is_shared: false, version: 1,
  status: has_children ? 'DECOMPOSED' : 'OPEN', statement: 'Preview ' + node_id,
});
const root = row('root', null, true);
const leaf = row('leaf', 'root');
const header: TreeOverview = {
  task_id: id, module_name: 'Demo', owner_planner: 'Planner', tags: [],
  priority: 10, status: 'ACTIVE', dispatch_enabled: true, root,
  total_leaves: 1, verified_leaves: 0, open_nodes: 1, leased_nodes: 0,
  needs_replan_nodes: 0, paused_count: 0,
  counts: { ALL: 2, OPEN: 1, LEASED: 0, NEEDS_REPLAN: 0, DECOMPOSED: 1, VERIFIED: 0, PAUSED: 0 },
};
const rows = (items: TreeRow[]) => ({ body: { task_id: id, items, next_cursor: null } });
const detail = {
  ...leaf, task_id: id, depends_on: [], statement: 'ActualFrozenStatement', imports: [],
  planner_guidance: '', pause_reason: '', pause_category: '', verified_body: null, verified_helpers: null,
};
const editorRow = { node_id: 'leaf', status: 'OPEN', version: 1 };
const draft = '?tab=draft&node=leaf';

function mount(search: string, extra: Record<string, Route> = {}, capabilities = {}, controls?: React.ReactNode) {
  writeStoredToken('mock-planner');
  const { calls } = mockHost({
    '/api/web/bootstrap': { body: {
      github_enabled: false, task_tree_pages: true, task_editor_index: true, task_switcher: true,
      capabilities: ['mcp', 'planner'], remote_verifier: true, ...capabilities,
    } },
    '/api/health': { body: { ok: true, role: 'planner', roles: ['planner', 'prover'], member_id: 'Planner' } },
    [tree]: { body: header },
    [page('root')]: rows([leaf]),
    [path]: { body: { task_id: id, items: [leaf, root], next_parent_id: null } },
    [index]: { body: { task_id: id, nodes: [editorRow, { ...editorRow, node_id: 'other' }] } },
    [detailPath]: { body: detail },
    [summary]: { body: { ...header, nodes: [{ ...leaf, depends_on: [] }] } },
    '/api/tasks': { body: [header] },
    [switcher]: { body: [{ task_id: id, module_name: 'Demo' }] },
    ...extra,
  });
  const router = createMemoryRouter([{
    path: '/workbench/:taskId?',
    element: <SessionProvider>{controls}<ToastProvider><ConfirmProvider><WorkbenchPage /></ConfirmProvider></ToastProvider></SessionProvider>,
  }], { initialEntries: ['/workbench/' + id + search] });
  render(<RouterProvider router={router} />);
  return {
    router,
    get: () => calls.filter(c => c.method === 'GET' && c.path.startsWith('/api/tasks')).map(c => c.path),
    writes: () => calls.filter(c => c.method === 'POST'),
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe('workbench read projections', () => {
  it.each([
    ['legacy summary', summary, 403],
    ['paged overview', tree, 404],
    ['editor only', index, 403],
  ] as const)('keeps only local text and the leave guard when the %s rejects a refresh', async (_, endpoint, status) => {
    let denied = false;
    const data = endpoint === summary ? { ...header, nodes: [detail] } :
      endpoint === tree ? header : { task_id: id, nodes: [editorRow] };
    const { writes } = mount(draft, {
      [endpoint]: () => denied ? { status, body: { error: 'access denied' } } : { body: data },
      [base + '/notes?limit=50']: { body: { notes: [
        { note_id: 1, kind: 'proof_idea', content: 'private timeline text' },
      ] } },
    }, { task_tree_pages: endpoint !== summary });
    await screen.findByText(/ActualFrozenStatement/);
    const change = (label: RegExp, value: string) =>
      fireEvent.change(screen.getByLabelText(label), { target: { value } });
    change(/草稿 Lean 代码/, 'by exact keep_local');
    change(/辅助引理/, 'lemma keep_local : True := trivial');
    change(/额外导入/, 'Local.Import');
    fireEvent.click(screen.getByRole('tab', { name: /笔记与公告/ }));
    await screen.findByText('private timeline text');
    change(/关联节点/, 'leaf');
    change(/内容 \*/, 'my unpublished note');
    denied = true;
    fireEvent.click(screen.getByRole('button', { name: '刷新任务' }));
    const recovery = await screen.findByRole('region', { name: '本地未保存内容' });
    for (const text of ['by exact keep_local', 'lemma keep_local : True := trivial', 'Local.Import', 'my unpublished note']) {
      expect(within(recovery).getByText(text)).toBeVisible();
    }
    expect(within(recovery).getAllByRole('button', { name: /复制/ })).toHaveLength(4);
    expect(document.body).not.toHaveTextContent(/ActualFrozenStatement|private timeline text|认领此节点|提交草稿验证|发布笔记/);
    expect(screen.queryByLabelText(/草稿 Lean 代码/)).toBeNull();
    expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: /← 返回目录/ }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('未发布的笔记、Lean 草稿');
    fireEvent.click(within(dialog).getByText('留在任务'));
    denied = false;
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(await screen.findByLabelText(/内容 \*/)).toHaveValue('my unpublished note');
    expect(screen.getByLabelText(/关联节点/)).toHaveValue('leaf');
    fireEvent.click(screen.getByRole('tab', { name: '草稿验证' }));
    await screen.findByText(/ActualFrozenStatement/);
    expect(screen.getByLabelText(/草稿 Lean 代码/)).toHaveValue('by exact keep_local');
    expect(screen.getByLabelText(/辅助引理/)).toHaveValue('lemma keep_local : True := trivial');
    expect(screen.getByLabelText(/额外导入/)).toHaveValue('Local.Import');
    expect(writes()).toEqual([]);
  });

  it('withdraws summary notes and posting on a timeline denial, retaining the local note until a successful read', async () => {
    let status = 200;
    const { writes } = mount('?tab=notes', {
      [tree]: { body: { ...header, recent_notes: [{ note_id: 1, kind: 'proof_idea', content: 'older timeline' }] } },
      [base + '/notes?limit=50']: () => status === 200
        ? { body: { notes: [{ note_id: 2, kind: 'proof_idea', content: 'fresh timeline' }] } }
        : { status, body: { error: 'timeline failed' } },
    });
    await screen.findByText('fresh timeline');
    fireEvent.change(screen.getByLabelText(/内容 \*/), { target: { value: 'unpublished text' } });
    status = 403;
    fireEvent.click(screen.getByRole('button', { name: '刷新任务' }));
    await screen.findByText(/读取笔记失败/);
    for (const code of [503, 200]) {
      expect(document.body).not.toHaveTextContent(/fresh timeline|older timeline|发布笔记/);
      expect(screen.getByText('unpublished text')).toBeVisible();
      expect(screen.getByRole('button', { name: '复制未发布的笔记' })).toBeEnabled();
      expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(false);
      status = code;
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: '重试' })); });
    }
    expect(await screen.findByText('fresh timeline')).toBeVisible();
    expect(screen.getByLabelText(/内容 \*/)).toHaveValue('unpublished text');
    expect(writes()).toEqual([]);
  });

  it('saves only the modified policy fields for copying without applying them to a changed remote policy', async () => {
    let denied = false;
    let tags = ['old-remote-tag'];
    const { writes } = mount('?tab=proposals', {
      [tree]: () => denied ? { status: 404, body: {} } : { body: { ...header, tags, pending_proposals: [] } },
    });
    fireEvent.change(await screen.findByLabelText(/任务标签/), { target: { value: 'my-local-tag' } });
    denied = true;
    fireEvent.click(screen.getByRole('button', { name: '刷新任务' }));
    const backup = await screen.findByRole('region', { name: '未保存的策略或审批说明' });
    expect(backup).toHaveTextContent('my-local-tag');
    expect(backup).not.toHaveTextContent(/old-remote-tag|Planner/);
    expect(within(backup).getByRole('button', { name: /复制/ })).toBeEnabled();
    expect(screen.queryByLabelText(/任务标签/)).toBeNull();
    denied = false;
    tags = ['replacement'];
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(await screen.findByLabelText(/任务标签/)).toHaveValue('replacement');
    expect(screen.getByText(/my-local-tag/)).toBeVisible();
    expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: '丢弃副本' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: '取消' }));
    expect(screen.getByText(/my-local-tag/)).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '丢弃副本' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: '确认丢弃' }));
    await waitFor(() => expect(screen.queryByText(/my-local-tag/)).toBeNull());
    expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(true);
    expect(writes()).toEqual([]);
  });

  it('removes the recovery copy after an explicit exit, including on a later return', async () => {
    let denied = false;
    const { router } = mount(draft, {
      [tree]: () => denied ? { status: 403, body: { error: 'access denied' } } : { body: header },
    });
    const editor = await screen.findByLabelText(/草稿 Lean 代码/);
    fireEvent.change(editor, { target: { value: 'discarded proof' } });
    denied = true;
    fireEvent.click(screen.getByRole('button', { name: '刷新任务' }));
    await screen.findByText('discarded proof');
    fireEvent.click(screen.getByRole('button', { name: /← 返回目录/ }));
    fireEvent.click(await screen.findByText('丢弃并离开'));
    await waitFor(() => expect(router.state.location.pathname).toBe('/workbench'));
    denied = false;
    await act(async () => { await router.navigate(-1); });
    expect(await screen.findByLabelText(/草稿 Lean 代码/)).toHaveValue('');
    expect(document.body).not.toHaveTextContent('discarded proof');
  });

  it('clears recovery data when another credential replaces the current one', async () => {
    let member = 'Planner';
    let denied = false;
    let switchToken!: (token: string) => boolean;
    function ChangeToken() {
      switchToken = useSession().setToken;
      return null;
    }
    mount(draft, {
      '/api/health': () => ({ body: { ok: true, role: 'planner', roles: ['planner'], member_id: member } }),
      [tree]: () => denied ? { status: 404, body: { error: 'access denied' } } : { body: header },
    }, {}, <ChangeToken />);
    fireEvent.change(await screen.findByLabelText(/草稿 Lean 代码/), { target: { value: 'first member proof' } });
    denied = true;
    fireEvent.click(screen.getByRole('button', { name: '刷新任务' }));
    await screen.findByText('first member proof');
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
    act(() => { expect(switchToken('mock-other')).toBe(false); });
    expect(screen.getByText('first member proof')).toBeVisible();
    member = 'Other';
    denied = false;
    act(() => { expect(switchToken('mock-other')).toBe(true); });
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(document.body).not.toHaveTextContent('first member proof');
    expect(await screen.findByLabelText(/草稿 Lean 代码/)).toHaveValue('');
  });

  it('starts the editor in parallel with the overview and fetches only one selected statement', async () => {
    let release!: (value: TreeOverview) => void;
    const delayed = new Promise<TreeOverview>(resolve => { release = resolve; });
    const overview = vi.spyOn(reads, 'taskTree').mockReturnValueOnce(delayed);
    const { get } = mount(draft);
    await waitFor(() => expect(get()).toEqual([index]));
    expect(overview).toHaveBeenCalledOnce();
    await act(async () => release(header));
    await waitFor(() => expect(document.body).toHaveTextContent('ActualFrozenStatement'));
    expect(get()).toEqual([index, detailPath]);
    fireEvent.click(screen.getByRole('tab', { name: /证明树/ }));
    await screen.findByText('Preview leaf');
    await screen.findByText('查看完整冻结命题');
    const beforeRefresh = get().length;
    fireEvent.click(screen.getByRole('button', { name: '刷新任务' }));
    await waitFor(() => expect(get().slice(beforeRefresh).sort()).toEqual([tree, page('root'), path, detailPath].sort()));
    const beforeDraft = get().length;
    fireEvent.click(screen.getByRole('tab', { name: '草稿验证' }));
    await screen.findByRole('button', { name: '认领此节点' });
    expect(get().slice(beforeDraft)).toEqual([index, detailPath]);
  });

  it('waits for the permission-filtered editor proposals before considering a fallback', async () => {
    let resolve!: () => void;
    const pending = new Promise<void>(done => { resolve = done; });
    vi.spyOn(reads, 'taskEditor').mockImplementationOnce(async () => {
      await pending;
      return { task_id: id, nodes: [editorRow], pending_proposals: [] };
    });
    const { get, writes } = mount('?tab=proposals');
    await screen.findByRole('region', { name: '任务概览' });
    expect(get()).toEqual([tree]);
    await act(async () => resolve());
    await screen.findByText('任务策略与派发配置');
    expect(get()).toEqual([tree]);
    expect(writes()).toHaveLength(0);
  });

  it('defers the projected switcher without using a full directory or an editor read', async () => {
    const { get } = mount('');
    const open = await screen.findByRole('button', { name: '快速切换任务' });
    expect(get()).not.toContain(switcher);
    fireEvent.click(open);
    expect(await screen.findByRole('combobox', { name: '快速切换任务' })).toHaveValue(id);
    expect(get().filter(p => p === switcher)).toHaveLength(1);
    expect(get()).not.toContain('/api/tasks');
    expect(get()).not.toContain(index);
  });

  it.each([false, true])('uses the legacy summary when only one editor capability is present (%s)', async (paged) => {
    const { get } = mount(draft, {}, { task_tree_pages: paged, task_editor_index: !paged });
    await screen.findByLabelText(/草稿 Lean 代码/);
    expect(get()).toContain(summary);
    expect(get()).not.toContain(index);
    expect(get()).not.toContain(detailPath);
    expect(get().includes('/api/tasks')).toBe(!paged);
  });

  it.each(['OPEN', 'LEASED'])('retains the lock from a path before the first stale %s editor response', async (status) => {
    let locked = true;
    const { get, writes } = mount('?node=leaf', {
      [detailPath]: () => ({ body: { ...detail, status: locked ? 'VERIFYING' : 'OPEN' } }),
      [index]: () => ({ body: { task_id: id, nodes: [{
        ...editorRow, status: locked ? status : 'OPEN', claimed_by: 'Planner',
        draft_lease_matches: true, lease_epoch: 7, lease_expires_at: Date.now() / 1000 + 300,
      }] } }),
    });
    await screen.findByText(/原题保持锁定/);
    await waitFor(() => expect(screen.getByText('Preview leaf').closest('button')).toHaveTextContent('核验中'));
    expect(get()).not.toContain(index);
    fireEvent.click(screen.getByRole('tab', { name: '草稿验证' }));
    const editor = await screen.findByLabelText(/草稿 Lean 代码/);
    fireEvent.change(editor, { target: { value: 'keep the current draft' } });
    await screen.findByText(/该节点已提交正式证明并进入核验锁定/);
    expect(screen.queryByRole('button', { name: '认领此节点' })).toBeNull();
    expect(document.body).not.toHaveTextContent('使用租约 Planner');
    fireEvent.submit(editor.closest('form')!);
    expect(writes()).toHaveLength(0);
    locked = false;
    fireEvent.click(screen.getByRole('button', { name: '刷新任务' }));
    expect(await screen.findByRole('button', { name: '认领此节点' })).toBeEnabled();
    expect(editor).toHaveValue('keep the current draft');
  });

  it.each([
    { body: { ...detail, version: 2 } },
    { body: { ...detail, task_id: 'another-task' } },
    { body: { ...detail, node_id: 'another-node' } },
    { status: 403, body: { error: 'denied' } },
  ])('keeps the draft but blocks actions after a conflicting or rejected detail %#', async (reply) => {
    const { writes } = mount(draft, { [detailPath]: reply });
    const editor = await screen.findByLabelText(/草稿 Lean 代码/);
    fireEvent.change(editor, { target: { value: 'my unfinished proof' } });
    await screen.findByText('重新核对节点');
    expect(document.body).not.toHaveTextContent('ActualFrozenStatement');
    expect(screen.queryByRole('button', { name: '认领此节点' })).toBeNull();
    fireEvent.submit(editor.closest('form')!);
    expect(writes()).toHaveLength(0);
    expect(editor).toHaveValue('my unfinished proof');
  });

  it('discards an older OPEN detail arriving after a refreshed VERIFYING answer', async () => {
    let release!: (value: typeof detail) => void;
    const delayed = new Promise<typeof detail>(resolve => { release = resolve; });
    const observe = vi.spyOn(reads, 'taskNode')
      .mockReturnValueOnce(delayed)
      .mockResolvedValue({ ...detail, status: 'VERIFYING' });
    const { writes } = mount(draft);
    const editor = await screen.findByLabelText(/草稿 Lean 代码/);
    fireEvent.change(editor, { target: { value: 'draft while checking' } });
    await waitFor(() => expect(observe).toHaveBeenCalledOnce());
    expect(screen.queryByRole('button', { name: '认领此节点' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '刷新任务' }));
    await screen.findByText(/该节点已提交正式证明并进入核验锁定/);
    await act(async () => release(detail));
    expect(screen.getByText(/该节点已提交正式证明并进入核验锁定/)).toBeVisible();
    expect(editor).toHaveValue('draft while checking');
    expect(screen.queryByRole('button', { name: '认领此节点' })).toBeNull();
    fireEvent.submit(editor.closest('form')!);
    expect(writes()).toHaveLength(0);
  });

  it('does not combine a current owned lease with a different epoch in the detail', async () => {
    const lease = { status: 'LEASED', claimed_by: 'Planner', draft_lease_matches: true,
      lease_epoch: 2, lease_expires_at: Date.now() / 1000 + 300 };
    const { writes } = mount(draft, {
      [index]: { body: { task_id: id, nodes: [{ ...editorRow, ...lease }] } },
      [detailPath]: { body: { ...detail, ...lease, lease_epoch: 1 } },
    });
    const editor = await screen.findByLabelText(/草稿 Lean 代码/);
    await screen.findByText(/节点状态或租约与索引不一致/);
    fireEvent.change(editor, { target: { value: 'proof under stale lease' } });
    fireEvent.submit(editor.closest('form')!);
    expect(writes()).toHaveLength(0);
  });

  it('keeps a matching path lock over a later full editor summary on a mixed Host', async () => {
    const pending = { ...leaf, status: 'VERIFYING' };
    const { get, writes } = mount('?node=leaf', {
      [path]: { body: { task_id: id, items: [pending, root], next_parent_id: null } },
      [detailPath]: { body: { ...detail, status: 'VERIFYING' } },
    }, { task_editor_index: false });
    await screen.findByText('查看完整冻结命题');
    expect(get()).not.toContain(summary);
    fireEvent.click(screen.getByRole('tab', { name: '草稿验证' }));
    await screen.findByText(/该节点已提交正式证明并进入核验锁定/);
    expect(get().filter(p => p === summary)).toHaveLength(1);
    expect(screen.queryByRole('button', { name: '认领此节点' })).toBeNull();
    expect(writes()).toHaveLength(0);
  });

  it('rejects duplicate editor targets without a fallback or a detail request', async () => {
    const { get } = mount(draft, {
      [index]: { body: { task_id: id, nodes: [editorRow, editorRow] } },
    });
    await screen.findByText(/节点索引包含缺失、重复或无效的节点/);
    expect(get()).not.toContain(detailPath);
    expect(get()).not.toContain(summary);
  });
});

describe('tree page invalidation', () => {
  it('refreshes one affected parent, the overview and selection after a leaf edit among 21 mounted pages', async () => {
    const branches = Array.from({ length: 20 }, (_, i) => row('b' + i, 'root', true));
    const target = { ...leaf, parent_node_id: 'b0' };
    const routes: Record<string, Route> = {
      [page('root')]: rows(branches),
      [path]: { body: { task_id: id, items: [target, branches[0], root], next_parent_id: null } },
      ['POST ' + detailPath + '/routing']: { body: { ok: true } },
    };
    branches.forEach(({ node_id }, i) => {
      routes[page(node_id)] = rows([i === 0 ? target : row('leaf-' + i, node_id)]);
    });
    const { get } = mount('?node=leaf', routes);
    await screen.findByText('Preview b19');
    const expanders = screen.getAllByRole('button', { name: /^展开 b\d+ 的子节点/ });
    expect(expanders).toHaveLength(20);
    for (const button of expanders) fireEvent.click(button);
    await screen.findByText('Preview leaf-19');
    expect(screen.getAllByRole('group', { name: /的子节点分页/ })).toHaveLength(21);
    const before = get().length;
    fireEvent.click(await screen.findByRole('button', { name: '调整路由档位' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText(/节点难度/), { target: { value: 'hard' } });
    fireEvent.click(within(dialog).getByRole('button', { name: '保存路由' }));
    await waitFor(() => expect(get().slice(before).sort()).toEqual([tree, page('b0'), path, detailPath].sort()));
    expect(screen.getByText('Preview leaf-19')).toBeVisible();
  });

  it('keeps a branch under Retry-After through a toolbar refresh', async () => {
    const { get } = mount('', {
      [page('root')]: { status: 429, headers: { 'Retry-After': '60' }, body: { error: 'slow down' } },
    });
    await screen.findByRole('button', { name: /请等待 .* 秒后重试/ });
    fireEvent.click(screen.getByRole('button', { name: '刷新任务' }));
    await waitFor(() => expect(get().filter(p => p === tree)).toHaveLength(2));
    expect(get().filter(p => p === page('root'))).toHaveLength(1);
  });
});
