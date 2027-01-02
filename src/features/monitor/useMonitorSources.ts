import { useEffect, useRef } from 'react';
import { useSearchParams } from 'react-router-dom';
import { POLL_INTERVAL_MS } from '@/api/config';
import type { LiveSnapshot } from '@/api/live';
import { useQuery } from '@/core/hooks';
import { useLiveSnapshot } from '@/core/live';
import { useSessionAccess } from '@/core/session';
import { readTaskScope, scoped } from '@/core/taskCatalogue';
import { hasExactTaskStatusCounts, parseMonitorTab } from './types';
import { canPageTasks, checkedTaskPage, needsTaskCapabilityCheck, supportsOtherStatus, taskPageRequest, type TaskSnapshot } from './taskPage';

// The committed route starts the active read in parallel with the UI chunk.
// These hooks stay mounted across tabs, so the last snapshot is available
// immediately on a return visit while the selected view revalidates.
export function useMonitorSources() {
  const [params] = useSearchParams();
  const activeTab = parseMonitorTab(params.get('tab'));
  const { bootstrap, bootstrapReady, client, connected, authEpoch, recheckLiveCapabilities } = useSessionAccess();
  const compactOverview = bootstrap.live_task_status_counts === true;
  const overviewReady = activeTab === 'overview' && bootstrapReady;
  const summaryQuery = useLiveSnapshot(
    'summary',
    activeTab === 'models' || (overviewReady && compactOverview),
  );
  const summaryCountsDegraded =
    compactOverview && summaryQuery.data !== null && !hasExactTaskStatusCounts(summaryQuery.data.outcomes);
  const scope = readTaskScope(params);
  const scopedTasks = scoped(scope);
  const tasksReady = activeTab === 'tasks' && bootstrapReady;
  const paged = canPageTasks(bootstrap, connected) && params.get('task_list') !== 'all';
  const request = taskPageRequest(params, supportsOtherStatus(bootstrap));
  // Retire probes immediately on successful reads (including cached 304s),
  // before React commits the new page, and on leaving this request.
  const pageVersion = useRef(0);
  useEffect(() => () => { pageVersion.current++; }, [authEpoch, tasksReady, paged, request.path]);
  const pageQuery = useQuery<LiveSnapshot>({
    key: paged ? JSON.stringify([authEpoch, request.path]) : null,
    enabled: tasksReady && paged,
    interval: POLL_INTERVAL_MS,
    clearOnAccessError: true,
    fetcher: async (signal) => {
      const page = await client.get<TaskSnapshot>(request.path, {
        signal, validatePage: (snapshot) => checkedTaskPage(snapshot, request),
      });
      if (!signal.aborted) pageVersion.current++;
      return page;
    },
  });
  // Reuse the next failed page poll instead of scheduling a background timer.
  // A transient outage or a different replica may leave bootstrap unchanged.
  useEffect(() => {
    if (!paged || !tasksReady || !needsTaskCapabilityCheck(pageQuery.error, request.status)) return;
    const version = pageVersion.current;
    void recheckLiveCapabilities(() => pageVersion.current === version);
  }, [paged, tasksReady, pageQuery.error, request.status, authEpoch, recheckLiveCapabilities]);
  const allTasksQuery = useLiveSnapshot(
    'tasks',
    (tasksReady && !paged && !scopedTasks) || (overviewReady && (!compactOverview || summaryCountsDegraded)),
  );
  const filteredQuery = useLiveSnapshot('tasks', tasksReady && !paged && scopedTasks, scope);
  const tasksQuery = paged ? pageQuery : scopedTasks ? filteredQuery : allTasksQuery;
  const rankingsQuery = useLiveSnapshot('rankings', activeTab === 'leaderboard');
  const overviewQuery =
    compactOverview && (!summaryCountsDegraded || (!allTasksQuery.data && !allTasksQuery.error))
      ? summaryQuery
      : allTasksQuery;
  return { activeTab, overviewQuery, tasksQuery, summaryQuery, rankingsQuery };
}

export type MonitorSources = ReturnType<typeof useMonitorSources>;
