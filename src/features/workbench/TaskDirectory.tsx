/* Task directory landing view (/workbench): search, filters, progress & creation. */

import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ApiError, errorMessage } from '@/api/client';
import { reads } from '@/api/endpoints';
import type { TaskCatalogPage, TaskListItem } from '@/api/types';
import { TaskScopeBar } from '@/components/TaskScopeBar';
import { isInternalTask, matchesTaskScope, scoped } from '@/core/taskCatalogue';
import { Badge, Pager } from '@/components/ui';
import { formatInteger } from '@/core/format';
import { useQuery } from '@/core/hooks';
import { useSessionAccess } from '@/core/session';
import { useSlidingIndicator } from '@/core/useSlidingIndicator';
import { STATUS_PILLS, type StatusFilter } from './directoryFilters';
import { useDirectoryRestore, useDirectoryView } from './directoryNavigation';
import { taskProgress, taskStatusMeta } from './utils';
import './TaskDirectory.css';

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
  const { client, authEpoch, memberId, bootstrap } = useSessionAccess();
  const directory = useDirectoryView();
  const { filters, view: { query, anchor }, setFilter } = directory;
  const { status, attention: attentionOnly, leased: leasedOnly, sort: order, pageSize } = filters;
  const statusTabsRef = useSlidingIndicator<HTMLDivElement>(status);
  const taskScope = useMemo(
    () => ({
      topic: filters.topic,
      include_internal: filters.include_internal,
      include_archived: filters.include_archived || status === 'ARCHIVED' || undefined,
    }),
    [filters.topic, filters.include_internal, filters.include_archived, status],
  );
  const catalogIdentity = JSON.stringify([authEpoch, memberId ?? null, taskScope]);

  const catalogPageNum = filters.page;
  const catalogPageSize = Math.min(pageSize, CATALOG_MAX_PAGE_SIZE);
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
      ...taskScope,
      page: catalogPageNum,
      limit: catalogPageSize,
      q: debouncedQuery,
      status,
      attention: attentionOnly,
      leased: leasedOnly,
      sort: order,
    }),
    [taskScope, catalogPageNum, catalogPageSize, debouncedQuery, status, attentionOnly, leasedOnly, order],
  );
  const catalogParamsKey = useMemo(() => JSON.stringify(catalogParams), [catalogParams]);

  const catalogQuery = useQuery<TaskCatalogPage>({
    key: pagedCatalog ? JSON.stringify(['wb-catalog', catalogIdentity, catalogRevision, catalogParams]) : null,
    enabled: pagedCatalog,
    clearOnAccessError: true,
    fetcher: async (signal) => {
      try {
        const payload: unknown = await reads.taskCatalog(client, catalogParams, signal);
        if (!isTaskCatalogPage(payload)) {
          throw new CatalogUnsupportedError('当前 Host 返回的任务目录不是分页结构');
        }
        // Filtering one legacy page would hide later matches and leave incorrect totals.
        if (!bootstrap.task_catalog_scope && payload.items.some((row) => !matchesTaskScope(row, taskScope))) {
          throw new CatalogUnsupportedError('Host does not filter the catalogue before paging');
        }
        return payload;
      } catch (caught) {
        if (
          caught instanceof ApiError
          && caught.status === 400
          && (isLegacyCatalogUnsupported400(caught.message)
            || (scoped(taskScope) && /\binvalid task catalog query\b/i.test(caught.message)
              && !debouncedQuery.includes('\0') && debouncedQuery === truncateCatalogQueryUtf8(debouncedQuery)))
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
    catalogQuery.error instanceof ApiError && (catalogQuery.error.unauthorized || catalogQuery.error.status === 404);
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

  const { filtered, statusCounts, attentionCount } = useMemo(() => {
    if (pagedCatalog) {
      return {
        filtered: [],
        statusCounts: activeCatalog?.status_counts ??
          (retainedUnfilteredTotal == null ? null : { ALL: retainedUnfilteredTotal }),
        attentionCount: activeCatalog?.attention_count,
      };
    }
    const counts: Record<StatusFilter, number> = {
      ALL: 0,
      ACTIVE: 0,
      NEEDS_REPLAN: 0,
      PENDING_PROPOSALS: 0,
      MERGED: 0,
      MERGE_FAILED: 0,
      ARCHIVED: 0,
    };
    const needle = query.trim().toLowerCase();
    let attentionCount = 0;
    const rows = tasks.filter((task) => {
      if (leasedOnly && (task.leased_nodes ?? 0) <= 0) return false;
      if (needle && ![
        task.task_id,
        task.module_name,
        task.owner_planner ?? '',
        ...(task.tags ?? []),
        ...(task.solvability_tags ?? []),
      ].join(' ').toLowerCase().includes(needle)) return false;

      // Each count reflects what selecting that option would show while
      // retaining the other filters, including a private in-memory search.
      const matches = status === 'NEEDS_REPLAN' ? (task.needs_replan_nodes ?? 0) > 0
        : status === 'PENDING_PROPOSALS' ? (task.pending_replan_proposals ?? 0) > 0
        : status === 'ALL' || task.status === status;
      const attention = needsAttention(task);
      if (attention && matches) attentionCount += 1;
      if (attentionOnly && !attention) return false;
      counts.ALL += 1;
      if (task.status === 'ACTIVE') counts.ACTIVE += 1;
      else if (task.status === 'MERGED') counts.MERGED += 1;
      else if (task.status === 'MERGE_FAILED') counts.MERGE_FAILED += 1;
      else if (task.status === 'ARCHIVED') counts.ARCHIVED += 1;
      if ((task.needs_replan_nodes ?? 0) > 0) counts.NEEDS_REPLAN += 1;
      if ((task.pending_replan_proposals ?? 0) > 0) counts.PENDING_PROPOSALS += 1;
      return matches;
    });
    if (order !== 'recent') rows.sort((a, b) => {
      const difference = (a.leased_nodes ?? 0) - (b.leased_nodes ?? 0);
      return (order === 'leased-desc' ? -difference : difference) || a.task_id.localeCompare(b.task_id);
    });
    return { filtered: rows, statusCounts: counts, attentionCount };
  }, [pagedCatalog, activeCatalog, retainedUnfilteredTotal, tasks, query, status, attentionOnly, leasedOnly, order]);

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
  const currentPageSize = pagedCatalog ? catalogPageSize : pageSize;
  const pageCount = Math.max(1, Math.ceil(totalMatched / currentPageSize));
  const anchorIndex = anchor ? filtered.findIndex((task) => task.task_id === anchor.taskId) : -1;
  const waiting = effectiveLoading || (pagedCatalog && !currentSnapshot && !effectiveError);
  const page = waiting || (effectiveError && !hasLoadedRows) ? filters.page
    : anchorIndex >= 0 ? Math.floor(anchorIndex / currentPageSize) + 1 : Math.min(filters.page, pageCount);
  const displayedPage = activeSnapshot?.page ?? page;
  const rangeStart = (displayedPage - 1) * (activeSnapshot?.limit ?? currentPageSize);
  const visible = activeCatalog?.items ?? filtered.slice(rangeStart, rangeStart + currentPageSize);
  const rangeEnd = rangeStart + visible.length;
  const { heading, link } = useDirectoryRestore(directory, page, waiting, currentPageSize);
  const isFiltered = scoped(taskScope) || query.trim().length > 0 || status !== 'ALL' || attentionOnly || leasedOnly;

  const clearFilters = () => {
    setFilter({
      topic: undefined,
      include_internal: undefined,
      include_archived: undefined,
      q: '',
      status: 'ALL',
      attention: false,
      leased: false,
    });
  };

  return (
    <div className="stack wb-directory">
      <div className="page-head wb-head">
        <div>
          <h1 ref={heading} tabIndex={-1}>证明工作台</h1>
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
        <TaskScopeBar
          onScopeChange={(nextScope) => {
            const clearedArchivedStatus = !nextScope.include_archived && status === 'ARCHIVED';
            setFilter({
              topic: nextScope.topic,
              include_internal: nextScope.include_internal,
              include_archived: nextScope.include_archived,
              ...(clearedArchivedStatus ? { status: 'ALL' } : {}),
            });
          }}
        />
        <div className="wb-filter-bar">
          <input
            type="search"
            className="input wb-search-input"
            placeholder="搜索任务 ID、模块名、负责人或标签…"
            aria-label="搜索任务"
            value={query}
            autoComplete="off"
            onChange={(event) => setFilter({ q: pagedCatalog ? truncateCatalogQueryUtf8(event.target.value) : event.target.value })}
          />
          <label className="field" style={{ margin: 0 }}>
            <span className="sr-only">任务排序</span>
            <select
              className="select select-small"
              aria-label="任务排序"
              value={order}
              onChange={(event) => {
                const sort = event.target.value;
                setFilter({ sort: sort === 'leased-desc' || sort === 'leased-asc' ? sort : 'recent' });
              }}
            >
              <option value="recent">默认顺序</option>
              <option value="leased-desc">证明中最多</option>
              <option value="leased-asc">证明中最少</option>
            </select>
          </label>
          <div className="wb-filter-groups">
            <div ref={statusTabsRef} className="wb-pills sliding-tabs" role="group" aria-label="按任务状态筛选">
              <span className="sliding-indicator" aria-hidden="true" />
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
                    onClick={() => setFilter({ status: pill.id })}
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
              title="待重规划、有暂停节点、目录暂停或已停派"
              aria-pressed={attentionOnly}
              onClick={() => setFilter({ attention: !attentionOnly })}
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
              onChange={(event) => setFilter({ leased: event.target.checked })}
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
                        <Link
                          className="wb-task-link"
                          ref={anchor?.taskId === task.task_id ? link : undefined}
                          to={`/workbench/${encodeURIComponent(task.task_id)}`}
                          state={directory.directoryState}
                          onClick={(event) => directory.openTask(event, task.task_id)}
                        >
                          {task.module_name || task.task_id}
                        </Link>
                      </h2>
                      <div className="wb-task-badges">
                        <Badge tone={meta.tone}>{meta.label}</Badge>
                        {isInternalTask(task) ? <Badge tone="muted">内部子题</Badge> : null}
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
              page={page}
              pageCount={pageCount}
              total={totalMatched}
              pageSize={currentPageSize}
              maxPageSize={pagedCatalog ? CATALOG_MAX_PAGE_SIZE : undefined}
              onPage={(page) => setFilter({ page })}
              onPageSize={(pageSize) => setFilter({ pageSize })}
            />
          ) : null}
        </>
      )}
    </div>
  );
}
