import type { TaskScope } from '@/api/types';
import { readTaskScope } from '@/core/taskCatalogue';

/** Only public, finite choices may travel in a URL or a history entry. */
export const STATUS_PILLS = [
  { id: 'ALL', label: '全部' },
  { id: 'ACTIVE', label: '进行中' },
  { id: 'NEEDS_REPLAN', label: '待重规划' },
  { id: 'PENDING_PROPOSALS', label: '待审提案' },
  { id: 'MERGED', label: '已合并' },
  { id: 'MERGE_FAILED', label: '合并失败' },
  { id: 'ARCHIVED', label: '已归档' },
] as const;

export type StatusFilter = (typeof STATUS_PILLS)[number]['id'];

export interface DirectoryFilters extends TaskScope {
  status: StatusFilter;
  attention: boolean;
  leased: boolean;
  sort: 'recent' | 'leased-desc' | 'leased-asc';
  page: number;
  pageSize: number;
}

function positive(raw: string | null, fallback: number, max = Number.MAX_SAFE_INTEGER) {
  return raw && /^[1-9]\d*$/.test(raw) && Number(raw) <= max ? Number(raw) : fallback;
}

export function readDirectoryFilters(params: URLSearchParams): DirectoryFilters {
  const status = params.get('status');
  const sort = params.get('sort');
  const scope = readTaskScope(params);
  return {
    topic: scope.topic,
    include_internal: scope.include_internal,
    include_archived: params.get('include_archived') === 'true' || undefined,
    status: STATUS_PILLS.find((pill) => pill.id === status)?.id ?? 'ALL',
    attention: params.get('attention') === '1',
    leased: params.get('leased') === '1',
    sort: sort === 'leased-desc' || sort === 'leased-asc' ? sort : 'recent',
    page: positive(params.get('page'), 1),
    pageSize: positive(params.get('pageSize'), 10, 200),
  };
}

export function encodeDirectoryFilters(filters: DirectoryFilters): string {
  const params = new URLSearchParams();
  if (filters.topic) params.set('topic', filters.topic);
  if (filters.include_internal) params.set('include_internal', 'true');
  if (filters.include_archived) params.set('include_archived', 'true');
  if (filters.status !== 'ALL') params.set('status', filters.status);
  if (filters.attention) params.set('attention', '1');
  if (filters.leased) params.set('leased', '1');
  if (filters.sort !== 'recent') params.set('sort', filters.sort);
  if (filters.page !== 1) params.set('page', String(filters.page));
  if (filters.pageSize !== 10) params.set('pageSize', String(filters.pageSize));
  return params.size ? `?${params}` : '';
}

export function directorySearch(params: URLSearchParams): string {
  return encodeDirectoryFilters(readDirectoryFilters(params));
}
