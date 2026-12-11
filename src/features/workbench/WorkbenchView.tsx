/* 任务工作台 — task picker, node tree with planner controls, and every panel below.
 *
 * Data flow mirrors the Engine's update() workbench branch: health + verifier pool,
 * the task list, then the task detail with merged proof, credits, runs, queue and
 * the leaderboard, all refreshed on a 15s poll.
 */

import { useEffect, useMemo, useState } from 'react';
import { useApi, useSession, canManageTask } from '@/core/session';
import { POLL_INTERVAL_MS } from '@/api/config';
import { commands, reads } from '@/api/endpoints';
import { errorMessage, type ApiError } from '@/api/client';
import { useQuery, useNow } from '@/core/hooks';
import { useUI } from '@/core/ui';
import { navigateHash, taskHash, focusSection } from '@/core/router';
import { formatInteger } from '@/core/format';
import { useTileMotion } from '@/core/theme';
import { Badge } from '@/components/Tile';
import { SolvabilityDetail } from '@/components/Solvability';
import { Nodes, activeLease } from './Nodes';
import type { TreeMode } from './spine';
import { GuidanceDialog, type GuidanceRequest } from './GuidanceDialog';
import {
  CreditsPanel,
  FailuresPanel,
  MergedProofPanel,
  PoolPanel,
  PreludePanel,
  ProposalsPanel,
  QueuePanel,
  ResearchPanel,
  RunsPanel,
  TaskNotesPanel,
} from './Panels';
import type {
  Credits,
  DispatchQueue,
  Leaderboard,
  MergedProof,
  TaskDetail,
  VerifierPool,
  VerificationRow,
} from './types';
import type { TaskListItem } from '@/api/types';

/** ?tree=spine opts into the flat Proof Spine tree (#69); default keeps nested cards. */
function readTreeMode(): TreeMode {
  if (typeof window === 'undefined') return 'classic';
  return new URLSearchParams(window.location.search).get('tree') === 'spine' ? 'spine' : 'classic';
}

const STATES = ['OPEN', 'LEASED', 'DECOMPOSED', 'VERIFIED', 'NEEDS_REPLAN', 'PRUNED'];
const STATE_LABELS = ['开放', '已认领', '已拆分', '已验证', '待重规划', '已剪枝'];

const TASK_STATUS: Record<string, string> = {
  ACTIVE: '进行中',
  MERGED: '已合并',
  MERGE_FAILED: '合并失败',
  PREFLIGHT_PASSED: '预检通过',
  PREFLIGHT_FAILED: '预检失败',
};

function accessMessage(error: ApiError | Error | null): string {
  if (!error) return '';
  if (error instanceof Error && 'status' in error) {
    const apiError = error as ApiError;
    if (apiError.status === 401) return '请输入有效的访问令牌以连接 Host';
    if (apiError.status === 403) return '访问被拒绝，请检查当前身份或 Host 允许的来源。';
  }
  return errorMessage(error);
}

export function WorkbenchView({ taskId }: { taskId: string }) {
  const api = useApi();
  const session = useSession();
  const { health, isVerifierRole, canOpenWorkbench, authEpoch, connected } = session;
  const { setStatus, toast, prompt } = useUI();
  const { enabled: tileMotion, setEnabled: setTileMotion } = useTileMotion();

  const treeMode = useMemo(readTreeMode, []);
  const [queueModel, setQueueModel] = useState('unknown');
  const [queueReadyOnly, setQueueReadyOnly] = useState(false);
  const [nodeState, setNodeState] = useState('');
  const [nodeQuery, setNodeQuery] = useState('');
  const [leasedOnly, setLeasedOnly] = useState(false);
  const [expandAll, setExpandAll] = useState({ value: true, nonce: 0 });

  const tasksQuery = useQuery<TaskListItem[]>({
    key: `tasks:${authEpoch}:${canOpenWorkbench ? 'open' : 'locked'}`,
    interval: POLL_INTERVAL_MS,
    enabled: canOpenWorkbench && !isVerifierRole,
    initialData: [],
    fetcher: () => reads.tasks(api),
  });
  const tasks = isVerifierRole ? [] : (tasksQuery.data ?? []);

  const activeId = taskId || tasks[0]?.task_id || '';
  const taskQuery = useQuery<TaskDetail>({
    key: `task:${activeId}:${authEpoch}`,
    interval: POLL_INTERVAL_MS,
    enabled: canOpenWorkbench && Boolean(activeId),
    fetcher: () => reads.task(api, activeId) as Promise<unknown> as Promise<TaskDetail>,
  });
  const task = taskQuery.data;
  const canManage = useMemo(
    () => canManageTask(task, health, session.memberId),
    [task, health, session.memberId],
  );

  const mergedQuery = useQuery<MergedProof>({
    key: `task-merged:${activeId}:${authEpoch}`,
    interval: POLL_INTERVAL_MS,
    enabled: Boolean(activeId) && (health?.role === 'planner' || health?.role === 'admin'),
    initialData: { status: '', merged_source: null, merge_error: null },
    fetcher: () => reads.taskMerged(api, activeId) as Promise<unknown> as Promise<MergedProof>,
  });
  const creditsQuery = useQuery<Credits>({
    key: `task-credits:${activeId}:${authEpoch}`,
    interval: POLL_INTERVAL_MS,
    enabled: Boolean(activeId),
    fetcher: () => reads.taskCredits(api, activeId) as Promise<unknown> as Promise<Credits>,
  });
  const runsQuery = useQuery<VerificationRow[]>({
    key: `task-runs:${activeId}:${authEpoch}`,
    interval: POLL_INTERVAL_MS,
    enabled: Boolean(activeId),
    initialData: [],
    fetcher: () => reads.taskVerifications(api, activeId) as Promise<unknown> as Promise<VerificationRow[]>,
  });
  const leaderboardQuery = useQuery<Leaderboard>({
    key: `leaderboard:${authEpoch}`,
    interval: POLL_INTERVAL_MS,
    enabled: canOpenWorkbench,
    fetcher: () => reads.leaderboard(api) as Promise<unknown> as Promise<Leaderboard>,
  });
  const queueQuery = useQuery<DispatchQueue>({
    key: `queue:${authEpoch}:${queueModel}:${queueReadyOnly}`,
    interval: POLL_INTERVAL_MS,
    enabled: Boolean(activeId),
    fetcher: () =>
      reads.dispatchQueue(api, { model_id: queueModel, ready_only: queueReadyOnly }) as Promise<unknown> as Promise<DispatchQueue>,
  });
  const poolQuery = useQuery<VerifierPool>({
    key: `verifier-pool:${authEpoch}`,
    interval: POLL_INTERVAL_MS,
    enabled: canOpenWorkbench,
    fetcher: () => reads.verifiers(api) as Promise<unknown> as Promise<VerifierPool>,
  });

  const nowSeconds = useNow(1000) / 1000;
  const nodes = task?.nodes ?? [];

  useEffect(() => {
    if (!canOpenWorkbench) {
      setStatus('请输入有效的访问令牌以连接 Host');
      return;
    }
    /* Connected again (or the token arrived after mount): drop the access hint. */
    setStatus('');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canOpenWorkbench, isVerifierRole, setStatus]);

  useEffect(() => {
    if (taskQuery.error && !task) setStatus(accessMessage(taskQuery.error));
  }, [taskQuery.error, task, setStatus]);

  useEffect(() => {
    if (!task) return;
    document.title = `${task.module_name} · ProofMesh`;
  }, [task]);

  const refreshAll = () => {
    tasksQuery.refresh();
    taskQuery.refresh();
    mergedQuery.refresh();
    creditsQuery.refresh();
    runsQuery.refresh();
    leaderboardQuery.refresh();
    queueQuery.refresh();
    poolQuery.refresh();
  };

  const [guidance, setGuidance] = useState<GuidanceRequest | null>(null);

  const matches = (node: (typeof nodes)[number]): boolean => {
    const active = activeLease(node, nowSeconds);
    if (leasedOnly && !active) return false;
    if (nodeState) {
      const matchesState =
        nodeState === 'LEASED' ? active || node.status === 'LEASED' : node.status === nodeState;
      if (!matchesState) return false;
    }
    const query = nodeQuery.trim().toLowerCase();
    if (!query) return true;
    return [node.node_id, node.status, node.claimed_by, node.contributor, node.parent_node_id, node.model_id]
      .filter(Boolean)
      .join(' ')
      .toLowerCase()
      .includes(query);
  };

  const total = nodes.length;
  const visibleCount = nodes.filter(matches).length;
  const activeCount = nodes.filter((node) => activeLease(node, nowSeconds)).length;
  const filtered = Boolean(nodeState || nodeQuery.trim() || leasedOnly);
  const leaseEmpty =
    leasedOnly && !nodeQuery.trim() && (!nodeState || nodeState === 'LEASED') && activeCount === 0;
  const noMatch = !leaseEmpty && visibleCount === 0 && total > 0;

  const parents = new Set(nodes.filter((node) => node.status !== 'PRUNED').map((node) => node.parent_node_id));
  const leaves = nodes.filter((node) => node.status !== 'PRUNED' && !parents.has(node.node_id));
  const done = leaves.filter((node) => node.status === 'VERIFIED').length;

  const policyBadges = task
    ? [
        `负责人 · ${task.owner_planner ?? '未指定'}`,
        `优先级 ${task.priority}`,
        task.dispatch_enabled
          ? task.catalogue_paused
            ? '主站目录停派'
            : '派发中'
          : '派发已暂停',
        ...(task.tags || []),
      ]
    : [];

  const canToggleExploration =
    health?.role === 'admin' ||
    (health?.role === 'planner' &&
      (health.member_id === null ||
        (health.planner_configures_exploration && health.member_id === task?.owner_planner)));

  const updatePolicy = async (body: Record<string, unknown>) => {
    if (!task) return;
    try {
      const result = await commands.updatePolicy(api, task.task_id, body);
      toast('任务策略已更新');
      taskQuery.refresh();
      return result;
    } catch (error) {
      setStatus(errorMessage(error));
      return null;
    }
  };

  const toggleExploration = async () => {
    if (!task) return;
    const enabled = Boolean(task.exploration?.enabled);
    if (enabled || task.owner_planner) {
      await updatePolicy({ exploration_enabled: !enabled });
      return;
    }
    const result = await prompt({
      title: '开启协同探索',
      body: '该任务尚未指定具名负责人，请先填写已有成员 ID。',
      confirmLabel: '开启探索',
      fields: [{ name: 'owner', label: '主 Planner 成员 ID', required: true }],
    });
    if (result) await updatePolicy({ owner_planner: result.owner, exploration_enabled: true });
  };

  const adjustPriority = async () => {
    if (!task) return;
    const result = await prompt({
      title: '调整任务优先级',
      confirmLabel: '保存优先级',
      fields: [
        {
          name: 'priority',
          label: '任务优先级（1–100）',
          type: 'number',
          value: String(task.priority),
          min: 1,
          max: 100,
          step: 1,
          integer: true,
          required: true,
          rangeError: '请输入 1–100 之间的整数',
        },
      ],
    });
    if (result) await updatePolicy({ priority: Number(result.priority) });
  };

  const moduleParts = task ? (() => {
    const cut = task.module_name.lastIndexOf('.') + 1;
    return { prefix: task.module_name.slice(0, cut), tail: task.module_name.slice(cut) };
  })() : null;

  const selectTask = (value: string) => {
    if (value) navigateHash(taskHash(value));
  };

  return (
    <div id="workbench">
      <a className="return-link" href="#live/task-progress">
        返回任务进度
      </a>
      <div className="view-title">
        <h1 id="name" tabIndex={-1}>
          {moduleParts ? (
            <>
              <span className="module-prefix">{moduleParts.prefix}</span>
              {moduleParts.tail}
            </>
          ) : (
            '任务工作台'
          )}
        </h1>
      </div>
      <div className="row toolbar command-bar">
        <label>
          选择任务{' '}
          <select
            id="tasks"
            value={activeId}
            onChange={(event) => selectTask(event.target.value)}
            disabled={!tasks.length}
          >
            {tasks.length === 0 ? <option value="">暂无任务</option> : null}
            {tasks.map((item) => (
              <option key={item.task_id} value={item.task_id} title={(item.solvability_tags || []).join(', ')}>
                {`${item.task_id} · ${item.module_name}${item.solvability?.ready ? ' · 就绪' : ' · 未就绪'}`}
              </option>
            ))}
          </select>
        </label>
        <button id="refresh" type="button" onClick={refreshAll}>
          刷新
        </button>
      </div>
      <output id="guidance-notice" aria-live="polite" />
      <div id="workspace" hidden={!task}>
        {task ? (
          <>
            <section className="task-summary" aria-label="任务进度">
              <div className="task-facts">
                <div>
                  <span>任务状态</span>
                  <strong id="state" title={`验证后端 ${task.backend || ''}`}>
                    {TASK_STATUS[task.status] || task.status}
                  </strong>
                </div>
                <div>
                  <label htmlFor="progress">已验证叶节点</label>
                  <strong id="fraction">{`${done} / ${leaves.length}`}</strong>
                  <progress id="progress" max={leaves.length || 1} value={done} />
                </div>
              </div>
              <div className="jump-bar" aria-label="工作台快捷定位">
                <button type="button" data-jump="nodes" onClick={() => focusSection(document.getElementById('nodes'))}>
                  证明节点
                </button>
                <button type="button" data-jump="queue" onClick={() => focusSection(document.getElementById('queue'))}>
                  调度队列
                </button>
                <button type="button" data-jump="proof" onClick={() => focusSection(document.getElementById('proof'))}>
                  合并证明
                </button>
                <button
                  type="button"
                  data-jump="task-members"
                  onClick={() => focusSection(document.getElementById('task-members'))}
                >
                  成员贡献
                </button>
              </div>
            </section>

            <section id="solvability-panel" aria-labelledby="solvability-title">
              <h2 id="solvability-title">可解性与前置状态</h2>
              <div id="solvability-details">
                <SolvabilityDetail solvability={task.solvability} solvabilityTags={task.solvability_tags} />
              </div>
            </section>

            <section>
              <div className="row heading">
                <h2>节点状态</h2>
                <label className="tile-motion">
                  <input
                    type="checkbox"
                    id="workbench-tile-motion"
                    checked={tileMotion}
                    onChange={(event) => setTileMotion(event.target.checked)}
                  />
                  工作台动态磁贴
                </label>
              </div>
              <div className="row" id="counts" role="group" aria-label="按节点状态筛选">
                {STATES.map((state, index) => {
                  const matched = nodes.filter((node) => node.status === state);
                  const count = matched.length;
                  const pct = total ? Math.round((count / total) * 100) : 0;
                  return (
                    <button
                      key={state}
                      type="button"
                      className="state-tile"
                      data-state={state}
                      aria-pressed={nodeState === state}
                      title={`按「${STATE_LABELS[index]}」筛选节点（再次点击清除）`}
                      onClick={() => setNodeState((current) => (current === state ? '' : state))}
                    >
                      <span className="tile-window">
                        <span className="tile-track">
                          <span className="state-face">
                            <span>{STATE_LABELS[index]}</span>
                            <strong>{count}</strong>
                          </span>
                          <span className="tile-peek" aria-hidden="true">
                            {count > 0 && total > 0 ? (
                              <>
                                <b>{`${pct}% · ${count} / ${total}`}</b>
                                <small>{matched[0]?.node_id}</small>
                              </>
                            ) : null}
                          </span>
                        </span>
                      </span>
                    </button>
                  );
                })}
              </div>
              <div className="row toolbar" id="policy">
                {policyBadges.map((label) => (
                  <Badge key={label}>{label}</Badge>
                ))}
                {canToggleExploration ? (
                  <button type="button" onClick={() => void toggleExploration()}>
                    {task.exploration?.enabled ? '关闭协同探索' : '开启协同探索'}
                  </button>
                ) : null}
                {canManage ? (
                  <>
                    <button type="button" onClick={() => void adjustPriority()}>
                      调整优先级
                    </button>
                    <button
                      type="button"
                      onClick={() => void updatePolicy({ dispatch_enabled: !task.dispatch_enabled })}
                    >
                      {task.dispatch_enabled ? '暂停派发' : '恢复派发'}
                    </button>
                  </>
                ) : null}
              </div>
            </section>

            <section>
              <div className="row heading">
                <h2>证明节点与租约</h2>
                <div className="row node-tools">
                  <span id="node-count">
                    {filtered && visibleCount !== total
                      ? `显示 ${visibleCount} / ${total} 个节点 · ${activeCount} 个在证`
                      : `${total} 个节点 · ${activeCount} 个在证`}
                  </span>
                  <input
                    type="search"
                    id="node-filter"
                    placeholder="筛选节点 ID / 成员…"
                    aria-label="筛选证明节点"
                    autoComplete="off"
                    value={nodeQuery}
                    onChange={(event) => setNodeQuery(event.target.value)}
                  />
                  <button
                    type="button"
                    className="lean-cmd"
                    id="toggle-all-nodes"
                    hidden={total === 0}
                    onClick={() =>
                      setExpandAll((current) => ({ value: !allOpen(expandAll), nonce: current.nonce + 1 }))
                    }
                  >
                    {allOpen(expandAll) ? '折叠全部' : '展开全部'}
                  </button>
                  <label>
                    <input
                      type="checkbox"
                      id="leased-only"
                      checked={leasedOnly}
                      onChange={(event) => setLeasedOnly(event.target.checked)}
                    />
                    仅看在证节点
                  </label>
                </div>
              </div>
              <Nodes
                key={task.task_id}
                mode={treeMode}
                nodes={nodes}
                taskId={task.task_id}
                canManage={canManage}
                nowSeconds={nowSeconds}
                visible={matches}
                onGuidance={(node) =>
                  setGuidance({
                    taskId: task.task_id,
                    nodeId: node.node_id,
                    guidance: node.planner_guidance || '',
                  })
                }
                onChanged={() => taskQuery.refresh()}
                expandAll={expandAll}
                leaseEmpty={leaseEmpty}
                noMatch={noMatch}
                onClearFilter={() => {
                  setNodeState('');
                  setNodeQuery('');
                  setLeasedOnly(false);
                }}
              />
            </section>

            <ResearchPanel
              taskId={task.task_id}
              exploration={task.exploration as Record<string, unknown> | undefined}
              ownerPlanner={task.owner_planner}
              health={health}
              canManage={canManage}
            />
            <QueuePanel
              dispatch={queueQuery.data}
              modelId={queueModel}
              readyOnly={queueReadyOnly}
              onModelChange={setQueueModel}
              onReadyChange={setQueueReadyOnly}
            />
            <PreludePanel source={task.shared_prelude} />
            <TaskNotesPanel
              taskId={task.task_id}
              notes={task.recent_notes || []}
              nodes={nodes}
              role={health?.role ?? null}
              onRefresh={() => taskQuery.refresh()}
            />
            <ProposalsPanel
              taskId={task.task_id}
              proposals={task.pending_proposals || []}
              nodes={nodes}
              canManage={canManage}
              canApprove={Boolean(
                health && (health.role === 'admin' || health.member_id === null || health.allow_agent_approve_replan),
              )}
              onRefresh={() => taskQuery.refresh()}
            />
            <RunsPanel runs={runsQuery.data ?? []} />
            <FailuresPanel nodes={nodes} />
            <MergedProofPanel moduleName={task.module_name} merged={mergedQuery.data} />
            <CreditsPanel credits={creditsQuery.data} leaderboard={leaderboardQuery.data} />
            <PoolPanel pool={poolQuery.data} />
          </>
        ) : null}
      </div>
      <GuidanceDialog
        request={guidance}
        onClose={() => setGuidance(null)}
        onSaved={() => taskQuery.refresh()}
      />
    </div>
  );
}

function allOpen(current: { value: boolean }): boolean {
  return current.value;
}
