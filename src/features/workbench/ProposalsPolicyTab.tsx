/* Sub-tab 4: Replan proposals review + Task policy viewer/editor. */

import { memo, useCallback, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { ApiError, errorMessage } from '@/api/client';
import { hasGoldbachAdmin, hasPlannerCapability } from '@/api/config';
import { commands } from '@/api/endpoints';
import type { ProposalRow, TaskDetail, TaskPolicyBody, TaskPolicyResult } from '@/api/types';
import { Badge, LeanCode, Modal, useConfirm, useToast } from '@/components/ui';
import { isGoldbachGapId } from '@/config/domains';
import { useUnsavedDraftGuard } from '@/core/chunkRecovery';
import { summarizeText } from '@/core/format';
import type { QueryResult } from '@/core/hooks';
import { canApproveProposals, useSession } from '@/core/session';
import { useLocalEdits } from './DraftRevisions';
import { approvalBlock, reviewBlock, reviewReceipt, type ReviewTarget } from './proposalReview';
import { canManageTask, checkLabel, difficultyLabel, nodeChangeError, parseListInput } from './utils';

export interface ProposalsPolicyTabProps {
  task: TaskDetail;
  proposals: ProposalRow[] | null;
  query: QueryResult<ProposalRow[]>;
  active?: boolean;
  taskReadError?: Error | null;
  taskRefreshing?: boolean;
  taskUpdatedAt?: number;
  setStrategyDirty?: (dirty: boolean) => void;
  hasProposalsChannel?: boolean;
  canManage: boolean;
  onJumpNode: (nodeId: string) => void;
  onPolicySaveStarted: (taskId: string) => PolicySaveToken;
  onMutated: (applyPolicy?: (current: TaskDetail) => TaskDetail, saveToken?: PolicySaveToken) => void;
}

export interface PolicySaveToken {
  taskId: string;
  sequence: number;
}

interface PolicyDraftSnapshot {
  priority: string;
  dispatchEnabled: boolean;
  ownerPlanner: string;
  coPlannersRaw: string;
  tagsRaw: string;
  explorationEnabled: boolean;
  maxActive: string;
  draftLimit: string;
  cataloguePaused: boolean;
}

const policyLabels: Record<keyof PolicyDraftSnapshot, string> = {
  priority: '优先级', dispatchEnabled: '派发', ownerPlanner: '负责 Planner', coPlannersRaw: '协作 Planner',
  tagsRaw: '任务标签', explorationEnabled: '协同探索', maxActive: '同时探索上限',
  draftLimit: '探索草稿上限', cataloguePaused: '目录级暂停',
};

function policyDraftFromTask(task: TaskDetail): PolicyDraftSnapshot {
  return {
    priority: String(task.priority ?? 10),
    dispatchEnabled: Boolean(task.dispatch_enabled),
    ownerPlanner: task.owner_planner ?? '',
    coPlannersRaw: (task.co_planners ?? []).join(', '),
    tagsRaw: (task.tags ?? []).join(', '),
    explorationEnabled: Boolean(task.exploration?.enabled),
    maxActive: String(task.exploration?.max_active ?? 0),
    draftLimit: task.exploration?.draft_limit != null ? String(task.exploration.draft_limit) : '',
    cataloguePaused: Boolean(task.catalogue_paused),
  };
}

function tagsMatch(left: string[], right: string[]): boolean {
  return JSON.stringify([...left].sort()) === JSON.stringify([...right].sort());
}

function tagsDraftChanged(tagsRaw: string, baseline: string[]): boolean {
  return tagsRaw !== baseline.join(', ') && !tagsMatch(parseListInput(tagsRaw), baseline);
}

function coPlannersMatch(left: string[], right: string[]): boolean {
  return JSON.stringify([...new Set(left)].sort()) === JSON.stringify([...new Set(right)].sort());
}

function coPlannersDraftChanged(raw: string, baseline: string[]): boolean {
  return !coPlannersMatch(parseListInput(raw), baseline);
}

function applySavedPolicy(task: TaskDetail, body: TaskPolicyBody, saved: Partial<TaskPolicyResult>): TaskDetail {
  // Commit only submitted fields, using the acknowledged input when the Host omits a value.
  const next = { ...task };
  if (body.priority !== undefined) next.priority = saved.priority ?? body.priority;
  if (body.dispatch_enabled !== undefined) {
    next.dispatch_enabled = Boolean(saved.dispatch_enabled ?? body.dispatch_enabled);
  }
  if (body.owner_planner !== undefined) {
    next.owner_planner = saved.owner_planner === undefined ? body.owner_planner : saved.owner_planner;
  }
  if (body.co_planners !== undefined) next.co_planners = saved.co_planners ?? body.co_planners;
  if (body.tags !== undefined) next.tags = saved.tags ?? body.tags;
  if (body.catalogue_paused !== undefined) next.catalogue_paused = saved.catalogue_paused ?? body.catalogue_paused;
  const { exploration_enabled: enabled, exploration_active_limit: maxActive, exploration_draft_limit: draftLimit } = body;
  if (enabled !== undefined || maxActive !== undefined || draftLimit !== undefined) {
    next.exploration = { ...task.exploration };
    if (enabled !== undefined) next.exploration.enabled = enabled;
    if (maxActive !== undefined) next.exploration.max_active = maxActive;
    if (draftLimit !== undefined) next.exploration.draft_limit = draftLimit;
  }
  return next;
}

function extractReviewDiagnostic(caught: unknown): string {
  if (!(caught instanceof ApiError) || !caught.body || typeof caught.body !== 'object') return '';
  const body = caught.body as Record<string, unknown>;
  if (typeof body.diagnostic === 'string' && body.diagnostic.trim()) {
    return body.diagnostic.trim();
  }
  if (Array.isArray(body.errors)) {
    const joined = body.errors
      .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
      .join('\n')
      .trim();
    if (joined) return joined;
  }
  return '';
}

const INITIAL_VISIBLE_PROPOSALS = 30;
const LOAD_MORE_PROPOSALS = 60;

const ProposalCardsList = memo(function ProposalCardsList({
  proposals,
  nodesById,
  accessBlock,
  legacyWorkbench,
  locked,
  rowBlock,
  onJumpNode,
  onOpenReview,
  onViewDetail,
}: {
  proposals: ProposalRow[];
  nodesById: ReadonlyMap<string, TaskDetail['nodes'][number]>;
  accessBlock: string;
  legacyWorkbench: boolean;
  locked: boolean;
  rowBlock: (proposal: ProposalRow) => string;
  onJumpNode: (nodeId: string) => void;
  onOpenReview: (proposal: ProposalRow, decision: 'approve' | 'reject') => void;
  onViewDetail: (id: string) => void;
}) {
  const [limitState, setLimitState] = useState<{ rows: ProposalRow[]; limit: number }>(() => ({
    rows: proposals,
    limit: INITIAL_VISIBLE_PROPOSALS,
  }));
  const maxVisible = limitState.rows === proposals ? limitState.limit : INITIAL_VISIBLE_PROPOSALS;
  const visibleProposals =
    proposals.length > maxVisible ? proposals.slice(0, maxVisible) : proposals;
  const remaining = Math.max(0, proposals.length - visibleProposals.length);

  return (
    <div className="stack">
      {visibleProposals.map((proposal) => {
        const targetNode = nodesById.get(proposal.target_node_id);
        const blocked = rowBlock(proposal);
        const cannotApprove = approvalBlock(proposal, targetNode, legacyWorkbench);
        const isStaleVersion =
          proposal.target_version != null &&
          targetNode?.version != null &&
          targetNode.version !== proposal.target_version;
        const rationalePreview = summarizeText(proposal.rationale || '', 160, 3);
        const detailChips = [
          proposal.child_specs?.length ? `新子节点 ${proposal.child_specs.length} 个` : null,
          proposal.keep_children?.length ? `保留 ${proposal.keep_children.length} 个` : null,
          proposal.shared_child_ids?.length ? `共享复用 ${proposal.shared_child_ids.length} 个` : null,
          proposal.glue_helpers ? '含辅助引理' : null,
          proposal.glue_proof ? '含胶水证明' : null,
        ].filter((item): item is string => Boolean(item));
        const hasExpandableDetail =
          rationalePreview.truncated || detailChips.length > 0;
        return (
          <article key={proposal.proposal_id} className="wb-proposal-card">
            <div className="wb-proposal-head">
              <div className="cluster" style={{ gap: 8 }}>
                <span className="wb-mono wb-proposal-id">{proposal.proposal_id}</span>
                <button
                  type="button"
                  className="wb-chip wb-chip-button wb-mono"
                  onClick={() => onJumpNode(proposal.target_node_id)}
                >
                  目标节点 {proposal.target_node_id}
                </button>
                {proposal.target_version != null ? (
                  <Badge tone={isStaleVersion ? 'pit' : 'muted'}>
                    {isStaleVersion
                      ? `版本已过期（提案 v${proposal.target_version} / 当前 v${targetNode?.version}）`
                      : `目标 v${proposal.target_version}`}
                  </Badge>
                ) : null}
                <Badge tone="flesh">
                  提案人 {proposal.proposer_member}{proposal.proposer_tier ? ` · ${proposal.proposer_tier}` : null}
                </Badge>
                {proposal.glue_check ? (
                  <Badge tone="skin">胶水：{checkLabel(proposal.glue_check)}</Badge>
                ) : null}
              </div>
              {!accessBlock && blocked ? (
                <span className="muted">{blocked}</span>
              ) : !blocked ? (
                <div className="cluster" style={{ gap: 8 }}>
                  {cannotApprove ? <span className="muted">{cannotApprove}</span> : null}
                  <button
                    type="button"
                    className="button button-small button-primary"
                    disabled={Boolean(cannotApprove || locked)}
                    onClick={() => onOpenReview(proposal, 'approve')}
                  >
                    批准提案
                  </button>
                  <button
                    type="button"
                    className="button button-small button-danger"
                    disabled={Boolean(locked)}
                    onClick={() => onOpenReview(proposal, 'reject')}
                  >
                    驳回提案
                  </button>
                </div>
              ) : null}
            </div>

            {rationalePreview.summary ? (
              <p className="wb-proposal-rationale">{rationalePreview.summary}</p>
            ) : null}

            <div className="cluster" style={{ gap: 8 }}>
              {detailChips.map((chip) => (
                <span key={chip} className="wb-chip">
                  {chip}
                </span>
              ))}
              {hasExpandableDetail ? (
                <button
                  type="button"
                  className="button button-small button-quiet"
                  onClick={() => onViewDetail(proposal.proposal_id)}
                >
                  查看提案详情
                </button>
              ) : null}
            </div>
          </article>
        );
      })}
      {remaining > 0 ? (
        <div className="cluster" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
          <span className="hint">
            已显示前 {visibleProposals.length} / {proposals.length} 条待审批提案
          </span>
          <button
            type="button"
            className="button button-small button-quiet"
            onClick={() =>
              setLimitState({
                rows: proposals,
                limit: Math.min(proposals.length, maxVisible + LOAD_MORE_PROPOSALS),
              })
            }
          >
            继续加载 {Math.min(LOAD_MORE_PROPOSALS, remaining)} 条提案
          </button>
        </div>
      ) : null}
    </div>
  );
});

export function ProposalsPolicyTab({
  task,
  proposals,
  query,
  active = true,
  taskReadError,
  taskRefreshing = false,
  taskUpdatedAt = 0,
  setStrategyDirty,
  hasProposalsChannel = true,
  canManage,
  onJumpNode,
  onPolicySaveStarted,
  onMutated,
}: ProposalsPolicyTabProps) {
  const session = useSession();
  const { client, health, isAdmin, bootstrap } = session;
  const canEditMembership = canManageTask(task, session, { changeMembers: true });
  const legacyWorkbench = bootstrap.capabilities === undefined;
  const hasPlanner = hasPlannerCapability(bootstrap);
  const canEditPolicy = canManage && hasPlanner;
  const canEditExploration = health?.planner_configures_exploration === true;
  const toast = useToast();
  const confirm = useConfirm();
  const mounted = useRef(true);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  // An unnamed Host credential may manage policy but cannot review a proposal.
  const reviewer = session.memberId ?? '';
  const accessBlock = !hasPlanner ? '站点暂不支持审批'
    : !reviewer.trim() ? '审批需要具名成员，请切换账号。'
    : session.healthFailed || health?.member_id !== reviewer ? '未能确认审批人身份，请刷新账号。'
    : !canManage || !canManageTask(task, session) || !canApproveProposals(health)
      ? '当前账号没有此任务的审批权限。' : '';
  const readError = taskReadError ?? query.error;
  const refreshing = taskRefreshing || query.loading;
  const listUpdatedAt = task.pending_proposals ? taskUpdatedAt : query.updatedAt;
  const nodesById = useMemo(() => new Map(task.nodes.map((node) => [node.node_id, node])), [task.nodes]);
  const jumpNodeRef = useRef(onJumpNode);
  useLayoutEffect(() => {
    jumpNodeRef.current = onJumpNode;
  }, [onJumpNode]);
  const handleJumpNode = useCallback((nodeId: string) => jumpNodeRef.current(nodeId), []);

  /* Proposal review modal state */
  const [viewingId, setViewingId] = useState<string | null>(null);
  const viewingProposal = proposals?.find((row) => row.proposal_id === viewingId);
  const [reviewTarget, setReviewTarget] = useState<ReviewTarget | null>(null);
  const [reviewHidden, setReviewHidden] = useState(false);
  const [readback, setReadback] = useState<{ id: string; since: number } | null>(null);
  const [deniedProposal, setDeniedProposal] = useState<string | null>(null);
  const [checkedVersion, setCheckedVersion] = useState<string | null>(null);
  const [reviewNote, setReviewNote] = useState('');
  const [smallCase, setSmallCase] = useState('');
  const [counterexample, setCounterexample] = useState('');
  const [reviewBusy, setReviewBusy] = useState(false);
  const submittingReview = useRef(false);
  const [reviewError, setReviewError] = useState('');
  const [reviewDiagnostic, setReviewDiagnostic] = useState('');
  const reviewNoteRef = useRef<HTMLTextAreaElement>(null);

  const reviewDirty = Boolean(reviewTarget && (reviewNote || smallCase || counterexample));
  const reviewRow = proposals?.find((row) => row.proposal_id === reviewTarget?.proposal.proposal_id);
  const reviewNode = reviewRow && nodesById.get(reviewRow.target_node_id);
  const rowBlock = useCallback((row: ProposalRow) => accessBlock || reviewBlock(row, task.task_id, reviewer) ||
    (readError ? '读取失败，请先刷新任务。' : '') ||
    (deniedProposal === row.proposal_id ? '此身份的审批请求已被拒绝，请切换成员。' : '') ||
    (readback?.id === row.proposal_id && listUpdatedAt <= readback.since ? '请先刷新核对审批结果。' : ''),
    [accessBlock, task.task_id, reviewer, readError, deniedProposal, readback, listUpdatedAt]);
  const proposalChanged = useMemo(() => reviewTarget && reviewRow && reviewRow !== reviewTarget.proposal &&
    JSON.stringify(reviewRow) !== JSON.stringify(reviewTarget.proposal), [reviewRow, reviewTarget]);
  const targetBlock = !reviewTarget ? ''
    : !reviewRow || reviewTarget.taskId !== task.task_id || reviewTarget.reviewer !== reviewer
      ? '当前待审列表中已找不到原提案，请刷新后核对。'
      : rowBlock(reviewRow) || (proposalChanged ? '提案内容已变化，请重新打开核对。' : '');
  const versionBlock = reviewRow && reviewTarget
    ? approvalBlock(reviewRow, reviewNode, legacyWorkbench) ||
      (reviewTarget.nodeVersion !== reviewNode?.version ? '节点版本已变化，不能批准旧提案。' : '')
    : '';
  const versionKey = JSON.stringify([reviewNode?.version, reviewNode?.status]);
  const decisionBlocked = Boolean(targetBlock || refreshing || (versionBlock &&
    (reviewTarget?.decision === 'approve' || checkedVersion !== versionKey)));

  const openReview = useCallback((proposal: ProposalRow, decision: 'approve' | 'reject') => {
    const node = nodesById.get(proposal.target_node_id);
    if (!active || reviewBusy || refreshing || rowBlock(proposal) ||
        (decision === 'approve' && approvalBlock(proposal, node, legacyWorkbench))) return;
    setReviewTarget({ proposal, decision, taskId: task.task_id, reviewer, nodeVersion: node?.version });
    setReviewHidden(false);
    setCheckedVersion(null);
    setReviewNote('');
    setSmallCase('');
    setCounterexample('');
    setReviewError('');
    setReviewDiagnostic('');
  }, [active, reviewBusy, refreshing, rowBlock, nodesById, legacyWorkbench, task.task_id, reviewer]);

  const closeReview = async () => {
    if (reviewBusy) {
      setReviewHidden(true);
      return;
    }
    if (reviewDirty && !await confirm({
      title: '放弃未提交的审批说明？', confirmLabel: '放弃说明', cancelLabel: '继续编辑', tone: 'danger',
    })) return;
    setReviewTarget(null);
  };

  const submitReview = async (event: FormEvent) => {
    event.preventDefault();
    if (!active || !reviewTarget || decisionBlocked || submittingReview.current) return;
    const { proposal, decision } = reviewTarget;
    if (decision === 'reject' && !reviewNote.trim()) {
      setReviewError('驳回提案时必须填写审批说明（review_note）');
      setReviewDiagnostic('');
      return;
    }
    submittingReview.current = true;
    setReviewBusy(true);
    setReviewError('');
    setReviewDiagnostic('');
    const checkResult = (pending: boolean) => {
      setReviewError(pending
        ? '提案仍在核验，尚未批准。刷新后如仍待审，可稍后再次确认批准。'
        : '审批结果待核对，请刷新任务确认提案状态，避免重复提交。');
      setReadback({ id: proposal.proposal_id, since: performance.now() });
      onMutated();
    };
    try {
      const result = await commands.reviewProposal(client, task.task_id, proposal.proposal_id, {
        decision,
        review_note: reviewNote.trim(),
        ...(decision === 'reject' && smallCase.trim() ? { small_case: smallCase.trim() } : {}),
        ...(decision === 'reject' && counterexample.trim() ? { counterexample: counterexample.trim() } : {}),
      });
      if (!mounted.current) return;
      const outcome = reviewReceipt(result, reviewTarget);
      if (outcome !== 'confirmed') return checkResult(outcome === 'pending');
      toast.show(
        decision === 'approve'
          ? `已批准提案 ${proposal.proposal_id}`
          : `已驳回提案 ${proposal.proposal_id}`,
        { tone: 'success' },
      );
      setReviewTarget(null);
      setReadback({ id: proposal.proposal_id, since: performance.now() });
      onMutated();
    } catch (caught) {
      if (!mounted.current) return;
      if (!(caught instanceof ApiError)) return checkResult(false);
      if (caught.status >= 500 || caught.status === 409 || caught.status < 400) {
        const receipt = caught.body && typeof caught.body === 'object' ? caught.body : null;
        return checkResult(reviewReceipt(receipt, reviewTarget) === 'pending');
      }
      const namedRequired = caught.message.includes('named_member_required');
      const selfReview = caught.message.includes('self_review_forbidden');
      if (namedRequired || selfReview) setDeniedProposal(proposal.proposal_id);
      setReviewError(namedRequired ? '审批需要具名成员，请切换账号。'
        : selfReview ? '你提交的提案需由其他有权限的成员复核。' : nodeChangeError(errorMessage(caught)));
      setReviewDiagnostic(extractReviewDiagnostic(caught));
    } finally {
      submittingReview.current = false;
      setReviewBusy(false);
    }
  };

  /* Policy editor state */
  const [priority, setPriority] = useState(String(task.priority ?? 10));
  const [dispatchEnabled, setDispatchEnabled] = useState(Boolean(task.dispatch_enabled));
  const [ownerPlanner, setOwnerPlanner] = useState(task.owner_planner ?? '');
  const [coPlannersRaw, setCoPlannersRaw] = useState((task.co_planners ?? []).join(', '));
  const [tagsRaw, setTagsRaw] = useState((task.tags ?? []).join(', '));
  const [explorationEnabled, setExplorationEnabled] = useState(Boolean(task.exploration?.enabled));
  const [maxActive, setMaxActive] = useState(String(task.exploration?.max_active ?? 0));
  const [draftLimit, setDraftLimit] = useState(
    task.exploration?.draft_limit != null ? String(task.exploration.draft_limit) : '',
  );
  const [cataloguePaused, setCataloguePaused] = useState(Boolean(task.catalogue_paused));
  const [policyBusy, setPolicyBusy] = useState(false);
  const [policyError, setPolicyError] = useState('');
  const lastTaskPolicyRef = useRef<PolicyDraftSnapshot | null>(null);
  const submittedDraftRef = useRef<PolicyDraftSnapshot | null>(null);
  const tagsBaselineRef = useRef<string[]>([...(task.tags ?? [])]);
  const tagsBaselineTaskIdRef = useRef(task.task_id);
  const coPlannersBaselineRef = useRef<string[]>([...(task.co_planners ?? [])]);
  const coPlannersBaselineTaskIdRef = useRef(task.task_id);

  const currentDraft: PolicyDraftSnapshot = {
    priority, dispatchEnabled, ownerPlanner, coPlannersRaw, tagsRaw, explorationEnabled,
    maxActive, draftLimit, cataloguePaused,
  };
  const baseline = policyDraftFromTask(task);
  const policyDirty = priority !== baseline.priority || dispatchEnabled !== baseline.dispatchEnabled ||
    ownerPlanner.trim() !== baseline.ownerPlanner || coPlannersDraftChanged(coPlannersRaw, task.co_planners ?? []) ||
    tagsDraftChanged(tagsRaw, task.tags ?? []) || explorationEnabled !== baseline.explorationEnabled ||
    maxActive !== baseline.maxActive || draftLimit !== baseline.draftLimit || cataloguePaused !== baseline.cataloguePaused;
  const dirty = policyDirty || reviewDirty || reviewBusy;
  useUnsavedDraftGuard(dirty);
  useLayoutEffect(() => { setStrategyDirty?.(dirty); }, [dirty, setStrategyDirty]);

  // A newer policy or proposal may no longer be the same object. Preserve
  // changed fields for copying only, never a server baseline or a decision.
  const edits = useLocalEdits();
  useLayoutEffect(() => {
    const lines: string[] = [];
    if (policyDirty) {
      for (const key of Object.keys(currentDraft) as (keyof PolicyDraftSnapshot)[]) {
        const value = currentDraft[key];
        if (value !== baseline[key]) {
          const display = typeof value === 'boolean' ? (value ? '开启' : '关闭') : value;
          lines.push(`${policyLabels[key]}：${display || '（空）'}`);
        }
      }
    }
    if (reviewDirty) {
      if (reviewNote) lines.push(`审批说明：${reviewNote}`);
      if (smallCase) lines.push(`小例子：${smallCase}`);
      if (counterexample) lines.push(`反例：${counterexample}`);
    }
    edits.strategy = lines.join('\n');
  });

  const policySignature = JSON.stringify({
    id: task.task_id,
    priority: task.priority,
    dispatch_enabled: task.dispatch_enabled,
    owner_planner: task.owner_planner,
    co_planners: task.co_planners ?? [],
    tags: task.tags ?? [],
    catalogue_paused: Boolean(task.catalogue_paused),
    exploration: task.exploration ?? null,
  });

  // Reconcile the baseline before the form can receive input. A passive
  // effect can overwrite the first edit with the previous render's values.
  useLayoutEffect(() => {
    const nextTaskDraft = policyDraftFromTask(task);
    const previousTaskDraft = lastTaskPolicyRef.current;
    const submittedDraft = submittedDraftRef.current;
    const taskChanged = tagsBaselineTaskIdRef.current !== task.task_id;
    const coPlannersTaskChanged = coPlannersBaselineTaskIdRef.current !== task.task_id;
    if (taskChanged) {
      tagsBaselineRef.current = [...(task.tags ?? [])];
      tagsBaselineTaskIdRef.current = task.task_id;
    }
    if (coPlannersTaskChanged) {
      coPlannersBaselineRef.current = [...(task.co_planners ?? [])];
      coPlannersBaselineTaskIdRef.current = task.task_id;
    }
    const preserveDraft = (field: keyof PolicyDraftSnapshot) => {
      const reference = submittedDraft ?? previousTaskDraft;
      return reference !== null && currentDraft[field] !== reference[field];
    };
    const preserveTagsDraft = !taskChanged && tagsDraftChanged(tagsRaw, tagsBaselineRef.current);
    const preserveCoPlannersDraft = !coPlannersTaskChanged && coPlannersDraftChanged(coPlannersRaw, coPlannersBaselineRef.current);

    if (!preserveDraft('priority')) setPriority(nextTaskDraft.priority);
    if (!preserveDraft('dispatchEnabled')) setDispatchEnabled(nextTaskDraft.dispatchEnabled);
    if (!preserveDraft('ownerPlanner')) setOwnerPlanner(nextTaskDraft.ownerPlanner);
    if (!preserveCoPlannersDraft) {
      setCoPlannersRaw(nextTaskDraft.coPlannersRaw);
      coPlannersBaselineRef.current = [...(task.co_planners ?? [])];
    }
    if (!preserveTagsDraft) {
      setTagsRaw(nextTaskDraft.tagsRaw);
      tagsBaselineRef.current = [...(task.tags ?? [])];
    }
    if (!preserveDraft('explorationEnabled')) setExplorationEnabled(nextTaskDraft.explorationEnabled);
    if (!preserveDraft('maxActive')) setMaxActive(nextTaskDraft.maxActive);
    if (!preserveDraft('draftLimit')) setDraftLimit(nextTaskDraft.draftLimit);
    if (!preserveDraft('cataloguePaused')) setCataloguePaused(nextTaskDraft.cataloguePaused);
    lastTaskPolicyRef.current = nextTaskDraft;
    submittedDraftRef.current = null;
    setPolicyError('');
    // Sync form only when policy values actually change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [policySignature]);

  const canEditCataloguePause =
    isAdmin
    && hasGoldbachAdmin(bootstrap)
    && typeof task.catalogue_paused === 'boolean'
    && isGoldbachGapId(task.task_id);

  const savePolicy = async (event: FormEvent) => {
    event.preventDefault();
    if (!active || !canEditPolicy || policyBusy) return;
    setPolicyError('');

    const prioNum = Number(priority);
    if (!Number.isInteger(prioNum) || prioNum < 1 || prioNum > 100) {
      setPolicyError('优先级须为 1 到 100 的整数');
      return;
    }
    const nextTags = parseListInput(tagsRaw);
    const expectedTagsBaseline = tagsBaselineRef.current;
    // A single Host tag can contain a comma, so untouched input may not round-trip through the parser.
    const tagsChanged = tagsDraftChanged(tagsRaw, expectedTagsBaseline);

    // Unchanged fields could overwrite newer values. Either planner key also triggers a membership check.
    const body: TaskPolicyBody = {};
    if (prioNum !== (task.priority ?? 10)) body.priority = prioNum;
    if (dispatchEnabled !== Boolean(task.dispatch_enabled)) body.dispatch_enabled = dispatchEnabled;
    if (canEditMembership) {
      const owner = ownerPlanner.trim() || null;
      if (owner !== (task.owner_planner ?? null)) body.owner_planner = owner;
      const coPlanners = parseListInput(coPlannersRaw);
      const expectedCoPlannersBaseline = coPlannersBaselineRef.current;
      if (coPlannersDraftChanged(coPlannersRaw, expectedCoPlannersBaseline)) {
        body.co_planners = coPlanners;
        body.expected_co_planners = [...expectedCoPlannersBaseline];
      }
    }
    if (canEditExploration) {
      const activeNum = Number(maxActive);
      if (!Number.isInteger(activeNum) || activeNum < 0 || activeNum > 20) {
        setPolicyError('最大并行探索数须为 0 到 20 的整数');
        return;
      }
      let parsedDraftLimit: number | null = null;
      if (draftLimit.trim()) {
        const num = Number(draftLimit.trim());
        if (!Number.isInteger(num) || num < 0 || num > 1000) {
          setPolicyError('探索草稿上限须为 0 到 1000 的整数，或留空');
          return;
        }
        parsedDraftLimit = num;
      }
      if (explorationEnabled !== Boolean(task.exploration?.enabled)) {
        body.exploration_enabled = explorationEnabled;
      }
      if (activeNum !== (task.exploration?.max_active ?? 0)) {
        body.exploration_active_limit = activeNum;
      }
      if (parsedDraftLimit !== (task.exploration?.draft_limit ?? null)) {
        body.exploration_draft_limit = parsedDraftLimit;
      }
    }
    if (tagsChanged) {
      body.tags = nextTags;
      body.expected_tags = [...expectedTagsBaseline];
    }
    if (canEditCataloguePause && cataloguePaused !== Boolean(task.catalogue_paused)) {
      body.catalogue_paused = cataloguePaused;
    }

    if (Object.keys(body).length === 0) {
      toast.show('任务策略没有变化');
      return;
    }
    const saveToken = onPolicySaveStarted(task.task_id);
    setPolicyBusy(true);
    try {
      const saved = await commands.updatePolicy(client, task.task_id, body);
      if (!mounted.current) return;
      if (saved?.task_id !== undefined && saved.task_id !== task.task_id) {
        setPolicyError('策略回执与当前任务不符，请刷新核对，编辑内容已保留。');
        onMutated();
        return;
      }
      // An unrelated read during the write must never count as a save. Only
      // the acknowledged revision may replace an input that still matches it.
      submittedDraftRef.current = currentDraft;
      if (body.tags !== undefined) {
        tagsBaselineRef.current = [...(saved?.tags ?? body.tags)];
      }
      if (body.co_planners !== undefined) {
        coPlannersBaselineRef.current = [...(saved?.co_planners ?? body.co_planners)];
      }
      onMutated((current) => applySavedPolicy(current, body, saved ?? {}), saveToken);
      submittedDraftRef.current = null;
      toast.show('任务策略已更新', { tone: 'success' });
    } catch (caught) {
      submittedDraftRef.current = null;
      setPolicyError(errorMessage(caught));
    } finally {
      setPolicyBusy(false);
    }
  };

  return (
    <div className="stack">
      {/* Replan Proposals */}
      <section className="card stack" aria-label="待审批重规划提案">
        <div className="section-head">
          <div className="cluster">
            <h2>待审批重规划提案{proposals ? `（${proposals.length}）` : null}</h2>
            {proposals && proposals.length > 0 && accessBlock ? (
              <Badge tone="muted">{accessBlock}</Badge>
            ) : null}
          </div>
        </div>

        {proposals && readError ? (
          <div className="cluster" role="alert">
            <span>待审信息刷新失败，审批已暂停。{errorMessage(readError)}</span>
            <button type="button" className="button button-small" onClick={() => onMutated()}>重试</button>
          </div>
        ) : null}
        {reviewTarget && reviewHidden ? (
          <div className="cluster" role="status">
            <span>{reviewTarget.proposal.proposal_id} · {reviewBusy ? '正在提交审批' : reviewError}</span>
            <button type="button" className="button button-small" onClick={() => setReviewHidden(false)}>
              查看审批进度
            </button>
          </div>
        ) : null}
        {!proposals ? (
          !hasProposalsChannel ? (
            <p className="hint" role="status">
              当前 Host 未启用提案查询能力组（需启用 planner 或 mcp），暂无法在线拉取待审批提案列表。
            </p>
          ) : query.error ? (
            <div className="empty-state" role="alert">
              <p>读取待审批提案失败：{errorMessage(query.error)}</p>
              <button type="button" className="button button-small" onClick={query.refresh}>重试</button>
            </div>
          ) : (
            <p className="hint">{query.loading ? '正在加载待审批提案…' : '任务详情未提供待审批提案列表。'}</p>
          )
        ) : proposals.length === 0 ? (
          <div className="empty">当前任务没有待审批的重规划提案。</div>
        ) : (
          <ProposalCardsList
            proposals={proposals}
            nodesById={nodesById}
            accessBlock={accessBlock}
            legacyWorkbench={legacyWorkbench}
            locked={refreshing || Boolean(reviewTarget)}
            rowBlock={rowBlock}
            onJumpNode={handleJumpNode}
            onOpenReview={openReview}
            onViewDetail={setViewingId}
          />
        )}
      </section>

      {/* Task Policy */}
      <section className="card stack" aria-label="任务策略配置">
        <div className="section-head">
          <h2>任务策略与派发配置</h2>
          {!canEditPolicy ? <Badge tone="muted">只读</Badge> : null}
        </div>
        {canManage && !hasPlanner ? (
          <p className="hint" role="status">
            当前 Host 未启用 planner 能力组，任务策略配置当前为只读模式。
          </p>
        ) : null}

        {canEditPolicy ? (
          <form className="form-grid" onSubmit={(event) => void savePolicy(event)}>
            <div className="field">
              <label className="field-label" htmlFor="wb-policy-priority">
                优先级（1–100）
              </label>
              <input
                id="wb-policy-priority"
                type="number"
                min={1}
                max={100}
                step={1}
                className="input"
                value={priority}
                onChange={(event) => setPriority(event.target.value)}
              />
            </div>

            <div className="field">
              <label className="field-label" htmlFor="wb-policy-owner">
                负责 Planner
              </label>
              <input
                id="wb-policy-owner"
                className="input"
                placeholder="留空表示不指定负责人"
                disabled={!canEditMembership}
                value={ownerPlanner}
                onChange={(event) => setOwnerPlanner(event.target.value)}
              />
            </div>

            <div className="field">
              <label className="field-label" htmlFor="wb-policy-coplanners">
                协作 Planner（逗号分隔）
              </label>
              <input
                id="wb-policy-coplanners"
                className="input"
                disabled={!canEditMembership}
                value={coPlannersRaw}
                onChange={(event) => setCoPlannersRaw(event.target.value)}
              />
              {!canEditMembership && <span className="field-hint">协作 Planner 可调整策略，不能更改任务成员。</span>}
            </div>

            <div className="field">
              <label className="field-label" htmlFor="wb-policy-tags">
                任务标签（逗号分隔）
              </label>
              <input
                id="wb-policy-tags"
                className="input"
                value={tagsRaw}
                onChange={(event) => setTagsRaw(event.target.value)}
              />
            </div>

            {canEditExploration && <>
              <div className="field">
                <label className="field-label" htmlFor="wb-policy-exp-max">
                  探索并行上限（0–20）
                </label>
                <input
                  id="wb-policy-exp-max"
                  type="number"
                  min={0}
                  max={20}
                  step={1}
                  className="input"
                  value={maxActive}
                  onChange={(event) => setMaxActive(event.target.value)}
                />
              </div>

              <div className="field">
                <label className="field-label" htmlFor="wb-policy-exp-draft">
                  探索草稿配额（留空不限）
                </label>
                <input
                  id="wb-policy-exp-draft"
                  type="number"
                  min={0}
                  max={1000}
                  step={1}
                  className="input"
                  placeholder="不限"
                  value={draftLimit}
                  onChange={(event) => setDraftLimit(event.target.value)}
                />
              </div>
            </>}
            <div className="field field-wide stack" data-gap="sm">
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  role="switch"
                  className="switch"
                  checked={dispatchEnabled}
                  onChange={(event) => setDispatchEnabled(event.target.checked)}
                />
                <span>允许派发此任务</span>
              </label>
              {canEditExploration && (
                <label className="checkbox-row">
                  <input
                    type="checkbox"
                    role="switch"
                    className="switch"
                    checked={explorationEnabled}
                    onChange={(event) => setExplorationEnabled(event.target.checked)}
                  />
                  <span>开启协同探索</span>
                </label>
              )}
              {canEditCataloguePause ? (
                <label className="checkbox-row">
                  <input
                    type="checkbox"
                    role="switch"
                    className="switch"
                    checked={cataloguePaused}
                    onChange={(event) => setCataloguePaused(event.target.checked)}
                  />
                  <span>目录级暂停（仅管理员）</span>
                </label>
              ) : null}
            </div>

            {policyError ? (
              <p className="field-error field-wide" role="alert">
                {policyError}
              </p>
            ) : null}

            <div className="field-wide">
              <button type="submit" className="button button-small button-primary" disabled={policyBusy}>
                {policyBusy ? '保存中…' : '保存任务策略'}
              </button>
            </div>
          </form>
        ) : (
          <dl className="kv">
            <dt>优先级</dt>
            <dd>P{task.priority}</dd>
            <dt>派发开关</dt>
            <dd>{task.dispatch_enabled ? '已开启' : '已暂停'}</dd>
            <dt>负责 Planner</dt>
            <dd>{task.owner_planner || '未指定'}</dd>
            <dt>协作 Planner</dt>
            <dd>{task.co_planners?.length ? task.co_planners.join('、') : '—'}</dd>
            <dt>标签</dt>
            <dd>{task.tags?.length ? task.tags.join('、') : '—'}</dd>
            {legacyWorkbench && <>
              <dt>协同探索</dt>
              <dd>
                {task.exploration?.enabled
                  ? `已开启（并行上限 ${task.exploration.max_active ?? 0}，草稿 ${task.exploration.drafts_used ?? 0}/${task.exploration.draft_limit ?? '不限'}）`
                  : '未开启'}
              </dd>
            </>}
          </dl>
        )}
      </section>

      {/* Proposal Detail Modal */}
      <Modal
        open={active && Boolean(viewingProposal)}
        onClose={() => setViewingId(null)}
        title={viewingProposal ? `提案详情 · ${viewingProposal.proposal_id}` : '提案详情'}
        size="lg"
        footer={
          <button type="button" className="button button-small button-primary" onClick={() => setViewingId(null)}>
            关闭
          </button>
        }
      >
        {viewingProposal ? (
          <div className="stack" data-gap="sm">
            <div className="cluster" style={{ gap: 8 }}>
              <button
                type="button"
                className="wb-chip wb-chip-button wb-mono"
                onClick={() => {
                  const targetId = viewingProposal.target_node_id;
                  setViewingId(null);
                  onJumpNode(targetId);
                }}
              >
                目标节点 {viewingProposal.target_node_id}
              </button>
              <Badge tone="flesh">
                提案人 {viewingProposal.proposer_member}
                {viewingProposal.proposer_tier ? ` · ${viewingProposal.proposer_tier}` : null}
              </Badge>
              {viewingProposal.glue_check ? (
                <Badge tone="skin">胶水：{checkLabel(viewingProposal.glue_check)}</Badge>
              ) : null}
            </div>
            {viewingProposal.rationale ? (
              <p className="wb-proposal-rationale">{viewingProposal.rationale}</p>
            ) : null}
            {viewingProposal.keep_children?.length ? (
              <div className="cluster" style={{ gap: 6 }}>
                <span className="hint">保留子节点：</span>
                {viewingProposal.keep_children.map((id) => (
                  <span key={id} className="wb-chip wb-mono">
                    {id}
                  </span>
                ))}
              </div>
            ) : null}
            {viewingProposal.shared_child_ids?.length ? (
              <div className="cluster" style={{ gap: 6 }}>
                <span className="hint">复用共享子节点：</span>
                {viewingProposal.shared_child_ids.map((id) => (
                  <span key={id} className="wb-chip wb-mono">
                    {id}
                  </span>
                ))}
              </div>
            ) : null}
            {viewingProposal.child_specs?.length ? (
              <div className="stack" data-gap="sm">
                <span className="hint">提议拆分的新子节点（{viewingProposal.child_specs.length}）：</span>
                {viewingProposal.child_specs.map((child) => {
                  const meta = [
                    child.difficulty ? difficultyLabel(child.difficulty) : null,
                    child.min_tier ? `最低 ≥${child.min_tier}` : null,
                    child.preferred_tier ? `推荐 ${child.preferred_tier}` : null,
                    child.depends_on?.length ? `依赖 ${child.depends_on.join('、')}` : null,
                    child.leaf_check ? checkLabel(child.leaf_check) : null,
                  ]
                    .filter(Boolean)
                    .join(' · ');
                  return (
                    <div key={child.node_id} className="stack" data-gap="xs">
                      <LeanCode
                        code={child.statement}
                        title={`${child.node_id}${meta ? ` · ${meta}` : ''}`}
                        maxHeight={200}
                        expandable
                      />
                      {child.planner_guidance ? (
                        <p className="hint">指导说明：{child.planner_guidance}</p>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            ) : null}
            {viewingProposal.glue_helpers ? (
              <LeanCode code={viewingProposal.glue_helpers} title="辅助引理" maxHeight={200} expandable />
            ) : null}
            {viewingProposal.glue_proof ? (
              <LeanCode code={viewingProposal.glue_proof} title="胶水证明" maxHeight={200} expandable />
            ) : null}
          </div>
        ) : null}
      </Modal>

      {/* Proposal Review Modal */}
      <Modal
        open={active && Boolean(reviewTarget) && !reviewHidden}
        onClose={() => void closeReview()}
        title={
          reviewTarget
            ? `${reviewTarget.decision === 'approve' ? '批准' : '驳回'}提案 · ${reviewTarget.proposal.proposal_id}`
            : '审批提案'
        }
        initialFocusRef={reviewNoteRef}
        footer={
          <>
            <button
              type="button"
              className="button button-small button-quiet"
              onClick={() => void closeReview()}
            >
              {reviewBusy ? '后台等待' : '取消'}
            </button>
            <button
              type="submit"
              form="wb-proposal-review-form"
              className={`button button-small ${reviewTarget?.decision === 'reject' ? 'button-danger' : 'button-primary'}`}
              disabled={reviewBusy || decisionBlocked}
            >
              {reviewBusy
                ? '提交中…'
                : reviewTarget?.decision === 'approve'
                  ? '确认批准'
                  : '确认驳回'}
            </button>
          </>
        }
      >
        <form id="wb-proposal-review-form" className="stack" onSubmit={(event) => void submitReview(event)}>
          {reviewTarget ? (
            <p className="hint">
              任务 {reviewTarget.taskId} · 节点 {reviewTarget.proposal.target_node_id} ·
              提案版本 {reviewTarget.proposal.target_version != null ? `v${reviewTarget.proposal.target_version}` : '未提供'} ·
              当前版本 {reviewNode?.version != null ? `v${reviewNode.version}` : '未知'} ·
              提案人 {reviewTarget.proposal.proposer_member} · 审批人 {reviewTarget.reviewer}
            </p>
          ) : null}
          {targetBlock || reviewError ? (
            <div className="cluster">
              {targetBlock ? <span role="alert">{targetBlock}</span> : null}
              <button type="button" className="button button-small" disabled={refreshing || reviewBusy}
                onClick={() => onMutated()}>
                {refreshing ? '正在刷新…' : '刷新审批状态'}
              </button>
            </div>
          ) : null}
          {reviewTarget && !targetBlock && versionBlock ? (
            <div className="stack" data-gap="xs">
              <span role="status">{versionBlock}</span>
              {reviewTarget.decision === 'approve' ? (
                <button type="button" className="button button-small" disabled={reviewBusy || refreshing}
                  onClick={() => {
                    setReviewTarget({ ...reviewTarget, decision: 'reject' });
                    setReviewError('');
                    setReviewDiagnostic('');
                  }}>
                  改为驳回
                </button>
              ) : (
                <label className="checkbox-row">
                  <input type="checkbox" checked={checkedVersion === versionKey} disabled={reviewBusy || refreshing}
                    onChange={(event) => setCheckedVersion(event.target.checked ? versionKey : null)} />
                  已核对版本信息，仅驳回此提案
                </label>
              )}
            </div>
          ) : null}
          <div className="field">
            <label className="field-label" htmlFor="wb-proposal-note">
              审批说明（review_note）{reviewTarget?.decision === 'reject' ? '*' : '（可选）'}
            </label>
            <textarea
              ref={reviewNoteRef}
              id="wb-proposal-note"
              className="textarea"
              rows={3}
              readOnly={reviewBusy}
              required={reviewTarget?.decision === 'reject'}
              placeholder={
                reviewTarget?.decision === 'approve'
                  ? '可补充批准备注…'
                  : '请说明驳回原因或需要补充的条件…'
              }
              value={reviewNote}
              onChange={(event) => setReviewNote(event.target.value)}
            />
          </div>

          {reviewTarget?.decision === 'reject' ? (
            <div className="form-grid">
              <div className="field">
                <label className="field-label" htmlFor="wb-proposal-small-case">
                  小例核验记录（可选）
                </label>
                <input
                  id="wb-proposal-small-case"
                  readOnly={reviewBusy}
                  className="input"
                  placeholder="例如 n = 6, 8 核对通过"
                  value={smallCase}
                  onChange={(event) => setSmallCase(event.target.value)}
                />
              </div>

              <div className="field">
                <label className="field-label" htmlFor="wb-proposal-ce">
                  反例记录（可选）
                </label>
                <input
                  id="wb-proposal-ce"
                  readOnly={reviewBusy}
                  className="input"
                  placeholder="若发现反例可在此填写"
                  value={counterexample}
                  onChange={(event) => setCounterexample(event.target.value)}
                />
              </div>
            </div>
          ) : null}

          {reviewError ? (
            <div className="field-error stack" data-gap="xs" role="alert">
              <p>{reviewError}</p>
              {reviewDiagnostic ? (
                <pre className="wb-mono" style={{ whiteSpace: 'pre-wrap', margin: 0 }}>
                  {reviewDiagnostic}
                </pre>
              ) : null}
            </div>
          ) : null}
        </form>
      </Modal>
    </div>
  );
}
