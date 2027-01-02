/* Shared read of the cluster snapshot (`GET /api/cluster/live`).
 *
 * Anonymous visitors read the public scope, signed-in callers the member scope.
 * Each view has a separate query key scoped to the credentials (authEpoch); when the boot-time identity resolves
 * after first paint, the snapshot is revalidated in place instead of being
 * cleared and rebuilt (#66).
 */

import { useEffect, useRef } from 'react';
import { POLL_INTERVAL_MS } from '@/api/config';
import { reads, type LiveView } from '@/api/endpoints';
import type { LiveSnapshot } from '@/api/live';
import { useQuery, type QueryResult } from './hooks';
import { useSessionAccess } from './session';

export function useLiveSnapshot(view: LiveView, enabled = true): QueryResult<LiveSnapshot> {
  const { client, connected, authEpoch, bootstrap, bootstrapReady, rolesReady } = useSessionAccess();
  // Wait for bootstrapReady so signed-in GitHub users do not fire a wasted
  // anonymous cluster/live?public=1 request that gets aborted on bootstrap resolve.
  // A freshly entered token must be checked by /health first. A concurrent
  // 401 on a non-probe route would dismiss its form before the error arrives.
  const ready = bootstrapReady && (!connected || rolesReady || bootstrap.github_bound === true);
  // Heavy tasks_summary snapshots can reach multi-MiB on large deployments;
  // poll them less aggressively than compact summary/online/rankings views.
  const pollInterval =
    view === 'tasks' || view === 'full' ? POLL_INTERVAL_MS * 4 : POLL_INTERVAL_MS;
  const query = useQuery<LiveSnapshot>({
    key: `cluster-live:${view}:${authEpoch}`,
    interval: pollInterval,
    enabled: enabled && ready,
    fetcher: (signal) => reads.clusterLive(client, !connected, signal, view),
  });

  const { refresh } = query;
  const connectedRef = useRef(connected);
  const wasReadyRef = useRef(enabled && ready);
  useEffect(() => {
    const activeNow = enabled && ready;
    const wasReady = wasReadyRef.current;
    wasReadyRef.current = activeNow;
    if (connectedRef.current === connected) return;
    connectedRef.current = connected;
    // Only refresh when the query was already active; transitioning from
    // disabled -> enabled already triggers a fresh read in useQuery.
    if (wasReady && activeNow) refresh();
  }, [connected, enabled, ready, refresh]);

  return query;
}
