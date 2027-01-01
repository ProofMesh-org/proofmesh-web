/* Pure formatting, validation and presentation helpers for the Account page. */

import type { AgentVerifyingEntry, AgentsReport } from '@/api/types';
import type { BadgeTone } from '@/components/ui';

const DASH = '—';

export function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/** Formats Unix seconds as a concise local date/time string without ever yielding "Invalid Date". */
export function formatTimestamp(unixSeconds: number | null | undefined): string {
  if (!isFiniteNumber(unixSeconds) || unixSeconds <= 0) return DASH;
  const date = new Date(unixSeconds * 1000);
  if (Number.isNaN(date.getTime())) return DASH;
  return date.toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

/** Formats integer or decimal scores cleanly (up to 2 decimal places); never renders NaN or undefined. */
export function formatScore(value: number | null | undefined): string {
  if (!isFiniteNumber(value)) return DASH;
  const rounded = Number(value.toFixed(2));
  if (Number.isInteger(rounded)) return rounded.toLocaleString('zh-CN');
  return rounded.toLocaleString('zh-CN', { maximumFractionDigits: 2 });
}

/** Visual tone for member roles using the shared avocado palette. */
export function roleTone(role: string): BadgeTone {
  switch (role) {
    case 'admin':
      return 'flesh';
    case 'planner':
    case 'prover':
    case 'verifier':
    case 'trusted_verifier':
    case 'draft_verifier':
      return 'skin';
    default:
      return 'muted';
  }
}

/** Status badge copy and tone for Agent activity (unknown statuses render neutrally). */
export function agentStatusMeta(status: string): { label: string; tone: BadgeTone } {
  switch (status) {
    case 'working':
      return { label: '工作中', tone: 'flesh' };
    case 'idle':
      return { label: '在线空闲', tone: 'skin' };
    case 'offline':
      return { label: '离线', tone: 'muted' };
    default:
      return { label: status || '未知', tone: 'muted' };
  }
}

/** Ensures a submitted secret token or invite code is never echoed back in error output. */
export function sanitizeSecretError(message: string, secret: string): string {
  const trimmed = secret.trim();
  if (!trimmed || trimmed.length < 4) return message;
  return message.split(trimmed).join('[已隐藏凭据]');
}

export interface NormalizedVerifyingItem {
  node_id: string;
  claimed_by: string | null;
  quota_occupied: boolean;
  task_id: string | null;
}

export interface AgentQuotaSummary {
  /** True when the Host emits ProofMesh#1353 split quota fields (`solving_count` / `verifying_count` / `verifying`). */
  supportsVerifyingSplit: boolean;
  activeLeases: number | null;
  leaseLimit: number | null;
  /** Nodes actively being solved; null on legacy Hosts (never fabricated as 0). */
  solvingCount: number | null;
  /** Nodes currently in formal Lean verification; null on legacy Hosts (never fabricated as 0). */
  verifyingCount: number | null;
  /** Subset of verifying entries still occupying a lease slot. */
  verifyingOccupiedCount: number | null;
  /** Subset of verifying entries whose lease slot has already been released early. */
  verifyingReleasedCount: number | null;
  /** Available lease slots (`remaining_leases`, or safely derived `max(0, lease_limit - active_leases)`). */
  remainingLeases: number | null;
  /** Normalized list of verifying nodes (empty on legacy Hosts or when none are verifying). */
  verifying: NormalizedVerifyingItem[];
}

function normalizeNonNegativeInt(value: unknown): number | null {
  if (!isFiniteNumber(value)) return null;
  return Math.max(0, Math.round(value));
}

function normalizeVerifyingEntries(raw: AgentVerifyingEntry[] | null | undefined): NormalizedVerifyingItem[] {
  if (!Array.isArray(raw)) return [];
  const items: NormalizedVerifyingItem[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry.node_id !== 'string') continue;
    const nodeId = entry.node_id.trim();
    if (!nodeId) continue;
    const claimedBy =
      typeof entry.claimed_by === 'string' && entry.claimed_by.trim() ? entry.claimed_by.trim() : null;
    const taskId =
      typeof entry.task_id === 'string' && entry.task_id.trim() ? entry.task_id.trim() : null;
    items.push({
      node_id: nodeId,
      claimed_by: claimedBy,
      quota_occupied: Boolean(entry.quota_occupied),
      task_id: taskId,
    });
  }
  return items;
}

/**
 * Normalizes `/api/me/agents` quota metrics for both ProofMesh#1353+ Hosts
 * (`solving_count`, `verifying_count`, `remaining_leases`, `verifying[]`) and
 * legacy Hosts (only `active_leases` and `lease_limit`), without fabricating
 * zeros when split fields are absent.
 */
export function normalizeAgentQuotaSummary(
  report: Pick<
    AgentsReport,
    'active_leases' | 'lease_limit' | 'solving_count' | 'verifying_count' | 'remaining_leases' | 'verifying'
  >,
): AgentQuotaSummary {
  const activeLeases = normalizeNonNegativeInt(report.active_leases);
  const leaseLimit = normalizeNonNegativeInt(report.lease_limit);
  const explicitSolving = normalizeNonNegativeInt(report.solving_count);
  const explicitVerifyingCount = normalizeNonNegativeInt(report.verifying_count);
  const explicitRemaining = normalizeNonNegativeInt(report.remaining_leases);
  const hasVerifyingArray = Array.isArray(report.verifying);
  const verifying = normalizeVerifyingEntries(report.verifying);

  const supportsVerifyingSplit =
    explicitSolving !== null || explicitVerifyingCount !== null || hasVerifyingArray;

  const verifyingCount =
    explicitVerifyingCount !== null ? explicitVerifyingCount : hasVerifyingArray ? verifying.length : null;

  let verifyingOccupiedCount: number | null = null;
  let verifyingReleasedCount: number | null = null;
  if (hasVerifyingArray) {
    verifyingOccupiedCount = verifying.filter((item) => item.quota_occupied).length;
    verifyingReleasedCount = verifying.length - verifyingOccupiedCount;
  } else if (verifyingCount === 0) {
    verifyingOccupiedCount = 0;
    verifyingReleasedCount = 0;
  }

  const solvingCount =
    explicitSolving !== null
      ? explicitSolving
      : supportsVerifyingSplit && activeLeases !== null && verifyingOccupiedCount !== null
        ? Math.max(0, activeLeases - verifyingOccupiedCount)
        : null;

  const remainingLeases =
    explicitRemaining !== null
      ? explicitRemaining
      : leaseLimit !== null && activeLeases !== null
        ? Math.max(0, leaseLimit - activeLeases)
        : null;

  return {
    supportsVerifyingSplit,
    activeLeases,
    leaseLimit,
    solvingCount,
    verifyingCount,
    verifyingOccupiedCount,
    verifyingReleasedCount,
    remainingLeases,
    verifying,
  };
}

/** Concise quota indicator for a verifying entry (`quota_occupied` vs early-released). */
export function verifyingQuotaMeta(quotaOccupied: boolean): { label: string; tone: BadgeTone } {
  return quotaOccupied
    ? { label: '占名额', tone: 'pit' }
    : { label: '已归还名额', tone: 'skin' };
}
