/* Top-level Leaderboard page (`/leaderboard`).
 *
 * Reuses the exact same `LeaderboardTab` view, scope switcher, filters, and
 * privacy rules as `/monitor?tab=leaderboard` so rank numbers, scores, and
 * access checks stay 100% consistent across both entry points (#346).
 */

import { useEffect } from 'react';
import { Link } from 'react-router-dom';
import { useLiveSnapshot } from '@/core/live';
import { LeaderboardTab } from '@/features/monitor/LeaderboardTab';
import { SyncStatus } from '@/features/monitor/SyncStatus';
import '@/styles/monitor-join.css';

export function LeaderboardPage() {
  const rankingsQuery = useLiveSnapshot('rankings', true);
  const { data } = rankingsQuery;

  useEffect(() => {
    document.title = '排行榜 · ProofMesh';
  }, []);

  return (
    <div className="monitor">
      <div className="page-head">
        <h1>排行榜</h1>
        <div className="page-head-actions monitor-head-meta">
          <SyncStatus query={rankingsQuery} />
          <Link className="button button-small button-quiet" to="/monitor">
            集群监控
          </Link>
        </div>
      </div>

      {data?.maintenance ? (
        <p className="notice" role="status">
          Host 正在维护，部分数据可能暂停更新。
        </p>
      ) : null}

      <LeaderboardTab
        active
        snapshot={rankingsQuery.data}
        failed={Boolean(rankingsQuery.error)}
        retry={rankingsQuery.refresh}
      />
    </div>
  );
}
