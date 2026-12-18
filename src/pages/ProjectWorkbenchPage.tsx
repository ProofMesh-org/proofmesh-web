/* #725 E2: research project workspace.
 *
 * Ties the read-only project entry (PR #122) to the member's actual flow:
 * discover the project → see claimable/open work → learn how to claim via the
 * MCP client → inspect progress & evidence → review or retract closeout
 * deliveries through the Host's research-closeout ledger (engine PR #827).
 *
 * The page never claims work on the member's behalf, never fabricates a
 * "claimable count" and hides nothing when a dependency is unavailable: the
 * project catalogue, task summaries and closeout ledger each degrade on their
 * own with a retryable notice.
 */

import { useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ApiError, errorMessage } from '@/api/client';
import { commands, reads } from '@/api/endpoints';
import type {
  CloseoutDeliveryDecisionAction,
  CloseoutDeliveryListResponse,
  CloseoutDeliveryRecord,
  ResearchProject,
  ResearchProjectCatalog,
  ResearchProjectTaskBinding,
  TaskDetail,
} from '@/api/types';
import { Badge } from '@/components/ui';
import { formatClock } from '@/core/format';
import { useQuery } from '@/core/hooks';
import { useSession } from '@/core/session';
import { WorkbenchAuthGate } from '@/features/workbench/AuthGate';
import { isVerifierOnlyRoles } from '@/features/workbench/utils';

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
  if (status === 'repair') return ['disputed'];
  return [];
}

function retractAllowedFor(status: string): boolean {
  return status === 'delivered_pending_review' || status === 'repair' || status === 'disputed';
}

function closeoutDegradedMessage(error: unknown): string {
  if (error instanceof ApiError && (error.status === 404 || error.status === 503)) {
    return 'Host 未开启 research-closeout 路由组或复核服务暂不可用。';
  }
  return errorMessage(error);
}

function CloseoutDeliveryRow({
  delivery,
  memberId,
  busyKey,
  onDecide,
}: {
  delivery: CloseoutDeliveryRecord;
  memberId: string | null;
  busyKey: string | null;
  onDecide: (delivery: CloseoutDeliveryRecord, action: CloseoutDeliveryDecisionAction) => void;
}) {
  const isAuthor = memberId !== null && delivery.member_id === memberId;
  const actions = isAuthor
    ? retractAllowedFor(delivery.status)
      ? (['retracted'] as CloseoutDeliveryDecisionAction[])
      : []
    : reviewActionsFor(delivery.status);
  return (
    <li className="cluster" style={{ flexWrap: 'wrap', alignItems: 'center', gap: '0.5rem' }}>
      <Badge>{closeoutStatusLabel(delivery.status)}</Badge>
      <span>
        交付 #{delivery.delivery_id} · <strong>{delivery.member_id}</strong> · work {delivery.work_id} · epoch{' '}
        {delivery.epoch}
      </span>
      <span className="hint">
        {delivery.attempt_purpose} · v{delivery.target_version} · {delivery.direction} ·{' '}
        {formatClock(delivery.updated_at)}
      </span>
      {memberId === null ? null : actions.length === 0 ? (
        <span className="hint">{isAuthor ? '当前状态不可撤回' : '当前状态不可再复核'}</span>
      ) : (
        actions.map((action) => (
          <button
            key={action}
            type="button"
            className="button button-small"
            disabled={busyKey === `${delivery.delivery_id}:${action}`}
            onClick={() => onDecide(delivery, action)}
          >
            {DECISION_LABEL[action]}
          </button>
        ))
      )}
      {isAuthor ? <span className="hint">本人交付，不能自审</span> : null}
      {!isAuthor && actions.length ? <span className="hint">他人交付，可复核</span> : null}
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
  const taskQuery = useQuery<TaskDetail>({
    key: session.connected
      ? `project-workbench:task:${binding.task_id}:${session.authEpoch}`
      : null,
    enabled: session.connected,
    fetcher: (signal) => reads.taskSummary(session.client, binding.task_id, signal),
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
  const openNodes = useMemo(
    () => (task?.nodes ?? []).filter((node) => node.status === 'OPEN'),
    [task],
  );
  const pausedNodes = useMemo(
    () =>
      (task?.nodes ?? []).filter(
        (node) => node.dispatch_paused || Boolean(node.pause_reason) || Boolean(node.pause_category),
      ),
    [task],
  );
  const nodeCounts = useMemo(() => {
    const nodes = task?.nodes ?? [];
    return {
      verified: nodes.filter((node) => node.status === 'VERIFIED').length,
      leased: nodes.filter((node) => node.status === 'LEASED').length,
      total: nodes.length,
    };
  }, [task]);

  const decide = async (delivery: CloseoutDeliveryRecord, action: CloseoutDeliveryDecisionAction) => {
    if (!session.memberId) return;
    setBusyKey(`${delivery.delivery_id}:${action}`);
    setActionError(null);
    try {
      await commands.researchCloseoutDecision(session.client, {
        delivery_id: delivery.delivery_id,
        epoch: delivery.epoch,
        action,
      });
      closeoutQuery.refresh();
    } catch (error) {
      setActionError(errorMessage(error));
    } finally {
      setBusyKey(null);
    }
  };

  const deliveries = closeoutQuery.data?.deliveries ?? [];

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
            <h3>可做工作</h3>
            <p className="hint">
              可领数：未知（以任务页和当前身份为准）。下面只列出服务端返回的 OPEN 节点，不代表当前身份一定能领取。
            </p>
            {openNodes.length === 0 ? (
              <p className="hint">当前没有 OPEN 状态的叶节点；可能已全部领取、验证或需要重规划。</p>
            ) : (
              <ul>
                {openNodes.slice(0, 20).map((node) => (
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
            {openNodes.length > 20 ? (
              <p className="hint">仅显示前 20 个开放节点（共 {openNodes.length} 个），完整列表请打开任务工作台。</p>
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
            <p className="hint">
              领取方式：网页不代领、不启动模型。用客户端 MCP 工具 <code>claim_next_node</code>（task_ids=[
              {binding.task_id}]）或 <code>claim_node</code>（node_id=上述开放节点）领取，租约、预算与资格由 Host
              校验；未登录或角色受限时不会显示可领状态。
            </p>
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
                to={`/workbench/${encodeURIComponent(binding.task_id)}`}
              >
                笔记、探索与核验记录
              </Link>
              <Link
                className="button button-small"
                to={`/workbench/${encodeURIComponent(binding.task_id)}`}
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

      <div className="stack" data-gap="xs">
        <h3>交付复核</h3>
        <p className="hint">
          复核数据来自服务端 closeout 账本（只列当前身份可见的回执）：他人交付可通过、退修或提出争议；作者只能撤回自己的交付；自审与旧代次写入由 Host 拒绝。
        </p>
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
                  busyKey={busyKey}
                  onDecide={decide}
                />
              ))}
            </ul>
          )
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
  const { projectId } = useParams<{ projectId?: string }>();
  const session = useSession();
  const verifierOnly = session.connected && isVerifierOnlyRoles(session.roles);
  const identityReady = session.health !== null;
  const query = useQuery<ResearchProjectCatalog>({
    key: session.connected && !verifierOnly && identityReady
      ? `research-projects:${session.memberId ?? ''}:${session.authEpoch}`
      : null,
    enabled: session.connected && !verifierOnly && identityReady,
    fetcher: (signal) => reads.researchProjects(session.client, signal),
  });

  if (!session.connected || verifierOnly) {
    return (
      <div className="section">
        <h1>研究项目工作台</h1>
        <WorkbenchAuthGate verifierOnly={verifierOnly} />
      </div>
    );
  }
  if (!session.bootstrapReady || (session.connected && !identityReady) || (query.loading && !query.data)) {
    return (
      <div className="section">
        <h1>研究项目工作台</h1>
        <p>正在读取项目目录…</p>
      </div>
    );
  }
  if (query.error) {
    return (
      <div className="section">
        <h1>研究项目工作台</h1>
        <section className="card" role="alert">
          <h2>项目服务暂不可用</h2>
          <p className="hint">{errorMessage(query.error)}</p>
          <button type="button" className="button button-small" onClick={() => query.refresh()}>
            重新读取
          </button>
        </section>
      </div>
    );
  }
  const project = (query.data?.projects ?? []).find((item) => item.project_id === projectId);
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
