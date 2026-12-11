import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

vi.mock('../src/core/session', () => ({
  useApi: () => ({}),
}));

vi.mock('../src/core/ui', () => ({
  useUI: () => ({
    toast: vi.fn(),
    prompt: vi.fn(async () => null),
    confirm: vi.fn(async () => false),
    setStatus: vi.fn(),
  }),
}));

import { Nodes } from '../src/features/workbench/Nodes';
import { SpineTree } from '../src/features/workbench/SpineTree';
import type { NodeRow } from '../src/features/workbench/types';

function node(id: string, parent: string | null, status = 'OPEN'): NodeRow {
  return { node_id: id, parent_node_id: parent, status, statement: '', depends_on: [] };
}

const nodes = [node('root-a', null), node('a1', 'root-a'), node('root-b', null), node('b1', 'root-b')];

const baseProps = {
  taskId: 'L-demo',
  canManage: false,
  nowSeconds: 1_700_000_000,
  visible: () => true,
  onGuidance: () => undefined,
  onChanged: () => undefined,
  expandAll: { value: true, nonce: 0 },
  leaseEmpty: false,
  noMatch: false,
  onClearFilter: () => undefined,
};

describe('SpineTree', () => {
  it('renders every node as a sibling row of #nodes', async () => {
    const { container } = render(<SpineTree {...baseProps} nodes={nodes} />);
    await waitFor(() => {
      expect(container.querySelectorAll('#nodes > details.proof-node')).toHaveLength(4);
    });
    for (const details of container.querySelectorAll('#nodes > details.proof-node')) {
      expect(details.parentElement?.id).toBe('nodes');
    }
    const chips = [...container.querySelectorAll('#nodes .node-depth')].map((el) => el.textContent);
    expect(chips).toEqual(['L0', 'L1', 'L0', 'L1']);
  });

  it('draws rails at the metrics-derived offsets', async () => {
    const { container } = render(<SpineTree {...baseProps} nodes={nodes} />);
    await waitFor(() => {
      expect(container.querySelectorAll('#nodes > details.proof-node')).toHaveLength(4);
    });
    const rows = [...container.querySelectorAll('#nodes > details.proof-node')];
    const rootRail = rows[0].querySelector('.spine-rail') as HTMLElement;
    const childRail = rows[1].querySelector('.spine-rail') as HTMLElement;
    expect(rootRail.style.left).toBe('10px'); // self rail of the root (depth 0)
    expect(childRail.style.left).toBe('10px'); // first ancestor rail at x0 = 10
    const branch = rows[1].querySelector('.spine-branch') as HTMLElement;
    expect(branch.style.left).toBe('10px');
    expect(branch.style.width).toBe('calc(var(--spine-gutter) - 10px)');
    expect(rows[1].querySelectorAll('.spine-rail')).toHaveLength(1);
  });

  it('shows the path bar, minimap and outline toggle', async () => {
    const { container } = render(<SpineTree {...baseProps} nodes={nodes} />);
    await waitFor(() => {
      expect(container.querySelectorAll('#nodes > details.proof-node')).toHaveLength(4);
    });
    expect(container.querySelector('.spine-pathbar')).toBeTruthy();
    expect(screen.getByText('路径')).toBeInTheDocument();
    await waitFor(() => {
      expect(container.querySelectorAll('.spine-tick')).toHaveLength(4);
    });

    const toggle = screen.getByRole('button', { name: '大纲模式' });
    fireEvent.click(toggle);
    expect(container.querySelector('#nodes')?.className).toContain('outline');
    expect(screen.getByRole('button', { name: '卡片模式' })).toBeInTheDocument();
  });

  it('hides descendants when a row is collapsed', async () => {
    const { container } = render(<SpineTree {...baseProps} nodes={nodes} />);
    await waitFor(() => {
      expect(container.querySelectorAll('#nodes > details.proof-node')).toHaveLength(4);
    });
    const root = container.querySelector('#nodes > details.proof-node') as HTMLDetailsElement;
    root.open = false;
    fireEvent(root, new Event('toggle'));
    await waitFor(() => {
      expect(container.querySelectorAll('#nodes > details.proof-node')).toHaveLength(3);
    });
  });

  it('collapses every row (roots included) via the toolbar intent', async () => {
    const { container, rerender } = render(<SpineTree {...baseProps} nodes={nodes} />);
    await waitFor(() => {
      expect(container.querySelectorAll('#nodes > details.proof-node')).toHaveLength(4);
    });
    rerender(<SpineTree {...baseProps} nodes={nodes} expandAll={{ value: false, nonce: 1 }} />);
    await waitFor(() => {
      expect(container.querySelectorAll('#nodes > details.proof-node')).toHaveLength(2);
    });
    const roots = [...container.querySelectorAll<HTMLDetailsElement>('#nodes > details.proof-node')];
    expect(roots.every((root) => root.open === false)).toBe(true);
    rerender(<SpineTree {...baseProps} nodes={nodes} expandAll={{ value: true, nonce: 2 }} />);
    await waitFor(() => {
      expect(container.querySelectorAll('#nodes > details.proof-node')).toHaveLength(4);
    });
  });

  it('clears the path when the filter hides everything', async () => {
    const { container } = render(<SpineTree {...baseProps} nodes={nodes} visible={() => false} />);
    await waitFor(() => {
      expect(container.querySelector('#nodes > details.proof-node')).toBeNull();
    });
    expect(container.querySelector('.spine-crumb-none')).toBeTruthy();
  });

  it('hides filtered nodes together with their subtree', async () => {
    const { container } = render(
      <SpineTree
        {...baseProps}
        nodes={nodes}
        visible={(row) => row.node_id !== 'root-a'}
      />,
    );
    await waitFor(() => {
      expect(container.querySelectorAll('#nodes > details.proof-node')).toHaveLength(2);
    });
    const ids = [...container.querySelectorAll<HTMLElement>('#nodes > details.proof-node')].map((el) => el.dataset.id);
    expect(ids).toEqual(['root-b', 'b1']);
  });
});

describe('classic Nodes regression', () => {
  it('still renders the nested tree when mode is omitted', () => {
    const { container } = render(<Nodes {...baseProps} nodes={nodes} />);
    const roots = container.querySelectorAll('#nodes > details.proof-node');
    expect(roots).toHaveLength(2);
    const nested = roots[0].querySelector('.node-body details.proof-node');
    expect(nested).toBeTruthy();
    expect(container.querySelector('#nodes')).not.toHaveClass('spine-tree');
  });
});
