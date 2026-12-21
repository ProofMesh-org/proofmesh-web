/* #725 E2: research project workspace.
 *
 * Ties the read-only project entry (PR #122) to the member's actual flow:
 * discover the project → see claimable/open work → learn how to claim via the
 * MCP client → inspect progress & evidence → review or retract closeout
 * deliveries through the Host's research-closeout ledger (engine PR #834).
 *
 * The page never claims work on the member's behalf, never fabricates a
 * "claimable count" and hides nothing when a dependency is unavailable: the
 * project catalogue, task summaries and closeout ledger each degrade on their
 * own with a retryable notice.
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { projectApi } from '@/api/config';
import { MemberProjects } from '@/features/research/MemberProjects';
import { ApiError, errorMessage } from '@/api/client';
import { commands, reads } from '@/api/endpoints';
import type {
  CloseoutDeliveryDecisionAction,
  CloseoutDeliveryDecisionBody,
  CloseoutDeliveryListResponse,
  CloseoutDeliveryRecord,
  ExplorationFeed,
  ExplorationOrder,
  ResearchProject,
  ResearchProjectCatalog,
  ResearchProjectTaskBinding,
  TaskDetail,
} from '@/api/types';
import { Badge } from '@/components/ui';
import { formatClock, formatInteger } from '@/core/format';
import { useQuery } from '@/core/hooks';
import { useSession } from '@/core/session';
import {
  describeResearchProjectError,
  fetchResearchProjectCatalog,
} from '@/features/research/catalog';
import { WorkbenchAuthGate } from '@/features/workbench/AuthGate';
import { isVerifierOnlyRoles, stripUntrustedDelimiter } from '@/features/workbench/utils';

const EXPLORATION_PAGE_LIMIT = 50;
const DIRECTION_PREVIEW_LIMIT = 240;

const CLOSEOUT_STATUS_LABEL: Record<string, string> = {
  delivered_pending_review: '待复核',
  accepted: '已通过',
  repair: '退修',
  disputed: '争议',
  retracted: '已撤回',
};

const DECISION_LABEL: Record<CloseoutDeliveryDecisionAction, string> = {
  accepted: '通过',
  repair: '退修',
  disputed: '争议',
  retracted: '撤回',
};

function closeoutStatusLabel(status: string): string {
  return CLOSEOUT_STATUS_LABEL[status] ?? status;
}

function taskStatusLabel(status: string | undefined): string {
  if (status === 'ACTIVE') return '进行中';
  if (status === 'MERGED') return '已合并';
  if (status === 'PAUSED') return '已暂停';
  if (status === 'ARCHIVED') return '已归档';
  return status || '状态未知';
}

/** Actions the Host ledger allows from the current status for a non-author. */
function reviewActionsFor(status: string): CloseoutDeliveryDecisionAction[] {
  if (status === 'delivered_pending_review') return ['accepted', 'repair', 'disputed'];
  if (status === 'disputed') return ['accepted', 'repair'];
  if (status === 'repair') return ['disputed'];
  return [];
}

function retractAllowedFor(status: string): boolean {
  return status === 'delivered_pending_review' || status === 'repair' || status === 'disputed';
}

function canReviewDelivery(
  delivery: CloseoutDeliveryRecord,
  memberId: string | null,
  isAuthorizedRole: boolean,
): boolean {
  if (memberId === null || delivery.member_id === memberId) return false;
  if (typeof delivery.can_review === 'boolean') return delivery.can_review;
  if (delivery.assigned_reviewer && delivery.assigned_reviewer === memberId) return true;
  return isAuthorizedRole;
}

function closeoutDegradedMessage(error: unknown): string {
  if (error instanceof ApiError && (error.status === 404 || error.status === 503)) {
    return 'Host 未开启 research-closeout 路由组或复核服务暂不可用（可改按 MCP/HTTP 流程留痕并等待维护者启用）。';
  }
  return errorMessage(error);
}

function explorationDegradedMessage(error: unknown): string {
  if (error instanceof ApiError && (error.status === 404 || error.status === 503)) {
    return '当前 Host 未提供探索工单 REST 接口或兼容探索上游暂不可用；可通过客户端 MCP 工具 list_exploration 查询。';
  }
  return errorMessage(error);
}

function DirectionText({ value }: { value: string }) {
  const plain = stripUntrustedDelimiter(value).trim();
  if (plain.length <= DIRECTION_PREVIEW_LIMIT) {
    return <span>{plain || '（无方向说明）'}</span>;
  }
  return (
    <details style={{ display: 'inline' }}>
      <summary style={{ cursor: 'pointer', display: 'inline' }}>
        {plain.slice(0, DIRECTION_PREVIEW_LIMIT)}…（展开全文）
      </summary>
      <p className="wb-note-body" style={{ marginTop: '0.25rem', whiteSpace: 'pre-wrap' }}>
        {plain}
      </p>
    </details>
  );
}

function assignmentLabel(order: ExplorationOrder, memberId: string | null): string | null {
  if (order.assigned_to) {
    return memberId !== null && order.assigned_to === memberId
      ? '分配给你'
      : `已定向分配给 ${order.assigned_to}`;
  }
  return order.status === 'OPEN' ? '公开' : null;
}

/** Computes the same-task subtree closure of `node_scope` using `parent_node_id`. */
function computeScopedNodeIds(
  roots: string[],
  nodes: ReadonlyArray<{ node_id: string; parent_node_id: string | null }>,
): Set<string> {
  const childrenByParent = new Map<string, string[]>();
  for (const node of nodes) {
    if (node.parent_node_id === null) continue;
    const list = childrenByParent.get(node.parent_node_id);
    if (list) list.push(node.node_id);
    else childrenByParent.set(node.parent_node_id, [node.node_id]);
  }
  const allowed = new Set<string>(roots);
  const stack = [...allowed];
  while (stack.length > 0) {
    const current = stack.pop()!;
    const children = childrenByParent.get(current);
    if (!children) continue;
    for (const childId of children) {
      if (!allowed.has(childId)) {
        allowed.add(childId);
        stack.push(childId);
      }
    }
  }
  return allowed;
}

function CloseoutDeliveryRow({
  delivery,
  memberId,
  isAuthorizedReviewer,
  writesAllowed,
  busyKey,
  onDecide,
}: {
  delivery: CloseoutDeliveryRecord;
  memberId: string | null;
  isAuthorizedReviewer: boolean;
  writesAllowed: boolean;
  busyKey: string | null;
  onDecide: (delivery: CloseoutDeliveryRecord, action: CloseoutDeliveryDecisionAction) => void;
}) {
  const isAuthor = memberId !== null && delivery.member_id === memberId;
  const canReview = canReviewDelivery(delivery, memberId, isAuthorizedReviewer);
  const actions = isAuthor
    ? retractAllowedFor(delivery.status)
      ? (['retracted'] as CloseoutDeliveryDecisionAction[])
      : []
    : canReview
      ? reviewActionsFor(delivery.status)
      : [];
  return (
    <li className="cluster" style={{ flexWrap: 'wrap', alignItems: 'center', gap: '0.5rem' }}>
      <Badge>{closeoutStatusLabel(delivery.status)}</Badge>
      <span>
        交付 #{delivery.delivery_id} · <strong>{delivery.member_id}</strong> · work {delivery.work_id} · epoch{' '}
        {delivery.epoch}
      </span>
      <span className="hint">
        {delivery.attempt_purpose} · v{delivery.target_version} · <DirectionText value={delivery.direction} /> ·{' '}
        {formatClock(delivery.updated_at)}
      </span>
      {!writesAllowed || memberId === null ? null : !isAuthor && !canReview ? (
        <span className="hint">需授权复核角色或指定复核者处理</span>
      ) : actions.length === 0 ? (
        <span className="hint">{isAuthor ? '当前状态不可撤回' : '当前状态不可再复核'}</span>
      ) : (
        actions.map((action) => (
          <button
            key={action}
            type="button"
            className="button button-small"
            disabled={busyKey?.startsWith(`${delivery.delivery_id}:`) ?? false}
            onClick={() => onDecide(delivery, action)}
          >
            {DECISION_LABEL[action]}
          </button>
        ))
      )}
      {writesAllowed && isAuthor ? <span className="hint">本人交付，不能自审</span> : null}
      {writesAllowed && !isAuthor && canReview && actions.length ? (
        <span className="hint">已获授权复核</span>
      ) : null}
    </li>
  );
}

function TaskWorkbenchSection({
  project,
  binding,
}: {
  project: ResearchProject;
  binding: ResearchProjectTaskBinding;
}) {
  const session = useSession();
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [pagedCloseout, setPagedCloseout] = useState<{
    base: CloseoutDeliveryListResponse;
    deliveries: CloseoutDeliveryRecord[];
    hasMore: boolean;
    nextCursor: number | null;
  } | null>(null);
  const [loadingMoreFor, setLoadingMoreFor] = useState<CloseoutDeliveryListResponse | null>(null);
  const [loadMoreError, setLoadMoreError] = useState<{
    base: CloseoutDeliveryListResponse;
    message: string;
  } | null>(null);
  const closeoutBaseRef = useRef<CloseoutDeliveryListResponse | null>(null);
  const allowsExploration = binding.allowed_work_types.includes('exploration');
  const allowsProof = binding.allowed_work_types.includes('proof');
  const claimableByPolicy = project.status === 'active' && binding.enabled;
  const hasNodeScope = binding.node_scope.length > 0;
  const nodeScopeRoots = useMemo(
    () => (hasNodeScope ? new Set(binding.node_scope) : null),
    [hasNodeScope, binding.node_scope],
  );
  const isAuthorizedReviewer = session.isPlanner || session.isAdmin;

  const taskQuery = useQuery<TaskDetail>({
    key: session.connected
      ? `project-workbench:task:${binding.task_id}:${session.authEpoch}`
      : null,
    enabled: session.connected,
    fetcher: (signal) => reads.taskSummary(session.client, binding.task_id, signal),
  });
  const explorationsQuery = useQuery<ExplorationFeed>({
    key:
      session.connected && allowsExploration
        ? `project-workbench:explorations:${binding.task_id}:${session.authEpoch}`
        : null,
    enabled: session.connected && allowsExploration,
    fetcher: (signal) =>
      reads.taskExplorations(session.client, binding.task_id, { limit: EXPLORATION_PAGE_LIMIT }, signal),
  });
  const closeoutQuery = useQuery<CloseoutDeliveryListResponse>({
    key: session.connected
      ? `project-workbench:closeout:${project.project_id}:${binding.task_id}:${session.authEpoch}`
      : null,
    enabled: session.connected,
    fetcher: (signal) =>
      reads.researchCloseoutDeliveries(
        session.client,
        { project_id: project.project_id, task_id: binding.task_id },
        signal,
      ),
  });

  const task = taskQuery.data?.task_id === binding.task_id ? taskQuery.data : null;
  const scopedNodeSet = useMemo(
    () => (hasNodeScope && task ? computeScopedNodeIds(binding.node_scope, task.nodes) : null),
    [hasNodeScope, binding.node_scope, task],
  );
  const openNodes = useMemo(
    () => (task?.nodes ?? []).filter((node) => node.status === 'OPEN'),
    [task],
  );
  const scopedOpenNodes = useMemo(
    () => (scopedNodeSet ? openNodes.filter((node) => scopedNodeSet.has(node.node_id)) : openNodes),
    [openNodes, scopedNodeSet],
  );
  const omittedOpenNodeCount = openNodes.length - scopedOpenNodes.length;
  const pausedNodes = useMemo(
    () =>
      (task?.nodes ?? []).filter(
        (node) => node.dispatch_paused || Boolean(node.pause_reason) || Boolean(node.pause_category),
      ),
    [task],
  );
  const explorationOrders = explorationsQuery.data?.orders ?? [];
  const explorationDelimiter = explorationsQuery.data?.untrusted_data_delimiter;
  const nodeCounts = useMemo(() => {
    const nodes = task?.nodes ?? [];
    return {
      verified: nodes.filter((node) => node.status === 'VERIFIED').length,
      leased: nodes.filter((node) => node.status === 'LEASED').length,
      total: nodes.length,
    };
  }, [task]);

  closeoutBaseRef.current = closeoutQuery.data;
  const activePaged =
    pagedCloseout && pagedCloseout.base === closeoutQuery.data ? pagedCloseout : null;
  const deliveries = activePaged ? activePaged.deliveries : (closeoutQuery.data?.deliveries ?? []);
  const hasMoreDeliveries = activePaged
    ? activePaged.hasMore
    : Boolean(closeoutQuery.data?.has_more);
  const nextDeliveryCursor = activePaged
    ? activePaged.nextCursor
    : (closeoutQuery.data?.next_after_delivery_id ?? null);
  const truncatedDeliveries = Boolean(closeoutQuery.data?.truncated);
  const loadingMoreDeliveries =
    loadingMoreFor !== null && loadingMoreFor === closeoutQuery.data;
  const activeLoadMoreError =
    loadMoreError && loadMoreError.base === closeoutQuery.data ? loadMoreError.message : null;

  const loadMoreDeliveries = async () => {
    const base = closeoutQuery.data;
    if (!base || nextDeliveryCursor === null || loadingMoreDeliveries) return;
    const cursor = nextDeliveryCursor;
    const existing = deliveries;
    setLoadingMoreFor(base);
    setLoadMoreError(null);
    try {
      const next = await reads.researchCloseoutDeliveries(session.client, {
        project_id: project.project_id,
        task_id: binding.task_id,
        after_delivery_id: cursor,
      });
      if (closeoutBaseRef.current !== base) return;
      const seen = new Set(existing.map((item) => item.delivery_id));
      const merged = [...existing];
      for (const item of next.deliveries) {
        if (!seen.has(item.delivery_id)) {
          seen.add(item.delivery_id);
          merged.push(item);
        }
      }
      const rawNextCursor = next.next_after_delivery_id ?? null;
      const advancingCursor =
        next.has_more && rawNextCursor !== null && rawNextCursor > cursor ? rawNextCursor : null;
      setPagedCloseout({
        base,
        deliveries: merged,
        hasMore: Boolean(next.has_more),
        nextCursor: advancingCursor,
      });
    } catch (error) {
      if (closeoutBaseRef.current !== base) return;
      setLoadMoreError({ base, message: errorMessage(error) });
    } finally {
      setLoadingMoreFor((current) => (current === base ? null : current));
    }
  };

  const decide = async (delivery: CloseoutDeliveryRecord, action: CloseoutDeliveryDecisionAction) => {
    const prefix = `${delivery.delivery_id}:`;
    if (!session.memberId || !claimableByPolicy || busyKey?.startsWith(prefix)) return;
    const key = `${prefix}${action}`;
    setBusyKey(key);
    setActionError(null);
    try {
      const body: CloseoutDeliveryDecisionBody = {
        delivery_id: delivery.delivery_id,
        epoch: delivery.epoch,
        action,
        expected_status: delivery.status,
        ...(typeof delivery.review_version === 'number'
          ? { expected_review_version: delivery.review_version }
          : {}),
      };
      await commands.researchCloseoutDecision(session.client, body);
      closeoutQuery.refresh();
    } catch (error) {
      setActionError(errorMessage(error));
    } finally {
      setBusyKey((current) => (current === key ? null : current));
    }
  };

  return (
    <section className="card" aria-label={`项目任务 ${binding.task_id}`}>
      <div className="cluster" style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
        <div className="cluster" style={{ flexWrap: 'wrap' }}>
          <h2>{binding.task_id}</h2>
          <Badge>{binding.enabled ? '绑定已启用' : '绑定未启用'}</Badge>
          <Badge>{binding.allowed_work_types.join(' / ') || '工作类型未说明'}</Badge>
          <Badge>
            {binding.node_scope.length ? `节点范围 ${binding.node_scope.join(', ')}` : '整题范围'}
          </Badge>
          <Badge>并发上限 {binding.max_concurrent}</Badge>
        </div>
        <Link
          className="button button-small"
          to={`/workbench/${encodeURIComponent(binding.task_id)}`}
        >
          打开任务工作台
        </Link>
      </div>

      {taskQuery.error ? (
        <div role="alert" className="stack" data-gap="xs">
          <p>任务服务暂不可用：{errorMessage(taskQuery.error)}</p>
          <button type="button" className="button button-small" onClick={() => taskQuery.refresh()}>
            重试读取任务
          </button>
        </div>
      ) : null}
      {!taskQuery.error && !task && taskQuery.loading ? <p>正在读取任务摘要…</p> : null}
      {!taskQuery.error && !task && !taskQuery.loading ? (
        <p className="hint">任务摘要尚未加载；该任务可能尚未开放或超出当前身份可见范围。</p>
      ) : null}

      {task ? (
        <div className="stack" data-gap="sm">
          <div className="cluster" style={{ flexWrap: 'wrap' }}>
            <Badge>{taskStatusLabel(task.status)}</Badge>
            {!task.dispatch_enabled || task.catalogue_paused ? (
              <Badge>派发已暂停</Badge>
            ) : (
              <Badge>派发开启</Badge>
            )}
            <span className="hint">
              已验证叶节点 {nodeCounts.verified} · 开放节点 {openNodes.length} · 租约中{' '}
              {nodeCounts.leased} · 节点总数 {nodeCounts.total}
            </span>
          </div>

          <div className="stack" data-gap="xs">
            <h3>可做工作（证明节点）</h3>
            {!allowsProof ? (
              <p className="hint">
                当前项目绑定未允许证明节点领取（<code>allowed_work_types</code> 未包含 <code>proof</code>
                ）。请仅在上方/下方允许的探索工单范围内参与，或前往任务工作台查看证明树。
              </p>
            ) : (
              <>
                <p className="hint">
                  可领数：未知（以任务页和当前身份为准）。下面只列出服务端返回的 OPEN 节点，不代表当前身份一定能领取。
                </p>
                {scopedOpenNodes.length === 0 ? (
                  <p className="hint">
                    {omittedOpenNodeCount > 0
                      ? `当前项目节点范围内没有 OPEN 状态的叶节点（另有 ${omittedOpenNodeCount} 个开放节点超出 node_scope 子树范围已省略）。`
                      : '当前没有 OPEN 状态的叶节点；可能已全部领取、验证或需要重规划。'}
                  </p>
                ) : (
                  <ul>
                    {scopedOpenNodes.slice(0, 20).map((node) => (
                      <li key={node.node_id}>
                        <code>{node.node_id}</code> · {node.statement}
                        <span className="hint">
                          {' '}
                          · 难度 {node.difficulty ?? '未知'} · 最低档位 {node.min_tier ?? '未知'}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
                {scopedOpenNodes.length > 20 ? (
                  <p className="hint">
                    仅显示前 20 个开放节点（共 {scopedOpenNodes.length} 个），完整列表请打开任务工作台。
                  </p>
                ) : null}
                {omittedOpenNodeCount > 0 && scopedOpenNodes.length > 0 ? (
                  <p className="hint">已省略 {omittedOpenNodeCount} 个超出当前 node_scope 子树范围的开放节点。</p>
                ) : null}
                {pausedNodes.length ? (
                  <div className="stack" data-gap="xs">
                    <h4>暂停/阻塞</h4>
                    <ul>
                      {pausedNodes.slice(0, 10).map((node) => (
                        <li key={node.node_id}>
                          <code>{node.node_id}</code> · {node.pause_reason || node.pause_category || '派发已暂停'}
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}
                {!claimableByPolicy ? (
                  <p className="hint">当前项目已暂停/归档或该绑定未启用，停止新领取。</p>
                ) : hasNodeScope ? (
                  <p className="hint">
                    领取方式：当前为子树范围绑定，请勿使用整题自动领取；请通过客户端 MCP 工具{' '}
                    <code>claim_node</code>（<code>node_id</code> 须位于 <code>node_scope</code> 所列节点或其同任务后代子树内）定向领取，租约与资格由 Host 校验。
                  </p>
                ) : (
                  <p className="hint">
                    领取方式：网页不代领、不启动模型。用客户端 MCP 工具 <code>claim_next_node</code>（task_ids=[
                    {binding.task_id}]）或 <code>claim_node</code>（node_id=上述开放节点）领取，租约、预算与资格由 Host
                    校验；未登录或角色受限时不会显示可领状态。
                  </p>
                )}
              </>
            )}
          </div>

          <div className="stack" data-gap="xs">
            <h3>进度与证据</h3>
            <div className="cluster" style={{ flexWrap: 'wrap' }}>
              <Link
                className="button button-small"
                to={`/workbench/${encodeURIComponent(binding.task_id)}`}
              >
                证明树与节点
              </Link>
              <Link
                className="button button-small"
                to={`/workbench/${encodeURIComponent(binding.task_id)}?tab=explorations`}
              >
                探索工单与事件
              </Link>
              <Link
                className="button button-small"
                to={`/workbench/${encodeURIComponent(binding.task_id)}?tab=notes`}
              >
                任务笔记
              </Link>
              <Link
                className="button button-small"
                to={`/workbench/${encodeURIComponent(binding.task_id)}?tab=merged`}
              >
                合并证明
              </Link>
            </div>
            <p className="hint">
              任务工作台内可切换证明树、笔记、探索工单、核验与合并证明等标签；网页不缓存交付证据，读取结果以 Host
              返回为准。
            </p>
          </div>
        </div>
      ) : null}

      {allowsExploration ? (
        <div className="stack" data-gap="xs">
          <h3>探索工单（Researcher）</h3>
          <p className="hint">
            可领数：未知（以下仅列出服务端返回的探索工单，最多前 {EXPLORATION_PAGE_LIMIT} 条；实际是否可领取由 Host
            按当前身份、模型档位、租约与 <code>tools/list</code> 权限校验）。
          </p>
          {explorationsQuery.error ? (
            <div role="status" className="stack" data-gap="xs">
              <p>探索工单服务暂不可用：{explorationDegradedMessage(explorationsQuery.error)}</p>
              <button
                type="button"
                className="button button-small"
                onClick={() => explorationsQuery.refresh()}
              >
                重试读取探索工单
              </button>
            </div>
          ) : null}
          {!explorationsQuery.error && explorationsQuery.loading && !explorationsQuery.data ? (
            <p>正在读取探索工单…</p>
          ) : null}
          {!explorationsQuery.error && explorationsQuery.data ? (
            explorationOrders.length === 0 ? (
              <p className="hint">该任务当前暂无可见的探索工单。</p>
            ) : (
              <ul>
                {explorationOrders.map((order) => {
                  const outOfScope =
                    hasNodeScope && scopedNodeSet !== null && !scopedNodeSet.has(order.node_id);
                  const scopeUnverified =
                    hasNodeScope &&
                    scopedNodeSet === null &&
                    Boolean(taskQuery.error) &&
                    !(nodeScopeRoots?.has(order.node_id) ?? false);
                  const assigned = assignmentLabel(order, session.memberId);
                  return (
                    <li
                      key={order.work_id}
                      className="cluster"
                      style={{ flexWrap: 'wrap', alignItems: 'center', gap: '0.5rem' }}
                    >
                      <Badge>{order.status}</Badge>
                      <span>
                        工单 <code>#{order.work_id}</code> · <code>{order.node_id}</code> v{order.version}
                      </span>
                      {assigned ? <Badge>{assigned}</Badge> : null}
                      {outOfScope ? <Badge>超出当前项目节点范围</Badge> : null}
                      {scopeUnverified ? <Badge>节点范围待核对</Badge> : null}
                      <span className="hint">
                        {formatInteger(order.minutes)} 分钟
                        {order.operator ? ` · 持有者 ${order.operator}` : ''}
                        {typeof order.epoch === 'number' ? ` · epoch ${order.epoch}` : ''}
                      </span>
                      <span className="wb-note-body">
                        <DirectionText value={stripUntrustedDelimiter(order.direction, explorationDelimiter)} />
                      </span>
                    </li>
                  );
                })}
              </ul>
            )
          ) : null}
          {explorationOrders.length >= EXPLORATION_PAGE_LIMIT ? (
            <p className="hint">
              已达到单页上限（{EXPLORATION_PAGE_LIMIT} 条），可能存在更多工单；请使用 MCP{' '}
              <code>list_exploration</code> 配合 <code>after_work_id</code> 翻页查看。
            </p>
          ) : null}
          {!claimableByPolicy ? (
            <p className="hint">当前项目已暂停/归档或该绑定未启用，停止新领取。</p>
          ) : hasNodeScope ? (
            <p className="hint">
              探索领取方式：当前为子树范围绑定，禁止整题自动领取；请先用 <code>list_exploration</code>{' '}
              核对 <code>node_id</code> 位于 <code>node_scope</code> 所列节点或其同任务后代子树内，再通过客户端 MCP{' '}
              <code>claim_exploration</code>（<code>work_id=&lt;工单号&gt;</code>）定向领取。
            </p>
          ) : (
            <p className="hint">
              探索领取方式：网页不代领、不启动模型。先通过客户端 MCP <code>list_exploration</code>（
              <code>task_id=&quot;{binding.task_id}&quot;</code>）核对方向，再用{' '}
              <code>claim_next_exploration</code>（<code>task_id=&quot;{binding.task_id}&quot;</code>）或{' '}
              <code>claim_exploration</code>（<code>work_id=&lt;工单号&gt;</code>）领取；交接时使用{' '}
              <code>publish_exploration(category=&quot;handoff&quot;)</code> 释放租约。
            </p>
          )}
        </div>
      ) : null}

      <div className="stack" data-gap="xs">
        <h3>交付复核</h3>
        <p className="hint">
          复核数据来自服务端 closeout 账本（只列当前身份可见的回执）：仅授权复核角色（Planner/管理员）或指定复核者可对他人交付执行通过、退修或争议（争议可再裁定为通过或退修）；作者只能撤回自己的交付；自审、越权与旧代次/版本冲突写入由 Host 拒绝。
        </p>
        {!claimableByPolicy ? (
          <p className="hint">项目已暂停/归档或绑定未启用，当前仅支持只读查看。</p>
        ) : null}
        {closeoutQuery.error ? (
          <div role="status" className="stack" data-gap="xs">
            <p>交付复核服务未启用或暂不可用：{closeoutDegradedMessage(closeoutQuery.error)}</p>
            <button
              type="button"
              className="button button-small"
              onClick={() => closeoutQuery.refresh()}
            >
              重试读取交付回执
            </button>
          </div>
        ) : null}
        {!closeoutQuery.error && closeoutQuery.loading && !closeoutQuery.data ? (
          <p>正在读取交付回执…</p>
        ) : null}
        {!closeoutQuery.error && closeoutQuery.data ? (
          deliveries.length === 0 ? (
            <p className="hint">该任务暂无交付回执。</p>
          ) : (
            <ul>
              {deliveries.map((delivery) => (
                <CloseoutDeliveryRow
                  key={delivery.delivery_id}
                  delivery={delivery}
                  memberId={session.memberId}
                  isAuthorizedReviewer={isAuthorizedReviewer}
                  writesAllowed={claimableByPolicy}
                  busyKey={busyKey}
                  onDecide={decide}
                />
              ))}
            </ul>
          )
        ) : null}
        {!closeoutQuery.error &&
        closeoutQuery.data &&
        hasMoreDeliveries &&
        nextDeliveryCursor !== null ? (
          <div className="cluster" style={{ flexWrap: 'wrap', alignItems: 'center', gap: '0.5rem' }}>
            <button
              type="button"
              className="button button-small"
              disabled={loadingMoreDeliveries}
              onClick={() => void loadMoreDeliveries()}
            >
              {loadingMoreDeliveries ? '正在加载更多交付回执…' : '加载更多交付回执'}
            </button>
            {activeLoadMoreError ? (
              <span role="alert" className="hint">
                加载更多交付回执失败：{activeLoadMoreError}
              </span>
            ) : null}
          </div>
        ) : null}
        {truncatedDeliveries || (hasMoreDeliveries && nextDeliveryCursor === null) ? (
          <p className="hint">当前交付回执列表已截断，仅展示部分记录；请通过服务端游标分页获取完整列表。</p>
        ) : null}
        {closeoutQuery.data?.scoped_to_member ? (
          <p className="hint">当前身份只能看到自己的交付回执；Planner/管理员可看到任务内全部回执。</p>
        ) : null}
        {actionError ? (
          <p role="alert" className="hint">
            复核操作失败：{actionError}
          </p>
        ) : null}
      </div>
    </section>
  );
}

export function ProjectWorkbenchPage() {
  const { bootstrap } = useSession();
  return projectApi(bootstrap) === 'legacy'
    ? <LegacyProjectWorkbenchPage />
    : <MemberProjects />;
}

function LegacyProjectWorkbenchPage() {
  const { projectId } = useParams<{ projectId?: string }>();
  const session = useSession();
  const verifierOnly = session.connected && isVerifierOnlyRoles(session.roles);
  const identityReady = session.health !== null;
  const query = useQuery<ResearchProjectCatalog>({
    key: session.connected && !verifierOnly && identityReady
      ? `research-projects:${session.memberId ?? ''}:${session.authEpoch}`
      : null,
    enabled: session.connected && !verifierOnly && identityReady,
    fetcher: (signal) => fetchResearchProjectCatalog(session.client, signal),
  });
  const project = (query.data?.projects ?? []).find((item) => item.project_id === projectId) ?? null;
  useEffect(() => {
    document.title = project
      ? `${project.display_name} · 研究项目 · ProofMesh`
      : '研究项目工作台 · ProofMesh';
  }, [project]);

  if (!session.bootstrapReady) {
    return (
      <div className="section">
        <h1>研究项目工作台</h1>
        <p>正在读取项目目录…</p>
        <p className="hint">请求超时会自动重试，稍后将给出可重试提示。</p>
      </div>
    );
  }
  if (!session.connected || verifierOnly) {
    return (
      <div className="section">
        <h1>研究项目工作台</h1>
        <WorkbenchAuthGate verifierOnly={verifierOnly} />
      </div>
    );
  }
  if (!identityReady) {
    if (session.healthError) {
      const status = session.healthError instanceof ApiError ? session.healthError.status : null;
      const isAuthError = status === 401 || status === 403;
      const heading =
        status === 401 ? '身份鉴权失效' : status === 403 ? '当前凭据无权访问' : '项目服务暂不可用';
      const detail =
        status === 401
          ? '当前令牌无效或已过期，请清理令牌后重新登录，或重试校验。'
          : status === 403
            ? '当前凭据缺少访问权限，请确认账号权限或切换令牌后重试。'
            : null;
      return (
        <div className="section">
          <h1>研究项目工作台</h1>
          <section className="card" role="alert">
            <h2>{heading}</h2>
            {detail ? <p>{detail}</p> : null}
            <p className="hint">{errorMessage(session.healthError)}</p>
            <div className="cluster">
              <button
                type="button"
                className="button button-small"
                disabled={session.healthLoading}
                onClick={() => session.refreshHealth()}
              >
                重新读取
              </button>
              {isAuthError && session.token ? (
                <button
                  type="button"
                  className="button button-small button-quiet"
                  onClick={() => session.setToken('')}
                >
                  清理令牌
                </button>
              ) : isAuthError && session.bootstrap.github_bound ? (
                <button
                  type="button"
                  className="button button-small button-quiet"
                  onClick={() => void session.signOutGithub()}
                >
                  退出登录
                </button>
              ) : null}
            </div>
          </section>
        </div>
      );
    }
    return (
      <div className="section">
        <h1>研究项目工作台</h1>
        <p>正在读取项目目录…</p>
        <p className="hint">请求超时会自动重试，稍后将给出可重试提示。</p>
      </div>
    );
  }
  if ((query.loading && !query.data) || (query.data === null && !query.error)) {
    return (
      <div className="section">
        <h1>研究项目工作台</h1>
        <p>正在读取项目目录…</p>
        <p className="hint">请求超时会自动重试，稍后将给出可重试提示。</p>
      </div>
    );
  }
  if (query.error) {
    const copy = describeResearchProjectError(query.error);
    return (
      <div className="section">
        <h1>研究项目工作台</h1>
        <section className="card" role="alert">
          <h2>{copy.heading}</h2>
          <p>{copy.detail}</p>
          <p className="hint">服务返回：{errorMessage(query.error)}</p>
          <button type="button" className="button button-small" onClick={() => query.refresh()}>
            重新读取
          </button>
        </section>
      </div>
    );
  }
  if (!project) {
    return (
      <div className="section">
        <h1>研究项目工作台</h1>
        <section className="card" role="status">
          <h2>未找到该项目</h2>
          <p className="hint">
            项目 ID <code>{projectId ?? '（缺失）'}</code> 不在服务端返回的可见项目目录中；可能尚未配置或超出当前身份的可见范围。
          </p>
          <Link className="button button-small" to="/projects">
            返回研究项目
          </Link>
        </section>
      </div>
    );
  }

  const bindings = project.task_bindings;

  return (
    <div className="section">
      <div className="cluster" style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
        <div>
          <h1>{project.display_name}</h1>
          <div className="cluster" style={{ flexWrap: 'wrap' }}>
            <Badge>{project.project_id}</Badge>
            <Badge>{project.status === 'active' ? '进行中' : project.status === 'paused' ? '已暂停' : '已归档'}</Badge>
            <Badge>v{project.version}</Badge>
            <Badge>当前身份 {session.memberId ?? 'host'}</Badge>
            {session.isPlanner ? <Badge>Planner</Badge> : null}
            {session.isAdmin ? <Badge>管理员</Badge> : null}
          </div>
        </div>
        <Link className="button button-small" to="/projects">
          返回研究项目
        </Link>
      </div>
      <p className="hint">{project.summary}</p>

      <section className="card" aria-label="项目方向与验收">
        <div className="stack" data-gap="xs">
          <h2>研究方向与验收</h2>
          <ul>
            {project.directions.map((direction) => (
              <li key={direction.id}>
                <strong>
                  {direction.id} · {direction.label}
                </strong>
                ：{direction.description}
              </li>
            ))}
          </ul>
          {project.acceptance.length ? (
            <>
              <h3>验收标准</h3>
              <ul>
                {project.acceptance.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            </>
          ) : null}
          <p className="hint">{project.binding_note || '任务与项目的绑定以服务端批准的范围为准。'}</p>
        </div>
      </section>

      {bindings.length === 0 ? (
        <section className="card" role="status">
          <h2>尚无已批准的任务绑定</h2>
          <p className="hint">
            该项目尚未关联任务，网页不展示可做工作，也不提供领取入口；等待维护者配置绑定后刷新。
          </p>
        </section>
      ) : (
        <div className="stack" data-gap="md">
          {bindings.map((binding) => (
            <TaskWorkbenchSection key={binding.task_id} project={project} binding={binding} />
          ))}
        </div>
      )}

      <p className="hint">
        本页只读项目目录、任务摘要与交付回执；不自动领取、不调用模型、不保存长期令牌。权限
        规则与复核写入仍以客户端和 Host 为准。
      </p>
    </div>
  );
}
