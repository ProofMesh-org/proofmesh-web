import { useSearchParams } from 'react-router-dom';
import { useLiveSnapshot } from '@/core/live';
import { useSessionAccess } from '@/core/session';
import { readTaskScope, scoped } from '@/core/taskCatalogue';
import { hasExactTaskStatusCounts, parseMonitorTab } from './types';

// The committed route starts the active read in parallel with the UI chunk.
// These hooks stay mounted across tabs, so the last snapshot is available
// immediately on a return visit while the selected view revalidates.
export function useMonitorSources() {
  const [params] = useSearchParams();
  const activeTab = parseMonitorTab(params.get('tab'));
  const { bootstrap, bootstrapReady } = useSessionAccess();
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
  const allTasksQuery = useLiveSnapshot(
    'tasks',
    (activeTab === 'tasks' && !scopedTasks) || (overviewReady && (!compactOverview || summaryCountsDegraded)),
  );
  const filteredQuery = useLiveSnapshot('tasks', activeTab === 'tasks' && scopedTasks, scope);
  const tasksQuery = scopedTasks ? filteredQuery : allTasksQuery;
  const rankingsQuery = useLiveSnapshot('rankings', activeTab === 'leaderboard');
  const overviewQuery =
    compactOverview && (!summaryCountsDegraded || (!allTasksQuery.data && !allTasksQuery.error))
      ? summaryQuery
      : allTasksQuery;
  return { activeTab, overviewQuery, tasksQuery, summaryQuery, rankingsQuery };
}

export type MonitorSources = ReturnType<typeof useMonitorSources>;
