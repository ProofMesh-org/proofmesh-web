/* Sub-tab 1: Proof Tree with depth <= 4 visual indentation cap (#69) + side NodeInspector. */

import { memo, useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { NodeDetail, TaskDetail } from '@/api/types';
import type { TreeFilter } from '@/api/taskTree';
import type { WorkbenchTree } from './observedLocks';
import { formatInteger } from '@/core/format';
import { useSlidingIndicator } from '@/core/useSlidingIndicator';
import { NodeInspector } from './NodeInspector';
import { PagedProofTree } from './PagedProofTree';
import { ProofTreeRow } from './ProofTreeRow';
import { buildFlatTree, type FlatTreeNode } from './utils';

const NODE_FILTERS: Array<{ id: TreeFilter; label: string }> = [
  { id: 'ALL', label: '全部' },
  { id: 'OPEN', label: '待认领' },
  { id: 'LEASED', label: '证明中' },
  { id: 'STAGED', label: '等待首证' },
  { id: 'VERIFYING', label: '核验中' },
  { id: 'VERIFIED', label: '已验证' },
  { id: 'DECOMPOSED', label: '已拆解' },
  { id: 'NEEDS_REPLAN', label: '待重规划' },
  { id: 'PAUSED', label: '已暂停' },
  { id: 'FAILED_HISTORY', label: '含失败记录' },
];

export interface ProofTreeTabProps {
  task: TaskDetail | WorkbenchTree;
  taskUpdatedAt: number;
  refreshOverview: () => void;
  selectedNodeId: string | null;
  onSelectNode: (nodeId: string) => void;
  canManage: boolean;
  canVerifyDraft: boolean;
  isPlannerNonOwner: boolean;
  onOpenDraft: (nodeId: string) => void;
  onObserveNodeDetail?: (detail: NodeDetail) => void;
  onMutated: () => void;
}

export function ProofTreeTab({
  task,
  taskUpdatedAt,
  refreshOverview,
  selectedNodeId,
  onSelectNode,
  canManage,
  canVerifyDraft,
  isPlannerNonOwner,
  onOpenDraft,
  onObserveNodeDetail,
  onMutated,
}: ProofTreeTabProps) {
  const [requestedFilter, setFilter] = useState<TreeFilter>('ALL');
  const [query, setQuery] = useState('');
  const deferredQuery = useDeferredValue(query);
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());

  const tree = 'nodes' in task ? null : task;
  const nodes = 'nodes' in task ? task.nodes : null;
  const flatNodes = useMemo(() => nodes ? buildFlatTree(nodes) : [], [nodes]);
  const flatNodeById = useMemo(
    () => new Map(flatNodes.map((item) => [item.node.node_id, item])),
    [flatNodes],
  );

  const { counts, missingHistory } = useMemo(() => {
    if (tree) return { counts: tree.counts, missingHistory: tree.counts.FAILED_HISTORY == null ? 1 : 0 };
    let missingHistory = 0;
    const counts: Record<TreeFilter, number> = {
      ALL: flatNodes.length,
      OPEN: 0,
      LEASED: 0,
      STAGED: 0,
      VERIFYING: 0,
      VERIFIED: 0,
      DECOMPOSED: 0,
      NEEDS_REPLAN: 0,
      PAUSED: 0,
      FAILED_HISTORY: 0,
    };
    for (const { node, hasFailures } of flatNodes) {
      if (node.status === 'OPEN') counts.OPEN += 1;
      else if (node.status === 'LEASED') counts.LEASED += 1;
      else if (node.status === 'STAGED') counts.STAGED += 1;
      else if (node.status === 'VERIFYING') counts.VERIFYING += 1;
      else if (node.status === 'VERIFIED') counts.VERIFIED += 1;
      else if (node.status === 'DECOMPOSED') counts.DECOMPOSED += 1;
      else if (node.status === 'NEEDS_REPLAN') counts.NEEDS_REPLAN += 1;
      if (node.dispatch_paused) counts.PAUSED += 1;
      if (hasFailures === null) missingHistory += 1;
      else if (hasFailures) counts.FAILED_HISTORY += 1;
    }
    return { counts, missingHistory };
  }, [flatNodes, tree]);

  // A refresh can replace a complete overview with an older or partial one.
  // New servers expose an explicit count even when it is zero. Full lists
  // filter locally, so a positive observation there is sufficient.
  const hasVerifying = Number.isSafeInteger(counts.VERIFYING) && (counts.VERIFYING ?? -1) >= (tree ? 0 : 1);
  const hasStaged = Number.isSafeInteger(counts.STAGED) && (counts.STAGED ?? -1) >= (tree ? 0 : 1);
  const unsupported = (requestedFilter === 'STAGED' && !hasStaged) ||
    (requestedFilter === 'FAILED_HISTORY' && missingHistory > 0) ||
    (requestedFilter === 'VERIFYING' && !hasVerifying);
  const filter = unsupported ? 'ALL' : requestedFilter;
  const nodeFilterTabsRef = useSlidingIndicator<HTMLDivElement>(filter);
  useEffect(() => {
    if (filter !== requestedFilter) setFilter(filter);
  }, [filter, requestedFilter]);

  const effectiveLocalQuery =
    !tree && flatNodes.length > 300 ? (query === '' ? '' : deferredQuery) : query;
  const localNeedle = !tree ? effectiveLocalQuery.trim().toLowerCase() : '';
  const hasLocalQuery = !tree && localNeedle.length > 0;
  const searchHaystacks = useMemo(() => {
    if (!hasLocalQuery) return null;
    return flatNodes.map(({ node }) =>
      [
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
        .toLowerCase(),
    );
  }, [flatNodes, hasLocalQuery]);

  const filteringActive = filter !== 'ALL' || (tree ? query.trim().length > 0 : hasLocalQuery);

  const visibleNodes = useMemo(() => {
    if (tree) return [];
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
    return flatNodes.filter((item, index) => {
      const { node } = item;

      if (filter === 'PAUSED' && !node.dispatch_paused) return false;
      else if (filter === 'FAILED_HISTORY' && !item.hasFailures) return false;
      else if (filter !== 'ALL' && filter !== 'PAUSED' && filter !== 'FAILED_HISTORY' && node.status !== filter) {
        return false;
      }

      if (!localNeedle) return true;
      return (searchHaystacks?.[index] ?? '').includes(localNeedle);
    });
  }, [tree, flatNodes, filter, localNeedle, searchHaystacks, collapsed, filteringActive]);

  const selectedItem: FlatTreeNode | null = useMemo(
    () => (selectedNodeId ? flatNodeById.get(selectedNodeId) ?? null : flatNodes[0] ?? null),
    [flatNodeById, flatNodes, selectedNodeId],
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
  const allCollapsed = useMemo(
    () => parentIds.length > 0 && parentIds.every((id) => collapsed.has(id)),
    [parentIds, collapsed],
  );

  const maxDepth = useMemo(() => flatNodes.reduce((max, item) => Math.max(max, item.depth), 0), [flatNodes]);

  const clearFilters = () => {
    setFilter('ALL');
    setQuery('');
  };
  // The router replaces its search-param setter on every selection. Use
  // the latest committed handler without invalidating all other rows.
  const selectRef = useRef(onSelectNode);
  useLayoutEffect(() => { selectRef.current = onSelectNode; }, [onSelectNode]);
  const select = useCallback((id: string) => selectRef.current(id), []);

  const inspector = {
    taskId: task.task_id, taskUpdatedAt, serverTime: task.server_time,
    solvability: task.solvability, solvabilityTags: task.solvability_tags,
    canManage, canVerifyDraft, isPlannerNonOwner, onSelectNode: select, onOpenDraft, onObserveNodeDetail, onMutated,
  };

  return (
    <div className="stack">
      {!tree && selectedNodeId && !selectedItem && (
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
              maxLength={tree ? 256 : undefined}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
            <div className="cluster">
              <span className="hint wb-mono">
                {tree ? `全题 ${formatInteger(counts.ALL)} 节点` : filteringActive
                  ? `显示 ${formatInteger(visibleNodes.length)} / ${formatInteger(flatNodes.length)} 节点`
                  : `共 ${formatInteger(flatNodes.length)} 节点 · 最大深度 L${maxDepth}`}
              </span>
              {tree && filteringActive ? (
                <button type="button" className="button button-small button-quiet" onClick={clearFilters}>
                  清除筛选
                </button>
              ) : parentIds.length > 0 ? (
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

          <div ref={nodeFilterTabsRef} className="wb-pills sliding-tabs" role="group" aria-label="按节点状态筛选">
            <span className="sliding-indicator" aria-hidden="true" />
            {NODE_FILTERS.filter(item =>
              (item.id !== 'VERIFYING' || hasVerifying) && (item.id !== 'STAGED' || hasStaged),
            ).map((item) => {
              const count = counts[item.id];
              const unavailableHistory = item.id === 'FAILED_HISTORY' && missingHistory > 0;
              const isEmpty = !unavailableHistory && item.id !== 'ALL' && count === 0 && filter !== item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  className="wb-pill"
                  data-empty={isEmpty ? 'true' : undefined}
                  title={isEmpty ? `当前暂无「${item.label}」节点` : undefined}
                  aria-pressed={filter === item.id}
                  disabled={unavailableHistory}
                  onClick={() => setFilter(item.id)}
                >
                  <span>{item.label}</span>
                  <span className="wb-pill-count">
                    {unavailableHistory
                      ? tree || missingHistory === flatNodes.length ? '未提供' : '部分未提供'
                      : formatInteger(count)}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      </section>

      {tree ? (
        <PagedProofTree
          root={tree.root}
          observedLocks={tree.observedLocks}
          total={tree.counts.ALL}
          query={query.trim()}
          filter={filter}
          clearFilters={clearFilters}
          refreshOverview={refreshOverview}
          selectedNodeId={selectedNodeId}
          inspector={inspector}
        />
      ) : (
        <div className="wb-tree-layout">
          <section className="card wb-tree-panel" aria-label="证明树列表">
            {visibleNodes.length === 0 ? (
              <div className="empty">
                <p>{filteringActive ? '没有匹配当前筛选条件的节点' : '该任务暂无证明节点'}</p>
                {filteringActive ? (
                  <button
                    type="button"
                    className="button button-small button-quiet"
                    onClick={clearFilters}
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
                onSelectNode={select}
              />
            )}
          </section>

          <NodeInspector key={selectedItem?.node.node_id} item={selectedItem} {...inspector} />
        </div>
      )}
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
  return (
    <ul className="wb-tree-list" role="list">
      {items.map((item) => (
        <ProofTreeRow
          key={item.node.node_id}
          item={item}
          selected={selected === item}
          expanded={item.hasChildren && !filteringActive ? !collapsed.has(item.node.node_id) : undefined}
          toggleCollapse={toggleCollapse}
          onSelectNode={onSelectNode}
        />
      ))}
    </ul>
  );
});
