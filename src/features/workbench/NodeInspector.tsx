/* Node detail inspector panel shown beside (or below on mobile) the proof tree. */

import { useState } from 'react';
import { errorMessage } from '@/api/client';
import { commands } from '@/api/endpoints';
import type { CountCounterexample, Solvability } from '@/api/types';
import { CopyButton } from '@/components/CopyButton';
import { MarkdownBody } from '@/components/MarkdownPreview';
import { Badge, LeanCode, useConfirm, useToast } from '@/components/ui';
import { formatClock } from '@/core/format';
import { useSession } from '@/core/session';
import {
  CounterexampleModal,
  DispatchModal,
  GuidanceModal,
  ReplanModal,
  RoutingModal,
} from './NodeModals';
import {
  checkLabel,
  counterexampleDispositionMeta,
  difficultyLabel,
  extractVerifiedProof,
  formatLeaseRemaining,
  nodeStatusMeta,
  pauseCategoryLabel,
  type FlatTreeNode,
} from './utils';

const HYPOTHESIS_LABELS: Record<string, string> = {
  added: '新增条件',
  removed: '移除父级条件',
  weakened: '弱化父级条件',
};

export interface NodeInspectorProps {
  taskId: string;
  item: FlatTreeNode | null;
  solvability?: Solvability | null;
  solvabilityTags?: string[] | null;
  canManage: boolean;
  canVerifyDraft: boolean;
  isPlannerNonOwner: boolean;
  onSelectNode: (nodeId: string) => void;
  onOpenDraft: (nodeId: string) => void;
  onMutated: () => void;
}

export function NodeInspector({
  taskId,
  item,
  solvability,
  solvabilityTags,
  canManage,
  canVerifyDraft,
  isPlannerNonOwner,
  onSelectNode,
  onOpenDraft,
  onMutated,
}: NodeInspectorProps) {
  const { client } = useSession();
  const confirm = useConfirm();
  const toast = useToast();

  const [guidanceOpen, setGuidanceOpen] = useState(false);
  const [routingOpen, setRoutingOpen] = useState(false);
  const [dispatchOpen, setDispatchOpen] = useState(false);
  const [replanOpen, setReplanOpen] = useState(false);
  const [reviewingCe, setReviewingCe] = useState<CountCounterexample | null>(null);
  const [releasing, setReleasing] = useState(false);

  if (!item) {
    return (
      <aside className="card wb-inspector" aria-label="节点详检">
        <div className="empty">请从左侧证明树中选择一个节点以查看详情。</div>
      </aside>
    );
  }

  const { node, depth, overflowDepth } = item;
  const status = nodeStatusMeta(node.status);
  const verifiedProof = extractVerifiedProof(node);
  const tags = solvability?.tags?.length ? solvability.tags : solvabilityTags ?? [];
  const canReplanStatus = ['OPEN', 'LEASED', 'NEEDS_REPLAN', 'DECOMPOSED'].includes(node.status);
  const nowMs = Date.now();

  const handleRelease = async () => {
    if (releasing) return;
    const accepted = await confirm({
      title: `强制释放 ${node.node_id} 的租约？`,
      body: (
        <p className="hint">
          当前持有者 <strong className="wb-mono">{node.claimed_by ?? '未知'}</strong> 未提交的进度将被中断，节点将重新变为开放（OPEN）。
        </p>
      ),
      confirmLabel: '确认强制释放',
      cancelLabel: '取消',
      tone: 'danger',
    });
    if (!accepted) return;
    setReleasing(true);
    try {
      await commands.nodeCommand(client, taskId, node.node_id, 'release', {
        reason: 'workbench_force_release',
      });
      toast.show(`已释放 ${node.node_id} 的租约`, { tone: 'success' });
      onMutated();
    } catch (caught) {
      toast.show(errorMessage(caught), { tone: 'error' });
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
              <h3 className="wb-inspector-title wb-mono">{node.node_id}</h3>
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
                L{depth}
                {overflowDepth > 0 ? ` (+${overflowDepth})` : ''}
              </Badge>
              {typeof node.version === 'number' ? <Badge tone="muted">v{node.version}</Badge> : null}
            </div>
          </div>

          {canVerifyDraft ? (
            <button
              type="button"
              className="button button-small button-quiet"
              onClick={() => onOpenDraft(node.node_id)}
            >
              草稿验证
            </button>
          ) : null}
        </div>

        {/* Pause banner */}
        {node.dispatch_paused ? (
          <div className="wb-callout wb-callout-warn" role="status">
            <strong>派发已暂停 · {pauseCategoryLabel(node.pause_category)}</strong>
            <p>{node.pause_reason || '未填写暂停原因'}</p>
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
            {node.claimed_by ? (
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
              node.leaf_check ? `叶子：${checkLabel(node.leaf_check)}` : null,
              node.glue_check ? `胶水：${checkLabel(node.glue_check)}` : null,
              node.contributor ? `贡献者：${node.contributor}` : null,
            ]
              .filter(Boolean)
              .join(' · ') || '—'}
          </dd>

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

          {tags.length ? (
            <>
              <dt>可解性标签</dt>
              <dd className="cluster" style={{ gap: 6 }}>
                {tags.map((tag) => (
                  <Badge key={tag} tone={solvability?.ready === false ? 'pit' : 'muted'}>
                    {tag}
                  </Badge>
                ))}
              </dd>
            </>
          ) : null}
        </dl>

        {/* Planner authoritative guidance */}
        <section className="wb-section" aria-label="权威数学指引">
          <div className="wb-section-bar">
            <h4>权威数学指引</h4>
            <Badge tone="flesh">Planner 权威</Badge>
          </div>
          {node.planner_guidance ? (
            <MarkdownBody source={node.planner_guidance} className="wb-guidance-box" />
          ) : (
            <p className="hint">暂无 Planner 数学指引。</p>
          )}
        </section>

        {/* Planner/Admin action bar */}
        {canManage ? (
          <section className="wb-section" aria-label="Planner 管理操作">
            <div className="wb-section-bar">
              <h4>Planner 管理操作</h4>
            </div>
            <div className="cluster">
              <button type="button" className="button button-small" onClick={() => setGuidanceOpen(true)}>
                {node.planner_guidance ? '编辑/清除指引' : '设置数学指引'}
              </button>
              <button type="button" className="button button-small" onClick={() => setRoutingOpen(true)}>
                调整路由档位
              </button>
              <button type="button" className="button button-small" onClick={() => setDispatchOpen(true)}>
                {node.dispatch_paused ? '恢复派发' : '暂停派发'}
              </button>
              {node.status === 'LEASED' ? (
                <button
                  type="button"
                  className="button button-small button-danger"
                  disabled={releasing}
                  onClick={() => void handleRelease()}
                >
                  {releasing ? '释放中…' : '强制释放租约'}
                </button>
              ) : null}
              {canReplanStatus ? (
                <button type="button" className="button button-small button-quiet" onClick={() => setReplanOpen(true)}>
                  重规划节点
                </button>
              ) : null}
            </div>
          </section>
        ) : isPlannerNonOwner ? (
          <p className="hint">仅任务负责 Planner、协作者或管理员可执行节点管理操作。</p>
        ) : null}

        {/* Frozen statement */}
        <section className="wb-section" aria-label="节点命题">
          <LeanCode code={node.statement || ''} title={`${node.node_id} · 冻结命题`} maxHeight={260} />
        </section>

        {/* Verified proof code if attached */}
        {verifiedProof ? (
          <section className="wb-section" aria-label="已验证证明代码">
            <LeanCode code={verifiedProof} title={`${node.node_id} · 已验证证明`} maxHeight={280} />
          </section>
        ) : null}

        {/* Hypothesis changes */}
        {node.hypothesis_changes?.length ? (
          <section className="wb-section" aria-label="假设变更">
            <div className="wb-section-bar">
              <h4>假设条件变更</h4>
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
        {(node.negative_cache?.length || node.count_counterexamples?.length) ? (
          <section className="wb-section" aria-label="失败历史与计数反例">
            <div className="wb-section-bar">
              <h4>失败历史与反例记录</h4>
              <Badge tone="muted">非权威参考</Badge>
            </div>
            <p className="hint">以下记录来自过往尝试缓存与计数反例报告，仅作非权威参考，仍以 Lean 核验为准。</p>

            {node.negative_cache?.length ? (
              <div className="stack" data-gap="sm">
                {node.negative_cache.map((entry, idx) => {
                  const attempts = typeof entry.attempts === 'number' ? ` · ${entry.attempts} 次` : '';
                  return (
                    <div key={`${entry.failure_class}-${entry.strategy_fingerprint}-${idx}`} className="wb-subcard">
                      <div className="cluster" style={{ justifyContent: 'space-between' }}>
                        <Badge tone="pit">{entry.failure_class}</Badge>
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

            {node.count_counterexamples?.length ? (
              <div className="stack" data-gap="sm">
                {node.count_counterexamples.map((ce) => {
                  const disp = counterexampleDispositionMeta(ce.disposition);
                  return (
                    <div key={ce.failure_id} className="wb-subcard">
                      <div className="cluster" style={{ justifyContent: 'space-between' }}>
                        <span className="wb-mono">反例 #{ce.failure_id}</span>
                        <Badge tone={disp.tone}>{disp.label}</Badge>
                      </div>
                      <p className="wb-mono wb-ce-line">{ce.instance}</p>
                      <p className="hint">
                        左界 {ce.lhs_lower_bound} &gt; 右界 {ce.rhs_upper_bound} · 复现：
                        <code className="wb-mono">{ce.reproduction}</code>
                      </p>
                      {ce.review_note ? (
                        <p className="hint">
                          复核：{ce.reviewed_by ? `${ce.reviewed_by} · ` : ''}
                          {ce.review_note}
                        </p>
                      ) : null}
                      {canManage && ce.disposition === 'PENDING' && node.status !== 'PRUNED' ? (
                        <div>
                          <button
                            type="button"
                            className="button button-small button-quiet"
                            onClick={() => setReviewingCe(ce)}
                          >
                            复核反例
                          </button>
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            ) : null}
          </section>
        ) : null}
      </div>

      {/* Action modals */}
      <GuidanceModal
        open={guidanceOpen}
        taskId={taskId}
        node={node}
        onClose={() => setGuidanceOpen(false)}
        onSaved={onMutated}
      />
      <RoutingModal
        open={routingOpen}
        taskId={taskId}
        node={node}
        onClose={() => setRoutingOpen(false)}
        onSaved={onMutated}
      />
      <DispatchModal
        open={dispatchOpen}
        taskId={taskId}
        node={node}
        onClose={() => setDispatchOpen(false)}
        onSaved={onMutated}
      />
      <ReplanModal
        open={replanOpen}
        taskId={taskId}
        node={node}
        onClose={() => setReplanOpen(false)}
        onSaved={onMutated}
      />
      <CounterexampleModal
        open={Boolean(reviewingCe)}
        taskId={taskId}
        node={node}
        evidence={reviewingCe}
        onClose={() => setReviewingCe(null)}
        onSaved={onMutated}
      />
    </aside>
  );
}
