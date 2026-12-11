/* 任务进度 — the task card grid with search, filters and client pagination. */

import { useEffect, useMemo, useState } from 'react';
import { Pager, usePager, slicePage, type PageSize } from '@/components/Pager';
import { SolvabilityDetail, solvabilityTitle } from '@/components/Solvability';
import { taskHash, navigateHash } from '@/core/router';
import type { TaskCardRow } from './types';

const TASK_PAGE_SIZES: PageSize[] = [3, 6, 12, 24, 'all'];

function statusLabel(status: string): string {
  return (
    {
      ACTIVE: '进行中',
      MERGED: '已合并',
      PREFLIGHT_PASSED: '预检通过',
      PREFLIGHT_FAILED: '预检失败',
      PAUSED: '已暂停',
      ARCHIVED: '已归档',
    }[status] || status
  );
}

export interface TaskProgressProps {
  tasks: TaskCardRow[];
  canOpenWorkbench: boolean;
  sourceTaskProgress: string;
  sourceHandoffs: string;
  /** 递增时先清空下方全部筛选（复选框 + 关键词），再只勾选“仅显示待重规划任务”（来自概览告警按钮）。 */
  needsReplanSignal?: number;
}

export function TaskProgress({
  tasks,
  canOpenWorkbench,
  sourceTaskProgress,
  sourceHandoffs,
  needsReplanSignal = 0,
}: TaskProgressProps) {
  const [needsReplanOnly, setNeedsReplanOnly] = useState(false);
  const [readyTasksOnly, setReadyTasksOnly] = useState(false);
  const [search, setSearch] = useState('');

  useEffect(() => {
    if (needsReplanSignal <= 0) return;
    /* 告警按钮的意图是“只看得到待重规划任务”。用户可能已经提前勾了别的复选框、
       或填了关键词，叠加起来会把列表过滤成空，所以先清掉全部筛选，再只勾选目标项。 */
    setSearch('');
    setReadyTasksOnly(false);
    setNeedsReplanOnly(true);
  }, [needsReplanSignal]);

  const visible = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return tasks.filter((task) => {
      if (needsReplanOnly && !(task.needs_replan_nodes > 0)) return false;
      if (readyTasksOnly && !task.solvability?.ready) return false;
      if (needle) {
        const hay = [task.task_id, task.module_name, task.owner_planner]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        if (!hay.includes(needle)) return false;
      }
      return true;
    });
  }, [tasks, needsReplanOnly, readyTasksOnly, search]);

  const pager = usePager(visible.length, { defaultSize: 3, sizes: TASK_PAGE_SIZES });
  useEffect(() => {
    pager.reset();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search, needsReplanOnly, readyTasksOnly]);

  const page = slicePage(visible, pager);

  const emptyText = search.trim()
    ? '暂无匹配筛选关键词的任务'
    : needsReplanOnly && readyTasksOnly
      ? '暂无同时就绪且待重规划的任务'
      : needsReplanOnly
        ? '暂无待重规划任务'
        : readyTasksOnly
          ? '暂无可解任务'
          : '暂无任务';

  const openTask = (taskId: string) => {
    if (!canOpenWorkbench) {
      const login = document.getElementById('github-login') as HTMLAnchorElement | null;
      if (login) {
        location.assign(login.href);
        return;
      }
      (document.getElementById('token') as HTMLInputElement | null)?.focus();
      return;
    }
    history.replaceState({ ...(history.state || {}), livePosition: { y: window.scrollY, taskId } }, '');
    navigateHash(taskHash(taskId));
  };

  return (
    <section id="task-progress" className="wide" tabIndex={-1}>
      <details id="task-progress-details" open>
        <summary>任务进度</summary>
        <div className="task-list-filters">
          <label>
            <input
              type="checkbox"
              id="needs-replan-filter"
              checked={needsReplanOnly}
              onChange={(event) => setNeedsReplanOnly(event.target.checked)}
            />
            仅显示待重规划任务
          </label>
          <label>
            <input
              type="checkbox"
              id="ready-tasks-only"
              checked={readyTasksOnly}
              onChange={(event) => setReadyTasksOnly(event.target.checked)}
            />
            仅显示可解任务
          </label>
          <input
            type="search"
            id="live-task-search"
            placeholder="筛选任务 ID / 模块 / 负责人…"
            aria-label="筛选任务列表"
            autoComplete="off"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </div>
        <div className="task-grid" id="live-tasks">
          {page.length === 0 ? (
            <p className="note">{emptyText}</p>
          ) : (
            page.map((task) => {
              const solvability = task.solvability || {};
              const shortName = task.module_name.split('.').pop() || task.module_name;
              const assignment = task.needs_replan_nodes
                ? `${task.needs_replan_nodes} 个节点待重规划`
                : task.owner_planner || '尚未指定负责人';
              return (
                <article key={task.task_id}>
                  <div className="task-overview">
                    <span className="task-status">{statusLabel(task.status)}</span>
                    <span
                      className="readiness-chip"
                      title={solvabilityTitle(solvability, task.solvability_tags)}
                    >
                      {solvability.ready ? '可解' : '未就绪'}
                    </span>
                    <strong title={task.module_name}>{shortName}</strong>
                    <small>{task.task_id}</small>
                  </div>
                  <div className="task-amount">
                    <strong>{`${task.verified_leaves} / ${task.total_leaves}`}</strong>
                    <small>叶节点已验证</small>
                    <progress
                      max={task.total_leaves || 1}
                      value={task.verified_leaves}
                      aria-label="已验证叶子"
                    />
                  </div>
                  <div className="task-actions">
                    <small>{assignment}</small>
                    <button
                      type="button"
                      data-task-id={task.task_id}
                      aria-label={`${canOpenWorkbench ? '查看任务详情' : '登录后查看详情'}，${task.task_id}`}
                      onClick={() => openTask(task.task_id)}
                    >
                      {canOpenWorkbench ? '查看任务详情' : '登录后查看详情'}
                    </button>
                  </div>
                  <details className="task-readiness">
                    <summary>查看前置与失败摘要</summary>
                    <div>
                      <SolvabilityDetail
                        solvability={solvability}
                        solvabilityTags={task.solvability_tags}
                      />
                    </div>
                  </details>
                </article>
              );
            })
          )}
        </div>
        <Pager
          total={visible.length}
          page={pager.page}
          pageSize={pager.pageSize}
          totalPages={pager.totalPages}
          visible={visible.length > 0}
          onPage={pager.setPage}
          onSize={pager.changeSize}
          sizes={TASK_PAGE_SIZES}
        />
        <details open>
          <summary>任务协作统计</summary>
          <p id="source-task-progress">{sourceTaskProgress}</p>
          <p id="source-handoffs">{sourceHandoffs}</p>
        </details>
      </details>
    </section>
  );
}
