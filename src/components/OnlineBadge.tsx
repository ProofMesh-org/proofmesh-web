import { useLiveSnapshot } from '@/core/live';
import { useSessionAccess } from '@/core/session';
import { formatInteger } from '@/core/format';
import { PROVER_STATE_META, proverPresenceSummary } from '@/core/proverPresence';

/** Live count of distinct members active within the Host's presence window. */
export function OnlineBadge() {
  const { connected, rolesReady, healthFailed } = useSessionAccess();
  const { data, error, refresh } = useLiveSnapshot('online');
  const online = data?.online;
  const total = online?.total_nodes;
  const windowMinutes = Math.round((online?.window_seconds ?? 300) / 60);
  const provers = proverPresenceSummary(online?.provers, online?.role_counts?.prover);
  const showProverBreakdown =
    provers.hasStateBreakdown &&
    provers.workingCount !== null &&
    provers.connectedCount !== null &&
    provers.workingCount + provers.connectedCount > 0;

  if (connected && !rolesReady && healthFailed) {
    return <div className="online-badge" data-state="error" role="status">身份尚未核实，在线人数暂不可用</div>;
  }

  if (!data && !error) {
    return (
      <div className="online-badge" data-state="loading" role="status">
        <span className="pulse" aria-hidden="true" />
        <span>正在统计在线人数…</span>
      </div>
    );
  }

  if (typeof total !== 'number' || !Number.isSafeInteger(total) || total < 0 || (total === 0 && error)) {
    return (
      <div className="online-badge" data-state="error" role="status">
        <span className="pulse" aria-hidden="true" />
        <span>在线人数暂不可用</span>
        <button type="button" className="text-button" onClick={refresh}>
          重试
        </button>
      </div>
    );
  }

  if (total === 0) {
    return (
      <div className="online-badge" data-state="empty" role="status">
        <span className="pulse" aria-hidden="true" />
        <span>当前暂无成员在线</span>
      </div>
    );
  }

  return (
    <div
      className="online-badge"
      data-state={error ? 'stale' : 'live'}
      role="status"
      title={error ? '最近一次刷新失败，显示的是上次结果' : undefined}
    >
      <span className="online-badge-main">
        <span className="pulse" aria-hidden="true" />
        <strong>{formatInteger(total)}</strong>
        <span>人在线</span>
      </span>
      {showProverBreakdown ? (
        <span
          className="online-badge-breakdown"
          aria-label={`Prover：${PROVER_STATE_META.working.label} ${formatInteger(provers.workingCount)}，${PROVER_STATE_META.connected.label} ${formatInteger(provers.connectedCount)}`}
        >
          <span
            className="presence-chip"
            data-presence="working"
            title={PROVER_STATE_META.working.hint}
          >
            <span className="presence-dot" aria-hidden="true" />
            {PROVER_STATE_META.working.shortLabel} {formatInteger(provers.workingCount)}
          </span>
          <span className="dot-sep" aria-hidden="true">·</span>
          <span
            className="presence-chip"
            data-presence="connected"
            title={PROVER_STATE_META.connected.hint}
          >
            <span className="presence-dot" aria-hidden="true" />
            {PROVER_STATE_META.connected.shortLabel} {formatInteger(provers.connectedCount)}
          </span>
        </span>
      ) : null}
      <small>近 {windowMinutes} 分钟活跃</small>
    </div>
  );
}
