import { useLayoutEffect, useRef } from 'react';
import { reads } from '@/api/endpoints';
import type { NodeDetail, NodeRow } from '@/api/types';
import { useQuery } from '@/core/hooks';
import { useSessionAccess } from '@/core/session';

/** A selector row never authorizes a draft action on its own on a compact Host. */
export function useDraftNodeDetail(
  taskId: string,
  node: NodeRow | null,
  active = true,
  observe?: (detail: NodeDetail) => void,
  editorUpdatedAt?: number,
  refreshEditor?: () => void,
) {
  const { client, authEpoch, memberId, bootstrap } = useSessionAccess();
  const compact = bootstrap.task_tree_pages === true && bootstrap.task_editor_index === true;
  const needsDetail = compact || Boolean(node && typeof node.statement !== 'string');
  const stale = editorUpdatedAt === -1;
  const mismatchRefresh = useRef<string | null>(null);
  const key = needsDetail && active && !stale && node
    ? JSON.stringify(['wb-draft-detail', authEpoch, memberId, taskId, node.node_id, node.version, editorUpdatedAt])
    : null;
  const query = useQuery({
    key,
    clearOnAccessError: true,
    fetcher: async (signal) => {
      const detail = await reads.taskNode(client, taskId, node!.node_id, signal);
      if (detail?.task_id !== taskId || detail.node_id !== node!.node_id ||
          !Number.isSafeInteger(detail.version) ||
          typeof detail.status !== 'string' || !detail.status || detail.status === 'PRUNED' ||
          typeof detail.statement !== 'string') {
        throw new Error('目标节点或版本已变更，请刷新任务后核对。');
      }
      if (node?.version !== undefined && detail.version !== node.version) {
        // Retry once per mismatched version, even if a persistently stale
        // index refresh changes the query timestamp each time.
        const mismatch = JSON.stringify([taskId, node.node_id, node.version, detail.version]);
        if (!signal.aborted && mismatchRefresh.current !== mismatch) {
          mismatchRefresh.current = mismatch;
          refreshEditor?.();
        }
        throw new Error('目标节点或版本已变更，请刷新任务后核对。');
      }
      if (!signal.aborted) mismatchRefresh.current = null;
      return detail;
    },
  });
  const detail: (NodeDetail & Partial<NodeRow>) | null = query.error || query.loading ? null : query.data;
  useLayoutEffect(() => {
    if (detail) observe?.(detail);
  }, [detail, observe]);

  // Some Hosts include lease identity in details. Never combine the
  // holder from one lease with the epoch or permission from another.
  const leaseKeys = ['claimed_by', 'draft_lease_matches', 'lease_epoch', 'lease_expires_at'] as const;
  const conflict = detail && node && detail.status !== 'VERIFYING' && detail.status !== 'STAGED' &&
    (detail.status !== node.status || (detail.status === 'LEASED' &&
      leaseKeys.some((field) => field in detail && detail[field] !== node[field])));
  const error = query.error ?? (conflict ? new Error('节点状态或租约与索引不一致，请刷新任务后核对。') : null);
  return {
    statement: needsDetail ? detail?.statement ?? '' : node?.statement ?? '',
    blocked: stale || !active || !node || node.status === 'VERIFYING' || node.status === 'STAGED' ||
      (needsDetail && (!detail || detail.status === 'VERIFYING' || detail.status === 'STAGED' || !!error)),
    error,
    loading: !!key && !query.error && (!query.data || query.loading),
    retry: query.refresh,
  };
}
