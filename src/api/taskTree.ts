/** Paged workbench reads. A preview must never be treated as the complete task or proof. */
import type { NodeRow, TaskDetail } from './types';

export type TreeFilter = 'ALL' | 'OPEN' | 'LEASED' | 'VERIFYING' | 'VERIFIED' | 'DECOMPOSED' | 'NEEDS_REPLAN' | 'PAUSED' | 'FAILED_HISTORY';

export interface TreeRow extends Omit<NodeRow, 'depends_on'> {
  version: number;
  has_children: boolean;
  /** The canonical parent can differ from the branch containing this row. */
  is_shared: boolean;
  ancestor_ids?: string[];
  ancestors_truncated?: boolean;
}

export interface TreeOverview extends Omit<TaskDetail, 'nodes'> {
  root: TreeRow | null;
  counts: Record<Exclude<TreeFilter, 'FAILED_HISTORY' | 'VERIFYING'>, number> & {
    FAILED_HISTORY?: number;
    /** Absent on older page servers. Zero still advertises support. */
    VERIFYING?: number;
  };
  total_leaves: number;
  verified_leaves: number;
  open_nodes: number;
  leased_nodes: number;
  needs_replan_nodes: number;
  paused_count: number;
}

/** Identity and lease data only. Never treat the index as a statement or a tree. */
export interface EditorIndex extends Pick<TaskDetail, 'task_id' | 'server_time' | 'pending_proposals'> {
  nodes: Pick<NodeRow, 'node_id' | 'status' | 'version' | 'dispatch_paused' | 'claimed_by'
    | 'draft_lease_matches' | 'lease_expires_at' | 'lease_epoch'>[];
}

export type TreeScope =
  | { parent_node_id: string; q?: never; status?: never }
  | { parent_node_id?: never; q: string; status: TreeFilter };

export interface TreePage {
  task_id: string;
  items: TreeRow[];
  next_cursor: string | null;
}

export interface TreePath {
  task_id: string;
  /** Selected node first, followed by its canonical ancestors. */
  items: TreeRow[];
  next_parent_id: string | null;
}
