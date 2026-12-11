/* The proof-node tree with lease filters and the expand-all control. */

import { useEffect, useRef } from 'react';
import { NodeCard } from './NodeCard';
import { SpineTree } from './SpineTree';
import type { TreeMode } from './spine';
import type { NodeRow } from './types';

export function buildNodeTree(nodes: NodeRow[]): Map<string | null, NodeRow[]> {
  const children = new Map<string | null, NodeRow[]>();
  for (const node of nodes) {
    const key = node.parent_node_id ?? null;
    if (!children.has(key)) children.set(key, []);
    children.get(key)!.push(node);
  }
  return children;
}

export function activeLease(node: NodeRow, nowSeconds: number): boolean {
  return node.status === 'LEASED' && Boolean(node.lease_expires_at && node.lease_expires_at > nowSeconds);
}

export interface NodesProps {
  nodes: NodeRow[];
  taskId: string;
  canManage: boolean;
  nowSeconds: number;
  visible: (node: NodeRow) => boolean;
  onGuidance: (node: NodeRow) => void;
  onChanged: () => void;
  expandAll: { value: boolean; nonce: number };
  leaseEmpty: boolean;
  noMatch: boolean;
  onClearFilter: () => void;
  /** `spine` renders the flat Proof Spine tree; omitted keeps the nested fallback. */
  mode?: TreeMode;
}

export function Nodes(props: NodesProps) {
  if (props.mode === 'spine') return <SpineTree {...props} />;
  return <ClassicNodes {...props} />;
}

function ClassicNodes({
  nodes,
  taskId,
  canManage,
  nowSeconds,
  visible,
  onGuidance,
  onChanged,
  expandAll,
  leaseEmpty,
  noMatch,
  onClearFilter,
}: NodesProps) {
  const refs = useRef(new Map<string, HTMLDetailsElement>());

  useEffect(() => {
    if (!expandAll.nonce) return;
    for (const element of refs.current.values()) element.open = expandAll.value;
  }, [expandAll]);

  const tree = buildNodeTree(nodes);
  const roots = tree.get(null) || [];

  const registerRef = (nodeId: string, element: HTMLDetailsElement | null) => {
    if (element) refs.current.set(nodeId, element);
    else refs.current.delete(nodeId);
  };

  const draw = (node: NodeRow, depth: number): React.ReactNode => {
    const kids = tree.get(node.node_id) || [];
    return (
      <NodeCard
        key={node.node_id}
        node={node}
        depth={depth}
        canManage={canManage}
        taskId={taskId}
        nowSeconds={nowSeconds}
        activeLease={activeLease(node, nowSeconds)}
        onGuidance={onGuidance}
        onChanged={onChanged}
        registerRef={registerRef}
        visible={visible(node)}
      >
        {kids.map((child) => draw(child, depth + 1))}
      </NodeCard>
    );
  };

  return (
    <>
      <div id="nodes" data-task={taskId}>
        {nodes.length === 0 ? <p className="note">暂无节点</p> : roots.map((node) => draw(node, 0))}
      </div>
      <p id="no-leases" className="note" hidden={!leaseEmpty}>
        暂无在证节点
      </p>
      <div id="no-matching-nodes" className="row note-empty" hidden={!noMatch}>
        <span>暂无匹配当前筛选条件的节点</span>
        <button type="button" className="lean-cmd" id="clear-node-filter" onClick={onClearFilter}>
          清除筛选
        </button>
      </div>
    </>
  );
}
