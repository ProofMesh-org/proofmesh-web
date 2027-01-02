import { POLL_INTERVAL_MS } from '@/api/config';
import { formatClock } from '@/core/format';
import type { useLiveSnapshot } from '@/core/live';
import { readTime } from './QueryTime';

export function SyncStatus({ query }: { query: ReturnType<typeof useLiveSnapshot> }) {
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
