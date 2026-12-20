/* Shared formatting and domain helpers for the Admin console. */

import { ApiError } from '@/api/client';
import type { WorkerHardware, WorkerSelfcheck } from '@/api/types';
import { formatMillis } from '@/core/format';

const DASH = '—';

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

export const HEALTH_EVENT_LABELS: Record<string, string> = {
  WORKER_MANUAL_COOLDOWN: '手动冷静',
  WORKER_AUTO_COOLDOWN: '自动冷静',
  WORKER_COOLDOWN_CLEARED: '解除冷静',
  WORKER_SELFCHECK_FAILED: '自检失败',
  WORKER_SELFCHECK_PASSED: '自检通过',
  WORKER_PROBE_TIMEOUT: '探针超时',
};

export const SETTING_LABELS: Record<string, { label: string; help: string }> = {
  planner_can_create_tasks: {
    label: '允许 Planner 创建任务',
    help: '关闭后仅管理员可创建新证明任务（带乐观版本校验）。',
  },
  max_concurrency: {
    label: '验证并发上限',
    help: '同时进行的 Lean 编译作业上限。',
  },
  backend: {
    label: '验证后端',
    help: '当前启用的验证执行后端。',
  },
  l1_sandbox: {
    label: 'L1 沙箱模式',
    help: '验证隔离沙箱策略。',
  },
  exploration_enabled: {
    label: '开放协同探索',
    help: '允许 S/A 档模型领取协同探索工单。',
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

export function isGoldbachGapId(taskId: string): boolean {
  if (!taskId.startsWith('L-')) return false;
  const rest = taskId.slice(2);
  return rest.length > 0 && rest.split('-').every((segment) => /^[a-z0-9]+$/.test(segment));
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
