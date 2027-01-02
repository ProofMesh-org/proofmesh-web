/* Proof Workbench page (/workbench and /workbench/:taskId).
 *
 * Full-surface workbench aligned with the Host REST + MCP APIs, built in the
 * v2 avocado minimalist aesthetic with shared UI primitives.
 */

import { Suspense, lazy, useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { hasMcpCapability, hasPlannerFlow, hasVerifierPool } from '@/api/config';
import { ApiError, errorMessage } from '@/api/client';
import { commands, mcpToolResult, NOTE_PAGE_SIZE, reads } from '@/api/endpoints';
import type { ProposalRow, TaskDetail, TaskListItem, TaskNote } from '@/api/types';
import type { TreeOverview } from '@/api/taskTree';
import { ErrorBoundary } from '@/components/ErrorBoundary';
import { HealthRecoveryCard } from '@/components/HealthRecoveryCard';
import { MemberAuthGate } from '@/components/MemberAuthGate';
import { Badge, CopyButton, SubTabs, TabFallback, subTabPanelProps, type SubTab } from '@/components/ui';
import { formatClock, formatInteger } from '@/core/format';
import { useQuery } from '@/core/hooks';
import { useSessionAccess } from '@/core/session';
import { CreateTaskModal } from '@/features/workbench/CreateTaskModal';
import type { PolicySaveToken } from '@/features/workbench/ProposalsPolicyTab';
import { TaskContext } from '@/features/workbench/TaskContext';
import { TaskDirectory } from '@/features/workbench/TaskDirectory';
import { useWorkbenchReads } from '@/features/workbench/useWorkbenchReads';
import {
  canManageTask,
  capSelectOptions,
  taskNodeCounts,
  taskProgress,
  taskStatusMeta,
  stripUntrustedDelimiter,
  unwrapNotesEnvelope,
  useCappedSelectFilter,
} from '@/features/workbench/utils';
import '@/styles/workbench.css';

type WorkbenchTabId =
  | 'tree'
  | 'merged'
  | 'notes'
  | 'proposals'
  | 'verifications'
  | 'draft';

const WORKBENCH_TABS = new Set<WorkbenchTabId>([
  'tree',
  'merged',
  'notes',
  'proposals',
  'verifications',
  'draft',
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
const loadVerificationsCreditsTab = () => import('@/features/workbench/VerificationsCreditsTab');
const loadDraftVerifyTab = () => import('@/features/workbench/DraftVerifyTab');

const ProofTreeTab = lazy(() => loadProofTreeTab().then((module) => ({ default: module.ProofTreeTab })));
const MergedProofTab = lazy(() => loadMergedProofTab().then((module) => ({ default: module.MergedProofTab })));
const NotesTab = lazy(() => loadNotesTab().then((module) => ({ default: module.NotesTab })));
const ProposalsPolicyTab = lazy(() =>
  loadProposalsPolicyTab().then((module) => ({ default: module.ProposalsPolicyTab })),
);
const VerificationsCreditsTab = lazy(() =>
  loadVerificationsCreditsTab().then((module) => ({ default: module.VerificationsCreditsTab })),
);
const DraftVerifyTab = lazy(() =>
  loadDraftVerifyTab().then((module) => ({ default: module.DraftVerifyTab })),
);

const WORKBENCH_TAB_PREFETCH: Record<WorkbenchTabId, () => Promise<unknown>> = {
  tree: loadProofTreeTab,
  merged: loadMergedProofTab,
  notes: loadNotesTab,
  proposals: loadProposalsPolicyTab,
  verifications: loadVerificationsCreditsTab,
  draft: loadDraftVerifyTab,
};

function prefetchWorkbenchTab(tab: WorkbenchTabId): void {
  void WORKBENCH_TAB_PREFETCH[tab]().catch(() => undefined);
}

export function WorkbenchPage() {
  const { taskId } = useParams<{ taskId?: string }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const selectedNodeId = searchParams.get('node');
  const navigate = useNavigate();
  const session = useSessionAccess();

  const hasMcp = hasMcpCapability(session.bootstrap);
  const showDraft = hasVerifierPool(session.bootstrap) || (hasMcp && session.bootstrap.remote_verifier === true);
  const selectedTab = parseWorkbenchTab(searchParams.get('tab'));
  // Preload the active workbench tab chunk in parallel with taskTree/overview
  // reads instead of waiting for the task header to resolve before downloading.
  useEffect(() => {
    if (taskId) prefetchWorkbenchTab(selectedTab);
  }, [taskId, selectedTab]);
  const { verifierOnly, canCreateTask } = session;
  const canLoadWorkbench =
    session.bootstrapReady && session.canOpenWorkbench && session.rolesReady && !verifierOnly;
  const canVerifyDraft = showDraft && hasMcp && session.connected && session.rolesReady && !verifierOnly;

  // A health poll may suspend creation for the same member. Keep their
  // unsent draft mounted, but never transfer it to a different session.
  const createIdentity = JSON.stringify([session.authEpoch, session.memberId]);
  const [createOwner, setCreateOwner] = useState<string | null>(null);
  const [catalogRevision, bumpCatalogRevision] = useReducer((revision: number) => revision + 1, 0);
  useEffect(() => {
    setCreateOwner(owner => owner === createIdentity ? owner : null);
  }, [createIdentity]);
  const [guideKey, setGuideKey] = useState<string | null>(null);
  const editorKey = JSON.stringify([taskId, session.memberId, session.authEpoch]);
  const [visitedTabs, setVisitedTabs] = useState<Set<WorkbenchTabId>>(() => new Set());
  const selectTab = useCallback((tab: WorkbenchTabId, replace = false) => {
    setSearchParams((current) => {
      const next = new URLSearchParams(current);
      if (tab === 'tree') next.delete('tab');
      else next.set('tab', tab);
      return next;
    }, { replace });
  }, [setSearchParams]);
  const hiddenTab = selectedTab === 'draft' && !showDraft;
  const activeTab = hiddenTab ? 'tree' : selectedTab;
  useEffect(() => {
    setVisitedTabs(new Set());
    setGuideKey((key) => key === editorKey ? key : null);
  }, [editorKey]);

  useEffect(() => {
    if (selectedTab === 'notes' || selectedTab === 'draft') {
      setVisitedTabs((visited) => new Set(visited).add(selectedTab));
    }
  }, [selectedTab, editorKey]);

  const needsNodes = activeTab === 'notes' || activeTab === 'proposals' || activeTab === 'draft';
  const {
    tasksQuery, switcherQuery, switcherChoices, taskQuery, waitingForNodes, nodeListError,
    pagedCatalog, disablePagedCatalog, showDirectory, openSwitcher, treeRevision, refreshOverview, observeNodeDetail,
  } = useWorkbenchReads(taskId, canLoadWorkbench, needsNodes);
  const tasks: TaskListItem[] = tasksQuery.data ?? [];
  const {
    isLarge: isLargeSwitcher,
    filter: switcherFilter,
    setFilter: setSwitcherFilter,
    effectiveQuery: effectiveSwitcherQuery,
  } = useCappedSelectFilter(switcherChoices.length);
  const cappedSwitcher = useMemo(
    () =>
      capSelectOptions(switcherChoices, {
        query: effectiveSwitcherQuery,
        selectedKey: taskId,
        keyOf: (item) => item.task_id,
        textOf: (item) => `${item.module_name} ${item.task_id}`,
      }),
    [switcherChoices, effectiveSwitcherQuery, taskId],
  );
  const task = taskQuery.data?.task_id === taskId ? taskQuery.data : null;
  // Anchor the Host clock when the task arrives, even if the draft tab opens much later.
  const serverTime = task?.server_time;
  const clockOffsetMs = useMemo(() => serverTime == null ? 0 : serverTime * 1000 - Date.now(), [serverTime]);
  const policySaveSequenceRef = useRef(0);
  const latestPolicySaveRef = useRef<PolicySaveToken | null>(null);

  useEffect(() => {
    policySaveSequenceRef.current = 0;
    latestPolicySaveRef.current = null;
  }, [taskId]);

  const onPolicySaveStarted = useCallback((savingTaskId: string): PolicySaveToken => {
    const saveToken = { taskId: savingTaskId, sequence: policySaveSequenceRef.current + 1 };
    policySaveSequenceRef.current = saveToken.sequence;
    latestPolicySaveRef.current = saveToken;
    return saveToken;
  }, []);

  useEffect(() => {
    document.title = taskId
      ? `${task?.module_name || taskId} · 证明工作台 · ProofMesh`
      : '证明工作台 · ProofMesh';
  }, [taskId, task?.module_name]);

  // Keep the last loaded counts when switching tabs, but only fetch the visible list.
  const listKey = canLoadWorkbench && task ? `${task.task_id}:${session.authEpoch}` : null;
  // Keep only completed pages here. Retrying or refreshing replaces the current page.
  const [history, setHistory] = useState<{ since: number; rows: TaskNote[] } | null>(null);
  useEffect(() => { setHistory(null); }, [editorKey, activeTab]);
  const notesQuery = useQuery({
    key: listKey && `wb-notes:${listKey}:${history?.since ?? 'latest'}`,
    enabled: activeTab === 'notes',
    fetcher: async (signal) => unwrapNotesEnvelope(await reads.taskNotes(session.client, taskId!, signal, history?.since)),
  });
  const notesPage = notesQuery.data;
  const historyRows = useMemo(() => {
    if (!history || !notesPage) return history?.rows;
    // The Host generates a fresh delimiter per response. Unwrap once before appending.
    const byId = new Map(history.rows.map((note) => [String(note.note_id), note]));
    for (const note of notesPage.notes) {
      byId.set(String(note.note_id), {
        ...note, content: stripUntrustedDelimiter(note.content, notesPage.untrusted_data_delimiter),
      });
    }
    return [...byId.values()];
  }, [history, notesPage]);
  const notesCount = notesPage ? (historyRows ?? notesPage.notes).length : historyRows?.length || undefined;
  const lastNoteId = Number(historyRows?.at(-1)?.note_id);
  const loadMoreHistory = history && historyRows && notesPage && notesPage.notes.length === NOTE_PAGE_SIZE
    && Number.isSafeInteger(lastNoteId) && lastNoteId > history.since
    ? () => setHistory({ since: lastNoteId, rows: historyRows })
    : undefined;

  // Some Hosts omit the pending queue from the task overview.
  const canListProposals = session.connected && (session.isPlanner || session.isProver);
  const hasNativeProposalsRest = session.bootstrap.capabilities?.includes('planner') ?? false;
  const hasMcpFallback = hasMcp;
  const hasProposalsChannel = hasNativeProposalsRest || hasMcpFallback;
  const proposalsQuery = useQuery({
    key: listKey && canListProposals && hasProposalsChannel && !task?.pending_proposals ? `wb-proposals:${listKey}` : null,
    enabled: activeTab === 'proposals' && hasProposalsChannel,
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
      if (!hasMcpFallback) {
        throw new Error('当前 Host 未启用提案查询能力（planner / mcp）');
      }
      const reply = await commands.callMcpTool(
        session.client,
        'replan_node',
        { action: 'list', task_id: taskId!, status: 'PENDING' },
        signal,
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

  const selectNode = useCallback((nodeId: string | null) => {
    setSearchParams((current) => {
      const next = new URLSearchParams(current);
      if (nodeId) next.set('node', nodeId); else next.delete('node');
      return next;
    }, { replace: true });
  }, [setSearchParams]);

  const jumpToNode = useCallback((nodeId: string) => {
    setSearchParams((current) => {
      const next = new URLSearchParams(current);
      next.delete('tab');
      next.set('node', nodeId);
      return next;
    });
  }, [setSearchParams]);

  const openDraftForNode = useCallback((nodeId: string) => {
    setSearchParams((current) => {
      const next = new URLSearchParams(current);
      next.set('tab', 'draft');
      next.set('node', nodeId);
      return next;
    });
  }, [setSearchParams]);

  const refreshAll = () => {
    taskQuery.refresh();
    if (showDirectory) switcherQuery.refresh();
    if (activeTab === 'notes') notesQuery.refresh();
    if (activeTab === 'proposals') proposalsQuery.refresh();
  };

  const subTabs: Array<SubTab<WorkbenchTabId>> = [
    { id: 'tree', label: '证明树', count: task?.tree?.counts.ALL ?? task?.nodes?.length ?? 0 },
    { id: 'merged', label: '合并证明' },
    { id: 'notes', label: '笔记与公告', count: notesCount },
    { id: 'proposals', label: '提案与策略', count: pendingProposals?.length },
    { id: 'verifications', label: '任务贡献' },
  ];
  if (showDraft) subTabs.push({ id: 'draft', label: '草稿验证' });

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
        <MemberAuthGate />
      </div>
    );
  }

  if (session.connected && !session.rolesReady) {
    return (
      <div className="workbench stack">
        <div className="page-head">
          <h1>证明工作台</h1>
        </div>
        {session.healthFailed ? (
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
        <MemberAuthGate verifierOnly />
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
          pagedCatalog={pagedCatalog}
          catalogRevision={catalogRevision}
          onCatalogUnsupported={disablePagedCatalog}
          onRefresh={tasksQuery.refresh}
          onOpenCreate={() => setCreateOwner(createIdentity)}
        />
      ) : (
        <div className="stack">
          {/* Task Detail Top Bar */}
          <div className="wb-detail-nav">
            <div className="cluster">
              <button type="button" className="button button-small button-quiet" onClick={backToDirectory}>
                ← 返回目录
              </button>
              {!showDirectory ? (
                <button type="button" className="button button-small button-quiet" onClick={openSwitcher}>快速切换任务</button>
              ) : switcherQuery.error && !switcherChoices.length ? (
                <button type="button" className="button button-small" onClick={switcherQuery.refresh}>重试读取目录</button>
              ) : switcherQuery.loading && !switcherChoices.length ? (
                <span className="hint" role="status">正在读取目录…</span>
              ) : switcherChoices.length > 0 ? (
                <div className="cluster" style={{ gap: 6 }}>
                  {isLargeSwitcher ? (
                    <input
                      type="search"
                      className="input select-small"
                      aria-label="筛选切换任务"
                      placeholder={`筛选任务（共 ${formatInteger(switcherChoices.length)} 个）…`}
                      value={switcherFilter}
                      onChange={(event) => setSwitcherFilter(event.target.value)}
                      style={{ width: 200 }}
                    />
                  ) : null}
                  <label className="wb-switcher">
                    <span className="sr-only">快速切换任务</span>
                    <select
                      className="select select-small"
                      aria-label="快速切换任务"
                      value={cappedSwitcher.visible.some((item) => item.task_id === taskId) ? taskId : ''}
                      onChange={(event) => {
                        if (event.target.value) openTask(event.target.value);
                      }}
                    >
                      {!cappedSwitcher.visible.some((item) => item.task_id === taskId) ? (
                        <option value="">{taskId}</option>
                      ) : null}
                      {cappedSwitcher.visible.map((item) => (
                        <option key={item.task_id} value={item.task_id}>
                          {item.module_name} · {item.task_id}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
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
                  onClick={() => setCreateOwner(createIdentity)}
                >
                  创建任务
                </button>
              ) : null}
            </div>
          </div>

          {guideKey === editorKey && canCreateTask && hasPlannerFlow(session.bootstrap) && (
            <FirstSplitGuide taskId={taskId} onDismiss={() => setGuideKey(null)} />
          )}
          {taskQuery.error && task ? (
            <p className="notice" role="alert">
              任务刷新失败，仍显示最近成功的数据：{errorMessage(taskQuery.error)}
              {taskQuery.updatedAt > 0 ? ` · 最近成功读取于 ${formatClock((performance.timeOrigin + taskQuery.updatedAt) / 1000)}` : ''}
              <button type="button" className="button button-small" onClick={taskQuery.refresh}>重试</button>
            </p>
          ) : null}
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
                  onChange={selectTab}
                  label="任务工作台子页"
                  idPrefix="wb-task"
                  onPrefetch={prefetchWorkbenchTab}
                />
              </div>

              <div {...subTabPanelProps('wb-task', activeTab)}>
                <WorkbenchPanel waiting={waitingForNodes} error={nodeListError} retry={taskQuery.refresh}>
                  {(activeTab === 'notes' || visitedTabs.has('notes')) && (
                    <div hidden={activeTab !== 'notes'}>
                      <ErrorBoundary key={editorKey} label="任务笔记">
                        <NotesTab
                          task={task}
                          query={notesQuery}
                          onJumpNode={jumpToNode}
                          onNotePosted={() => {
                            // The user may already have returned to latest while the POST was in flight.
                            setHistory(null);
                            refreshAll();
                          }}
                          historyRows={historyRows}
                          onToggleHistory={() => setHistory(history ? null : { since: 0, rows: [] })}
                          onLoadMoreHistory={loadMoreHistory}
                        />
                      </ErrorBoundary>
                    </div>
                  )}
                  {showDraft && (activeTab === 'draft' || visitedTabs.has('draft')) && (
                    <div hidden={activeTab !== 'draft'}>
                      <ErrorBoundary key={editorKey} label="草稿验证">
                        <DraftVerifyTab
                          clockOffsetMs={clockOffsetMs}
                          task={task}
                          initialNodeId={selectedNodeId}
                          onNodeChange={selectNode}
                          onVerified={taskQuery.refresh}
                        />
                      </ErrorBoundary>
                    </div>
                  )}
                  <ErrorBoundary key={`${editorKey}:${activeTab}`} label="任务工作台内容">
                    {activeTab === 'tree' && (
                      <ProofTreeTab
                        key={session.authEpoch}
                        taskUpdatedAt={task.tree ? treeRevision : taskQuery.updatedAt}
                        refreshOverview={refreshOverview}
                        task={task.tree ?? task}
                        selectedNodeId={selectedNodeId}
                        onSelectNode={selectNode}
                        canManage={canManage}
                        canVerifyDraft={canVerifyDraft}
                        isPlannerNonOwner={isPlannerNonOwner}
                        onOpenDraft={openDraftForNode}
                        onObserveNodeDetail={observeNodeDetail}
                        onMutated={refreshAll}
                      />
                    )}
                    {activeTab === 'merged' && <MergedProofTab task={task} />}
                    {activeTab === 'proposals' && (
                      <ProposalsPolicyTab
                        task={task}
                        proposals={pendingProposals}
                        query={proposalsQuery}
                        hasProposalsChannel={hasProposalsChannel}
                        canManage={canManage}
                        onJumpNode={jumpToNode}
                        onPolicySaveStarted={onPolicySaveStarted}
                        onMutated={(applyPolicy, saveToken) => {
                          if (!applyPolicy) return refreshAll();
                          const latestSave = latestPolicySaveRef.current;
                          if (
                            !saveToken
                            || saveToken.taskId !== taskId
                            || latestSave?.taskId !== saveToken.taskId
                            || saveToken.sequence < latestSave.sequence
                          ) {
                            return;
                          }
                          // Retire the pre-save read before its continuation can overwrite the committed policy.
                          flushSync(() => {
                            taskQuery.mutate((current) => applyPolicy(current ?? task));
                            refreshAll();
                          });
                        }}
                      />
                    )}
                    {activeTab === 'verifications' && <VerificationsCreditsTab task={task} onJumpNode={jumpToNode} />}
                  </ErrorBoundary>
                </WorkbenchPanel>
              </div>
            </>
          )}
        </div>
      )}

      <CreateTaskModal
        key={createIdentity}
        open={createOwner === createIdentity}
        onClose={() => setCreateOwner(null)}
        onCreated={(created) => {
          setGuideKey(JSON.stringify([created.task_id, session.memberId, session.authEpoch]));
          bumpCatalogRevision();
          tasksQuery.refresh();
          openTask(created.task_id);
        }}
      />
    </div>
  );
}

function FirstSplitGuide({ taskId, onDismiss }: { taskId: string; onDismiss: () => void }) {
  const prompt = `请通过 proofmesh-planner 调用 inspect_task 读取任务 ${JSON.stringify(taskId)} 的根命题和依赖。先判断能否直接证明。需要协作时，提出首轮拆题方案，说明各引理的用途和依赖，等我确认后再调用 decompose_node。`;
  return (
    <section className="card stack wb-first-split" aria-label="首轮拆题引导">
      <div className="cluster">
        <strong>让已连接 proofmesh-planner 的 AI 助手规划首轮拆题</strong>
        <CopyButton text={prompt} label="首轮拆题提示词" />
        <button type="button" className="button button-small button-quiet" onClick={onDismiss}>收起引导</button>
      </div>
      <p className="hint">{prompt}</p>
    </section>
  );
}

function WorkbenchPanel({ waiting, error, retry, children }: {
  waiting: boolean;
  error: Error | null;
  retry: () => void;
  children: React.ReactNode;
}) {
  return (
    <>
      {error && (
        <div className="notice" role="alert">
          读取编辑器节点列表失败：{errorMessage(error)}
          <button type="button" className="button button-small" onClick={retry}>重试</button>
        </div>
      )}
      {waiting
        ? !error && <TabFallback label="正在加载编辑器节点列表…" />
        : <Suspense fallback={<TabFallback label="正在加载工作台页签…" />}>{children}</Suspense>}
    </>
  );
}

function TaskHeroCard({ task }: { task: TaskDetail & { tree?: TreeOverview } }) {
  const staged = task.tree
    ? task.tree.counts.STAGED
    : task.nodes?.filter(node => node.status === 'STAGED').length;
  const verifying = task.tree
    ? task.tree.counts.VERIFYING
    : typeof task.verifying_nodes === 'number'
      ? task.verifying_nodes
      : (task.nodes?.filter(node => node.status === 'VERIFYING').length || undefined);
  const status = taskStatusMeta(task.status);
  const progress = taskProgress(task);
  const counts = taskNodeCounts(task);
  const dispatchOff = task.dispatch_enabled === false;
  const pausedCount = counts.paused;

  return (
    <section className="card wb-hero-card" aria-label="任务概览">
      <div className="stack" data-gap="sm">
        <h1 className="wb-hero-title">{task.module_name}</h1>
        <div className="wb-hero-top">
          <div className="cluster wb-hero-badges" style={{ gap: 8 }}>
            <span className="wb-mono wb-task-id">{task.task_id}</span>
            <CopyButton text={task.task_id} label="任务 ID" />
            <Badge tone={status.tone}>{status.label}</Badge>
            {task.catalogue_paused ? <Badge tone="pit">目录暂停</Badge> : null}
            {dispatchOff ? <Badge tone="muted">已停派</Badge> : null}
            <Badge tone="muted">优先级 {task.priority}</Badge>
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
              <span>待认领 {formatInteger(counts.open)}</span>
              <span>证明中 {formatInteger(counts.leased)}</span>
              {staged !== undefined && Number.isSafeInteger(staged) && staged > 0 &&
                <span>等待首证 {formatInteger(staged)}</span>}
              {verifying !== undefined && Number.isSafeInteger(verifying) && verifying >= 0 &&
                <span>核验中 {formatInteger(verifying)}</span>}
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

        <TaskContext key={task.task_id} task={task} />
      </div>
    </section>
  );
}
