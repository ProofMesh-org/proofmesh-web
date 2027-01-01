/* Monitor: live cluster overview, task progress, models & dispatch, and leaderboard.
 *
 * Privacy rule: public views only render aggregate counters and sanitized labels.
 * Raw `alerts[].message`, `worker_id`, and `online.*.members` are never rendered.
 */

import { Suspense, lazy, useEffect, useId, useMemo, useRef } from 'react';
import { useSearchParams } from 'react-router-dom';
import { errorMessage } from '@/api/client';
import { SubTabs, TabFallback, subTabPanelProps } from '@/components/ui';
import { useLiveSnapshot } from '@/core/live';
import { useSession } from '@/core/session';
import {
  OverviewTab,
  alertLabel,
  hasExactTaskStatusCounts,
  taskStatusCounts,
} from '@/features/monitor/OverviewTab';
import { SyncStatus } from '@/features/monitor/SyncStatus';
import { MONITOR_TABS, parseMonitorTab, type MonitorTab } from '@/features/monitor/types';
import '@/styles/monitor-join.css';

export { alertLabel, parseMonitorTab, taskStatusCounts, type MonitorTab };

const liveViews = {
  tasks: 'tasks',
  models: 'summary',
  leaderboard: 'rankings',
} as const;

const loadTasksTab = () => import('@/features/monitor/TasksTab');
const loadModelsTab = () => import('@/features/monitor/ModelsTab');
const loadLeaderboardTab = () => import('@/features/monitor/LeaderboardTab');

const TasksTab = lazy(() => loadTasksTab().then((module) => ({ default: module.TasksTab })));
const ModelsTab = lazy(() => loadModelsTab().then((module) => ({ default: module.ModelsTab })));
const LeaderboardTab = lazy(() =>
  loadLeaderboardTab().then((module) => ({ default: module.LeaderboardTab })),
);

const MONITOR_TAB_PREFETCH: Partial<Record<MonitorTab, () => Promise<unknown>>> = {
  tasks: loadTasksTab,
  models: loadModelsTab,
  leaderboard: loadLeaderboardTab,
};

function prefetchMonitorTab(tab: MonitorTab): void {
  const load = MONITOR_TAB_PREFETCH[tab];
  if (load) void load().catch(() => undefined);
}

export function MonitorPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const tabsId = useId();
  const { bootstrap, bootstrapReady } = useSession();

  const activeTab = parseMonitorTab(searchParams.get('tab'));
  const visitedTabs = useRef(new Set<MonitorTab>());
  visitedTabs.current.add(activeTab);

  // Keep one stable query per snapshot view. On v4.8+ Hosts advertising
  // `live_task_status_counts: true`, the default overview tab reuses the compact
  // `summary` view (`omit=tasks_summary,leaderboards`, ~38 KB) instead of
  // downloading 13k+ `tasks_summary` rows (~13.5 MB) every 15s; `tasks_summary`
  // is fetched only when the user actually opens the Tasks tab (or on legacy Hosts).
  const compactOverview = bootstrap.live_task_status_counts === true;
  const overviewReady = activeTab === 'overview' && bootstrapReady;
  const summaryQuery = useLiveSnapshot(
    liveViews.models,
    activeTab === 'models' || (overviewReady && compactOverview),
  );
  const summaryCountsDegraded =
    compactOverview && Boolean(summaryQuery.data) && !hasExactTaskStatusCounts(summaryQuery.data);
  const tasksQuery = useLiveSnapshot(
    liveViews.tasks,
    activeTab === 'tasks' || (overviewReady && (!compactOverview || summaryCountsDegraded)),
  );
  const rankingsQuery = useLiveSnapshot(liveViews.leaderboard, activeTab === 'leaderboard');
  const overviewQuery =
    compactOverview && (!summaryCountsDegraded || (!tasksQuery.data && !tasksQuery.error))
      ? summaryQuery
      : tasksQuery;
  const activeQuery =
    activeTab === 'models'
      ? summaryQuery
      : activeTab === 'leaderboard'
        ? rankingsQuery
        : activeTab === 'tasks'
          ? tasksQuery
          : overviewQuery;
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
          onPrefetch={prefetchMonitorTab}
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
            ) : (
              <Suspense fallback={<TabFallback label="正在加载监控页签…" />}>
                {tab.id === 'tasks' ? (
                  <TasksTab
                    active={isActive}
                    snapshot={tasksQuery.data}
                    snapshotLoading={!tasksQuery.data && !tasksQuery.error}
                  />
                ) : tab.id === 'models' ? (
                  <ModelsTab active={isActive} snapshot={summaryQuery.data} />
                ) : (
                  <LeaderboardTab
                    active={isActive}
                    snapshot={rankingsQuery.data}
                    failed={Boolean(rankingsQuery.error)}
                    retry={rankingsQuery.refresh}
                  />
                )}
              </Suspense>
            )}
          </div>
        );
      })}
    </div>
  );
}
