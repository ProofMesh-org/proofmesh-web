import type { TreeOverview } from '@/api/taskTree';
import type { NodeRow } from '@/api/types';

/** Local observations never enter a Host payload, cache or policy mutation. */
export type ObservedLock = { version: number; status: 'VERIFYING' | 'STAGED' };
export type ObservedLocks = ReadonlyMap<string, ObservedLock>;
export type WorkbenchTree = TreeOverview & { observedLocks?: ObservedLocks };

export function withObservedLock<T extends Pick<NodeRow, 'node_id' | 'version' | 'status'>>(
  row: T, locks?: ObservedLocks,
): T {
  const lock = locks?.get(row.node_id);
  if (!lock || (row.version != null && lock.version < row.version)) return row;
  return {
    ...row, version: lock.version, status: lock.status, claimed_by: null, lease_epoch: null,
    ...(lock.status === 'STAGED' && { leaf_check: 'STAGED' }),
    lease_expires_at: null, draft_lease_matches: false,
  };
}
