/* Shared formatting and domain helpers for the Admin console. */

import { ApiError } from '@/api/client';
import type { WorkerHardware, WorkerSelfcheck } from '@/api/types';
import { formatMillis } from '@/core/format';

const DASH = '—';

/** Preserve reported zeroes, but never round invalid or unsafe counters. */
export function reportedCount(value: number | null | undefined): number | undefined {
  return value != null && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

export function jobCount(value: number | undefined, emptyPool: boolean): number | undefined {
  // Without any samples the legacy endpoint fills counters with zero.
  return emptyPool && value === 0 ? undefined : reportedCount(value);
}

export const RELOAD_LABELS: Record<string, string> = {
  applied: '已载入',
  pending: '等待当前请求结束',
  rejected: '载入失败，继续使用原配置',
  unsupported: '需重启生效',
};

/** Returns true when a Host endpoint answers 404 (disabled capability group or unsupported route). */
export function isCapabilityUnavailableError(err: unknown): boolean {
  return err instanceof ApiError && err.status === 404;
}

export const GATEWAY_STATES: Record<string, string> = {
  claiming: '正在认领',
  claimed: '已认领',
  submitting: '正在提交',
  submitted: '主站已收件',
  checking: '主站核验中',
  kernel_verified: '内核已核验',
  accepted: '主站已通过',
  rejected: '主站已拒绝',
  expired: '租约已过期',
  released: '租约已归还',
  error: '主站核验出错',
  blocked: '等待网关处理',
};

export const PLANNER_DEFAULT_KEY = 'planner_hourly_task_limit_default';
export { MAX_PLANNER_QUOTA, validPlannerQuota } from '@/core/feedback';

export const SETTING_LABELS: Record<string, { label: string; help: string; effect: string }> = {
  [PLANNER_DEFAULT_KEY]: {
    label: 'Planner 默认每小时建题上限',
    help: '按最近一小时统计，0 表示暂停建题。已单独设置配额的成员和管理员不受此项限制。',
    effect: '修改后立即生效。在 GitHub 团队中恢复成员的全局默认配额，即可让该成员使用此上限。',
  },
  planner_can_create_tasks: {
    label: '允许 Planner 创建任务',
    help: '关闭后仅管理员可创建新证明任务（带乐观版本校验）。',
    effect:
      '开启时，具备 planner 角色的成员可在工作台与 API 创建新任务；关闭后，仅 admin 与 Host 凭据可建题，已有任务的分解、派发与正在进行的证明不受影响。可随时「恢复启动值」回退到服务启动配置。',
  },
  max_concurrency: {
    label: '验证并发上限',
    help: '同时进行的 Lean 编译作业上限。',
    effect:
      '调高会增加同时运行的 Lean 编译进程与内存占用；调低会限制后续新派发作业的并发度，已在运行的验证作业会继续完成。',
  },
  backend: {
    label: '验证后端',
    help: '当前启用的验证执行后端。',
    effect: '决定新验证作业路由到的验证后端实现；变更前请确认目标验证节点已上线并通过自检。',
  },
  l1_sandbox: {
    label: 'L1 沙箱模式',
    help: '验证隔离沙箱策略。',
    effect: '控制正式 L1 验证作业的隔离级别与资源限制，仅对后续新派发作业生效。',
  },
  exploration_enabled: {
    label: '开放协同探索',
    help: '允许 S/A 档模型领取协同探索工单。',
    effect: '开启后，符合档位要求的智能体可领取探索类工单；关闭后不再派发新的探索工单，已领租约不受影响。',
  },
};

export const VERIFIER_ROLES = new Set(['verifier', 'trusted_verifier', 'draft_verifier']);

export function hasVerifierRole(roles: readonly string[] | null | undefined): boolean {
  return Array.isArray(roles) && roles.some((role) => VERIFIER_ROLES.has(role));
}

/** Unix seconds → local "YYYY-MM-DD HH:MM" or "—". */
export function formatTimestamp(unixSeconds: number | null | undefined): string {
  if (typeof unixSeconds !== 'number' || !Number.isFinite(unixSeconds) || unixSeconds <= 0) return DASH;
  const date = new Date(unixSeconds * 1000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** Parse `<input type="datetime-local">` value into Unix seconds, or null. */
export function fromDateTimeLocal(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const ms = Date.parse(trimmed);
  if (!Number.isFinite(ms)) return null;
  return Math.floor(ms / 1000);
}

/** Parse GitHub binding roles that may arrive as a JSON-encoded string or array. */
export function parseRoles(raw: string | string[] | null | undefined): string[] {
  if (Array.isArray(raw)) return raw.map(String).filter(Boolean);
  if (typeof raw !== 'string' || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map(String).filter(Boolean) : [];
  } catch {
    return raw
      .split(/[,\s+]+/)
      .map((item) => item.trim())
      .filter(Boolean);
  }
}

export function formatBytesGiB(bytes: number | null | undefined): string | null {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return null;
  const gib = bytes / 1024 ** 3;
  return gib >= 10 ? `${Math.round(gib)} GiB` : `${Number(gib.toFixed(1))} GiB`;
}

/** Concise hardware summary respecting HW-5: null values mean unknown/unlimited and never render as 0. */
export function formatHardwareSummary(hardware: WorkerHardware | null | undefined): string {
  if (!hardware) return DASH;
  const parts: string[] = [];
  const cores = hardware.cpu?.logical_cores;
  if (typeof cores === 'number' && Number.isFinite(cores)) {
    parts.push(`${cores}C`);
  }
  const memTotal = formatBytesGiB(hardware.memory?.total_bytes);
  if (memTotal) parts.push(memTotal);
  const cgroupMem = formatBytesGiB(hardware.container?.memory_max_bytes);
  if (cgroupMem) parts.push(`限额 ${cgroupMem}`);
  const os = hardware.system?.os?.trim();
  if (os && parts.length === 0) parts.push(os);
  return parts.join(' · ') || '已上报';
}

export function workerSelfcheckSummary(probe: WorkerSelfcheck | null | undefined, probePending?: boolean | null): string {
  const summary: string[] = [];
  if (typeof probe?.at === 'number' && Number.isFinite(probe.at) && probe.at > 0) {
    summary.push(formatTimestamp(probe.at));
  }
  const checks = probe?.checks;
  if (checks && typeof checks === 'object' && !Array.isArray(checks)) {
    for (const [kind, check] of Object.entries(checks)) {
      if (!check || typeof check !== 'object' || Array.isArray(check)) continue;
      const fields = [
        kind.trim(),
        check.ok === true ? '通过' : typeof check.execution_class === 'string' ? check.execution_class.trim() : '',
        typeof check.duration_ms === 'number' && Number.isFinite(check.duration_ms) ? formatMillis(check.duration_ms) : '',
        typeof check.lean_version === 'string' ? check.lean_version.trim() : '',
      ].filter(Boolean);
      if (fields.length) summary.push(fields.join(' · '));
    }
  }
  if (probePending) summary.push('等待上报');
  return summary.join(' / ') || DASH;
}

export function generateRequestKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `req-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function formatSettingValue(value: unknown, choices?: Record<string, string> | null): string {
  if (value === null || value === undefined) return DASH;
  if (typeof value === 'boolean') return value ? '开启' : '关闭';
  if (choices && typeof value === 'string' && choices[value]) return choices[value];
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}
