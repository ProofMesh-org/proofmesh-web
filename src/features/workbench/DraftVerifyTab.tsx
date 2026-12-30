/* Sub-tab 7: Draft & PMEV grayscale Lean proof verification.
 *
 * - Default single-file channel (`<= 2 MiB`): canonical MCP `submit_proof(mode="draft")`
 *   & `get_verification_job` (100% backward compatible with legacy Hosts).
 * - PMEV grayscale channel (`verifier_channel: "pmev"`):
 *   - Single-file large code (`<= 8 MiB`) or multi-file `.lean` module package (`<= 16 MiB / 64 modules / 2 MiB definitions`)
 *   - Dispatches via `POST /api/verification-jobs` (`verify_draft` or `submit_proof`) and polls via `GET /api/verification-jobs/{job_id}`.
 */

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  ApiError,
  describeVerificationError,
  errorMessage,
  type StructuredVerificationErrorInfo,
} from '@/api/client';
import { hasMcpCapability } from '@/api/config';
import { commands, mcpToolResult, reads } from '@/api/endpoints';
import type {
  CreateVerificationJobBody,
  Json,
  NodeRow,
  TaskDetail,
  VerificationJobOperation,
  VerifierChannel,
} from '@/api/types';
import { Badge, LeanCode, useToast } from '@/components/ui';
import { useUnsavedDraftGuard } from '@/core/chunkRecovery';
import { formatMillis, summarizeText } from '@/core/format';
import { isVerifierOnlyRoles } from '@/core/roles';
import { useSession } from '@/core/session';
import {
  PmevMultifileEditor,
  StructuredVerificationErrorAlert,
  VerifierChannelBar,
} from './PmevGrayscalePanel';
import {
  computeMultifileQuota,
  createStarterModule,
  createVerificationSubmissionId,
  importLeanFilesToModules,
  serializeVerificationModules,
  utf8ByteLength,
  validateMultifileModulesForSubmit,
  validateSingleFileBytes,
  type EditableModuleItem,
  type PmevInputMode,
} from './pmevGrayscale';
import { nodeStatusMeta, parseListInput } from './utils';

interface DraftDiagnostic {
  severity?: string;
  line?: number;
  column?: number;
  message?: string;
}

interface DraftVerifyResult {
  ok?: boolean;
  compiler_checked?: boolean;
  status?: string;
  outcome?: string;
  execution_class?: string | null;
  failure_class?: string | null;
  diagnostics?: DraftDiagnostic[];
  backend?: string;
  duration_ms?: number;
  error?: string;
  stderr?: string;
  stdout?: string;
  output?: string;
  [key: string]: unknown;
}

interface JobIdentity {
  job_id?: string;
  node_id?: string;
  node_version?: number;
  lease_epoch?: number;
}

interface DraftResponse extends DraftVerifyResult, JobIdentity {
  pending?: boolean;
  operation?: VerificationJobOperation | string;
  result?: DraftVerifyResult | null;
}

type VerificationTransport = 'mcp' | 'rest';

interface DraftJob extends JobIdentity {
  draftKey?: string;
  revision?: number;
  transport?: VerificationTransport;
  operation?: VerificationJobOperation;
  busy?: boolean;
  pending?: boolean;
  result?: DraftVerifyResult | string;
  error?: string;
  structuredError?: StructuredVerificationErrorInfo | null;
}

interface NodeDraftState {
  verifierChannel: VerifierChannel;
  pmevMode: PmevInputMode;
  proofBody: string;
  proofBodyBytes: number;
  helpers: string;
  helpersBytes: number;
  importsRaw: string;
  modules: EditableModuleItem[];
  activeModuleId: string;
  revision: number;
}

const emptyDraft: NodeDraftState = {
  verifierChannel: 'default',
  pmevMode: 'single',
  proofBody: '',
  proofBodyBytes: 0,
  helpers: '',
  helpersBytes: 0,
  importsRaw: '',
  modules: [],
  activeModuleId: '',
  revision: 0,
};

const recentJobLimit = 8;

// A lookup can fill in metadata missing on older Hosts, but cannot establish
// which local revision was submitted, or transfer a job to another draft.
function identifyJob(job: DraftJob, payload: JobIdentity): DraftJob {
  if (job.job_id && payload.job_id && job.job_id !== payload.job_id) {
    throw new Error('Host 返回的作业 ID 与查询不一致');
  }
  const matches = (['node_id', 'node_version', 'lease_epoch'] as const).every(
    (key) => job[key] == null || payload[key] == null || payload[key] === job[key],
  );
  return {
    ...job,
    draftKey: matches ? job.draftKey : undefined,
    revision: matches ? job.revision : undefined,
    job_id: payload.job_id ?? job.job_id,
    node_id: payload.node_id ?? job.node_id,
    node_version: payload.node_version ?? job.node_version,
    lease_epoch: payload.lease_epoch ?? job.lease_epoch,
  };
}

export interface DraftVerifyTabProps {
  task: TaskDetail;
  clockOffsetMs: number;
  initialNodeId?: string | null;
  onNodeChange?: (nodeId: string) => void;
  onVerified?: () => void;
}

function leaseProblem(node: NodeRow | null, memberId: string | null, clockOffsetMs: number) {
  if (!node) return '请选择目标证明节点';
  if (node.status === 'VERIFYING') return '该节点正在正式核验锁定中，核验结束前不可认领或验证草稿。';
  if (node.status !== 'LEASED') return '请先认领节点后再验证草稿（可直接在下方点击「认领此节点」或通过客户端认领）。';
  if (!(node.draft_lease_matches ?? (memberId && node.claimed_by === memberId))) {
    return '租约属于其他成员或代理，请使用认领节点的身份验证草稿。';
  }
  if (!node.lease_expires_at || node.lease_expires_at * 1000 <= Date.now() + clockOffsetMs) {
    return '租约已到期或期限未知，请刷新工作台确认。';
  }
  return '';
}

export function DraftVerifyTab({ task, clockOffsetMs, initialNodeId, onNodeChange, onVerified }: DraftVerifyTabProps) {
  const { client, connected, memberId, roles, rolesReady, bootstrap } = useSession();
  const toast = useToast();
  const nodes = task.nodes ?? [];
  const hasMcp = hasMcpCapability(bootstrap);
  const canVerify = connected && rolesReady && !isVerifierOnlyRoles(roles) && hasMcp;

  const nodeId = useMemo(() => {
    if (initialNodeId && nodes.some((node) => node.node_id === initialNodeId)) return initialNodeId;
    return (
      nodes.find((node) => !leaseProblem(node, memberId, clockOffsetMs))?.node_id ??
      nodes.find((node) => node.status === 'OPEN' && !node.dispatch_paused)?.node_id ??
      nodes[0]?.node_id ??
      ''
    );
  }, [initialNodeId, nodes, memberId, clockOffsetMs]);

  const [draftByNode, setDraftByNode] = useState<Record<string, NodeDraftState>>({});
  const currentDraft = draftByNode[nodeId] ?? emptyDraft;
  const {
    verifierChannel,
    pmevMode,
    proofBody,
    proofBodyBytes,
    helpers,
    helpersBytes,
    importsRaw,
    modules,
    activeModuleId,
    revision,
  } = currentDraft;
  const singleFileBytes = proofBodyBytes + helpersBytes;
  const multifileQuota = useMemo(() => computeMultifileQuota(modules), [modules]);

  const hasUnsavedDraft = useMemo(
    () =>
      Object.values(draftByNode).some(
        (draft) =>
          Boolean(draft.proofBody.trim() || draft.helpers.trim() || draft.importsRaw.trim()) ||
          draft.modules.some((mod) => !mod.isStarterUntouched && Boolean(mod.code.trim())),
      ),
    [draftByNode],
  );
  useUnsavedDraftGuard(hasUnsavedDraft);

  const patchNodeDraft = (updater: (prev: NodeDraftState) => Omit<NodeDraftState, 'revision'>) => {
    setDraftByNode((drafts) => {
      const prev = drafts[nodeId] ?? emptyDraft;
      const next = updater(prev);
      return { ...drafts, [nodeId]: { ...next, revision: prev.revision + 1 } };
    });
  };

  const updateDraft = (field: 'proofBody' | 'helpers' | 'importsRaw', value: string) => {
    patchNodeDraft((draft) => {
      if (field === 'proofBody') {
        return { ...draft, proofBody: value, proofBodyBytes: utf8ByteLength(value) };
      }
      if (field === 'helpers') {
        return { ...draft, helpers: value, helpersBytes: utf8ByteLength(value) };
      }
      return { ...draft, importsRaw: value };
    });
  };

  const handleChannelChange = (nextChannel: VerifierChannel) => {
    if (nextChannel === verifierChannel) return;
    setValidation(undefined);
    patchNodeDraft((draft) => {
      if (nextChannel === 'pmev' && draft.pmevMode === 'multifile' && draft.modules.length === 0) {
        const starter = createStarterModule(1, true);
        return {
          ...draft,
          verifierChannel: nextChannel,
          modules: [starter],
          activeModuleId: starter.id,
        };
      }
      return { ...draft, verifierChannel: nextChannel };
    });
  };

  const handlePmevModeChange = (nextMode: PmevInputMode) => {
    if (nextMode === pmevMode) return;
    setValidation(undefined);
    patchNodeDraft((draft) => {
      if (nextMode === 'multifile' && draft.modules.length === 0) {
        const starter = createStarterModule(1, true);
        return {
          ...draft,
          pmevMode: nextMode,
          modules: [starter],
          activeModuleId: starter.id,
        };
      }
      return { ...draft, pmevMode: nextMode };
    });
  };

  const handleSelectModule = (id: string) => {
    setDraftByNode((drafts) => {
      const prev = drafts[nodeId] ?? emptyDraft;
      if (prev.activeModuleId === id) return drafts;
      return { ...drafts, [nodeId]: { ...prev, activeModuleId: id } };
    });
  };

  const handleAddModule = () => {
    setValidation(undefined);
    patchNodeDraft((draft) => {
      const hasRoot = draft.modules.some((mod) => mod.isRoot);
      const added = createStarterModule(draft.modules.length + 1, !hasRoot);
      added.isStarterUntouched = false;
      return {
        ...draft,
        modules: [...draft.modules, added],
        activeModuleId: added.id,
      };
    });
  };

  const handleRemoveModule = (id: string) => {
    setValidation(undefined);
    patchNodeDraft((draft) => {
      if (draft.modules.length <= 1) {
        const fresh = createStarterModule(1, true);
        return { ...draft, modules: [fresh], activeModuleId: fresh.id };
      }
      const idx = draft.modules.findIndex((mod) => mod.id === id);
      const remaining = draft.modules.filter((mod) => mod.id !== id);
      if (!remaining.some((mod) => mod.isRoot) && remaining.length > 0) {
        remaining[remaining.length - 1] = { ...remaining[remaining.length - 1], isRoot: true };
      }
      const nextActive =
        draft.activeModuleId === id
          ? (remaining[Math.min(Math.max(0, idx), remaining.length - 1)]?.id ?? '')
          : draft.activeModuleId;
      return { ...draft, modules: remaining, activeModuleId: nextActive };
    });
  };

  const handleResetModules = () => {
    setValidation(undefined);
    patchNodeDraft((draft) => {
      const fresh = createStarterModule(1, true);
      return { ...draft, modules: [fresh], activeModuleId: fresh.id };
    });
  };

  const handleUpdateModule = (
    id: string,
    updater: (current: EditableModuleItem) => EditableModuleItem,
  ) => {
    patchNodeDraft((draft) => ({
      ...draft,
      modules: draft.modules.map((mod) => (mod.id === id ? updater(mod) : mod)),
    }));
  };

  const handleSetRootModule = (id: string, isRoot: boolean) => {
    setValidation(undefined);
    patchNodeDraft((draft) => ({
      ...draft,
      modules: draft.modules.map((mod) => {
        if (mod.id === id) return { ...mod, isRoot, isStarterUntouched: false };
        return isRoot ? { ...mod, isRoot: false } : mod;
      }),
    }));
  };

  const [claiming, setClaiming] = useState(false);
  const [validation, setValidation] = useState<{ key: string; message: string }>();
  const [jobs, setJobs] = useState<DraftJob[]>([]);
  const [history, setHistory] = useState<{ key: string; id: string }>();
  const [lookupJobId, setLookupJobId] = useState('');

  const selectedNode = useMemo(
    () => nodes.find((node) => node.node_id === nodeId) ?? null,
    [nodes, nodeId],
  );

  // Re-render when this lease expires, without polling or changing the draft target.
  const [, setExpiredAt] = useState(0);
  const expiry = selectedNode?.status === 'LEASED' ? selectedNode.lease_expires_at : null;
  useEffect(() => {
    if (!expiry) return;
    const delay = expiry * 1000 - Date.now() - clockOffsetMs;
    if (delay <= 0 || delay > 2147483647) return;
    const timer = window.setTimeout(() => setExpiredAt(expiry), delay);
    return () => window.clearTimeout(timer);
  }, [expiry, clockOffsetMs]);
  const unavailable = leaseProblem(selectedNode, memberId, clockOffsetMs);
  const leaseAgentId = selectedNode?.claimed_by ?? null;
  const leaseEpoch = selectedNode && 'lease_epoch' in selectedNode && typeof selectedNode.lease_epoch === 'number'
    ? selectedNode.lease_epoch : undefined;
  // Older task summaries omit lease_epoch. Invalidate conservatively on a
  // changed holder or expiry until the Host provides a stable lease identity.
  const draftKey = JSON.stringify([
    task.task_id, nodeId, selectedNode?.version, leaseAgentId, leaseEpoch,
    leaseEpoch == null ? selectedNode?.lease_expires_at : null, revision,
  ]);
  const visibleKey = useRef<string | null>(null);
  useLayoutEffect(() => {
    visibleKey.current = draftKey;
    return () => { visibleKey.current = null; };
  }, [draftKey]);

  const currentJob = jobs.find((job) => job.draftKey === draftKey);
  const busy = Boolean(currentJob?.busy);
  const pendingJob = currentJob?.pending ? currentJob.job_id : undefined;
  const parsedResult = currentJob?.result ?? null;
  const validationMessage = validation?.key === draftKey ? validation.message : '';
  const error = validationMessage || currentJob?.error;
  const activeStructuredError = validationMessage ? null : currentJob?.structuredError ?? null;
  const setError = (message: string) => setValidation({ key: draftKey, message });
  const recentJobs = jobs
    .filter((job): job is DraftJob & { job_id: string } => Boolean(job.job_id))
    .slice(0, recentJobLimit);
  const historicalJob = history?.key === draftKey
    ? jobs.find((job) => job.job_id === history.id && job !== currentJob)
    : undefined;
  const updateJob = (target: DraftJob, patch: Partial<DraftJob>) => {
    setJobs((items) => items.map((job) => job === target ? { ...job, ...patch } : job));
  };
  const canClaimSelected = Boolean(
    selectedNode
    && selectedNode.status === 'OPEN'
    && !selectedNode.dispatch_paused,
  );

  const handleImportFiles = async (files: File[]) => {
    if (busy || claiming || pendingJob) return;
    try {
      const imported = await importLeanFilesToModules(files, modules);
      if (imported.importedCount === 0) {
        if (imported.skippedNonLean.length > 0) {
          setError(`未找到 .lean 文件（已跳过：${imported.skippedNonLean.join('、')}），请上传 .lean 模块源码。`);
        }
        return;
      }
      setValidation(undefined);
      patchNodeDraft((draft) => ({
        ...draft,
        modules: imported.modules,
        activeModuleId: imported.activeModuleId,
      }));
      if (imported.skippedNonLean.length > 0) {
        toast.show(`已导入 ${imported.importedCount} 个 .lean 模块，跳过非 .lean 文件：${imported.skippedNonLean.join('、')}`, {
          tone: 'info',
        });
      }
    } catch (caught) {
      setError(errorMessage(caught));
    }
  };

  const handleClaimNode = async () => {
    if (!canVerify || !selectedNode || !canClaimSelected || busy || claiming || pendingJob) return;
    setClaiming(true);
    setError('');
    try {
      const response = await commands.callMcpTool(client, 'claim_node', { node_id: selectedNode.node_id });
      mcpToolResult(response);
      toast.show(`已认领节点 ${selectedNode.node_id}`, { tone: 'success' });
      onVerified?.();
    } catch (caught) {
      const msg = errorMessage(caught);
      const hint = /min_tier|tier|lease/i.test(msg)
        ? `${msg}（网页认领默认 model_id="unknown"；若节点设置了最低模型档位或租约上限，请改用具备对应模型的 CLI/MCP 客户端认领后再回来验证草稿。）`
        : msg;
      setError(hint);
      toast.show(msg, { tone: 'error' });
    } finally {
      setClaiming(false);
    }
  };

  const submitVerification = async (operation: VerificationJobOperation) => {
    if (!canVerify || busy || claiming || pendingJob) return;
    const problem = leaseProblem(selectedNode, memberId, clockOffsetMs);
    if (problem) {
      setError(problem);
      return;
    }

    const imports = parseListInput(importsRaw);

    if (verifierChannel === 'default') {
      if (!proofBody.trim()) {
        setError('请输入待验证的 Lean 草稿代码');
        return;
      }
      const sizeViolation = validateSingleFileBytes('default', proofBodyBytes, helpersBytes);
      if (sizeViolation) {
        setError(sizeViolation);
        return;
      }
      const args: Json = {
        mode: 'draft',
        node_id: nodeId,
        proof_body: proofBody,
        ...(imports.length ? { imports } : {}),
        ...(helpers.trim() ? { helpers } : {}),
        ...(leaseAgentId ? { agent_id: leaseAgentId } : {}),
      };
      await requestVerification({ transport: 'mcp', operation: 'verify_draft', mcpArgs: args });
      return;
    }

    // PMEV grayscale channel (`POST /api/verification-jobs`).
    // `pm-host` (`validate_paired_submission`) strictly requires `lease_epoch` and
    // `submission_id` (`^[A-Za-z0-9_.-]{1,96}$`) to be provided together (`[F-03A]`).
    const validLeaseEpoch =
      typeof leaseEpoch === 'number' && Number.isInteger(leaseEpoch) && leaseEpoch >= 1
        ? leaseEpoch
        : undefined;
    const pairedLeaseFields =
      validLeaseEpoch !== undefined
        ? {
            lease_epoch: validLeaseEpoch,
            submission_id: createVerificationSubmissionId(operation, validLeaseEpoch, revision),
          }
        : {};

    if (pmevMode === 'single') {
      if (!proofBody.trim()) {
        setError('请输入待验证的 Lean 代码');
        return;
      }
      const sizeViolation = validateSingleFileBytes('pmev', proofBodyBytes, helpersBytes);
      if (sizeViolation) {
        setError(sizeViolation);
        return;
      }
      const body: CreateVerificationJobBody = {
        operation,
        node_id: nodeId,
        verifier_channel: 'pmev',
        proof_body: proofBody,
        ...(helpers.trim() ? { helpers } : {}),
        ...(imports.length ? { imports } : {}),
        ...(leaseAgentId ? { agent_id: leaseAgentId } : {}),
        ...pairedLeaseFields,
      };
      await requestVerification({ transport: 'rest', operation, restBody: body });
      return;
    }

    // PMEV multi-file module package mode
    const multifileViolation = validateMultifileModulesForSubmit(modules, multifileQuota);
    if (multifileViolation) {
      if (!multifileQuota.quotaViolations.includes(multifileViolation)) {
        setError(multifileViolation);
      }
      return;
    }
    const serializedModules = serializeVerificationModules(modules);
    const body: CreateVerificationJobBody = {
      operation,
      node_id: nodeId,
      verifier_channel: 'pmev',
      modules: serializedModules,
      ...(imports.length ? { imports } : {}),
      ...(leaseAgentId ? { agent_id: leaseAgentId } : {}),
      ...pairedLeaseFields,
    };
    await requestVerification({ transport: 'rest', operation, restBody: body });
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    await submitVerification('verify_draft');
  };

  const lookupJob = (id: string) => {
    const job_id = id.trim();
    const job = jobs.find((item) => item.job_id === job_id);
    if (!job_id || job?.busy) return;
    const transport: VerificationTransport =
      job?.transport ?? (verifierChannel === 'pmev' ? 'rest' : 'mcp');
    void requestVerification(
      { transport, operation: job?.operation ?? 'verify_draft', lookupJobId: job_id },
      job ?? { job_id, transport },
    );
  };

  const requestVerification = async (
    dispatch:
      | { transport: 'mcp'; operation: VerificationJobOperation; mcpArgs: Json }
      | { transport: 'rest'; operation: VerificationJobOperation; restBody: CreateVerificationJobBody }
      | { transport: VerificationTransport; operation: VerificationJobOperation; lookupJobId: string },
    previous?: DraftJob,
  ) => {
    const request: DraftJob = {
      ...(previous ?? {
        draftKey,
        node_id: nodeId,
        node_version: selectedNode?.version,
        lease_epoch: leaseEpoch,
        revision,
      }),
      transport: dispatch.transport,
      operation: dispatch.operation,
      busy: true,
      error: undefined,
      structuredError: undefined,
      result: undefined,
    };
    // Each completion updates its own request, even if a second node has
    // started verifying in the meantime. A resubmission supersedes older jobs.
    setJobs((items) => [
      request,
      ...items.filter((job) => job !== previous)
        .filter((job, i) => i < recentJobLimit - 1 || job.busy || (job.draftKey && (job.pending || job.draftKey === draftKey)))
        .map((job) => !previous && job.draftKey === draftKey ? { ...job, draftKey: undefined } : job),
    ]);
    setHistory(previous?.job_id ? { key: draftKey, id: previous.job_id } : undefined);
    setError('');
    const isCurrent = (job: DraftJob) => job.draftKey === draftKey && visibleKey.current === draftKey;
    try {
      let payload: DraftResponse | string | null;
      if ('lookupJobId' in dispatch) {
        if (dispatch.transport === 'rest') {
          payload = (await reads.verificationJob(client, dispatch.lookupJobId)) as DraftResponse;
        } else {
          const response = await commands.callMcpTool(client, 'get_verification_job', {
            job_id: dispatch.lookupJobId,
          });
          payload = mcpToolResult<DraftResponse>(response);
        }
      } else if (dispatch.transport === 'rest') {
        payload = (await commands.createVerificationJob(client, dispatch.restBody)) as DraftResponse;
      } else {
        const response = await commands.callMcpTool(client, 'submit_proof', dispatch.mcpArgs);
        payload = mcpToolResult<DraftResponse>(response);
      }

      const payloadObj = typeof payload === 'object' && payload ? payload : {};
      const resolvedOp: VerificationJobOperation =
        payloadObj.operation === 'submit_proof' || dispatch.operation === 'submit_proof'
          ? 'submit_proof'
          : 'verify_draft';
      const job = { ...identifyJob(request, payloadObj), operation: resolvedOp };
      if (request.draftKey && !job.draftKey) {
        if (!job.job_id) throw new Error('Host 返回的节点版本或租约与当前草稿不一致');
        if (isCurrent(request) && !previous) setHistory({ key: draftKey, id: job.job_id });
      }
      // Native Host returns a job envelope. Older hosts may return a direct result.
      if (payload && typeof payload === 'object' && (payload.pending || payload.status === 'pending')) {
        if (!payload.job_id) throw new Error('验证作业缺少作业 ID');
        updateJob(request, { ...job, busy: false, pending: true });
        return;
      }
      let result = payload;
      if (payload && typeof payload === 'object' && 'result' in payload) {
        result = payload.result ?? null;
        // Some responses carry the terminal fault on the job instead of the compiler result.
        if (payload.status === 'exhausted' || payload.status === 'infra_fault') {
          result = { ...result, status: payload.status };
        }
      }
      if (!result) throw new Error('Host 未返回草稿验证结果');
      const verdict = draftVerdict(result, resolvedOp);
      updateJob(request, {
        ...job, busy: false, pending: false,
        result: typeof result === 'string' && verdict.detail ? { error: result } : result,
      });
      if (isCurrent(job)) {
        const toastPrefix = resolvedOp === 'submit_proof' ? '正式证明' : '草稿验证';
        toast.show(`${toastPrefix} · ${verdict.label}`, { tone: verdict.tone });
        onVerified?.();
      }
    } catch (caught) {
      const structured = describeVerificationError(caught);
      const msg = errorMessage(caught);
      if (structured) {
        updateJob(request, { busy: false, error: msg, structuredError: structured });
        if (isCurrent(request)) toast.show(msg, { tone: 'error' });
        return;
      }
      // A gateway may fail before the Host can return an MCP envelope. Preserve
      // specific Host errors (e.g. maintenance or authorization) as such.
      const gatewayUnavailable = caught instanceof ApiError && [502, 503, 504].includes(caught.status)
        && /^(?:HTTP 50[234]|Bad Gateway|Service Unavailable|Gateway Timeout)$/i.test(msg);
      const requestFault = externalVerifierRequestFault(msg);
      if (requestFault || gatewayUnavailable || externalServiceUnavailable(msg) || retriesExhausted(msg)) {
        const transport = gatewayUnavailable || /\bmcp_service_not_wired\b/i.test(msg);
        const failure = { error: msg, execution_class: requestFault ? 'ENV_FAULT' : transport ? 'TRANSPORT' : null };
        const verdict = draftVerdict(failure, request.operation);
        updateJob(request, { busy: false, result: failure });
        if (isCurrent(request)) toast.show(verdict.label, { tone: verdict.tone });
      } else {
        updateJob(request, { busy: false, error: msg });
        if (isCurrent(request)) toast.show(msg, { tone: 'error' });
      }
    }
  };

  const controlsDisabled = busy || claiming || Boolean(pendingJob);
  const showSingleFileEditor = verifierChannel === 'default' || pmevMode === 'single';

  return (
    <div className="stack">
      <section className="card stack" aria-label="草稿验证">
        <div className="section-head">
          <div>
            <h2>Lean 草稿验证（MCP submit_proof · draft）</h2>
            <p className="hint">草稿始终不受信任（untrusted），即使编译通过也不会提交或签署证明、变更节点状态或进入正式证明链。</p>
          </div>
        </div>

        {!hasMcp ? (
          <div className="wb-callout" role="status">
            <strong>当前 Host 未启用 MCP 写通道（mcp 能力组）</strong>
            <p className="hint">暂不可在工作台认领节点或提交远程 Lean 草稿验证。</p>
          </div>
        ) : !canVerify ? (
          <div className="wb-callout">
            <strong>需要成员身份方可调用草稿验证</strong>
            <p className="hint">请使用 Prover、Planner 或管理员账号登录后使用远程 Lean 编译草稿校验。</p>
          </div>
        ) : (
          <form
            className="stack"
            onSubmit={(event) => void submit(event)}
            onChange={() => setValidation(undefined)}
          >
            <div className="form-grid">
              <div className="field">
                <label className="field-label" htmlFor="wb-draft-node">
                  目标节点 *
                </label>
                <select
                  id="wb-draft-node"
                  disabled={controlsDisabled}
                  className="select"
                  value={nodeId}
                  onChange={(event) => onNodeChange?.(event.target.value)}
                >
                  {nodes.map((node) => {
                    const owned = !leaseProblem(node, memberId, clockOffsetMs);
                    const leaseTag = owned
                      ? ` · 本人租约 (${node.claimed_by})`
                      : node.status === 'VERIFYING'
                        ? ' · 核验中（已锁定）'
                        : node.status === 'LEASED' && node.claimed_by
                          ? ` · 已被 ${node.claimed_by} 认领`
                          : '';
                    return (
                      <option key={node.node_id} value={node.node_id}>
                        {node.node_id} · {nodeStatusMeta(node.status).label}{leaseTag}
                      </option>
                    );
                  })}
                </select>
                {!unavailable && leaseAgentId ? (
                  <div className="cluster" style={{ marginTop: 6 }}>
                    <Badge tone="skin">使用租约 {leaseAgentId}</Badge>
                  </div>
                ) : selectedNode ? (
                  <div className="cluster" style={{ marginTop: 6 }}>
                    <span className="field-hint">
                      {selectedNode.status === 'OPEN'
                        ? selectedNode.dispatch_paused
                          ? '该节点已暂停派发，当前无法认领或提交草稿验证。'
                          : '草稿验证需要先持有节点租约。'
                        : selectedNode.status === 'VERIFYING'
                          ? '该节点已提交正式证明并进入核验锁定，核验结束前不可认领或运行草稿验证。'
                          : selectedNode.status === 'LEASED'
                            ? unavailable
                            : `当前节点状态为「${nodeStatusMeta(selectedNode.status).label}」，无法直接运行草稿验证。`}
                    </span>
                    {canClaimSelected ? (
                      <button
                        type="button"
                        className="button button-small button-quiet"
                        disabled={controlsDisabled}
                        onClick={() => void handleClaimNode()}
                      >
                        {claiming ? '认领中…' : '认领此节点'}
                      </button>
                    ) : null}
                  </div>
                ) : null}
              </div>

              <div className="field">
                <label className="field-label" htmlFor="wb-draft-imports">
                  额外导入（imports，可选）
                </label>
                <input
                  id="wb-draft-imports"
                  disabled={controlsDisabled}
                  className="input wb-mono-input"
                  placeholder="例如 Mathlib.Data.Nat.Prime.Basic"
                  value={importsRaw}
                  onChange={(event) => updateDraft('importsRaw', event.target.value)}
                />
              </div>
            </div>

            {selectedNode ? (
              <LeanCode
                code={selectedNode.statement || ''}
                title={`目标命题 · ${selectedNode.node_id}`}
                maxHeight={180}
              />
            ) : null}

            <VerifierChannelBar
              channel={verifierChannel}
              pmevMode={pmevMode}
              singleFileBytes={singleFileBytes}
              disabled={controlsDisabled}
              onChannelChange={handleChannelChange}
              onPmevModeChange={handlePmevModeChange}
            />

            {showSingleFileEditor ? (
              <>
                <div className="field">
                  <label className="field-label" htmlFor="wb-draft-code">
                    草稿 Lean 代码（proof_body）*
                  </label>
                  <textarea
                    id="wb-draft-code"
                    disabled={controlsDisabled}
                    className="textarea wb-code-input"
                    rows={8}
                    required
                    placeholder="by&#10;  intro n hn&#10;  omega"
                    value={proofBody}
                    onChange={(event) => updateDraft('proofBody', event.target.value)}
                  />
                </div>

                <div className="field">
                  <label className="field-label" htmlFor="wb-draft-helpers">
                    辅助引理（helpers，可选）
                  </label>
                  <textarea
                    id="wb-draft-helpers"
                    disabled={controlsDisabled}
                    className="textarea wb-code-input"
                    rows={3}
                    placeholder="lemma aux_step : ..."
                    value={helpers}
                    onChange={(event) => updateDraft('helpers', event.target.value)}
                  />
                  <span className="field-hint">
                    请勿使用 private / protected / mutual / export 修饰符（外部验证器仅允许普通引理、local instance 与 open scoped）。
                  </span>
                </div>
              </>
            ) : (
              <PmevMultifileEditor
                modules={modules}
                activeModuleId={activeModuleId}
                quota={multifileQuota}
                disabled={controlsDisabled}
                onSelectModule={handleSelectModule}
                onAddModule={handleAddModule}
                onRemoveModule={handleRemoveModule}
                onResetModules={handleResetModules}
                onUpdateModule={handleUpdateModule}
                onSetRootModule={handleSetRootModule}
                onImportFiles={(files) => void handleImportFiles(files)}
              />
            )}

            <StructuredVerificationErrorAlert
              info={activeStructuredError}
              fallbackError={error}
            />

            <div className="cluster">
              {pendingJob ? (
                <>
                  <span role="status">等待验证结果 · {pendingJob}</span>
                  <button
                    type="button"
                    className="button button-small button-primary"
                    disabled={busy}
                    onClick={() => lookupJob(pendingJob)}
                  >
                    {busy ? '查询中…' : '查询验证结果'}
                  </button>
                  <button
                    type="button"
                    className="button button-small button-quiet"
                    disabled={busy}
                    onClick={() => {
                      if (currentJob) {
                        updateJob(currentJob, {
                          pending: false,
                          error: undefined,
                          structuredError: undefined,
                          result: undefined,
                        });
                      }
                      setError('');
                    }}
                  >
                    继续编辑（不取消作业）
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="submit"
                    className="button button-small button-primary"
                    disabled={busy || claiming || Boolean(unavailable)}
                  >
                    {busy && currentJob?.operation !== 'submit_proof' ? '请求中…' : '提交草稿验证'}
                  </button>
                  {verifierChannel === 'pmev' ? (
                    <button
                      type="button"
                      className="button button-small"
                      disabled={busy || claiming || Boolean(unavailable)}
                      onClick={() => void submitVerification('submit_proof')}
                    >
                      {busy && currentJob?.operation === 'submit_proof' ? '提交中…' : '提交正式证明'}
                    </button>
                  ) : null}
                </>
              )}
              {parsedResult !== null ? (
                <button
                  type="button"
                  className="button button-small button-quiet"
                  onClick={() => currentJob && updateJob(currentJob, { result: undefined })}
                >
                  清空结果
                </button>
              ) : null}
            </div>
            {verifierChannel === 'pmev' && !pendingJob ? (
              <span className="field-hint">
                「提交草稿验证」发送 <code className="wb-mono">verify_draft</code> 试跑，不锁定节点；「提交正式证明」发送 <code className="wb-mono">submit_proof</code>，进入 PMEV 正式核验结算流程。
              </span>
            ) : null}
          </form>
        )}
      </section>

      {canVerify && parsedResult !== null ? (
        <DraftResultPanel result={parsedResult} operation={currentJob?.operation} />
      ) : null}

      {canVerify && (
        <form className="card stack" aria-label="查询验证作业" onSubmit={(event) => {
          event.preventDefault();
          lookupJob(lookupJobId);
        }}>
          <div className="cluster">
            <label className="field">
              <span className="field-label">查询已有作业 ID</span>
              <input className="input wb-mono-input" value={lookupJobId}
                onChange={(event) => setLookupJobId(event.target.value)} placeholder="粘贴 job ID" />
            </label>
            <button type="submit" className="button button-small" disabled={busy || !lookupJobId.trim()}>
              查询作业
            </button>
          </div>
          {recentJobs.length > 0 && (
            <div className="stack" data-gap="xs">
              <span className="hint">最近作业（{recentJobs.length}）</span>
              <div className="cluster wb-history-scroll-sm" tabIndex={0} aria-label="最近验证作业列表">
                {recentJobs.map((job) => (
                  <button
                    key={job.job_id}
                    type="button"
                    className="button button-small button-quiet wb-mono"
                    title={job.node_id && `节点 ${job.node_id}`}
                    disabled={job.busy}
                    onClick={() => {
                      if (job !== currentJob && job.result && job.pending === false) {
                        setHistory({ key: draftKey, id: job.job_id });
                      } else lookupJob(job.job_id);
                    }}
                  >
                    {job.job_id}
                  </button>
                ))}
              </div>
            </div>
          )}
          {historicalJob && (
            <section className="wb-subcard stack wb-history-scroll" aria-label="历史作业结果" tabIndex={0}>
              <strong>历史作业 {historicalJob.job_id} · 不代表当前草稿</strong>
              <span className="hint">
                节点 {historicalJob.node_id ?? '未提供'}
                {historicalJob.node_version != null && ` · 版本 ${historicalJob.node_version}`}
                {historicalJob.lease_epoch != null && ` · 租约轮次 ${historicalJob.lease_epoch}`}
                {historicalJob.revision != null && ` · 草稿修订 ${historicalJob.revision}`}
              </span>
              {historicalJob.busy ? <span role="status">查询中…</span>
                : historicalJob.pending && <span role="status">作业尚未完成</span>}
              {historicalJob.error && <p role="alert">{historicalJob.error}</p>}
              {historicalJob.result && (
                <DraftResultPanel
                  result={historicalJob.result}
                  operation={historicalJob.operation}
                  historical
                />
              )}
            </section>
          )}
        </form>
      )}
    </div>
  );
}

function DraftResultPanel({
  result,
  operation,
  historical,
}: {
  result: DraftVerifyResult | string;
  operation?: VerificationJobOperation;
  historical?: boolean;
}) {
  const label = historical ? '历史作业诊断' : '草稿验证结果';
  if (typeof result === 'string') {
    return (
      <section className="card stack" aria-label={label}>
        <div className="section-head">
          <h2>验证返回</h2>
        </div>
        <pre className="wb-pre-plain">{result}</pre>
      </section>
    );
  }

  const verdict = draftVerdict(result, operation);
  const diagnostics = Array.isArray(result.diagnostics) ? result.diagnostics : [];
  const errors = Array.isArray(result.errors) ? result.errors : [];
  const messages = [result.error, result.stderr, result.stdout, result.output, ...errors, result.diagnostic]
    .filter((part): part is string => typeof part === 'string' && part.trim().length > 0)
    .filter((part) => !diagnostics.some((diag) => diag.message === part));
  if (!messages.length && !diagnostics.length && typeof result.lean_error_digest === 'string') {
    messages.push(result.lean_error_digest);
  }
  const rawOutput = [...new Set(messages)].join('\n\n');
  const rawLines = rawOutput ? rawOutput.split(/\r?\n/) : [];
  const collapseRawOutput =
    Boolean(rawOutput) && (diagnostics.length > 0 || rawLines.length > 4 || rawOutput.length > 240);
  const rawSummary = rawOutput && collapseRawOutput && diagnostics.length === 0
    ? summarizeText(rawOutput, 180, 3)
    : null;

  return (
    <section className="card stack" aria-label={label}>
      <div className="section-head">
        <div className="cluster">
          <h2>{historical ? '历史作业结果' : '验证结果'}</h2>
          <Badge tone={verdict.tone === 'success' ? 'skin' : verdict.tone === 'error' ? 'pit' : 'muted'}>{verdict.label}</Badge>
          {result.backend ? <Badge tone="muted">后端 {result.backend}</Badge> : null}
          {typeof result.duration_ms === 'number' ? (
            <Badge tone="muted">耗时 {formatMillis(result.duration_ms)}</Badge>
          ) : null}
        </div>
      </div>

      {verdict.detail && <p role="status">{verdict.detail}</p>}

      {diagnostics.length > 0 ? (
        <div className="stack" data-gap="sm" role="list" aria-label="编译诊断列表">
          {diagnostics.map((diag, idx) => (
            <div key={idx} className="wb-subcard wb-diagnostic" role="listitem">
              <div className="cluster" style={{ gap: 6 }}>
                <Badge tone={diag.severity === 'warning' ? 'flesh' : 'pit'}>
                  {diag.severity === 'warning' ? '警告' : diag.severity === 'info' ? '提示' : '错误'}
                </Badge>
                {typeof diag.line === 'number' ? (
                  <span className="wb-mono hint">
                    第 {diag.line} 行{typeof diag.column === 'number' ? `:${diag.column}` : ''}
                  </span>
                ) : null}
              </div>
              <pre className="wb-pre-plain">{diag.message || JSON.stringify(diag)}</pre>
            </div>
          ))}
        </div>
      ) : null}

      {rawOutput ? (
        collapseRawOutput ? (
          <div className="stack" data-gap="xs">
            {rawSummary?.summary ? <pre className="wb-pre-plain">{rawSummary.summary}</pre> : null}
            <details className="wb-disclosure">
              <summary>查看原始编译日志（{rawLines.length} 行）</summary>
              <pre className="wb-pre-plain wb-scroll-pre" style={{ marginTop: 8 }}>{rawOutput}</pre>
            </details>
          </div>
        ) : (
          <pre className="wb-pre-plain">{rawOutput}</pre>
        )
      ) : null}
    </section>
  );
}

function externalServiceUnavailable(message: string): boolean {
  return /built-in verifier queue retired/i.test(message)
    || /\bmcp_service_not_wired\b/i.test(message)
    || /(?:trusted )?(?:external|draft) verifier(?: is)? (?:not configured|no longer configured|not available|(?:temporarily )?unavailable|unreachable)/i.test(message)
    || /(?:ProofMesh-Verifier|verification service) (?:is )?(?:not configured|no longer configured|not available|(?:temporarily )?unavailable|unreachable)/i.test(message)
    || /configured (?:trusted )?external verifier capability .* does not accept Lean L1/i.test(message)
    || /(?:external|draft) verifier (?:(?:read|request) failed|response exceeded size limit|request not found|(?:enqueue|submit|status) failed with HTTP [45][0-9]{2})/i.test(message)
    || /invalid verifier enqueue acknowledgement/i.test(message);
}

function externalVerifierRequestFault(message: string): boolean {
  return /external verifier (?:request conflict|rejected verification request)/i.test(message);
}

function retriesExhausted(message: string): boolean {
  return /external verifier exhausted retry attempts/i.test(message);
}

function draftVerdict(
  value: DraftVerifyResult | string,
  operation?: VerificationJobOperation,
): {
  label: string;
  tone: 'info' | 'success' | 'error';
  detail?: string;
} {
  const result = typeof value === 'string' ? { error: value } : value;
  const execution = result.execution_class ?? result.failure_class;
  const message = result.error ?? '';
  if (execution === 'PROOF_REJECTED') {
    return { label: '证明未通过验证', tone: 'error', detail: '验证器已检查提交内容并拒绝了该证明（PROOF_REJECTED）。' };
  }
  if (result.status === 'exhausted' || result.outcome === 'exhausted' || retriesExhausted(message)) {
    return { label: '外部验证重试耗尽', tone: 'info', detail: '已达到重试上限，未得到证明结论。请检查服务后重新验证。' };
  }
  if (execution === 'TRANSPORT' || externalServiceUnavailable(message)) {
    return { label: '等待外部验证服务', tone: 'info', detail: '验证服务尚未配置或暂时无法连接，尚无证明结论。请稍后重试。' };
  }
  if (execution === 'RESOURCE_LIMIT') {
    return { label: '验证资源不足', tone: 'info', detail: '验证进程达到资源限制，未得出证明结论。请检查 Lean 内存预算。' };
  }
  if (execution === 'ENV_FAULT' || result.status === 'infra_fault' || result.outcome === 'infra_fault' || result.compiler_checked === false) {
    return { label: '验证环境异常', tone: 'info', detail: '基础设施故障（infra_fault），尚无证明结论。请检查验证环境后重试。' };
  }
  if (result.ok === true) {
    if (operation === 'submit_proof') {
      return {
        label: '正式证明验证通过',
        tone: 'success',
        detail: '正式证明已通过 PMEV 验证并提交节点结算。',
      };
    }
    return { label: '编译通过', tone: 'success', detail: '草稿通过编译，仍为未受信任草稿，不会提交或签署。' };
  }
  if (result.ok === false) return { label: '编译未通过', tone: 'error' };
  return { label: '未返回编译结论', tone: 'info' };
}
