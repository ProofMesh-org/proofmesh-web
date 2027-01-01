/* Shared types and pure formatting helpers for the Monitor tabs. */

import type { BadgeTone } from '@/components/ui';
import type { LiveOutcomes, LiveTaskRow } from '@/api/live';
import type { Solvability, TaskCatalogueFields, TaskListItem, WorkerHardware } from '@/api/types';

export function hasExactTaskStatusCounts(outcomes?: LiveOutcomes): boolean {
  const groups = outcomes?.task_status_counts;
  if (!groups || typeof groups !== 'object' || Array.isArray(groups)) return false;
  const entries = Object.entries(groups);
  return entries.every(([status, count]) => status.trim() && Number.isSafeInteger(count) && count >= 0)
    && entries.reduce((sum, [, count]) => sum + count, 0) === outcomes.tasks_total;
}

export type MonitorTab = 'overview' | 'tasks' | 'models' | 'leaderboard';

export const MONITOR_TABS: Array<{ id: MonitorTab; label: string }> = [
  { id: 'overview', label: '集群总览' },
  { id: 'tasks', label: '任务进度' },
  { id: 'models', label: '模型与调度' },
  { id: 'leaderboard', label: '排行榜与动态' },
];

export function parseMonitorTab(raw: string | null | undefined): MonitorTab {
  switch (raw) {
    case 'tasks':
    case 'models':
    case 'leaderboard':
    case 'overview':
      return raw;
    default:
      return 'overview';
  }
}

export const TASK_STATUS: Record<string, { label: string; tone: BadgeTone }> = {
  ACTIVE: { label: '进行中', tone: 'flesh' },
  MERGED: { label: '已合并', tone: 'skin' },
  PREFLIGHT_PASSED: { label: '预检通过', tone: 'skin' },
  PREFLIGHT_FAILED: { label: '预检失败', tone: 'pit' },
  MERGE_FAILED: { label: '合并失败', tone: 'pit' },
  ARCHIVED: { label: '已归档', tone: 'muted' },
};

export function taskStatusInfo(status: string | null | undefined): { label: string; tone: BadgeTone } {
  const key = status || 'UNKNOWN';
  return TASK_STATUS[key] ?? { label: key === 'UNKNOWN' ? '未知状态' : '其他状态', tone: 'muted' };
}

export interface MonitorTaskRow extends TaskCatalogueFields {
  task_id: string;
  module_name?: string;
  status: string;
  priority?: number;
  verified_leaves?: number;
  total_leaves?: number;
  open_nodes?: number;
  leased_nodes?: number;
  needs_replan_nodes?: number;
  paused_count?: number;
  dispatch_enabled?: number | boolean;
  catalogue_paused?: boolean;
  owner_planner?: string | null;
  tags?: string[];
  solvability?: Solvability | null;
  solvability_tags?: string[] | null;
}

export function normalizeLiveTask(row: LiveTaskRow): MonitorTaskRow | null {
  if (!row.task_id) return null;
  return {
    task_id: row.task_id,
    module_name: row.module_name,
    status: row.status || 'UNKNOWN',
    priority: row.priority,
    verified_leaves: row.verified_leaves,
    total_leaves: row.total_leaves,
    open_nodes: row.open_nodes,
    leased_nodes: row.leased_nodes,
    needs_replan_nodes: row.needs_replan_nodes,
    paused_count: row.paused_count,
    dispatch_enabled: row.dispatch_enabled,
    catalogue_paused: row.catalogue_paused,
    owner_planner: row.owner_planner,
    tags: row.tags,
    topic: row.topic,
    parent_task_id: row.parent_task_id,
    is_internal: row.is_internal,
    catalogue_archived: row.catalogue_archived,
    solvability_tags: row.solvability_tags,
  };
}

export function normalizeApiTask(row: TaskListItem): MonitorTaskRow {
  return {
    task_id: row.task_id,
    module_name: row.module_name,
    status: row.status || 'UNKNOWN',
    priority: row.priority,
    verified_leaves: row.verified_leaves,
    total_leaves: row.total_leaves,
    open_nodes: row.open_nodes,
    leased_nodes: row.leased_nodes,
    needs_replan_nodes: row.needs_replan_nodes,
    paused_count: row.paused_count,
    dispatch_enabled: row.dispatch_enabled,
    catalogue_paused: row.catalogue_paused,
    owner_planner: row.owner_planner,
    tags: row.tags,
    topic: row.topic,
    parent_task_id: row.parent_task_id,
    is_internal: row.is_internal,
    catalogue_archived: row.catalogue_archived,
    solvability: row.solvability,
    solvability_tags: row.solvability_tags,
  };
}

export function solvabilityTagTone(tag: string): BadgeTone {
  const lower = tag.toLowerCase();
  if (
    lower.includes('missing') ||
    lower.includes('unavailable') ||
    lower.includes('fail') ||
    lower.includes('not-solvable') ||
    lower.includes('waiting') ||
    tag.includes('缺') ||
    tag.includes('阻') ||
    tag.includes('未')
  ) {
    return 'pit';
  }
  if (lower.includes('ready') || tag.includes('就绪')) {
    return 'flesh';
  }
  return 'muted';
}

export function tierTone(tier: string | null | undefined): BadgeTone {
  switch (tier?.toUpperCase()) {
    case 'S':
      return 'flesh';
    case 'A':
    case 'B':
      return 'skin';
    case 'C':
      return 'muted';
    default:
      return 'pit';
  }
}

export function formatBytes(bytes: number | null | undefined): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return '—';
  const gib = 1024 ** 3;
  const mib = 1024 ** 2;
  if (bytes >= gib) return `${Number((bytes / gib).toFixed(1))} GiB`;
  if (bytes >= mib) return `${Math.round(bytes / mib)} MiB`;
  return `${Math.round(bytes / 1024)} KiB`;
}

/** Summarizes optional worker hardware without ever turning `null` into `0`. */
export function hardwareSummary(hardware: WorkerHardware | null | undefined): string {
  if (!hardware) return '—';
  const parts: string[] = [];
  const cores = hardware.cpu?.logical_cores ?? hardware.cpu?.physical_cores;
  if (typeof cores === 'number' && Number.isFinite(cores)) {
    parts.push(`${cores} 核`);
  }
  const memTotal = hardware.memory?.total_bytes;
  if (typeof memTotal === 'number' && Number.isFinite(memTotal)) {
    parts.push(`${formatBytes(memTotal)} 内存`);
  }
  const containerLimit = hardware.container?.memory_max_bytes;
  if (typeof containerLimit === 'number' && Number.isFinite(containerLimit)) {
    parts.push(`容器限额 ${formatBytes(containerLimit)}`);
  }
  return parts.length ? parts.join(' · ') : '—';
}
