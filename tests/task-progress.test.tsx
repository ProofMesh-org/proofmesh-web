import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { TaskProgress } from '../src/features/live/TaskProgress';
import type { TaskCardRow } from '../src/features/live/types';

function task(index: number): TaskCardRow {
  return {
    task_id: `task-${index}`,
    module_name: `Conjectures.Demo.Task${index}`,
    status: 'ACTIVE',
    verified_leaves: 0,
    total_leaves: 1,
    open_nodes: 1,
    needs_replan_nodes: 0,
    owner_planner: null,
    solvability: { ready: true },
    solvability_tags: [],
  };
}

function renderBoard(count = 7, needsReplanSignal = 0) {
  return render(
    <TaskProgress
      tasks={Array.from({ length: count }, (_, index) => task(index))}
      canOpenWorkbench={false}
      sourceTaskProgress="任务进度来自 /api/cluster/live"
      sourceHandoffs="交接统计来自 /api/cluster/live"
      needsReplanSignal={needsReplanSignal}
    />,
  );
}

describe('任务进度 board', () => {
  it('defaults to 3 cards per page and offers 3/6/12/24/全部', () => {
    const { container } = renderBoard();
    expect(container.querySelectorAll('#live-tasks article')).toHaveLength(3);
    const select = screen.getByRole('combobox', { name: '每页显示条数' }) as HTMLSelectElement;
    expect([...select.options].map((option) => option.value)).toEqual(['3', '6', '12', '24', 'all']);
    expect(select.value).toBe('3');
  });

  it('switches to 6 cards per page', () => {
    const { container } = renderBoard();
    const select = screen.getByRole('combobox', { name: '每页显示条数' });
    fireEvent.change(select, { target: { value: '6' } });
    expect(container.querySelectorAll('#live-tasks article')).toHaveLength(6);
  });

  it('renders every task when 全部 is selected', () => {
    const { container } = renderBoard();
    const select = screen.getByRole('combobox', { name: '每页显示条数' });
    fireEvent.change(select, { target: { value: 'all' } });
    expect(container.querySelectorAll('#live-tasks article')).toHaveLength(7);
    expect(container.querySelector('.pager-info')?.textContent).toContain('共 7 项');
  });

  it('opens 任务协作统计 by default', () => {
    const { container } = renderBoard();
    const stats = [...container.querySelectorAll('details')].find(
      (details) => details.querySelector('summary')?.textContent === '任务协作统计',
    );
    expect(stats).toBeTruthy();
    expect(stats?.open).toBe(true);
  });

  it('keeps the 3/6/12/24/全部 selector usable when the dataset fits on one page', () => {
    renderBoard(2);
    const select = screen.getByRole('combobox', { name: '每页显示条数' }) as HTMLSelectElement;
    expect(select.value).toBe('3');
    expect([...select.options].map((option) => option.value)).toEqual(['3', '6', '12', '24', 'all']);
  });

  it('auto-checks 仅显示待重规划任务 when the overview alert requests it', () => {
    renderBoard(7, 1);
    const checkbox = screen.getByRole('checkbox', { name: '仅显示待重规划任务' }) as HTMLInputElement;
    expect(checkbox.checked).toBe(true);
  });

  it('clears search and 仅显示可解任务 before applying the alert filter', () => {
    const board = (signal: number) => (
      <TaskProgress
        tasks={Array.from({ length: 7 }, (_, index) => task(index))}
        canOpenWorkbench={false}
        sourceTaskProgress="任务进度来自 /api/cluster/live"
        sourceHandoffs="交接统计来自 /api/cluster/live"
        needsReplanSignal={signal}
      />
    );
    const view = render(board(0));
    const search = view.container.querySelector('#live-task-search') as HTMLInputElement;
    const ready = screen.getByRole('checkbox', { name: '仅显示可解任务' }) as HTMLInputElement;
    fireEvent.change(search, { target: { value: 'Part' } });
    fireEvent.click(ready);
    expect(search.value).toBe('Part');
    expect(ready.checked).toBe(true);

    view.rerender(board(1));

    expect(search.value).toBe('');
    expect(ready.checked).toBe(false);
    expect(
      (screen.getByRole('checkbox', { name: '仅显示待重规划任务' }) as HTMLInputElement).checked,
    ).toBe(true);
  });
});
