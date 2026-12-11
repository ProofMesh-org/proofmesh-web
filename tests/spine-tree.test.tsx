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

  it('draws the spine rails, trunk and elbow from depth alone', async () => {
    const { container } = render(<SpineTree {...baseProps} nodes={nodes} />);
    await waitFor(() => {
      expect(container.querySelectorAll('#nodes > details.proof-node')).toHaveLength(4);
    });
    const rows = [...container.querySelectorAll('#nodes > details.proof-node')];
    expect(rows[0].querySelectorAll('.spine-rail').length).toBe(1); // self rail only
    expect(rows[1].querySelectorAll('.spine-rail').length).toBe(1); // ancestor rail
    expect(rows[1].querySelector('.spine-branch')).toBeTruthy();
  });

  it('shows the path bar, minimap and outline toggle', async () => {
    const { container } = render(<SpineTree {...baseProps} nodes={nodes} />);
    await waitFor(() => {
      expect(container.querySelectorAll('#nodes > details.proof-node')).toHaveLength(4);
    });
    expect(container.querySelector('.spine-pathbar')).toBeTruthy();
    expect(screen.getByText('路径')).toBeInTheDocument();
    expect(container.querySelectorAll('.spine-tick')).toHaveLength(4);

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
});
