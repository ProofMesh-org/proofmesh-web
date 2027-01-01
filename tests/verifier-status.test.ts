import { describe, expect, it } from 'vitest';
import {
  formatCapacityReason,
  formatDegradedReason,
  resolveMonitorWorkerStatusBadges,
  resolveTrustedDispatchBadge,
  resolveWorkerHealthBadge,
} from '../src/core/verifierStatus';
import { mergeWorkers } from '../src/features/admin/VerifiersTab';
import host from './fixtures/verifier-host-4.7.json';

const NOW_SEC = 1_750_000_000;
const NOW_MS = NOW_SEC * 1000;

describe('verifierStatus pure helpers', () => {
  it('shows the healthy PMEV Host sample as online without inferring formal dispatch', () => {
    const [pool] = host.verifiers.workers;
    const [worker] = mergeWorkers(host.verifiers.workers, host.overview.live.workers);
    expect(pool).toMatchObject({ status: 'ONLINE', capacity_reason: 'ok', available_slots: 3 });
    expect(resolveMonitorWorkerStatusBadges(pool, NOW_MS)).toEqual([{ label: '在线', tone: 'flesh' }]);
    expect(formatCapacityReason(worker.capacity_reason, worker.active_jobs)).toBeNull();
    expect(resolveTrustedDispatchBadge(worker, NOW_MS)).toBeNull();
  });

  it.each([
    ['paused', '暂停接单', 'muted'],
    ['trust_root', '信任文件待更新', 'pit'],
    ['heartbeat_failed', '此前心跳上报失败', 'pit'],
    ['no_capability', '验证能力未就绪', 'pit'],
    ['host_busy', '主机忙碌', 'muted'],
    ['slots_busy', '槽位已满或任务独占', 'muted'],
    ['insufficient_memory', '可用内存不足或未知', 'pit'],
    ['heartbeat_expired', '容量心跳已过期', 'muted'],
    ['formal_limited', '正式接单受限', 'muted'],
    ['no_effective_kind', '无匹配的任务类型', 'muted'],
  ])('explains PMEV %s in both admin and monitor without assuming a resource fault', (reason, label, tone) => {
    // PMEV omits trusted_dispatch. Only the full pool response includes capacity_reason.
    const draft = reason === 'formal_limited' ? 3 : 0;
    const pool = {
      ...host.verifiers.workers[0],
      capacity_reason: reason,
      available_trusted_slots: 0,
      available_draft_slots: draft,
      available_slots: draft,
    };
    const [worker] = mergeWorkers([pool], host.overview.live.workers);
    expect(worker).toMatchObject({ status: 'ONLINE', available_trusted_slots: 0, available_draft_slots: draft });
    expect(formatCapacityReason(worker.capacity_reason, worker.active_jobs)).toBe(label);
    expect(resolveTrustedDispatchBadge(worker, NOW_MS)).toBeNull();
    expect(resolveTrustedDispatchBadge({ ...worker, trusted_dispatch: false }, NOW_MS)).toMatchObject({ label, tone });
    expect(resolveMonitorWorkerStatusBadges(pool, NOW_MS)).toEqual([
      { label: '在线', tone: 'muted' },
      { label, tone },
    ]);
  });

  it('does not let a stale overview dispatch flag override an explicit formal limit', () => {
    const [worker] = mergeWorkers(
      [{ ...host.verifiers.workers[0], capacity_reason: 'formal_limited', available_trusted_slots: 0 }],
      [{ ...host.overview.live.workers[0], trusted_dispatch: true }],
    );
    expect(resolveTrustedDispatchBadge(worker, NOW_MS)).toMatchObject({ label: '正式接单受限', tone: 'muted' });
    expect(worker.available_draft_slots).toBe(3);
  });

  it('keeps worker health and dispatch eligibility separate from PMEV capacity notes', () => {
    const worker = { status: 'ONLINE', trusted: true, capacity_reason: '  HEARTBEAT_EXPIRED  ' };
    expect(formatCapacityReason(worker.capacity_reason, 0)).toBe('容量心跳已过期');
    expect(resolveTrustedDispatchBadge(worker, NOW_MS)).toBeNull();
    expect(resolveMonitorWorkerStatusBadges({ ...worker, status: 'OFFLINE' }, NOW_MS)).toEqual([
      { label: '离线', tone: 'muted' },
    ]);
    expect(resolveMonitorWorkerStatusBadges({ ...worker, quarantined: true }, NOW_MS)).toEqual([
      { label: '已熔断隔离', tone: 'pit' },
    ]);
  });

  it('resolves all trusted L1 dispatch badge branches accurately', () => {
    // Not shown for quarantined, untrusted, or unspecified trusted_dispatch
    expect(resolveTrustedDispatchBadge({ status: 'ONLINE', trusted: true, trusted_dispatch: false, quarantined: true }, NOW_MS)).toBeNull();
    expect(resolveTrustedDispatchBadge({ status: 'ONLINE', trusted: false, trusted_dispatch: false }, NOW_MS)).toBeNull();
    expect(resolveTrustedDispatchBadge({ status: 'ONLINE', trusted: true, trusted_dispatch: undefined }, NOW_MS)).toBeNull();

    // Active dispatchable
    expect(resolveTrustedDispatchBadge({ status: 'ONLINE', trusted: true, trusted_dispatch: true }, NOW_MS)).toEqual({
      label: '可接正式 L1',
      tone: 'flesh',
    });

    // Offline / stale
    expect(resolveTrustedDispatchBadge({ status: 'OFFLINE', trusted: true, trusted_dispatch: false }, NOW_MS)).toEqual({
      label: '离线未接单',
      tone: 'muted',
    });
    expect(resolveTrustedDispatchBadge({ status: 'STALE', trusted: true, trusted_dispatch: false }, NOW_MS)).toEqual({
      label: '离线未接单',
      tone: 'muted',
    });

    // Probing (including real Verifier wire row: status='PROBING', health_status='STARTING', probe_pending=true)
    expect(
      resolveTrustedDispatchBadge({ status: 'ONLINE', trusted: true, trusted_dispatch: false, probe_pending: true }, NOW_MS),
    ).toEqual({ label: '等待自检', tone: 'muted' });
    expect(
      resolveTrustedDispatchBadge({ status: 'ONLINE', trusted: true, trusted_dispatch: false, health_status: 'PROBING' }, NOW_MS),
    ).toEqual({ label: '等待自检', tone: 'muted' });
    expect(
      resolveTrustedDispatchBadge(
        { status: 'PROBING', trusted: true, trusted_dispatch: false, health_status: 'STARTING', probe_pending: true },
        NOW_MS,
      ),
    ).toEqual({ label: '等待自检', tone: 'muted' });
    expect(
      resolveWorkerHealthBadge(
        { status: 'PROBING', trusted: true, trusted_dispatch: false, health_status: 'STARTING', probe_pending: true },
        NOW_MS,
      ),
    ).toEqual({ label: '自检中', tone: 'muted' });
    expect(
      resolveMonitorWorkerStatusBadges(
        { status: 'PROBING', trusted: true, trusted_dispatch: false, health_status: 'STARTING', probe_pending: true },
        NOW_MS,
      ),
    ).toEqual([
      { label: '在线', tone: 'muted' },
      { label: '自检中', tone: 'muted' },
    ]);
    // True offline row with stale probe_pending must still report offline
    expect(
      resolveTrustedDispatchBadge(
        { status: 'OFFLINE', trusted: true, trusted_dispatch: false, health_status: 'OFFLINE', probe_pending: true },
        NOW_MS,
      ),
    ).toEqual({ label: '离线未接单', tone: 'muted' });

    // Degraded (by health_status or degraded_reason)
    expect(
      resolveTrustedDispatchBadge(
        { status: 'ONLINE', trusted: true, trusted_dispatch: false, health_status: 'DEGRADED', degraded_reason: 'CHRONIC_ENV_FAULTS' },
        NOW_MS,
      ),
    ).toEqual({ label: '环境降级暂停', tone: 'pit', title: '持续环境故障' });
    expect(
      resolveTrustedDispatchBadge(
        { status: 'ONLINE', trusted: true, trusted_dispatch: false, health_status: 'HEALTHY', degraded_reason: 'CHRONIC_ENV_FAULTS' },
        NOW_MS,
      ),
    ).toEqual({ label: '环境降级暂停', tone: 'pit', title: '持续环境故障' });

    // Cooldown (by health_status or active cooldown_until)
    expect(
      resolveTrustedDispatchBadge({ status: 'ONLINE', trusted: true, trusted_dispatch: false, health_status: 'COOLDOWN' }, NOW_MS),
    ).toEqual({ label: '冷静期暂停', tone: 'pit' });
    expect(
      resolveTrustedDispatchBadge(
        { status: 'ONLINE', trusted: true, trusted_dispatch: false, health_status: 'HEALTHY', cooldown_until: NOW_SEC + 300 },
        NOW_MS,
      ),
    ).toEqual({ label: '冷静期暂停', tone: 'pit' });

    // Draining
    expect(
      resolveTrustedDispatchBadge(
        { status: 'ONLINE', trusted: true, trusted_dispatch: false, health_status: 'HEALTHY', capacity_reason: 'draining' },
        NOW_MS,
      ),
    ).toEqual({ label: '排空停止接单', tone: 'muted' });

    // Capacity expired while compiling (non-alert, distinct from generic pause)
    expect(
      resolveTrustedDispatchBadge(
        {
          status: 'ONLINE',
          trusted: true,
          trusted_dispatch: false,
          health_status: 'HEALTHY',
          capacity_reason: 'capacity_expired',
          active_jobs: 2,
        },
        NOW_MS,
      ),
    ).toEqual({
      label: '编译中（容量待续报）',
      tone: 'skin',
      title: '正在编译，容量租期已过期等待续报',
    });

    // Capacity expired while idle
    expect(
      resolveTrustedDispatchBadge(
        {
          status: 'ONLINE',
          trusted: true,
          trusted_dispatch: false,
          health_status: 'HEALTHY',
          capacity_reason: 'capacity_expired',
          active_jobs: 0,
        },
        NOW_MS,
      ),
    ).toEqual({
      label: '容量租期过期',
      tone: 'muted',
      title: '容量租期已过期，等待节点续报',
    });

    // Resource constrained capacity reasons
    for (const reason of [
      'local resource reservation unavailable: DynamicMemory',
      'configured threads exceed CPU budget',
      'configured minimum exceeds static budget',
      'custom_budget_exhausted',
    ]) {
      expect(
        resolveTrustedDispatchBadge(
          { status: 'ONLINE', trusted: true, trusted_dispatch: false, health_status: 'HEALTHY', capacity_reason: reason },
          NOW_MS,
        ),
      ).toEqual({ label: '资源受限暂停', tone: 'pit', title: reason });
    }

    // Fallback (no specific reason or 'ready' / expired cooldown)
    expect(
      resolveTrustedDispatchBadge(
        { status: 'ONLINE', trusted: true, trusted_dispatch: false, health_status: 'HEALTHY', capacity_reason: null },
        NOW_MS,
      ),
    ).toEqual({ label: '暂停正式接单', tone: 'muted' });
    expect(
      resolveTrustedDispatchBadge(
        {
          status: 'ONLINE',
          trusted: true,
          trusted_dispatch: false,
          health_status: 'HEALTHY',
          capacity_reason: 'ready',
          cooldown_until: NOW_SEC - 60,
        },
        NOW_MS,
      ),
    ).toEqual({ label: '暂停正式接单', tone: 'muted' });
  });

  it('localizes worker health badges and never paints non-healthy states green', () => {
    expect(resolveWorkerHealthBadge({ status: 'ONLINE', health_status: 'HEALTHY' }, NOW_MS)).toEqual({
      label: '正常',
      tone: 'flesh',
    });
    expect(resolveWorkerHealthBadge({ status: 'ONLINE', health_status: null }, NOW_MS)).toEqual({
      label: '正常',
      tone: 'flesh',
    });
    expect(resolveWorkerHealthBadge({ status: 'ONLINE', health_status: 'DEGRADED' }, NOW_MS)).toEqual({
      label: '环境降级',
      tone: 'pit',
    });
    expect(
      resolveWorkerHealthBadge({ status: 'ONLINE', health_status: 'HEALTHY', degraded_reason: 'CHRONIC_ENV_FAULTS' }, NOW_MS),
    ).toEqual({
      label: '环境降级',
      tone: 'pit',
    });
    expect(resolveWorkerHealthBadge({ status: 'ONLINE', health_status: 'COOLDOWN' }, NOW_MS)).toEqual({
      label: '冷静中',
      tone: 'pit',
    });
    expect(resolveWorkerHealthBadge({ status: 'ONLINE', health_status: 'PROBING' }, NOW_MS)).toEqual({
      label: '自检中',
      tone: 'muted',
    });
    expect(resolveWorkerHealthBadge({ status: 'ONLINE', probe_pending: true, health_status: 'HEALTHY' }, NOW_MS)).toEqual({
      label: '自检中',
      tone: 'muted',
    });
    expect(resolveWorkerHealthBadge({ status: 'OFFLINE', health_status: 'OFFLINE' }, NOW_MS)).toEqual({
      label: '离线',
      tone: 'muted',
    });
    expect(resolveWorkerHealthBadge({ status: 'OFFLINE', health_status: 'HEALTHY' }, NOW_MS)).toEqual({
      label: '离线',
      tone: 'muted',
    });
    expect(resolveWorkerHealthBadge({ status: 'STALE', health_status: 'STALE' }, NOW_MS)).toEqual({
      label: '陈旧',
      tone: 'muted',
    });
    expect(resolveWorkerHealthBadge({ status: 'QUARANTINED', quarantined: true }, NOW_MS)).toEqual({
      label: '已熔断隔离',
      tone: 'pit',
    });
    // Unknown future health_status must render neutrally, never green
    expect(resolveWorkerHealthBadge({ status: 'ONLINE', health_status: 'FUTURE_STATE' }, NOW_MS)).toEqual({
      label: 'FUTURE_STATE',
      tone: 'muted',
    });
  });

  it('formats degraded_reason and capacity_reason into readable Chinese notes', () => {
    expect(formatDegradedReason(null)).toBeNull();
    expect(formatDegradedReason('CHRONIC_ENV_FAULTS')).toBe('持续环境故障');
    expect(formatDegradedReason('DISK_READONLY')).toBe('降级原因：DISK_READONLY');

    expect(formatCapacityReason(null, 0)).toBeNull();
    expect(formatCapacityReason('ready', 0)).toBeNull();
    expect(formatCapacityReason('draining', 0)).toBe('节点排空中');
    expect(formatCapacityReason('capacity_expired', 2)).toBe('正在编译，容量租期已过期等待续报');
    expect(formatCapacityReason('capacity_expired', 0)).toBe('容量租期已过期，等待节点续报');
    expect(formatCapacityReason('local resource reservation unavailable: DynamicMemory', 0)).toBe(
      '本地可用内存不足（DynamicMemory）',
    );
    expect(formatCapacityReason('local resource reservation unavailable: StaticMemory', 0)).toBe(
      '静态内存预算不足（StaticMemory）',
    );
    expect(formatCapacityReason('local resource reservation unavailable: CustomPool', 0)).toBe(
      '本地资源预留不足（CustomPool）',
    );
    expect(formatCapacityReason('configured threads exceed CPU budget', 0)).toBe('配置线程数超出 CPU 预算');
    expect(formatCapacityReason('configured minimum exceeds static budget', 0)).toBe('配置下限超出静态资源预算');
    expect(formatCapacityReason('x'.repeat(80), 0)).toBe(`资源受限：${'x'.repeat(61)}…`);
  });

  it('resolves monitor status badges accurately for degraded, cooling, quarantined, and capacity states', () => {
    expect(resolveMonitorWorkerStatusBadges({ status: 'ONLINE', health_status: 'HEALTHY' }, NOW_MS)).toEqual([
      { label: '在线', tone: 'flesh' },
    ]);
    expect(
      resolveMonitorWorkerStatusBadges({ status: 'ONLINE', health_status: 'DEGRADED', degraded_reason: 'CHRONIC_ENV_FAULTS' }, NOW_MS),
    ).toEqual([
      { label: '在线', tone: 'muted' },
      { label: '环境降级', tone: 'pit' },
    ]);
    expect(resolveMonitorWorkerStatusBadges({ status: 'ONLINE', health_status: 'COOLDOWN' }, NOW_MS)).toEqual([
      { label: '在线', tone: 'muted' },
      { label: '冷静中', tone: 'pit' },
    ]);
    expect(resolveMonitorWorkerStatusBadges({ status: 'ONLINE', probe_pending: true }, NOW_MS)).toEqual([
      { label: '在线', tone: 'muted' },
      { label: '自检中', tone: 'muted' },
    ]);
    expect(resolveMonitorWorkerStatusBadges({ status: 'ONLINE', capacity_reason: 'draining' }, NOW_MS)).toEqual([
      { label: '在线', tone: 'muted' },
      { label: '排空中', tone: 'muted' },
    ]);
    expect(
      resolveMonitorWorkerStatusBadges({ status: 'ONLINE', capacity_reason: 'capacity_expired', active_jobs: 1 }, NOW_MS),
    ).toEqual([
      { label: '在线', tone: 'flesh' },
      { label: '编译中（容量待续报）', tone: 'skin' },
    ]);
    expect(
      resolveMonitorWorkerStatusBadges({ status: 'ONLINE', capacity_reason: 'capacity_expired', active_jobs: 0 }, NOW_MS),
    ).toEqual([
      { label: '在线', tone: 'muted' },
      { label: '容量租期过期', tone: 'muted' },
    ]);
    expect(
      resolveMonitorWorkerStatusBadges(
        { status: 'ONLINE', capacity_reason: 'local resource reservation unavailable: DynamicMemory' },
        NOW_MS,
      ),
    ).toEqual([
      { label: '在线', tone: 'muted' },
      { label: '资源受限', tone: 'pit' },
    ]);
    expect(resolveMonitorWorkerStatusBadges({ status: 'OFFLINE' }, NOW_MS)).toEqual([{ label: '离线', tone: 'muted' }]);
    expect(resolveMonitorWorkerStatusBadges({ status: 'STALE' }, NOW_MS)).toEqual([{ label: '失联', tone: 'pit' }]);
    expect(resolveMonitorWorkerStatusBadges({ status: 'ONLINE', quarantined: true }, NOW_MS)).toEqual([
      { label: '已熔断隔离', tone: 'pit' },
    ]);
  });
});

describe('mergeWorkers real-time PoolWorker preservation', () => {
  it('retains real-time health, capacity, degradation, selfcheck, and slot fields from /api/verifiers when overview omits them', () => {
    const selfcheck = {
      at: NOW_SEC - 60,
      checks: { l1: { ok: true, execution_class: 'standard', duration_ms: 420 } },
    };
    const merged = mergeWorkers(
      [
        {
          worker_id: 'w-degraded',
          status: 'ONLINE',
          backend: 'lean',
          active_jobs: 0,
          max_concurrency: 4,
          available_slots: 0,
          available_trusted_slots: 0,
          available_draft_slots: 0,
          jobs_completed: 10,
          jobs_failed: 4,
          ready: false,
          trusted: true,
          trusted_dispatch: false,
          health_status: 'DEGRADED',
          degraded_reason: 'CHRONIC_ENV_FAULTS',
          probe_pending: false,
          last_selfcheck: selfcheck,
          capacity_reason: 'ready',
        },
        {
          worker_id: 'w-probing-pool-only',
          status: 'ONLINE',
          backend: 'lean',
          active_jobs: 0,
          max_concurrency: 2,
          jobs_completed: 0,
          jobs_failed: 0,
          ready: false,
          trusted: true,
          trusted_dispatch: false,
          health_status: 'PROBING',
          probe_pending: true,
        },
        {
          worker_id: 'w-cooldown-pool',
          status: 'ONLINE',
          backend: 'lean',
          active_jobs: 0,
          max_concurrency: 2,
          jobs_completed: 5,
          jobs_failed: 2,
          ready: false,
          trusted: true,
          trusted_dispatch: false,
          health_status: 'COOLDOWN',
          cooldown_until: NOW_SEC + 600,
          cooldown_reason: 'ENV_FAULT',
        },
        {
          worker_id: 'w-compiling-expired',
          status: 'ONLINE',
          backend: 'lean',
          active_jobs: 2,
          max_concurrency: 4,
          available_slots: 0,
          jobs_completed: 30,
          jobs_failed: 0,
          ready: false,
          trusted: true,
          trusted_dispatch: false,
          health_status: 'HEALTHY',
          capacity_reason: 'capacity_expired',
          capacity_expires_at: NOW_SEC - 15,
        },
      ],
      [
        {
          worker_id: 'w-degraded',
          status: 'ONLINE',
          trusted: true,
          trusted_dispatch: true,
          health_status: 'HEALTHY',
        },
        {
          worker_id: 'w-cooldown-pool',
          status: 'ONLINE',
          trusted: true,
        },
        {
          worker_id: 'w-compiling-expired',
          status: 'ONLINE',
          trusted: true,
          trusted_dispatch: true,
          health_status: 'HEALTHY',
        },
      ],
    );

    const byId = new Map(merged.map((w) => [w.worker_id, w]));

    expect(byId.get('w-degraded')).toMatchObject({
      health_status: 'DEGRADED',
      degraded_reason: 'CHRONIC_ENV_FAULTS',
      trusted_dispatch: false,
      ready: false,
      available_slots: 0,
      last_selfcheck: selfcheck,
      capacity_reason: 'ready',
    });

    expect(byId.get('w-probing-pool-only')).toMatchObject({
      health_status: 'PROBING',
      probe_pending: true,
      trusted_dispatch: false,
    });

    expect(byId.get('w-cooldown-pool')).toMatchObject({
      health_status: 'COOLDOWN',
      cooldown_until: NOW_SEC + 600,
      cooldown_reason: 'ENV_FAULT',
      trusted_dispatch: false,
    });

    expect(byId.get('w-compiling-expired')).toMatchObject({
      health_status: 'HEALTHY',
      trusted_dispatch: false,
      active_jobs: 2,
      ready: false,
      available_slots: 0,
      capacity_reason: 'capacity_expired',
      capacity_expires_at: NOW_SEC - 15,
    });
  });

  it('keeps overview quarantine, cooldown, and dispatch-pause priority over stale pool rows', () => {
    const merged = mergeWorkers(
      [
        {
          worker_id: 'w-overview-pause',
          status: 'ONLINE',
          backend: 'lean',
          active_jobs: 0,
          max_concurrency: 2,
          jobs_completed: 3,
          jobs_failed: 0,
          trusted: true,
          trusted_dispatch: true,
          health_status: 'HEALTHY',
        },
        {
          worker_id: 'w-overview-cooldown',
          status: 'ONLINE',
          backend: 'lean',
          active_jobs: 0,
          max_concurrency: 2,
          jobs_completed: 3,
          jobs_failed: 0,
          trusted: true,
          trusted_dispatch: true,
          health_status: 'HEALTHY',
        },
      ],
      [
        {
          worker_id: 'w-overview-pause',
          status: 'ONLINE',
          trusted: true,
          trusted_dispatch: false,
          probe_pending: false,
          health_status: 'HEALTHY',
        },
        {
          worker_id: 'w-overview-cooldown',
          status: 'ONLINE',
          trusted: true,
          trusted_dispatch: false,
          health_status: 'COOLDOWN',
          cooldown_until: NOW_SEC + 900,
          cooldown_reason: 'MANUAL',
        },
      ],
    );

    const byId = new Map(merged.map((w) => [w.worker_id, w]));
    expect(byId.get('w-overview-pause')).toMatchObject({
      trusted_dispatch: false,
      probe_pending: false,
      health_status: 'HEALTHY',
    });
    expect(byId.get('w-overview-cooldown')).toMatchObject({
      trusted_dispatch: false,
      health_status: 'COOLDOWN',
      cooldown_until: NOW_SEC + 900,
      cooldown_reason: 'MANUAL',
    });
  });
});
