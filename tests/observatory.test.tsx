import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { Observatory } from '../src/features/live/Observatory';
import type { LiveSnapshot } from '../src/features/live/types';

function completion(index: number) {
  return {
    node_id: `node-${index}`,
    outcome: 'VERIFIED',
    task_id: `task-${index}`,
    member_key: `member-${index}`,
    model_id: 'model-x',
    harness: 'codex',
    ended_at: 1_767_225_600 + index,
  };
}

function snapshotWith(count: number, verificationCount = 0) {
  return {
    recent_activity: {
      recent_completions: Array.from({ length: count }, (_, index) => completion(index)),
      recent_verifications: Array.from({ length: verificationCount }, (_, index) => ({
        run_id: `run-${index}`,
        node_id: `node-${index}`,
        task_id: `task-${index}`,
        tier: 'A',
        backend: 'lean',
        duration_ms: 100 + index,
        ok: index % 2 === 0,
      })),
      recent_notes: [],
      recent_notes_count: 0,
    },
    runtime: { total_compile_seconds: 0 },
    online: {
      provers: { members: [], active_leased_nodes: 0 },
      verifiers: { busy_slots: 0, total_slots: 0, jobs: { QUEUED: 0 } },
    },
    leaderboards: { members: [], models: [], harnesses: [], verifiers: [] },
  } as unknown as LiveSnapshot;
}

function renderFeed(count: number) {
  return render(<Observatory snapshot={snapshotWith(count)} />);
}

describe('最近成果 feed', () => {
  it('is expanded by default and shows only the first 3 results', () => {
    const { container } = renderFeed(12);
    const details = container.querySelector('#completions-details') as HTMLDetailsElement;
    expect(details).toBeTruthy();
    expect(details.open).toBe(true);
    expect(container.querySelectorAll('#completions .feed')).toHaveLength(3);
  });

  it('「展开更多」shows the first 10 results and「收起」returns to 3', () => {
    const { container } = renderFeed(12);
    const button = screen.getByRole('button', { name: '展开更多' });
    fireEvent.click(button);
    expect(container.querySelectorAll('#completions .feed')).toHaveLength(10);
    const collapse = screen.getByRole('button', { name: '收起' });
    fireEvent.click(collapse);
    expect(container.querySelectorAll('#completions .feed')).toHaveLength(3);
  });

  it('hides the toggle when there are only 3 results', () => {
    renderFeed(3);
    expect(screen.queryByRole('button', { name: '展开更多' })).toBeNull();
  });
});

describe('验证记录 feed', () => {
  it('shows the first 3 runs and expands to 10 with the same control', () => {
    const { container } = render(<Observatory snapshot={snapshotWith(0, 12)} />);
    expect(container.querySelectorAll('#live-runs .feed')).toHaveLength(3);
    fireEvent.click(screen.getByRole('button', { name: '展开更多' }));
    expect(container.querySelectorAll('#live-runs .feed')).toHaveLength(10);
    fireEvent.click(screen.getByRole('button', { name: '收起' }));
    expect(container.querySelectorAll('#live-runs .feed')).toHaveLength(3);
  });
});
