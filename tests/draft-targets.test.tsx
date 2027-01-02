import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../src/api/client';
import { commands } from '../src/api/endpoints';
import type { McpCallResponse, NodeRow, TaskDetail } from '../src/api/types';
import { ConfirmProvider, ToastProvider } from '../src/components/ui';
import { SessionProvider, useSession, writeStoredToken } from '../src/core/session';
import { DraftVerifyTab } from '../src/features/workbench/DraftVerifyTab';
import { WorkbenchPage } from '../src/pages/WorkbenchPage';
import { mockHost } from './helpers';

function node(id: string, leased = true): NodeRow {
  return {
    node_id: id, parent_node_id: null, version: 1, status: leased ? 'LEASED' : 'OPEN',
    statement: `lemma statement_${id} : True`, depends_on: [],
    ...(leased ? {
      claimed_by: `member:${id}`, lease_epoch: 4, draft_lease_matches: true,
      lease_expires_at: Math.floor(Date.now() / 1000) + 1200,
    } : {}),
  };
}

function task(nodes: NodeRow[]): TaskDetail {
  return {
    task_id: 'test', module_name: 'Test', owner_planner: 'owner', nodes,
    status: 'ACTIVE', priority: 50, dispatch_enabled: true, tags: [],
  };
}

function host(target: TaskDetail) {
  return mockHost({
    'GET /api/web/bootstrap': { body: { github_enabled: false, remote_verifier: true, capabilities: ['tasks', 'mcp'] } },
    'GET /api/health': { body: { ok: true, role: 'prover', roles: ['prover'], member_id: 'member' } },
    'GET /api/tasks': { body: [] },
    'GET /api/tasks/test?include_proofs=0': { body: target },
    'POST /mcp': { body: { result: { structuredContent: { ok: true } } } },
  });
}

async function open(target: TaskDetail, id?: string) {
  const { calls } = host(target);
  const params = new URLSearchParams({ tab: 'draft' });
  if (id != null) params.set('node', id);
  const router = createMemoryRouter([{
    path: '/workbench/:taskId',
    element: (
      <SessionProvider>
        <ToastProvider><ConfirmProvider><WorkbenchPage /></ConfirmProvider></ToastProvider>
      </SessionProvider>
    ),
  }], { initialEntries: [`/workbench/test?${params}`] });
  render(<RouterProvider router={router} />);
  const select = await screen.findByRole('combobox', { name: '目标节点 *' }, { timeout: 5000 });
  const selected = () => new URLSearchParams(router.state.location.search).get('node');
  const writes = () => calls.filter((call) => call.path === '/mcp').map((call) => call.body);
  return { select, selected, writes };
}

const submit = () => screen.getByRole('button', { name: '提交草稿验证' });
const refresh = () => fireEvent.click(screen.getByRole('button', { name: '刷新任务' }));
const proof = () => screen.getByRole('textbox', { name: /草稿 Lean 代码/ });
const helpers = () => screen.getByRole('textbox', { name: /辅助引理/ });
const imports = () => screen.getByRole('textbox', { name: /额外导入/ });
const change = (input: HTMLElement, value: string) => fireEvent.change(input, { target: { value } });

function fillDraft() {
  change(proof(), 'by exact aux');
  change(helpers(), 'lemma aux : True := trivial');
  change(imports(), 'Mathlib, Init');
}

function checkDraft() {
  expect(proof()).toHaveValue('by exact aux');
  expect(helpers()).toHaveValue('lemma aux : True := trivial');
  expect(imports()).toHaveValue('Mathlib, Init');
}

beforeEach(() => {
  localStorage.clear();
  writeStoredToken('test-prover');
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('draft targets', () => {
  it('sends the epoch seen before a same-agent re-claim and leaves the new lease budget untouched', async () => {
    const target = task([node('A')]);
    const { writes } = await open(target, 'A');
    fillDraft();
    let attempts = 0;
    const jobs = new Set();
    // The client still has version 1/epoch 4. Treat an omitted epoch like
    // the compatibility Host, which would otherwise run against epoch 5.
    const remote = { ...target.nodes[0], version: 2, lease_epoch: 5 };
    vi.spyOn(commands, 'callMcpTool').mockImplementation(async (_, _tool, args) => {
      if (args.lease_epoch != null && args.lease_epoch !== remote.lease_epoch) {
        throw new ApiError('Conflict: stale lease', { status: 409, path: '/mcp' });
      }
      attempts += 1;
      jobs.add(args.submission_id);
      return { jsonrpc: '2.0', id: 1, result: { content: [], structuredContent: { ok: true } } };
    });
    fireEvent.click(submit());
    expect(await within(proof().closest('form')!).findByRole('alert')).toHaveTextContent('Conflict: stale lease');
    expect(commands.callMcpTool).toHaveBeenCalledWith(expect.anything(), 'submit_proof', expect.objectContaining({
      mode: 'draft', node_id: 'A', agent_id: 'member:A', lease_epoch: 4,
      submission_id: expect.stringMatching(/^[A-Za-z0-9._-]{1,96}$/),
    }));
    expect(attempts).toBe(0);
    expect(jobs.size).toBe(0);
    expect(writes()).toEqual([]);
    checkDraft();
  });

  it('reuses an unacknowledged submission on retry, then rotates IDs after acknowledgement or edits', async () => {
    await open(task([node('A')]), 'A');
    fillDraft();
    const jobs = new Set();
    const calls = vi.spyOn(commands, 'callMcpTool').mockImplementation(async (_, _tool, args) => {
      jobs.add(args.submission_id);
      if (calls.mock.calls.length === 1 || calls.mock.calls.length === 3) {
        throw new ApiError('Gateway Timeout', { status: 504, path: '/mcp' });
      }
      return { jsonrpc: '2.0', id: 1, result: { content: [], structuredContent: { ok: true } } };
    });
    const run = async () => {
      await waitFor(() => expect(submit()).toBeEnabled());
      fireEvent.click(submit());
      await waitFor(() => expect(submit()).toBeEnabled());
      return calls.mock.calls.at(-1)![2];
    };
    const first = await run();
    expect(first).toMatchObject({ lease_epoch: 4, submission_id: expect.stringMatching(/^[A-Za-z0-9._-]{1,96}$/) });
    expect(await run()).toEqual(first);
    expect(jobs.size).toBe(1);
    const next = await run();
    expect(next.submission_id).not.toBe(first.submission_id);
    change(helpers(), 'lemma aux : True := by trivial');
    expect((await run()).submission_id).not.toBe(next.submission_id);
    expect(jobs.size).toBe(3);
  });

  it('explains the legacy fallback without sending a partial pair', async () => {
    const legacy = node('A');
    delete legacy.lease_epoch;
    const { writes } = await open(task([legacy]), 'A');
    expect(screen.getByText(/未提供租约轮次/)).toBeVisible();
    fillDraft();
    fireEvent.click(submit());
    await screen.findByRole('region', { name: '草稿验证结果' });
    const args = (writes()[0] as { params: { arguments: Record<string, unknown> } }).params.arguments;
    expect(args).not.toHaveProperty('lease_epoch');
    expect(args).not.toHaveProperty('submission_id');
  });

  it.each([0, -1, 1.5, 2147483648])('never falls back to an unfenced submission for epoch %s', async (epoch) => {
    const { writes } = await open(task([{ ...node('A'), lease_epoch: epoch }]), 'A');
    fillDraft();
    expect(submit()).toBeDisabled();
    fireEvent.submit(submit().closest('form')!);
    expect(writes()).toEqual([]);
  });

  it.each(['removed', ''])('never redirects an explicit missing target "%s" to a writable node', async (id) => {
    const { select, selected, writes } = await open(task([node('A', false), node('B')]), id);
    expect(selected()).toBe(id);
    expect(select).toHaveValue(id);
    expect(screen.getByRole('alert')).toHaveTextContent(id || '节点 ID 为空');
    expect(screen.queryByRole('button', { name: '认领此节点' })).toBeNull();
    expect(screen.queryByText(/目标命题/)).toBeNull();
    expect(submit()).toBeDisabled();
    fireEvent.submit(submit().closest('form')!);
    expect(writes()).toEqual([]);
    change(select, 'B');
    expect(selected()).toBe('B');
    expect(select).toHaveValue('B');
    expect(screen.getByRole('region', { name: /目标命题 · B/ })).toHaveTextContent('statement_B');
    fillDraft();
    fireEvent.click(submit());
    expect(await screen.findByRole('region', { name: '草稿验证结果' })).toHaveTextContent('编译通过');
    expect(writes()).toMatchObject([{ params: { name: 'submit_proof', arguments: {
      mode: 'draft', node_id: 'B', agent_id: 'member:B',
      proof_body: 'by exact aux', helpers: 'lemma aux : True := trivial', imports: ['Mathlib', 'Init'],
    } } }]);
    checkDraft();
  });

  it('requires an explicit selection before claiming an open replacement', async () => {
    const { select, selected, writes } = await open(task([node('A', false)]), 'missing');
    expect(screen.queryByRole('button', { name: '认领此节点' })).toBeNull();
    change(select, 'A');
    expect(selected()).toBe('A');
    fireEvent.click(screen.getByRole('button', { name: '认领此节点' }));
    await waitFor(() => expect(writes()).toMatchObject([{ params: { name: 'claim_node', arguments: { node_id: 'A' } } }]));
  });

  it('pins an implicit selection through reordering, then keeps removed text accessible without writes', async () => {
    const target = task([node('A'), node('B')]);
    const { select, writes } = await open(target);
    expect(select).toHaveValue('A');
    fillDraft();
    target.nodes = [node('B'), node('A'), node('C')];
    refresh();
    await within(select).findByRole('option', { name: /^C ·/ });
    expect(select).toHaveValue('A');
    checkDraft();
    target.nodes = [node('B')];
    refresh();
    expect(await screen.findByRole('alert')).toHaveTextContent('找不到节点 A');
    expect(select).toHaveValue('A');
    checkDraft();
    expect(proof()).toHaveAttribute('readonly');
    expect(screen.getByRole('button', { name: '复制草稿正文' })).toBeEnabled();
    fireEvent.submit(submit().closest('form')!);
    expect(writes()).toEqual([]);
    change(select, 'B');
    expect(proof()).toHaveValue('');
    expect(helpers()).toHaveValue('');
    expect(imports()).toHaveValue('');
    expect(screen.getByText('节点 A · 版本 1')).toBeInTheDocument();
  });

  it('keeps an empty task read-only', async () => {
    const { writes } = await open(task([]));
    expect(screen.getByRole('alert')).toHaveTextContent('当前任务没有可选节点');
    expect(submit()).toBeDisabled();
    expect(writes()).toEqual([]);
  });

  it('requires an explicit migration and keeps independent text for each version', async () => {
    const target = task([node('A')]);
    const { writes } = await open(target, 'A');
    fillDraft();
    target.nodes = [{ ...node('A'), version: 2, statement: 'lemma replacement : True' }];
    refresh();
    const reuse = await screen.findByRole('button', { name: '复制到当前版本 2' });
    expect(screen.getByText(/已保留节点 A 的版本 1/)).toBeVisible();
    checkDraft();
    expect(proof()).toHaveAttribute('readonly');
    expect(submit()).toBeDisabled();
    fireEvent.submit(submit().closest('form')!);
    expect(writes()).toEqual([]);
    fireEvent.click(reuse);
    checkDraft();
    expect(submit()).toBeEnabled();
    change(proof(), 'by trivial');
    target.nodes = [node('A')];
    refresh();
    await screen.findByText('目标命题 · A · 版本 1');
    checkDraft();
  });

  it('isolates a late result from newer edits to the Lean body, helpers and imports', async () => {
    await open(task([node('A')]), 'A');
    let finish!: (response: McpCallResponse) => void;
    vi.spyOn(commands, 'callMcpTool').mockImplementationOnce(() => new Promise((done) => { finish = done; }));
    change(proof(), 'by trivial');
    fireEvent.click(submit());
    fillDraft();
    await act(async () => finish({
      jsonrpc: '2.0', id: 1, result: { content: [], structuredContent: { job_id: 'earlier', result: { ok: true } } },
    }));
    checkDraft();
    expect(screen.queryByRole('region', { name: '草稿验证结果' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'earlier' }));
    expect(screen.getByRole('region', { name: '历史作业结果' })).toHaveTextContent('草稿修订 1');
  });

  it.each([{ agent_id: 'another-agent' }, { lease_epoch: 5 }])('keeps conflicting metadata %j out of the current verdict', async (identity) => {
    await open(task([node('A')]), 'A');
    vi.spyOn(commands, 'callMcpTool').mockResolvedValueOnce({
      jsonrpc: '2.0', id: 1, result: { content: [], structuredContent: { ...identity, job_id: 'conflict', result: { ok: true } } },
    });
    fillDraft();
    fireEvent.click(submit());
    expect(await screen.findByRole('region', { name: '历史作业结果' })).toHaveTextContent('conflict');
    expect(screen.queryByRole('region', { name: '草稿验证结果' })).toBeNull();
    checkDraft();
  });

  it('keeps a pending job with the original agent even when the new holder has the same lease epoch', async () => {
    const target = task([node('A')]);
    await open(target, 'A');
    vi.spyOn(commands, 'callMcpTool').mockResolvedValueOnce({
      jsonrpc: '2.0', id: 1, result: { content: [], structuredContent: { job_id: 'original', pending: true } },
    });
    fillDraft();
    fireEvent.click(submit());
    await screen.findByText('等待验证结果 · original');
    target.nodes = [{ ...node('A'), claimed_by: 'member:next' }];
    refresh();
    await screen.findByText('使用租约 member:next');
    expect(submit()).toBeEnabled();
    checkDraft();
    fireEvent.click(screen.getByRole('button', { name: 'original' }));
    const history = await screen.findByRole('region', { name: '历史作业结果' });
    expect(await within(history).findByText('编译通过')).toBeVisible();
    expect(history).toHaveTextContent('代理 member:A');
    expect(screen.queryByRole('region', { name: '草稿验证结果' })).toBeNull();
  });

  it('reports unsaved text after verification, resets after clearing or changing credentials', async () => {
    const target = task([node('A')]);
    host(target);
    const dirty = vi.fn();
    function SwitchCredential() {
      const { setToken } = useSession();
      return <button onClick={() => setToken('replacement')}>替换凭据</button>;
    }
    render(
      <SessionProvider><ToastProvider>
        <SwitchCredential />
        <DraftVerifyTab task={target} clockOffsetMs={0} initialNodeId="A" setDraftDirty={dirty} />
      </ToastProvider></SessionProvider>,
    );
    await screen.findByLabelText(/草稿 Lean 代码/);
    fillDraft();
    fireEvent.click(submit());
    await screen.findByRole('region', { name: '草稿验证结果' });
    expect(dirty).toHaveBeenLastCalledWith(true);
    change(proof(), '');
    change(helpers(), '');
    expect(dirty).toHaveBeenLastCalledWith(true);
    change(imports(), '');
    expect(dirty).toHaveBeenLastCalledWith(false);
    fillDraft();
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
    const previous = (proof() as HTMLTextAreaElement).value;
    fireEvent.click(screen.getByText('替换凭据'));
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('未保存'));
    expect(previous).not.toBe('');
    expect(proof()).toHaveValue(previous);
    expect(dirty).toHaveBeenLastCalledWith(true);
    fireEvent.click(screen.getByText('替换凭据'));
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(await screen.findByLabelText(/草稿 Lean 代码/)).toHaveValue('');
    expect(helpers()).toHaveValue('');
    expect(imports()).toHaveValue('');
    expect(dirty).toHaveBeenLastCalledWith(false);
  });

  it('locates the 5000th node by keyboard without submitting the earlier draft', async () => {
    const target = task(Array.from({ length: 5000 }, (_, index) => node(`n${index + 1}`)));
    const { select, selected, writes } = await open(target, 'n1');
    expect(within(select).getAllByRole('option').length).toBeLessThanOrEqual(100);
    fillDraft();
    const search = screen.getByRole('searchbox', { name: /搜索目标节点/ });
    change(search, 'n5000');
    expect(select).toHaveValue('n1');
    fireEvent.keyDown(search, { key: 'Enter' });
    expect(selected()).toBe('n5000');
    expect(select).toHaveValue('n5000');
    expect(screen.getByRole('region', { name: /目标命题 · n5000/ })).toHaveTextContent('statement_n5000');
    expect(proof()).toHaveValue('');
    expect(writes()).toEqual([]);
    change(search, 'n1');
    fireEvent.keyDown(search, { key: 'Enter' });
    checkDraft();
  });
});
