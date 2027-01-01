/* Authenticated v4 project workbench controls:
 *  - Bench bind / pause / resume (project owner + planner/admin)
 *  - Create work item (project planner/admin)
 *  - Claim work & submit delivery (bound project member)
 *  - Non-author delivery review (project planner/admin, self-review blocked)
 *  - Project knowledge search & publish (/knowledge)
 *  - Parity-Lab 1218 local runner quickstart snippet
 *
 * Write panels are only rendered for bound non-verifier members; anonymous and
 * unbound visitors stay strictly read-only. */

import { memo, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { ApiError, errorMessage } from '@/api/client';
import { commands } from '@/api/endpoints';
import type { ProjectDeliveryReviewDecision, SubmitProjectDeliveryResult } from '@/api/types';
import { Badge, CopyButton } from '@/components/ui';
import { apiBase } from '@/api/config';
import { safeInstallerOrigin } from '@/core/base';
import { formatClock } from '@/core/format';
import { useQuery } from '@/core/hooks';
import { useSession, useSessionAccess } from '@/core/session';
import { canCreateProject, canPlanProject, canReviewDelivery, canUseMemberControls, validProjectResourceId } from './projectAccess';
import { useResearchDraft } from './researchDrafts';
import { useResearchOrigin } from './researchLists';
import { ParityLabLauncher } from './ParityLabLauncher';
import {
  readKnowledgeDetail,
  readKnowledgeList,
  record,
  type DeliveryDetail,
  type KnowledgeDetail,
  type KnowledgeSummary,
  type ProjectBench,
  type ProjectDetail,
  type WorkDetail,
} from './memberReads';
import {
  buildParityLabCliSnippet,
  isParityLabProject,
  PARITY_LAB_AUTO_SPEC,
  PARITY_LAB_BENCH_ID,
  PARITY_LAB_DEFAULT_WORK,
  PARITY_LAB_MANIFEST,
  PARITY_LAB_MANIFEST_VERSION,
} from './parityLab';
import { evidenceLabel, researchKindLabel, verificationLabel } from './verification';

const SHA256_RE = /^[0-9a-f]{64}$/;
const MAX_CONTENT_BYTES = 65_536;
const UTF8_ENCODER = new TextEncoder();
const DEFAULT_SPEC = JSON.stringify({ max_n: 1006, split: 'explore', timeout_secs: 10 }, null, 2);

// Host scopes request_id to (project_id, work_id, author_id). Keep existing
// retry IDs when valid. The compact form is stable across reloads and claims.
function deliveryRequestId(work: WorkDetail, author: string) {
  const lease = `v${work.work_version}-e${work.lease_epoch}`;
  const legacy = `${work.work_id}-${lease}-${author}`;
  return validProjectResourceId(legacy) ? legacy : `web-${lease}`;
}

export const isBoundMember = canUseMemberControls;

function accessLost(cause: unknown) {
  return cause instanceof ApiError && [401, 403, 404].includes(cause.status);
}

function writeFailure(cause: unknown) {
  const code = errorMessage(cause);
  if (accessLost(cause)) return '对象不可见或当前账号无权操作。请核对账号和项目成员资格，再重新读取。';
  if (cause instanceof ApiError && cause.status === 409) {
    if (code === 'dispatch_restricted') return '当前调度策略暂停研究工单认领，请稍后重新检查。';
    if (code === 'bench_paused') return '研究台已暂停。请联系项目所有者或稍后重新检查。';
    if (code === 'request_id_conflict') return '该请求 ID 已用于其他内容。请先查阅当前交付，核对回执和原始请求。';
    if (['delivery_version_changed', 'stale_review', 'delivery_already_reviewed'].includes(code)) {
      return '交付版本或复核状态已变。请核对最新原文和决定，再确认是否仍需复核。';
    }
    if (['stale_work_or_lease', 'work_not_claimable'].includes(code)) {
      return '工单版本、持有者或租约已变。请核对最新版本和轮次，再决定下一步。';
    }
  }
  if (!(cause instanceof ApiError) || cause.status >= 500) {
    return '尚未确认写入结果。请先核对最新状态和回执，避免重复提交。' + code;
  }
  return code;
}

function manifestWorkKinds(bench: ProjectBench): string[] {
  if (typeof bench.manifest === 'object' && bench.manifest !== null && !Array.isArray(bench.manifest)) {
    const wk = (bench.manifest as Record<string, unknown>).work_kinds;
    if (typeof wk === 'object' && wk !== null && !Array.isArray(wk)) {
      const keys = Object.keys(wk as Record<string, unknown>);
      if (keys.length > 0) return keys;
    }
  }
  return bench.bench_id === PARITY_LAB_BENCH_ID ? ['hypothesis_probe'] : ['work'];
}

function manifestDeliveryKinds(manifest: unknown, benchId: string): string[] {
  if (typeof manifest === 'object' && manifest !== null && !Array.isArray(manifest)) {
    const dk = (manifest as Record<string, unknown>).delivery_kinds;
    if (typeof dk === 'object' && dk !== null && !Array.isArray(dk)) {
      const keys = Object.keys(dk as Record<string, unknown>);
      if (keys.length > 0) return keys;
    }
  }
  return benchId === PARITY_LAB_BENCH_ID ? ['probe_report'] : ['report'];
}

/* --------------------- Bench management + Create Work ------------------- */

export function ProjectBenchAndWorkControls({
  project,
  onMutated,
  stale = false,
}: {
  project: ProjectDetail;
  onMutated: () => void;
  stale?: boolean;
}) {
  const session = useSession();
  const [busyBench, setBusyBench] = useState<string | null>(null);
  const [benchNotice, setBenchNotice] = useState<string | null>(null);
  const [benchError, setBenchError] = useState<string | null>(null);

  const enabledBenches = useMemo(
    () => project.benches.filter((bench) => bench.enabled),
    [project.benches],
  );
  const hasParityBench = project.benches.some((bench) => bench.bench_id === PARITY_LAB_BENCH_ID);
  const isOwner = session.memberId !== null && session.memberId === project.owner_id;
  const canManageBenches = canPlanProject(session) && isOwner;
  const canCreateWork = canCreateProject(session);
  const dedicatedBinding = isParityLabProject(project.project_id) && !hasParityBench;

  const draft = useResearchDraft('建单', project.project_id, {
    selectedBenchId: '', manifest: '', workId: '', kind: '', title: '', specText: '{}',
  });
  const [createOpen, setCreateOpen] = useState(draft.dirty);
  const { selectedBenchId, manifest, workId, kind, title, specText } = draft.value;
  const creating = draft.pending;
  const [workNotice, setWorkNotice] = useState<string | null>(null);
  const [workError, setWorkError] = useState<string | null>(null);

  if (!canPlanProject(session)) return null;
  if (dedicatedBinding && !project.benches.length && !createOpen) return null;

  // Pin the editor to the chosen bench, even if another one is bound or
  // sorting changes. Never silently redirect a draft when its bench pauses.
  const activeBench = enabledBenches.find((bench) => bench.bench_id === selectedBenchId);
  const manifestChanged = activeBench && manifest !== activeBench.manifest_version;
  const selectBench = (bench: ProjectBench) => {
    draft.patch({
      selectedBenchId: bench.bench_id,
      manifest: bench.manifest_version,
      kind: manifestWorkKinds(bench)[0],
      specText: bench.bench_id === PARITY_LAB_BENCH_ID ? DEFAULT_SPEC : '{}',
    }, draft.dirty);
  };
  const hasBaseline = enabledBenches.some((bench) =>
    bench.bench_id === PARITY_LAB_BENCH_ID && bench.manifest_version === PARITY_LAB_MANIFEST_VERSION,
  );
  const kindOptions = activeBench ? manifestWorkKinds(activeBench) : [kind];
  const effectiveKind = kindOptions.includes(kind) ? kind : kindOptions[0];

  const toggleBench = async (bench: ProjectBench) => {
    if (stale || busyBench || creating || !canManageBenches) return;
    setBusyBench(bench.bench_id);
    setBenchError(null);
    setBenchNotice(null);
    try {
      const result = await commands.bindProjectBench(session.client, project.project_id, bench.bench_id, {
        expected_revision: bench.revision ?? 0,
        enabled: !bench.enabled,
      });
      setBenchNotice(
        `研究台 ${result.bench_id} 已${result.enabled ? '恢复启用' : '暂停'}（修订 ${result.revision}）。`,
      );
      onMutated();
    } catch (cause) {
      setBenchError(errorMessage(cause));
    } finally {
      setBusyBench(null);
    }
  };

  const bindParity725 = async () => {
    if (stale || busyBench || creating || !canManageBenches || dedicatedBinding || hasParityBench) return;
    setBusyBench(PARITY_LAB_BENCH_ID);
    setBenchError(null);
    setBenchNotice(null);
    try {
      const result = await commands.bindProjectBench(session.client, project.project_id, PARITY_LAB_BENCH_ID, {
        expected_revision: 0,
        enabled: true,
        manifest: PARITY_LAB_MANIFEST,
      });
      setBenchNotice(`已绑定研究台 ${result.bench_id} v${result.manifest_version}（修订 ${result.revision}）。`);
      onMutated();
    } catch (cause) {
      setBenchError(errorMessage(cause));
    } finally {
      setBusyBench(null);
    }
  };

  const fillStarterTemplate = (mode: 'manual' | 'automatic') => {
    const spec = mode === 'manual' ? PARITY_LAB_DEFAULT_WORK.spec : PARITY_LAB_AUTO_SPEC;
    draft.patch({
      selectedBenchId: PARITY_LAB_BENCH_ID,
      manifest: PARITY_LAB_MANIFEST_VERSION,
      workId: `probe-${Date.now().toString(36)}`,
      kind: PARITY_LAB_DEFAULT_WORK.kind,
      title: PARITY_LAB_DEFAULT_WORK.title,
      specText: JSON.stringify(spec, null, 2),
    });
    setWorkError(null);
  };

  const submitWork = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (stale || creating || busyBench || !activeBench || !canCreateWork || manifestChanged) return;
    const cleanId = workId.trim();
    const cleanTitle = title.trim();
    if (!validProjectResourceId(cleanId)) {
      setWorkError('工单 ID 需为 1–128 个 ASCII 字母、数字或 - _ : .，且以字母或数字开头。');
      return;
    }
    if (!cleanTitle) {
      setWorkError('请填写工单标题。');
      return;
    }
    let parsedSpec: unknown;
    try {
      parsedSpec = JSON.parse(specText);
    } catch {
      setWorkError('规格（spec）必须是合法的 JSON 对象。');
      return;
    }
    if (!record(parsedSpec)) {
      setWorkError('规格（spec）顶层必须是 JSON 对象（{ ... }）。');
      return;
    }
    if (activeBench.bench_id === PARITY_LAB_BENCH_ID && hasBaseline) {
      const mode = parsedSpec.runner_verification;
      if (mode !== 'manual' && mode !== 'automatic') {
        setWorkError('请在规格中明确指定 runner_verification 为 manual 或 automatic，也可使用上方模板。');
        return;
      }
      if (mode === 'automatic' && !record(parsedSpec.runner_v1)) {
        setWorkError('自动复算需要冻结的 runner_v1 对象，请补齐参数后再提交。');
        return;
      }
      if (mode === 'manual' && parsedSpec.runner_v1 != null) {
        setWorkError('人工复核不会执行 runner_v1。请移除该字段，或明确选择 automatic。');
        return;
      }
    }
    const finish = draft.begin();
    setWorkError(null);
    setWorkNotice(null);
    try {
      const created = await commands.createProjectWork(session.client, project.project_id, {
        work_id: cleanId,
        bench_id: activeBench.bench_id,
        manifest_version: activeBench.manifest_version,
        kind: effectiveKind,
        title: cleanTitle,
        spec: parsedSpec,
      });
      setWorkNotice(`已发布工单 ${created.work_id}（${created.bench_id} v${created.manifest_version}）。`);
      finish(null);
      setCreateOpen(false);
      onMutated();
    } catch (cause) {
      const message = errorMessage(cause);
      if (['runner_route_missing', 'runner_background_tasks_disabled', 'runner_auto_capability_missing'].includes(message)) {
        setWorkError(`自动复算暂不可用（${message}）。草稿已保留，请联系管理员核对项目通道、后台任务和清单能力。`);
      } else {
        setWorkError(message);
      }
    } finally {
      finish();
    }
  };

  return (
    <>
    {isParityLabProject(project.project_id) && isOwner && hasBaseline && (
      <ParityLabLauncher mode="resume-seed" ownerId={project.owner_id} onLaunched={onMutated}
        onRecheck={onMutated} rechecking={stale} />
    )}
    <section className="card stack" data-gap="sm" aria-label="研究台操作区">
      <div className="cluster project-browser-row-head">
        <h2>规划者操作</h2>
        <div className="cluster">
          {canManageBenches && !hasParityBench && !dedicatedBinding ? (
            <button
              type="button"
              className="button button-small button-primary"
              disabled={stale || busyBench !== null || creating}
              onClick={() => void bindParity725()}
            >
              {busyBench === PARITY_LAB_BENCH_ID
                ? '正在绑定…'
                : `绑定 ${PARITY_LAB_BENCH_ID} v${PARITY_LAB_MANIFEST_VERSION}`}
            </button>
          ) : null}
          {canCreateWork && (enabledBenches.length > 0 || createOpen) ? (
            <button
              type="button"
              className="button button-small button-primary"
              onClick={() => {
                if (!selectedBenchId && enabledBenches.length) selectBench(enabledBenches[0]);
                setCreateOpen((open) => !open);
                setWorkError(null);
              }}
            >
              {createOpen ? '收起发布表单' : '发布实验工单'}
            </button>
          ) : null}
        </div>
      </div>

      {!canCreateWork && <p className="hint">站点已关闭规划者建单。已有交付仍可由具备规划权限的非作者项目成员复核。</p>}
      {benchError ? <p role="alert" className="notice">{benchError}</p> : null}
      {benchNotice ? <p role="status" className="hint">{benchNotice}</p> : null}
      {workNotice ? <p role="status" className="hint">{workNotice}</p> : null}

      {canManageBenches && project.benches.length > 0 ? (
        <div className="cluster">
          {project.benches.map((bench) => (
            <button
              key={bench.bench_id}
              type="button"
              className="button button-small button-quiet"
              disabled={stale || busyBench !== null || creating}
              onClick={() => void toggleBench(bench)}
            >
              {busyBench === bench.bench_id
                ? '更新中…'
                : bench.enabled
                  ? `暂停 ${bench.bench_id}`
                  : `恢复 ${bench.bench_id}`}
            </button>
          ))}
        </div>
      ) : null}

      {createOpen ? (
        <form className="stack project-inline-form" data-gap="sm" onSubmit={submitWork}>
          <div className="cluster project-browser-row-head">
            <h3>发布新实验工单</h3>
            {hasBaseline ? (
              <div className="cluster">
                <button type="button" className="button button-small button-quiet" disabled={creating} onClick={() => fillStarterTemplate('manual')}>
                  填入 725 基线探针模板（人工复核）
                </button>
                <button type="button" className="button button-small button-quiet" disabled={creating} onClick={() => fillStarterTemplate('automatic')}>
                  填入 725 自动复算模板
                </button>
              </div>
            ) : null}
          </div>
          {workError ? <p role="alert" className="notice">{workError}</p> : null}
          {manifestChanged && <p role="alert">清单已从 {manifest} 更新至 {activeBench.manifest_version}，已暂停发布。请核对规格并重新选择研究台。</p>}
          <div className="project-form-grid">
            <div className="field">
              <label className="field-label" htmlFor="work-create-bench">目标研究台</label>
              <select
                id="work-create-bench"
                disabled={creating}
                className="input"
                value={manifestChanged ? '' : activeBench?.bench_id ?? ''}
                onChange={(event) => {
                  const bench = enabledBenches.find((item) => item.bench_id === event.target.value);
                  if (!bench) return;
                  if (draft.dirty && !window.confirm('切换研究台将重置工作类型和规格。确认已保存原规格并继续？')) return;
                  selectBench(bench);
                }}
              >
                {(!activeBench || manifestChanged) && <option value="" disabled>原研究台不可用，请恢复或另选研究台</option>}
                {enabledBenches.map((bench) => (
                  <option key={bench.bench_id} value={bench.bench_id}>
                    {bench.bench_id} · v{bench.manifest_version}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label className="field-label" htmlFor="work-create-kind">工作类型</label>
              <select
                id="work-create-kind"
                disabled={creating || !activeBench}
                className="input"
                value={effectiveKind}
                onChange={(event) => draft.patch({ kind: event.target.value })}
              >
                {kindOptions.map((item) => (
                  <option key={item} value={item}>{researchKindLabel(item)}</option>
                ))}
              </select>
            </div>
            <div className="field">
              <label className="field-label" htmlFor="work-create-id">工单 ID</label>
              <input
                id="work-create-id"
                disabled={creating}
                className="input"
                value={workId}
                onChange={(event) => draft.patch({ workId: event.target.value })}
                placeholder="例如 probe-reflection-002"
                required
              />
            </div>
            <div className="field">
              <label className="field-label" htmlFor="work-create-title">工单标题</label>
              <input
                id="work-create-title"
                disabled={creating}
                className="input"
                value={title}
                onChange={(event) => draft.patch({ title: event.target.value })}
                placeholder="例如 运行 reflection_small explore 探针"
                required
              />
            </div>
          </div>
          <div className="field">
            <label className="field-label" htmlFor="work-create-spec">工单规格（JSON 对象）</label>
            {activeBench?.bench_id === PARITY_LAB_BENCH_ID && hasBaseline ? (
              <span className="field-hint">
                在 runner_verification 中选择 manual（仅人工复核）或 automatic（按 runner_v1 复算，需项目通道）。
                两种模式均需非作者复核。模板会替换当前草稿并生成新 ID。
              </span>
            ) : null}
            <textarea
              id="work-create-spec"
              disabled={creating}
              className="input project-textarea-mono"
              rows={5}
              value={specText}
              onChange={(event) => draft.patch({ specText: event.target.value })}
              required
            />
          </div>
          <div className="cluster">
            <button type="submit" className="button button-small button-primary" disabled={stale || creating || busyBench !== null || !activeBench || !canCreateWork || manifestChanged}>
              {creating ? '正在发布…' : '提交工单'}
            </button>
            <button
              type="button"
              className="button button-small button-quiet"
              disabled={creating}
              onClick={() => setCreateOpen(false)}
            >
              取消
            </button>
          </div>
        </form>
      ) : null}
    </section>
    </>
  );
}

/* ---------------- Work Detail: Claim + Submit Delivery ------------------ */

export function WorkActionControls({
  work,
  onUpdated,
  stale = false,
}: {
  work: WorkDetail;
  onUpdated: () => void;
  stale?: boolean;
}) {
  const session = useSession();
  const state = useResearchOrigin();
  const [claiming, setClaiming] = useState(false);
  const [claimError, setClaimError] = useState<string | null>(null);
  const [claimNotice, setClaimNotice] = useState<string | null>(null);

  const deliveryKinds = useMemo(
    () => manifestDeliveryKinds(work.manifest, work.bench_id),
    [work.manifest, work.bench_id],
  );
  const defaultRequestId = deliveryRequestId(work, session.memberId ?? 'member');
  const parity = work.bench_id === PARITY_LAB_BENCH_ID;
  const revision = `${work.work_id} · 版本 ${work.work_version} · 租约轮次 ${work.lease_epoch} · ${work.bench_id} v${work.manifest_version}`;
  const initial = {
    kind: deliveryKinds[0], requestId: defaultRequestId, configSha: '', inputFingerprint: '',
    evidenceLevel: parity ? 'numerical' : '', content: '',
    autoConfig: false, autoFingerprint: false, autoEvidence: false,
    receipt: null as SubmitProjectDeliveryResult | null,
  };
  const draft = useResearchDraft('交付', revision, initial);
  const { kind, requestId, configSha, inputFingerprint, evidenceLevel, content, receipt } = draft.value;
  const submitting = draft.pending;
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [denied, setDenied] = useState(false);
  const readOnly = stale || session.healthLoading || Boolean(session.healthError) || session.hostMaintenance;
  useEffect(() => {
    setSubmitError(null);
    setClaimError(null);
    setDenied(false);
  }, [revision]);

  if (!isBoundMember(session)) return null;

  const canClaim = work.status === 'OPEN' && work.enabled && !receipt;
  const isLeaseHolder = work.status === 'LEASED' && work.holder_id === session.memberId && work.lease_epoch > 0 && !receipt;
  const automaticPaused = !work.enabled && record(work.spec) && work.spec.runner_verification === 'automatic';
  const earlier = [...draft.previous];
  if (draft.dirty && !isLeaseHolder) earlier.push({ revision, value: draft.value });

  if (!canClaim && !isLeaseHolder && !claimNotice && !receipt && !earlier.length && !denied) return null;
  if (denied) return (
    <p role="alert">工单不可见或当前账号无权写入。请向所有者核对成员资格。
      <button type="button" className="text-button" onClick={() => { setDenied(false); onUpdated(); }}>重新读取</button>
    </p>
  );

  const recover = (cause: unknown) => {
    if (accessLost(cause)) {
      draft.forgetTarget();
      setDenied(true);
    } else if (cause instanceof ApiError && cause.status === 409 &&
      ['stale_work_or_lease', 'work_not_claimable', 'dispatch_restricted', 'bench_paused', 'request_id_conflict'].includes(cause.message)) {
      onUpdated();
    }
  };

  const claim = async () => {
    if (readOnly || !canClaim || claiming || submitting) return;
    setClaiming(true);
    setClaimError(null);
    setClaimNotice(null);
    try {
      const res = await commands.claimProjectWork(session.client, work.project_id, work.work_id, {
        work_version: work.work_version,
        expected_epoch: work.lease_epoch,
      });
      if (res.holder_id !== session.memberId || res.work_version !== work.work_version ||
          !Number.isSafeInteger(res.lease_epoch) || res.lease_epoch <= work.lease_epoch || (res.work_id && res.work_id !== work.work_id) ||
          (res.project_id && res.project_id !== work.project_id)) {
        onUpdated();
        throw new Error('认领回执与当前工单或成员不一致。');
      }
      setClaimNotice(`已认领工单（持有者 ${res.holder_id} · 租约轮次 ${res.lease_epoch}）。`);
      onUpdated();
    } catch (cause) {
      setClaimError(writeFailure(cause));
      recover(cause);
    } finally {
      setClaiming(false);
    }
  };

  const handleContentChange = (next: string) => {
    const changes: Partial<typeof initial> = { content: next };
    let extracted = false;
    const trimmed = next.trimStart();
    if (parity && trimmed.startsWith('{')) {
      try {
        const parsed = JSON.parse(trimmed) as Record<string, unknown>;
        if (parsed && typeof parsed === 'object' && typeof parsed.config_sha256 === 'string' && SHA256_RE.test(parsed.config_sha256)) {
          changes.configSha = parsed.config_sha256;
          changes.inputFingerprint = `sha256:${parsed.config_sha256}`;
          extracted = true;
          changes.autoConfig = true;
          changes.autoFingerprint = true;
          if (typeof parsed.proof_status === 'string' && parsed.proof_status.trim()) {
            changes.evidenceLevel = parsed.proof_status.trim();
            changes.autoEvidence = true;
          } else if (draft.value.autoEvidence) {
            changes.evidenceLevel = initial.evidenceLevel;
            changes.autoEvidence = false;
          }
        }
      } catch {
        /* Allow arbitrary UTF-8 report text or partial JSON while typing. */
      }
    }
    if (!extracted) {
      if (draft.value.autoConfig) changes.configSha = '';
      if (draft.value.autoFingerprint) changes.inputFingerprint = '';
      if (draft.value.autoEvidence) changes.evidenceLevel = initial.evidenceLevel;
      changes.autoConfig = changes.autoFingerprint = changes.autoEvidence = false;
    }
    draft.patch(changes);
  };

  const submitDelivery = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (readOnly || !isLeaseHolder || automaticPaused || claiming || submitting || !draft.dirty) return;
    const cleanReq = requestId.trim();
    const cleanCfg = configSha.trim().toLowerCase();
    const cleanFp = (inputFingerprint.trim() || (cleanCfg ? `sha256:${cleanCfg}` : '')).trim();
    const normalizedContent = content.replace(/\r\n/g, '\n');
    const finalContent = normalizedContent.endsWith('\n') ? normalizedContent : `${normalizedContent}\n`;
    if (!validProjectResourceId(cleanReq)) {
      setSubmitError('request_id 需为 1–128 个 ASCII 标识符字符。');
      return;
    }
    if (!SHA256_RE.test(cleanCfg)) {
      setSubmitError('config_sha256 必须是 64 位小写十六进制 SHA-256 摘要。');
      return;
    }
    if (!cleanFp || UTF8_ENCODER.encode(cleanFp).length > 256) {
      setSubmitError('请填写 256 字节以内的输入指纹。');
      return;
    }
    if (!validProjectResourceId(evidenceLevel.trim()) || !deliveryKinds.includes(kind)) {
      setSubmitError('请按当前研究台清单选择交付类型，填写有效的证据等级标识。');
      return;
    }
    if (!normalizedContent.trim()) {
      setSubmitError('请填写报告正文。');
      return;
    }
    if (UTF8_ENCODER.encode(finalContent).length > MAX_CONTENT_BYTES) {
      setSubmitError('交付正文超过 64 KiB 上限，请按研究台要求精简。');
      return;
    }
    const finish = draft.begin();
    setSubmitError(null);
    try {
      const res = await commands.submitProjectDelivery(session.client, work.project_id, work.work_id, {
        work_version: work.work_version,
        lease_epoch: work.lease_epoch,
        request_id: cleanReq,
        kind,
        input_fingerprint: cleanFp,
        config_sha256: cleanCfg,
        evidence_level: evidenceLevel.trim(),
        content: finalContent,
      });
      if (res.project_id !== work.project_id || res.work_id !== work.work_id ||
          res.version !== work.work_version || res.work_version !== work.work_version ||
          res.lease_epoch !== work.lease_epoch || res.request_id !== cleanReq ||
          res.author_id !== session.memberId || !res.delivery_id || !SHA256_RE.test(res.content_sha256)) {
        throw new Error('交付回执与请求不匹配，请核对交付记录。');
      }
      finish({ ...initial, receipt: res });
      onUpdated();
    } catch (cause) {
      setSubmitError(writeFailure(cause));
      recover(cause);
    } finally {
      finish();
    }
  };

  return (
    <section className="stack project-detail-section" data-gap="sm" aria-label="成员工单操作">
      <h3>成员操作</h3>
      <p className="hint">项目 {work.project_id} · 工单 {revision} · 当前成员 {session.memberId}</p>
      {earlier.length > 0 && (
        <div className="stack" data-gap="xs">
          <p role="status">工单或租约已变化。以下草稿仅供核对，请按当前版本重新填写。</p>
          {earlier.map((old) => (
            <details key={old.revision}>
              <summary>查看旧稿 · {old.revision}</summary>
              <p className="hint">请求 {old.value.requestId} · {old.value.kind} · {old.value.evidenceLevel}</p>
              <p className="hint">配置摘要 {old.value.configSha} · 输入指纹 {old.value.inputFingerprint}</p>
              <pre className="project-delivery-content">{old.value.content}</pre>
            </details>
          ))}
        </div>
      )}
      {claimError ? <p role="alert" className="notice">{claimError}</p> : null}
      {claimNotice ? <p role="status" className="hint">{claimNotice}</p> : null}
      {receipt ? (
        <div role="status" className="stack" data-gap="xs">
          <p>
            已提交交付{' '}
            <Link state={state} to={`/projects/${encodeURIComponent(work.project_id)}/deliveries/${encodeURIComponent(receipt.delivery_id)}`}>
              <code>{receipt.delivery_id}</code>
            </Link>{' '}
            （版本 {receipt.version} · 摘要 <code>{receipt.content_sha256.slice(0, 16)}…</code>）
          </p>
        </div>
      ) : null}

      {canClaim ? (
        <div className="cluster">
          <button
            type="button"
            className="button button-small button-primary"
            disabled={readOnly || claiming || submitting}
            onClick={() => void claim()}
          >
            {claiming ? '正在认领…' : '认领工单'}
          </button>
          <span className="hint">
            工单开放，项目成员可申请。服务端将核对成员资格、调度状态和当前轮次。
          </span>
        </div>
      ) : null}

      {isLeaseHolder ? (
        <form className="stack project-inline-form" data-gap="sm" onSubmit={submitDelivery}>
          <h4>{parity ? '提交探针交付' : '提交研究交付'}</h4>
          {automaticPaused && <p role="status">自动复算研究台已暂停。可继续编辑，恢复后再提交。</p>}
          {submitError ? (
            <div role="alert" className="notice">
              <span>{submitError}</span>{' '}
              <button type="button" className="text-button" disabled={readOnly || submitting} onClick={onUpdated}>核对工单与回执</button>
            </div>
          ) : null}
          <div className="field">
            <label className="field-label" htmlFor="delivery-content">
              报告正文{parity ? '（粘贴 pm-parity-lab 11 键 JSON 摘要时会自动提取配置摘要、输入指纹和证据等级，请核对）' : '（按当前研究台清单填写）'}
            </label>
            <textarea
              id="delivery-content"
              disabled={submitting}
              className="input project-textarea-mono"
              rows={7}
              value={content}
              onChange={(event) => handleContentChange(event.target.value)}
              placeholder={parity ? '{"candidate_id": "...", "config_sha256": "...", "proof_status": "numerical", ...}' : undefined}
              required
            />
          </div>
          <div className="project-form-grid">
            <div className="field">
              <label className="field-label" htmlFor="delivery-kind">交付类型（kind）</label>
              <select
                id="delivery-kind"
                disabled={submitting}
                className="input"
                value={deliveryKinds.includes(kind) ? kind : deliveryKinds[0]}
                onChange={(event) => draft.patch({ kind: event.target.value })}
              >
                {deliveryKinds.map((item) => (
                  <option key={item} value={item}>{item}</option>
                ))}
              </select>
            </div>
            <div className="field">
              <label className="field-label" htmlFor="delivery-evidence">证据等级（evidence_level）</label>
              <input
                id="delivery-evidence"
                disabled={submitting}
                className="input"
                value={evidenceLevel}
                onChange={(event) => {
                  draft.patch({ autoEvidence: false, evidenceLevel: event.target.value });
                }}
                required
              />
            </div>
            <div className="field">
              <label className="field-label" htmlFor="delivery-req-id">幂等请求 ID（超时重试请勿更换）</label>
              <input
                id="delivery-req-id"
                disabled={submitting}
                className="input"
                value={requestId}
                onChange={(event) => draft.patch({ requestId: event.target.value })}
                required
              />
            </div>
            <div className="field">
              <label className="field-label" htmlFor="delivery-config-sha">config_sha256（64 位小写十六进制）</label>
              <input
                id="delivery-config-sha"
                disabled={submitting}
                className="input"
                value={configSha}
                onChange={(event) => {
                  draft.patch({ autoConfig: false, configSha: event.target.value });
                }}
                required
              />
            </div>
          </div>
          <div className="field">
            <label className="field-label" htmlFor="delivery-fingerprint">输入指纹（input_fingerprint）</label>
            <input
              id="delivery-fingerprint"
              disabled={submitting}
              className="input"
              value={inputFingerprint}
              onChange={(event) => {
                draft.patch({ autoFingerprint: false, inputFingerprint: event.target.value });
              }}
              placeholder="sha256:<config_sha256>"
              required
            />
          </div>
          <div className="cluster">
            <button type="submit" className="button button-small button-primary" disabled={readOnly || automaticPaused || submitting || claiming || !draft.dirty}>
              {submitting ? '正在提交…' : '提交交付'}
            </button>
          </div>
        </form>
      ) : null}
    </section>
  );
}

/* ---------------- Delivery Detail: Non-Author Review -------------------- */

export function DeliveryReviewControls({
  delivery,
  onReviewed,
  stale = false,
}: {
  delivery: DeliveryDetail;
  onReviewed: () => void;
  stale?: boolean;
}) {
  const session = useSession();
  const revision = `${delivery.delivery_id} · 版本 ${delivery.version} · 作者 ${delivery.author_id} · 租约轮次 ${delivery.lease_epoch} · SHA-256 ${delivery.content_sha256}`;
  const draft = useResearchDraft('复核', revision, { note: '', notice: '' });
  const { note, notice } = draft.value;
  const [acceptanceConfirmed, setAcceptanceConfirmed] = useState(false);
  const [busyDecision, setBusyDecision] = useState<ProjectDeliveryReviewDecision | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [denied, setDenied] = useState(false);
  const approvalNote = note.trim() || '已核对报告摘要与参数，允许下游引用。';
  const readOnly = stale || session.healthLoading || Boolean(session.healthError) || session.hostMaintenance;
  useEffect(() => {
    setAcceptanceConfirmed(false);
  }, [readOnly, revision, delivery.review_status, delivery.content, delivery.verification_status]);

  if (!isBoundMember(session)) return null;
  if (notice) return <p role="status" className="hint">{notice}</p>;
  if (denied) return (
    <p role="alert">当前账号无法复核该交付。请核对项目成员资格与规划权限。
      <button type="button" className="text-button" onClick={() => { setDenied(false); onReviewed(); }}>重新读取</button>
    </p>
  );
  if (delivery.review_status !== 'pending') {
    return draft.dirty ? (
      <details>
        <summary>复核状态已变，查看未提交的说明（只读）</summary>
        <pre className="project-delivery-content">{note}</pre>
      </details>
    ) : null;
  }

  if (session.memberId === delivery.author_id) {
    return (
      <section className="stack project-detail-section" data-gap="xs" aria-label="复核提示">
        <h3>复核</h3>
        <p className="hint">
          当前交付由你提交。Host 强制禁止自审（<code>self_review_forbidden</code>），请由项目内另一名规划者或管理员复核。
        </p>
      </section>
    );
  }

  if (!canReviewDelivery(session, delivery.author_id)) return (
    <p className="hint">你可查看报告和复核记录。复核需由项目中具备规划权限的非作者成员完成。</p>
  );

  const decide = async (decision: ProjectDeliveryReviewDecision) => {
    if (readOnly || draft.pending || busyDecision || !canReviewDelivery(session, delivery.author_id)) return;
    if (decision === 'accepted' && !acceptanceConfirmed) {
      setError('请先确认已查看报告原文，并确认下面显示的通过声明。');
      return;
    }
    if (decision === 'needs_revision' && !note.trim()) {
      setError('退修时请填写具体原因。');
      return;
    }
    if (UTF8_ENCODER.encode(note.trim()).length > 4096) {
      setError('复核说明不能超过 4096 字节，请精简后重试。');
      return;
    }
    const finish = draft.begin();
    setBusyDecision(decision);
    setError(null);
    try {
      const result = await commands.reviewProjectDelivery(
        session.client,
        delivery.project_id,
        delivery.delivery_id,
        {
          version: delivery.version,
          decision,
          note: decision === 'accepted' ? approvalNote : note.trim(),
        },
      );
      if (result.delivery_id !== delivery.delivery_id || result.version !== delivery.version ||
          result.reviewer_id !== session.memberId || result.review_status !== decision) {
        throw new Error('复核回执与请求不匹配，请核对复核记录。');
      }
      finish({
        note: '',
        notice: `复核已记录 · ${delivery.delivery_id} 版本 ${result.version} · ${decision === 'accepted' ? '通过' : '退修'} · 复核者 ${result.reviewer_id}`,
      });
      onReviewed();
    } catch (cause) {
      setAcceptanceConfirmed(false);
      setError(writeFailure(cause));
      if (accessLost(cause)) {
        draft.forgetTarget();
        setDenied(true);
      } else if (cause instanceof ApiError && cause.status === 409) onReviewed();
    } finally {
      finish();
      setBusyDecision(null);
    }
  };

  return (
    <section className="stack project-detail-section" data-gap="sm" aria-label="交付复核操作">
      <h3>规划者复核</h3>
      <p className="hint">项目 {delivery.project_id} · 工单 {delivery.work_id} · 交付 {revision}</p>
      <p className="hint">仅限具备规划权限的非作者项目成员。退修将重新开放工单并增加工作版本。</p>
      {draft.previous.map((old) => (
        <details key={old.revision}>
          <summary>原文或版本已变，请重新核对。查看旧复核说明（只读）</summary>
          <p className="hint">{old.revision}</p>
          <pre className="project-delivery-content">{old.value.note}</pre>
        </details>
      ))}
      <p className="hint">
        人工接受只代表认可该实验记录并允许同项目下游工作引用；不会将「{evidenceLabel(delivery.evidence_level)}」/「
        {verificationLabel(delivery.verification_status)}」自动升级为已证明。
      </p>
      {error ? (
        <p role="alert" className="notice">{error}{' '}
          <button type="button" className="text-button" disabled={readOnly || draft.pending} onClick={onReviewed}>核对复核记录</button>
        </p>
      ) : null}
      <div className="field">
        <label className="field-label" htmlFor="delivery-review-note">复核说明</label>
        <textarea
          id="delivery-review-note"
          disabled={draft.pending}
          className="input"
          rows={3}
          value={note}
          onChange={(event) => {
            draft.patch({ note: event.target.value }, Boolean(event.target.value));
            setAcceptanceConfirmed(false);
          }}
          placeholder="通过时可补充核对结论；退修时必须填写具体原因。"
        />
      </div>
      <label className="field">
        <span className="cluster">
          <input
            type="checkbox"
            disabled={readOnly || draft.pending}
            checked={acceptanceConfirmed}
            onChange={(event) => setAcceptanceConfirmed(event.target.checked)}
          />
          我已查看上方报告原文，并确认提交以下通过声明
        </span>
      </label>
      <p className="hint">通过声明：{approvalNote}</p>
      <div className="cluster">
        <button
          type="button"
          className="button button-small button-primary"
          disabled={readOnly || draft.pending || !acceptanceConfirmed}
          onClick={() => void decide('accepted')}
        >
          {busyDecision === 'accepted' ? '提交中…' : '通过'}
        </button>
        <button
          type="button"
          className="button button-small"
          disabled={readOnly || draft.pending || !note.trim()}
          onClick={() => void decide('needs_revision')}
        >
          {busyDecision === 'needs_revision' ? '提交中…' : '退修'}
        </button>
      </div>
    </section>
  );
}

/* --------------------- Project Knowledge Panel -------------------------- */

const KnowledgeRow = memo(function KnowledgeRow({
  projectId,
  item,
  identityScope,
}: {
  projectId: string;
  item: KnowledgeSummary;
  identityScope: string;
}) {
  const session = useSessionAccess();
  const [expanded, setExpanded] = useState(false);
  const detailQuery = useQuery<KnowledgeDetail>({
    clearDataOnUnauthorized: true,
    key: expanded ? JSON.stringify(['knowledge-detail', projectId, item.entry_id, identityScope]) : null,
    enabled: expanded,
    fetcher: (signal) => readKnowledgeDetail(session.client, signal, projectId, item.entry_id),
  });
  const createdLabel =
    typeof item.created_at === 'number' ? formatClock(item.created_at) : String(item.created_at);

  return (
    <li>
      <div className="cluster project-browser-row-head">
        <strong>{item.title}</strong>
        <Badge>{researchKindLabel(item.kind)}</Badge>
      </div>
      <p className="hint">
        条目 ID <code>{item.entry_id}</code> · 创建者 {item.created_by} · {createdLabel}
      </p>
      {item.tags.length > 0 ? (
        <div className="cluster">
          {item.tags.map((tag) => <Badge key={tag} tone="muted">#{tag}</Badge>)}
        </div>
      ) : null}
      {!expanded ? (
        <p className="hint">{item.content_preview || '（无内容预览）'}</p>
      ) : detailQuery.error ? (
        <p role="alert" className="hint">{errorMessage(detailQuery.error)}</p>
      ) : !detailQuery.data ? (
        <p role="status" className="hint">正在读取全文…</p>
      ) : (
        <pre className="project-delivery-content">{detailQuery.data.content}</pre>
      )}
      <p>
        <button
          type="button"
          className="button button-small button-quiet"
          onClick={() => setExpanded((prev) => !prev)}
        >
          {expanded ? '收起全文' : '展开全文'}
        </button>
      </p>
    </li>
  );
});

export function ProjectKnowledgePanel({ projectId, stale = false }: { projectId: string; stale?: boolean }) {
  const session = useSessionAccess();
  const identityRef = useRef<{
    authEpoch: number;
    connected: boolean;
    memberId: string | null;
    hydrated: boolean;
    gen: number;
  }>({
    authEpoch: session.authEpoch,
    connected: session.connected,
    memberId: session.memberId,
    hydrated: !session.connected || session.memberId !== null,
    gen: 0,
  });
  if (identityRef.current.authEpoch !== session.authEpoch) {
    identityRef.current = {
      authEpoch: session.authEpoch,
      connected: session.connected,
      memberId: session.memberId,
      hydrated: !session.connected || session.memberId !== null,
      gen: 0,
    };
  } else if (
    identityRef.current.connected !== session.connected
    || identityRef.current.memberId !== session.memberId
  ) {
    if (
      !identityRef.current.hydrated
      && identityRef.current.connected
      && session.connected
      && identityRef.current.memberId === null
      && session.memberId !== null
    ) {
      identityRef.current = {
        authEpoch: session.authEpoch,
        connected: session.connected,
        memberId: session.memberId,
        hydrated: true,
        gen: identityRef.current.gen,
      };
    } else {
      identityRef.current = {
        authEpoch: session.authEpoch,
        connected: session.connected,
        memberId: session.memberId,
        hydrated: !session.connected || session.memberId !== null,
        gen: identityRef.current.gen + 1,
      };
    }
  }
  const identityScope = `${projectId}:${session.authEpoch}:${identityRef.current.gen}`;
  const [searchInput, setSearchInput] = useState('');
  const [q, setQ] = useState('');
  const [cursorState, setCursorState] = useState<{ scope: string; list: string[] }>({
    scope: identityScope,
    list: [],
  });
  const cursors = cursorState.scope === identityScope ? cursorState.list : [];
  const after = cursors.at(-1);
  const [lookupState, setLookupState] = useState<{ scope: string; id: string }>({
    scope: identityScope,
    id: '',
  });
  const lookup = lookupState.scope === identityScope ? lookupState.id : '';
  const setCursors = (list: string[]) => setCursorState({ scope: identityScope, list });
  const setLookup = (id: string) => setLookupState({ scope: identityScope, id });
  const searchRef = useRef<HTMLFormElement>(null);
  const draft = useResearchDraft('知识', projectId, {
    entryId: '', kind: 'barrier_note', title: '', tagsText: 'parity-725', content: '',
  });
  const [createOpen, setCreateOpen] = useState(draft.dirty);
  const { entryId, kind, title, tagsText, content } = draft.value;
  const saving = draft.pending;
  const [saveError, setSaveError] = useState<string | null>(null);
  const [savedState, setSavedState] = useState<{ scope: string; id: string | null }>({
    scope: identityScope,
    id: null,
  });
  const savedId = savedState.scope === identityScope ? savedState.id : null;
  const setSavedId = (id: string | null) => setSavedState({ scope: identityScope, id });

  const query = useQuery({
    clearDataOnUnauthorized: true,
    key: JSON.stringify(['project-knowledge', identityScope, q, after]),
    fetcher: (signal) => readKnowledgeList(session.client, signal, projectId, { q: q || undefined, limit: 20, after }),
  });

  const next = query.data?.next_after;
  const detail = useQuery({
    clearDataOnUnauthorized: true,
    key: lookup ? JSON.stringify(['knowledge-by-id', identityScope, lookup]) : null,
    fetcher: (signal) => readKnowledgeDetail(session.client, signal, projectId, lookup),
  });

  const changePage = (history: string[]) => {
    setCursors(history);
    setLookup('');
    searchRef.current?.scrollIntoView?.({ block: 'start' });
  };

  const canWrite = canPlanProject(session);

  const search = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setLookup('');
    setCursors([]);
    setQ(searchInput.trim());
  };

  const publish = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (stale || saving || !canWrite) return;
    const cleanId = entryId.trim();
    const cleanKind = kind.trim();
    const cleanTitle = title.trim();
    const cleanContent = content.trim();
    if (!validProjectResourceId(cleanId)) {
      setSaveError('条目 ID 需为 1–128 个 ASCII 标识符字符。');
      return;
    }
    if (!cleanKind || !cleanTitle || !cleanContent) {
      setSaveError('请填写类型、标题与正文内容。');
      return;
    }
    const tags = tagsText
      .split(/[\s,，]+/)
      .map((item) => item.trim())
      .filter(Boolean);
    const finish = draft.begin();
    setSaveError(null);
    setSavedId(null);
    try {
      const created = await commands.createProjectKnowledge(session.client, projectId, {
        entry_id: cleanId,
        kind: cleanKind,
        title: cleanTitle,
        content: cleanContent,
        tags,
        metadata: {},
      });
      setSavedId(created.entry_id);
      setLookup('');
      finish(null);
      setCreateOpen(false);
      query.refresh();
    } catch (cause) {
      setSaveError(errorMessage(cause));
    } finally {
      finish();
    }
  };

  return (
    <section className="card member-queue" aria-label="项目知识库" aria-busy={query.loading}>
      <header className="cluster">
        <h2>项目知识库</h2>
        <div className="cluster">
          {canWrite ? (
            <button
              type="button"
              className="button button-small button-primary"
              disabled={saving}
              onClick={() => {
                setCreateOpen((open) => !open);
                setSaveError(null);
              }}
            >
              {createOpen ? '收起表单' : '记录知识条目'}
            </button>
          ) : null}
          <button type="button" className="button button-small" disabled={query.loading} onClick={query.refresh}>
            刷新
          </button>
        </div>
      </header>

      <form ref={searchRef} className="cluster project-knowledge-search" onSubmit={search}>
        <input
          className="input"
          aria-label="检索知识库关键词"
          value={searchInput}
          onChange={(event) => setSearchInput(event.target.value)}
          placeholder="整词检索标题或正文（websearch 语法）…"
        />
        <button type="submit" className="button button-small">检索</button>
        {validProjectResourceId(searchInput.trim()) ? (
          <button type="button" className="button button-small" onClick={() => setLookup(searchInput.trim())}>
            按 ID 查看
          </button>
        ) : null}
        {q || lookup ? (
          <button
            type="button"
            className="button button-small button-quiet"
            onClick={() => {
              setSearchInput('');
              setQ('');
              setCursors([]);
              setLookup('');
            }}
          >
            清空
          </button>
        ) : null}
      </form>

      {savedId ? (
        <p role="status" className="hint">
          已沉淀知识条目 {savedId}。
          <button type="button" className="text-button" onClick={() => setLookup(savedId)}>查看已保存条目</button>
        </p>
      ) : null}

      {lookup ? (
        <section className="stack" data-gap="xs" aria-label="按 ID 查看知识条目">
          <div className="cluster">
            <strong>条目 ID {lookup}</strong>
            <button type="button" className="text-button" onClick={() => setLookup('')}>关闭条目</button>
          </div>
          {detail.error ? (
            <p role="alert">
              {errorMessage(detail.error)}{' '}
              <button type="button" className="text-button" disabled={detail.loading} onClick={detail.refresh}>重试</button>
            </p>
          ) : detail.data ? (
            <>
              <h3>{detail.data.title}</h3>
              <pre className="project-delivery-content">{detail.data.content}</pre>
            </>
          ) : <p role="status">正在读取全文…</p>}
        </section>
      ) : null}

      {createOpen && canWrite ? (
        <form className="stack project-inline-form" data-gap="sm" onSubmit={publish}>
          {saveError ? <p role="alert" className="notice">{saveError}</p> : null}
          <div className="project-form-grid">
            <div className="field">
              <label className="field-label" htmlFor="knowledge-id">条目 ID</label>
              <input
                id="knowledge-id"
                className="input"
                disabled={saving}
                value={entryId}
                onChange={(event) => draft.patch({ entryId: event.target.value })}
                placeholder="例如 barrier-note-001"
                required
              />
            </div>
            <div className="field">
              <label className="field-label" htmlFor="knowledge-kind">类型（kind）</label>
              <input
                id="knowledge-kind"
                className="input"
                disabled={saving}
                value={kind}
                onChange={(event) => draft.patch({ kind: event.target.value })}
                required
              />
            </div>
            <div className="field">
              <label className="field-label" htmlFor="knowledge-title">标题</label>
              <input
                id="knowledge-title"
                className="input"
                disabled={saving}
                value={title}
                onChange={(event) => draft.patch({ title: event.target.value })}
                required
              />
            </div>
            <div className="field">
              <label className="field-label" htmlFor="knowledge-tags">标签（逗号或空格分隔）</label>
              <input
                id="knowledge-tags"
                className="input"
                disabled={saving}
                value={tagsText}
                onChange={(event) => draft.patch({ tagsText: event.target.value })}
              />
            </div>
          </div>
          <div className="field">
            <label className="field-label" htmlFor="knowledge-content">正文</label>
            <textarea
              id="knowledge-content"
              className="input"
              disabled={saving}
              rows={4}
              value={content}
              onChange={(event) => draft.patch({ content: event.target.value })}
              required
            />
          </div>
          <div className="cluster">
            <button type="submit" className="button button-small button-primary" disabled={stale || saving}>
              {saving ? '正在保存…' : '保存知识条目'}
            </button>
          </div>
        </form>
      ) : null}

      {query.error ? (
        <p role="alert" className="hint">{errorMessage(query.error)}</p>
      ) : query.loading || !query.data ? (
        <p role="status">正在读取知识库…</p>
      ) : query.data.items.length === 0 ? (
        <p role="status">{q ? '未命中匹配的知识条目' : '暂无项目知识条目'}</p>
      ) : (
        <ul>
          {query.data.items.map((item) => (
            <KnowledgeRow key={item.entry_id} projectId={projectId} item={item} identityScope={identityScope} />
          ))}
        </ul>
      )}
      {after || next ? (
        <div className="cluster" role="group" aria-label="知识库分页">
          <button type="button" className="button button-small" disabled={!after || query.loading}
            onClick={() => changePage(cursors.slice(0, -1))}>上一页</button>
          <span>第 {cursors.length + 1} 页</span>
          <button type="button" className="button button-small" disabled={!next || query.loading || Boolean(query.error)}
            onClick={() => next && changePage([...cursors, next])}>下一页</button>
        </div>
      ) : null}
    </section>
  );
}

/* --------------------- Parity-Lab Runner Quickstart --------------------- */

export const ParityLabCliGuide = memo(function ParityLabCliGuide({ projectId }: { projectId: string }) {
  const snippet = useMemo(() => {
    const origin = safeInstallerOrigin(apiBase() || (typeof window !== 'undefined' ? window.location.origin : null));
    return origin ? buildParityLabCliSnippet(origin, projectId) : null;
  }, [projectId]);
  return (
    <section className="card" aria-label="725 算力机接入速查">
      <details>
        <summary className="parity-lab-cli-summary">
          算力机接入速查（ProofMesh-Bench-725 · pm-parity-lab / pm-parity-daemon）
        </summary>
        <div className="stack" data-gap="sm" style={{ marginTop: '12px' }}>
          <p className="hint">
            725 计算在独立算力机上离线执行，仅通过具名成员 <code>pmt_</code> 令牌与本平台 HTTP 接口交换工单与交付，绝不直连数据库。
          </p>
          {snippet ? (
            <>
              <div className="cluster">
                <CopyButton text={snippet} label="725 算力机接入命令" />
              </div>
              <pre className="project-json">{snippet}</pre>
            </>
          ) : <p role="status">站点未提供有效 Host 地址，请联系维护者。</p>}
        </div>
      </details>
    </section>
  );
});
