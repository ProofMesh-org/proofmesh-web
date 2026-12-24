/* Proof Workbench page (/workbench and /workbench/:taskId).
 *
 * Full-surface workbench aligned with the Host REST + MCP APIs, built in the
 * v2 avocado minimalist aesthetic with shared UI primitives.
 */

import { Suspense, lazy, useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { hasToolkit, hasVerifierPool } from '@/api/config';
import { ApiError, errorMessage } from '@/api/client';
import { commands, mcpToolResult, reads } from '@/api/endpoints';
import type { ProposalRow, TaskDetail, TaskListItem, TaskNotesResponse, TaskNote } from '@/api/types';
import { CopyButton } from '@/components/CopyButton';
import { ErrorBoundary } from '@/components/ErrorBoundary';
import { HealthRecoveryCard } from '@/components/HealthRecoveryCard';
import { Badge, LeanCode, SubTabs, TabFallback, subTabPanelProps, type SubTab } from '@/components/ui';
import { formatInteger } from '@/core/format';
import { useQuery } from '@/core/hooks';
import { useSession } from '@/core/session';
import { WorkbenchAuthGate } from '@/features/workbench/AuthGate';
import { CreateTaskModal } from '@/features/workbench/CreateTaskModal';
import { TaskDirectory } from '@/features/workbench/TaskDirectory';
import {
  canManageTask,
  isVerifierOnlyRoles,
  taskNodeCounts,
  taskProgress,
  taskStatusMeta,
} from '@/features/workbench/utils';
import '@/styles/workbench.css';

type WorkbenchTabId =
  | 'tree'
  | 'merged'
  | 'notes'
  | 'proposals'
  | 'explorations'
  | 'verifications'
  | 'draft'
  | 'toolkit';

const WORKBENCH_TABS = new Set<WorkbenchTabId>([
  'tree',
  'merged',
  'notes',
  'proposals',
  'explorations',
  'verifications',
  'draft',
  'toolkit',
]);

function parseWorkbenchTab(raw: string | null): WorkbenchTabId {
  return raw && WORKBENCH_TABS.has(raw as WorkbenchTabId) ? (raw as WorkbenchTabId) : 'tree';
}

/* Each workbench surface is a separate chunk. The task directory remains
 * eager, while panels that are never opened cost no parse/eval on first load. */
const loadProofTreeTab = () => import('@/features/workbench/ProofTreeTab');
const loadMergedProofTab = () => import('@/features/workbench/MergedProofTab');
const loadNotesTab = () => import('@/features/workbench/NotesTab');
const loadProposalsPolicyTab = () => import('@/features/workbench/ProposalsPolicyTab');
const loadExplorationsTab = () => import('@/features/workbench/ExplorationsTab');
const loadVerificationsCreditsTab = () => import('@/features/workbench/VerificationsCreditsTab');
const loadDraftVerifyTab = () => import('@/features/workbench/DraftVerifyTab');
const loadToolkitSearchTab = () => import('@/features/workbench/ToolkitSearchTab');

const ProofTreeTab = lazy(() => loadProofTreeTab().then((module) => ({ default: module.ProofTreeTab })));
const MergedProofTab = lazy(() => loadMergedProofTab().then((module) => ({ default: module.MergedProofTab })));
const NotesTab = lazy(() => loadNotesTab().then((module) => ({ default: module.NotesTab })));
const ProposalsPolicyTab = lazy(() =>
  loadProposalsPolicyTab().then((module) => ({ default: module.ProposalsPolicyTab })),
);
const ExplorationsTab = lazy(() =>
  loadExplorationsTab().then((module) => ({ default: module.ExplorationsTab })),
);
const VerificationsCreditsTab = lazy(() =>
  loadVerificationsCreditsTab().then((module) => ({ default: module.VerificationsCreditsTab })),
);
const DraftVerifyTab = lazy(() =>
  loadDraftVerifyTab().then((module) => ({ default: module.DraftVerifyTab })),
);
const ToolkitSearchTab = lazy(() =>
  loadToolkitSearchTab().then((module) => ({ default: module.ToolkitSearchTab })),
);

const WORKBENCH_TAB_PREFETCH: Record<WorkbenchTabId, () => Promise<unknown>> = {
  tree: loadProofTreeTab,
  merged: loadMergedProofTab,
  notes: loadNotesTab,
  proposals: loadProposalsPolicyTab,
  explorations: loadExplorationsTab,
  verifications: loadVerificationsCreditsTab,
  draft: loadDraftVerifyTab,
  toolkit: loadToolkitSearchTab,
};

function prefetchWorkbenchTab(tab: WorkbenchTabId): void {
  void WORKBENCH_TAB_PREFETCH[tab]().catch(() => undefined);
}

export function WorkbenchPage() {
  const { taskId } = useParams<{ taskId?: string }>();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const session = useSession();

  // Native route manifests do not expose the legacy exploration endpoints.
  const showExplorations = session.bootstrap.capabilities === undefined;
  const showVerification = hasVerifierPool(session.bootstrap);
  const showToolkit = hasToolkit(session.bootstrap);
  const requestedTab = parseWorkbenchTab(searchParams.get('tab'));
  const verifierOnly = session.connected && isVerifierOnlyRoles(session.roles);
  const canLoadWorkbench =
    session.bootstrapReady && session.canOpenWorkbench && session.rolesReady && !verifierOnly;
  const canCreateTask = session.isPlanner || session.isAdmin;
  const canVerifyDraft = showVerification && session.connected && session.rolesReady && !verifierOnly;

  const [createOpen, setCreateOpen] = useState(false);
  const [selectedTab, setSelectedTab] = useState<WorkbenchTabId>(requestedTab);
  const hiddenTab =
    (selectedTab === 'explorations' && !showExplorations) ||
    (selectedTab === 'draft' && !showVerification) ||
    (selectedTab === 'toolkit' && !showToolkit);
  const activeTab = hiddenTab ? 'tree' : selectedTab;
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [draftNodeId, setDraftNodeId] = useState<string | null>(null);
  const [notesSinceId, setNotesSinceId] = useState<number | null>(null);
  const [notesCount, setNotesCount] = useState<number | undefined>(undefined);

  useEffect(() => {
    setNotesSinceId(null);
    setNotesCount(undefined);
  }, [taskId, session.authEpoch]);

  useEffect(() => {
    document.title = taskId ? `${taskId} · 证明工作台 · ProofMesh` : '证明工作台 · ProofMesh';
  }, [taskId]);

  /* Reset per-task UI state when navigating between tasks. */
  useEffect(() => {
    setSelectedTab(requestedTab);
    setSelectedNodeId(null);
    setDraftNodeId(null);
  }, [taskId, requestedTab]);

  const tasksQuery = useQuery<TaskListItem[]>({
    key: canLoadWorkbench ? `wb-tasks:${session.authEpoch}` : null,
    enabled: canLoadWorkbench,
    fetcher: (signal) => reads.tasks(session.client, signal),
  });

  const taskQuery = useQuery<TaskDetail>({
    key: canLoadWorkbench && taskId ? `wb-task:${taskId}:${session.authEpoch}` : null,
    enabled: canLoadWorkbench && Boolean(taskId),
    fetcher: (signal) => reads.taskSummary(session.client, taskId!, signal),
  });

  const tasks = tasksQuery.data ?? [];
  const task = taskQuery.data?.task_id === taskId ? taskQuery.data : null;

  // Keep the last loaded counts when switching tabs, but only fetch the visible list.
  const listKey = canLoadWorkbench && task ? `${task.task_id}:${session.authEpoch}` : null;
  const notesQuery = useQuery<TaskNotesResponse | TaskNote[]>({
    key: listKey && `wb-notes:${listKey}:${notesSinceId ?? 'latest'}`,
    enabled: activeTab === 'notes',
    fetcher: (signal) => reads.taskNotes(session.client, taskId!, signal, notesSinceId),
  });
  const explorationsQuery = useQuery({
    key: listKey && `wb-explorations:${listKey}`,
    enabled: activeTab === 'explorations',
    fetcher: (signal) => reads.taskExplorations(session.client, taskId!, { limit: 50 }, signal),
  });
  // Some Hosts omit the pending queue from the task overview.
  const canListProposals = session.connected && (session.isPlanner || session.roles.includes('prover'));
  const hasNativeProposalsRest = session.bootstrap.capabilities?.includes('planner') ?? false;
  const hasMcpFallback = session.bootstrap.capabilities === undefined || session.bootstrap.capabilities.includes('mcp');
  const proposalsQuery = useQuery({
    key: listKey && canListProposals && !task?.pending_proposals ? `wb-proposals:${listKey}` : null,
    enabled: activeTab === 'proposals',
    fetcher: async (signal) => {
      if (hasNativeProposalsRest) {
        try {
          const rest = await reads.taskProposals(session.client, taskId!, 'PENDING', signal);
          if (rest && Array.isArray(rest.proposals)) return rest.proposals;
        } catch (caught) {
          if (!(caught instanceof ApiError && caught.status === 404 && hasMcpFallback)) {
            throw caught;
          }
        }
      }
      const reply = await commands.callMcpTool(
        session.client, 'list_replan_proposals', { task_id: taskId!, status: 'PENDING' }, signal,
      );
      const result = mcpToolResult<{ proposals: ProposalRow[] }>(reply);
      if (!result || typeof result === 'string' || !Array.isArray(result.proposals)) {
        throw new Error('Host 未返回待审批提案列表');
      }
      return result.proposals;
    },
  });
  const pendingProposals = task?.pending_proposals ?? proposalsQuery.data;

  const canManage = useMemo(() => canManageTask(task, session), [task, session]);
  const isPlannerNonOwner = Boolean(task && session.isPlanner && !canManage);

  const openTask = useCallback(
    (nextTaskId: string) => {
      navigate(`/workbench/${encodeURIComponent(nextTaskId)}`);
    },
    [navigate],
  );

  const backToDirectory = useCallback(() => {
    navigate('/workbench');
  }, [navigate]);

  const jumpToNode = useCallback((nodeId: string) => {
    setNotesSinceId(null);
    setSelectedNodeId(nodeId);
    setSelectedTab('tree');
  }, []);

  const openDraftForNode = useCallback((nodeId: string) => {
    setDraftNodeId(nodeId);
    setSelectedTab('draft');
  }, []);

  const refreshAll = () => {
    taskQuery.refresh();
    tasksQuery.refresh();
    if (activeTab === 'notes') notesQuery.refresh();
    if (activeTab === 'explorations') explorationsQuery.refresh();
    if (activeTab === 'proposals') proposalsQuery.refresh();
  };

  const refreshAfterNote = () => {
    taskQuery.refresh();
    if (notesSinceId === null) notesQuery.refresh();
    else setNotesSinceId(null);
  };

  const subTabs: Array<SubTab<WorkbenchTabId>> = [
    { id: 'tree', label: '证明树', count: task?.nodes?.length ?? 0 },
    { id: 'merged', label: '合并证明' },
    { id: 'notes', label: '笔记与公告', count: notesSinceId !== null ? notesCount : (Array.isArray(notesQuery.data) ? notesQuery.data.length : notesQuery.data?.notes.length) },
    { id: 'proposals', label: '提案与策略', count: pendingProposals?.length },
  ];
  if (showExplorations) {
    subTabs.push({ id: 'explorations', label: '探索工单', count: explorationsQuery.data?.orders?.length });
  }
  subTabs.push({ id: 'verifications', label: showVerification ? '验证与贡献' : '任务贡献' });
  if (showVerification) subTabs.push({ id: 'draft', label: '草稿验证' });
  if (showToolkit) subTabs.push({ id: 'toolkit', label: '工具库检索' });

  /* Wait for bootstrap before showing auth gate to avoid flashing (#66). */
  if (!session.bootstrapReady) {
    return (
      <div className="workbench stack">
        <div className="page-head">
          <h1>证明工作台</h1>
        </div>
        <div className="card skeleton-card" aria-busy="true" />
      </div>
    );
  }

  if (!session.canOpenWorkbench) {
    return (
      <div className="workbench stack">
        <div className="page-head">
          <h1>证明工作台</h1>
        </div>
        <WorkbenchAuthGate />
      </div>
    );
  }

  if (session.connected && !session.rolesReady) {
    return (
      <div className="workbench stack">
        <div className="page-head">
          <h1>证明工作台</h1>
        </div>
        {session.healthError ? (
          <HealthRecoveryCard />
        ) : (
          <div className="card skeleton-card" aria-busy="true" />
        )}
      </div>
    );
  }

  if (verifierOnly) {
    return (
      <div className="workbench stack">
        <div className="page-head">
          <h1>证明工作台</h1>
        </div>
        <WorkbenchAuthGate verifierOnly />
      </div>
    );
  }

  return (
    <div className="workbench stack">
      {!taskId ? (
        <TaskDirectory
          tasks={tasks}
          loading={tasksQuery.loading}
          error={tasksQuery.error}
          canCreate={canCreateTask}
          onSelect={openTask}
          onRefresh={tasksQuery.refresh}
          onOpenCreate={() => setCreateOpen(true)}
        />
      ) : (
        <div className="stack">
          {/* Task Detail Top Bar */}
          <div className="wb-detail-nav">
            <div className="cluster">
              <button type="button" className="button button-small button-quiet" onClick={backToDirectory}>
                ← 返回目录
              </button>
              {tasks.length > 0 ? (
                <label className="wb-switcher">
                  <span className="sr-only">快速切换任务</span>
                  <select
                    className="select select-small"
                    aria-label="快速切换任务"
                    value={tasks.some((item) => item.task_id === taskId) ? taskId : ''}
                    onChange={(event) => {
                      if (event.target.value) openTask(event.target.value);
                    }}
                  >
                    {!tasks.some((item) => item.task_id === taskId) ? (
                      <option value="">{taskId}</option>
                    ) : null}
                    {tasks.map((item) => (
                      <option key={item.task_id} value={item.task_id}>
                        {item.task_id} · {item.module_name}
                      </option>
                    ))}
                  </select>
                </label>
              ) : null}
            </div>

            <div className="cluster">
              <button
                type="button"
                className="button button-small button-quiet"
                onClick={refreshAll}
                disabled={taskQuery.loading}
              >
                {taskQuery.loading ? '刷新中…' : '刷新任务'}
              </button>
              {canCreateTask ? (
                <button
                  type="button"
                  className="button button-small button-primary"
                  onClick={() => setCreateOpen(true)}
                >
                  创建任务
                </button>
              ) : null}
            </div>
          </div>

          {taskQuery.error && !task ? (
            <section className="card empty-state" role="alert">
              <p>无法加载任务 {taskId}：{errorMessage(taskQuery.error)}</p>
              <div className="cluster">
                <button type="button" className="button button-small" onClick={taskQuery.refresh}>
                  重试
                </button>
                <button type="button" className="button button-small button-quiet" onClick={backToDirectory}>
                  返回目录
                </button>
              </div>
            </section>
          ) : !task ? (
            <div className="card skeleton-card" aria-busy="true" />
          ) : (
            <>
              <TaskHeroCard task={task} />

              <div className="wb-subtabs-wrap">
                <SubTabs
                  tabs={subTabs}
                  value={activeTab}
                  onChange={(next) => {
                    if (selectedTab === 'notes' && next !== 'notes') setNotesSinceId(null);
                    setSelectedTab(next);
                  }}
                  label="任务工作台子页"
                  idPrefix="wb-task"
                  onPrefetch={prefetchWorkbenchTab}
                />
              </div>

              <div {...subTabPanelProps('wb-task', activeTab)}>
                <ErrorBoundary key={`${task.task_id}:${activeTab}`} label="任务工作台内容">
                  <Suspense fallback={<TabFallback label="正在加载工作台页签…" />}>
                    {activeTab === 'tree' ? (
                      <ProofTreeTab
                        task={task}
                        selectedNodeId={selectedNodeId}
                        onSelectNode={setSelectedNodeId}
                        canManage={canManage}
                        canVerifyDraft={canVerifyDraft}
                        isPlannerNonOwner={isPlannerNonOwner}
                        onOpenDraft={openDraftForNode}
                        onMutated={refreshAll}
                      />
                    ) : null}

                    {activeTab === 'merged' ? <MergedProofTab task={task} /> : null}

                    {activeTab === 'notes' ? (
                      <NotesTab task={task} query={notesQuery} onJumpNode={jumpToNode} onNotePosted={refreshAfterNote}
                        onBrowseHistory={() => setNotesSinceId(0)} onLatestRecords={() => setNotesSinceId(null)}
                        onLoadMoreHistory={(cursor) => setNotesSinceId(cursor)} onCountChange={setNotesCount}
                        historyMode={notesSinceId !== null} />
                    ) : null}

                    {activeTab === 'proposals' ? (
                      <ProposalsPolicyTab
                        task={task}
                        proposals={pendingProposals}
                        query={proposalsQuery}
                        canManage={canManage}
                        onJumpNode={jumpToNode}
                        onMutated={refreshAll}
                      />
                    ) : null}

                    {activeTab === 'explorations' ? (
                      <ExplorationsTab task={task} query={explorationsQuery} onJumpNode={jumpToNode} onAdopted={refreshAll} />
                    ) : null}

                    {activeTab === 'verifications' ? (
                      <VerificationsCreditsTab task={task} onJumpNode={jumpToNode} />
                    ) : null}

                    {activeTab === 'draft' ? (
                      <DraftVerifyTab
                        task={task}
                        initialNodeId={draftNodeId ?? selectedNodeId}
                        onVerified={taskQuery.refresh}
                      />
                    ) : null}

                    {activeTab === 'toolkit' && showToolkit ? <ToolkitSearchTab task={task} /> : null}
                  </Suspense>
                </ErrorBoundary>
              </div>
            </>
          )}
        </div>
      )}

      <CreateTaskModal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        onCreated={(created) => {
          tasksQuery.refresh();
          openTask(created.task_id);
        }}
      />
    </div>
  );
}

function TaskHeroCard({ task }: { task: TaskDetail }) {
  const status = taskStatusMeta(task.status);
  const progress = taskProgress(task);
  const counts = taskNodeCounts(task);
  const dispatchOff = task.dispatch_enabled === false;
  const pausedCount = counts.paused;

  return (
    <section className="card wb-hero-card" aria-label="任务概览">
      <div className="stack" data-gap="sm">
        <div className="wb-hero-top">
          <div className="stack" data-gap="sm">
            <div className="cluster" style={{ gap: 8 }}>
              <span className="wb-mono wb-task-id">{task.task_id}</span>
              <CopyButton text={task.task_id} label="任务 ID" />
              <Badge tone={status.tone}>{status.label}</Badge>
              {task.catalogue_paused ? <Badge tone="pit">目录暂停</Badge> : null}
              {dispatchOff ? <Badge tone="muted">派发已关闭</Badge> : null}
              <Badge tone="muted">P{task.priority}</Badge>
            </div>
            <h1 className="wb-hero-title">{task.module_name}</h1>
          </div>

          <div className="wb-hero-progress">
            <div className="wb-progress-meta">
              <span>验证进度</span>
              <span className="wb-mono">
                {formatInteger(progress.verified)} / {formatInteger(progress.total)} ({progress.pct}%)
              </span>
            </div>
            <div className="wb-progress-track" role="progressbar" aria-valuenow={progress.pct} aria-valuemin={0} aria-valuemax={100} aria-label="叶子验证进度">
              <span className="wb-progress-fill" style={{ width: `${progress.pct}%` }} />
            </div>
            <div className="wb-task-metrics">
              <span>开放 {formatInteger(counts.open)}</span>
              <span>证明中 {formatInteger(counts.leased)}</span>
              <span>待重规划 {formatInteger(counts.needsReplan)}</span>
              {pausedCount > 0 ? <span className="wb-metric-warn">暂停 {formatInteger(pausedCount)}</span> : null}
            </div>
          </div>
        </div>

        <div className="cluster wb-hero-meta">
          <span className="hint">负责：{task.owner_planner || '未指定'}</span>
          {task.co_planners?.length ? <span className="hint">协作：{task.co_planners.join('、')}</span> : null}
          {task.backend ? <span className="hint">后端：{task.backend}</span> : null}
          {task.imports?.length ? (
            <span className="hint wb-mono">导入：{task.imports.join(', ')}</span>
          ) : null}
          {(task.tags ?? []).map((tag) => (
            <span key={tag} className="wb-chip">
              {tag}
            </span>
          ))}
        </div>

        {(task.frozen_statement || task.shared_prelude) ? (
          <details className="wb-disclosure">
            <summary>查看根冻结命题与共享前置代码</summary>
            <div className="stack" style={{ marginTop: 12 }}>
              {task.frozen_statement ? (
                <LeanCode code={task.frozen_statement} title="frozen_statement" maxHeight={200} />
              ) : null}
              {task.shared_prelude ? (
                <LeanCode code={task.shared_prelude} title="shared_prelude" maxHeight={200} />
              ) : null}
            </div>
          </details>
        ) : null}
      </div>
    </section>
  );
}
