/* Monitor: live cluster overview, task progress, models & dispatch, and leaderboard.
 *
 * Privacy rule: public views only render aggregate counters and sanitized labels.
 * Raw `alerts[].message`, `worker_id`, and `online.*.members` are never rendered.
 */

import { useEffect, useId, useMemo, useRef } from 'react';
import { useSearchParams } from 'react-router-dom';
import { errorMessage } from '@/api/client';
import { POLL_INTERVAL_MS } from '@/api/config';
import type { LiveSnapshot } from '@/api/live';
import { SubTabs, subTabPanelProps } from '@/components/ui';
import { formatClock } from '@/core/format';
import { useLiveSnapshot } from '@/core/live';
import { LeaderboardTab } from '@/features/monitor/LeaderboardTab';
import { ModelsTab } from '@/features/monitor/ModelsTab';
import { OverviewTab, alertLabel, taskStatusCounts } from '@/features/monitor/OverviewTab';
import { TasksTab } from '@/features/monitor/TasksTab';
import { MONITOR_TABS, parseMonitorTab, type MonitorTab } from '@/features/monitor/types';
import '@/styles/monitor-join.css';

export { alertLabel, parseMonitorTab, taskStatusCounts, type MonitorTab };

const liveViews = {
  overview: 'tasks',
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
  const tasksQuery = useLiveSnapshot(
    liveViews.overview,
    activeTab === 'overview' || activeTab === 'tasks',
  );
  const summaryQuery = useLiveSnapshot(liveViews.models, activeTab === 'models');
  const rankingsQuery = useLiveSnapshot(liveViews.leaderboard, activeTab === 'leaderboard');
  const activeQuery =
    activeTab === 'models'
      ? summaryQuery
      : activeTab === 'leaderboard'
        ? rankingsQuery
        : tasksQuery;
  const { data, error, refresh } = activeQuery;

  useEffect(() => {
    document.title = '集群监控 · ProofMesh';
  }, []);

  const handleTabChange = (next: MonitorTab) => {
    const params = new URLSearchParams(searchParams);
    if (next === 'overview') params.delete('tab');
    else params.set('tab', next);
    setSearchParams(params, { replace: true });
  };

  const countSnapshot = tasksQuery.data ?? summaryQuery.data ?? rankingsQuery.data;
  const taskCount = countSnapshot?.outcomes?.tasks_total ?? countSnapshot?.tasks_summary?.length;
  const tabs = useMemo(() => {
    return MONITOR_TABS.map((tab) =>
      tab.id === 'tasks' && typeof taskCount === 'number' ? { ...tab, count: taskCount } : tab,
    );
  }, [taskCount]);

  return (
    <div className="monitor">
      <div className="page-head">
        <h1>集群监控</h1>
        <SyncStatus snapshot={data} failed={Boolean(error)} onRetry={refresh} />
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
              tasksQuery.data ? (
                <OverviewTab snapshot={tasksQuery.data} />
              ) : tasksQuery.error ? (
                <div className="card empty-state" role="alert">
                  <p>暂时无法读取集群快照：{errorMessage(tasksQuery.error)}</p>
                  <button type="button" className="button button-small" onClick={tasksQuery.refresh}>
                    重试
                  </button>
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
                snapshot={tasksQuery.data}
                snapshotLoading={!tasksQuery.data && !tasksQuery.error}
              />
            ) : tab.id === 'models' ? (
              <ModelsTab snapshot={summaryQuery.data} />
            ) : (
              <LeaderboardTab snapshot={rankingsQuery.data} failed={Boolean(rankingsQuery.error)} retry={rankingsQuery.refresh} />
            )}
          </div>
        );
      })}
    </div>
  );
}

function SyncStatus({
  snapshot,
  failed,
  onRetry,
}: {
  snapshot: LiveSnapshot | null;
  failed: boolean;
  onRetry: () => void;
}) {
  if (!snapshot) {
    return (
      <p className="sync-status" data-state={failed ? 'error' : 'loading'} role="status">
        <span className="pulse" aria-hidden="true" />
        {failed ? '连接失败' : '正在连接 Host…'}
      </p>
    );
  }
  return (
    <p className="sync-status" data-state={failed ? 'stale' : 'live'} role="status">
      <span className="pulse" aria-hidden="true" />
      {failed ? '刷新失败，显示上次数据' : '实时'}
      <span className="dot-sep" aria-hidden="true">·</span>
      <span>更新于 {formatClock(snapshot.runtime?.server_time, true)}</span>
      <span className="dot-sep" aria-hidden="true">·</span>每 {POLL_INTERVAL_MS / 1000} 秒刷新
      {failed ? (
        <button type="button" className="text-button" onClick={onRetry}>
          重试
        </button>
      ) : null}
    </p>
  );
}
