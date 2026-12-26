/* Task directory landing view (/workbench): search, status pills, progress & creation. */

import { useMemo, useState } from 'react';
import { errorMessage } from '@/api/client';
import type { TaskListItem } from '@/api/types';
import { Badge, Pager, usePagination } from '@/components/ui';
import { formatInteger } from '@/core/format';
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

export interface TaskDirectoryProps {
  tasks: TaskListItem[];
  loading: boolean;
  error: Error | null;
  canCreate: boolean;
  onSelect: (taskId: string) => void;
  onRefresh: () => void;
  onOpenCreate: () => void;
}

export function TaskDirectory({
  tasks,
  loading,
  error,
  canCreate,
  onSelect,
  onRefresh,
  onOpenCreate,
}: TaskDirectoryProps) {
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState<StatusFilter>('ALL');

  const statusCounts = useMemo(() => {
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
  }, [tasks]);

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return tasks.filter((task) => {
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
  }, [tasks, query, status]);

  const pager = usePagination(filtered.length, 20);
  const visible = filtered.slice(pager.start, pager.end);

  return (
    <div className="stack">
      <div className="page-head wb-head">
        <div>
          <h1>证明工作台</h1>
          <p className="hint">浏览证明任务、排查证明树与节点状态，或开展协同验证。</p>
        </div>
        <div className="cluster">
          <button type="button" className="button button-small button-quiet" onClick={onRefresh} disabled={loading}>
            {loading ? '刷新中…' : '刷新'}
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
              setQuery(event.target.value);
              pager.setPage(1);
            }}
          />
          <div className="wb-pills" role="group" aria-label="按任务状态筛选">
            {STATUS_PILLS.map((pill) => {
              const active = status === pill.id;
              return (
                <button
                  key={pill.id}
                  type="button"
                  className="wb-pill"
                  aria-pressed={active}
                  onClick={() => {
                    setStatus(pill.id);
                    pager.setPage(1);
                  }}
                >
                  <span>{pill.label}</span>
                  <span className="wb-pill-count">{formatInteger(statusCounts[pill.id])}</span>
                </button>
              );
            })}
          </div>
        </div>
      </section>

      {error && tasks.length === 0 ? (
        <section className="card empty-state" role="alert">
          <p>暂时无法读取任务目录：{errorMessage(error)}</p>
          <button type="button" className="button button-small" onClick={onRefresh}>
            重试
          </button>
        </section>
      ) : loading && tasks.length === 0 ? (
        <div className="wb-task-grid" aria-busy="true">
          {[0, 1, 2, 3].map((idx) => (
            <div key={idx} className="card skeleton-card" />
          ))}
        </div>
      ) : visible.length === 0 ? (
        <section className="card empty">
          <p>{query || status !== 'ALL' ? '没有匹配当前筛选条件的任务' : '暂无证明任务'}</p>
          {query || status !== 'ALL' ? (
            <button
              type="button"
              className="button button-small button-quiet"
              onClick={() => {
                setQuery('');
                setStatus('ALL');
              }}
            >
              清除筛选
            </button>
          ) : null}
        </section>
      ) : (
        <>
          <div className="wb-task-grid" role="list" aria-label="任务列表">
            {visible.map((task) => {
              const meta = taskStatusMeta(task.status);
              const progress = taskProgress(task);
              const pausedCount = task.paused_count ?? 0;
              const openCount = task.open_nodes ?? 0;
              const leasedCount = task.leased_nodes ?? 0;
              const replanCount = task.needs_replan_nodes ?? 0;
              const pendingProposals = task.pending_replan_proposals ?? 0;
              const dispatchOff = task.dispatch_enabled === false || task.dispatch_enabled === 0;

              return (
                <article key={task.task_id} className="card wb-task-card" role="listitem">
                  <button
                    type="button"
                    className="wb-task-trigger"
                    onClick={() => onSelect(task.task_id)}
                  >
                    <div className="wb-task-top">
                      <span className="wb-mono wb-task-id">{task.task_id}</span>
                      <div className="cluster" style={{ gap: 6 }}>
                        {task.catalogue_paused ? <Badge tone="pit">目录暂停</Badge> : null}
                        {dispatchOff ? <Badge tone="muted">停派</Badge> : null}
                        <Badge tone={meta.tone}>{meta.label}</Badge>
                      </div>
                    </div>

                    <h2 className="wb-task-title">{task.module_name}</h2>

                    <div className="wb-progress-row">
                      <div className="wb-progress-meta">
                        <span>验证进度</span>
                        <span className="wb-mono">
                          {formatInteger(progress.verified)} / {formatInteger(progress.total)} ({progress.pct}%)
                        </span>
                      </div>
                      <div className="wb-progress-track" aria-hidden="true">
                        <span className="wb-progress-fill" style={{ width: `${progress.pct}%` }} />
                      </div>
                    </div>

                    <div className="wb-task-metrics">
                      <span>待认领 {formatInteger(openCount)}</span>
                      <span>证明中 {formatInteger(leasedCount)}</span>
                      {replanCount > 0 ? <span className="wb-metric-warn">待重规划 {formatInteger(replanCount)}</span> : null}
                      {pendingProposals > 0 ? <span className="wb-metric-warn">待审提案 {formatInteger(pendingProposals)}</span> : null}
                      {pausedCount > 0 ? <span className="wb-metric-warn">暂停 {formatInteger(pausedCount)}</span> : null}
                      {typeof task.priority === 'number' ? <span>P{task.priority}</span> : null}
                      {task.owner_planner ? <span>负责 {task.owner_planner}</span> : null}
                    </div>

                    {task.tags?.length ? (
                      <div className="cluster wb-task-tags">
                        {task.tags.map((tag) => (
                          <span key={tag} className="wb-chip">
                            {tag}
                          </span>
                        ))}
                      </div>
                    ) : null}
                  </button>
                </article>
              );
            })}
          </div>
          {filtered.length > pager.pageSize ? (
            <Pager
              page={pager.page}
              pageCount={pager.pageCount}
              total={filtered.length}
              pageSize={pager.pageSize}
              onPage={pager.setPage}
              onPageSize={pager.setPageSize}
            />
          ) : null}
        </>
      )}
    </div>
  );
}
