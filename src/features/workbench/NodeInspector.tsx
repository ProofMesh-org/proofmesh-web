/* Node detail inspector panel shown beside (or below on mobile) the proof tree. */

import { Suspense, lazy, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ApiError, errorMessage } from '@/api/client';
import { hasMcpCapability, hasPlannerCapability } from '@/api/config';
import { useQuery } from '@/core/hooks';
import { commands, reads } from '@/api/endpoints';
import type { CountCounterexample, NodeDetail, NodeRow, Solvability } from '@/api/types';
import { LazyMarkdownBody } from '@/components/LazyMarkdownBody';
import { Badge, CopyButton, LeanCode, Modal, useConfirm, useToast } from '@/components/ui';
import { basePath } from '@/core/base';
import { formatClock, formatSolvabilityTag, summarizeText } from '@/core/format';
import { useSessionAccess } from '@/core/session';

const loadNodeModals = () => import('./NodeModals');
const GuidanceModal = lazy(() => loadNodeModals().then((m) => ({ default: m.GuidanceModal })));
const RoutingModal = lazy(() => loadNodeModals().then((m) => ({ default: m.RoutingModal })));
const DispatchModal = lazy(() => loadNodeModals().then((m) => ({ default: m.DispatchModal })));
const ReplanModal = lazy(() => loadNodeModals().then((m) => ({ default: m.ReplanModal })));
const CounterexampleModal = lazy(() =>
  loadNodeModals().then((m) => ({ default: m.CounterexampleModal })),
);
import {
  checkLabel,
  counterexampleDispositionMeta,
  currentFailureRecords,
  difficultyLabel,
  downloadLeanFile,
  failureClassLabel,
  FIRST_PROOF_RELEASE_WARNING,
  formatLeaseRemaining,
  MISSING_LEASE_EPOCH,
  nodeStatusMeta,
  pauseCategoryLabel,
  releaseEpoch,
  STAGED_HINT,
  stripUntrustedDelimiter,
  type FlatTreeNode,
} from './utils';

const HYPOTHESIS_LABELS: Record<string, string> = {
  added: '新增条件',
  removed: '移除父级条件',
  weakened: '弱化父级条件',
};

const STANDARD_READY_TAGS = new Set([
  'solvable',
  'imports_ready',
  'signature_index_ready',
  'dependencies_ready',
]);

function buildReadinessReasons(solvability: Solvability | null | undefined, tags: readonly string[]): string[] {
  const reasons: string[] = [];
  if (solvability?.dependencies_ready === false) reasons.push('前置依赖尚未就绪');
  if (solvability?.environment_ready === false) reasons.push('导入或验证环境未就绪');
  if (solvability?.signature_index_ready === false) reasons.push('签名索引未就绪');
  if (solvability?.missing_modules?.length) {
    reasons.push(`缺失模块：${solvability.missing_modules.join(', ')}`);
  }
  if (solvability?.missing_signature_indexes?.length) {
    reasons.push(`缺失签名索引：${solvability.missing_signature_indexes.join(', ')}`);
  }
  for (const blocker of solvability?.blockers ?? []) {
    const trimmed = blocker.trim();
    if (trimmed && !reasons.includes(trimmed)) reasons.push(trimmed);
  }
  if (reasons.length === 0 && solvability?.ready === false) {
    const extraTags = tags.filter((tag) => tag !== 'no_open_nodes' && !STANDARD_READY_TAGS.has(tag));
    if (extraTags.length > 0) {
      reasons.push(`异常标记：${extraTags.map(formatSolvabilityTag).join('、')}`);
    }
  }
  return reasons;
}

function HandoffNotes({ taskId, nodeId }: { taskId: string; nodeId: string }) {
  const { client, authEpoch } = useSessionAccess();
  const [requested, setRequested] = useState(false);
  const { data, error, loading, refresh } = useQuery({
    clearOnAccessError: true,
    key: requested ? JSON.stringify([authEpoch, taskId, nodeId]) : null,
    fetcher: async (signal) => {
      const page = await reads.nodeNotes(client, taskId, nodeId, signal);
      if (page.task_id !== taskId || !Array.isArray(page.notes) || page.notes.length > 5 ||
          !page.notes.every((n) => n?.task_id === taskId && n.node_id === nodeId && typeof n.content === 'string')) {
        throw new Error('笔记与当前节点不匹配，请刷新。');
      }
      return page;
    },
  });
  return (
    <div className="stack" data-gap="sm">
      <button type="button" className="button button-small" disabled={loading}
        onClick={() => requested ? refresh() : setRequested(true)}>
        {requested ? '刷新节点笔记' : '查看节点笔记（最多 5 条）'}
      </button>
      {error ? <p role="alert">{errorMessage(error)}</p> : data ? (
        data.notes.length ? data.notes.map((note) => (
          <div key={note.note_id} style={{ overflowWrap: 'anywhere' }}>
            <span className="hint">成员笔记 #{note.note_id} · {note.author_member}</span>
            <div style={{ whiteSpace: 'pre-wrap' }}>{stripUntrustedDelimiter(note.content, data.untrusted_data_delimiter)}</div>
          </div>
        )) : <p className="hint">该节点还没有笔记。</p>
      ) : null}
    </div>
  );
}

export interface NodeInspectorProps {
  taskId: string;
  taskUpdatedAt: number;
  item: FlatTreeNode | null;
  serverTime?: number | null;
  solvability?: Solvability | null;
  solvabilityTags?: string[] | null;
  canManage: boolean;
  canVerifyDraft: boolean;
  isPlannerNonOwner: boolean;
  onSelectNode: (nodeId: string) => void;
  onOpenDraft: (nodeId: string) => void;
  onObserveNodeDetail?: (detail: NodeDetail) => void;
  /** Paged Hosts can revalidate the affected windows for non-structural edits. */
  onNodeMutated?: (nodeId: string, parentId: string | null) => void;
  onMutated: () => void;
}

export function NodeInspector({
  taskId,
  taskUpdatedAt,
  item,
  serverTime,
  solvability,
  solvabilityTags,
  canManage,
  canVerifyDraft,
  isPlannerNonOwner,
  onSelectNode,
  onOpenDraft,
  onObserveNodeDetail,
  onNodeMutated,
  onMutated,
}: NodeInspectorProps) {
  const { client, authEpoch, bootstrap } = useSessionAccess();
  const hasPlanner = hasPlannerCapability(bootstrap);
  const hasMcp = hasMcpCapability(bootstrap);
  const selected = item?.node;
  const lastObservedRef = useRef<{
    taskId: string;
    taskUpdatedAt: number;
    nodeId: string;
    version: number;
    fromStatus: string;
    toStatus: string;
  } | null>(null);
  const keyStatus =
    selected &&
    lastObservedRef.current &&
    lastObservedRef.current.taskId === taskId &&
    lastObservedRef.current.taskUpdatedAt === taskUpdatedAt &&
    lastObservedRef.current.nodeId === selected.node_id &&
    lastObservedRef.current.version === selected.version &&
    lastObservedRef.current.toStatus === selected.status
      ? lastObservedRef.current.fromStatus
      : selected?.status;
  const detail = useQuery({
    key: selected ? JSON.stringify(['wb-tree-detail', authEpoch, taskId, taskUpdatedAt, selected.node_id, selected.version, keyStatus]) : null,
    clearOnAccessError: true,
    fetcher: async (signal) => {
      const current = await reads.taskNode(client, taskId, selected!.node_id, signal);
      if (current.task_id !== taskId || current.node_id !== selected!.node_id ||
          current.version !== selected!.version || !Number.isInteger(current.version) ||
          current.status === 'PRUNED' ||
          ((bootstrap.task_tree_pages === true || current.status != null) &&
            (typeof current.status !== 'string' || !current.status)) ||
          (bootstrap.task_tree_pages === true && (typeof current.statement !== 'string' ||
            !Array.isArray(current.depends_on) || !current.depends_on.every((id) => typeof id === 'string'))) ||
          typeof current.planner_guidance !== 'string' ||
          !Array.isArray(current.imports) || !current.imports.every((name) => typeof name === 'string') ||
          (current.verified_body != null && typeof current.verified_body !== 'string') ||
          (current.verified_helpers != null && typeof current.verified_helpers !== 'string')) {
        throw new Error('节点详情不完整或版本已变化，请刷新任务。');
      }
      return current;
    },
  });
  const confirm = useConfirm();
  const toast = useToast();

  const [editing, setEditing] = useState<typeof detail.data>(null);
  const [routingOpen, setRoutingOpen] = useState(false);
  const [dispatchTarget, setDispatchTarget] = useState<{ taskId: string; node: NodeRow } | null>(null);
  const [replanOpen, setReplanOpen] = useState(false);
  const [reviewingCe, setReviewingCe] = useState<CountCounterexample | null>(null);
  const [viewingCe, setViewingCe] = useState<CountCounterexample | null>(null);
  const [statementOpen, setStatementOpen] = useState(false);
  const [verifiedOpen, setVerifiedOpen] = useState(false);
  const [releasing, setReleasing] = useState(false);

  useEffect(() => {
    setStatementOpen(false);
    setVerifiedOpen(false);
  }, [selected?.node_id]);

  const [clockOffsetMs, setClockOffsetMs] = useState(() =>
    typeof serverTime === 'number' && Number.isFinite(serverTime)
      ? serverTime * 1000 - Date.now()
      : 0,
  );
  useEffect(() => {
    if (typeof serverTime === 'number' && Number.isFinite(serverTime)) {
      setClockOffsetMs(serverTime * 1000 - Date.now());
    }
  }, [serverTime]);

  const hasActiveLease =
    item?.node.status === 'LEASED' &&
    Boolean(item.node.claimed_by && typeof item.node.lease_expires_at === 'number');
  const [nowMs, setNowMs] = useState(() => Date.now() + clockOffsetMs);
  useEffect(() => {
    setNowMs(Date.now() + clockOffsetMs);
    if (!hasActiveLease) return;
    const timer = window.setInterval(() => {
      setNowMs(Date.now() + clockOffsetMs);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [hasActiveLease, clockOffsetMs, item?.node.node_id, item?.node.lease_expires_at]);

  const current = detail.error ? null : detail.data;

  // Commit the observed lock before paint. The inspector reads detail directly,
  // while tree rows and draft actions read the shared task summary.
  useLayoutEffect(() => {
    // Old guidance-only Hosts do not provide an authoritative node status.
    if (!selected || !current?.status || !onObserveNodeDetail || detail.loading) return;
    if (current.task_id !== taskId || current.node_id !== selected.node_id) return;
    if (typeof selected.version === 'number' && current.version < selected.version) return;
    const statusChanged = current.status !== selected.status;
    const versionAdvanced = typeof selected.version === 'number' && current.version > selected.version;
    const staleLockedLease =
      (current.status === 'VERIFYING' || current.status === 'STAGED') &&
      Boolean(
        selected.claimed_by != null ||
          selected.lease_epoch != null ||
          selected.lease_expires_at != null ||
          selected.draft_lease_matches,
      );
    // Record a matching lock as well: the editor index may still be in flight.
    if (!statusChanged && !versionAdvanced && !staleLockedLease &&
        current.status !== 'VERIFYING' && current.status !== 'STAGED') return;
    if (statusChanged) {
      lastObservedRef.current = {
        taskId,
        taskUpdatedAt,
        nodeId: current.node_id,
        version: current.version,
        fromStatus: keyStatus ?? selected.status,
        toStatus: current.status,
      };
    }
    onObserveNodeDetail(current);
  }, [selected, current, detail.loading, onObserveNodeDetail, taskId, taskUpdatedAt, keyStatus]);

  const staged = (current?.status ?? selected?.status) === 'STAGED';
  const releaseGeneration = useRef(0);
  useEffect(() => {
    // An expired retained lease can be staged while its rollback is pending.
    // Cancel open writes permanently, even if another refresh reopens the node.
    if (staged) {
      setEditing(null);
      setRoutingOpen(false);
      setDispatchTarget(null);
      setReplanOpen(false);
      setReviewingCe(null);
    }
    // The confirmation provider outlives the inspector and its action modals.
    return () => { releaseGeneration.current += 1; };
  }, [taskId, selected?.node_id, staged]);

  if (!item) {
    return (
      <aside className="card wb-inspector" aria-label="节点详检">
        <div className="empty">请从左侧证明树中选择一个节点以查看详情。</div>
      </aside>
    );
  }

  const { depth, overflowDepth, hasFailures } = item;
  // A path read can predate the sibling's release or rollback. The newer
  // detail carries status, but no authoritative lease or leaf result.
  const leftStaging = item.node.status === 'STAGED' && current && current.status !== 'STAGED';
  const node = current ? {
    ...item.node,
    version: current.version,
    // A formal submission or transition can arrive between summary/path and detail reads.
    status: leftStaging || current.status === 'VERIFYING' || current.status === 'STAGED'
      ? current.status : item.node.status,
    ...(leftStaging ? {
      claimed_by: null, lease_epoch: null, lease_expires_at: null, draft_lease_matches: false, leaf_check: null,
    } : {}),
    statement: current.statement ?? item.node.statement,
    depends_on: current.depends_on ?? item.node.depends_on,
    pause_reason: current.pause_reason,
    pause_category: current.pause_category,
  } : item.node;
  const status = nodeStatusMeta(node.status);
  const nodeBlocked = staged || node.status === 'VERIFYING' || !!detail.error ||
    (bootstrap.task_tree_pages === true && (!current || detail.loading || current.status !== node.status));
  const refreshNode = onNodeMutated ? () => onNodeMutated(node.node_id, node.parent_node_id) : onMutated;
  // Build a clean link without copying private query parameters or proof text.
  const handoff = !staged && current && Array.isArray(node.depends_on) ? [
    new URL(`${basePath()}/workbench/${encodeURIComponent(taskId)}?node=${encodeURIComponent(node.node_id)}`, window.location.origin).href,
    `任务 ${taskId} · 节点 ${node.node_id} · v${current.version} · ${current.status}`,
    `直接依赖　${node.depends_on.join('、') || '无'}`,
    '接手前请核对当前版本、租约和节点笔记。',
  ].join('\n') : null;
  const cache = currentFailureRecords(node, node.negative_cache);
  const counterexamples = currentFailureRecords(node, node.count_counterexamples);
  const verified = node.status === 'VERIFIED' && current?.status === 'VERIFIED' ? current : null;
  const fragment = verified?.verified_body ? [
    verified.imports.map((name) => `import ${name}`).join('\n'),
    verified.verified_helpers,
    verified.verified_body,
  ].filter(Boolean).join('\n\n') : null;
  const tags = solvability?.tags?.length ? solvability.tags : solvabilityTags ?? [];
  // Host (`pm-service/src/workbench/mod.rs`) emits `tags: ["no_open_nodes"]` with
  // `ready/dependencies_ready/environment_ready/signature_index_ready = false` when
  // no open leaves exist; check this terminal state before treating false flags as faults.
  const isNoOpenNodesTerminal =
    tags.length > 0 &&
    tags.every((tag) => tag === 'no_open_nodes') &&
    !(solvability?.missing_modules?.length) &&
    !(solvability?.missing_signature_indexes?.length) &&
    !(solvability?.blockers?.length);
  const readinessReasons = isNoOpenNodesTerminal ? [] : buildReadinessReasons(solvability, tags);
  const hasReadinessAnomaly =
    !isNoOpenNodesTerminal && (readinessReasons.length > 0 || solvability?.ready === false);
  const hasReadinessBlock = Boolean(solvability || tags.length);
  const canReplanStatus = ['OPEN', 'LEASED', 'NEEDS_REPLAN', 'DECOMPOSED'].includes(node.status);

  const epoch = releaseEpoch(node);
  const handleRelease = async () => {
    if (nodeBlocked || releasing || epoch === null) return;
    // Keep what the user saw, even if the overview refreshes during confirmation.
    const { node_id: nodeId, claimed_by: holder } = node;
    const generation = releaseGeneration.current;
    const accepted = await confirm({
      title: `强制释放 ${nodeId} 的租约？`,
      body: (
        <p className="hint">
          当前持有者 <strong className="wb-mono">{holder}</strong>（第 {epoch} 轮）未提交的进度将被中断。
          {FIRST_PROOF_RELEASE_WARNING}
        </p>
      ),
      confirmLabel: '确认强制释放',
      cancelLabel: '取消',
      tone: 'danger',
    });
    if (!accepted) return;
    if (generation !== releaseGeneration.current) {
      toast.show('节点状态已变化，未执行释放。请刷新任务后重新核对。', { tone: 'error' });
      return;
    }
    setReleasing(true);
    try {
      await commands.nodeCommand(client, taskId, nodeId, 'release', {
        reason: 'workbench_force_release',
        expected_lease_epoch: epoch,
      });
      toast.show(`已释放 ${nodeId} 的租约`, { tone: 'success' });
      refreshNode();
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 409) {
        toast.show('租约已变更或过期，未执行释放。请核对最新租约后重新确认。', { tone: 'error' });
        refreshNode();
      } else {
        toast.show(errorMessage(caught), { tone: 'error' });
      }
    } finally {
      setReleasing(false);
    }
  };

  return (
    <aside className="card wb-inspector" aria-label={`节点详检 ${node.node_id}`}>
      <div className="stack">
        {/* Header */}
        <div className="wb-inspector-head">
          <div className="stack" data-gap="sm">
            <div className="cluster">
              <h2 className="wb-inspector-title wb-mono">{node.node_id}</h2>
              <CopyButton text={node.node_id} label="节点 ID" />
            </div>
            <div className="cluster" style={{ gap: 6 }}>
              <Badge tone={status.tone}>{status.label}</Badge>
              {node.dispatch_paused ? (
                <Badge tone="pit" title={node.pause_reason ?? undefined}>
                  已暂停 · {pauseCategoryLabel(node.pause_category)}
                </Badge>
              ) : null}
              <Badge tone="muted">
                L{item.depthLowerBound ? '≥' : ''}{depth}
                {!item.depthLowerBound && overflowDepth > 0 ? ` (+${overflowDepth})` : ''}
              </Badge>
              {typeof node.version === 'number' ? <Badge tone="muted">v{node.version}</Badge> : null}
            </div>
          </div>

          {canVerifyDraft && !nodeBlocked ? (
            <button
              type="button"
              className="button button-small button-quiet"
              onClick={() => onOpenDraft(node.node_id)}
            >
              草稿验证
            </button>
          ) : null}
        </div>

        {handoff ? (
          <details key={JSON.stringify([authEpoch, taskId, node.node_id, node.version])}>
            <summary>交接节点</summary>
            <div className="cluster">
              <strong>接手信息</strong>
              <CopyButton text={handoff} label="接手信息" />
            </div>
            <div style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{handoff}</div>
            <p>复制不会释放租约。要补充进展，请在「笔记与公告」中关联该节点，填写交接模板。</p>
            <HandoffNotes taskId={taskId} nodeId={node.node_id} />
          </details>
        ) : null}

        {/* Pause banner */}
        {node.dispatch_paused ? (
          <div className="wb-callout wb-callout-warn" role="status">
            <strong>派发已暂停 · {pauseCategoryLabel(node.pause_category)}</strong>
            <p>{node.pause_reason || (current ? '未填写暂停原因' : '暂停原因尚未读取')}</p>
          </div>
        ) : null}

        {/* Metadata KV */}
        <dl className="kv">
          <dt>父节点</dt>
          <dd>
            {node.parent_node_id ? (
              <button
                type="button"
                className="text-button wb-mono"
                onClick={() => onSelectNode(node.parent_node_id!)}
              >
                {node.parent_node_id}
              </button>
            ) : (
              '根节点'
            )}
          </dd>

          <dt>路由与难度</dt>
          <dd className="cluster" style={{ gap: 6 }}>
            <span>{difficultyLabel(node.difficulty)}</span>
            {node.min_tier ? <Badge tone="flesh">最低 ≥{node.min_tier}</Badge> : null}
            {node.preferred_tier ? <Badge tone="skin">推荐 {node.preferred_tier}</Badge> : null}
          </dd>

          <dt>租约信息</dt>
          <dd>
            {staged ? (
              <span className="hint">{STAGED_HINT}</span>
            ) : node.status === 'VERIFYING' ? (
              <span className="hint">原题保持锁定，核验结束前不可认领。名额占用以个人视图为准。</span>
            ) : node.claimed_by ? (
              <div className="stack" data-gap="sm">
                <span className="wb-mono">{node.claimed_by}</span>
                <span className="hint">
                  {[
                    node.lease_expires_at
                      ? `到期 ${formatClock(node.lease_expires_at)}（${formatLeaseRemaining(node.lease_expires_at, nowMs)}）`
                      : null,
                    node.model_id && node.model_id !== 'unknown' ? node.model_id : node.model_family,
                    node.harness,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
              </div>
            ) : (
              <span className="muted">当前无活跃租约</span>
            )}
          </dd>

          <dt>核验状态</dt>
          <dd>
            {[
              staged ? '等待首证' : node.status === 'VERIFYING' ? '正式提交核验中' :
                node.leaf_check ? `叶子：${checkLabel(node.leaf_check)}` : null,
              node.glue_check ? `胶水：${checkLabel(node.glue_check)}` : null,
              node.contributor ? `贡献者：${node.contributor}` : null,
            ]
              .filter(Boolean)
              .join(' · ') || '—'}
          </dd>

          <dt>本版本失败记录</dt>
          <dd>{hasFailures === null ? '未提供' : hasFailures ? '有失败记录' : '无失败记录'}</dd>

          {node.depends_on?.length ? (
            <>
              <dt>前置依赖</dt>
              <dd className="cluster" style={{ gap: 6 }}>
                {node.depends_on.map((dep) => (
                  <button
                    key={dep}
                    type="button"
                    className="wb-chip wb-chip-button wb-mono"
                    onClick={() => onSelectNode(dep)}
                  >
                    {dep}
                  </button>
                ))}
              </dd>
            </>
          ) : null}

          {hasReadinessBlock ? (
            <>
              <dt>就绪检查</dt>
              <dd>
                {hasReadinessAnomaly ? (
                  <details className="wb-readiness-details">
                    <summary className="cluster" style={{ gap: 6, cursor: 'pointer' }}>
                      <Badge tone="pit">就绪异常</Badge>
                      <span className="hint">展开查看原因</span>
                    </summary>
                    <div className="stack" data-gap="xs" style={{ marginTop: 6 }}>
                      {readinessReasons.length > 0 ? (
                        <ul className="hint" style={{ margin: 0, paddingLeft: 18 }}>
                          {readinessReasons.map((reason) => (
                            <li key={reason}>{reason}</li>
                          ))}
                        </ul>
                      ) : null}
                      {tags.length > 0 ? (
                        <div className="cluster" style={{ gap: 6 }}>
                          {tags.map((tag) => (
                            <Badge key={tag} tone={tag === 'no_open_nodes' ? 'muted' : 'pit'}>
                              {formatSolvabilityTag(tag)}
                            </Badge>
                          ))}
                        </div>
                      ) : null}
                    </div>
                  </details>
                ) : (
                  <div className="cluster" style={{ gap: 6 }}>
                    {solvability?.ready === true ? <Badge tone="flesh">就绪正常</Badge> : null}
                    {(solvability?.ready === true
                      ? tags.filter((tag) => !STANDARD_READY_TAGS.has(tag))
                      : tags
                    ).map((tag) => (
                      <Badge key={tag} tone="muted">
                        {formatSolvabilityTag(tag)}
                      </Badge>
                    ))}
                  </div>
                )}
              </dd>
            </>
          ) : null}
        </dl>

        {/* Planner authoritative guidance */}
        <section className="wb-section" aria-label="权威数学指引">
          <div className="wb-section-bar">
            <h3>权威数学指引</h3>
            <Badge tone="flesh">Planner 权威</Badge>
          </div>
          {detail.error ? (
            <div role="alert">
              节点详情读取失败。{errorMessage(detail.error)}
              <button type="button" className="button button-small" onClick={refreshNode}>重试读取</button>
            </div>
          ) : !current ? <p className="hint">正在读取节点详情…</p> : current.planner_guidance ? (
            <LazyMarkdownBody source={current.planner_guidance} className="wb-guidance-box" />
          ) : (
            <p className="hint">暂无 Planner 数学指引。</p>
          )}
        </section>

        {/* Planner/Admin action bar */}
        {canManage && !staged ? (
          <section className="wb-section" aria-label="Planner 管理操作">
            <div className="wb-section-bar">
              <h3>Planner 管理操作</h3>
              {!hasPlanner && !hasMcp ? <Badge tone="muted">只读</Badge> : null}
            </div>
            {!hasPlanner && !hasMcp ? (
              <p className="hint" role="status">
                当前 Host 未启用 planner / mcp 写能力组，节点管理操作暂不可用（仅保留只读查看）。
              </p>
            ) : (
              <>
                <div className="cluster">
                  <button
                    type="button"
                    className="button button-small"
                    disabled={!hasPlanner || nodeBlocked || !current || detail.loading}
                    title={!hasPlanner ? '当前 Host 未启用 planner 能力组' : undefined}
                    onClick={() => setEditing(current)}
                  >
                    {!current ? '编辑数学指引' : current.planner_guidance ? '编辑/清除指引' : '设置数学指引'}
                  </button>
                  <button
                    type="button"
                    className="button button-small"
                    disabled={!hasPlanner || nodeBlocked}
                    title={!hasPlanner ? '当前 Host 未启用 planner 能力组' : undefined}
                    onClick={() => setRoutingOpen(true)}
                  >
                    调整路由档位
                  </button>
                  <button
                    type="button"
                    className="button button-small"
                    disabled={!hasMcp || nodeBlocked}
                    title={!hasMcp ? '当前 Host 未启用 mcp 能力组' : undefined}
                    onClick={() => setDispatchTarget({ taskId, node: { ...node } })}
                  >
                    {node.dispatch_paused ? '恢复派发' : '暂停派发'}
                  </button>
                  {node.status === 'LEASED' ? (
                    <button
                      type="button"
                      className="button button-small button-danger"
                      disabled={!hasPlanner || nodeBlocked || releasing || epoch === null}
                      title={!hasPlanner ? '当前 Host 未启用 planner 能力组' : undefined}
                      onClick={() => void handleRelease()}
                    >
                      {releasing ? '释放中…' : '强制释放租约'}
                    </button>
                  ) : null}
                  {hasPlanner && node.status === 'LEASED' && epoch === null ? (
                    <span className="hint">{MISSING_LEASE_EPOCH}</span>
                  ) : null}
                  {canReplanStatus ? (
                    <button
                      type="button"
                      className="button button-small button-quiet"
                      disabled={!hasMcp || nodeBlocked}
                      title={!hasMcp ? '当前 Host 未启用 mcp 能力组' : undefined}
                      onClick={() => setReplanOpen(true)}
                    >
                      重规划节点
                    </button>
                  ) : null}
                </div>
                {!hasPlanner ? (
                  <p className="hint" role="status">
                    当前 Host 未启用 planner 能力组，指引、路由、租约释放与反例复核不可写。
                  </p>
                ) : !hasMcp ? (
                  <p className="hint" role="status">
                    当前 Host 未启用 mcp 能力组，暂停派发与重规划操作不可写。
                  </p>
                ) : null}
              </>
            )}
          </section>
        ) : isPlannerNonOwner ? (
          <p className="hint">仅任务负责 Planner、协作者或管理员可执行节点管理操作。</p>
        ) : null}

        {/* Frozen statement — collapsed by default; expand or download on demand */}
        <section className="wb-section" aria-label="节点命题">
          <div className="wb-section-bar">
            <h3>冻结命题</h3>
            {!(bootstrap.task_tree_pages === true && !current) && node.statement ? (
              <button
                type="button"
                className="button button-small button-quiet"
                onClick={() => downloadLeanFile(`${node.node_id}-statement.lean`, node.statement!)}
              >
                下载命题 (.lean)
              </button>
            ) : null}
          </div>
          {bootstrap.task_tree_pages === true && !current ? (
            <p className="hint">{detail.error ? '未读取完整命题' : '正在读取完整命题…'}</p>
          ) : (
            <details
              key={`stmt:${node.node_id}`}
              className="wb-disclosure"
              onToggle={(event) => setStatementOpen(event.currentTarget.open)}
            >
              <summary>查看完整冻结命题</summary>
              {statementOpen ? (
                <div style={{ marginTop: 10 }}>
                  <LeanCode
                    code={node.statement || ''}
                    title={`${node.node_id} · 冻结命题`}
                    maxHeight={320}
                    expandable
                  />
                </div>
              ) : null}
            </details>
          )}
        </section>

        {verified && (fragment ? (
          <section className="wb-section" aria-label="已验证证明代码">
            <div className="wb-section-bar">
              <h3>已验证证明代码</h3>
              <button
                type="button"
                className="button button-small button-quiet"
                onClick={() => downloadLeanFile(`${node.node_id}.lean`, fragment)}
              >
                下载证明片段 (.lean)
              </button>
            </div>
            <details
              key={`verified:${node.node_id}`}
              className="wb-disclosure"
              onToggle={(event) => setVerifiedOpen(event.currentTarget.open)}
            >
              <summary>查看已验证证明代码</summary>
              {verifiedOpen ? (
                <div className="stack" data-gap="sm" style={{ marginTop: 10 }}>
                  <LeanCode code={fragment} title="已验证证明片段" maxHeight={280} expandable />
                  <p className="hint">按顺序导出已保存的导入、辅助引理和证明体；片段依赖任务上下文，不能代替合并证明。</p>
                </div>
              ) : null}
            </details>
          </section>
        ) : <p className="hint">此节点未保存证明体。</p>)}

        {/* Hypothesis changes */}
        {node.hypothesis_changes?.length ? (
          <section className="wb-section" aria-label="假设变更">
            <div className="wb-section-bar">
              <h3>假设条件变更</h3>
            </div>
            <div className="stack" data-gap="sm">
              {node.hypothesis_changes.map((change, index) => (
                <div key={index} className="wb-subcard">
                  <div className="cluster" style={{ gap: 6 }}>
                    <Badge tone="pit">{HYPOTHESIS_LABELS[change.kind] ?? change.kind}</Badge>
                    {change.generalization_reason ? <span className="hint">{change.generalization_reason}</span> : null}
                  </div>
                  <pre className="wb-pre-plain">
                    {change.before && change.after
                      ? `${change.before} → ${change.after}`
                      : change.before || change.after || '—'}
                  </pre>
                </div>
              ))}
            </div>
          </section>
        ) : null}

        {/* Failure history & count counterexamples (explicitly non-authoritative) */}
        {hasFailures && (cache?.length || counterexamples?.length) ? (
          <section className="wb-section" aria-label="失败历史与计数反例">
            <div className="wb-section-bar">
              <h3>失败历史与反例记录</h3>
              <Badge tone="muted">非权威参考</Badge>
            </div>
            <p className="hint">以下记录仅作非权威参考，仍以 Lean 核验为准。</p>

            <div className="stack wb-history-scroll" data-gap="sm" tabIndex={0} aria-label="失败历史滚动列表">
              {cache?.length ? (
                <div className="stack" data-gap="sm">
                  {cache.map((entry, idx) => {
                    const attempts = typeof entry.attempts === 'number' ? ` · ${entry.attempts} 次` : '';
                    return (
                      <div key={`${entry.failure_class}-${entry.strategy_fingerprint}-${idx}`} className="wb-subcard">
                        <div className="cluster" style={{ justifyContent: 'space-between' }}>
                          <Badge tone="pit" title={entry.failure_class}>
                            {failureClassLabel(entry.failure_class)}
                          </Badge>
                          <span className="wb-mono hint">
                            {entry.strategy_fingerprint}
                            {attempts}
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : null}

              {counterexamples?.length ? (
                <div className="stack" data-gap="sm">
                  {counterexamples.map((ce) => {
                    const disp = counterexampleDispositionMeta(ce.disposition);
                    const instancePreview = summarizeText(ce.instance, 100, 2);
                    const notePreview = ce.review_note ? summarizeText(ce.review_note, 90, 2) : null;
                    const reproPreview = ce.reproduction ? summarizeText(ce.reproduction, 72, 1) : null;
                    return (
                      <div key={ce.failure_id} className="wb-subcard">
                        <div className="cluster" style={{ justifyContent: 'space-between' }}>
                          <span className="wb-mono">反例 #{ce.failure_id}</span>
                          <Badge tone={disp.tone}>{disp.label}</Badge>
                        </div>
                        <p className="wb-mono wb-ce-line">{instancePreview.summary}</p>
                        <p className="hint">
                          左界 {ce.lhs_lower_bound} &gt; 右界 {ce.rhs_upper_bound}
                          {reproPreview && !reproPreview.truncated ? (
                            <>
                              {' '}· 复现：<code className="wb-mono">{reproPreview.summary}</code>
                            </>
                          ) : null}
                        </p>
                        {notePreview ? (
                          <p className="hint">
                            复核：{ce.reviewed_by ? `${ce.reviewed_by} · ` : ''}
                            {notePreview.summary}
                          </p>
                        ) : null}
                        <div className="cluster" style={{ gap: 8 }}>
                          <button
                            type="button"
                            className="button button-small button-quiet"
                            onClick={() => setViewingCe(ce)}
                          >
                            查看详情
                          </button>
                          {canManage && !staged && hasPlanner && ce.disposition === 'PENDING' && node.status !== 'PRUNED' ? (
                            <button
                              type="button"
                              className="button button-small button-quiet"
                              disabled={nodeBlocked}
                              onClick={() => setReviewingCe(ce)}
                            >
                              复核反例
                            </button>
                          ) : null}
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : null}
            </div>
          </section>
        ) : null}
      </div>

      <Modal
        open={Boolean(viewingCe)}
        onClose={() => setViewingCe(null)}
        title={viewingCe ? `反例详情 #${viewingCe.failure_id}` : '反例详情'}
        size="md"
        footer={
          <button type="button" className="button button-small button-primary" onClick={() => setViewingCe(null)}>
            关闭
          </button>
        }
      >
        {viewingCe ? (() => {
          const disp = counterexampleDispositionMeta(viewingCe.disposition);
          return (
            <div className="stack" data-gap="sm">
              <div className="cluster" style={{ gap: 8 }}>
                <Badge tone={disp.tone}>{disp.label}</Badge>
                <span className="hint">
                  左界 {viewingCe.lhs_lower_bound} &gt; 右界 {viewingCe.rhs_upper_bound}
                </span>
              </div>
              <div>
                <span className="field-label">反例实例</span>
                <pre className="wb-pre-plain wb-scroll-pre">{viewingCe.instance}</pre>
              </div>
              {viewingCe.reproduction ? (
                <div>
                  <span className="field-label">复现命令 / 过程</span>
                  <pre className="wb-pre-plain wb-scroll-pre">{viewingCe.reproduction}</pre>
                </div>
              ) : null}
              {viewingCe.review_note ? (
                <div>
                  <span className="field-label">
                    复核记录{viewingCe.reviewed_by ? `（${viewingCe.reviewed_by}）` : ''}
                  </span>
                  <pre className="wb-pre-plain wb-scroll-pre">{viewingCe.review_note}</pre>
                </div>
              ) : null}
            </div>
          );
        })() : null}
      </Modal>

      {/* Action modals — loaded on demand only when an operator opens one */}
      {(() => {
        const guidanceOpen = !staged && editing?.node_id === node.node_id && editing.task_id === taskId;
        const routingModalOpen = !staged && routingOpen;
        const dispatchModalOpen =
          !staged && dispatchTarget?.taskId === taskId && dispatchTarget.node.node_id === node.node_id;
        const replanModalOpen = replanOpen && canReplanStatus;
        const counterexampleModalOpen = !staged && Boolean(reviewingCe);
        if (
          !guidanceOpen &&
          !routingModalOpen &&
          !dispatchModalOpen &&
          !replanModalOpen &&
          !counterexampleModalOpen
        ) {
          return null;
        }
        return (
          <Suspense fallback={null}>
            {guidanceOpen ? (
              <GuidanceModal
                open
                taskId={taskId}
                node={editing}
                onClose={() => setEditing(null)}
                onSaved={detail.refresh}
              />
            ) : null}
            {routingModalOpen ? (
              <RoutingModal
                open
                taskId={taskId}
                node={node}
                onClose={() => setRoutingOpen(false)}
                onSaved={refreshNode}
              />
            ) : null}
            {dispatchModalOpen ? (
              <DispatchModal
                open
                taskId={taskId}
                node={dispatchTarget?.node ?? null}
                onClose={() => setDispatchTarget(null)}
                onSaved={refreshNode}
              />
            ) : null}
            {replanModalOpen ? (
              <ReplanModal
                open
                taskId={taskId}
                node={node}
                onClose={() => setReplanOpen(false)}
                onSaved={onMutated}
              />
            ) : null}
            {counterexampleModalOpen ? (
              <CounterexampleModal
                open
                taskId={taskId}
                node={node}
                evidence={reviewingCe}
                onClose={() => setReviewingCe(null)}
                onSaved={onMutated}
              />
            ) : null}
          </Suspense>
        );
      })()}
    </aside>
  );
}
