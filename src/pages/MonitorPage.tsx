/* Monitor: live cluster overview, task progress, models & dispatch, and leaderboard.
 *
 * Privacy rule: public views only render aggregate counters and sanitized labels.
 * Raw `alerts[].message`, `worker_id`, and `online.*.members` are never rendered.
 */

import { useEffect, useId, useMemo, useRef } from 'react';
import { useSearchParams } from 'react-router-dom';
import { errorMessage } from '@/api/client';
import { POLL_INTERVAL_MS } from '@/api/config';
import { SubTabs, subTabPanelProps } from '@/components/ui';
import { formatClock } from '@/core/format';
import { useSession } from '@/core/session';
import { useLiveSnapshot } from '@/core/live';
import { LeaderboardTab } from '@/features/monitor/LeaderboardTab';
import { ModelsTab } from '@/features/monitor/ModelsTab';
import { OverviewTab, alertLabel, taskStatusCounts } from '@/features/monitor/OverviewTab';
import { readTime } from '@/features/monitor/QueryTime';
import { TasksTab } from '@/features/monitor/TasksTab';
import { MONITOR_TABS, parseMonitorTab, type MonitorTab } from '@/features/monitor/types';
import '@/styles/monitor-join.css';

export { alertLabel, parseMonitorTab, taskStatusCounts, type MonitorTab };

const liveViews = {
  tasks: 'tasks',
  models: 'summary',
  leaderboard: 'rankings',
} as const;

export function MonitorPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const tabsId = useId();

  const activeTab = parseMonitorTab(searchParams.get('tab'));
  const visitedTabs = useRef(new Set<MonitorTab>());
  visitedTabs.current.add(activeTab);

  // Keep one stable query per snapshot view. Switching a tab only toggles its
  // `enabled` flag: the already-loaded payload stays in its hook and is shown
  // immediately while it revalidates. Previously one hook changed its key on
  // every tab switch, and useQuery cleared the payload first, so the content
  // (and the task-count badge) shrank to a skeleton and then grew back.
  const { bootstrap, bootstrapReady } = useSession();
  const compact = bootstrap.live_task_status_counts === true;
  const overviewActive = activeTab === 'overview' && bootstrapReady;
  const tasksQuery = useLiveSnapshot(liveViews.tasks, activeTab === 'tasks' || (overviewActive && !compact));
  const summaryQuery = useLiveSnapshot(liveViews.models, activeTab === 'models' || (overviewActive && compact));
  const rankingsQuery = useLiveSnapshot(liveViews.leaderboard, activeTab === 'leaderboard');
  const overviewQuery = compact ? summaryQuery : tasksQuery;
  const activeQuery = {
    overview: overviewQuery, tasks: tasksQuery, models: summaryQuery, leaderboard: rankingsQuery,
  }[activeTab];
  const { data } = activeQuery;

  useEffect(() => {
    document.title = '集群监控 · ProofMesh';
  }, []);

  const handleTabChange = (next: MonitorTab, replace = false) => {
    const params = new URLSearchParams(searchParams);
    if (next === 'overview') params.delete('tab');
    else params.set('tab', next);
    setSearchParams(params, { replace });
  };

  const countSnapshot = tasksQuery.data ?? summaryQuery.data ?? rankingsQuery.data;
  const taskCount = data?.outcomes?.tasks_total ?? data?.tasks_summary?.length ??
    countSnapshot?.outcomes?.tasks_total ?? countSnapshot?.tasks_summary?.length;
  const tabs = useMemo(() => {
    return MONITOR_TABS.map((tab) =>
      tab.id === 'tasks' && typeof taskCount === 'number' ? { ...tab, count: taskCount } : tab,
    );
  }, [taskCount]);

  return (
    <div className="monitor">
      <div className="page-head">
        <h1>集群监控</h1>
        <div className="page-head-actions">
          <SyncStatus query={activeQuery} />
        </div>
      </div>

      {data?.maintenance ? (
        <p className="notice" role="status">
          Host 正在维护，部分数据可能暂停更新。
        </p>
      ) : null}

      <div className="monitor-tabs">
        <SubTabs
          tabs={tabs}
          value={activeTab}
          onChange={handleTabChange}
          label="监控视图切换"
          idPrefix={tabsId}
        />
      </div>

      {/*
        Keep a tab mounted after its first visit, hidden when inactive. The
        snapshot hooks above already retain the per-view payload, but tabs such
        as models and leaderboard also own local catalog/ranking queries and
        filter state. Unmounting those tabs threw that state away and made the
        content collapse to a skeleton and expand again on every switch.
      */}
      {MONITOR_TABS.map((tab) => {
        if (!visitedTabs.current.has(tab.id)) return null;
        const isActive = tab.id === activeTab;
        return (
          <div key={tab.id} {...subTabPanelProps(tabsId, tab.id)} hidden={!isActive}>
            {tab.id === 'overview' ? (
              overviewQuery.data ? (
                <OverviewTab snapshot={overviewQuery.data} />
              ) : overviewQuery.error ? (
                <div className="card empty-state" role="alert">
                  <p>暂时无法读取集群快照：{errorMessage(overviewQuery.error)}</p>
                </div>
              ) : (
                <div className="monitor-grid" aria-busy="true">
                  {[0, 1, 2, 3].map((index) => (
                    <div key={index} className="card skeleton-card" />
                  ))}
                </div>
              )
            ) : tab.id === 'tasks' ? (
              <TasksTab
                active={isActive}
                snapshot={tasksQuery.data}
                snapshotLoading={!tasksQuery.data && !tasksQuery.error}
              />
            ) : tab.id === 'models' ? (
              <ModelsTab active={isActive} snapshot={summaryQuery.data} />
            ) : (
              <LeaderboardTab active={isActive} snapshot={rankingsQuery.data} failed={Boolean(rankingsQuery.error)} retry={rankingsQuery.refresh} />
            )}
          </div>
        );
      })}
    </div>
  );
}

function SyncStatus({ query }: { query: ReturnType<typeof useLiveSnapshot> }) {
  const { data: snapshot, error, loading, refresh, updatedAt } = query;
  const serverTime = snapshot?.runtime?.server_time;
  const state = snapshot ? (error ? 'stale' : 'live') : (error ? 'error' : 'loading');
  return (
    <p className="sync-status" data-state={state} role="status">
      <span className="pulse" aria-hidden="true" />
      {snapshot ? (
        <>
          {error ? '集群快照刷新失败，显示上次数据' : '集群快照'}
          <span className="dot-sep" aria-hidden="true">·</span>
          <span>{serverTime == null ? '读取于 ' + readTime(updatedAt) : '更新于 ' + formatClock(serverTime, true)}</span>
          <span className="dot-sep" aria-hidden="true">·</span>每 {POLL_INTERVAL_MS / 1000} 秒刷新
        </>
      ) : error ? '集群快照读取失败' : '正在连接 Host…'}
      {error ? (
        <button type="button" className="text-button" disabled={loading} onClick={refresh}>
          重试读取快照
        </button>
      ) : null}
    </p>
  );
}
