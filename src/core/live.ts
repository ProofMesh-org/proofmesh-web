/* Shared read of the cluster snapshot (`GET /api/cluster/live`).
 *
 * Anonymous visitors read the public scope, signed-in callers the member scope.
 * Each view has a separate query key scoped to the credentials (authEpoch); when the boot-time identity resolves
 * after first paint, the snapshot is revalidated in place instead of being
 * cleared and rebuilt (#66).
 */

import { useEffect, useRef } from 'react';
import { POLL_INTERVAL_MS } from '@/api/config';
import type { TaskScope } from '@/api/types';
import { reads, type LiveView } from '@/api/endpoints';
import type { LiveSnapshot } from '@/api/live';
import { useQuery, type QueryResult } from './hooks';
import { useSessionAccess } from './session';

export function useLiveSnapshot(view: LiveView, enabled = true, scope?: TaskScope): QueryResult<LiveSnapshot> {
  const { client, connected, authEpoch, bootstrap, bootstrapReady, rolesReady } = useSessionAccess();
  // Wait for the initial bootstrap to avoid anonymous reads for bound GitHub sessions.
  // A freshly entered token must be checked by /health first. A concurrent
  // 401 on a non-probe route would dismiss its form before the error arrives.
  const ready = bootstrapReady && (!connected || rolesReady || bootstrap.github_bound === true);
  const key = JSON.stringify(['cluster-live', view, authEpoch, scope]);
  const query = useQuery<LiveSnapshot>({
    key,
    interval: POLL_INTERVAL_MS,
    clearOnAccessError: true,
    enabled: enabled && ready,
    fetcher: (signal) => reads.clusterLive(client, !connected, signal, view, scope),
  });

  const { refresh } = query;
  const activeKey = enabled && ready ? key : null;
  const previous = useRef({ connected, activeKey });
  useEffect(() => {
    const last = previous.current;
    previous.current = { connected, activeKey };
    // Enabling or changing the query already starts a read. Only refresh an
    // existing active query when bootstrap resolves identity in place.
    if (activeKey && activeKey === last.activeKey && connected !== last.connected) refresh();
  }, [connected, activeKey, refresh]);

  return query;
}
