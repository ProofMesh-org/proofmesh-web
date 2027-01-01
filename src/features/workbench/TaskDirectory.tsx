/* Task directory landing view (/workbench): search, filters, progress & creation. */

import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ApiError, errorMessage } from '@/api/client';
import { reads } from '@/api/endpoints';
import type { TaskCatalogPage, TaskListItem } from '@/api/types';
import { Badge, Pager, usePagination } from '@/components/ui';
import { formatInteger } from '@/core/format';
import { useQuery } from '@/core/hooks';
import { useSessionAccess } from '@/core/session';
import { taskProgress, taskStatusMeta } from './utils';

type StatusFilter =
  | 'ALL'
  | 'ACTIVE'
  | 'NEEDS_REPLAN'
  | 'PENDING_PROPOSALS'
  | 'MERGED'
  | 'MERGE_FAILED'
  | 'ARCHIVED';

const STATUS_PILLS: Array<{ id: StatusFilter; label: string }> = [
  { id: 'ALL', label: '全部' },
  { id: 'ACTIVE', label: '进行中' },
  { id: 'NEEDS_REPLAN', label: '待重规划' },
  { id: 'PENDING_PROPOSALS', label: '待审提案' },
  { id: 'MERGED', label: '已合并' },
  { id: 'MERGE_FAILED', label: '合并失败' },
  { id: 'ARCHIVED', label: '已归档' },
];

function readStatus(raw: string | null): StatusFilter {
  return STATUS_PILLS.some((pill) => pill.id === raw) ? raw as StatusFilter : 'ALL';
}

function needsAttention(task: TaskListItem): boolean {
  return (
    (task.needs_replan_nodes ?? 0) > 0
    || (task.paused_count ?? 0) > 0
    || Boolean(task.catalogue_paused)
    || task.dispatch_enabled === false
    || task.dispatch_enabled === 0
  );
}

export interface TaskDirectoryProps {
  tasks: TaskListItem[];
  loading: boolean;
  error: Error | null;
  canCreate: boolean;
  pagedCatalog?: boolean;
  catalogRevision?: number;
  onCatalogUnsupported?: () => void;
  onRefresh: () => void;
  onOpenCreate: () => void;
}

const CATALOG_SEARCH_DEBOUNCE_MS = 180;
const CATALOG_MAX_PAGE_SIZE = 100;
const CATALOG_MAX_QUERY_UTF8_BYTES = 512;
const CATALOG_UTF8_ENCODER = new TextEncoder();

function truncateCatalogQueryUtf8(raw: string): string {
  if (raw.length <= 128) return raw;
  if (CATALOG_UTF8_ENCODER.encode(raw).length <= CATALOG_MAX_QUERY_UTF8_BYTES) return raw;
  let bytes = 0;
  let end = 0;
  for (const ch of raw) {
    const code = ch.codePointAt(0)!;
    const chBytes = code <= 0x7f ? 1 : code <= 0x7ff ? 2 : code <= 0xffff ? 3 : 4;
    if (bytes + chBytes > CATALOG_MAX_QUERY_UTF8_BYTES) break;
    bytes += chBytes;
    end += ch.length;
  }
  return raw.slice(0, end);
}

function isLegacyCatalogUnsupported400(message: string): boolean {
  return /\binvalid task catalogue query\b/i.test(message);
}

class CatalogUnsupportedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CatalogUnsupportedError';
  }
}

interface RetainedCatalogSnapshot {
  identity: string;
  paramsKey: string;
  page: number;
  limit: number;
  catalog: TaskCatalogPage;
}

function isTaskCatalogPage(value: unknown): value is TaskCatalogPage {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  if (!Array.isArray(record.items)) return false;
  if (typeof record.total !== 'number' || !Number.isFinite(record.total) || record.total < 0) {
    return false;
  }
  if (
    'page' in record
    && record.page !== undefined
    && (typeof record.page !== 'number' || !Number.isFinite(record.page) || record.page < 1)
  ) {
    return false;
  }
  if (
    'limit' in record
    && record.limit !== undefined
    && (typeof record.limit !== 'number' || !Number.isFinite(record.limit) || record.limit < 1)
  ) {
    return false;
  }
  return true;
}

export function TaskDirectory({
  tasks,
  loading,
  error,
  canCreate,
  pagedCatalog = false,
  catalogRevision = 0,
  onCatalogUnsupported,
  onRefresh,
  onOpenCreate,
}: TaskDirectoryProps) {
  const { client, authEpoch, memberId } = useSessionAccess();
  const catalogIdentity = JSON.stringify([authEpoch, memberId ?? null]);
  const [searchParams, setSearchParams] = useSearchParams();
  const query = searchParams.get('q') ?? '';
  const status = readStatus(searchParams.get('status'));
  const attentionOnly = searchParams.get('attention') === '1';

  const leasedOnly = searchParams.get('leased') === '1';
  const sort = searchParams.get('sort');
  const order: 'recent' | 'leased-asc' | 'leased-desc' =
    sort === 'leased-desc' || sort === 'leased-asc' ? sort : 'recent';
  const isFiltered = query.trim().length > 0 || status !== 'ALL' || attentionOnly || leasedOnly;

  const [catalogPageNum, setCatalogPageNum] = useState(1);
  const [catalogPageSize, setCatalogPageSize] = useState(10);
  const [debouncedQuery, setDebouncedQuery] = useState(() => query.trim());
  useEffect(() => {
    const trimmed = query.trim();
    if (!pagedCatalog || trimmed === '' || trimmed === debouncedQuery) {
      setDebouncedQuery(trimmed);
      return;
    }
    const timer = window.setTimeout(() => setDebouncedQuery(trimmed), CATALOG_SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [pagedCatalog, query, debouncedQuery]);

  const catalogParams = useMemo(
    () => ({
      page: catalogPageNum,
      limit: catalogPageSize,
      q: debouncedQuery,
      status,
      attention: attentionOnly,
      leased: leasedOnly,
      sort: order,
    }),
    [catalogPageNum, catalogPageSize, debouncedQuery, status, attentionOnly, leasedOnly, order],
  );
  const catalogParamsKey = useMemo(() => JSON.stringify(catalogParams), [catalogParams]);

  const catalogQuery = useQuery<TaskCatalogPage>({
    key: pagedCatalog ? JSON.stringify(['wb-catalog', catalogIdentity, catalogRevision, catalogParams]) : null,
    enabled: pagedCatalog,
    clearDataOnUnauthorized: true,
    fetcher: async (signal) => {
      try {
        const payload: unknown = await reads.taskCatalog(client, catalogParams, signal);
        if (!isTaskCatalogPage(payload)) {
          throw new CatalogUnsupportedError('当前 Host 返回的任务目录不是分页结构');
        }
        return payload;
      } catch (caught) {
        if (
          caught instanceof ApiError
          && caught.status === 400
          && isLegacyCatalogUnsupported400(caught.message)
        ) {
          throw new CatalogUnsupportedError(caught.message);
        }
        throw caught;
      }
    },
  });

  useEffect(() => {
    if (pagedCatalog && catalogQuery.error instanceof CatalogUnsupportedError && onCatalogUnsupported) {
      onCatalogUnsupported();
    }
  }, [pagedCatalog, catalogQuery.error, onCatalogUnsupported]);

  const lastCatalogRef = useRef<RetainedCatalogSnapshot | null>(null);
  const lastUnfilteredTotalRef = useRef<{ identity: string; total: number } | null>(null);
  const isCatalogAuthError =
    catalogQuery.error instanceof ApiError && catalogQuery.error.unauthorized;
  if (isCatalogAuthError || (lastCatalogRef.current && lastCatalogRef.current.identity !== catalogIdentity)) {
    lastCatalogRef.current = null;
  }
  if (
    isCatalogAuthError
    || (lastUnfilteredTotalRef.current && lastUnfilteredTotalRef.current.identity !== catalogIdentity)
  ) {
    lastUnfilteredTotalRef.current = null;
  }

  let currentSnapshot: RetainedCatalogSnapshot | null = null;
  if (pagedCatalog && catalogQuery.data && !isCatalogAuthError) {
    const resolvedPage =
      typeof catalogQuery.data.page === 'number' && Number.isSafeInteger(catalogQuery.data.page) && catalogQuery.data.page > 0
        ? catalogQuery.data.page
        : catalogParams.page;
    const resolvedLimit =
      typeof catalogQuery.data.limit === 'number' && Number.isSafeInteger(catalogQuery.data.limit) && catalogQuery.data.limit > 0
        ? catalogQuery.data.limit
        : catalogParams.limit;
    currentSnapshot = {
      identity: catalogIdentity,
      paramsKey: catalogParamsKey,
      page: resolvedPage,
      limit: resolvedLimit,
      catalog: catalogQuery.data,
    };
    lastCatalogRef.current = currentSnapshot;
    if (!debouncedQuery && status === 'ALL' && !attentionOnly && !leasedOnly) {
      lastUnfilteredTotalRef.current = {
        identity: catalogIdentity,
        total: catalogQuery.data.total,
      };
    }
  }
  const retainedSnapshot =
    pagedCatalog && !isCatalogAuthError && lastCatalogRef.current?.identity === catalogIdentity
      ? lastCatalogRef.current
      : null;
  const activeSnapshot = pagedCatalog ? (currentSnapshot ?? retainedSnapshot) : null;
  const activeCatalog = activeSnapshot?.catalog ?? null;
  const retainedUnfilteredTotal =
    pagedCatalog && !isCatalogAuthError && lastUnfilteredTotalRef.current?.identity === catalogIdentity
      ? lastUnfilteredTotalRef.current.total
      : null;

  useEffect(() => {
    if (!pagedCatalog || !catalogQuery.data) return;
    const maxPage = Math.max(1, Math.ceil(catalogQuery.data.total / catalogPageSize));
    if (catalogPageNum > maxPage) {
      setCatalogPageNum(maxPage);
    }
  }, [pagedCatalog, catalogQuery.data, catalogPageNum, catalogPageSize]);

  const setFilter = (patch: { q?: string; status?: StatusFilter; attention?: boolean; leased?: boolean; sort?: string }) => {
    const nextQuery = patch.q ?? query;
    const nextStatus = patch.status ?? status;
    const nextAttention = patch.attention ?? attentionOnly;
    const next = new URLSearchParams(searchParams);
    if (nextQuery) next.set('q', nextQuery);
    else next.delete('q');
    if (nextStatus === 'ALL') next.delete('status');
    else next.set('status', nextStatus);
    if (nextAttention) next.set('attention', '1');
    else next.delete('attention');
    if (patch.leased ?? leasedOnly) next.set('leased', '1');
    else next.delete('leased');
    if (patch.sort === 'recent') next.delete('sort');
    else if (patch.sort) next.set('sort', patch.sort);
    setSearchParams(next, { replace: true });
  };

  const statusCounts = useMemo<Partial<Record<StatusFilter, number>> | null>(() => {
    if (pagedCatalog) {
      if (activeCatalog?.status_counts) {
        return activeCatalog.status_counts as Partial<Record<StatusFilter, number>>;
      }
      if (typeof retainedUnfilteredTotal === 'number') {
        return { ALL: retainedUnfilteredTotal };
      }
      return null;
    }
    const counts: Record<StatusFilter, number> = {
      ALL: tasks.length,
      ACTIVE: 0,
      NEEDS_REPLAN: 0,
      PENDING_PROPOSALS: 0,
      MERGED: 0,
      MERGE_FAILED: 0,
      ARCHIVED: 0,
    };
    for (const task of tasks) {
      if (task.status === 'ACTIVE') counts.ACTIVE += 1;
      else if (task.status === 'MERGED') counts.MERGED += 1;
      else if (task.status === 'MERGE_FAILED') counts.MERGE_FAILED += 1;
      else if (task.status === 'ARCHIVED') counts.ARCHIVED += 1;
      if ((task.needs_replan_nodes ?? 0) > 0) counts.NEEDS_REPLAN += 1;
      if ((task.pending_replan_proposals ?? 0) > 0) counts.PENDING_PROPOSALS += 1;
    }
    return counts;
  }, [pagedCatalog, activeCatalog, retainedUnfilteredTotal, tasks]);

  const attentionCount = useMemo<number | null>(() => {
    if (pagedCatalog) {
      return typeof activeCatalog?.attention_count === 'number' ? activeCatalog.attention_count : null;
    }
    return tasks.filter(needsAttention).length;
  }, [pagedCatalog, activeCatalog, tasks]);

  const filtered = useMemo(() => {
    if (pagedCatalog) return [];
    const needle = query.trim().toLowerCase();
    const rows = tasks.filter((task) => {
      if (leasedOnly && (task.leased_nodes ?? 0) <= 0) return false;
      if (attentionOnly && !needsAttention(task)) return false;
      if (status === 'NEEDS_REPLAN') {
        if ((task.needs_replan_nodes ?? 0) <= 0) return false;
      } else if (status === 'PENDING_PROPOSALS') {
        if ((task.pending_replan_proposals ?? 0) <= 0) return false;
      } else if (status !== 'ALL' && task.status !== status) {
        return false;
      }
      if (!needle) return true;
      const hay = [
        task.task_id,
        task.module_name,
        task.owner_planner ?? '',
        ...(task.tags ?? []),
        ...(task.solvability_tags ?? []),
      ]
        .join(' ')
        .toLowerCase();
      return hay.includes(needle);
    });
    if (order === 'recent') return rows;
    return rows.sort((a, b) => {
      const difference = (a.leased_nodes ?? 0) - (b.leased_nodes ?? 0);
      return (order === 'leased-desc' ? -difference : difference) || a.task_id.localeCompare(b.task_id);
    });
  }, [pagedCatalog, tasks, query, status, attentionOnly, leasedOnly, order]);

  const localPager = usePagination(filtered.length, 10);
  const resetPage = () => {
    if (pagedCatalog) setCatalogPageNum(1);
    else localPager.setPage(1);
  };

  const isFallingBackToLegacy =
    pagedCatalog && Boolean(onCatalogUnsupported) && catalogQuery.error instanceof CatalogUnsupportedError;
  const isDebouncePending = pagedCatalog && query.trim() !== debouncedQuery;
  const effectiveLoading = pagedCatalog
    ? (catalogQuery.loading || isDebouncePending || isFallingBackToLegacy)
    : loading;
  const effectiveError = pagedCatalog
    ? (isFallingBackToLegacy ? null : catalogQuery.error)
    : error;
  const effectiveRefresh = pagedCatalog ? catalogQuery.refresh : onRefresh;
  const hasLoadedRows = pagedCatalog ? Boolean(activeCatalog && activeCatalog.items.length > 0) : tasks.length > 0;
  const isShowingPreviousSnapshot =
    pagedCatalog
    && activeSnapshot !== null
    && (isDebouncePending || currentSnapshot === null || activeSnapshot.paramsKey !== catalogParamsKey);
  const totalMatched = pagedCatalog ? (activeCatalog?.total ?? 0) : filtered.length;
  const displayedPage = pagedCatalog ? (activeSnapshot?.page ?? catalogPageNum) : localPager.page;
  const displayedPageSize = pagedCatalog ? (activeSnapshot?.limit ?? catalogPageSize) : localPager.pageSize;
  const currentPage = pagedCatalog ? catalogPageNum : localPager.page;
  const currentPageSize = pagedCatalog ? catalogPageSize : localPager.pageSize;
  const currentPageCount = pagedCatalog
    ? Math.max(1, Math.ceil(totalMatched / currentPageSize))
    : localPager.pageCount;
  const rangeStart = pagedCatalog ? (displayedPage - 1) * displayedPageSize : localPager.start;
  const visible = pagedCatalog
    ? (activeCatalog?.items ?? [])
    : filtered.slice(localPager.start, localPager.end);
  const rangeEnd = pagedCatalog ? rangeStart + visible.length : Math.min(localPager.end, filtered.length);

  const clearFilters = () => {
    setFilter({ q: '', status: 'ALL', attention: false, leased: false });
    resetPage();
  };

  return (
    <div className="stack">
      <div className="page-head wb-head">
        <div>
          <h1>证明工作台</h1>
          <p className="hint">浏览证明任务、排查证明树与节点状态，或开展协同验证。</p>
        </div>
        <div className="cluster">
          <button type="button" className="button button-small button-quiet" onClick={effectiveRefresh} disabled={effectiveLoading}>
            {effectiveLoading ? '刷新中…' : '刷新'}
          </button>
          {canCreate ? (
            <button type="button" className="button button-small button-primary" onClick={onOpenCreate}>
              创建任务
            </button>
          ) : null}
        </div>
      </div>

      <section className="card wb-toolbar-card" aria-label="任务筛选">
        <div className="wb-filter-bar">
          <input
            type="search"
            className="input wb-search-input"
            placeholder="搜索任务 ID、模块名、负责人或标签…"
            aria-label="搜索任务"
            value={query}
            onChange={(event) => {
              setFilter({ q: truncateCatalogQueryUtf8(event.target.value) });
              resetPage();
            }}
          />
          <label className="field" style={{ margin: 0 }}>
            <span className="sr-only">任务排序</span>
            <select
              className="select select-small"
              aria-label="任务排序"
              value={order}
              onChange={(event) => {
                setFilter({ sort: event.target.value });
                resetPage();
              }}
            >
              <option value="recent">默认顺序</option>
              <option value="leased-desc">证明中最多</option>
              <option value="leased-asc">证明中最少</option>
            </select>
          </label>
          <div className="wb-filter-groups">
            <div className="wb-pills" role="group" aria-label="按任务状态筛选">
              {STATUS_PILLS.map((pill) => {
                const count = statusCounts?.[pill.id];
                const active = status === pill.id;
                const isEmpty = pill.id !== 'ALL' && count === 0 && !active;
                return (
                  <button
                    key={pill.id}
                    type="button"
                    className="wb-pill"
                    data-empty={isEmpty ? 'true' : undefined}
                    title={isEmpty ? `当前暂无「${pill.label}」任务` : undefined}
                    aria-pressed={active}
                    onClick={() => {
                      setFilter({ status: pill.id });
                      resetPage();
                    }}
                  >
                    <span>{pill.label}</span>
                    {typeof count === 'number' ? (
                      <span className="wb-pill-count">{formatInteger(count)}</span>
                    ) : null}
                  </button>
                );
              })}
            </div>
            <button
              type="button"
              className="wb-pill wb-pill-attention"
              data-empty={attentionCount === 0 && !attentionOnly ? 'true' : undefined}
              title={attentionCount === 0 ? '当前暂无需要关注的任务（待重规划、待审提案或已暂停）' : undefined}
              aria-pressed={attentionOnly}
              onClick={() => {
                setFilter({ attention: !attentionOnly });
                resetPage();
              }}
            >
              <span>需关注</span>
              {typeof attentionCount === 'number' ? (
                <span className="wb-pill-count">{formatInteger(attentionCount)}</span>
              ) : null}
            </button>
          </div>
          <label className="cluster" style={{ gap: 8 }}>
            <input
              type="checkbox"
              checked={leasedOnly}
              onChange={(event) => {
                setFilter({ leased: event.target.checked });
                resetPage();
              }}
            />
            仅显示证明中的任务
          </label>
        </div>
      </section>

      {effectiveError && hasLoadedRows ? (
        <div className="stale-banner" role="alert">
          <span>
            {isShowingPreviousSnapshot
              ? `任务目录加载失败（${errorMessage(effectiveError)}），当前仍显示第 ${formatInteger(displayedPage)} 页上次成功读取的数据。`
              : `任务目录刷新失败（${errorMessage(effectiveError)}），显示上次成功读取的数据。`}
          </span>
          <button type="button" className="text-button" onClick={effectiveRefresh}>重试</button>
        </div>
      ) : !effectiveError && hasLoadedRows && (isShowingPreviousSnapshot || (pagedCatalog && effectiveLoading)) ? (
        <div className="stale-banner" role="status">
          <span>
            {isShowingPreviousSnapshot
              ? `正在加载新筛选或页码，当前暂显第 ${formatInteger(displayedPage)} 页上次成功读取的结果…`
              : '正在刷新任务目录，当前显示上次成功读取的数据…'}
          </span>
        </div>
      ) : null}

      {effectiveError && !hasLoadedRows ? (
        <section className="card empty-state" role="alert">
          <p>暂时无法读取任务目录：{errorMessage(effectiveError)}</p>
          <button type="button" className="button button-small" onClick={effectiveRefresh}>
            重试
          </button>
        </section>
      ) : effectiveLoading && !hasLoadedRows ? (
        <div className="wb-task-grid" aria-busy="true">
          {[0, 1, 2, 3].map((idx) => (
            <div key={idx} className="card skeleton-card" />
          ))}
        </div>
      ) : visible.length === 0 ? (
        <section className="card empty">
          <p>{isFiltered ? '没有匹配当前筛选条件的任务' : '暂无证明任务'}</p>
          {isFiltered ? (
            <button
              type="button"
              className="button button-small button-quiet"
              onClick={clearFilters}
            >
              清除筛选
            </button>
          ) : null}
        </section>
      ) : (
        <>
          <div className="wb-results-bar">
            <p className="hint" aria-live="polite">
              显示 {rangeStart + 1}–{rangeEnd} / 共 {formatInteger(totalMatched)} 项任务
              {isShowingPreviousSnapshot ? '（上次结果）' : ''}
            </p>
            {isFiltered ? (
              <button type="button" className="text-button" onClick={clearFilters}>清除筛选</button>
            ) : null}
          </div>
          <ul className="wb-task-grid" aria-label="任务列表">
            {visible.map((task) => {
              const meta = taskStatusMeta(task.status);
              const progress = taskProgress(task);
              const pausedCount = task.paused_count ?? 0;
              const openCount = task.open_nodes ?? 0;
              const leasedCount = task.leased_nodes ?? 0;
              const verifyingCount = typeof task.verifying_nodes === 'number' ? task.verifying_nodes : 0;
              const replanCount = task.needs_replan_nodes ?? 0;
              const pendingProposals = task.pending_replan_proposals ?? 0;
              const dispatchOff = task.dispatch_enabled === false || task.dispatch_enabled === 0;
              const attention = needsAttention(task);

              return (
                <li key={task.task_id} className="wb-task-item">
                  <article className={`card wb-task-card${attention ? ' is-attention' : ''}`}>
                    <div className="wb-task-top">
                      <h2 className="wb-task-title">
                        <Link className="wb-task-link" to={`/workbench/${encodeURIComponent(task.task_id)}`}>
                          {task.module_name || task.task_id}
                        </Link>
                      </h2>
                      <div className="wb-task-badges">
                        <Badge tone={meta.tone}>{meta.label}</Badge>
                        {task.catalogue_paused ? <Badge tone="pit">目录暂停</Badge> : null}
                        {dispatchOff ? <Badge tone="muted">已停派</Badge> : null}
                      </div>
                    </div>

                    <div className="wb-task-subline">
                      <span className="wb-mono wb-task-id">{task.task_id}</span>
                      {typeof task.priority === 'number' ? <span>优先级 {formatInteger(task.priority)}</span> : null}
                      {task.owner_planner ? <span>负责 {task.owner_planner}</span> : null}
                    </div>

                    <div className="wb-progress-row">
                      <div className="wb-progress-meta">
                        <span>验证进度</span>
                        <span className="wb-mono">
                          {formatInteger(progress.verified)} / {formatInteger(progress.total)} ({progress.pct}%)
                        </span>
                      </div>
                      <div
                        className="wb-progress-track"
                        role="progressbar"
                        aria-valuenow={progress.pct}
                        aria-valuemin={0}
                        aria-valuemax={100}
                        aria-label={`${task.module_name || task.task_id} 的叶子验证进度`}
                      >
                        <span className="wb-progress-fill" style={{ width: `${progress.pct}%` }} />
                      </div>
                    </div>

                    <div className="wb-task-metrics">
                      <span>待认领 {formatInteger(openCount)}</span>
                      <span>证明中 {formatInteger(leasedCount)}</span>
                      {verifyingCount > 0 ? <span>核验中 {formatInteger(verifyingCount)}</span> : null}
                      {replanCount > 0 ? <span className="wb-metric-warn">待重规划 {formatInteger(replanCount)}</span> : null}
                      {pendingProposals > 0 ? <span className="wb-metric-warn">待审提案 {formatInteger(pendingProposals)}</span> : null}
                      {pausedCount > 0 ? <span className="wb-metric-warn">暂停 {formatInteger(pausedCount)}</span> : null}
                    </div>

                    <div className="wb-task-foot">
                      {task.tags?.length ? (
                        <div className="cluster wb-task-tags">
                          {task.tags.map((tag) => (
                            <span key={tag} className="wb-chip">
                              {tag}
                            </span>
                          ))}
                        </div>
                      ) : <span />}
                      <span className="wb-task-open" aria-hidden="true">查看证明树 →</span>
                    </div>
                  </article>
                </li>
              );
            })}
          </ul>
          {totalMatched > 0 ? (
            <Pager
              page={currentPage}
              pageCount={currentPageCount}
              total={totalMatched}
              pageSize={currentPageSize}
              maxPageSize={pagedCatalog ? CATALOG_MAX_PAGE_SIZE : undefined}
              onPage={pagedCatalog ? setCatalogPageNum : localPager.setPage}
              onPageSize={
                pagedCatalog
                  ? (size) => {
                      const clamped = Math.min(CATALOG_MAX_PAGE_SIZE, Math.max(1, size));
                      setCatalogPageSize(clamped);
                      setCatalogPageNum(1);
                    }
                  : localPager.setPageSize
              }
            />
          ) : null}
        </>
      )}
    </div>
  );
}
