import type { NodeRow, ProposalReviewBody, ProposalReviewResult, ProposalRow } from '@/api/types';

// The legacy embedded queue omits status and task_id. Both the REST and MCP
// list requests are scoped to the current task and explicitly filter PENDING.
type PendingRow = ProposalRow & { task_id?: string; status?: string; proposal_status?: string };

export interface ReviewTarget {
  proposal: ProposalRow;
  decision: ProposalReviewBody['decision'];
  taskId: string;
  reviewer: string;
  nodeVersion?: number;
}

export function reviewBlock(row: PendingRow, taskId: string, reviewer: string): string {
  if (!row.proposal_id?.trim() || !row.target_node_id?.trim() ||
      (row.task_id !== undefined && row.task_id !== taskId)) {
    return '无法确认提案归属，请刷新任务。';
  }
  if ((row.status !== undefined && row.status !== 'PENDING') ||
      (row.proposal_status !== undefined && row.proposal_status !== 'PENDING')) {
    return '提案已不在待审状态。';
  }
  if (!row.proposer_member?.trim()) return '提案人身份缺失，无法核对独立性。';
  if (row.proposer_member.trim().toLowerCase() === reviewer.trim().toLowerCase()) {
    return '你提交的提案需由其他有权限的成员复核。';
  }
  if (!row.child_specs?.length && !row.keep_children?.length &&
      !row.shared_child_ids?.length && !row.glue_proof?.trim()) {
    return '仅提供提案摘要，无法审批。';
  }
  return '';
}

// Rejection acts on the pending proposal itself. Only approval applies a
// decomposition to the node, so a node version conflict must not hide rejection.
export function approvalBlock(row: ProposalRow, node: NodeRow | undefined, legacy: boolean): string {
  if (!node || !Number.isSafeInteger(node.version)) return '无法核对当前节点版本，暂停批准。';
  if (node.status === 'STAGED') return '节点正在等待首证，暂停批准。';
  if (node.status === 'PRUNED' || node.status === 'VERIFIED') return '节点已剪枝或验证，不能批准旧提案。';
  if (row.target_version === undefined && legacy) return '';
  if (!Number.isSafeInteger(row.target_version)) return '提案缺少目标版本，暂停批准。';
  return row.target_version !== node.version ? '节点版本已变化，不能批准旧提案。' : '';
}

export function reviewReceipt(
  result: Partial<ProposalReviewResult> & { ok?: boolean; pending?: boolean; error_code?: string } | null,
  target: ReviewTarget,
): 'confirmed' | 'pending' | 'unknown' {
  if (!result) return 'unknown';
  const { proposal, taskId, decision, reviewer } = target;
  const expected = decision === 'approve' ? 'APPROVED' : 'REJECTED';
  if ((result.proposal_id !== undefined && result.proposal_id !== proposal.proposal_id) ||
      (result.task_id !== undefined && result.task_id !== taskId) ||
      (result.target_node_id !== undefined && result.target_node_id !== proposal.target_node_id) ||
      (result.node_id !== undefined && result.node_id !== proposal.target_node_id) ||
      (result.reviewed_by !== undefined && result.reviewed_by !== reviewer) ||
      (result.decision !== undefined && result.decision !== decision)) return 'unknown';
  if (decision === 'approve' && (result.error_code === 'REPLAN_VERIFICATION_PENDING' || result.pending)) {
    return 'pending';
  }
  if (result.ok === false || result.error_code || result.proposal_id !== proposal.proposal_id ||
      (result.proposal_status !== undefined && result.proposal_status !== expected)) return 'unknown';
  // Native approval returns node status DECOMPOSED alongside proposal_status APPROVED.
  if (result.status === expected ||
      (result.proposal_status === expected &&
        (result.status === undefined || (decision === 'approve' && result.status === 'DECOMPOSED')))) {
    return 'confirmed';
  }
  return 'unknown';
}
