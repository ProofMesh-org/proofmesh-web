/* Sub-tab 1: Proof Tree with depth <= 4 visual indentation cap (#69) + side NodeInspector. */

import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import type { TaskDetail } from '@/api/types';
import { Badge } from '@/components/ui';
import { formatInteger } from '@/core/format';
import { NodeInspector } from './NodeInspector';
import {
  buildFlatTree,
  nodeStatusMeta,
  statementFirstLine,
  type FlatTreeNode,
} from './utils';

type NodeFilter =
  | 'ALL'
  | 'OPEN'
  | 'LEASED'
  | 'VERIFIED'
  | 'DECOMPOSED'
  | 'NEEDS_REPLAN'
  | 'PAUSED'
  | 'FAILED_HISTORY';

const NODE_FILTERS: Array<{ id: NodeFilter; label: string }> = [
  { id: 'ALL', label: '全部' },
  { id: 'OPEN', label: 'OPEN' },
  { id: 'LEASED', label: 'LEASED' },
  { id: 'VERIFIED', label: 'VERIFIED' },
  { id: 'DECOMPOSED', label: 'DECOMPOSED' },
  { id: 'NEEDS_REPLAN', label: 'NEEDS_REPLAN' },
  { id: 'PAUSED', label: 'PAUSED' },
  { id: 'FAILED_HISTORY', label: '含失败记录' },
];

export interface ProofTreeTabProps {
  task: TaskDetail;
  taskUpdatedAt: number;
  selectedNodeId: string | null;
  onSelectNode: (nodeId: string) => void;
  canManage: boolean;
  canVerifyDraft: boolean;
  isPlannerNonOwner: boolean;
  onOpenDraft: (nodeId: string) => void;
  onMutated: () => void;
}

export function ProofTreeTab({
  task,
  taskUpdatedAt,
  selectedNodeId,
  onSelectNode,
  canManage,
  canVerifyDraft,
  isPlannerNonOwner,
  onOpenDraft,
  onMutated,
}: ProofTreeTabProps) {
  const [requestedFilter, setFilter] = useState<NodeFilter>('ALL');
  const [query, setQuery] = useState('');
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());

  const flatNodes = useMemo(() => buildFlatTree(task.nodes ?? []), [task.nodes]);

  const { counts, missingHistory } = useMemo(() => {
    let missingHistory = 0;
    const counts: Record<NodeFilter, number> = {
      ALL: flatNodes.length,
      OPEN: 0,
      LEASED: 0,
      VERIFIED: 0,
      DECOMPOSED: 0,
      NEEDS_REPLAN: 0,
      PAUSED: 0,
      FAILED_HISTORY: 0,
    };
    for (const { node, hasFailures } of flatNodes) {
      if (node.status === 'OPEN') counts.OPEN += 1;
      else if (node.status === 'LEASED') counts.LEASED += 1;
      else if (node.status === 'VERIFIED') counts.VERIFIED += 1;
      else if (node.status === 'DECOMPOSED') counts.DECOMPOSED += 1;
      else if (node.status === 'NEEDS_REPLAN') counts.NEEDS_REPLAN += 1;
      if (node.dispatch_paused) counts.PAUSED += 1;
      if (hasFailures === null) missingHistory += 1;
      else if (hasFailures) counts.FAILED_HISTORY += 1;
    }
    return { counts, missingHistory };
  }, [flatNodes]);

  // A refresh can replace a complete overview with an older or partial one.
  const filter = requestedFilter === 'FAILED_HISTORY' && missingHistory > 0 ? 'ALL' : requestedFilter;
  useEffect(() => {
    if (filter !== requestedFilter) setFilter(filter);
  }, [filter, requestedFilter]);

  const filteringActive = filter !== 'ALL' || query.trim().length > 0;

  const visibleNodes = useMemo(() => {
    if (!filteringActive) {
      if (!collapsed.size) return flatNodes;
      // DFS puts every descendant between its parent and the next row at
      // the same or a shallower depth. Nested folds remain in the set.
      let foldedDepth = Infinity;
      return flatNodes.filter(({ depth, node }) => {
        if (depth > foldedDepth) return false;
        foldedDepth = collapsed.has(node.node_id) ? depth : Infinity;
        return true;
      });
    }
    const needle = query.trim().toLowerCase();
    return flatNodes.filter((item) => {
      const { node } = item;

      if (filter === 'PAUSED' && !node.dispatch_paused) return false;
      else if (filter === 'FAILED_HISTORY' && !item.hasFailures) return false;
      else if (filter !== 'ALL' && filter !== 'PAUSED' && filter !== 'FAILED_HISTORY' && node.status !== filter) {
        return false;
      }

      if (!needle) return true;
      const hay = [
        node.node_id,
        node.status,
        node.statement,
        node.claimed_by ?? '',
        node.contributor ?? '',
        node.planner_guidance ?? '',
        node.pause_reason ?? '',
        node.pause_category ?? '',
      ]
        .join(' ')
        .toLowerCase();
      return hay.includes(needle);
    });
  }, [flatNodes, filter, query, collapsed, filteringActive]);

  const selectedItem: FlatTreeNode | null = useMemo(
    () => selectedNodeId
      ? flatNodes.find((item) => item.node.node_id === selectedNodeId) ?? null
      : flatNodes[0] ?? null,
    [flatNodes, selectedNodeId],
  );

  const toggleCollapse = useCallback((nodeId: string) => {
    setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(nodeId)) next.delete(nodeId);
      else next.add(nodeId);
      return next;
    });
  }, []);

  const parentIds = useMemo(
    () => flatNodes.filter((item) => item.hasChildren).map((item) => item.node.node_id),
    [flatNodes],
  );
  const allCollapsed = parentIds.length > 0 && parentIds.every((id) => collapsed.has(id));

  const maxDepth = useMemo(() => flatNodes.reduce((max, item) => Math.max(max, item.depth), 0), [flatNodes]);

  return (
    <div className="stack">
      {selectedNodeId && !selectedItem && (
        <p role="status" className="notice">当前证明树中找不到节点 {selectedNodeId}，请核对节点 ID 或刷新任务。</p>
      )}
      <section className="card wb-toolbar-card" aria-label="证明树筛选">
        <div className="stack" data-gap="sm">
          <div className="wb-filter-bar">
            <input
              type="search"
              className="input wb-search-input"
              placeholder="按节点 ID、命题片段、认领者或指引搜索…"
              aria-label="搜索证明节点"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
            <div className="cluster">
              <span className="hint wb-mono">
                {filteringActive
                  ? `显示 ${formatInteger(visibleNodes.length)} / ${formatInteger(flatNodes.length)} 节点`
                  : `共 ${formatInteger(flatNodes.length)} 节点 · 最大深度 L${maxDepth}`}
              </span>
              {parentIds.length > 0 ? (
                <button
                  type="button"
                  className="button button-small button-quiet"
                  onClick={() => setCollapsed(allCollapsed ? new Set() : new Set(parentIds))}
                >
                  {allCollapsed ? '全部展开' : '全部折叠'}
                </button>
              ) : null}
            </div>
          </div>

          <div className="wb-pills" role="group" aria-label="按节点状态筛选">
            {NODE_FILTERS.map((item) => (
              <button
                key={item.id}
                type="button"
                className="wb-pill"
                aria-pressed={filter === item.id}
                disabled={item.id === 'FAILED_HISTORY' && missingHistory > 0}
                onClick={() => setFilter(item.id)}
              >
                <span>{item.label}</span>
                <span className="wb-pill-count">
                  {item.id === 'FAILED_HISTORY' && missingHistory > 0
                    ? missingHistory === flatNodes.length ? '未提供' : '部分未提供'
                    : formatInteger(counts[item.id])}
                </span>
              </button>
            ))}
          </div>
        </div>
      </section>

      <div className="wb-tree-layout">
        <section className="card wb-tree-panel" aria-label="证明树列表">
          {visibleNodes.length === 0 ? (
            <div className="empty">
              <p>{filteringActive ? '没有匹配当前筛选条件的节点' : '该任务暂无证明节点'}</p>
              {filteringActive ? (
                <button
                  type="button"
                  className="button button-small button-quiet"
                  onClick={() => {
                    setFilter('ALL');
                    setQuery('');
                  }}
                >
                  清除筛选
                </button>
              ) : null}
            </div>
          ) : (
            <ProofTreeList
              items={visibleNodes}
              selected={selectedItem}
              collapsed={collapsed}
              filteringActive={filteringActive}
              toggleCollapse={toggleCollapse}
              onSelectNode={onSelectNode}
            />
          )}
        </section>

        <NodeInspector
          key={selectedItem?.node.node_id}
          taskUpdatedAt={taskUpdatedAt}
          taskId={task.task_id}
          item={selectedItem}
          serverTime={task.server_time}
          solvability={task.solvability}
          solvabilityTags={task.solvability_tags}
          canManage={canManage}
          canVerifyDraft={canVerifyDraft}
          isPlannerNonOwner={isPlannerNonOwner}
          onSelectNode={onSelectNode}
          onOpenDraft={onOpenDraft}
          onMutated={onMutated}
        />
      </div>
    </div>
  );
}

interface ProofTreeListProps {
  items: FlatTreeNode[];
  selected: FlatTreeNode | null;
  collapsed: Set<string>;
  filteringActive: boolean;
  toggleCollapse: (nodeId: string) => void;
  onSelectNode: (nodeId: string) => void;
}

const ProofTreeList = memo(function ProofTreeList({
  items, selected, collapsed, filteringActive, toggleCollapse, onSelectNode,
}: ProofTreeListProps) {
  // The router replaces its search-param setter on every selection. Use
  // the latest committed handler without invalidating all other rows.
  const selectRef = useRef(onSelectNode);
  useLayoutEffect(() => { selectRef.current = onSelectNode; }, [onSelectNode]);
  const select = useCallback((id: string) => selectRef.current(id), []);

  return (
    <ul className="wb-tree-list" role="list">
      {items.map((item) => (
        <ProofTreeRow
          key={item.node.node_id}
          item={item}
          selected={selected === item}
          expanded={item.hasChildren && !filteringActive ? !collapsed.has(item.node.node_id) : undefined}
          toggleCollapse={toggleCollapse}
          onSelectNode={select}
        />
      ))}
    </ul>
  );
});

interface ProofTreeRowProps {
  item: FlatTreeNode;
  selected: boolean;
  expanded?: boolean;
  toggleCollapse: (nodeId: string) => void;
  onSelectNode: (nodeId: string) => void;
}

const ProofTreeRow = memo(function ProofTreeRow({
  item, selected, expanded, toggleCollapse, onSelectNode,
}: ProofTreeRowProps) {
  const { node, depth, visualDepth, overflowDepth } = item;
  const status = nodeStatusMeta(node.status);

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
            onClick={() => toggleCollapse(node.node_id)}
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
            {overflowDepth > 0 ? (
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
            {node.dispatch_paused ? <Badge tone="pit">暂停</Badge> : null}
            {node.min_tier ? <span className="wb-chip wb-mono">≥{node.min_tier}</span> : null}
            {node.preferred_tier ? (
              <span className="wb-chip wb-mono">优{node.preferred_tier}</span>
            ) : null}
            {item.hasFailures ? <Badge tone="muted">有失败记录</Badge> : null}
          </div>
          <p className="wb-tree-preview wb-mono">{statementFirstLine(node.statement || '')}</p>
          {(node.claimed_by || node.planner_guidance) ? (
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
