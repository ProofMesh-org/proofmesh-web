/* Helpers for Prover two-state online presence (Host #1117 / ProofMesh #1093).
 *
 * Host emits:
 *   online.provers.working_count   — Provers with active lease or recent substantive work
 *   online.provers.connected_count — Provers connected via heartbeat without active work
 *   online.provers.members[].state — "working" | "connected"
 *   online.provers.members[].active_leased_nodes — distinct unexpired leased node count
 *
 * Older Hosts omit these fields; every helper below degrades gracefully without
 * fabricating zeroes or producing NaN/undefined.
 */

import type { LiveProverMember, LiveProverState, LiveProvers } from '@/api/live';

export interface ProverStateMeta {
  label: string;
  shortLabel: string;
  tone: 'flesh' | 'muted';
  hint: string;
}

export const PROVER_STATE_META: Record<LiveProverState, ProverStateMeta> = {
  working: {
    label: '解题中',
    shortLabel: '解题中',
    tone: 'flesh',
    hint: '持有活跃证明租约或近期有实质证明与探索动作',
  },
  connected: {
    label: '已接入待命',
    shortLabel: '待命',
    tone: 'muted',
    hint: '已连通 Host 保持心跳在线，当前未占用证明租约',
  },
};

export const LEGACY_PROVER_STATE_META: ProverStateMeta = {
  label: '在线',
  shortLabel: '在线',
  tone: 'muted',
  hint: '旧版 Host 未区分「解题中」与「已接入待命」状态',
};

function isFiniteCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

export function normalizeProverState(value: unknown): LiveProverState | null {
  if (value === 'working' || value === 'connected') return value;
  return null;
}

export interface ProverPresenceSummary {
  totalCount: number | null;
  workingCount: number | null;
  connectedCount: number | null;
  activeLeasedNodes: number | null;
  /** True only when both working_count and connected_count are reported finite non-negative numbers. */
  hasStateBreakdown: boolean;
}

export function proverPresenceSummary(
  provers?: LiveProvers,
  roleProverCount?: number,
): ProverPresenceSummary {
  const workingCount = isFiniteCount(provers?.working_count) ? Math.round(provers.working_count) : null;
  const connectedCount = isFiniteCount(provers?.connected_count) ? Math.round(provers.connected_count) : null;
  const hasStateBreakdown = workingCount !== null && connectedCount !== null;
  const totalCount = isFiniteCount(roleProverCount)
    ? Math.round(roleProverCount)
    : isFiniteCount(provers?.count)
      ? Math.round(provers.count)
      : hasStateBreakdown
        ? workingCount + connectedCount
        : null;
  const activeLeasedNodes = isFiniteCount(provers?.active_leased_nodes)
    ? Math.round(provers.active_leased_nodes)
    : null;

  return {
    totalCount,
    workingCount,
    connectedCount,
    activeLeasedNodes,
    hasStateBreakdown,
  };
}

/** Prefer Host #1117 distinct `active_leased_nodes`, falling back to legacy `leased_nodes`. */
export function proverMemberLeasedNodes(member: LiveProverMember): number | null {
  if (isFiniteCount(member.active_leased_nodes)) return Math.round(member.active_leased_nodes);
  if (isFiniteCount(member.leased_nodes)) return Math.round(member.leased_nodes);
  return null;
}

function stateSortRank(state: LiveProverState | null): number {
  if (state === 'working') return 0;
  if (state === 'connected') return 1;
  return 2;
}

export function sortProverMembers(members: readonly LiveProverMember[] | undefined): LiveProverMember[] {
  if (!Array.isArray(members) || members.length === 0) return [];
  return members
    .filter((row): row is LiveProverMember => Boolean(row && typeof row.member === 'string' && row.member.trim()))
    .slice()
    .sort((a, b) => {
      const stateDiff = stateSortRank(normalizeProverState(a.state)) - stateSortRank(normalizeProverState(b.state));
      if (stateDiff !== 0) return stateDiff;
      const leaseDiff = (proverMemberLeasedNodes(b) ?? -1) - (proverMemberLeasedNodes(a) ?? -1);
      if (leaseDiff !== 0) return leaseDiff;
      const seenA = typeof a.last_seen_at === 'number' && Number.isFinite(a.last_seen_at) ? a.last_seen_at : -1;
      const seenB = typeof b.last_seen_at === 'number' && Number.isFinite(b.last_seen_at) ? b.last_seen_at : -1;
      if (seenB !== seenA) return seenB - seenA;
      return a.member.localeCompare(b.member);
    });
}
