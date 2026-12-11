/* One proof node card: status, lease countdown, statement, evidence, planner actions. */

import { useState } from 'react';
import { useApi } from '@/core/session';
import { commands } from '@/api/endpoints';
import { checkVerificationResult, errorMessage } from '@/api/client';
import { useUI } from '@/core/ui';
import { Badge } from '@/components/Tile';
import { LeanBlock } from '@/components/LeanBlock';
import { MarkdownBody } from '@/components/MarkdownPreview';
import { SPINE_RAIL_COLORS, SPINE_STATUS_COLORS, type SpineLayout } from './spine';
import type { NodeRow } from './types';

const CHECK_LABELS: Record<string, string> = {
  LEAN_CHECKED: 'Lean 已核验',
  MOCK_CHECKED: 'Mock 已检查',
  UNVERIFIED: '待证明',
  COUNTEREXAMPLE_REPORTED: '反例待复核',
  COUNTEREXAMPLE_CONFIRMED: '反例已确认',
  PRUNED: '已撤下',
};

export function checkLabel(check: string | null | undefined, kind: string): string {
  if (!check) return '';
  const label = CHECK_LABELS[check] || check;
  return `${kind} · ${label}`;
}

function routingBadges(node: NodeRow): string[] {
  const difficulty = {
    hard: '攻坚 hard',
    normal: '常规 normal',
    chore: '打杂 chore',
  }[node.difficulty || 'normal'] || node.difficulty || '';
  const badges = [difficulty];
  if (node.min_tier) badges.push(`≥${node.min_tier}`);
  return badges.filter(Boolean);
}

const HYPOTHESIS_LABELS: Record<string, string> = {
  added: '新增条件',
  removed: '移除父级条件',
  weakened: '弱化父级条件',
};

export type NodeCardMode = 'classic' | 'spine';

export interface NodeCardProps {
  node: NodeRow;
  depth: number;
  canManage: boolean;
  taskId: string;
  nowSeconds: number;
  activeLease: boolean;
  onGuidance: (node: NodeRow) => void;
  onChanged: () => void;
  registerRef: (nodeId: string, element: HTMLDetailsElement | null) => void;
  visible: boolean;
  children?: React.ReactNode;
  /** `spine` renders a flat row with a fixed gutter instead of nested cards (#69). */
  mode?: NodeCardMode;
  /** Spine layout for this row's depth (required in spine mode). */
  spine?: SpineLayout;
  /** Controlled open state (spine mode). */
  open?: boolean;
  hasChildren?: boolean;
  onToggle?: (open: boolean) => void;
  /** True while this row belongs to the highlighted ancestor path. */
  onPath?: boolean;
  /** Pointer/focus enter-leave, used by the spine path highlight. */
  onHover?: (hovering: boolean) => void;
}

export function NodeCard({
  node,
  depth,
  canManage,
  taskId,
  nowSeconds,
  activeLease,
  onGuidance,
  onChanged,
  registerRef,
  visible,
  children,
  mode = 'classic',
  spine,
  open = false,
  hasChildren = false,
  onToggle,
  onPath = false,
  onHover,
}: NodeCardProps) {
  const api = useApi();
  const { toast, prompt, confirm, setStatus } = useUI();
  const [busy, setBusy] = useState(false);
  const isSpine = mode === 'spine';

  const leaseRemaining = node.lease_expires_at
    ? Math.max(0, Math.ceil(node.lease_expires_at - nowSeconds))
    : 0;

  const run = async (action: () => Promise<unknown>, success: string) => {
    if (busy) return;
    setBusy(true);
    try {
      const result = await action();
      checkVerificationResult(result);
      toast(success);
      onChanged();
    } catch (error) {
      setStatus(errorMessage(error));
    } finally {
      setBusy(false);
    }
  };

  const saveRouting = async () => {
    const result = await prompt({
      title: '调整节点分级',
      body: `节点：${node.node_id}`,
      confirmLabel: '保存分级',
      fields: [
        {
          name: 'difficulty',
          label: '节点难度',
          type: 'select',
          value: node.difficulty || 'normal',
          options: [
            ['hard', '攻坚 hard'],
            ['normal', '常规 normal'],
            ['chore', '打杂 chore'],
          ],
        },
        {
          name: 'min_tier',
          label: '最低模型档位',
          type: 'select',
          value: node.min_tier || '',
          options: [
            ['', '不限（清除）'],
            ['S', '≥S 前沿'],
            ['A', '≥A 强力'],
            ['B', '≥B 标准'],
            ['C', '≥C 基础'],
          ],
        },
      ],
    });
    if (!result) return;
    await run(
      () =>
        commands.nodeCommand(api, taskId, node.node_id, 'routing', {
          difficulty: result.difficulty,
          min_tier: result.min_tier,
        }),
      '节点分级已保存',
    );
  };

  const releaseLease = async () => {
    const ok = await confirm(
      '强制释放租约',
      `确定释放 ${node.node_id} 的当前租约？持有者未提交的进度将中断。`,
      { confirmLabel: '释放租约', danger: true },
    );
    if (!ok) return;
    await run(() => commands.nodeCommand(api, taskId, node.node_id, 'release', {}), '租约已释放');
  };

  const reviewCounterexample = async (evidenceId: number, decision: 'confirm' | 'dismiss') => {
    const result = await prompt({
      title:
        decision === 'confirm' ? `确认计数反例 #${evidenceId}` : `驳回计数反例 #${evidenceId}`,
      body: decision === 'confirm' ? '确认后将停止该版本节点派发。' : '请说明驳回该反例的理由。',
      confirmLabel: decision === 'confirm' ? '确认并停止派发' : '驳回反例',
      danger: decision === 'confirm',
      fields: [
        {
          name: 'note',
          label: decision === 'confirm' ? '复算结果' : '驳回理由',
          type: 'textarea',
          required: true,
        },
      ],
    });
    if (!result) return;
    await run(
      () =>
        commands.nodeCommand(api, taskId, node.node_id, 'review-count-counterexample', {
          failure_id: evidenceId,
          decision,
          review_note: result.note,
        }),
      decision === 'confirm' ? '已确认计数反例' : '已驳回计数反例',
    );
  };

  const titleRow = (
    <div className="node-title-row">
      <strong className="node-id" title={node.node_id}>
        {node.node_id}
        {node.dispatch_paused
          ? ` · 派发暂停（${node.pause_reason || node.pause_category}）`
          : ''}
      </strong>
    </div>
  );

  const metaFlow = (
    <div className="node-meta-flow">
      <Badge
        tone={
          node.status === 'NEEDS_REPLAN'
            ? 'warn'
            : node.status === 'VERIFIED'
              ? 'ok'
              : undefined
        }
      >
        <span className={`status-pill${node.status === 'NEEDS_REPLAN' ? ' alert' : node.status === 'VERIFIED' ? ' verified' : ''}`}>
          {node.status}
        </span>
      </Badge>
      {routingBadges(node).map((text) => (
        <span className="node-meta-item" key={text}>
          {text}
        </span>
      ))}
      {isSpine ? (
        <span className="node-depth" title={`层级 ${depth}`}>{`L${depth}`}</span>
      ) : null}
      {node.glue_check ? (
        <span className="node-meta-item">{checkLabel(node.glue_check, '合并证明')}</span>
      ) : null}
      {node.leaf_check ? (
        <span className="node-meta-item">{checkLabel(node.leaf_check, '叶子证明')}</span>
      ) : null}
      {depth ? (
        <span className="node-meta-item node-parent-ref">{`父节点 ${node.parent_node_id}`}</span>
      ) : null}
      {activeLease && node.claimed_by ? (
        <span className="node-lease" title={`证明中 · ${node.claimed_by}`}>
          <b>证明中</b>
          <span className="node-agent">{node.claimed_by}</span>
          <time data-expiry={node.lease_expires_at ?? undefined}>
            {`${Math.floor(leaseRemaining / 60)}:${String(leaseRemaining % 60).padStart(2, '0')}`}
          </time>
        </span>
      ) : (
        <span className="unleased">无活跃租约</span>
      )}
    </div>
  );

  const spineLayer = isSpine && spine ? (
    <span className="node-spine" aria-hidden="true">
      {spine.hasTrunk ? (
        <span
          className="spine-rail trunk"
          style={{ left: spine.trunkX }}
          title={`更深的层级已折叠到主干`}
        />
      ) : null}
      {spine.rails.map((x, index) => (
        <span
          key={index}
          className="spine-rail"
          style={{ left: x, background: SPINE_RAIL_COLORS[index % SPINE_RAIL_COLORS.length] }}
        />
      ))}
      {depth > 0 ? (
        <span
          className="spine-branch"
          style={{ left: spine.branchX, width: `calc(var(--spine-gutter) - ${spine.branchX}px)` }}
        />
      ) : null}
      {hasChildren && open ? <span className="spine-rail self" style={{ left: spine.selfX }} /> : null}
    </span>
  ) : null;

  return (
    <details
      className={`proof-node${activeLease ? ' in-proof' : ''}${isSpine ? ' spine-node' : ''}${onPath ? ' on-path' : ''}`}
      data-id={node.node_id}
      data-status={node.status}
      data-depth={String(depth)}
      style={
        isSpine
          ? {
              ['--d' as string]: depth,
              ['--status-color' as string]: SPINE_STATUS_COLORS[node.status] || 'var(--field-border)',
            }
          : { ['--depth' as string]: Math.min(depth, 6) }
      }
      open={isSpine ? open : depth === 0}
      onToggle={
        isSpine
          ? (event) => onToggle?.(event.currentTarget.open)
          : undefined
      }
      hidden={!visible}
      ref={(element) => registerRef(node.node_id, element)}
      onPointerEnter={onHover ? () => onHover(true) : undefined}
      onPointerLeave={onHover ? () => onHover(false) : undefined}
      onFocus={onHover ? () => onHover(true) : undefined}
      onBlur={onHover ? () => onHover(false) : undefined}
    >
      <summary>
        {isSpine ? (
          <>
            {spineLayer}
            <div className="node-head">
              {titleRow}
              {metaFlow}
            </div>
          </>
        ) : (
          <>
            {titleRow}
            {metaFlow}
          </>
        )}
      </summary>
      <div className="node-body">
        <LeanBlock title="节点命题（Lean 4）" source={node.statement || ''} defaultOpen />
        {(node.hypothesis_changes || []).map((change, index) => {
          const condition =
            change.before && change.after
              ? `${change.before} → ${change.after}`
              : change.before || change.after || '';
          return (
            <div key={index}>
              <p className="alert">{HYPOTHESIS_LABELS[change.kind] || change.kind}</p>
              <pre>{condition}</pre>
              {change.generalization_reason ? (
                <p>{`有意泛化 · ${change.generalization_reason}`}</p>
              ) : null}
            </div>
          );
        })}
        {(node.count_counterexamples || []).map((evidence) => {
          const disposition =
            { PENDING: '待复核', CONFIRMED: '已确认', DISMISSED: '已驳回' }[evidence.disposition] ||
            evidence.disposition;
          return (
            <details key={evidence.failure_id}>
              <summary>{`计数反例 #${evidence.failure_id} · 版本 ${node.version ?? ''} · ${disposition}`}</summary>
              <pre>{evidence.instance}</pre>
              <p>{`左侧下界 ${evidence.lhs_lower_bound} > 右侧上界 ${evidence.rhs_upper_bound}`}</p>
              <pre>{evidence.reproduction}</pre>
              {evidence.review_note ? (
                <p>{`${evidence.reviewed_by || ''} · ${evidence.review_note}`}</p>
              ) : null}
              {canManage && evidence.disposition === 'PENDING' && node.leaf_check && node.status !== 'PRUNED' ? (
                <div className="row">
                  {node.status !== 'VERIFIED' ? (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void reviewCounterexample(evidence.failure_id, 'confirm')}
                    >
                      确认并停止派发
                    </button>
                  ) : null}
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void reviewCounterexample(evidence.failure_id, 'dismiss')}
                  >
                    驳回反例
                  </button>
                </div>
              ) : null}
            </details>
          );
        })}
        {node.depends_on?.length ? (
          <div className="row">
            依赖节点
            {node.depends_on.map((dep) => (
              <Badge key={dep}>{dep}</Badge>
            ))}
          </div>
        ) : null}
        {node.status === 'VERIFIED' && node.contributor ? (
          <Badge>{`贡献者 · ${node.contributor}`}</Badge>
        ) : null}
        {node.planner_guidance ? (
          <div className="workbench-guidance">
            <strong>Planner 指导意见</strong>
            <MarkdownBody source={node.planner_guidance} />
          </div>
        ) : null}
        {activeLease && node.claimed_by ? (
          <p className="node-lease-detail">
            {[node.claimed_by, node.model_id === 'unknown' ? node.model_family : node.model_id, node.harness]
              .filter(Boolean)
              .join(' · ')}
          </p>
        ) : null}
        {canManage && !['VERIFIED', 'PRUNED'].includes(node.status) ? (
          <div className="row">
            <button type="button" onClick={() => onGuidance(node)}>
              设置指导
            </button>
            {node.status === 'OPEN' ? (
              <button type="button" disabled={busy} onClick={() => void saveRouting()}>
                调整分级
              </button>
            ) : null}
            {node.status === 'LEASED' ? (
              <button type="button" disabled={busy} onClick={() => void releaseLease()}>
                强制释放
              </button>
            ) : null}
          </div>
        ) : null}
        {isSpine ? null : children}
      </div>
    </details>
  );
}
