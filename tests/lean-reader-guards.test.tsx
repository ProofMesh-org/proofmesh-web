import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiClient, ApiError } from '../src/api/client';
import { reads } from '../src/api/endpoints';
import type { TaskDetail } from '../src/api/types';
import { LeanCode, ToastProvider } from '../src/components/ui';
import { leanReaderLines } from '../src/core/lean';
import { MergedProofTab } from '../src/features/workbench/MergedProofTab';
import * as workbench from '../src/features/workbench/utils';
import { mockHost } from './helpers';

const session = {
  client: new ApiClient(() => ''), authEpoch: 1, memberId: 'first', connected: true, isPlanner: true,
};
vi.mock('../src/core/session', () => ({ useSessionAccess: () => session }));

const task: TaskDetail = {
  task_id: 'task-a', module_name: 'Overview', status: 'ACTIVE', merge_version: 3,
  owner_planner: 'first', priority: 1, dispatch_enabled: true, tags: [], nodes: [],
  merged_source: 'staleOverview', merge_error: 'staleDiagnostic',
};
const raw = 'theorem localProof : 1 = 1 := by\r\n  rfl  -- ℕ\r\n';
const full = { ...task, module_name: 'Response', status: 'MERGED', merged_source: raw, merge_error: null };
const view = (overview = task) => <ToastProvider><MergedProofTab task={overview} /></ToastProvider>;
const refresh = () => fireEvent.click(screen.getByRole('button', { name: '刷新' }));
const unavailable = (status: number) => new ApiError('Host error', { status, path: 'test' });

function pendingRead() {
  let finish!: (value: TaskDetail) => void;
  const promise = new Promise<TaskDetail>((resolve) => { finish = resolve; });
  return { promise, finish };
}

function expectNoProof() {
  expect(document.body).not.toHaveTextContent(/localProof|staleOverview|staleDiagnostic|Response\.lean|合并版本 v/);
  expect(document.querySelector('.lean-code-body')).toBeNull();
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.queryAllByRole('button', { name: /复制|下载|查看完整/ })).toHaveLength(0);
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  session.authEpoch = 1;
  session.memberId = 'first';
  session.isPlanner = true;
});

describe('merged proof snapshot', () => {
  it('uses only the full authorized response for the title, status, copy and download, including CRLF', async () => {
    const get = vi.spyOn(session.client, 'get');
    mockHost({ '/api/tasks/task-a?include_proofs=1': { body: full } });
    const writeText = vi.fn();
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    const download = vi.spyOn(workbench, 'downloadLeanFile').mockImplementation(() => {});
    render(view());
    expectNoProof();
    await screen.findByText('Response.lean');
    expect(get).toHaveBeenCalledWith(expect.stringContaining('include_proofs=1'), expect.objectContaining({ noCache: true }));
    expect(screen.getByText('合并版本 v3')).toBeVisible();
    expect(document.body).not.toHaveTextContent(/staleOverview|staleDiagnostic|组装预览|Overview\.lean/);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '复制合并证明' })); });
    expect(writeText).toHaveBeenCalledWith(raw);
    fireEvent.click(screen.getByRole('button', { name: '下载 .lean' }));
    expect(download).toHaveBeenCalledWith('Response.lean', raw);
  });

  it('retires the open dialog, exports and cached proof on denial, including failed retries', async () => {
    const retry = pendingRead();
    vi.spyOn(reads, 'task').mockResolvedValueOnce(full).mockRejectedValueOnce(unavailable(403))
      .mockRejectedValueOnce(unavailable(503)).mockReturnValueOnce(retry.promise);
    render(view());
    fireEvent.click(await screen.findByRole('button', { name: '查看完整' }));
    expect(screen.getByRole('dialog')).toHaveTextContent('localProof');
    fireEvent(document, new Event('visibilitychange'));
    await screen.findByText('当前身份无权查看完整合并源码');
    expectNoProof();
    refresh();
    await screen.findByText(/读取合并证明失败/);
    expect(screen.queryByText(/最近成功读取于/)).toBeNull();
    expectNoProof();
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expectNoProof();
    await act(async () => retry.finish(full));
    expect(screen.getByText('Response.lean')).toBeVisible();
  });

  it('shows the previous success time after temporary failures without retaining active exports', async () => {
    vi.spyOn(reads, 'task').mockResolvedValueOnce(full).mockRejectedValueOnce(unavailable(503))
      .mockRejectedValueOnce(new DOMException('invalidated', 'AbortError'));
    render(view());
    await screen.findByText('Response.lean');
    refresh();
    expect(await screen.findByRole('alert')).toHaveTextContent(/最近成功读取于.*v3/);
    expectNoProof();
    refresh();
    await screen.findByText(/身份已变化/);
    expectNoProof();
  });

  it.each([
    ['missing field', { ...task, merged_source: undefined }, /当前身份无权/],
    ['explicit null', { ...full, merged_source: null }, /当前未返回源码内容/],
    ['blank body', { ...full, merged_source: ' \n ' }, /当前未返回源码内容/],
    ['invalid body', { ...full, merged_source: 1 }, /响应格式异常/],
    ['wrong task', { ...full, task_id: 'task-b' }, /当前任务不匹配/],
    ['wrong version', { ...full, merge_version: 87 }, /版本与任务概览不一致/],
    ['missing known version', { ...full, merge_version: null }, /版本与任务概览不一致/],
  ] as const)('does not restore old source after a 200 response with %s', async (_, response, message) => {
    // The mock Host serializes JSON, so an undefined field is omitted on the wire.
    let result: unknown = full;
    mockHost({ '/api/tasks/task-a?include_proofs=1': () => ({ body: result }) });
    render(view());
    await screen.findByText('Response.lean');
    result = response;
    refresh();
    await screen.findByText(message);
    expect(document.body).not.toHaveTextContent(/localProof|staleOverview|staleDiagnostic|Response\.lean/);
    expect(screen.queryAllByRole('button', { name: /复制|下载|查看完整/ })).toHaveLength(0);
  });

  it('refetches on version and identity changes even within one auth epoch, ignoring late replies', async () => {
    const older = pendingRead();
    const other = pendingRead();
    const updated = { ...full, merge_version: 4, merged_source: 'newProof' };
    const get = vi.spyOn(reads, 'task').mockResolvedValueOnce(full).mockReturnValueOnce(older.promise)
      .mockReturnValueOnce(other.promise).mockResolvedValueOnce(updated).mockRejectedValueOnce(unavailable(403));
    const { rerender } = render(view());
    await screen.findByText('Response.lean');
    refresh();
    expectNoProof();
    const next = { ...task, merge_version: 4 };
    rerender(view(next));
    expectNoProof();
    session.memberId = 'second';
    rerender(view(next));
    await screen.findByText('newProof');
    await act(async () => { older.finish(full); other.finish({ ...updated, merged_source: 'wrongMember' }); });
    expect(document.body).not.toHaveTextContent(/wrongMember|localProof/);
    expect(screen.getByText('合并版本 v4')).toBeVisible();
    session.isPlanner = false;
    rerender(view(next));
    expect(document.body).not.toHaveTextContent('newProof');
    await screen.findByText('当前身份无权查看完整合并源码');
    expect(get).toHaveBeenCalledTimes(5);
    expectNoProof();
  });

  it('retires inline merged evidence when the same mounted reader changes identity', async () => {
    const get = vi.spyOn(reads, 'task').mockRejectedValue(unavailable(403));
    const { rerender } = render(view(full));
    expect(screen.getByText('localProof')).toBeVisible();
    expect(get).not.toHaveBeenCalled();
    session.memberId = 'second';
    rerender(view(full));
    expectNoProof();
    expect(await screen.findByText('当前身份无权查看完整合并源码')).toBeVisible();
    expect(get).toHaveBeenCalledTimes(1);
  });

  it('permits an explicitly returned unversioned preview on older Hosts', async () => {
    vi.spyOn(reads, 'task').mockResolvedValue({ ...full, status: 'ACTIVE', merge_version: undefined });
    render(view({ ...task, merge_version: null }));
    expect(await screen.findByText(/组装预览源码/)).toBeVisible();
    expect(screen.getByRole('button', { name: '下载 .lean' })).toBeEnabled();
    expect(screen.queryByText(/合并版本/)).toBeNull();
  });

  it('retires a settled snapshot when the credential changes or another task opens', async () => {
    const pending = pendingRead();
    vi.spyOn(reads, 'task').mockResolvedValueOnce(full).mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce({ ...full, task_id: 'task-b', merged_source: 'secondTask', merge_version: 6 });
    const { rerender } = render(view());
    await screen.findByText('Response.lean');
    session.authEpoch++;
    rerender(view());
    expectNoProof();
    rerender(view({ ...task, task_id: 'task-b', merge_version: undefined }));
    await screen.findByText('secondTask');
    await act(async () => pending.finish(full));
    expect(screen.getByText('合并版本 v6')).toBeVisible();
    expect(document.body).not.toHaveTextContent('localProof');
  });
});

describe('long Lean reader', () => {
  it('keeps a single searchable 3,000-line body and the same DOM nodes through expansion and Escape', async () => {
    const source = Array.from({ length: 3000 }, (_, i) => `example (n : ℕ) : n + 0 = n := by simp -- ${i}`);
    const text = source.join('\r\n');
    const writeText = vi.fn();
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    render(<LeanCode code={text} title="Main.lean" startLine={9} maxHeight={180} expandable />);
    const original = document.querySelector('pre')!;
    const open = screen.getByRole('button', { name: '查看完整' });
    open.focus();
    fireEvent.click(open);
    const dialog = screen.getByRole('dialog');
    expect(dialog.querySelector('pre')).toBe(original);
    expect(document.querySelectorAll('pre')).toHaveLength(1);
    expect(document.querySelectorAll('.lean-line')).toHaveLength(600);
    fireEvent.click(within(dialog).getByRole('button', { name: '显示全部' }));
    expect(dialog.querySelector('pre')).toBe(original);
    expect(document.querySelectorAll('.lean-line')).toHaveLength(3000);
    expect(document.querySelectorAll('*').length).toBeLessThan(10_000);
    expect(dialog.querySelector('.lean-kw')).toBeNull();
    expect(Array.from(dialog.querySelectorAll('.lean-src'), (line) => line.textContent)).toEqual(source);
    const numbers = dialog.querySelectorAll('.lean-ln');
    expect(numbers[0]).toHaveAttribute('aria-hidden', 'true');
    expect(numbers[2999]).toHaveTextContent('3008');
    expect(within(dialog).getByRole('region', { name: /Main.lean/ })).toHaveAttribute('tabindex', '0');
    fireEvent.click(within(dialog).getByRole('button', { name: '自动换行' }));
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: '复制代码' })); });
    expect(writeText).toHaveBeenCalledWith(text);
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(open).toHaveFocus();
    expect(document.querySelector('pre')).toBe(original);
    expect(screen.getByRole('button', { name: '自动换行' })).toHaveAttribute('aria-pressed', 'false');
  });

  it('also limits generated single lines and keeps blank trailing lines', () => {
    const huge = 'x+'.repeat(20_000);
    expect(leanReaderLines(huge + '\r\n\r')).toEqual([huge, '', '']);
    expect(leanReaderLines('by simp')[0]).toContainEqual({ kind: 'kw', text: 'simp' });
  });
});
