/* Tasks progress tab: snapshot.tasks_summary with fallback to GET /api/tasks.
 *
 * Privacy rule: in anonymous/public mode, `owner_planner` is not rendered or
 * indexed by client search so private planner handles in snapshots stay hidden.
 */

import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ApiError, errorMessage } from '@/api/client';
import { paths, reads } from '@/api/endpoints';
import type { LiveSnapshot } from '@/api/live';
import type { TaskListItem } from '@/api/types';
import { Badge, DataTable, type DataColumn } from '@/components/ui';
import { formatInteger, formatSolvabilityTag } from '@/core/format';
import { githubBindingState, useSession } from '@/core/session';
import { QueryTime } from './QueryTime';
import {
  normalizeApiTask,
  normalizeLiveTask,
  solvabilityTagTone,
  taskStatusInfo,
  type MonitorTaskRow,
} from './types';
import { useMonitorQuery } from './useMonitorQuery';

type StatusFilter = 'ALL' | 'ACTIVE' | 'MERGED' | 'MERGE_FAILED' | 'ARCHIVED';

const STATUS_FILTERS: Array<{ id: StatusFilter; label: string }> = [
  { id: 'ALL', label: '全部' },
  { id: 'ACTIVE', label: '进行中' },
  { id: 'MERGED', label: '已合并' },
  { id: 'MERGE_FAILED', label: '合并失败' },
  { id: 'ARCHIVED', label: '已归档' },
];

export function TasksTab({
  active,
  snapshot,
  snapshotLoading,
}: {
  active: boolean;
  snapshot: LiveSnapshot | null;
  snapshotLoading: boolean;
}) {
  const { client, connected, authEpoch, bootstrap } = useSession();
  const navigate = useNavigate();
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('ALL');
  const githubUnbound = githubBindingState(bootstrap) === 'unbound';

  const snapshotTasks = useMemo(() => {
    if (!Array.isArray(snapshot?.tasks_summary)) return null;
    return snapshot.tasks_summary.map(normalizeLiveTask).filter((item): item is MonitorTaskRow => item !== null);
  }, [snapshot]);

  const hasSnapshotTasks =
    snapshotTasks !== null && (snapshotTasks.length > 0 || (snapshot?.outcomes?.tasks_total ?? 0) === 0);

  const shouldFallback = !snapshotLoading && !hasSnapshotTasks;

  const fallbackQuery = useMonitorQuery<TaskListItem[]>({
    key: `monitor-tasks-fallback:${authEpoch}:${connected ? 'auth' : 'anon'}`,
    enabled: active && shouldFallback,
    fetcher: (signal) => reads.tasks(client, signal),
  });

  const allTasks = useMemo<MonitorTaskRow[]>(() => {
    if (hasSnapshotTasks && snapshotTasks) return snapshotTasks;
    if (fallbackQuery.data) return fallbackQuery.data.map(normalizeApiTask);
    return [];
  }, [hasSnapshotTasks, snapshotTasks, fallbackQuery.data]);

  const filterCounts = useMemo(() => {
    const counts: Record<StatusFilter, number> = {
      ALL: allTasks.length,
      ACTIVE: 0,
      MERGED: 0,
      MERGE_FAILED: 0,
      ARCHIVED: 0,
    };
    for (const row of allTasks) {
      if (row.status === 'ACTIVE') counts.ACTIVE += 1;
      else if (row.status === 'MERGED') counts.MERGED += 1;
      else if (row.status === 'MERGE_FAILED') counts.MERGE_FAILED += 1;
      else if (row.status === 'ARCHIVED') counts.ARCHIVED += 1;
    }
    return counts;
  }, [allTasks]);

  const filteredTasks = useMemo(() => {
    if (statusFilter === 'ALL') return allTasks;
    return allTasks.filter((row) => row.status === statusFilter);
  }, [allTasks, statusFilter]);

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
          const total = row.total_leaves ?? 0;
          const verified = row.verified_leaves ?? 0;
          return total > 0 ? verified / total : -1;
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
  const loading = (!hasSnapshotTasks && snapshotLoading) || (shouldFallback && fallbackQuery.loading && !fallbackQuery.data);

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
          ) : (
            <span className="card-meta">共 {formatInteger(allTasks.length)} 项任务</span>
          )}
        </div>

        {fallbackUnauthorized ? (
          <div className="auth-callout" role="status">
            <p>
              {githubUnbound
                ? `GitHub 已登录为 ${bootstrap.github_username}，但尚未绑定 ProofMesh 成员身份；请先完成加入团队。`
                : '当前快照未包含任务明细，且此 Host 要求登录后查看任务目录。'}
            </p>
            <div className="actions">
              {githubUnbound ? (
                <Link className="button button-primary button-small" to="/account">
                  完成加入团队
                </Link>
              ) : bootstrap.github_enabled ? (
                <a className="button button-primary button-small" href={paths.githubStart()}>
                  使用 GitHub 登录
                </a>
              ) : null}
              {!githubUnbound ? (
                <Link className="button button-small" to="/join">
                  前往接入页
                </Link>
              ) : null}
            </div>
          </div>
        ) : fallbackError && !fallbackQuery.data ? (
          <div className="empty-state" role="alert">
            <p>暂时无法读取任务列表：{errorMessage(fallbackError)}</p>
            <button type="button" className="button button-small" disabled={fallbackQuery.loading} onClick={fallbackQuery.refresh}>
              重试
            </button>
          </div>
        ) : (
          <DataTable
            rows={filteredTasks}
            filterKey={statusFilter}
            columns={columns}
            rowKey={(row) => row.task_id}
            label="任务进度列表"
            searchable
            searchPlaceholder="搜索任务 ID、模块名或可解性标签…"
            searchText={(row) => {
              const tags = row.solvability_tags?.length ? row.solvability_tags : (row.solvability?.tags ?? []);
              const parts = [row.task_id, row.module_name, row.status, ...tags, ...tags.map(formatSolvabilityTag)];
              if (connected && row.owner_planner) parts.push(row.owner_planner);
              return parts.filter(Boolean).join(' ');
            }}
            loading={loading}
            onRowClick={(row) => navigate(`/workbench/${encodeURIComponent(row.task_id)}`)}
            empty={statusFilter === 'ALL' ? '暂无任务' : '当前筛选状态下暂无任务'}
            toolbar={
              <div className="filter-pills" role="group" aria-label="按状态筛选任务">
                {STATUS_FILTERS.map((filter) => {
                  const count = filterCounts[filter.id];
                  const isEmpty = filter.id !== 'ALL' && count === 0 && statusFilter !== filter.id;
                  return (
                    <button
                      key={filter.id}
                      type="button"
                      className="filter-pill"
                      data-empty={isEmpty ? 'true' : undefined}
                      title={isEmpty ? `当前暂无「${filter.label}」任务` : undefined}
                      aria-pressed={statusFilter === filter.id}
                      onClick={() => setStatusFilter(filter.id)}
                    >
                      <span>{filter.label}</span>
                      <span className="filter-pill-count">{formatInteger(count)}</span>
                    </button>
                  );
                })}
              </div>
            }
          />
        )}
      </section>
    </div>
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
      ) : ready === true || tags.some((tag) => STANDARD_READY_TAGS.has(tag)) ? (
        <Badge tone="flesh">就绪正常</Badge>
      ) : null}
      {hasReplan ? (
        <Badge tone="pit">待重规划 {formatInteger(row.needs_replan_nodes)}</Badge>
      ) : null}
    </div>
  );
}

function LeafProgress({ verified, total }: { verified?: number; total?: number }) {
  const hasTotal = typeof total === 'number' && Number.isFinite(total) && total > 0;
  const done = typeof verified === 'number' && Number.isFinite(verified) ? verified : 0;
  if (!hasTotal) {
    return <span className="muted">—</span>;
  }
  const pct = Math.min(100, Math.max(0, Math.round((done / total) * 100)));
  return (
    <div className="progress-cell" aria-label={`已验证 ${done} / ${total} 个叶子（${pct}%）`}>
      <div className="progress-meta">
        <span>
          {formatInteger(done)} / {formatInteger(total)}
        </span>
        <span>{pct}%</span>
      </div>
      <div className="progress-track" aria-hidden="true">
        <div className="progress-fill" data-complete={pct === 100 ? 'true' : undefined} style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}
