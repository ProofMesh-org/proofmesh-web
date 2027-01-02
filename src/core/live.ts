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
  const { client, connected, authEpoch, bootstrap, rolesReady } = useSessionAccess();
  // A freshly entered token must be checked by /health first. A concurrent
  // 401 on a non-probe route would dismiss its form before the error arrives.
  const ready = !connected || rolesReady || bootstrap.github_bound === true;
  const query = useQuery<LiveSnapshot>({
    key: JSON.stringify(['cluster-live', view, authEpoch, scope]),
    interval: POLL_INTERVAL_MS,
    clearOnAccessError: true,
    enabled: enabled && ready,
    fetcher: (signal) => reads.clusterLive(client, !connected, signal, view, scope),
  });

  const { refresh } = query;
  const connectedRef = useRef(connected);
  useEffect(() => {
    if (connectedRef.current === connected) return;
    connectedRef.current = connected;
    // Re-enabling the query after a token probe already starts a fresh read.
    if (ready) refresh();
  }, [connected, ready, refresh]);

  return query;
}
