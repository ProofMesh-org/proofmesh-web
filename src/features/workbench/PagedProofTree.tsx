import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ApiError, errorMessage } from '@/api/client';
import { reads } from '@/api/endpoints';
import type { TreeFilter, TreeRow, TreeScope } from '@/api/taskTree';
import { useQuery, useRetryCountdown } from '@/core/hooks';
import { useSessionAccess } from '@/core/session';
import { NodeInspector, type NodeInspectorProps } from './NodeInspector';
import { ProofTreeRow } from './ProofTreeRow';
import { useTreePage, type BranchMemory } from './useTreePage';
import { withObservedLock, type ObservedLocks } from './observedLocks';
import { hasFailureHistory, MAX_VISUAL_DEPTH, type FlatTreeNode } from './utils';

interface TreeProps {
  root: TreeRow | null;
  observedLocks?: ObservedLocks;
  total: number;
  query: string;
  filter: TreeFilter;
  clearFilters: () => void;
  refreshOverview: () => void;
  selectedNodeId: string | null;
  inspector: Omit<NodeInspectorProps, 'item'>;
}

interface TreeView {
  taskId: string;
  revision: number;
  memory: BranchMemory;
  selectedNodeId: string | null;
  select: (nodeId: string) => void;
  pageVersions: Map<string, number>;
  observedLocks?: ObservedLocks;
  invalidate: (parent?: string, source?: string, editedParent?: string | null) => void;
}

function asItem(row: TreeRow, depth: number, depthLowerBound = false): FlatTreeNode {
  const node = { ...row, depends_on: [] };
  return {
    node, depth, depthLowerBound,
    visualDepth: Math.min(depth, MAX_VISUAL_DEPTH),
    overflowDepth: Math.max(0, depth - MAX_VISUAL_DEPTH),
    hasFailures: hasFailureHistory(node),
    hasChildren: row.has_children,
  };
}

function useNodePath(taskId: string, start: string | null, revision: string) {
  const { client } = useSessionAccess();
  return useQuery({
    key: start ? JSON.stringify(['wb-node-path', taskId, start, revision]) : null,
    clearOnAccessError: true,
    fetcher: async (signal) => {
      const page = await reads.taskNodePath(client, taskId, start!, signal);
      const ids = new Set<string>();
      if (page?.task_id !== taskId || !Array.isArray(page.items) || page.items[0]?.node_id !== start ||
          page.items.length > 50 || page.items.some((item, index) => {
            if (typeof item?.node_id !== 'string' || !item.node_id || ids.has(item.node_id)) return true;
            ids.add(item.node_id);
            return item.parent_node_id !== (page.items[index + 1]?.node_id ?? page.next_parent_id);
          }) ||
          (page.next_parent_id !== null && (typeof page.next_parent_id !== 'string' ||
            !page.next_parent_id || ids.has(page.next_parent_id)))) {
        throw new Error('所选节点路径与当前任务不匹配。');
      }
      return page;
    },
  });
}

function pathItem(rows: TreeRow[]) {
  const partial = Boolean(rows.at(-1)?.parent_node_id);
  return rows[0] ? asItem(rows[0], rows.length - 1 + Number(partial), partial) : null;
}

export function PagedProofTree({
  root, total, query, filter, clearFilters, refreshOverview, selectedNodeId, inspector, observedLocks,
}: TreeProps) {
  const [memory] = useState<BranchMemory>(() => ({
    expanded: new Map(), pages: new Map(), activePages: new Map(),
  }));
  const [changes, setChanges] = useState(() => ({ serial: 0, pages: new Map<string, number>() }));
  const revision = JSON.stringify([inspector.taskUpdatedAt, changes.serial]);
  const selection = useNodePath(inspector.taskId, selectedNodeId, revision);
  const [focus, setFocus] = useState<{ item: FlatTreeNode; revision: string } | null>(null);
  // Browsing a deep branch survives selecting a child. On replan, resolve
  // the branch again instead of retaining a possibly pruned node snapshot.
  const staleFocus = focus && focus.revision !== revision;
  const focusId = staleFocus ? focus.item.node.node_id : null;
  const lookup = useNodePath(inspector.taskId, focusId !== selectedNodeId ? focusId : null, revision);
  const focusPath = focusId === selectedNodeId ? selection : lookup;
  useEffect(() => {
    if (!staleFocus) return;
    if (focusPath.error instanceof ApiError && focusPath.error.status === 404) setFocus(null);
    else if (focusPath.data) {
      const item = pathItem(focusPath.data.items);
      setFocus(item ? { item, revision } : null);
    }
  }, [staleFocus, focusPath.data, focusPath.error, revision]);
  const [needle, setNeedle] = useState(query);
  const searching = filter !== 'ALL' || query !== '';
  useEffect(() => {
    const timer = window.setTimeout(() => setNeedle(query), 220);
    return () => window.clearTimeout(timer);
  }, [query]);
  const tree: TreeView = {
    taskId: inspector.taskId, revision: inspector.taskUpdatedAt, memory,
    selectedNodeId, select: inspector.onSelectNode,
    pageVersions: changes.pages, observedLocks,
    invalidate: (parent, source, editedParent) => {
      if (source) memory.activePages.delete(source);
      // Update summaries on incoming edges and other windows of the same
      // shared subtree, including another occurrence whose first request is
      // still pending. The source has just loaded fresh data. An expired
      // search has no parent scope, so invalidate all hidden windows.
      const cached = [...memory.pages].filter(([key, view]) =>
        key !== source && (!parent || view.parent === parent || view.page.items.some((row) => row.node_id === parent)),
      ).map(([key]) => key);
      const active = [...memory.activePages].filter(([key, pageParent]) =>
        key !== source && (!parent || pageParent === parent || pageParent === editedParent),
      ).map(([key]) => key);
      const affected = new Set([...cached, ...active]);
      // A leaf edit may add or remove a match from the active search.
      // Ordinary paging already validated its own source window.
      if (editedParent !== undefined && searching) affected.add('');
      setChanges(({ serial, pages }) => {
        const next = new Map(pages);
        for (const key of affected) next.set(key, serial + 1);
        return { serial: serial + 1, pages: next };
      });
      refreshOverview();
    },
  };
  const browse = (item: FlatTreeNode) => {
    clearFilters();
    setFocus(item.node.node_id === root?.node_id ? null : { item, revision });
  };
  const start = useMemo(() => {
    const item = focus?.item ?? (root ? asItem(root, 0) : null);
    return item && observedLocks ? { ...item, node: withObservedLock(item.node, observedLocks) } : item;
  }, [focus, root, observedLocks]);
  const list = useRef<HTMLElement>(null);
  // The scrollport is shared, but the root and each focused subtree retain
  // their own positions. A new search always starts at the first match.
  const positions = useRef(new Map<string, number>());
  const viewId = searching ? null : start?.node.node_id;
  useLayoutEffect(() => {
    if (list.current) list.current.scrollTop = viewId ? positions.current.get(viewId) ?? 0 : 0;
  }, [viewId, query, filter]);
  const details = useRef<HTMLDivElement>(null);
  const jump = (target: HTMLElement | null) => {
    target?.focus({ preventScroll: true });
    target?.scrollIntoView?.({ block: 'start' });
  };

  return (
    <div className="wb-tree-layout">
      <section
        ref={list}
        tabIndex={-1}
        className="card wb-tree-panel wb-paged-tree"
        aria-label="证明树列表"
        onScroll={(event) => { if (viewId) positions.current.set(viewId, event.currentTarget.scrollTop); }}
      >
        {selectedNodeId && (
          <button type="button" className="button button-small wb-tree-jump" onClick={() => jump(details.current)}>
            查看所选节点详情
          </button>
        )}
        {searching ? (
          needle !== query ? <p className="hint" role="status">正在检索…</p> : (
            <NodePage key={JSON.stringify([query, filter])} tree={tree} q={query} status={filter} />
          )
        ) : start ? (
          <>
            {focus && (
              <button type="button" className="button button-small button-quiet" onClick={() => setFocus(null)}>
                返回根节点
              </button>
            )}
            {staleFocus && focusPath.error ? (
              <p role="alert">{errorMessage(focusPath.error)}</p>
            ) : (
              <ul className="wb-tree-list" role="list" aria-busy={Boolean(staleFocus)}>
                <Branch key={start.node.node_id} tree={tree} item={start} ancestors={[]} />
              </ul>
            )}
          </>
        ) : <p className="empty">{total ? '未提供根节点，可检索全题。' : '该任务暂无证明节点'}</p>}
      </section>

      {selectedNodeId ? (
        <div ref={details} tabIndex={-1} className="wb-paged-details stack" data-gap="sm">
          <button type="button" className="button button-small wb-tree-jump" onClick={() => jump(list.current)}>
            返回证明树
          </button>
          <SelectedPath
            key={JSON.stringify([inspector.taskId, revision, selectedNodeId])}
            inspector={{
              ...inspector,
              onNodeMutated: (nodeId, parentId) => tree.invalidate(nodeId, undefined, parentId),
            }}
            observedLocks={observedLocks}
            target={selectedNodeId}
            selection={selection}
            browse={browse}
          />
        </div>
      ) : <NodeInspector item={null} {...inspector} />}
    </div>
  );
}

function Branch({ tree, item, ancestors, shared }: {
  tree: TreeView;
  item: FlatTreeNode;
  ancestors: string[];
  shared?: boolean;
}) {
  const id = item.node.node_id;
  const path = [...ancestors, id];
  const branch = JSON.stringify(path);
  const [expanded, setExpanded] = useState(() => tree.memory.expanded.get(branch) ?? !ancestors.length);
  const canExpand = item.hasChildren && !ancestors.includes(id);
  const toggle = useCallback(() => {
    tree.memory.expanded.set(branch, !expanded);
    setExpanded(!expanded);
  }, [tree.memory, branch, expanded]);
  return (
    <>
      <ProofTreeRow
        item={item}
        selected={tree.selectedNodeId === id}
        shared={shared}
        expanded={canExpand ? expanded : undefined}
        toggleCollapse={toggle}
        onSelectNode={tree.select}
      />
      {canExpand && expanded && (
        <li>
          <NodePage
            tree={tree}
            branch={branch}
            parent={id}
            parentVersion={item.node.version}
            ancestors={path}
            depth={item.depth + 1}
            depthLowerBound={item.depthLowerBound}
          />
        </li>
      )}
    </>
  );
}

function NodePage({
  tree, parent, parentVersion, branch, ancestors = [], depth = 0, depthLowerBound, q = '', status = 'ALL',
}: {
  tree: TreeView;
  parent?: string;
  parentVersion?: number;
  branch?: string;
  ancestors?: string[];
  depth?: number;
  depthLowerBound?: boolean;
  q?: string;
  status?: TreeFilter;
}) {
  const scope = useMemo<TreeScope>(() => parent ? { parent_node_id: parent } : { q, status }, [parent, q, status]);
  // A parent refresh can keep the same node ID while replacing its children.
  // Retire that version's pending and cached pages without disturbing siblings.
  const revision = JSON.stringify([tree.revision, parentVersion, tree.pageVersions.get(branch ?? '')]);
  const { view, loading, error, retry, request } = useTreePage(
    tree.taskId, revision, scope, tree.memory.pages, () => tree.invalidate(parent, branch), branch,
  );
  const rateLimit = useRetryCountdown(error);
  const pagingDisabled = loading || rateLimit.blocked;
  useEffect(() => {
    if (!branch || !parent || !loading) return;
    tree.memory.activePages.set(branch, parent);
    return () => {
      if (tree.memory.activePages.get(branch) === parent) tree.memory.activePages.delete(branch);
    };
  }, [tree.memory, branch, parent, loading]);
  const next = view?.page.next_cursor;
  const history = view?.history ?? [];
  // Keep the object passed to each memoized row stable on a selection or
  // health change; only the affected row's aria-current needs updating.
  const items = useMemo(() => (view?.page.items ?? []).map((source) => {
    const row = withObservedLock(source, tree.observedLocks);
    if (parent) return { item: asItem(row, depth, depthLowerBound), shared: row.is_shared };
    const ids = row.ancestor_ids ?? [];
    const partial = Boolean(row.ancestors_truncated);
    return {
      item: asItem(row, ids.length + Number(partial), partial),
      path: ids.length ? `${partial ? '… › ' : ''}${ids.join(' › ')}` : undefined,
    };
  }), [view, parent, depth, depthLowerBound, tree.observedLocks]);

  return (
    <div aria-busy={loading}>
      <div className="wb-branch-pager" role="group" aria-label={parent ? `${parent} 的子节点分页` : '搜索结果分页'}>
        <span className="hint" role="status">
          {loading ? '加载中…' : view ? `第 ${history.length + 1} 页 · 本页 ${items.length} 条` : '读取失败'}
        </span>
        <button type="button" className="button button-small button-quiet" disabled={pagingDisabled || !history.length}
          onClick={() => request(history.slice(0, -1))}>上一页</button>
        <button type="button" className="button button-small button-quiet" disabled={pagingDisabled || !next}
          onClick={() => next && request([...history, next])}>下一页</button>
        <button type="button" className="button button-small button-quiet" disabled={pagingDisabled}
          onClick={() => request(history, true)}>刷新</button>
      </div>
      {view?.reset && <p className="hint" role="status">分页位置已失效，已重新读取第一页。</p>}
      {error && (
        <div role="alert" className="notice">
          读取节点失败：{errorMessage(error)}
          <button type="button" className="button button-small" disabled={rateLimit.blocked} onClick={retry}>
            {rateLimit.blocked ? `请等待 ${rateLimit.remainingSeconds} 秒后重试` : '重试'}
          </button>
        </div>
      )}
      {view && !items.length && (
        <p className="hint">{parent ? '该节点暂无子节点' : '没有匹配当前筛选条件的节点'}</p>
      )}
      <ul className="wb-tree-list" role="list">
        {items.map(({ item, shared, path }) => parent ? (
          <Branch key={item.node.node_id} item={item} tree={tree} ancestors={ancestors} shared={shared} />
        ) : (
          <ProofTreeRow
            key={item.node.node_id}
            item={item}
            selected={tree.selectedNodeId === item.node.node_id}
            path={path}
            onSelectNode={tree.select}
          />
        ))}
      </ul>
    </div>
  );
}

/** Resolve an explicit selection independently of all current page windows.
 * A deep link needs one bounded path query, not one request per ancestor. */
function SelectedPath({ inspector, target, browse, selection, observedLocks }: {
  inspector: TreeProps['inspector'];
  target: string;
  browse: (item: FlatTreeNode) => void;
  selection: ReturnType<typeof useNodePath>;
  observedLocks?: ObservedLocks;
}) {
  const [segment, setSegment] = useState<{ start: string; prefix: TreeRow[] } | null>(null);
  const more = useNodePath(inspector.taskId, segment?.start ?? null, target);
  const path = segment ? more : selection;
  const rows = [...(segment?.prefix ?? []), ...(path.data?.items ?? [])];
  const next = path.data?.next_parent_id;
  const broken = new Set(rows.map(row => row.node_id)).size !== rows.length ||
    Boolean(next && rows.some(row => row.node_id === next));
  const denied = path.error instanceof ApiError && [401, 403].includes(path.error.status);
  if (broken || denied) {
    return (
      <div role="alert" className="notice">
        {denied ? '无权读取此节点路径。' : '节点路径已变化，请重新定位。'}
        <button type="button" className="button button-small" onClick={() => {
          setSegment(null);
          selection.refresh();
        }}>重试</button>
      </div>
    );
  }
  const selected = pathItem(rows);
  if (selected) selected.node = withObservedLock(selected.node, observedLocks);

  return (
    <>
      <nav className="card wb-path-card" aria-label="所选节点路径">
        {path.loading && <span role="status" className="hint">正在读取节点路径…</span>}
        {path.error && (
          <div role="alert" className="notice">
            {path.error instanceof ApiError && path.error.status === 404
              ? `节点 ${segment?.start ?? target} 不存在或已剪枝。` : `读取节点路径失败：${errorMessage(path.error)}`}
            <button type="button" className="button button-small" onClick={path.refresh}>重试</button>
          </div>
        )}
        {next && !rows.some((row) => row.node_id === next) && (
          <button type="button" className="button button-small button-quiet" onClick={() => setSegment({ start: next, prefix: rows })}>
            继续上溯
          </button>
        )}
        <div className="wb-path-chain">
          {selected?.depthLowerBound && '… › '}
          {[...rows].reverse().map((row) => (
            <button key={row.node_id} type="button" className="text-button wb-mono" aria-current={row.node_id === target}
              onClick={() => inspector.onSelectNode(row.node_id)}>{row.node_id}</button>
          ))}
        </div>
        {selected?.hasChildren && (
          <button type="button" className="button button-small" onClick={() => browse(selected)}>浏览此分支</button>
        )}
      </nav>
      {selected && <NodeInspector item={selected} {...inspector} />}
    </>
  );
}
