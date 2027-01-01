import { fireEvent, render, screen, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConfirmProvider, ToastProvider } from '../src/components/ui';
import { SessionProvider, writeStoredToken } from '../src/core/session';
import { NodePicker } from '../src/features/workbench/NodePicker';
import { WorkbenchPage } from '../src/pages/WorkbenchPage';
import { mockHost } from './helpers';

const nodes = Array.from({ length: 5000 }, (_, i) => ({
  value: `n-${i + 1}`, label: `n-${i + 1}（待认领）`,
}));
const empty = { value: '', label: '整个任务' };
const props = { options: nodes, value: 'n-5000', 'aria-label': '目标节点', id: 'target' };

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe('workbench node picker', () => {
  it('keeps a native select and normal option order through 100 choices', () => {
    const onChange = vi.fn();
    render(<NodePicker {...props} options={[empty, ...nodes.slice(0, 99)]} value="" onChange={onChange} />);
    const select = screen.getByRole('combobox', { name: '目标节点' });
    expect(select).toHaveAttribute('id', 'target');
    expect(select.tagName).toBe('SELECT');
    expect(screen.queryByRole('searchbox')).toBeNull();
    expect(select.children).toHaveLength(100);
    expect(select.firstElementChild).toHaveTextContent('整个任务');
    fireEvent.change(select, { target: { value: 'n-99' } });
    expect(onChange).toHaveBeenCalledWith('n-99');
  });

  it('pins off-page targets and whole-task scope while paging and filtering without committing', () => {
    const onChange = vi.fn();
    render(<NodePicker {...props} options={[empty, ...nodes]} onChange={onChange} />);
    const select = screen.getByRole('combobox');
    const search = screen.getByRole('searchbox', { name: '搜索目标节点' });
    expect(search).toHaveAttribute('aria-controls', 'target');
    expect(select.children.length).toBeLessThanOrEqual(100);
    expect(select).toHaveValue('n-5000');
    expect(screen.getByRole('button', { name: '上一页' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '下一页' }));
    expect(screen.getByRole('status')).toHaveTextContent('第 51–100 项，共 5000 项');
    expect(select).toHaveValue('n-5000');
    expect(select.children.length).toBeLessThanOrEqual(100);
    fireEvent.change(search, { target: { value: 'missing' } });
    expect(screen.getByRole('status')).toHaveTextContent('没有匹配的节点');
    expect(select.children).toHaveLength(2);
    expect(select).toHaveValue('n-5000');
    expect(within(select).getByRole('option', { name: '整个任务' })).toBeVisible();
    fireEvent.keyDown(search, { key: 'Escape' });
    expect(search).toHaveValue('');
    expect(screen.getByRole('status')).toHaveTextContent('第 1–50 项');
    fireEvent.keyDown(search, { key: 'ArrowDown' });
    expect(select).toHaveFocus();
    expect(onChange).not.toHaveBeenCalled();
  });

  it('accepts only exact, enabled IDs with Enter, leaving partial searches and IME composition alone', () => {
    const onChange = vi.fn();
    const options = [...nodes, { value: 'locked', label: 'locked', disabled: true }];
    const { rerender } = render(
      <NodePicker {...props} value="n-1" options={options} onChange={onChange} />,
    );
    const search = screen.getByRole('searchbox');
    for (const value of ['n-', 'N-5000', 'locked']) {
      fireEvent.change(search, { target: { value } });
      expect(fireEvent.keyDown(search, { key: 'Enter' })).toBe(false);
    }
    expect(screen.getByRole('option', { name: 'locked' })).toBeDisabled();
    expect(screen.getByRole('status')).toHaveTextContent('该 ID 暂不可选');
    fireEvent.change(search, { target: { value: ' n-5000 ' } });
    fireEvent.keyDown(search, { key: 'Enter', isComposing: true });
    expect(onChange).not.toHaveBeenCalled();
    expect(fireEvent.keyDown(search, { key: 'Enter' })).toBe(false);
    expect(onChange).toHaveBeenCalledExactlyOnceWith('n-5000');
    rerender(<NodePicker {...props} disabled options={options} onChange={onChange} />);
    expect(search).toBeDisabled();
    expect(screen.getByRole('combobox')).toBeDisabled();
    expect(screen.getByRole('combobox')).toHaveValue('n-5000');
  });

  it('puts an exact ID before substring matches and locks all controls during writes', () => {
    const onChange = vi.fn();
    const options = [...nodes.slice(1), nodes[0]];
    const { rerender } = render(<NodePicker {...props} options={options} onChange={onChange} />);
    const search = screen.getByRole('searchbox');
    fireEvent.change(search, { target: { value: 'n-1' } });
    expect(screen.getByRole('option', { name: nodes[0].label })).toBeVisible();
    rerender(<NodePicker {...props} options={options} disabled onChange={onChange} />);
    expect(screen.getByRole('button', { name: '下一页' })).toBeDisabled();
    fireEvent.keyDown(search, { key: 'Enter' });
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByRole('combobox')).toHaveValue('n-5000');
  });

  it('does not replace an unknown URL target with the first node when the index changes', () => {
    const onChange = vi.fn();
    const picker = (options: typeof nodes) => (
      <NodePicker {...props} options={options} onChange={onChange} placeholder="目标暂不可用" />
    );
    const { rerender } = render(picker(nodes.slice(0, 1000)));
    expect(screen.getByRole('combobox')).toHaveValue('n-5000');
    expect(screen.getByRole('option', { name: '目标暂不可用' })).toBeDisabled();
    rerender(picker(nodes));
    expect(screen.getByRole('combobox')).toHaveDisplayValue('n-5000（待认领）');
    rerender(picker(nodes.slice(0, 10)));
    expect(screen.getByRole('combobox')).toHaveValue('n-5000');
    expect(onChange).not.toHaveBeenCalled();
  });

  it('binds a note to the last of 5000 nodes without changing the tree URL or submitting on Enter', async () => {
    writeStoredToken('synthetic');
    const task = {
      task_id: 'T-picker', module_name: 'Picker', status: 'ACTIVE', priority: 1, owner_planner: 'P',
      open_nodes: 5000, total_leaves: 5000, verified_leaves: 0, leased_nodes: 0, needs_replan_nodes: 0,
    };
    const { calls } = mockHost({
      '/api/web/bootstrap': { body: { github_enabled: false, capabilities: ['tasks', 'mcp'] } },
      '/api/health': { body: { ok: true, role: 'prover', roles: ['prover'], member_id: 'M' } },
      '/api/tasks': { body: [task] },
      '/api/tasks/T-picker?include_proofs=0': { body: {
        ...task, nodes: nodes.map(({ value }) => ({ node_id: value, version: 7, status: 'OPEN' })),
      } },
      '/api/tasks/T-picker/notes?limit=50': { body: { notes: [] } },
      'POST /mcp': { body: { jsonrpc: '2.0', id: 1, result: { structuredContent: { ok: true }, content: [] } } },
    });
    const router = createMemoryRouter([{
      path: '/workbench/:taskId',
      element: (
        <SessionProvider>
          <ToastProvider><ConfirmProvider><WorkbenchPage /></ConfirmProvider></ToastProvider>
        </SessionProvider>
      ),
    }], { initialEntries: ['/workbench/T-picker?tab=notes&node=n-10'] });
    render(<RouterProvider router={router} />);
    const search = await screen.findByRole('searchbox', { name: /搜索关联节点/ });
    const select = screen.getByRole('combobox', { name: /关联节点/ });
    expect(select.children.length).toBeLessThanOrEqual(100);
    expect(select).toHaveValue('');
    fireEvent.change(search, { target: { value: 'n-5000' } });
    fireEvent.keyDown(search, { key: 'Enter' });
    expect(select).toHaveValue('n-5000');
    fireEvent.click(screen.getByRole('button', { name: '填写交接模板' }));
    const editor = screen.getByLabelText<HTMLTextAreaElement>(/内容/);
    expect(editor.value).toContain('n-5000 v7');
    fireEvent.change(search, { target: { value: 'n-1' } });
    expect(select).toHaveValue('n-5000');
    expect(router.state.location.search).toBe('?tab=notes&node=n-10');
    expect(calls.some(({ method }) => method === 'POST')).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: '发布笔记' }));
    await screen.findByText('笔记已发布');
    expect(calls.find(({ path }) => path === '/mcp')?.body).toMatchObject({
      params: { name: 'task_notes', arguments: { node_id: 'n-5000', task_id: 'T-picker' } },
    });
    expect(select).toHaveValue('');
  });
});
