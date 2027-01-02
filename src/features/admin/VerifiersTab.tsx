/* Tab 4: 验证节点 (verifiers)
 *
 * Reads GET /api/verifiers (merged with overview.live.workers admin metadata).
 * Legacy health-events stream & manual cooldown endpoints are retired in v4.
 */

import { useEffect, useMemo, useState } from 'react';
import { errorMessage } from '@/api/client';
import { POLL_INTERVAL_MS } from '@/api/config';
import { reads } from '@/api/endpoints';
import type {
  AdminOverview,
  AdminWorker,
  PoolWorker,
  VerifierPool,
  WorkerHardware,
  WorkerSelfcheck,
} from '@/api/types';
import { Badge, DataTable, type DataColumn } from '@/components/ui';
import { formatInteger } from '@/core/format';
import { EMPTY_VERIFIER_POOL_HINT } from '@/core/verifierPool';
import {
  formatCapacityReason,
  normalizeCapacityReason,
  formatDegradedReason,
  formatWorkerStatusLabel,
  isWorkerCooling,
  isWorkerDegraded,
  isWorkerOnline,
  isWorkerProbing,
  isWorkerQuarantined,
  resolveTrustedDispatchBadge,
  resolveWorkerHealthBadge,
  type VerifierStatusBadge,
} from '@/core/verifierStatus';
import { useRetryCountdown } from '@/core/hooks';
import { useSession } from '@/core/session';
import { readTime, useAdminRead } from './useAdminRead';
import {
  formatHardwareSummary,
  formatTimestamp,
  isCapabilityUnavailableError,
  jobCount,
  reportedCount,
  workerSelfcheckSummary,
} from './utils';

export interface MergedWorker {
  overviewOnly: boolean;
  ready?: boolean;
  trusted_dispatch?: boolean;
  available_slots?: number;
  available_trusted_slots?: number;
  available_draft_slots?: number;
  capacity_reason: string | null;
  capacity_expires_at: number | null;
  degraded_reason: string | null;
  verification_checks?: number;
  environment_faults?: number;
  canary_passed?: number;
  canary_failed?: number;
  quarantined?: boolean;
  quarantine_reason?: string | null;
  worker_id: string;
  display_name: string | null;
  status: string;
  backend: string;
  member_id: string | null;
  active_jobs?: number;
  max_concurrency?: number;
  jobs_completed?: number;
  jobs_failed?: number;
  trusted?: boolean;
  sharedDrafts: boolean;
  worker_version: string | null;
  health_status: string | null;
  cooldown_until: number | null;
  cooldown_reason: string | null;
  last_selfcheck: WorkerSelfcheck | null;
  probe_pending: boolean;
  hardware?: WorkerHardware | null;
}

function mergeHealthStatus(
  quarantined: boolean,
  status: string,
  adminHealth: string | null | undefined,
  poolHealth: string | null | undefined,
): string | null {
  if (quarantined) return 'QUARANTINED';
  const admin = adminHealth?.trim() || null;
  const pool = poolHealth?.trim() || null;
  if (admin && admin.toUpperCase() !== 'HEALTHY') return admin;
  if (pool && pool.toUpperCase() !== 'HEALTHY') return pool;
  return admin ?? pool ?? (status === 'ONLINE' ? 'HEALTHY' : status);
}

export function mergeWorkers(
  poolWorkers: PoolWorker[] | undefined,
  adminWorkers: AdminWorker[] | undefined,
): MergedWorker[] {
  const byId = new Map<string, MergedWorker>();
  const adminById = new Map<string, AdminWorker>();
  for (const w of adminWorkers ?? []) {
    if (!w.worker_id) continue;
    adminById.set(w.worker_id, w);
    byId.set(w.worker_id, {
      overviewOnly: true,
      worker_id: w.worker_id,
      display_name: w.display_name?.trim() || null,
      status: w.status ?? 'UNKNOWN',
      backend: '—',
      member_id: w.member_id ?? null,
      active_jobs: reportedCount(w.active_jobs),
      max_concurrency: reportedCount(w.max_concurrency),
      available_slots: w.available_slots ?? undefined,
      available_trusted_slots: w.available_trusted_slots ?? undefined,
      available_draft_slots: w.available_draft_slots ?? undefined,
      ready: w.ready ?? undefined,
      trusted: isWorkerQuarantined(w) ? false : w.trusted ?? undefined,
      trusted_dispatch: w.trusted_dispatch,
      verification_checks: w.verification_checks,
      environment_faults: w.environment_faults,
      canary_passed: w.canary_passed,
      canary_failed: w.canary_failed,
      quarantined: isWorkerQuarantined(w),
      quarantine_reason: w.quarantine_reason ?? null,
      sharedDrafts: w.participant_shared_drafts === true,
      worker_version: w.worker_version ?? null,
      health_status: w.health_status ?? null,
      cooldown_until: w.cooldown_until ?? null,
      cooldown_reason: w.cooldown_reason ?? null,
      last_selfcheck: w.last_selfcheck ?? null,
      probe_pending: Boolean(w.probe_pending),
      capacity_reason: w.capacity_reason ?? null,
      capacity_expires_at: w.capacity_expires_at ?? null,
      degraded_reason: w.degraded_reason ?? null,
    });
  }
  for (const w of poolWorkers ?? []) {
    if (!w.worker_id) continue;
    const existing = byId.get(w.worker_id);
    const adminRaw = adminById.get(w.worker_id);
    const quarantined = Boolean(
      w.quarantined ||
        w.status === 'QUARANTINED' ||
        w.health_status === 'QUARANTINED' ||
        existing?.quarantined ||
        existing?.status === 'QUARANTINED' ||
        existing?.health_status === 'QUARANTINED',
    );
    const status = quarantined
      ? 'QUARANTINED'
      : existing?.status && existing.status !== 'UNKNOWN' && existing.status !== 'ONLINE'
        ? existing.status
        : (w.status || existing?.status || 'UNKNOWN');
    const trusted = quarantined || adminRaw?.trusted === false || w.trusted === false
      ? false
      : adminRaw?.trusted ?? w.trusted;
    const trusted_dispatch = quarantined
      ? false
      : existing?.trusted_dispatch === false || w.trusted_dispatch === false
        ? false
        : (existing?.trusted_dispatch ?? w.trusted_dispatch);
    byId.set(w.worker_id, {
      overviewOnly: false,
      worker_id: w.worker_id,
      display_name: w.display_name === undefined
        ? (existing?.display_name ?? null)
        : (w.display_name?.trim() || null),
      status,
      backend: w.backend ?? existing?.backend ?? '—',
      member_id: w.member_id ?? existing?.member_id ?? null,
      active_jobs: reportedCount(w.active_jobs ?? adminRaw?.active_jobs),
      max_concurrency: reportedCount(w.max_concurrency ?? adminRaw?.max_concurrency),
      available_slots: w.available_slots ?? adminRaw?.available_slots ?? undefined,
      available_trusted_slots: w.available_trusted_slots ?? adminRaw?.available_trusted_slots ?? undefined,
      available_draft_slots: w.available_draft_slots ?? adminRaw?.available_draft_slots ?? undefined,
      jobs_completed: reportedCount(w.jobs_completed),
      jobs_failed: reportedCount(w.jobs_failed),
      ready: w.ready === false || adminRaw?.ready === false ? false : w.ready ?? adminRaw?.ready ?? undefined,
      trusted,
      trusted_dispatch,
      verification_checks: existing?.verification_checks ?? w.verification_checks,
      environment_faults: existing?.environment_faults ?? w.environment_faults,
      canary_passed: existing?.canary_passed ?? w.canary_passed,
      canary_failed: existing?.canary_failed ?? w.canary_failed,
      quarantined,
      quarantine_reason: existing?.quarantine_reason ?? w.quarantine_reason ?? null,
      sharedDrafts: w.capabilities?.participant_shared_drafts ?? existing?.sharedDrafts ?? false,
      worker_version: w.worker_version ?? existing?.worker_version ?? null,
      health_status: mergeHealthStatus(quarantined, status, adminRaw?.health_status, w.health_status),
      cooldown_until: w.cooldown_until ?? existing?.cooldown_until ?? null,
      cooldown_reason: w.cooldown_reason ?? existing?.cooldown_reason ?? null,
      last_selfcheck: w.last_selfcheck ?? existing?.last_selfcheck ?? null,
      probe_pending: Boolean(w.probe_pending || adminRaw?.probe_pending),
      capacity_reason: w.capacity_reason ?? existing?.capacity_reason ?? null,
      capacity_expires_at: w.capacity_expires_at ?? existing?.capacity_expires_at ?? null,
      degraded_reason: w.degraded_reason ?? existing?.degraded_reason ?? null,
      hardware: w.hardware,
    });
  }
  return [...byId.values()]
    .map((worker, index) => ({ worker, index }))
    .sort((a, b) => {
      const onlineDelta = Number(isWorkerOnline(b.worker)) - Number(isWorkerOnline(a.worker));
      if (onlineDelta !== 0) return onlineDelta;
      const quarantinedDelta = Number(Boolean(a.worker.quarantined)) - Number(Boolean(b.worker.quarantined));
      if (quarantinedDelta !== 0) return quarantinedDelta;
      const aCompleted = typeof a.worker.jobs_completed === 'number' && Number.isFinite(a.worker.jobs_completed)
        ? a.worker.jobs_completed
        : -1;
      const bCompleted = typeof b.worker.jobs_completed === 'number' && Number.isFinite(b.worker.jobs_completed)
        ? b.worker.jobs_completed
        : -1;
      if (bCompleted !== aCompleted) return bCompleted - aCompleted;
      return a.index - b.index;
    })
    .map(({ worker }) => worker);
}

export interface VerifiersTabProps {
  overview: AdminOverview | null;
  overviewStale?: boolean;
  onRefreshOverview?: () => void;
}

/** Only cap an explicit per-queue report. A newly freed slot is not a new report. */
function workerCapacity(row: MergedWorker, stale: boolean, nowMs: number): { dispatchBadge: VerifierStatusBadge | null; text: string | null } {
  const total = row.max_concurrency;
  const active = row.active_jobs;
  const remaining = total == null || active == null ? undefined : Math.max(0, total - active);
  const shared = row.available_slots == null ? remaining : reportedCount(row.available_slots);
  const reason = normalizeCapacityReason(row.capacity_reason)?.toLowerCase();
  const expired = row.capacity_expires_at != null && row.capacity_expires_at * 1000 <= nowMs;
  // PMEV can still assign drafts while the center limits formal claims.
  const formalLimited = reason === 'formal_limited';
  const bothPaused = !isWorkerOnline(row) || isWorkerProbing(row) || row.ready === false ||
    expired || Boolean(reason && reason !== 'ready' && !formalLimited);
  const trustedPaused = bothPaused || formalLimited || row.trusted === false || row.trusted_dispatch === false ||
    isWorkerCooling(row, nowMs) || isWorkerDegraded(row);
  const formal = reportedCount(row.available_trusted_slots);
  const draft = reportedCount(row.available_draft_slots);
  const clamp = (value?: number) => value == null || remaining == null || shared == null
    ? undefined
    : Math.min(value, remaining, shared);
  const formalSlots = clamp(formal);
  const draftSlots = clamp(draft);
  const unconfirmed = stale || remaining == null || shared == null;
  const describe = (label: string, raw: number | undefined, value: number | undefined, blocked: boolean) => {
    if (raw == null) return `${label}未上报`;
    if (stale) return `${label}上次上报 ${formatInteger(raw)}`;
    if (blocked) return `${label}上报 ${formatInteger(raw)}（当前不可接）`;
    if (value == null || (label === '正式' && value > 0 && (!row.trusted || row.trusted_dispatch !== true))) {
      return `${label}上报 ${formatInteger(raw)}（待确认）`;
    }
    return `${label}可用 ${formatInteger(value)}`;
  };
  let dispatchBadge = resolveTrustedDispatchBadge({
    ...row,
    capacity_reason: expired ? 'capacity_expired' : row.capacity_reason,
    trusted_dispatch: trustedPaused ? false : row.trusted_dispatch,
  }, nowMs);
  if (row.trusted && row.trusted_dispatch === true && !trustedPaused) {
    if (unconfirmed) dispatchBadge = { label: '派发状态待确认', tone: 'muted' };
    else if (formalSlots === 0 || remaining === 0 || shared === 0) {
      dispatchBadge = { label: '暂无正式余量', tone: 'muted' };
    }
  }
  return {
    dispatchBadge,
    text: formal == null && draft == null ? '分类余量未上报' :
      `${describe('正式', formal, formalSlots, trustedPaused)} · ${describe('草稿', draft, draftSlots, bothPaused)}`,
  };
}

function createWorkerColumns(nowMs: number, stale: boolean): Array<DataColumn<MergedWorker>> {
  const capacity = (row: MergedWorker) => workerCapacity(row, stale || !!row.overviewOnly, nowMs);
  return [
    {
      key: 'worker_id',
      header: '节点名称',
      mono: true,
      sortValue: (row) => row.display_name?.trim() || row.worker_id || '—',
      render: (row) => {
        const online = isWorkerOnline(row);
        const cooling = isWorkerCooling(row, nowMs);
        const degraded = isWorkerDegraded(row);
        return (
          <div>
            <span className="admin-status-id">
              <span
                className="admin-dot"
                data-online={online && !cooling && !degraded ? 'true' : undefined}
                data-cooldown={cooling ? 'true' : undefined}
                data-degraded={degraded ? 'true' : undefined}
                aria-hidden="true"
              />
              <bdi dir="auto">{row.display_name || row.worker_id}</bdi>
            </span>
            {row.display_name ? <span className="admin-cell-sub">节点 ID <bdi dir="ltr">{row.worker_id}</bdi></span> : null}
            {row.member_id ? <span className="admin-cell-sub">成员 <bdi dir="auto">{row.member_id}</bdi></span> : null}
            {row.overviewOnly && <span className="admin-cell-sub">仅总览</span>}
          </div>
        );
      },
    },
    {
      key: 'status',
      header: '状态',
      sortValue: (row) => row.status,
      render: (row) => {
        const { dispatchBadge } = capacity(row);
        return (
          <div className="admin-badge-list">
            {row.quarantined ? (
              <Badge tone="pit">已熔断隔离</Badge>
            ) : (
              <Badge tone={row.status === 'ONLINE' ? 'flesh' : 'muted'}>
                {formatWorkerStatusLabel(row.status, 'admin')}
              </Badge>
            )}
            <Badge tone={row.trusted ? 'skin' : 'muted'}>
              {row.trusted ? '可信' : row.sharedDrafts ? '共享草稿' : row.trusted === false ? '草稿' : '可信状态未上报'}
            </Badge>
            {dispatchBadge && (
              <Badge tone={dispatchBadge.tone} title={dispatchBadge.title}>
                {dispatchBadge.label}
              </Badge>
            )}
          </div>
        );
      },
    },
    {
      key: 'version',
      header: '版本 / 后端',
      mono: true,
      hideOnMobile: true,
      render: (row) => (
        <div>
          <span>{row.worker_version ?? '—'}</span>
          {row.backend && row.backend !== '—' ? <span className="admin-cell-sub">{row.backend}</span> : null}
        </div>
      ),
    },
    {
      key: 'slots',
      header: '槽位',
      align: 'right',
      mono: true,
      sortValue: (row) => row.active_jobs ?? -1,
      render: (row) => (
        <div className="admin-worker-slots">
          <span>
            运行 {formatInteger(row.active_jobs)} / 有效上限 {formatInteger(row.max_concurrency)}
          </span>
          <span className="admin-cell-sub">{capacity(row).text}</span>
          <span className="admin-cell-sub">
            {row.verification_checks != null || row.environment_faults != null
              ? `有效回执 ${formatInteger(reportedCount(row.verification_checks))} · 环境故障 ${formatInteger(reportedCount(row.environment_faults))}`
              : `完成 ${formatInteger(row.jobs_completed)} · 失败 ${formatInteger(row.jobs_failed)}`}
          </span>
          {row.canary_passed != null && row.canary_passed > 0 && !row.quarantined ? (
            <span className="admin-cell-sub">蜜罐通过 {formatInteger(row.canary_passed)}</span>
          ) : null}
        </div>
      ),
    },
    {
      key: 'hardware',
      header: '硬件',
      hideOnMobile: true,
      render: (row) => <div className="admin-cell-wrap">{formatHardwareSummary(row.hardware)}</div>,
    },
    {
      key: 'cooldown',
      header: '冷静期 / 健康',
      render: (row) => {
        const cooling = isWorkerCooling(row, nowMs);
        const healthBadge = resolveWorkerHealthBadge(row, nowMs);
        const degradedNote = formatDegradedReason(row.degraded_reason);
        const capacityNote = isWorkerOnline(row) ? formatCapacityReason(row.capacity_reason, row.active_jobs) : null;
        const details = [row.capacity_reason, row.degraded_reason,
          row.cooldown_reason && row.cooldown_reason.length > 64 ? row.cooldown_reason : null,
          row.quarantine_reason && row.quarantine_reason.length > 64 ? row.quarantine_reason : null]
          .filter((value) => value && normalizeCapacityReason(value)?.toLowerCase() !== 'ready');
        return (
          <div className="admin-cell-wrap">
            {row.quarantined ? (
              <>
                <Badge tone="pit">已熔断隔离</Badge>
                {row.quarantine_reason ? <span className="admin-cell-sub">{row.quarantine_reason}</span> : null}
              </>
            ) : (
              <>
                <Badge tone={healthBadge.tone}>{healthBadge.label}</Badge>
                {cooling && row.cooldown_until ? (
                  <span className="admin-cell-sub">
                    至 {formatTimestamp(row.cooldown_until)}
                    {row.cooldown_reason ? ` · ${row.cooldown_reason}` : ''}
                  </span>
                ) : cooling && row.cooldown_reason ? (
                  <span className="admin-cell-sub">原因：{row.cooldown_reason}</span>
                ) : null}
                {degradedNote && <span className="admin-cell-sub">{degradedNote}</span>}
                {capacityNote && <span className="admin-cell-sub">{capacityNote}</span>}
                {!cooling && (row.last_selfcheck || row.probe_pending) ? (
                  <span className="admin-cell-sub">{workerSelfcheckSummary(row.last_selfcheck, row.probe_pending)}</span>
                ) : null}
              </>
            )}
            {details.length > 0 && (
              <details className="admin-worker-reasons">
                <summary>查看完整原因</summary>
                <div>节点报告　{details.join('\n')}</div>
              </details>
            )}
          </div>
        );
      },
    },
  ];
}

function useWorkerCooldownNowMs(workers: MergedWorker[]): number {
  const [, setTick] = useState(0);
  const boundariesMs = useMemo(() => {
    const set = new Set<number>();
    for (const w of workers) {
      if (typeof w.capacity_expires_at === 'number' && Number.isFinite(w.capacity_expires_at) && w.capacity_expires_at > 0) {
        set.add(Math.ceil(w.capacity_expires_at * 1000));
      }
      if (typeof w.cooldown_until === 'number' && Number.isFinite(w.cooldown_until) && w.cooldown_until > 0) {
        set.add(Math.ceil(w.cooldown_until * 1000));
      }
    }
    return [...set].sort((a, b) => a - b);
  }, [workers]);

  const now = Date.now();
  let phase = 0;
  while (phase < boundariesMs.length && boundariesMs[phase] <= now) {
    phase += 1;
  }
  const nextBoundaryMs = phase < boundariesMs.length ? boundariesMs[phase] : null;

  useEffect(() => {
    if (nextBoundaryMs === null) return;
    const delay = Math.min(2_147_483_647, Math.max(0, nextBoundaryMs - Date.now() + 10));
    const timer = window.setTimeout(() => setTick((v) => v + 1), delay);
    return () => window.clearTimeout(timer);
  }, [nextBoundaryMs]);

  return useMemo(() => Date.now(), [boundariesMs, phase]);
}

const workerRowKey = (row: MergedWorker) => row.worker_id;

const workerSearchText = (row: MergedWorker) =>
  `${row.display_name ?? ''} ${row.worker_id} ${row.member_id ?? ''} ${row.status} ${row.health_status ?? ''} ${row.capacity_reason ?? ''} ${row.degraded_reason ?? ''} ${row.backend}`;

export function VerifiersTab({ overview, overviewStale, onRefreshOverview }: VerifiersTabProps) {
  const { client, authEpoch } = useSession();

  const verifiersQuery = useAdminRead<VerifierPool>({
    key: `admin-verifiers:${authEpoch}`,
    interval: POLL_INTERVAL_MS,
    fetcher: (signal) => reads.verifiers(client, signal),
  });
  const retry = useRetryCountdown(verifiersQuery.error);

  const workers = useMemo(
    () => mergeWorkers(verifiersQuery.data?.workers, overview?.live?.workers),
    [verifiersQuery.data?.workers, overview?.live?.workers],
  );

  const refreshAll = () => {
    verifiersQuery.refresh();
    onRefreshOverview?.();
  };

  const boundaryNowMs = useWorkerCooldownNowMs(workers);
  const stale = Boolean(verifiersQuery.error || (overviewStale && overview));
  const workerColumns = useMemo(() => createWorkerColumns(boundaryNowMs, stale), [boundaryNowMs, stale]);
  const poolRows = useMemo(() => workers.filter((row) => !row.overviewOnly), [workers]);
  const workerCounts = useMemo(() => {
    let online = 0;
    let cooling = 0;
    let degraded = 0;
    for (const w of poolRows) {
      if (isWorkerOnline(w)) online += 1;
      if (isWorkerCooling(w, boundaryNowMs)) cooling += 1;
      if (isWorkerDegraded(w)) degraded += 1;
    }
    return { online, cooling, degraded };
  }, [poolRows, boundaryNowMs]);

  const pool = verifiersQuery.data;
  const jobs = pool?.jobs ?? {};
  const queues = [
    { name: '正式', available: reportedCount(pool?.available_trusted_slots), waiting: reportedCount(pool?.queued_trusted_jobs) },
    { name: '草稿', available: reportedCount(pool?.available_draft_slots), waiting: reportedCount(pool?.queued_draft_jobs) },
  ];
  const hasBreakdown = queues.some(({ available, waiting }) => available != null || waiting != null);
  const waitingForSlots = queues.filter(({ available, waiting }) =>
    !verifiersQuery.error && available === 0 && waiting != null && waiting > 0,
  );
  const totalCount = reportedCount(pool?.total_workers) ?? poolRows.length;
  const partial = poolRows.length < totalCount;
  const onlineCount = reportedCount(pool?.online_workers) ??
    (partial || poolRows.some((row) => row.status === 'UNKNOWN') ? undefined : workerCounts.online);
  const compatibleEmpty = !totalCount && !onlineCount && !hasBreakdown && !poolRows.length;
  const job = (value?: number) => formatInteger(jobCount(value, compatibleEmpty));
  const coolingCount = workerCounts.cooling;
  const degradedCount = workerCounts.degraded;

  return (
    <div className="admin-panel">
      <section className="card" aria-labelledby="admin-verifiers-summary-heading">
        <div className="card-head">
          <div>
            <h2 id="admin-verifiers-summary-heading">验证节点池</h2>
            <span className="card-meta">
              {pool ? `节点池读取于 ${readTime(verifiersQuery.updatedAt)}` : verifiersQuery.error ? '节点池尚无有效数据' : '正在读取节点池…'}
              {pool && verifiersQuery.loading ? ' · 刷新中' : null}
            </span>
          </div>
          <div className="cluster">
            {pool?.verifier_mode && <Badge tone="skin">{pool.verifier_mode}</Badge>}
            <button type="button" className="button button-small button-quiet" onClick={refreshAll}
              disabled={verifiersQuery.loading || retry.blocked}>
              刷新节点
            </button>
          </div>
        </div>
        {verifiersQuery.error && (
          <p className="field-error" role="alert">
            {isCapabilityUnavailableError(verifiersQuery.error)
              ? '当前 Host 未启用验证池能力组（verifiers，GET /api/verifiers 返回 404），请检查 PROOFMESH_CAPABILITIES 配置。'
              : `读取验证节点失败：${errorMessage(verifiersQuery.error)}。`}
            {pool ? '节点池刷新失败，显示上次数据，队列和余量可能已变化。'
              : workers.length ? '仅有总览，无法确认节点池队列和余量。' : null}
          </p>
        )}
        <dl className="stats">
          <div className="stat">
            <dt>在线 / 总节点</dt>
            <dd>
              <span className="stat-value">
                {totalCount > 0 ? `${formatInteger(onlineCount)} / ${formatInteger(totalCount)}` : '—'}
              </span>
              {poolRows.length > 0 && (
                <small>
                  {partial && '已上报明细中，'}
                  冷静期 {formatInteger(coolingCount)} 个
                  {degradedCount > 0 ? ` · 降级 ${formatInteger(degradedCount)} 个` : ''}
                </small>
              )}
            </dd>
          </div>
          <div className="stat">
            <dt>排队作业</dt>
            <dd>
              <span className="stat-value">{job(jobs.QUEUED)}</span>
            </dd>
          </div>
          {hasBreakdown && queues.map(({ name, available, waiting }) => (
            <div className="stat" key={name}>
              <dt>{name}可用槽位</dt>
              <dd>
                <span className="stat-value">{formatInteger(available)}</span>
                <small>{name}排队 {formatInteger(waiting)}</small>
              </dd>
            </div>
          ))}
          <div className="stat">
            <dt>执行中</dt>
            <dd>
              <span className="stat-value">{job(jobs.CLAIMED)}</span>
            </dd>
          </div>
          <div className="stat">
            <dt>完成 / 失败</dt>
            <dd>
              <span className="stat-value">
                {job(jobs.DONE)} / {job(jobs.FAILED)}
              </span>
            </dd>
          </div>
        </dl>
        {hasBreakdown ? (
          <p className="hint">
            {waitingForSlots.map(({ name }) => (
              <strong key={name}>{name}作业正在排队，当前没有可用的{name}槽位。 </strong>
            ))}
            正式与草稿可能共用槽位，可用数不能相加。正式作业只能由符合条件的可信节点领取，草稿可用数包含可能优先留给正式作业的槽位。
          </p>
        ) : pool && (
          <p className="hint">未收到正式与草稿的分类统计。旧版接口或数据源不完整时，只能参考已上报的合计。</p>
        )}
        {partial && <p className="hint">节点池仅返回 {poolRows.length} 条明细，无法据此推算全池余量。</p>}
        {workers.length > 0 && (
          <p className="hint">在线包括自检中的节点。实际接单还需通过自检和调度检查，槽位释放后需等待节点续报。</p>
        )}

        <div style={{ marginTop: 22 }}>
          {(!verifiersQuery.error || workers.length > 0 || pool) && (
            <DataTable
              rows={workers}
              columns={workerColumns}
              rowKey={workerRowKey}
              label="已登记验证节点"
              searchable
              searchPlaceholder="按节点名或成员筛选…"
              searchText={workerSearchText}
              loading={verifiersQuery.loading && !verifiersQuery.data && workers.length === 0}
              empty={workers.length === 0 ? partial ? '未返回节点明细。' : EMPTY_VERIFIER_POOL_HINT : undefined}
              pageSize={10}
            />
          )}
        </div>
      </section>
    </div>
  );
}
