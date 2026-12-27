/* Shared live-alert vocabulary.
 *
 * The Host deliberately sends codes, not operator-facing copy: several raw
 * messages contain worker/member identifiers. Both the public monitor and the
 * admin overview resolve the code through this one dictionary, and every
 * severity gets a readable label rather than a colour-only dot.
 */

import type { LiveAlert } from '@/api/live';
import { formatInteger } from '@/core/format';

export const ALERT_LABELS: Record<string, string> = {
  VERIFIER_QUORUM_CONFLICT: '部分正式检查的副本结果不一致，待复核',
  MODULE_BUILD_PENDING: '验证作业正在等待依赖模块构建',
  WORKER_OUTDATED: '部分验证节点有可用升级',
  PENDING_REPLAN_PROPOSALS: '有重拆提案待审批',
  VERIFIER_CAPACITY: '验证集群空闲槽位偏低',
  VERIFIER_CAPACITY_EXHAUSTED: '部分验证档位暂无空闲槽位',
  VERIFIER_BACKLOG: '验证作业积压，需要更多 Verifier',
  EXPIRING_LEASES: '部分节点租约即将到期',
};

export type AlertSeverity = 'critical' | 'warning' | 'info';

export const ALERT_SEVERITY_LABEL: Record<AlertSeverity, string> = {
  critical: '严重',
  warning: '警告',
  info: '提示',
};

const ALERT_SEVERITY_ORDER: Record<AlertSeverity, number> = {
  critical: 0,
  warning: 1,
  info: 2,
};

export function alertSeverity(alert: LiveAlert): AlertSeverity {
  const raw = (alert.severity ?? '').toLowerCase();
  if (raw === 'bad' || raw === 'critical' || raw === 'error') return 'critical';
  if (raw === 'warn' || raw === 'warning') return 'warning';
  return 'info';
}

export function alertLabel(alert: LiveAlert, needsReplan?: number): string {
  const code = alert.code ?? '';
  if (code === 'NEEDS_REPLAN') {
    return typeof needsReplan === 'number'
      ? `${formatInteger(needsReplan)} 个节点等待 Planner 重规划`
      : '有节点等待 Planner 重规划';
  }
  if (ALERT_LABELS[code]) return ALERT_LABELS[code];
  return /^[A-Z0-9_]+$/.test(code) ? '集群状态发生变化，需要关注' : '集群提醒';
}

/** The next sensible place to inspect. Codes stay in the UI only as details. */
export function alertAction(alert: LiveAlert): { label: string; to: string } {
  switch (alert.code) {
    case 'NEEDS_REPLAN':
      return { label: '查看任务工作台', to: '/workbench' };
    case 'VERIFIER_CAPACITY':
    case 'VERIFIER_CAPACITY_EXHAUSTED':
    case 'VERIFIER_BACKLOG':
    case 'WORKER_OUTDATED':
    case 'VERIFIER_QUORUM_CONFLICT':
    case 'MODULE_BUILD_PENDING':
      return { label: '查看验证容量', to: '/monitor?tab=models' };
    case 'PENDING_REPLAN_PROPOSALS':
      return { label: '查看待审提案', to: '/workbench' };
    case 'EXPIRING_LEASES':
      return { label: '查看任务进度', to: '/monitor?tab=tasks' };
    default:
      return { label: '查看任务进度', to: '/monitor?tab=tasks' };
  }
}

export function sortAlerts<T extends LiveAlert>(alerts: T[]): T[] {
  return alerts
    .map((alert, index) => ({ alert, index, severity: alertSeverity(alert) }))
    .sort((a, b) => ALERT_SEVERITY_ORDER[a.severity] - ALERT_SEVERITY_ORDER[b.severity] || a.index - b.index)
    .map(({ alert }) => alert);
}
