import { describe, expect, it } from 'vitest';
import {
  SPINE_METRICS,
  flattenSpine,
  rootIds,
  spineLayout,
  spineRowVisible,
  treeModeFromSearch,
  type SpineRow,
} from '../src/features/workbench/spine';
import type { NodeRow } from '../src/features/workbench/types';

function node(id: string, parent: string | null, status = 'OPEN'): NodeRow {
  return { node_id: id, parent_node_id: parent, status, statement: '', depends_on: [] };
}

describe('treeModeFromSearch', () => {
  it('defaults to the spine tree on dev and keeps classic as an opt-out', () => {
    expect(treeModeFromSearch('')).toBe('spine');
    expect(treeModeFromSearch('?token=dev-admin')).toBe('spine');
    expect(treeModeFromSearch('?tree=spine')).toBe('spine');
    expect(treeModeFromSearch('?tree=classic')).toBe('classic');
  });
});

describe('flattenSpine', () => {
  const nodes = [node('root', null), node('a', 'root'), node('a1', 'a'), node('b', 'root')];

  it('walks depth-first and records ancestry', () => {
    const rows = flattenSpine(nodes);
    expect(rows.map((row) => row.node.node_id)).toEqual(['root', 'a', 'a1', 'b']);
    expect(rows.map((row) => row.depth)).toEqual([0, 1, 2, 1]);
    expect(rows[2].chain).toEqual(['root', 'a']);
  });

  it('marks nodes that have children', () => {
    const rows = flattenSpine(nodes);
    expect(rows.find((row) => row.node.node_id === 'root')?.hasChildren).toBe(true);
    expect(rows.find((row) => row.node.node_id === 'a1')?.hasChildren).toBe(false);
  });

  it('keeps unreachable nodes out of the tree (same as the nested renderer)', () => {
    const rows = flattenSpine([node('root', null), node('orphan', 'missing')]);
    expect(rows.map((row) => row.node.node_id)).toEqual(['root']);
  });
});

describe('spineLayout', () => {
  const wide = SPINE_METRICS.wide;

  it('adds one rail per ancestor up to the cap', () => {
    expect(spineLayout(0, wide)).toMatchObject({ rails: [], hasTrunk: false, selfX: 10, branchX: 10 });
    expect(spineLayout(2, wide).rails).toEqual([10, 18]);
    expect(spineLayout(2, wide).selfX).toBe(26);
    expect(spineLayout(2, wide).branchX).toBe(18);
  });

  it('collapses levels deeper than the cap into the trunk', () => {
    const layout = spineLayout(12, wide);
    expect(layout.rails).toEqual([10, 18, 26, 34, 42]);
    expect(layout.trunkX).toBe(50);
    expect(layout.hasTrunk).toBe(true);
    expect(layout.selfX).toBe(50);
    expect(layout.branchX).toBe(50);
  });

  it('uses the compact metrics on narrow screens', () => {
    const compact = SPINE_METRICS.compact;
    expect(spineLayout(2, compact).rails).toEqual([7, 12]);
    expect(spineLayout(9, compact).trunkX).toBe(27);
  });
});

describe('spineRowVisible', () => {
  const rows: SpineRow[] = flattenSpine([node('root', null), node('a', 'root'), node('a1', 'a')]);
  const all = () => true;

  it('requires every ancestor to be open', () => {
    const open = new Set(['root']);
    expect(spineRowVisible(rows[0], open, all)).toBe(true);
    expect(spineRowVisible(rows[1], open, all)).toBe(true);
    expect(spineRowVisible(rows[2], open, all)).toBe(false);
  });

  it('hides the subtree when an ancestor is filtered out', () => {
    const open = new Set(['root', 'a']);
    const matches = (id: string) => id !== 'a';
    expect(spineRowVisible(rows[1], open, matches)).toBe(false);
    expect(spineRowVisible(rows[2], open, matches)).toBe(false);
  });
});

describe('rootIds', () => {
  it('returns only depth-0 nodes', () => {
    const rows = flattenSpine([node('root', null), node('a', 'root'), node('b', null)]);
    expect([...rootIds(rows)]).toEqual(['root', 'b']);
  });
});
