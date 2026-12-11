import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { UIProvider } from '../src/core/ui';
import { GuidanceDialog, type GuidanceRequest } from '../src/features/workbench/GuidanceDialog';

const post = vi.hoisted(() => vi.fn<(path: string, body: unknown) => Promise<{ ok: boolean }>>());
vi.mock('@/core/session', () => ({ useApi: () => ({ post }) }));

const originalShowModal = HTMLDialogElement.prototype.showModal;

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function showModal() {
    this.setAttribute('open', '');
  };
});

afterEach(() => {
  cleanup();
  post.mockReset();
});

afterAll(() => {
  HTMLDialogElement.prototype.showModal = originalShowModal;
});

function deferred() {
  let resolve!: (value: { ok: boolean }) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<{ ok: boolean }>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function Harness({ onSaved }: { onSaved: (nodeId: string, guidance: string) => void }) {
  const [request, setRequest] = useState<GuidanceRequest | null>(null);
  return (
    <UIProvider>
      <button onClick={() => setRequest({ taskId: 'task', nodeId: 'node-a', guidance: 'A' })}>
        编辑 A
      </button>
      <button onClick={() => setRequest({ taskId: 'task', nodeId: 'node-b', guidance: 'B' })}>
        编辑 B
      </button>
      <GuidanceDialog request={request} onClose={() => setRequest(null)} onSaved={onSaved} />
    </UIProvider>
  );
}

describe('guidance saves across dialog lifetimes', () => {
  it.each(['succeeds', 'fails'])('keeps the next editor active when a dismissed save %s', async (outcome) => {
    const first = deferred();
    const second = deferred();
    const onSaved = vi.fn();
    post.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    render(<Harness onSaved={onSaved} />);

    fireEvent.click(screen.getByRole('button', { name: '编辑 A' }));
    fireEvent.click(screen.getByRole('button', { name: '保存指导' }));
    fireEvent.click(screen.getByRole('button', { name: '关闭' }));

    fireEvent.click(screen.getByRole('button', { name: '编辑 B' }));
    const dialog = within(screen.getByRole('dialog', { name: '设置 node-b 的指导意见' }));
    fireEvent.change(dialog.getByRole('textbox', { name: '指导意见' }), { target: { value: 'B edited' } });
    fireEvent.click(dialog.getByRole('button', { name: '保存指导' }));
    expect(dialog.getByRole('button', { name: '保存指导' })).toBeDisabled();

    await act(async () => {
      if (outcome === 'succeeds') first.resolve({ ok: true });
      else first.reject(new Error('旧请求失败'));
    });

    expect(screen.getByRole('dialog', { name: '设置 node-b 的指导意见' })).toBeVisible();
    expect(dialog.getByRole('textbox', { name: '指导意见' })).toHaveValue('B edited');
    expect(dialog.getByRole('button', { name: '保存指导' })).toBeDisabled();
    expect(dialog.queryByText('旧请求失败')).not.toBeInTheDocument();
    if (outcome === 'succeeds') expect(onSaved).toHaveBeenCalledWith('node-a', 'A');
    else expect(screen.getByText(/node-a.*旧请求失败/)).toBeVisible();

    await act(async () => second.resolve({ ok: true }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(onSaved).toHaveBeenLastCalledWith('node-b', 'B edited');
    expect(post).toHaveBeenCalledTimes(2);
  });
});
