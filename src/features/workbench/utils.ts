/* Pure helpers, status metadata and tree flattening for the proof workbench. */

import type {
  NodeDetail,
  NodeRow,
  TaskDetail,
  TaskListItem,
  TaskNote,
  TaskNotesResponse,
} from '@/api/types';
import { useDeferredValue, useEffect, useState } from 'react';
import type { BadgeTone } from '@/components/ui';
import { difficultyLabel, failureClassLabel, nodeStatusMeta } from '@/core/proofLabels';
import type { SessionAccess } from '@/core/session';
export { difficultyLabel, failureClassLabel, nodeStatusMeta };

/** Upstream #69: visual indentation caps at level 4 so deep trees stay readable. */
export const MAX_VISUAL_DEPTH = 4;

/** Never substitute node.version or a holder name for a lease generation. */
export function releaseEpoch(node: NodeRow | null): number | null {
  const epoch = node?.lease_epoch;
  return node?.status === 'LEASED' && node.claimed_by && typeof epoch === 'number'
    && Number.isInteger(epoch) && epoch > 0 && epoch <= 2147483647 ? epoch : null;
}

export const MISSING_LEASE_EPOCH = '缺少有效租约代次，无法强制释放。请刷新工作台，或联系管理员升级 Host。';

export interface FlatTreeNode {
  node: NodeRow;
  hasFailures: boolean | null;
  depth: number;
  depthLowerBound?: boolean;
  visualDepth: number;
  overflowDepth: number;
  childCount?: number;
  hasChildren: boolean;
}

/** Matches Host `check_can_manage_task`. A co-planner may manage policy but not membership. */
export function canManageTask(
  task: Pick<TaskDetail, 'owner_planner' | 'co_planners'> | null | undefined,
  session: Pick<SessionAccess, 'isAdmin' | 'isPlanner' | 'memberId' | 'hostCredential'>,
  { changeMembers = false }: { changeMembers?: boolean } = {},
): boolean {
  if (!task || !session.isPlanner) return false;
  if (session.isAdmin) return true;
  if (session.hostCredential) return true;
  if (!task.owner_planner) return true;
  if (!session.memberId) return false;
  if (task.owner_planner === session.memberId) return true;
  return !changeMembers && (task.co_planners ?? []).includes(session.memberId);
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

  // Depth is sufficient to skip a collapsed subtree in preorder. Avoid both
  // recursive call-stack limits and copying the whole path into every row.
  const walk = (root: NodeRow) => {
    const stack = [{ node: root, depth: 0 }];
    while (stack.length) {
      const { node, depth } = stack.pop()!;
      if (visited.has(node.node_id)) continue;
      visited.add(node.node_id);
      const children = childrenMap.get(node.node_id) ?? [];
      let childCount = 0;
      for (let i = children.length - 1; i >= 0; i -= 1) {
        const child = children[i];
        if (visited.has(child.node_id)) continue;
        stack.push({ node: child, depth: depth + 1 });
        childCount += 1;
      }
      flat.push({
        node,
        hasFailures: hasFailureHistory(node),
        depth,
        visualDepth: Math.min(depth, MAX_VISUAL_DEPTH),
        overflowDepth: Math.max(0, depth - MAX_VISUAL_DEPTH),
        childCount,
        hasChildren: childCount > 0,
      });
    }
  };

  for (const root of childrenMap.get(null) ?? []) walk(root);
  /* Safety net for any disconnected cycle in malformed payloads. */
  for (const node of nodes) {
    if (!visited.has(node.node_id)) walk(node);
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
  return TASK_STATUS_META[key] ?? { label: key === 'UNKNOWN' ? '未知状态' : '其他状态', tone: 'muted' };
}

/** True when a node is locked in formal Lean verification (`ProofMesh#1353`). */
export function isNodeVerifying(status?: string | null): boolean {
  return status === 'VERIFYING';
}

/** Only active, unpaused OPEN nodes are claimable; VERIFYING is strictly locked. */
export function isNodeClaimable(
  node: Pick<NodeRow, 'status' | 'dispatch_paused'> | null | undefined,
): boolean {
  return Boolean(node && node.status === 'OPEN' && !node.dispatch_paused);
}

export const STAGED_HINT =
  '正在等待首证核验或拆分回滚。本节点暂存，不可认领、验证草稿或重规划。若拆分回滚，请刷新任务并返回父节点。';

export const FIRST_PROOF_RELEASE_WARNING =
  '若这是拆题人自留的首证子题，强制释放会触发拆分回滚。请刷新任务，核对父节点状态。';

export function nodeChangeError(message: string): string {
  return /\bFIRST_PROOF_PENDING\b/.test(message)
    ? '关联节点正在等待首证。请等自留子题通过正式核验或拆分回滚后，刷新任务并核对节点版本，再提交修改。'
    : message;
}

const CHECK_LABELS: Record<string, string> = {
  LEAN_CHECKED: 'Lean 已核验',
  MOCK_CHECKED: 'Mock 已检查',
  UNVERIFIED: '待证明',
  STAGED: '等待首证',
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
  { value: 'MANUAL', label: '手动暂停' },
  { value: 'HARD_WALL', label: '难题瓶颈' },
  { value: 'DUPLICATE_LEMMA', label: '重复引理' },
  { value: 'COMPUTE_WALL', label: '算力瓶颈' },
  { value: 'MISSING_IMPORT', label: '缺少导入' },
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
  { value: 'proof_idea', label: '证明思路', plannerOnly: false },
  { value: 'blocker', label: '阻塞反馈', plannerOnly: false },
  { value: 'mathlib_tip', label: 'Mathlib 提示', plannerOnly: false },
  { value: 'question', label: '提问', plannerOnly: false },
  { value: 'planner_broadcast', label: '规划广播', plannerOnly: true },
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

export interface NotesEnvelope {
  notes: TaskNote[];
  untrusted_data_delimiter?: string;
}

export function unwrapNotesEnvelope(raw: TaskNotesResponse | TaskNote[] | null | undefined): NotesEnvelope {
  if (!raw) return { notes: [] };
  if (Array.isArray(raw)) return { notes: raw };
  return {
    notes: Array.isArray(raw.notes) ? raw.notes : [],
    untrusted_data_delimiter: raw.untrusted_data_delimiter,
  };
}

export function unwrapNotes(raw: TaskNotesResponse | TaskNote[] | null | undefined): TaskNote[] {
  return unwrapNotesEnvelope(raw).notes;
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

/** Never derives an expired lease string for VERIFYING or other non-LEASED nodes. */
export function formatNodeLeaseRemaining(
  node: Pick<NodeRow, 'status' | 'lease_expires_at'> | null | undefined,
  nowMs: number,
): string | null {
  if (!node || node.status !== 'LEASED') return null;
  if (typeof node.lease_expires_at !== 'number' || !Number.isFinite(node.lease_expires_at)) return null;
  return formatLeaseRemaining(node.lease_expires_at, nowMs);
}

/**
 * Propagates a newer `NodeDetail` observed by `NodeInspector` back into the shared
 * `TaskDetail` node list so `ProofTreeRow`, filter counts, and `DraftVerifyTab`
 * never stay stale across tab switches. Returns the original `task` reference when
 * nothing changed or the detail is older than the summary row.
 */
export function applyObservedNodeDetail(task: TaskDetail, detail: NodeDetail): TaskDetail {
  if (task.task_id !== detail.task_id || !Array.isArray(task.nodes)) return task;
  if (!Number.isInteger(detail.version) || !detail.status || detail.status === 'PRUNED') return task;

  const index = task.nodes.findIndex((node) => node.node_id === detail.node_id);
  if (index < 0) return task;

  const existing = task.nodes[index];
  if (typeof existing.version === 'number' && detail.version < existing.version) return task;

  const nextStatus = detail.status;
  const statusChanged = existing.status !== nextStatus;
  const versionAdvanced = typeof existing.version === 'number' && detail.version > existing.version;
  const clearingLease =
    (nextStatus === 'VERIFYING' || nextStatus === 'STAGED' || (existing.status === 'LEASED' && nextStatus !== 'LEASED')) &&
    Boolean(
      existing.claimed_by != null ||
        existing.lease_epoch != null ||
        existing.lease_expires_at != null ||
        existing.draft_lease_matches,
    );

  // Avoid mutating the full task tree when status, version, and lease state are unchanged.
  if (!statusChanged && !versionAdvanced && !clearingLease) return task;

  const nextStatement = detail.statement ?? existing.statement;
  const nextDependsOn = detail.depends_on ?? existing.depends_on;
  const nextPauseReason = detail.pause_reason;
  const nextPauseCategory = detail.pause_category;
  const nextGuidance = detail.planner_guidance;

  const updatedNode: NodeRow = {
    ...existing,
    version: detail.version,
    status: nextStatus,
    leaf_check: nextStatus === 'STAGED' ? 'STAGED' : existing.leaf_check === 'STAGED' ? null : existing.leaf_check,
    statement: nextStatement,
    depends_on: nextDependsOn,
    pause_reason: nextPauseReason,
    pause_category: nextPauseCategory,
    planner_guidance: nextGuidance,
    ...(existing.status === 'STAGED' || nextStatus === 'VERIFYING' || nextStatus === 'STAGED' ||
      (existing.status === 'LEASED' && nextStatus !== 'LEASED')
      ? {
          claimed_by: null,
          lease_epoch: null,
          lease_expires_at: null,
          draft_lease_matches: false,
        }
      : {}),
  };

  const nextNodes = task.nodes.slice();
  nextNodes[index] = updatedNode;

  const patched: TaskDetail = { ...task, nodes: nextNodes };
  if (existing.status !== nextStatus) {
    const unpaused = !existing.dispatch_paused;
    if (typeof patched.open_nodes === 'number') {
      let open = patched.open_nodes;
      if (existing.status === 'OPEN' && unpaused) open = Math.max(0, open - 1);
      if (nextStatus === 'OPEN' && unpaused) open += 1;
      patched.open_nodes = open;
    }
    if (typeof patched.leased_nodes === 'number') {
      let leased = patched.leased_nodes;
      if (existing.status === 'LEASED') leased = Math.max(0, leased - 1);
      if (nextStatus === 'LEASED') leased += 1;
      patched.leased_nodes = leased;
    }
    if (typeof patched.verifying_nodes === 'number') {
      let verifying = patched.verifying_nodes;
      if (existing.status === 'VERIFYING') verifying = Math.max(0, verifying - 1);
      if (nextStatus === 'VERIFYING') verifying += 1;
      patched.verifying_nodes = verifying;
    }
  }

  return patched;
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
    if (node.has_active_shared_children) activeParents.add(node.node_id);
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

export function downloadLeanFile(filename: string, source: string): void {
  const blob = new Blob([source], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

/** Legacy arrays may omit the version on records already scoped to the node. */
export function currentFailureRecords<T extends { version?: number }>(node: NodeRow, records?: T[]) {
  return Array.isArray(records)
    ? records.filter((entry) => entry && (entry.version === undefined || entry.version === node.version))
    : undefined;
}

export function hasFailureHistory(node: NodeRow): boolean | null {
  if (typeof node.has_failure_history === 'boolean') return node.has_failure_history;
  const cache = currentFailureRecords(node, node.negative_cache);
  const counterexamples = currentFailureRecords(node, node.count_counterexamples);
  if (!cache && !counterexamples) return null;
  return Boolean(cache?.length || counterexamples?.length);
}

const PURE_DELIMITER_LINE = /^[()[\]{}:;,.\-|/\\\s]+$/;

function cleanPreviewLine(raw: string): string {
  let text = raw.trim();
  if (!text) return '';
  // Remove standalone or trailing proof-starter boilerplate (`:= by`, `:= by sorry`, `:= sorry`, `by`, `sorry`).
  text = text
    .replace(/\s*:=\s*(?:by(?:\s+sorry)?|sorry)\s*$/i, '')
    .replace(/^(?::=\s*)?(?:by(?:\s+sorry)?|sorry)\s*$/i, '')
    .replace(/\s+\bby\b\s*$/i, '');
  // Remove empty parentheses/brackets that add visual noise in one-line tree previews.
  let prev: string;
  do {
    prev = text;
    text = text.replace(/\(\s*\)|\{\s*\}|\[\s*\]/g, '');
  } while (text !== prev);
  // Strip a dangling line-ending opener when arguments wrap to the next line.
  text = text
    .replace(/\s+[([{]\s*$/, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
  if (!text || PURE_DELIMITER_LINE.test(text)) return '';
  return text;
}

export function statementFirstLine(statement: string): string {
  const rawLines = statement.split('\n').map((part) => part.trim()).filter(Boolean);
  if (rawLines.length === 0) return '';
  const cleaned = rawLines.map(cleanPreviewLine).find(Boolean) ?? '';
  if (!cleaned) return '';
  return cleaned.length > 92 ? `${cleaned.slice(0, 91)}…` : cleaned;
}

/** Cap native `<select>` option counts on 10k+ node/task views so mounting never freezes the DOM. */
export const LARGE_SELECT_THRESHOLD = 300;

export function useCappedSelectFilter(itemCount: number, limit = LARGE_SELECT_THRESHOLD) {
  const [filter, setFilter] = useState('');
  const deferredFilter = useDeferredValue(filter);
  const isLarge = itemCount > limit;

  useEffect(() => {
    if (!isLarge && filter !== '') {
      setFilter('');
    }
  }, [isLarge, filter]);

  const effectiveQuery = isLarge ? (filter === '' ? '' : deferredFilter) : '';
  return { isLarge, filter, setFilter, effectiveQuery };
}

export function capSelectOptions<T>(
  items: readonly T[],
  options: {
    query: string;
    selectedKey?: string | null;
    keyOf: (item: T) => string;
    textOf: (item: T) => string;
    isPriority?: (item: T) => boolean;
    limit?: number;
  },
): { visible: T[]; totalMatched: number; truncated: boolean } {
  const limit = options.limit ?? LARGE_SELECT_THRESHOLD;
  // Small lists hide the filter box in the UI, so never trap them behind a leftover query.
  if (items.length <= limit) {
    return { visible: items as T[], totalMatched: items.length, truncated: false };
  }
  const needle = options.query.trim().toLowerCase();
  const selectedKey = options.selectedKey ?? '';
  let selectedItem: T | undefined;
  const priorityMatches: T[] = [];
  const normalMatches: T[] = [];
  for (const item of items) {
    const key = options.keyOf(item);
    if (selectedKey && key === selectedKey) selectedItem = item;
    if (needle && !options.textOf(item).toLowerCase().includes(needle)) continue;
    if (options.isPriority?.(item)) priorityMatches.push(item);
    else normalMatches.push(item);
  }
  const totalMatched = priorityMatches.length + normalMatches.length;
  const visible: T[] = [];
  const seen = new Set<string>();
  if (selectedItem) {
    seen.add(options.keyOf(selectedItem));
    visible.push(selectedItem);
  }
  for (const list of [priorityMatches, normalMatches]) {
    for (const item of list) {
      if (visible.length >= limit) break;
      const key = options.keyOf(item);
      if (!seen.has(key)) {
        seen.add(key);
        visible.push(item);
      }
    }
    if (visible.length >= limit) break;
  }
  return { visible, totalMatched, truncated: totalMatched > visible.length };
}
