/* Pure verifier worker status, dispatch eligibility and reason helpers.
 *
 * Shared by the Admin Verifiers tab and the Monitor Verifier Health table so
 * both views classify DEGRADED, COOLDOWN, PROBING, draining, capacity_expired,
 * and resource-constrained states consistently without misleading green badges.
 */

export type VerifierBadgeTone = 'flesh' | 'skin' | 'pit' | 'muted';

export interface VerifierStatusBadge {
  label: string;
  tone: VerifierBadgeTone;
  title?: string;
}

export interface VerifierStatusInput {
  status?: string | null;
  quarantined?: boolean | null;
  trusted?: boolean | null;
  trusted_dispatch?: boolean | null;
  health_status?: string | null;
  probe_pending?: boolean | null;
  cooldown_until?: number | null;
  cooldown_reason?: string | null;
  degraded_reason?: string | null;
  capacity_reason?: string | null;
  active_jobs?: number | null;
}

const DEGRADED_REASON_LABELS: Record<string, string> = {
  CHRONIC_ENV_FAULTS: '持续环境故障',
};

const RESOURCE_RESERVATION_LABELS: Record<string, string> = {
  dynamicmemory: '本地可用内存不足（DynamicMemory）',
  staticmemory: '静态内存预算不足（StaticMemory）',
  cpu: '本地 CPU 预算不足（CPU）',
  disk: '本地磁盘空间不足（Disk）',
};

function normalizeUpper(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed.toUpperCase() : null;
}

export function normalizeCapacityReason(reason: string | null | undefined): string | null {
  const trimmed = reason?.trim();
  // PMEV uses "ok" for a healthy report, older Hosts use "ready".
  if (trimmed?.toLowerCase() === 'ok') return 'ready';
  return trimmed ? trimmed : null;
}

function activeJobCount(activeJobs: number | null | undefined): number {
  return typeof activeJobs === 'number' && Number.isFinite(activeJobs) && activeJobs > 0 ? activeJobs : 0;
}

export function isWorkerQuarantined(worker: VerifierStatusInput): boolean {
  return Boolean(
    worker.quarantined ||
      normalizeUpper(worker.status) === 'QUARANTINED' ||
      normalizeUpper(worker.health_status) === 'QUARANTINED',
  );
}

export function isWorkerOnline(worker: VerifierStatusInput): boolean {
  if (isWorkerQuarantined(worker)) return false;
  const upper = normalizeUpper(worker.status);
  return upper === 'ONLINE' || upper === 'PROBING';
}

export function isWorkerOffline(worker: VerifierStatusInput): boolean {
  if (isWorkerQuarantined(worker)) return false;
  const upper = normalizeUpper(worker.status);
  if (!upper) return false;
  return upper !== 'ONLINE' && upper !== 'PROBING';
}

export function isWorkerCooling(worker: VerifierStatusInput, nowMs: number = Date.now()): boolean {
  if (isWorkerQuarantined(worker)) return false;
  if (normalizeUpper(worker.health_status) === 'COOLDOWN' && worker.cooldown_reason !== 'PRINCIPAL') return true;
  if (typeof worker.cooldown_until === 'number' && Number.isFinite(worker.cooldown_until) && worker.cooldown_until * 1000 > nowMs) {
    return true;
  }
  return false;
}

export function isWorkerDegraded(worker: VerifierStatusInput): boolean {
  if (isWorkerQuarantined(worker)) return false;
  return normalizeUpper(worker.health_status) === 'DEGRADED' || Boolean(worker.degraded_reason?.trim());
}

export function isWorkerProbing(worker: VerifierStatusInput): boolean {
  if (isWorkerQuarantined(worker) || isWorkerOffline(worker)) return false;
  const rawStatus = normalizeUpper(worker.status);
  const rawHealth = normalizeUpper(worker.health_status);
  return (
    Boolean(worker.probe_pending) ||
    rawStatus === 'PROBING' ||
    rawHealth === 'PROBING' ||
    rawHealth === 'STARTING'
  );
}

export function formatWorkerStatusLabel(status: string | null | undefined, style: 'admin' | 'monitor' = 'admin'): string {
  const upper = normalizeUpper(status);
  if (!upper) return '—';
  if (upper === 'ONLINE') return '在线';
  if (upper === 'PROBING') return '自检中';
  if (upper === 'OFFLINE') return '离线';
  if (upper === 'STALE') return style === 'monitor' ? '失联' : '陈旧';
  if (upper === 'QUARANTINED') return '已熔断隔离';
  return status?.trim() || upper;
}

export function formatDegradedReason(reason: string | null | undefined): string | null {
  const trimmed = reason?.trim();
  if (!trimmed) return null;
  const known = DEGRADED_REASON_LABELS[trimmed.toUpperCase()];
  if (known) return known;
  return `降级原因：${trimmed}`;
}

// PMEV reports both worker admission decisions and restrictions applied by the
// center. A formal limit can leave draft capacity available on the same worker.
const PMEV_CAPACITY_BADGES = new Map<string, VerifierStatusBadge>([
  ['paused', { label: '暂停接单', tone: 'muted' }],
  ['trust_root', { label: '信任文件待更新', tone: 'pit' }],
  // A successful heartbeat can carry the failure state of the previous attempt.
  ['heartbeat_failed', { label: '此前心跳上报失败', tone: 'pit' }],
  ['no_capability', { label: '验证能力未就绪', tone: 'pit' }],
  ['host_busy', { label: '主机忙碌', tone: 'muted' }],
  ['slots_busy', { label: '槽位已满或任务独占', tone: 'muted' }],
  ['insufficient_memory', { label: '可用内存不足或未知', tone: 'pit' }],
  ['heartbeat_expired', { label: '容量心跳已过期', tone: 'muted' }],
  ['formal_limited', { label: '正式接单受限', tone: 'muted' }],
  ['no_effective_kind', { label: '无匹配的任务类型', tone: 'muted' }],
]);

export function formatCapacityReason(reason: string | null | undefined, activeJobs?: number | null): string | null {
  const trimmed = normalizeCapacityReason(reason);
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();
  const pmev = PMEV_CAPACITY_BADGES.get(lower);
  if (pmev) return pmev.label;
  if (lower === 'ready') return null;
  if (lower === 'draining') return '节点排空中';
  if (lower === 'capacity_expired') {
    return activeJobCount(activeJobs) > 0
      ? '正在编译，容量租期已过期等待续报'
      : '容量租期已过期，等待节点续报';
  }
  const reservationPrefix = 'local resource reservation unavailable';
  if (lower.startsWith(reservationPrefix)) {
    const colonIndex = trimmed.indexOf(':');
    const detail = colonIndex >= 0 ? trimmed.slice(colonIndex + 1).trim() : '';
    if (detail) {
      const mapped = RESOURCE_RESERVATION_LABELS[detail.toLowerCase()];
      if (mapped) return mapped;
      return `本地资源预留不足（${detail}）`;
    }
    return '本地资源预留不足';
  }
  if (lower.includes('configured threads exceed cpu budget')) {
    return '配置线程数超出 CPU 预算';
  }
  if (lower.includes('configured minimum exceeds static budget')) {
    return '配置下限超出静态资源预算';
  }
  const compact = trimmed.length > 64 ? `${trimmed.slice(0, 61)}…` : trimmed;
  return `资源受限：${compact}`;
}

/**
 * Resolves the trusted L1 dispatch badge for a trusted, non-quarantined worker.
 * Returns null when the worker is quarantined, untrusted, or lacks `trusted_dispatch`.
 */
export function resolveTrustedDispatchBadge(
  worker: VerifierStatusInput,
  nowMs: number = Date.now(),
): VerifierStatusBadge | null {
  if (isWorkerQuarantined(worker) || !worker.trusted || worker.trusted_dispatch == null) {
    return null;
  }
  const reason = normalizeCapacityReason(worker.capacity_reason);
  const lowerReason = reason?.toLowerCase() ?? '';
  const pmev = PMEV_CAPACITY_BADGES.get(lowerReason);
  // A positive overview flag may predate a restriction in the pool response.
  if (worker.trusted_dispatch === true && !pmev) {
    return { label: '可接正式 L1', tone: 'flesh' };
  }
  if (isWorkerOffline(worker)) {
    return { label: '离线未接单', tone: 'muted' };
  }
  if (isWorkerProbing(worker)) {
    return { label: '等待自检', tone: 'muted' };
  }
  if (isWorkerDegraded(worker)) {
    return {
      label: '环境降级暂停',
      tone: 'pit',
      title: formatDegradedReason(worker.degraded_reason) ?? undefined,
    };
  }
  if (isWorkerCooling(worker, nowMs)) {
    return { label: '冷静期暂停', tone: 'pit' };
  }
  if (pmev) return { ...pmev };
  if (lowerReason === 'draining') {
    return { label: '排空停止接单', tone: 'muted' };
  }
  if (lowerReason === 'capacity_expired') {
    if (activeJobCount(worker.active_jobs) > 0) {
      return {
        label: '编译中（容量待续报）',
        tone: 'skin',
        title: '正在编译，容量租期已过期等待续报',
      };
    }
    return {
      label: '容量租期过期',
      tone: 'muted',
      title: '容量租期已过期，等待节点续报',
    };
  }
  if (reason && lowerReason !== 'ready') {
    return {
      label: '资源受限暂停',
      tone: 'pit',
      title: reason,
    };
  }
  return { label: '暂停正式接单', tone: 'muted' };
}

/**
 * Resolves the localized health badge and tone for the Admin Verifiers health column.
 * Never returns green (`flesh`) for DEGRADED, COOLDOWN, PROBING, OFFLINE, or unknown health states.
 */
export function resolveWorkerHealthBadge(
  worker: VerifierStatusInput,
  nowMs: number = Date.now(),
): VerifierStatusBadge {
  if (isWorkerQuarantined(worker)) {
    return { label: '已熔断隔离', tone: 'pit' };
  }
  const rawStatus = normalizeUpper(worker.status);
  const rawHealth = normalizeUpper(worker.health_status);
  if (isWorkerOffline(worker)) {
    if (rawStatus === 'OFFLINE' || rawHealth === 'OFFLINE') return { label: '离线', tone: 'muted' };
    if (rawStatus === 'STALE' || rawHealth === 'STALE') return { label: '陈旧', tone: 'muted' };
    return { label: formatWorkerStatusLabel(worker.status, 'admin'), tone: 'muted' };
  }
  if (rawHealth === 'DEGRADED') {
    return { label: '环境降级', tone: 'pit' };
  }
  if (isWorkerCooling(worker, nowMs)) {
    return { label: '冷静中', tone: 'pit' };
  }
  if (isWorkerDegraded(worker)) {
    return { label: '环境降级', tone: 'pit' };
  }
  if (isWorkerProbing(worker)) {
    return { label: '自检中', tone: 'muted' };
  }
  if (rawHealth === 'OFFLINE') {
    return { label: '离线', tone: 'muted' };
  }
  if (rawHealth === 'STALE') {
    return { label: '陈旧', tone: 'muted' };
  }
  if (rawHealth === 'COOLDOWN') {
    return { label: '冷静中', tone: 'muted' };
  }
  if (!rawHealth || rawHealth === 'HEALTHY') {
    return { label: '正常', tone: 'flesh' };
  }
  return { label: worker.health_status!.trim(), tone: 'muted' };
}

/**
 * Resolves status badges for the Monitor Verifier Health table (single status column).
 */
export function resolveMonitorWorkerStatusBadges(
  worker: VerifierStatusInput,
  nowMs: number = Date.now(),
): VerifierStatusBadge[] {
  if (isWorkerQuarantined(worker)) {
    return [{ label: '已熔断隔离', tone: 'pit' }];
  }
  const rawStatus = normalizeUpper(worker.status);
  if (!isWorkerOnline(worker)) {
    return [
      {
        label: formatWorkerStatusLabel(worker.status, 'monitor'),
        tone: rawStatus === 'STALE' ? 'pit' : 'muted',
      },
    ];
  }
  if (isWorkerDegraded(worker)) {
    return [
      { label: '在线', tone: 'muted' },
      { label: '环境降级', tone: 'pit' },
    ];
  }
  if (isWorkerCooling(worker, nowMs)) {
    return [
      { label: '在线', tone: 'muted' },
      { label: '冷静中', tone: 'pit' },
    ];
  }
  if (isWorkerProbing(worker)) {
    return [
      { label: '在线', tone: 'muted' },
      { label: '自检中', tone: 'muted' },
    ];
  }
  const reason = normalizeCapacityReason(worker.capacity_reason);
  const lowerReason = reason?.toLowerCase() ?? '';
  const pmev = PMEV_CAPACITY_BADGES.get(lowerReason);
  if (pmev) return [{ label: '在线', tone: 'muted' }, { ...pmev }];
  if (lowerReason === 'draining') {
    return [
      { label: '在线', tone: 'muted' },
      { label: '排空中', tone: 'muted' },
    ];
  }
  if (lowerReason === 'capacity_expired') {
    if (activeJobCount(worker.active_jobs) > 0) {
      return [
        { label: '在线', tone: 'flesh' },
        { label: '编译中（容量待续报）', tone: 'skin' },
      ];
    }
    return [
      { label: '在线', tone: 'muted' },
      { label: '容量租期过期', tone: 'muted' },
    ];
  }
  if (reason && lowerReason !== 'ready') {
    return [
      { label: '在线', tone: 'muted' },
      { label: '资源受限', tone: 'pit' },
    ];
  }
  return [{ label: '在线', tone: 'flesh' }];
}
