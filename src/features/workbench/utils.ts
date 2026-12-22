/* Pure helpers, status metadata and tree flattening for the proof workbench. */

import type {
  NodeRow,
  TaskDetail,
  TaskListItem,
  TaskNote,
  TaskNotesResponse,
  TaskVerifications,
  VerificationRow,
} from '@/api/types';
import type { BadgeTone } from '@/components/ui';
import type { SessionValue } from '@/core/session';

/** Upstream #69: visual indentation caps at level 4 so deep trees stay readable. */
export const MAX_VISUAL_DEPTH = 4;

const VERIFIER_ONLY_ROLES = new Set(['verifier', 'trusted_verifier', 'draft_verifier']);

export interface FlatTreeNode {
  node: NodeRow;
  depth: number;
  visualDepth: number;
  overflowDepth: number;
  childCount: number;
  hasChildren: boolean;
  ancestorIds: string[];
}

export function isVerifierOnlyRoles(roles: string[]): boolean {
  return roles.length > 0 && roles.every((role) => VERIFIER_ONLY_ROLES.has(role));
}

/** Matches Host `can_manage_task`: admins, host credential (member_id null), or task owner/co-planners. */
export function canManageTask(
  task: Pick<TaskDetail, 'owner_planner' | 'co_planners'> | null | undefined,
  session: Pick<SessionValue, 'isAdmin' | 'isPlanner' | 'memberId' | 'health'>,
): boolean {
  if (!task || !session.isPlanner) return false;
  if (session.isAdmin) return true;
  if (session.health && session.health.member_id === null) return true;
  if (!task.owner_planner) return true;
  if (!session.memberId) return false;
  return task.owner_planner === session.memberId || (task.co_planners ?? []).includes(session.memberId);
}

/** Flattens a proof tree into DFS pre-order rows with capped visual depth (#69). */
export function buildFlatTree(nodes: NodeRow[]): FlatTreeNode[] {
  const byId = new Map<string, NodeRow>();
  for (const node of nodes) byId.set(node.node_id, node);

  const childrenMap = new Map<string | null, NodeRow[]>();
  const pushChild = (parentId: string | null, node: NodeRow) => {
    const list = childrenMap.get(parentId);
    if (list) list.push(node);
    else childrenMap.set(parentId, [node]);
  };

  for (const node of nodes) {
    const parentId = node.parent_node_id && byId.has(node.parent_node_id) && node.parent_node_id !== node.node_id
      ? node.parent_node_id
      : null;
    pushChild(parentId, node);
  }

  const flat: FlatTreeNode[] = [];
  const visited = new Set<string>();

  const walk = (node: NodeRow, depth: number, ancestors: string[]) => {
    if (visited.has(node.node_id)) return;
    visited.add(node.node_id);
    const children = (childrenMap.get(node.node_id) ?? []).filter((child) => !visited.has(child.node_id));
    flat.push({
      node,
      depth,
      visualDepth: Math.min(depth, MAX_VISUAL_DEPTH),
      overflowDepth: Math.max(0, depth - MAX_VISUAL_DEPTH),
      childCount: children.length,
      hasChildren: children.length > 0,
      ancestorIds: ancestors,
    });
    const nextAncestors = [...ancestors, node.node_id];
    for (const child of children) walk(child, depth + 1, nextAncestors);
  };

  for (const root of childrenMap.get(null) ?? []) walk(root, 0, []);
  /* Safety net for any disconnected cycle in malformed payloads. */
  for (const node of nodes) {
    if (!visited.has(node.node_id)) walk(node, 0, []);
  }

  return flat;
}

/* ------------------------------- status meta ------------------------------ */

const TASK_STATUS_META: Record<string, { label: string; tone: BadgeTone }> = {
  ACTIVE: { label: '进行中', tone: 'flesh' },
  MERGED: { label: '已合并', tone: 'skin' },
  MERGE_FAILED: { label: '合并失败', tone: 'pit' },
  ARCHIVED: { label: '已归档', tone: 'muted' },
  PREFLIGHT_PASSED: { label: '预检通过', tone: 'skin' },
  PREFLIGHT_FAILED: { label: '预检失败', tone: 'pit' },
};

export function taskStatusMeta(status?: string | null): { label: string; tone: BadgeTone } {
  const key = status || 'UNKNOWN';
  return TASK_STATUS_META[key] ?? { label: key, tone: 'muted' };
}

const NODE_STATUS_META: Record<string, { label: string; tone: BadgeTone }> = {
  OPEN: { label: '开放', tone: 'flesh' },
  LEASED: { label: '证明中', tone: 'flesh' },
  VERIFIED: { label: '已验证', tone: 'skin' },
  DECOMPOSED: { label: '已拆解', tone: 'skin' },
  NEEDS_REPLAN: { label: '待重规划', tone: 'pit' },
  PRUNED: { label: '已剪枝', tone: 'muted' },
};

/** Known statuses map to the avocado palette; unknown statuses render neutrally. */
export function nodeStatusMeta(status?: string | null): { label: string; tone: BadgeTone } {
  const key = status || 'UNKNOWN';
  return NODE_STATUS_META[key] ?? { label: key, tone: 'muted' };
}

const DIFFICULTY_LABELS: Record<string, string> = {
  hard: '攻坚 hard',
  normal: '常规 normal',
  chore: '常规 chore',
};

export function difficultyLabel(difficulty?: string | null): string {
  if (!difficulty) return '—';
  return DIFFICULTY_LABELS[difficulty] ?? difficulty;
}

const CHECK_LABELS: Record<string, string> = {
  LEAN_CHECKED: 'Lean 已核验',
  MOCK_CHECKED: 'Mock 已检查',
  UNVERIFIED: '待证明',
  COUNTEREXAMPLE_REPORTED: '反例待复核',
  COUNTEREXAMPLE_CONFIRMED: '反例已确认',
  PRUNED: '已撤下',
};

export function checkLabel(check?: string | null): string {
  if (!check) return '—';
  return CHECK_LABELS[check] ?? check;
}

const PAUSE_CATEGORY_LABELS: Record<string, string> = {
  MANUAL: '手动暂停',
  HARD_WALL: '难题瓶颈',
  DUPLICATE_LEMMA: '重复引理',
  COMPUTE_WALL: '算力瓶颈',
  MISSING_IMPORT: '缺少导入',
};

export function pauseCategoryLabel(category?: string | null): string {
  if (!category) return '已暂停';
  return PAUSE_CATEGORY_LABELS[category] ?? category;
}

export const DISPATCH_PAUSE_CATEGORIES = [
  { value: 'MANUAL', label: 'MANUAL · 手动暂停' },
  { value: 'HARD_WALL', label: 'HARD_WALL · 难题瓶颈' },
  { value: 'DUPLICATE_LEMMA', label: 'DUPLICATE_LEMMA · 重复引理' },
  { value: 'COMPUTE_WALL', label: 'COMPUTE_WALL · 算力瓶颈' },
  { value: 'MISSING_IMPORT', label: 'MISSING_IMPORT · 缺少导入' },
] as const;

const NOTE_KIND_META: Record<string, { label: string; tone: BadgeTone }> = {
  planner_broadcast: { label: '规划广播', tone: 'flesh' },
  blocker: { label: '阻塞', tone: 'pit' },
  proof_idea: { label: '证明思路', tone: 'skin' },
  mathlib_tip: { label: 'Mathlib 提示', tone: 'skin' },
  question: { label: '提问', tone: 'muted' },
  handoff: { label: '交接', tone: 'muted' },
};

export function noteKindMeta(kind?: string | null): { label: string; tone: BadgeTone } {
  const key = kind || 'note';
  return NOTE_KIND_META[key] ?? { label: key, tone: 'muted' };
}

export const NOTE_KIND_OPTIONS = [
  { value: 'proof_idea', label: '证明思路 (proof_idea)', plannerOnly: false },
  { value: 'blocker', label: '阻塞反馈 (blocker)', plannerOnly: false },
  { value: 'mathlib_tip', label: 'Mathlib 提示 (mathlib_tip)', plannerOnly: false },
  { value: 'question', label: '提问 (question)', plannerOnly: false },
  { value: 'handoff', label: '交接记录 (handoff)', plannerOnly: false },
  { value: 'planner_broadcast', label: '规划广播 (planner_broadcast)', plannerOnly: true },
] as const;

const COUNTEREXAMPLE_DISPOSITION_META: Record<string, { label: string; tone: BadgeTone }> = {
  PENDING: { label: '待复核', tone: 'pit' },
  CONFIRMED: { label: '已确认', tone: 'pit' },
  DISMISSED: { label: '已驳回', tone: 'muted' },
};

export function counterexampleDispositionMeta(disposition?: string | null): { label: string; tone: BadgeTone } {
  const key = disposition || 'PENDING';
  return COUNTEREXAMPLE_DISPOSITION_META[key] ?? { label: key, tone: 'muted' };
}

/* ----------------------------- payload helpers ---------------------------- */

export function unwrapNotes(raw: TaskNotesResponse | TaskNote[] | null | undefined): TaskNote[] {
  if (!raw) return [];
  if (Array.isArray(raw)) return raw;
  return Array.isArray(raw.notes) ? raw.notes : [];
}

export function unwrapVerifications(raw: TaskVerifications | VerificationRow[] | null | undefined): VerificationRow[] {
  if (!raw) return [];
  if (Array.isArray(raw)) return raw;
  return Array.isArray(raw.verifications) ? raw.verifications : [];
}

/** Strips the Host's `<delimiter>\n...\n</delimiter>` wrapper; caller still renders plain text only. */
export function stripUntrustedDelimiter(value: string | null | undefined, delimiter?: string): string {
  const text = value ?? '';
  if (!delimiter) return text;
  const open = `<${delimiter}>\n`;
  const close = `\n</${delimiter}>`;
  if (text.startsWith(open) && text.endsWith(close)) {
    return text.slice(open.length, -close.length);
  }
  return text;
}

export function parseListInput(raw: string): string[] {
  return raw
    .split(/[\n,，]+/)
    .map((item) => item.trim())
    .filter(Boolean);
}

export function formatTimestamp(unixSeconds: number | null | undefined): string {
  if (typeof unixSeconds !== 'number' || !Number.isFinite(unixSeconds) || unixSeconds <= 0) return '—';
  return new Date(unixSeconds * 1000).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

export function formatLeaseRemaining(expiresAt: number | null | undefined, nowMs: number): string {
  if (typeof expiresAt !== 'number' || !Number.isFinite(expiresAt)) return '—';
  const diffSec = Math.round(expiresAt - nowMs / 1000);
  if (diffSec <= 0) return '已到期';
  if (diffSec < 60) return `剩余 ${diffSec} 秒`;
  const mins = Math.floor(diffSec / 60);
  const secs = diffSec % 60;
  if (mins < 60) return `剩余 ${mins} 分 ${secs} 秒`;
  return `剩余 ${(diffSec / 3600).toFixed(1)} 小时`;
}

type TaskSummaryInput = Pick<
  TaskListItem,
  'status' | 'dispatch_enabled' | 'catalogue_paused' | 'open_nodes' | 'leased_nodes' | 'verified_leaves' | 'total_leaves' | 'needs_replan_nodes' | 'paused_count'
> & {
  nodes?: readonly NodeRow[];
};

function deriveTaskNodeCounts(task: TaskSummaryInput): {
  open: number;
  leased: number;
  verifiedLeaves: number;
  totalLeaves: number;
  needsReplan: number;
  paused: number;
} {
  const nodes = task.nodes ?? [];
  const activeParents = new Set<string>();
  for (const node of nodes) {
    if (node.status !== 'PRUNED' && node.parent_node_id && node.parent_node_id !== node.node_id) {
      activeParents.add(node.parent_node_id);
    }
  }
  const taskEligible =
    (task.status === undefined || task.status === 'ACTIVE') &&
    task.dispatch_enabled !== false &&
    !task.catalogue_paused;

  let open = 0;
  let leased = 0;
  let verifiedLeaves = 0;
  let totalLeaves = 0;
  let needsReplan = 0;
  let paused = 0;

  for (const node of nodes) {
    const isLeaf = !activeParents.has(node.node_id);
    if (node.status !== 'PRUNED' && isLeaf) totalLeaves += 1;
    if (node.status === 'VERIFIED' && isLeaf) verifiedLeaves += 1;
    if (taskEligible && node.status === 'OPEN' && !node.dispatch_paused && isLeaf) open += 1;
    if (node.status === 'LEASED') leased += 1;
    if (node.status === 'NEEDS_REPLAN') needsReplan += 1;
    if (
      node.dispatch_paused &&
      (node.status === 'OPEN' || node.status === 'LEASED' || node.status === 'NEEDS_REPLAN')
    ) {
      paused += 1;
    }
  }

  return { open, leased, verifiedLeaves, totalLeaves, needsReplan, paused };
}

export function taskNodeCounts(task: TaskSummaryInput): {
  open: number;
  leased: number;
  needsReplan: number;
  paused: number;
} {
  const needsDerived =
    typeof task.open_nodes !== 'number' ||
    typeof task.leased_nodes !== 'number' ||
    typeof task.needs_replan_nodes !== 'number' ||
    typeof task.paused_count !== 'number';
  const derived = needsDerived && Array.isArray(task.nodes) ? deriveTaskNodeCounts(task) : null;
  return {
    open: typeof task.open_nodes === 'number' ? task.open_nodes : (derived?.open ?? 0),
    leased: typeof task.leased_nodes === 'number' ? task.leased_nodes : (derived?.leased ?? 0),
    needsReplan:
      typeof task.needs_replan_nodes === 'number' ? task.needs_replan_nodes : (derived?.needsReplan ?? 0),
    paused: typeof task.paused_count === 'number' ? task.paused_count : (derived?.paused ?? 0),
  };
}

export function taskProgress(
  task: Pick<TaskListItem, 'verified_leaves' | 'total_leaves'> & Partial<TaskSummaryInput>,
): {
  verified: number;
  total: number;
  pct: number;
} {
  const hasExplicit = typeof task.verified_leaves === 'number' || typeof task.total_leaves === 'number';
  const derived = !hasExplicit && Array.isArray(task.nodes) ? deriveTaskNodeCounts(task) : null;
  const verified = Math.max(0, task.verified_leaves ?? derived?.verifiedLeaves ?? 0);
  const total = Math.max(0, task.total_leaves ?? derived?.totalLeaves ?? 0);
  const pct = total > 0 ? Math.min(100, Math.round((verified / total) * 100)) : 0;
  return { verified, total, pct };
}

/** Optional extra proof fields some Hosts attach to verified nodes. */
export function extractVerifiedProof(node: NodeRow): string | null {
  const extra = node as unknown as Record<string, unknown>;
  for (const key of ['verified_proof', 'proof_body', 'proof', 'glue_proof']) {
    const val = extra[key];
    if (typeof val === 'string' && val.trim()) return val;
  }
  return null;
}

export function hasFailureHistory(node: NodeRow): boolean {
  return (node.negative_cache?.length ?? 0) > 0 || (node.count_counterexamples?.length ?? 0) > 0;
}

export function isGoldbachGapId(taskId: string): boolean {
  if (!taskId.startsWith('L-')) return false;
  const rest = taskId.slice(2);
  return rest.length > 0 && rest.split('-').every((segment) => /^[a-z0-9]+$/.test(segment));
}

export function statementFirstLine(statement: string): string {
  const line = statement.split('\n').map((part) => part.trim()).find(Boolean) ?? '';
  return line.length > 92 ? `${line.slice(0, 91)}…` : line;
}
