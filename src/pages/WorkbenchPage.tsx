/* Proof Workbench page (/workbench and /workbench/:taskId).
 *
 * Full-surface workbench aligned with the Host REST + MCP APIs, built in the
 * v2 avocado minimalist aesthetic with shared UI primitives.
 */

import { Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { useBeforeUnload, useBlocker, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { hasMcpCapability, hasPlannerFlow, hasVerifierPool } from '@/api/config';
import { ApiError, errorMessage } from '@/api/client';
import { commands, mcpToolResult, NOTE_PAGE_SIZE, reads } from '@/api/endpoints';
import type { ProposalRow, TaskDetail, TaskListItem, TaskNote } from '@/api/types';
import type { TreeOverview } from '@/api/taskTree';
import { ErrorBoundary } from '@/components/ErrorBoundary';
import { HealthRecoveryCard } from '@/components/HealthRecoveryCard';
import { MemberAuthGate } from '@/components/MemberAuthGate';
import { Badge, CopyButton, Modal, SubTabs, TabFallback, subTabPanelProps, type SubTab } from '@/components/ui';
import { formatClock, formatInteger } from '@/core/format';
import { useQuery } from '@/core/hooks';
import { useUnsavedDraftGuard } from '@/core/chunkRecovery';
import { createLocalEdits, LocalEditsContext, LocalEditsPreview, StrategyBackup, UnavailableNotes } from '@/features/workbench/DraftRevisions';
import { canPrefetchCode, routeChunk } from '@/core/routeChunk';
import { useSessionAccess } from '@/core/session';
import { CreateTaskModal } from '@/features/workbench/CreateTaskModal';
import type { PolicySaveToken } from '@/features/workbench/ProposalsPolicyTab';
import { TaskContext } from '@/features/workbench/TaskContext';
import { TaskDirectory } from '@/features/workbench/TaskDirectory';
import { useDirectoryOrigin } from '@/features/workbench/directoryNavigation';
import { useRememberTask } from '@/features/workbench/recentTask';
import { parseWorkbenchTab, type WorkbenchTabId } from '@/features/workbench/tabs';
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

function WorkbenchTabFallback() {
  return <TabFallback label="正在加载工作台页签…" />;
}

// Prefetch and the first visit share code only. A tab's reads stay tied to
// the active task and member, even when the code was warmed on another task.
const ProofTreeTab = routeChunk(
  () => import('@/features/workbench/ProofTreeTab').then((module) => module.ProofTreeTab), WorkbenchTabFallback,
);
const MergedProofTab = routeChunk(
  () => import('@/features/workbench/MergedProofTab').then((module) => module.MergedProofTab), WorkbenchTabFallback,
);
const NotesTab = routeChunk(
  () => import('@/features/workbench/NotesTab').then((module) => module.NotesTab), WorkbenchTabFallback,
);
const ProposalsPolicyTab = routeChunk(
  () => import('@/features/workbench/ProposalsPolicyTab').then((module) => module.ProposalsPolicyTab), WorkbenchTabFallback,
);
const VerificationsCreditsTab = routeChunk(
  () => import('@/features/workbench/VerificationsCreditsTab').then((module) => module.VerificationsCreditsTab),
  WorkbenchTabFallback,
);
const DraftVerifyTab = routeChunk(
  () => import('@/features/workbench/DraftVerifyTab').then((module) => module.DraftVerifyTab), WorkbenchTabFallback,
);

const WORKBENCH_TAB_PREFETCH: Record<WorkbenchTabId, () => Promise<unknown>> = {
  tree: ProofTreeTab.preload,
  merged: MergedProofTab.preload,
  notes: NotesTab.preload,
  proposals: ProposalsPolicyTab.preload,
  verifications: VerificationsCreditsTab.preload,
  draft: DraftVerifyTab.preload,
};

function prefetchWorkbenchTab(tab: WorkbenchTabId): void {
  if (!canPrefetchCode()) return;
  void WORKBENCH_TAB_PREFETCH[tab]().catch(() => undefined);
}

export function WorkbenchPage() {
  const { taskId } = useParams<{ taskId?: string }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const { directoryState, directorySearch } = useDirectoryOrigin();
  const selectedNodeId = searchParams.get('node');
  const navigate = useNavigate();
  const session = useSessionAccess();

  const hasMcp = hasMcpCapability(session.bootstrap);
  const showDraft = hasVerifierPool(session.bootstrap) || (hasMcp && session.bootstrap.remote_verifier === true);
  const selectedTab = parseWorkbenchTab(searchParams.get('tab'));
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
    }, { replace, state: directoryState });
  }, [setSearchParams, directoryState]);
  const hiddenTab = selectedTab === 'draft' && !showDraft;
  const activeTab = hiddenTab ? 'tree' : selectedTab;
  useEffect(() => {
    setVisitedTabs(new Set());
    setGuideKey((key) => key === editorKey ? key : null);
  }, [editorKey]);

  const needsNodes = activeTab === 'notes' || activeTab === 'proposals' || activeTab === 'draft';
  const {
    tasksQuery, switcherQuery, switcherChoices, taskQuery, waitingForNodes, nodeListError,
    editorLoading, editorUpdatedAt, pagedCatalog, disablePagedCatalog, showDirectory, openSwitcher, treeRevision, refreshOverview, observeNodeDetail,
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
  useRememberTask(canLoadWorkbench && task && !taskQuery.error ? taskId : undefined);
  useEffect(() => {
    if (!waitingForNodes && task && (activeTab === 'notes' || activeTab === 'draft')) {
      setVisitedTabs((visited) => visited.has(activeTab) ? visited : new Set(visited).add(activeTab));
    }
  }, [activeTab, editorKey, waitingForNodes, task]);
  // Anchor the Host clock when the task arrives, even if the draft tab opens much later.
  const serverTime = task?.server_time;
  const clockOffsetMs = useMemo(() => serverTime == null ? 0 : serverTime * 1000 - Date.now(), [serverTime]);
  const policySaveSequenceRef = useRef(0);
  const latestPolicySaveRef = useRef<PolicySaveToken | null>(null);

  useLayoutEffect(() => {
    policySaveSequenceRef.current = 0;
    latestPolicySaveRef.current = null;
  }, [editorKey]);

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
  const editorDenied = nodeListError instanceof ApiError && (nodeListError.unauthorized || nodeListError.status === 404);
  const listKey = canLoadWorkbench && task && !editorDenied ? editorKey : null;
  // Keep only completed pages here. Retrying or refreshing replaces the current page.
  const [storedHistory, setHistory] = useState<{ key: string; since: number; rows: TaskNote[] } | null>(null);
  const history = storedHistory?.key === listKey && activeTab === 'notes' ? storedHistory : null;
  useEffect(() => { setHistory(null); }, [listKey, activeTab]);
  const notesQuery = useQuery({
    key: listKey && `wb-notes:${listKey}:${history?.since ?? 'latest'}`,
    enabled: activeTab === 'notes',
    clearOnAccessError: true,
    fetcher: async (signal) => unwrapNotesEnvelope(await reads.taskNotes(session.client, taskId!, signal, history?.since)),
  });
  const notesPage = notesQuery.data;
  const [withdrawnNotes, setWithdrawnNotes] = useState<string | null>(null);
  const notesDenied = notesQuery.error instanceof ApiError && (notesQuery.error.unauthorized || notesQuery.error.status === 404);
  const notesUnavailable = notesDenied || (withdrawnNotes === editorKey && !notesPage);
  useLayoutEffect(() => {
    if (notesDenied) {
      setWithdrawnNotes(editorKey);
      setHistory(null);
    } else if (notesPage || withdrawnNotes !== listKey) {
      setWithdrawnNotes(null);
    }
  }, [notesDenied, editorKey, listKey, notesPage, withdrawnNotes]);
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
  const notesCount = notesUnavailable ? undefined : notesPage ? (historyRows ?? notesPage.notes).length : historyRows?.length || undefined;
  const lastNoteId = Number(historyRows?.at(-1)?.note_id);
  const loadMoreHistory = history && historyRows && notesPage && notesPage.notes.length === NOTE_PAGE_SIZE
    && Number.isSafeInteger(lastNoteId) && lastNoteId > history.since
    ? () => setHistory({ key: editorKey, since: lastNoteId, rows: historyRows })
    : undefined;

  // Some Hosts omit the pending queue from the task overview.
  const canListProposals = session.connected && (session.isPlanner || session.isProver);
  const hasNativeProposalsRest = session.bootstrap.capabilities?.includes('planner') ?? false;
  const hasMcpFallback = hasMcp;
  const hasProposalsChannel = hasNativeProposalsRest || hasMcpFallback;
  const proposalsQuery = useQuery({
    key: listKey && canListProposals && hasProposalsChannel && !task?.pending_proposals ? `wb-proposals:${listKey}` : null,
    enabled: activeTab === 'proposals' && hasProposalsChannel && (!waitingForNodes || Boolean(nodeListError)),
    clearOnAccessError: true,
    fetcher: async (signal) => {
      if (hasNativeProposalsRest) {
        try {
          const rest = await reads.taskProposals(session.client, taskId!, 'PENDING', signal);
          if (rest?.task_id !== undefined && rest.task_id !== taskId) {
            throw new Error('待审批提案与当前任务不匹配');
          }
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
      const result = mcpToolResult<{ task_id?: string; proposals: ProposalRow[] }>(reply);
      if (!result || typeof result === 'string' || !Array.isArray(result.proposals)) {
        throw new Error('Host 未返回待审批提案列表');
      }
      if (result.task_id !== undefined && result.task_id !== taskId) {
        throw new Error('待审批提案与当前任务不匹配');
      }
      return result.proposals;
    },
  });
  const pendingProposals = task?.pending_proposals ?? proposalsQuery.data;

  const canManage = useMemo(() => canManageTask(task, session), [task, session]);
  const isPlannerNonOwner = Boolean(task && session.isPlanner && !canManage);

  const openTask = useCallback(
    (nextTaskId: string) => {
      navigate(`/workbench/${encodeURIComponent(nextTaskId)}`, { state: directoryState });
    },
    [navigate, directoryState],
  );

  const backToDirectory = useCallback(() => {
    navigate({ pathname: '/workbench', search: directorySearch }, { state: directoryState });
  }, [navigate, directorySearch, directoryState]);

  const selectNode = useCallback((nodeId: string | null) => {
    setSearchParams((current) => {
      const next = new URLSearchParams(current);
      if (nodeId) next.set('node', nodeId); else next.delete('node');
      return next;
    }, { replace: true, state: directoryState });
  }, [setSearchParams, directoryState]);

  const jumpToNode = useCallback((nodeId: string) => {
    setSearchParams((current) => {
      const next = new URLSearchParams(current);
      next.delete('tab');
      next.set('node', nodeId);
      return next;
    }, { state: directoryState });
  }, [setSearchParams, directoryState]);

  const openDraftForNode = useCallback((nodeId: string) => {
    setSearchParams((current) => {
      const next = new URLSearchParams(current);
      next.set('tab', 'draft');
      next.set('node', nodeId);
      return next;
    }, { state: directoryState });
  }, [setSearchParams, directoryState]);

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
          key={'directory:' + createIdentity}
          tasks={tasks}
          loading={tasksQuery.loading || (!tasksQuery.error && !tasksQuery.data)}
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
            </>
          )}
          <WorkbenchPanel key={editorKey} unavailable={!task || waitingForNodes}
            waiting={Boolean(task && waitingForNodes)} error={task ? nodeListError : null} retry={taskQuery.refresh}>
            {({ setNoteDirty, setDraftDirty, setStrategyDirty, strategyDirty }) => task && (
              <div {...subTabPanelProps('wb-task', activeTab)}>
                {((activeTab === 'notes' && !waitingForNodes) || visitedTabs.has('notes')) && (
                  <div hidden={activeTab !== 'notes' || waitingForNodes}>
                    <ErrorBoundary label="任务笔记">
                      {notesUnavailable ? (
                        <UnavailableNotes
                          message={notesQuery.error ? errorMessage(notesQuery.error) : '正在重新核对访问权限。'}
                          retry={notesQuery.refresh}
                        />
                      ) : (
                        <NotesTab
                          task={task}
                          setNoteDirty={setNoteDirty}
                          query={notesQuery}
                          onJumpNode={jumpToNode}
                          onNotePosted={() => {
                            // The user may already have returned to latest while the POST was in flight.
                            setHistory(null);
                            refreshAll();
                          }}
                          historyRows={historyRows}
                          onToggleHistory={() => setHistory(history ? null : { key: editorKey, since: 0, rows: [] })}
                          onLoadMoreHistory={loadMoreHistory}
                        />
                      )}
                    </ErrorBoundary>
                  </div>
                )}
                {showDraft && ((activeTab === 'draft' && !waitingForNodes) || visitedTabs.has('draft')) && (
                  <div hidden={activeTab !== 'draft' || waitingForNodes}>
                    <ErrorBoundary label="草稿验证">
                      <DraftVerifyTab
                        active={activeTab === 'draft' && !waitingForNodes}
                        setDraftDirty={setDraftDirty}
                        onObserveNodeDetail={observeNodeDetail}
                        editorUpdatedAt={editorUpdatedAt}
                        editorReadFailed={!!(nodeListError || (!task.tree && taskQuery.error))}
                        clockOffsetMs={clockOffsetMs}
                        task={task}
                        initialNodeId={selectedNodeId}
                        onNodeChange={selectNode}
                        onVerified={taskQuery.refresh}
                      />
                    </ErrorBoundary>
                  </div>
                )}
                {((activeTab === 'proposals' && !waitingForNodes) || strategyDirty) && (
                  <div hidden={activeTab !== 'proposals' || waitingForNodes}>
                    <ErrorBoundary label="提案与策略">
                      <ProposalsPolicyTab
                        task={task}
                        setStrategyDirty={setStrategyDirty}
                        active={activeTab === 'proposals' && !waitingForNodes}
                        taskReadError={taskQuery.error ?? nodeListError}
                        taskRefreshing={taskQuery.loading || editorLoading}
                        taskUpdatedAt={task.tree && !task.tree.pending_proposals ? editorUpdatedAt : taskQuery.updatedAt}
                        proposals={pendingProposals}
                        query={proposalsQuery}
                        hasProposalsChannel={hasProposalsChannel}
                        canManage={canManage}
                        onJumpNode={jumpToNode}
                        onPolicySaveStarted={onPolicySaveStarted}
                        onMutated={(applyPolicy, saveToken) => {
                          if (!applyPolicy) return refreshAll();
                          if (!saveToken || saveToken !== latestPolicySaveRef.current || saveToken.taskId !== taskId) return;
                          // Retire the pre-save read before its continuation can overwrite the committed policy.
                          flushSync(() => {
                            taskQuery.mutate((current) => applyPolicy(current ?? task));
                            refreshAll();
                          });
                        }}
                      />
                    </ErrorBoundary>
                  </div>
                )}
                <ErrorBoundary key={activeTab} label="任务工作台内容">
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
                  {activeTab === 'verifications' && <VerificationsCreditsTab task={task} onJumpNode={jumpToNode} />}
                </ErrorBoundary>
              </div>
            )}
          </WorkbenchPanel>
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

interface WorkbenchEdits {
  setNoteDirty: (dirty: boolean) => void;
  setDraftDirty: (dirty: boolean) => void;
  setStrategyDirty: (dirty: boolean) => void;
  strategyDirty: boolean;
}

// The keyed panel owns exactly one blocker for all editors, even while a
// different tab is loading. Editors retain their actual text in memory.
function WorkbenchPanel({ unavailable, waiting, error, retry, children }: {
  unavailable: boolean;
  waiting: boolean;
  error: Error | null;
  retry: () => void;
  children: (edits: WorkbenchEdits) => React.ReactNode;
}) {
  const [local] = useState(createLocalEdits);
  const [noteDirty, setNoteDirty] = useState(false);
  const [draftDirty, setDraftDirty] = useState(false);
  const [strategyDirty, setStrategyDirty] = useState(false);
  const [strategyCopies, setStrategyCopies] = useState<string[]>([]);
  useLayoutEffect(() => {
    if (!unavailable) return;
    const text = local.strategy;
    if (text) setStrategyCopies((copies) => copies.includes(text) ? copies : [text, ...copies]);
    local.strategy = '';
    setStrategyDirty(false);
  }, [local, unavailable]);
  const edits = [
    noteDirty && '未发布的笔记',
    draftDirty && 'Lean 草稿',
    (strategyDirty || strategyCopies.length > 0) && '未保存的策略或审批说明',
  ].filter(Boolean);
  const dirty = edits.length > 0;
  useUnsavedDraftGuard(dirty);
  const blocker = useBlocker(({ currentLocation, nextLocation }) =>
    dirty && currentLocation.pathname !== nextLocation.pathname);

  // The last in-flight save can succeed while the confirmation is open.
  useEffect(() => {
    if (!dirty && blocker.state === 'blocked') blocker.proceed();
  }, [dirty, blocker]);

  return (
    <>
      {dirty && <WarnBeforeUnload />}
      {dirty && blocker.state === 'blocked' && (
        <Modal open size="sm" title={noteDirty && edits.length === 1 ? '笔记尚未发布' : '有未保存的内容'}
          onClose={blocker.reset} footer={
            <>
              <button type="button" className="button" onClick={blocker.reset}>留在任务</button>
              <button type="button" className="button button-danger" onClick={blocker.proceed}>丢弃并离开</button>
            </>
          }>
          <p>离开任务将丢弃{edits.join('、')}。</p>
        </Modal>
      )}
      {error && (
        <div className="notice" role="alert">
          读取编辑器节点列表失败：{errorMessage(error)}
          <button type="button" className="button button-small" onClick={retry}>重试</button>
        </div>
      )}
      {waiting && !error && <TabFallback label="正在加载编辑器节点列表…" />}
      {strategyCopies.length > 0 && <StrategyBackup copies={strategyCopies} discard={() => setStrategyCopies([])} />}
      {unavailable ? (
        (draftDirty || noteDirty) && <LocalEditsPreview edits={local} />
      ) : (
        <LocalEditsContext.Provider value={local}>
          <Suspense fallback={<WorkbenchTabFallback />}>
            {children({ setNoteDirty, setDraftDirty, setStrategyDirty, strategyDirty })}
          </Suspense>
        </LocalEditsContext.Provider>
      )}
    </>
  );
}

function WarnBeforeUnload() {
  useBeforeUnload((event) => {
    event.preventDefault();
    event.returnValue = '';
  });
  return null;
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
