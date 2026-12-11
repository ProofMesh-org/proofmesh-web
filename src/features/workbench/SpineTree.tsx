/* Proof Spine tree (#69).
 *
 * All nodes are rendered as flat sibling rows of `#nodes`; depth is carried by a
 * fixed-width gutter on the left, so the content column keeps a constant width
 * at any nesting depth. Includes the sticky path bar, hover path highlight,
 * outline mode and the minimap.
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { NodeCard } from './NodeCard';
import type { NodeRow } from './types';
import {
  SPINE_METRICS,
  flattenSpine,
  rootIds,
  spineLayout,
  spineRowVisible,
  type SpineRow,
} from './spine';

export interface SpineTreeProps {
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
}

interface RowOffset {
  id: string;
  top: number;
  bottom: number;
  depth: number;
  status: string;
}

function useCompact(): boolean {
  const query = '(max-width: 680px)';
  const [compact, setCompact] = useState(
    () => typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(query).matches,
  );
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const list = window.matchMedia(query);
    const onChange = () => setCompact(list.matches);
    list.addEventListener('change', onChange);
    return () => list.removeEventListener('change', onChange);
  }, []);
  return compact;
}

const ignoreRef = () => undefined;

function crumbLabel(row: SpineRow, max = 26): string {
  const id = row.node.node_id;
  return id.length > max ? `${id.slice(0, max - 1)}…` : id;
}

export function SpineTree({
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
}: SpineTreeProps) {
  const compact = useCompact();
  const rows = useMemo(() => flattenSpine(nodes), [nodes]);
  const rowById = useMemo(() => new Map(rows.map((row) => [row.node.node_id, row])), [rows]);
  const roots = useMemo(() => rootIds(rows), [rows]);
  const rootsRef = useRef(roots);
  rootsRef.current = roots;
  const metrics = compact ? SPINE_METRICS.compact : SPINE_METRICS.wide;

  /* `null` means "roots open by default"; the first toggle materialises a Set,
   * which avoids the one-frame flash of a roots-only first paint. */
  const [openSet, setOpenSet] = useState<Set<string> | null>(null);
  const open = openSet ?? roots;
  const [hoverId, setHoverId] = useState<string | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [outline, setOutline] = useState(false);
  const [offsets, setOffsets] = useState<RowOffset[]>([]);

  /* Drop ids that disappeared during a poll refresh. */
  useEffect(() => {
    setOpenSet((prev) => {
      if (!prev) return prev;
      const ids = new Set(rows.map((row) => row.node.node_id));
      let changed = false;
      for (const id of prev) {
        if (!ids.has(id)) {
          changed = true;
          break;
        }
      }
      if (!changed) return prev;
      return new Set([...prev].filter((id) => ids.has(id)));
    });
  }, [rows]);

  /* "展开全部 / 折叠全部" from the workbench toolbar. "Collapse all" matches the
   * classic tree: every row (including roots) closes, roots stay visible. */
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  useEffect(() => {
    if (!expandAll.nonce) return;
    const current = rowsRef.current;
    setOpenSet(expandAll.value ? new Set(current.map((row) => row.node.node_id)) : new Set());
  }, [expandAll]);

  const matchMap = new Map(nodes.map((node) => [node.node_id, visible(node)]));
  const visibleRows = rows.filter((row) =>
    spineRowVisible(row, open, (id) => matchMap.get(id) === true),
  );
  const visibleKey = visibleRows.map((row) => row.node.node_id).join('|');

  const hoverPath = useMemo(() => {
    const path = new Set<string>();
    const row = hoverId ? rowById.get(hoverId) : undefined;
    if (row) {
      for (const id of row.chain) path.add(id);
      path.add(row.node.node_id);
    }
    return path;
  }, [hoverId, rowById]);

  const treeRef = useRef<HTMLDivElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<HTMLDivElement>(null);
  const bandRef = useRef<HTMLDivElement>(null);

  /* Measure every visible row once per layout change; the scroll handler then
   * binary-searches the cached offsets instead of touching the DOM per frame. */
  const measureRows = useCallback(() => {
    const tree = treeRef.current;
    if (!tree) return;
    const base = tree.getBoundingClientRect().top + window.scrollY;
    const next: RowOffset[] = [];
    for (const element of tree.children) {
      if (!(element instanceof HTMLElement) || !element.classList.contains('proof-node')) continue;
      const rect = element.getBoundingClientRect();
      next.push({
        id: element.dataset.id ?? '',
        top: rect.top + window.scrollY - base,
        bottom: rect.bottom + window.scrollY - base,
        depth: Number(element.dataset.depth ?? 0),
        status: element.dataset.status ?? '',
      });
    }
    setOffsets(next);
  }, []);

  const updateMinimap = useCallback(() => {
    const tree = treeRef.current;
    const map = mapRef.current;
    const band = bandRef.current;
    if (!tree || !map || !band) return;
    const treeRect = tree.getBoundingClientRect();
    const mapRect = map.getBoundingClientRect();
    if (treeRect.height <= 0 || mapRect.height <= 0) return;
    const viewTop = Math.max(0, -treeRect.top);
    const viewBottom = Math.min(treeRect.height, window.innerHeight - treeRect.top);
    const top = Math.max(0, Math.min(1, viewTop / treeRect.height));
    const height = Math.max(0.04, Math.min(1 - top, (viewBottom - viewTop) / treeRect.height));
    band.style.top = `${top * 100}%`;
    band.style.height = `${height * 100}%`;
  }, []);

  const computeActive = useCallback(() => {
    const bar = barRef.current;
    const tree = treeRef.current;
    if (!bar || !tree) return;
    if (offsets.length === 0) {
      setActiveId(null);
      if (bandRef.current) {
        bandRef.current.style.top = '0%';
        bandRef.current.style.height = '0%';
      }
      return;
    }
    const treeTop = tree.getBoundingClientRect().top + window.scrollY;
    /* +2px tolerance keeps a row scrolled to `scroll-margin-top` on the
     * current side of the threshold (see --spine-scroll-offset). */
    const limit = window.scrollY + bar.getBoundingClientRect().bottom - treeTop + 2;
    let current = offsets[0].id;
    let low = 0;
    let high = offsets.length - 1;
    while (low <= high) {
      const mid = (low + high) >> 1;
      if (offsets[mid].top <= limit) {
        current = offsets[mid].id;
        low = mid + 1;
      } else {
        high = mid - 1;
      }
    }
    setActiveId((prev) => (prev === current ? prev : current));
    updateMinimap();
  }, [offsets, updateMinimap]);

  /* Recompute row geometry after any layout-affecting change. */
  useLayoutEffect(() => {
    measureRows();
  }, [measureRows, visibleKey, openSet, outline, compact, nodes]);

  /* Height can change without a React render (nested details, fonts, the 900px
   * breakpoint), so watch the tree box as well. */
  useEffect(() => {
    const tree = treeRef.current;
    if (!tree || typeof ResizeObserver === 'undefined') return;
    let frame = 0;
    const schedule = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        measureRows();
      });
    };
    const observer = new ResizeObserver(schedule);
    observer.observe(tree);
    return () => {
      observer.disconnect();
      if (frame) cancelAnimationFrame(frame);
    };
  }, [measureRows]);

  /* A hovered row can disappear through filtering; drop the stale hover path. */
  useEffect(() => {
    setHoverId((prev) => (prev && !visibleRows.some((row) => row.node.node_id === prev) ? null : prev));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visibleKey]);

  useEffect(() => {
    let frame = 0;
    const onScroll = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        computeActive();
      });
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll);
    computeActive();
    return () => {
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [computeActive]);

  const toggle = useCallback((id: string, next: boolean) => {
    setOpenSet((prev) => {
      const base = prev ?? rootsRef.current;
      if (next === base.has(id)) return prev;
      const set = new Set(base);
      if (next) set.add(id);
      else set.delete(id);
      return set;
    });
  }, []);

  const hoverCallback = useCallback((id: string, hovering: boolean) => {
    setHoverId((prev) => (hovering ? id : prev === id ? null : prev));
  }, []);

  const scrollToRow = (id: string) => {
    const element = treeRef.current?.querySelector<HTMLElement>(`[data-id="${CSS.escape(id)}"]`);
    element?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  };

  const pathRow = (hoverId ? rowById.get(hoverId) : null) ?? (activeId ? rowById.get(activeId) : null);
  const pathRows: SpineRow[] = [];
  if (pathRow) {
    for (const id of pathRow.chain) {
      const row = rowById.get(id);
      if (row) pathRows.push(row);
    }
    pathRows.push(pathRow);
  }

  const crumbs: ReactNode[] = [];
  const crumb = (row: SpineRow, current: boolean) => (
    <button
      key={row.node.node_id}
      type="button"
      className={`spine-crumb${current ? ' current' : ''}`}
      title={row.node.node_id}
      aria-current={current ? 'true' : undefined}
      onClick={() => scrollToRow(row.node.node_id)}
    >
      <span className="spine-crumb-level">{`L${row.depth}`}</span>
      {crumbLabel(row, current ? 42 : 24)}
    </button>
  );
  const separator = (key: string) => (
    <span className="spine-crumb-sep" aria-hidden="true" key={key}>
      ›
    </span>
  );
  if (pathRows.length > 0) {
    crumbs.push(crumb(pathRows[0], pathRows.length === 1));
    if (pathRows.length > 4) {
      crumbs.push(separator('sep-0'));
      crumbs.push(
        <span
          className="spine-crumb-more"
          key="more"
          title={pathRows.slice(1, -2).map((row) => `L${row.depth} ${row.node.node_id}`).join('\n')}
        >
          …
        </span>,
      );
      crumbs.push(separator('sep-1'));
      crumbs.push(crumb(pathRows[pathRows.length - 2], false));
    } else {
      for (let index = 1; index < pathRows.length - 1; index += 1) {
        crumbs.push(separator(`sep-${index}`));
        crumbs.push(crumb(pathRows[index], false));
      }
    }
    if (pathRows.length > 1) {
      crumbs.push(separator('sep-last'));
      crumbs.push(crumb(pathRows[pathRows.length - 1], true));
    }
  } else {
    crumbs.push(<span className="spine-crumb-none" key="none">—</span>);
  }

  const treeHeight = offsets.length > 0 ? offsets[offsets.length - 1].bottom : 0;

  return (
    <>
      <div className="spine-pathbar" ref={barRef}>
        <span className="spine-path-label">路径</span>
        <nav className="spine-crumbs" aria-label="当前节点路径">
          {crumbs}
        </nav>
        <button
          type="button"
          className="spine-outline-toggle"
          title={outline ? '显示所有节点正文' : '只显示行头，收起全部正文'}
          onClick={() => setOutline((value) => !value)}
        >
          {outline ? '卡片模式' : '大纲模式'}
        </button>
      </div>

      <div className="spine-shell">
        <div
          id="nodes"
          className={`spine-tree${outline ? ' outline' : ''}`}
          data-task={taskId}
          ref={treeRef}
        >
          {rows.length === 0 ? (
            <p className="note">暂无节点</p>
          ) : (
            visibleRows.map((row) => {
              const id = row.node.node_id;
              return (
                <NodeCard
                  key={id}
                  node={row.node}
                  depth={row.depth}
                  mode="spine"
                  spine={spineLayout(row.depth, metrics)}
                  open={open.has(id)}
                  hasChildren={row.hasChildren}
                  onToggle={(next) => toggle(id, next)}
                  onHover={(hovering) => hoverCallback(id, hovering)}
                  onPath={hoverPath.has(id)}
                  canManage={canManage}
                  taskId={taskId}
                  nowSeconds={nowSeconds}
                  activeLease={Boolean(row.node.lease_expires_at && row.node.lease_expires_at > nowSeconds && row.node.status === 'LEASED')}
                  onGuidance={onGuidance}
                  onChanged={onChanged}
                  registerRef={ignoreRef}
                  visible
                />
              );
            })
          )}
        </div>

        <div className="spine-minimap" ref={mapRef} aria-hidden="true">
          <div className="spine-minimap-viewport" ref={bandRef} />
          {offsets.map((offset) => (
            <button
              key={offset.id}
              type="button"
              tabIndex={-1}
              className={`spine-tick${hoverPath.has(offset.id) ? ' on-path' : ''}`}
              data-status={offset.status}
              title={`L${offset.depth} · ${offset.id}`}
              style={{
                top: `${treeHeight ? (offset.top / treeHeight) * 100 : 0}%`,
                height: `${
                  treeHeight
                    ? Math.min(
                        Math.max(0, ((offset.bottom - offset.top) / treeHeight) * 100),
                        Math.max(0, 100 - (offset.top / treeHeight) * 100),
                      )
                    : 2
                }%`,
              }}
              onClick={() => scrollToRow(offset.id)}
            />
          ))}
        </div>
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
