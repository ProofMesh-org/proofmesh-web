/* Tasks progress tab: snapshot.tasks_summary with fallback to GET /api/tasks.
 *
 * Privacy rule: in anonymous/public mode, `owner_planner` is not rendered or
 * indexed by client search so private planner handles in snapshots stay hidden.
 */

import { memo, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { ApiError, errorMessage } from '@/api/client';
import { reads } from '@/api/endpoints';
import type { TaskListItem } from '@/api/types';
import { TaskScopeBar } from '@/components/TaskScopeBar';
import { isInternalTask, matchesTaskScope, readTaskScope, scoped, setTaskScope } from '@/core/taskCatalogue';
import { Badge, DataTable, Pager, type DataColumn } from '@/components/ui';
import { formatInteger, formatSolvabilityTag, NOT_REPORTED } from '@/core/format';
import { useSessionAccess } from '@/core/session';
import { useSlidingIndicator } from '@/core/useSlidingIndicator';
import { MonitorAccess } from './MonitorAccess';
import { QueryTime } from './QueryTime';
import {
  normalizeApiTask,
  normalizeLiveTask,
  solvabilityTagTone,
  taskStatusInfo,
  type MonitorTaskRow,
} from './types';
import { useMonitorQuery } from './useMonitorQuery';
import { canPageTasks, statusBucket, STATUS_FILTERS, supportsOtherStatus, taskStatus, type StatusFilter, type TaskSnapshot } from './taskPage';

export const TasksTab = memo(function TasksTab({
  active,
  snapshot,
  snapshotLoading,
  snapshotError,
}: {
  active: boolean;
  snapshot: TaskSnapshot | null;
  snapshotLoading: boolean;
  snapshotError?: Error | null;
}) {
  const { client, connected, authEpoch, bootstrapReady, bootstrap } = useSessionAccess();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const scope = useMemo(() => readTaskScope(params), [params]);
  const supportsPages = canPageTasks(bootstrap, connected);
  const paged = supportsPages && params.get('task_list') !== 'all';
  const includeOther = !paged || supportsOtherStatus(bootstrap);
  const statusFilter = taskStatus(params, includeOther);
  const info = paged ? snapshot?.tasks_page : undefined;
  const pageCount = info ? Math.max(1, Math.ceil(info.total / info.limit)) : 1;
  // Keep the URL aligned with the displayed filter after a Host rollback.
  const unsupportedOther = bootstrapReady && !includeOther && params.get('status') === 'OTHER';
  const pastEnd = info && info.page > pageCount;
  useEffect(() => {
    if (!active || (!unsupportedOther && !pastEnd)) return;
    const next = new URLSearchParams(params);
    if (unsupportedOther) next.delete('status');
    if (pastEnd) next.set('task_page', String(pageCount));
    setParams(next, { replace: true });
  }, [active, pageCount, params, pastEnd, setParams, unsupportedOther]);

  const snapshotTasks = useMemo(() => {
    if (!Array.isArray(snapshot?.tasks_summary)) return null;
    return snapshot.tasks_summary.map(normalizeLiveTask).filter((item): item is MonitorTaskRow => item !== null);
  }, [snapshot?.tasks_summary]);

  const hasSnapshotTasks =
    snapshotTasks !== null && (snapshotTasks.length > 0 || snapshot?.tasks_summary_filtered === true
      || snapshot?.outcomes?.tasks_total === 0);

  const blocked = snapshotError instanceof ApiError && (snapshotError.unauthorized || snapshotError.status === 429);
  const shouldFallback = !paged && !snapshotLoading && !hasSnapshotTasks && !blocked;

  const fallbackQuery = useMonitorQuery<TaskListItem[]>({
    key: `monitor-tasks-fallback:${authEpoch}:${connected ? 'auth' : 'anon'}:${JSON.stringify(scope)}`,
    enabled: bootstrapReady && active && shouldFallback,
    fetcher: (signal) => reads.tasks(client, signal, scope),
  });

  const allTasks = useMemo<MonitorTaskRow[]>(() => {
    const rows = hasSnapshotTasks && snapshotTasks ? snapshotTasks
      : shouldFallback ? fallbackQuery.data?.map(normalizeApiTask) : undefined;
    return rows?.filter((task) => matchesTaskScope(task, scope)) ?? [];
  }, [hasSnapshotTasks, snapshotTasks, shouldFallback, fallbackQuery.data, scope]);

  const columns = useMemo<Array<DataColumn<MonitorTaskRow>>>(() => {
    const base: Array<DataColumn<MonitorTaskRow>> = [
      {
        key: 'task',
        header: '任务',
        sortValue: (row) => row.task_id,
        render: (row) => (
          <div className="task-title-cell">
            <Link
              className="task-title-link"
              to={`/workbench/${encodeURIComponent(row.task_id)}`}
              onClick={(event) => event.stopPropagation()}
            >
              {row.module_name || row.task_id}
            </Link>
            {row.module_name ? <span className="task-module-sub mono-text">{row.task_id}</span> : null}
          </div>
        ),
      },
      {
        key: 'status',
        header: '状态',
        sortValue: (row) => row.status,
        render: (row) => {
          const info = taskStatusInfo(row.status);
          const paused = Boolean(row.catalogue_paused) || row.dispatch_enabled === false || row.dispatch_enabled === 0;
          return (
            <div className="badge-group">
              <Badge tone={info.tone}>{info.label}</Badge>
              {isInternalTask(row) ? <Badge tone="muted">内部子题</Badge> : null}
              {paused ? <Badge tone="muted">已停派</Badge> : null}
            </div>
          );
        },
      },
      {
        key: 'solvability',
        header: '可解性',
        render: (row) => <SolvabilityBadges row={row} />,
      },
      {
        key: 'progress',
        header: '证明进度',
        sortValue: (row) => {
          const { total_leaves: total, verified_leaves: verified } = row;
          return total && total > 0 && verified != null && verified >= 0 && verified <= total ? verified / total : -1;
        },
        render: (row) => <LeafProgress verified={row.verified_leaves} total={row.total_leaves} />,
      },
      {
        key: 'nodes',
        header: '开放 / 租约',
        align: 'right',
        mono: true,
        hideOnMobile: true,
        sortValue: (row) => row.open_nodes ?? -1,
        render: (row) => `${formatInteger(row.open_nodes)} / ${formatInteger(row.leased_nodes)}`,
      },
      {
        key: 'priority',
        header: '优先级',
        align: 'right',
        mono: true,
        hideOnMobile: true,
        sortValue: (row) => row.priority ?? -1,
        render: (row) => formatInteger(row.priority),
      },
    ];

    if (connected) {
      base.push({
        key: 'owner',
        header: '负责人',
        hideOnMobile: true,
        sortValue: (row) => row.owner_planner ?? '',
        render: (row) => row.owner_planner || '—',
      });
    }
    return base;
  }, [connected]);

  const fallbackError = shouldFallback ? fallbackQuery.error : null;
  const fallbackUnauthorized = fallbackError instanceof ApiError && fallbackError.unauthorized;
  const loading = (!hasSnapshotTasks && snapshotLoading) || (shouldFallback && !fallbackQuery.data && !fallbackError);
  const total = snapshot?.outcomes?.tasks_total;
  const knownTotal = typeof total === 'number' && Number.isSafeInteger(total) && total >= 0;
  const hasData = hasSnapshotTasks || (shouldFallback && fallbackQuery.data !== null);

  return (
    <div className="tab-section">
      <section className="card" aria-labelledby="monitor-tasks-heading">
        <div className="section-head">
          <div>
            <h2 id="monitor-tasks-heading">任务进度</h2>
            {shouldFallback && !fallbackUnauthorized && <QueryTime source="任务目录" query={fallbackQuery} />}
            <p className="section-intro">点击任意任务行进入工作台查看证明树、节点状态与合并源码。</p>
          </div>
          {shouldFallback && !fallbackUnauthorized && fallbackQuery.data ? (
            <span className="card-meta">来源：任务目录接口</span>
          ) : hasSnapshotTasks ? <span className="card-meta">来源：集群快照</span> : null}
        </div>
        {supportsPages && (
          <button type="button" className="button button-small button-quiet" onClick={() => {
            const next = new URLSearchParams(params);
            next.delete('task_page');
            // A click can precede the router committing the correction above.
            if (unsupportedOther) next.delete('status');
            if (paged) next.set('task_list', 'all');
            else next.delete('task_list');
            setParams(next, { replace: true });
          }}>
            {paged ? '加载全部以搜索和排序' : '返回分页'}
          </button>
        )}
        {info ? (
          <div className="monitor-scope">
            <strong>符合筛选 {formatInteger(info.total)} 项 · 快照总数 {knownTotal ? formatInteger(total) : NOT_REPORTED}</strong>
            <span>按专题和状态筛选后分页，点击列名仅排序当前页。</span>
          </div>
        ) : hasData && (
          <div className="monitor-scope">
            <strong>已返回 {formatInteger(allTasks.length)} 项 · 快照总数 {knownTotal ? formatInteger(total) : NOT_REPORTED}</strong>
            <span>
              {knownTotal && allTasks.length < total ? '目录不完整。' : null}
              {knownTotal && allTasks.length > total ? '目录与快照数量不一致。' : null}
              仅在本次返回的任务中搜索、筛选和排序。
            </span>
          </div>
        )}

        <TaskScopeBar monitor onScopeChange={(nextScope) => {
          const next = setTaskScope(params, nextScope);
          next.delete('task_page');
          setParams(next, { replace: true });
        }} />
        {(blocked || (paged && snapshotError)) && !hasSnapshotTasks ? (
          <div className="empty-state" role="alert">{paged && '任务分页读取失败。'}{errorMessage(snapshotError)}</div>
        ) : fallbackUnauthorized ? (
          <MonitorAccess resource="任务目录" query={fallbackQuery} />
        ) : fallbackError && !fallbackQuery.data ? (
          <div className="empty-state" role="alert">
            <p>暂时无法读取任务列表：{errorMessage(fallbackError)}</p>
            <button type="button" className="button button-small" disabled={fallbackQuery.loading} onClick={fallbackQuery.refresh}>
              重试
            </button>
          </div>
        ) : (
          <TaskResults
            key={`${authEpoch}:${connected}:${paged}`}
            paged={paged}
            includeOther={includeOther}
            statusCounts={info?.status_counts}
            rows={allTasks}
            columns={columns}
            connected={connected}
            knownEmpty={total === 0 || snapshot?.tasks_summary_filtered === true || scoped(scope)}
            loading={loading}
            status={statusFilter}
            hasScope={scoped(scope)}
            scopeKey={JSON.stringify(scope)}
            onStatusChange={(nextStatus) => {
              const next = new URLSearchParams(params);
              next.delete('task_page');
              if (nextStatus === 'ALL') next.delete('status');
              else next.set('status', nextStatus);
              setParams(next, { replace: true });
            }}
            onClearScope={() => {
              const next = setTaskScope(params, {});
              next.delete('task_page');
              next.delete('status');
              setParams(next, { replace: true });
            }}
            onOpen={(row) => navigate(`/workbench/${encodeURIComponent(row.task_id)}`)}
          />
        )}
        {info && info.page <= pageCount && (
          <Pager page={info.page} pageCount={pageCount} total={info.total} pageSize={info.limit}
            onPage={(page) => {
              const next = new URLSearchParams(params);
              next.set('task_page', String(page));
              setParams(next, { replace: true });
            }} />
        )}
      </section>
    </div>
  );
});

const SEARCH_LABEL = '搜索任务 ID、模块名或可解性标签…';

function TaskResults({
  paged,
  includeOther,
  statusCounts,
  rows,
  columns,
  connected,
  knownEmpty,
  loading,
  status,
  hasScope,
  scopeKey,
  onStatusChange,
  onClearScope,
  onOpen,
}: {
  paged: boolean;
  includeOther: boolean;
  statusCounts?: Record<string, number>;
  rows: MonitorTaskRow[];
  columns: DataColumn<MonitorTaskRow>[];
  connected: boolean;
  knownEmpty: boolean;
  loading: boolean;
  status: StatusFilter;
  hasScope: boolean;
  scopeKey: string;
  onStatusChange: (status: StatusFilter) => void;
  onClearScope: () => void;
  onOpen: (row: MonitorTaskRow) => void;
}) {
  const [search, setSearch] = useState('');
  const statusTabsRef = useSlidingIndicator<HTMLDivElement>(status);
  const needle = search.trim().toLowerCase();
  const searching = Boolean(needle);
  // Build the search text only for an active search, then reuse it across keystrokes.
  const index = useMemo(() => searching ? rows.map((row) => {
    const tags = row.solvability_tags?.length ? row.solvability_tags : (row.solvability?.tags ?? []);
    const parts = [row.task_id, row.module_name, row.status, taskStatusInfo(row.status).label, ...tags, ...tags.map(formatSolvabilityTag)];
    if (connected && row.owner_planner) parts.push(row.owner_planner);
    return parts.filter(Boolean).join(' ').toLowerCase();
  }) : null, [rows, connected, searching]);
  const matches = useMemo(() => index ? rows.filter((_, i) => index[i].includes(needle)) : rows, [rows, index, needle]);
  const counts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const row of matches) {
      const bucket = statusBucket(row.status);
      counts.set(bucket, (counts.get(bucket) ?? 0) + 1);
    }
    return counts;
  }, [matches]);
  const filtered = useMemo(() => status === 'ALL' ? matches
    : matches.filter((row) => statusBucket(row.status) === status), [matches, status]);
  return (
    <>
      <div className="monitor-task-controls">
        {!paged && <input className="input" type="search" value={search} aria-label={SEARCH_LABEL} placeholder={SEARCH_LABEL}
          onChange={(event) => setSearch(event.target.value)} />}
        {(search || status !== 'ALL' || hasScope) && (
          <button type="button" className="button button-small button-quiet"
            onClick={() => { setSearch(''); onClearScope(); }}>清除筛选</button>
        )}
        <div ref={statusTabsRef} className="filter-pills sliding-tabs" role="group" aria-label="按状态筛选任务">
          <span className="sliding-indicator" aria-hidden="true" />
          {STATUS_FILTERS.map((filter) => {
            if (filter.id === 'OTHER' && !includeOther) return null;
            const count = statusCounts ? statusCounts[filter.id] ?? 0
              : filter.id === 'ALL' ? matches.length : counts.get(filter.id) ?? 0;
            const empty = !loading && filter.id !== 'ALL' && count === 0 && status !== filter.id;
            return (
              <button
                key={filter.id}
                type="button"
                className="filter-pill"
                data-empty={empty ? 'true' : undefined}
                title={empty ? `本次结果没有「${filter.label}」任务` : undefined}
                aria-pressed={status === filter.id}
                onClick={() => onStatusChange(filter.id)}
              >
                <span>{filter.label}</span>
                {!loading && <span className="filter-pill-count">{formatInteger(count)}</span>}
              </button>
            );
          })}
        </div>
      </div>
      <DataTable
        pageSize={paged ? 0 : undefined}
        rows={filtered}
        filterKey={`${status}:${scopeKey}:${needle}`}
        columns={columns}
        rowKey={(row) => row.task_id}
        label="任务进度列表"
        loading={loading}
        onRowClick={onOpen}
        empty={!rows.length ? (knownEmpty ? '暂无任务' : '本次未返回任务明细') : '本次结果中没有匹配的任务'}
      />
    </>
  );
}

const STANDARD_READY_TAGS = new Set([
  'ready',
  'solvable',
  'imports_ready',
  'signature_index_ready',
  'dependencies_ready',
  'environment_ready',
]);

function SolvabilityBadges({ row }: { row: MonitorTaskRow }) {
  const tags = row.solvability_tags?.length ? row.solvability_tags : (row.solvability?.tags ?? []);
  const hasReplan = typeof row.needs_replan_nodes === 'number' && row.needs_replan_nodes > 0;
  const solvability = row.solvability;
  const ready = solvability?.ready;

  if (!tags.length && !hasReplan && ready === undefined) {
    return <span className="muted">—</span>;
  }

  const isNoOpenNodesTerminal =
    tags.length > 0 &&
    tags.every((tag) => tag === 'no_open_nodes') &&
    !(solvability?.missing_modules?.length) &&
    !(solvability?.missing_signature_indexes?.length) &&
    !(solvability?.blockers?.length);

  const reasons: string[] = [];
  if (!isNoOpenNodesTerminal) {
    if (solvability?.dependencies_ready === false) reasons.push('前置依赖尚未就绪');
    if (solvability?.environment_ready === false) reasons.push('导入或验证环境未就绪');
    if (solvability?.signature_index_ready === false) reasons.push('签名索引未就绪');
    if (solvability?.missing_modules?.length) reasons.push(`缺失模块：${solvability.missing_modules.join(', ')}`);
    if (solvability?.missing_signature_indexes?.length) {
      reasons.push(`缺失签名索引：${solvability.missing_signature_indexes.join(', ')}`);
    }
    for (const blocker of solvability?.blockers ?? []) {
      const trimmed = blocker.trim();
      if (trimmed && !reasons.includes(trimmed)) reasons.push(trimmed);
    }
  }
  const anomalyTags = isNoOpenNodesTerminal
    ? []
    : tags.filter((tag) => tag !== 'no_open_nodes' && !STANDARD_READY_TAGS.has(tag));
  const hasAnomaly = !isNoOpenNodesTerminal && (reasons.length > 0 || anomalyTags.length > 0 || ready === false);

  return (
    <div className="badge-group">
      {isNoOpenNodesTerminal ? (
        <Badge tone="muted">{formatSolvabilityTag('no_open_nodes')}</Badge>
      ) : hasAnomaly ? (
        <details
          className="queue-deps-details"
          onClick={(event) => event.stopPropagation()}
        >
          <summary className="badge-group">
            <Badge tone="pit">就绪异常</Badge>
            <span className="hint">展开原因</span>
          </summary>
          <div className="stack" data-gap="xs" style={{ marginTop: 6 }}>
            {reasons.length > 0 ? (
              <ul className="hint" style={{ margin: 0, paddingLeft: 16 }}>
                {reasons.map((reason) => (
                  <li key={reason}>{reason}</li>
                ))}
              </ul>
            ) : null}
            {anomalyTags.length > 0 ? (
              <div className="badge-group">
                {anomalyTags.map((tag) => (
                  <Badge key={tag} tone={solvabilityTagTone(tag)}>
                    {formatSolvabilityTag(tag)}
                  </Badge>
                ))}
              </div>
            ) : null}
          </div>
        </details>
      ) : ready === true || tags.some((tag) => tag === 'ready' || tag === 'solvable') ? (
        <Badge tone="flesh">就绪正常</Badge>
      ) : tags.map((tag) => <Badge key={tag} tone="muted">{formatSolvabilityTag(tag)}</Badge>)}
      {hasReplan ? (
        <Badge tone="pit">待重规划 {formatInteger(row.needs_replan_nodes)}</Badge>
      ) : null}
    </div>
  );
}

function LeafProgress({ verified, total }: { verified?: number; total?: number }) {
  if (total == null || !Number.isSafeInteger(total) || total < 0) {
    return <span className="muted">总数未上报</span>;
  }
  if (verified == null || !Number.isSafeInteger(verified) || verified < 0) {
    return <span className="muted">已验证数未上报 / {formatInteger(total)}</span>;
  }
  if (verified > total) return <span className="field-error">计数不一致 · {formatInteger(verified)} / {formatInteger(total)}</span>;
  if (total === 0) return <span className="muted">暂无叶子</span>;
  const done = verified;
  const complete = done === total;
  const pct = complete ? 100 : Math.min(99.9, Math.round((done / total) * 1000) / 10);
  const label = done > 0 && pct === 0 ? '<0.1%' : `${pct}%`;
  return (
    <div className="progress-cell" aria-label={`已验证 ${done} / ${total} 个叶子（${label}）`}>
      <div className="progress-meta">
        <span>
          {formatInteger(done)} / {formatInteger(total)}
        </span>
        <span>{label}</span>
      </div>
      <div className="progress-track" aria-hidden="true">
        <div className="progress-fill" data-complete={complete ? 'true' : undefined} style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}
