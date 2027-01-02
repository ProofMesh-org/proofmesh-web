import { ApiError } from '@/api/client';
import { paths } from '@/api/endpoints';
import type { LiveSnapshot } from '@/api/live';
import type { BootstrapResponse } from '@/api/types';
import { readTaskScope } from '@/core/taskCatalogue';

export const STATUS_FILTERS = [
  { id: 'ALL', label: '全部' },
  { id: 'ACTIVE', label: '进行中' },
  { id: 'PREFLIGHT_PASSED', label: '预检通过' },
  { id: 'PREFLIGHT_FAILED', label: '预检失败' },
  { id: 'MERGED', label: '已合并' },
  { id: 'MERGE_FAILED', label: '合并失败' },
  { id: 'ARCHIVED', label: '已归档' },
  { id: 'OTHER', label: '其他状态' },
] as const;

export type StatusFilter = (typeof STATUS_FILTERS)[number]['id'];
export type TaskSnapshot = LiveSnapshot & {
  tasks_page?: { page: number; limit: number; total: number; status_counts: Record<string, number> };
};

export function statusBucket(raw?: string): StatusFilter {
  return STATUS_FILTERS.find(({ id }) => id !== 'ALL' && id === raw)?.id ?? 'OTHER';
}

export function taskStatus(params: URLSearchParams, includeOther: boolean): StatusFilter {
  const value = params.get('status');
  return STATUS_FILTERS.find(({ id }) => id === value && (id !== 'OTHER' || includeOther))?.id ?? 'ALL';
}

export function supportsOtherStatus(bootstrap: BootstrapResponse) {
  return 'live_task_other_status' in bootstrap && bootstrap.live_task_other_status === true;
}

export function canPageTasks(bootstrap: BootstrapResponse, connected: boolean) {
  return !connected && 'live_task_pages' in bootstrap && bootstrap.live_task_pages === true;
}

export function taskPageRequest(params: URLSearchParams, includeOther: boolean) {
  const raw = Number(params.get('task_page'));
  const page = Number.isSafeInteger(raw) && raw > 0 && raw <= 2_147_483_647 ? raw : 1;
  const limit = 50;
  const status = taskStatus(params, includeOther);
  const query = new URLSearchParams({ view: 'task_page', page: String(page), limit: String(limit) });
  if (status !== 'ALL') query.set('status', status);
  for (const [key, value] of Object.entries(readTaskScope(params))) {
    if (value !== undefined) query.set(key, String(value));
  }
  const path = `${paths.clusterLive(true)}&${query}`;
  return { path, page, limit, status };
}

class LegacyTaskSnapshot extends Error {}

export function needsTaskCapabilityCheck(error: Error | null, status: StatusFilter) {
  // A Host that supports pages but predates OTHER rejects just this filter.
  return error instanceof LegacyTaskSnapshot || (status === 'OTHER' &&
    error instanceof ApiError && error.status === 400 && error.message === 'invalid_live_task_page');
}

// Only a recognizable legacy response warrants a bootstrap recheck.
export function checkedTaskPage(snapshot: TaskSnapshot, request: ReturnType<typeof taskPageRequest>) {
  const info = snapshot?.tasks_page;
  const { page, limit, status } = request;
  if (Array.isArray(snapshot?.tasks_summary) && !('tasks_page' in snapshot) &&
      Number.isSafeInteger(snapshot.outcomes?.tasks_total)) {
    throw new LegacyTaskSnapshot('Host 未返回分页信息，请刷新或手动加载全部任务。');
  }
  if (!info || info.page !== page || info.limit !== limit ||
      !Number.isSafeInteger(info.total) || info.total < 0 ||
      !info.status_counts || !Number.isSafeInteger(info.status_counts.ALL) ||
      info.status_counts.ALL < info.total || (info.status_counts[status] ?? 0) !== info.total ||
      !Object.values(info.status_counts).every(count => Number.isSafeInteger(count) && count >= 0) ||
      !Array.isArray(snapshot.tasks_summary) || snapshot.tasks_summary_filtered !== true ||
      snapshot.tasks_summary.length !== Math.max(0, Math.min(limit, info.total - (page - 1) * limit)) ||
      snapshot.tasks_summary.some(row => !row?.task_id || typeof row.status !== 'string' ||
        (status !== 'ALL' && statusBucket(row.status) !== status))) {
    throw new Error('任务分页数据不一致，请刷新后重试。');
  }
  return snapshot;
}
