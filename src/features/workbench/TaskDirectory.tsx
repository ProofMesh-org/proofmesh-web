/* Task directory landing view (/workbench): search, status pills, progress & creation. */

import { useMemo, useState } from 'react';
import { errorMessage } from '@/api/client';
import type { TaskListItem } from '@/api/types';
import { Badge, Pager, usePagination } from '@/components/ui';
import { formatInteger } from '@/core/format';
import { taskProgress, taskStatusMeta } from './utils';

type StatusFilter = 'ALL' | 'ACTIVE' | 'MERGED' | 'MERGE_FAILED' | 'ARCHIVED';

const STATUS_PILLS: Array<{ id: StatusFilter; label: string }> = [
  { id: 'ALL', label: '全部' },
  { id: 'ACTIVE', label: '进行中' },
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
  const [sort, setSort] = useState<'recent' | 'leased-desc' | 'leased-asc'>('recent');
  const [leasedOnly, setLeasedOnly] = useState(false);

  const statusCounts = useMemo(() => {
    const counts: Record<StatusFilter, number> = {
      ALL: tasks.length,
      ACTIVE: 0,
      MERGED: 0,
      MERGE_FAILED: 0,
      ARCHIVED: 0,
    };
    for (const task of tasks) {
      if (task.status === 'ACTIVE') counts.ACTIVE += 1;
      else if (task.status === 'MERGED') counts.MERGED += 1;
      else if (task.status === 'MERGE_FAILED') counts.MERGE_FAILED += 1;
      else if (task.status === 'ARCHIVED') counts.ARCHIVED += 1;
    }
    return counts;
  }, [tasks]);

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const rows = tasks.filter((task) => {
      if (status !== 'ALL' && task.status !== status) return false;
      if (leasedOnly && !(typeof task.leased_nodes === 'number' && task.leased_nodes > 0)) return false;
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
    if (sort === 'recent') return rows;
    return [...rows].sort((a, b) => {
      const difference = (a.leased_nodes ?? 0) - (b.leased_nodes ?? 0);
      return (sort === 'leased-desc' ? -difference : difference) || a.task_id.localeCompare(b.task_id);
    });
  }, [tasks, query, status, sort, leasedOnly]);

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
          <label className="field" style={{ margin: 0 }}>
            <span className="sr-only">任务排序</span>
            <select
              className="select select-small"
              aria-label="任务排序"
              value={sort}
              onChange={(event) => {
                setSort(event.target.value as typeof sort);
                pager.setPage(1);
              }}
            >
              <option value="recent">默认顺序</option>
              <option value="leased-desc">证明中最多</option>
              <option value="leased-asc">证明中最少</option>
            </select>
          </label>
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
          <label className="cluster" style={{ gap: 8 }}>
            <input
              type="checkbox"
              checked={leasedOnly}
              onChange={(event) => {
                setLeasedOnly(event.target.checked);
                pager.setPage(1);
              }}
            />
            仅显示证明中的任务
          </label>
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
