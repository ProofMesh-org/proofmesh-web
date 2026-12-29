import { memo, type CSSProperties } from 'react';
import { Badge } from '@/components/ui';
import { RewardQuoteBadge } from '@/components/PointsRewards';
import { nodeStatusMeta, statementFirstLine, type FlatTreeNode } from './utils';

interface ProofTreeRowProps {
  item: FlatTreeNode;
  selected: boolean;
  expanded?: boolean;
  toggleCollapse?: (nodeId: string) => void;
  shared?: boolean;
  path?: string;
  onSelectNode: (nodeId: string) => void;
}

export const ProofTreeRow = memo(function ProofTreeRow({
  item, selected, expanded, toggleCollapse, onSelectNode, shared, path,
}: ProofTreeRowProps) {
  const { node, depth, visualDepth, overflowDepth } = item;
  const status = nodeStatusMeta(node.status);
  const preview = statementFirstLine(node.statement || '');

  return (
    <li
      className="wb-tree-row"
      data-depth={depth}
      data-visual-depth={visualDepth}
      data-selected={selected ? 'true' : undefined}
      style={{ '--tree-indent': visualDepth } as CSSProperties}
    >
      <div className="wb-tree-item">
        {expanded !== undefined ? (
          <button
            type="button"
            className="wb-tree-caret"
            aria-expanded={expanded}
            aria-label={`${expanded ? '折叠' : '展开'} ${node.node_id} 的子节点`}
            onClick={() => toggleCollapse?.(node.node_id)}
          >
            {expanded ? '▾' : '▸'}
          </button>
        ) : (
          <span className="wb-tree-caret-spacer" aria-hidden="true">
            {depth > 0 ? '·' : ''}
          </span>
        )}

        <button
          type="button"
          className="wb-tree-select"
          aria-current={selected ? 'true' : undefined}
          onClick={() => onSelectNode(node.node_id)}
        >
          <div className="wb-tree-head">
            <span className="wb-mono wb-node-id">{node.node_id}</span>
            {shared ? <Badge tone="muted">共享依赖</Badge> : null}
            {item.depthLowerBound ? (
              <span className="wb-depth-badge">L≥{depth}</span>
            ) : overflowDepth > 0 ? (
              <span
                className="wb-depth-badge"
                data-overflow="true"
                title={`实际层级 L${depth}（超出第 4 级视觉缩进 +${overflowDepth}）`}
              >
                <span aria-hidden="true">L{depth} +{overflowDepth}</span>
                <span className="sr-only">第 {depth} 级，超出缩进上限 {overflowDepth} 级</span>
              </span>
            ) : depth > 0 ? (
              <span className="wb-depth-badge">L{depth}</span>
            ) : null}
            <Badge tone={status.tone}>{status.label}</Badge>
            <RewardQuoteBadge quote={node.reward_quote} />
            {node.dispatch_paused ? <Badge tone="pit">暂停</Badge> : null}
            {node.min_tier ? <span className="wb-chip wb-mono">≥{node.min_tier}</span> : null}
            {node.preferred_tier ? (
              <span className="wb-chip wb-mono">优{node.preferred_tier}</span>
            ) : null}
            {item.hasFailures ? <Badge tone="muted">有失败记录</Badge> : null}
          </div>
          {preview ? <p className="wb-tree-preview wb-mono">{preview}</p> : null}
          {path ? <span className="wb-tree-meta wb-node-path">{path}</span> : null}
          {node.status !== 'VERIFYING' && (node.claimed_by || node.planner_guidance) ? (
            <div className="wb-tree-foot">
              {node.claimed_by ? (
                <span className="wb-tree-meta">认领：{node.claimed_by}</span>
              ) : null}
              {node.planner_guidance ? (
                <span className="wb-tree-meta wb-tree-meta-accent">含权威指引</span>
              ) : null}
            </div>
          ) : null}
        </button>
      </div>
    </li>
  );
});
