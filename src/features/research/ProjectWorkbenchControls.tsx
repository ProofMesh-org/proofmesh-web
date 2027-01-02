/* Authenticated v4 project workbench controls:
 *  - Bench bind / pause / resume (project owner + planner/admin)
 *  - Create work item (project planner/admin)
 *  - Claim work & submit delivery (bound project member)
 *  - Non-author delivery review (project planner/admin, self-review blocked)
 *  - Project knowledge search & publish (/knowledge)
 *  - LAMPAS local runner quickstart snippet
 *
 * Write panels are only rendered for bound non-verifier members; anonymous and
 * unbound visitors stay strictly read-only. */

import { memo, useMemo, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { errorMessage } from '@/api/client';
import { commands } from '@/api/endpoints';
import type { ProjectDeliveryReviewDecision, SubmitProjectDeliveryResult } from '@/api/types';
import { Badge, CopyButton } from '@/components/ui';
import { apiBase } from '@/api/config';
import { safeInstallerOrigin } from '@/core/base';
import { formatClock } from '@/core/format';
import { useQuery } from '@/core/hooks';
import { isVerifierOnlyRoles } from '@/core/roles';
import { useSessionAccess, type SessionAccess } from '@/core/session';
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
  PARITY_LAB_AUTO_SPEC,
  PARITY_LAB_BENCH_ID,
  PARITY_LAB_DEFAULT_WORK,
  PARITY_LAB_MANIFEST,
  PARITY_LAB_MANIFEST_VERSION,
} from './parityLab';
import { evidenceLabel, researchKindLabel, verificationLabel } from './verification';

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const SHA256_RE = /^[0-9a-f]{64}$/;
const MAX_CONTENT_BYTES = 65_536;
const UTF8_ENCODER = new TextEncoder();
const DEFAULT_SPEC = JSON.stringify({ max_n: 1006, split: 'explore', timeout_secs: 10 }, null, 2);

// Host scopes request_id to (project_id, work_id, author_id). Keep existing
// retry IDs when valid. The compact form is stable across reloads and claims.
function deliveryRequestId(work: WorkDetail, author: string) {
  const lease = `v${work.work_version}-e${work.lease_epoch}`;
  const legacy = `${work.work_id}-${lease}-${author}`;
  return ID_RE.test(legacy) ? legacy : `web-${lease}`;
}

export function isBoundMember(
  session: Pick<SessionAccess, 'connected' | 'memberId'> & {
    verifierOnly?: boolean;
    roles?: readonly string[];
  },
): boolean {
  const verifierOnly =
    typeof session.verifierOnly === 'boolean'
      ? session.verifierOnly
      : Array.isArray(session.roles) && isVerifierOnlyRoles(session.roles);
  return session.connected && session.memberId !== null && !verifierOnly;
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
  const session = useSessionAccess();
  const [busyBench, setBusyBench] = useState<string | null>(null);
  const [benchNotice, setBenchNotice] = useState<string | null>(null);
  const [benchError, setBenchError] = useState<string | null>(null);

  const enabledBenches = useMemo(
    () => project.benches.filter((bench) => bench.enabled),
    [project.benches],
  );
  const hasParityBench = project.benches.some((bench) => bench.bench_id === PARITY_LAB_BENCH_ID);
  const isOwner = session.memberId !== null && session.memberId === project.owner_id;
  const canManageBenches = isBoundMember(session) && session.isPlanner && isOwner;
  const canCreateWork = isBoundMember(session) && session.isPlanner;

  const [createOpen, setCreateOpen] = useState(false);
  const [selectedBenchId, setSelectedBenchId] = useState('');
  const [workId, setWorkId] = useState('');
  const [kind, setKind] = useState('hypothesis_probe');
  const [title, setTitle] = useState('');
  const [specText, setSpecText] = useState(DEFAULT_SPEC);
  const [creating, setCreating] = useState(false);
  const [workNotice, setWorkNotice] = useState<string | null>(null);
  const [workError, setWorkError] = useState<string | null>(null);

  if (!canManageBenches && !canCreateWork) return null;

  // Pin the editor to the chosen bench, even if another one is bound or
  // sorting changes. Never silently redirect a draft when its bench pauses.
  const activeBench = enabledBenches.find((bench) => bench.bench_id === selectedBenchId);
  const hasBaseline = enabledBenches.some((bench) =>
    bench.bench_id === PARITY_LAB_BENCH_ID && bench.manifest_version === PARITY_LAB_MANIFEST_VERSION,
  );
  const kindOptions = activeBench ? manifestWorkKinds(activeBench) : [kind];
  const effectiveKind = kindOptions.includes(kind) ? kind : kindOptions[0];

  const toggleBench = async (bench: ProjectBench) => {
    if (busyBench) return;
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

  const bindLampas = async () => {
    if (busyBench) return;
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
    setSelectedBenchId(PARITY_LAB_BENCH_ID);
    setWorkId(`probe-${Date.now().toString(36)}`);
    setKind(PARITY_LAB_DEFAULT_WORK.kind);
    setTitle(PARITY_LAB_DEFAULT_WORK.title);
    const spec = mode === 'manual' ? PARITY_LAB_DEFAULT_WORK.spec : PARITY_LAB_AUTO_SPEC;
    setSpecText(JSON.stringify(spec, null, 2));
    setWorkError(null);
  };

  const submitWork = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (stale || creating || busyBench || !activeBench) return;
    const cleanId = workId.trim();
    const cleanTitle = title.trim();
    if (!ID_RE.test(cleanId)) {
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
    setCreating(true);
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
      setWorkId('');
      setTitle('');
      setSelectedBenchId('');
      setKind('hypothesis_probe');
      setSpecText(DEFAULT_SPEC);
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
      setCreating(false);
    }
  };

  return (
    <section className="card stack" data-gap="sm" aria-label="研究台操作区">
      <div className="cluster project-browser-row-head">
        <h2>规划者操作</h2>
        <div className="cluster">
          {canManageBenches && !hasParityBench ? (
            <button
              type="button"
              className="button button-small button-primary"
              disabled={stale || busyBench !== null || creating}
              onClick={() => void bindLampas()}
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
                if (!selectedBenchId && enabledBenches.length) setSelectedBenchId(enabledBenches[0].bench_id);
                setCreateOpen((open) => !open);
                setWorkError(null);
              }}
            >
              {createOpen ? '收起发布表单' : '发布实验工单'}
            </button>
          ) : null}
        </div>
      </div>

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
                  填入 LAMPAS 基线探针模板（人工复核）
                </button>
                <button type="button" className="button button-small button-quiet" disabled={creating} onClick={() => fillStarterTemplate('automatic')}>
                  填入 LAMPAS 自动复算模板
                </button>
              </div>
            ) : null}
          </div>
          {workError ? <p role="alert" className="notice">{workError}</p> : null}
          <div className="project-form-grid">
            <div className="field">
              <label className="field-label" htmlFor="work-create-bench">目标研究台</label>
              <select
                id="work-create-bench"
                disabled={creating}
                className="input"
                value={activeBench?.bench_id ?? ''}
                onChange={(event) => setSelectedBenchId(event.target.value)}
              >
                {!activeBench && <option value="" disabled>原研究台不可用，请恢复或另选研究台</option>}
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
                onChange={(event) => setKind(event.target.value)}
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
                onChange={(event) => setWorkId(event.target.value)}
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
                onChange={(event) => setTitle(event.target.value)}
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
              onChange={(event) => setSpecText(event.target.value)}
              required
            />
          </div>
          <div className="cluster">
            <button type="submit" className="button button-small button-primary" disabled={stale || creating || busyBench !== null || !activeBench}>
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
  );
}

/* ---------------- Work Detail: Claim + Submit Delivery ------------------ */

export function WorkActionControls({
  work,
  onUpdated,
}: {
  work: WorkDetail;
  onUpdated: () => void;
}) {
  const session = useSessionAccess();
  const [claiming, setClaiming] = useState(false);
  const [claimError, setClaimError] = useState<string | null>(null);
  const [claimNotice, setClaimNotice] = useState<string | null>(null);

  const deliveryKinds = useMemo(
    () => manifestDeliveryKinds(work.manifest, work.bench_id),
    [work.manifest, work.bench_id],
  );
  const defaultRequestId = deliveryRequestId(work, session.memberId ?? 'member');
  const [kind, setKind] = useState(deliveryKinds[0]);
  const [customRequest, setCustomRequest] = useState<{ lease: string; value: string } | null>(null);
  const requestId = customRequest?.lease === defaultRequestId ? customRequest.value : defaultRequestId;
  const [configSha, setConfigSha] = useState('');
  const [inputFingerprint, setInputFingerprint] = useState('');
  const [evidenceLevel, setEvidenceLevel] = useState('numerical');
  const [content, setContent] = useState('');
  const autoFilledConfigRef = useRef(false);
  const autoFilledFingerprintRef = useRef(false);
  const autoFilledEvidenceRef = useRef(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<SubmitProjectDeliveryResult | null>(null);

  if (!isBoundMember(session)) return null;

  const canClaim = work.status === 'OPEN' && work.enabled;
  const isLeaseHolder = work.status === 'LEASED' && work.holder_id !== null && work.holder_id === session.memberId;

  if (!canClaim && !isLeaseHolder && !claimNotice && !receipt) return null;

  const claim = async () => {
    if (claiming) return;
    setClaiming(true);
    setClaimError(null);
    setClaimNotice(null);
    try {
      const res = await commands.claimProjectWork(session.client, work.project_id, work.work_id, {
        work_version: work.work_version,
        expected_epoch: work.lease_epoch,
      });
      setCustomRequest(null);
      setClaimNotice(`已认领工单（持有者 ${res.holder_id} · 租约轮次 ${res.lease_epoch}）。`);
      onUpdated();
    } catch (cause) {
      setClaimError(errorMessage(cause));
    } finally {
      setClaiming(false);
    }
  };

  const handleContentChange = (next: string) => {
    setContent(next);
    let extracted = false;
    const trimmed = next.trimStart();
    if (trimmed.startsWith('{')) {
      try {
        const parsed = JSON.parse(trimmed) as Record<string, unknown>;
        if (parsed && typeof parsed === 'object' && typeof parsed.config_sha256 === 'string' && SHA256_RE.test(parsed.config_sha256)) {
          setConfigSha(parsed.config_sha256);
          setInputFingerprint(`sha256:${parsed.config_sha256}`);
          extracted = true;
          autoFilledConfigRef.current = true;
          autoFilledFingerprintRef.current = true;
          if (typeof parsed.proof_status === 'string' && parsed.proof_status.trim()) {
            setEvidenceLevel(parsed.proof_status.trim());
            autoFilledEvidenceRef.current = true;
          } else if (autoFilledEvidenceRef.current) {
            setEvidenceLevel('numerical');
            autoFilledEvidenceRef.current = false;
          }
        }
      } catch {
        /* Allow arbitrary UTF-8 report text or partial JSON while typing. */
      }
    }
    if (!extracted) {
      if (autoFilledConfigRef.current) {
        setConfigSha('');
        autoFilledConfigRef.current = false;
      }
      if (autoFilledFingerprintRef.current) {
        setInputFingerprint('');
        autoFilledFingerprintRef.current = false;
      }
      if (autoFilledEvidenceRef.current) {
        setEvidenceLevel('numerical');
        autoFilledEvidenceRef.current = false;
      }
    }
  };

  const submitDelivery = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting) return;
    const cleanReq = requestId.trim();
    const cleanCfg = configSha.trim().toLowerCase();
    const cleanFp = (inputFingerprint.trim() || (cleanCfg ? `sha256:${cleanCfg}` : '')).trim();
    const normalizedContent = content.replace(/\r\n/g, '\n');
    const finalContent = normalizedContent.endsWith('\n') ? normalizedContent : `${normalizedContent}\n`;
    if (!ID_RE.test(cleanReq)) {
      setSubmitError('request_id 需为 1–128 个 ASCII 标识符字符。');
      return;
    }
    if (!SHA256_RE.test(cleanCfg)) {
      setSubmitError('config_sha256 必须是 64 位小写十六进制 SHA-256 摘要。');
      return;
    }
    if (!cleanFp) {
      setSubmitError('请填写 input_fingerprint（例如 sha256:<config_sha256>）。');
      return;
    }
    if (!normalizedContent.trim()) {
      setSubmitError('请粘贴 LAMPAS 报告正文或 11 键 JSON 摘要。');
      return;
    }
    if (UTF8_ENCODER.encode(finalContent).length > MAX_CONTENT_BYTES) {
      setSubmitError('交付正文超过 64 KiB 上限，请提交规范 11 键摘要。');
      return;
    }
    setSubmitting(true);
    setSubmitError(null);
    try {
      const res = await commands.submitProjectDelivery(session.client, work.project_id, work.work_id, {
        work_version: work.work_version,
        lease_epoch: work.lease_epoch,
        request_id: cleanReq,
        kind: deliveryKinds.includes(kind) ? kind : deliveryKinds[0],
        input_fingerprint: cleanFp,
        config_sha256: cleanCfg,
        evidence_level: evidenceLevel.trim() || 'numerical',
        content: finalContent,
      });
      setReceipt(res);
      onUpdated();
    } catch (cause) {
      setSubmitError(errorMessage(cause));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <section className="stack project-detail-section" data-gap="sm" aria-label="成员工单操作">
      <h3>成员操作</h3>
      {claimError ? <p role="alert" className="notice">{claimError}</p> : null}
      {claimNotice ? <p role="status" className="hint">{claimNotice}</p> : null}
      {receipt ? (
        <div role="status" className="stack" data-gap="xs">
          <p>
            已提交交付{' '}
            <Link to={`/projects/${encodeURIComponent(work.project_id)}/deliveries/${encodeURIComponent(receipt.delivery_id)}`}>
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
            disabled={claiming}
            onClick={() => void claim()}
          >
            {claiming ? '正在认领…' : '认领工单'}
          </button>
          <span className="hint">
            按版本 {work.work_version} / 轮次 {work.lease_epoch} 申请租约；默认租期由 Host 控制。
          </span>
        </div>
      ) : null}

      {isLeaseHolder ? (
        <form className="stack project-inline-form" data-gap="sm" onSubmit={submitDelivery}>
          <h4>提交探针交付</h4>
          {submitError ? <p role="alert" className="notice">{submitError}</p> : null}
          <div className="field">
            <label className="field-label" htmlFor="delivery-content">
              报告正文（粘贴 pm-parity-lab 11 键 JSON 摘要时会自动提取配置摘要、输入指纹和证据等级；正文修改后请复核这些值）
            </label>
            <textarea
              id="delivery-content"
              className="input project-textarea-mono"
              rows={7}
              value={content}
              onChange={(event) => handleContentChange(event.target.value)}
              placeholder='{"candidate_id": "...", "config_sha256": "...", "proof_status": "numerical", ...}'
              required
            />
          </div>
          <div className="project-form-grid">
            <div className="field">
              <label className="field-label" htmlFor="delivery-kind">交付类型（kind）</label>
              <select
                id="delivery-kind"
                className="input"
                value={deliveryKinds.includes(kind) ? kind : deliveryKinds[0]}
                onChange={(event) => setKind(event.target.value)}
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
                className="input"
                value={evidenceLevel}
                onChange={(event) => {
                  autoFilledEvidenceRef.current = false;
                  setEvidenceLevel(event.target.value);
                }}
                required
              />
            </div>
            <div className="field">
              <label className="field-label" htmlFor="delivery-req-id">幂等请求 ID（超时重试请勿更换）</label>
              <input
                id="delivery-req-id"
                className="input"
                value={requestId}
                onChange={(event) => setCustomRequest({ lease: defaultRequestId, value: event.target.value })}
                required
              />
            </div>
            <div className="field">
              <label className="field-label" htmlFor="delivery-config-sha">config_sha256（64 位小写十六进制）</label>
              <input
                id="delivery-config-sha"
                className="input"
                value={configSha}
                onChange={(event) => {
                  autoFilledConfigRef.current = false;
                  setConfigSha(event.target.value);
                }}
                required
              />
            </div>
          </div>
          <div className="field">
            <label className="field-label" htmlFor="delivery-fingerprint">输入指纹（input_fingerprint）</label>
            <input
              id="delivery-fingerprint"
              className="input"
              value={inputFingerprint}
              onChange={(event) => {
                autoFilledFingerprintRef.current = false;
                setInputFingerprint(event.target.value);
              }}
              placeholder="sha256:<config_sha256>"
              required
            />
          </div>
          <div className="cluster">
            <button type="submit" className="button button-small button-primary" disabled={submitting}>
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
}: {
  delivery: DeliveryDetail;
  onReviewed: () => void;
}) {
  const session = useSessionAccess();
  const [note, setNote] = useState('');
  const [acceptanceConfirmed, setAcceptanceConfirmed] = useState(false);
  const [busyDecision, setBusyDecision] = useState<ProjectDeliveryReviewDecision | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const approvalNote = note.trim() || '已核对报告摘要与参数，允许下游引用。';

  if (!isBoundMember(session) || delivery.review_status !== 'pending') return null;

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

  if (!session.isPlanner) return null;

  const decide = async (decision: ProjectDeliveryReviewDecision) => {
    if (busyDecision) return;
    if (decision === 'accepted' && !acceptanceConfirmed) {
      setError('请先确认已查看报告原文，并确认下面显示的通过声明。');
      return;
    }
    if (decision === 'needs_revision' && !note.trim()) {
      setError('退修时请填写具体原因。');
      return;
    }
    setBusyDecision(decision);
    setError(null);
    setNotice(null);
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
      setNotice(`复核已记录：${result.review_status}（复核者 ${result.reviewer_id}）。`);
      onReviewed();
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusyDecision(null);
    }
  };

  return (
    <section className="stack project-detail-section" data-gap="sm" aria-label="交付复核操作">
      <h3>规划者复核</h3>
      <p className="hint">
        人工接受只代表认可该实验记录并允许同项目下游工作引用；不会将「{evidenceLabel(delivery.evidence_level)}」/「
        {verificationLabel(delivery.verification_status)}」自动升级为已证明。
      </p>
      {error ? <p role="alert" className="notice">{error}</p> : null}
      {notice ? <p role="status" className="hint">{notice}</p> : null}
      <div className="field">
        <label className="field-label" htmlFor="delivery-review-note">复核说明</label>
        <textarea
          id="delivery-review-note"
          className="input"
          rows={3}
          value={note}
          onChange={(event) => {
            setNote(event.target.value);
            setAcceptanceConfirmed(false);
          }}
          placeholder="通过时可补充核对结论；退修时必须填写具体原因。"
        />
      </div>
      <label className="field">
        <span className="cluster">
          <input
            type="checkbox"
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
          disabled={busyDecision !== null || !acceptanceConfirmed}
          onClick={() => void decide('accepted')}
        >
          {busyDecision === 'accepted' ? '提交中…' : '通过'}
        </button>
        <button
          type="button"
          className="button button-small"
          disabled={busyDecision !== null || !note.trim()}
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
  const [createOpen, setCreateOpen] = useState(false);
  const [entryId, setEntryId] = useState('');
  const [kind, setKind] = useState('barrier_note');
  const [title, setTitle] = useState('');
  const [tagsText, setTagsText] = useState('parity-725');
  const [content, setContent] = useState('');
  const [saving, setSaving] = useState(false);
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

  const canWrite = isBoundMember(session) && session.isPlanner;

  const search = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setLookup('');
    setCursors([]);
    setQ(searchInput.trim());
  };

  const publish = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (stale || saving) return;
    const cleanId = entryId.trim();
    const cleanKind = kind.trim();
    const cleanTitle = title.trim();
    const cleanContent = content.trim();
    if (!ID_RE.test(cleanId)) {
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
    setSaving(true);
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
      setEntryId('');
      setTitle('');
      setContent('');
      setCreateOpen(false);
      query.refresh();
    } catch (cause) {
      setSaveError(errorMessage(cause));
    } finally {
      setSaving(false);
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
        {ID_RE.test(searchInput.trim()) ? (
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
                onChange={(event) => setEntryId(event.target.value)}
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
                onChange={(event) => setKind(event.target.value)}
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
                onChange={(event) => setTitle(event.target.value)}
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
                onChange={(event) => setTagsText(event.target.value)}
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
              onChange={(event) => setContent(event.target.value)}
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
    <section className="card" aria-label="LAMPAS 算力机接入速查">
      <details>
        <summary className="parity-lab-cli-summary">
          算力机接入速查（ProofMesh-Bench-LAMPAS · pm-parity-lab / pm-parity-daemon）
        </summary>
        <div className="stack" data-gap="sm" style={{ marginTop: '12px' }}>
          <p className="hint">
            LAMPAS 计算在独立算力机上离线执行，仅通过具名成员 <code>pmt_</code> 令牌与本平台 HTTP 接口交换工单与交付，绝不直连数据库。
          </p>
          {snippet ? (
            <>
              <div className="cluster">
                <CopyButton text={snippet} label="LAMPAS 算力机接入命令" />
              </div>
              <pre className="project-json">{snippet}</pre>
            </>
          ) : <p role="status">站点未提供有效 Host 地址，请联系维护者。</p>}
        </div>
      </details>
    </section>
  );
});
