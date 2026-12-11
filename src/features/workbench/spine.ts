/* Proof Spine layout helpers (#69).
 *
 * The flat spine tree renders every node as a sibling row of `#nodes`; depth is
 * expressed by a fixed-width gutter on the left ("spine") instead of nested
 * margins. Content width is therefore constant at any depth.
 */

import type { NodeRow } from './types';

export type TreeMode = 'classic' | 'spine';

/** The flat Proof Spine tree is the default; `?tree=classic` keeps the nested
 *  fallback for one release (escape hatch, not a rollout flag). */
export function treeModeFromSearch(search: string): TreeMode {
  return new URLSearchParams(search).get('tree') === 'classic' ? 'classic' : 'spine';
}

export interface SpineMetrics {
  /** x of the first rail inside the spine gutter. */
  x0: number;
  /** horizontal distance between rails. */
  step: number;
  /** number of distinct ancestor rails before they collapse into the trunk. */
  max: number;
}

export const SPINE_METRICS: { wide: SpineMetrics; compact: SpineMetrics } = {
  wide: { x0: 10, step: 8, max: 5 },
  compact: { x0: 7, step: 5, max: 4 },
};

/** Rail colours live in CSS (`--spine-rail-0` … `--spine-rail-4`) so both themes adapt. */
export const SPINE_RAIL_LEVELS = 5;

export const SPINE_STATUS_COLORS: Record<string, string> = {
  OPEN: 'var(--accent)',
  LEASED: 'var(--lease-accent)',
  DECOMPOSED: 'var(--chart-one)',
  VERIFIED: 'var(--verified-ink)',
  NEEDS_REPLAN: 'var(--error-text)',
  PRUNED: 'var(--muted)',
};

export interface SpineLayout {
  /** x positions of the visible ancestor rails. */
  rails: number[];
  /** x of the elbow that attaches this row to its parent rail. */
  branchX: number;
  /** x of the dotted trunk used by levels deeper than `max`. */
  trunkX: number;
  hasTrunk: boolean;
  /** x of this node's own rail, continued by its children. */
  selfX: number;
}

export function spineLayout(depth: number, metrics: SpineMetrics = SPINE_METRICS.wide): SpineLayout {
  const rails: number[] = [];
  const shown = Math.min(depth, metrics.max);
  for (let i = 0; i < shown; i += 1) rails.push(metrics.x0 + i * metrics.step);
  return {
    rails,
    branchX: depth === 0 ? metrics.x0 : metrics.x0 + Math.min(depth - 1, metrics.max) * metrics.step,
    trunkX: metrics.x0 + metrics.max * metrics.step,
    hasTrunk: depth > metrics.max,
    selfX: metrics.x0 + shown * metrics.step,
  };
}

export interface SpineRow {
  node: NodeRow;
  depth: number;
  /** Ancestor node ids, root first (the node itself is not included). */
  chain: string[];
  hasChildren: boolean;
}

export function flattenSpine(nodes: NodeRow[]): SpineRow[] {
  const byParent = new Map<string | null, NodeRow[]>();
  for (const node of nodes) {
    const key = node.parent_node_id ?? null;
    const list = byParent.get(key);
    if (list) list.push(node);
    else byParent.set(key, [node]);
  }
  const rows: SpineRow[] = [];
  const seen = new Set<string>();
  const walk = (parent: string | null, depth: number, chain: string[]) => {
    for (const node of byParent.get(parent) ?? []) {
      if (seen.has(node.node_id)) continue;
      seen.add(node.node_id);
      rows.push({ node, depth, chain, hasChildren: (byParent.get(node.node_id)?.length ?? 0) > 0 });
      walk(node.node_id, depth + 1, [...chain, node.node_id]);
    }
  };
  walk(null, 0, []);
  return rows;
}

/** A row is shown when every ancestor is open and the whole chain passes the filter. */
export function spineRowVisible(
  row: SpineRow,
  open: ReadonlySet<string>,
  matches: (nodeId: string) => boolean,
): boolean {
  if (!matches(row.node.node_id)) return false;
  for (const id of row.chain) {
    if (!matches(id) || !open.has(id)) return false;
  }
  return true;
}

/** Default open set: roots only (first paint). */
export function rootIds(rows: SpineRow[]): Set<string> {
  return new Set(rows.filter((row) => row.depth === 0).map((row) => row.node.node_id));
}
