/* Planner/Admin node-level action modals: guidance, routing, dispatch, replan, counterexample review. */

import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { ApiError, errorMessage } from '@/api/client';
import { commands, mcpToolResult } from '@/api/endpoints';
import type {
  CountCounterexample,
  DispatchPauseCategory,
  Json,
  ModelTier,
  NodeDetail,
  NodeRow,
  SetNodeDispatchResult,
} from '@/api/types';
import { Modal, useToast } from '@/components/ui';
import { MarkdownEditor } from '@/components/MarkdownPreview';
import { useUnsavedDraftGuard } from '@/core/chunkRecovery';
import { useSession } from '@/core/session';
import {
  DISPATCH_PAUSE_CATEGORIES, FIRST_PROOF_RELEASE_WARNING, MISSING_LEASE_EPOCH,
  nodeChangeError, parseListInput, releaseEpoch,
} from './utils';

function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

/* ----------------------------- Guidance Modal ----------------------------- */

export function GuidanceModal({
  open,
  taskId,
  node,
  onClose,
  onSaved,
}: {
  open: boolean;
  taskId: string;
  node: NodeDetail | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { client } = useSession();
  const toast = useToast();
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const [guidance, setGuidance] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const nodeId = node?.node_id;
  useEffect(() => {
    if (!open || !node) return;
    setGuidance(node.planner_guidance);
    setBusy(false);
    setError('');
    // Initialize form only when opening or switching target node.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, nodeId]);

  useUnsavedDraftGuard(open && Boolean(node) && guidance !== (node?.planner_guidance ?? ''));

  const save = async (nextValue: string) => {
    if (!node || busy) return;
    if (utf8ByteLength(nextValue) > 4096) {
      setError('数学指引限 4096 个 UTF-8 字节');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await commands.nodeCommand(client, taskId, node.node_id, 'guidance', {
        guidance: nextValue,
        expected: { version: node.version, planner_guidance: node.planner_guidance },
      });
      toast.show(nextValue.trim() ? `已保存 ${node.node_id} 的数学指引` : `已清除 ${node.node_id} 的数学指引`, {
        tone: 'success',
      });
      onSaved();
      onClose();
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 409) {
        setError('指引或节点已更新，未覆盖原文。请复制当前修改，关闭后重新打开核对。');
        onSaved();
      } else {
        setError(errorMessage(caught));
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      key={nodeId}
      open={open && Boolean(node)}
      onClose={onClose}
      title={node ? `数学指引 · ${node.node_id}` : '数学指引'}
      initialFocusRef={textareaRef}
      footer={
        <>
          {node?.planner_guidance ? (
            <button
              type="button"
              className="button button-small button-danger"
              disabled={busy}
              onClick={() => void save('')}
            >
              清除指引
            </button>
          ) : null}
          <button type="button" className="button button-small button-quiet" onClick={onClose} disabled={busy}>
            取消
          </button>
          <button
            type="submit"
            form="wb-guidance-form"
            className="button button-small button-primary"
            disabled={busy}
          >
            {busy ? '保存中…' : '保存指引'}
          </button>
        </>
      }
    >
      <form
        id="wb-guidance-form"
        className="stack"
        onSubmit={(event: FormEvent) => {
          event.preventDefault();
          void save(guidance);
        }}
      >
        <div className="field">
          <label className="field-label" htmlFor="wb-guidance-input">
            权威数学指引（Planner Guidance）
          </label>
          <MarkdownEditor
            idPrefix="wb-guidance"
            ariaLabel="数学指引编辑"
            textareaId="wb-guidance-input"
            textareaRef={textareaRef}
            rows={6}
            placeholder="输入给 Prover 的关键引理、拆解策略或避坑提示（留空并保存可清除指引）…"
            value={guidance}
            onChange={setGuidance}
          />
          <span className="field-hint">
            限 4096 字节（当前 {utf8ByteLength(guidance)} 字节）。此指引会作为权威提示展示给认领该节点的 Prover。
          </span>
        </div>
        {error ? (
          <p className="field-error" role="alert">
            {error}
          </p>
        ) : null}
      </form>
    </Modal>
  );
}

/* ------------------------------ Routing Modal ----------------------------- */

export function RoutingModal({
  open,
  taskId,
  node,
  onClose,
  onSaved,
}: {
  open: boolean;
  taskId: string;
  node: NodeRow | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { client } = useSession();
  const toast = useToast();
  const firstRef = useRef<HTMLSelectElement>(null);
  const [difficulty, setDifficulty] = useState<'hard' | 'normal' | 'chore'>('normal');
  const [minTier, setMinTier] = useState<string>('');
  const [preferredTier, setPreferredTier] = useState<string>('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const nodeId = node?.node_id;
  useEffect(() => {
    if (!open || !node) return;
    setDifficulty(
      node.difficulty === 'hard' || node.difficulty === 'chore' || node.difficulty === 'normal'
        ? node.difficulty
        : 'normal',
    );
    setMinTier(node.min_tier ?? '');
    setPreferredTier(node.preferred_tier ?? '');
    setBusy(false);
    setError('');
    // Initialize form only when opening or switching target node.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, nodeId]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!node || busy) return;
    setBusy(true);
    setError('');
    try {
      await commands.nodeCommand(client, taskId, node.node_id, 'routing', {
        difficulty,
        min_tier: minTier as ModelTier | '',
        preferred_tier: preferredTier as ModelTier | '',
      });
      toast.show(`已更新 ${node.node_id} 的路由档位`, { tone: 'success' });
      onSaved();
      onClose();
    } catch (caught) {
      setError(nodeChangeError(errorMessage(caught)));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open && Boolean(node)}
      onClose={onClose}
      title={node ? `调整路由档位 · ${node.node_id}` : '调整路由档位'}
      size="sm"
      initialFocusRef={firstRef}
      footer={
        <>
          <button type="button" className="button button-small button-quiet" onClick={onClose} disabled={busy}>
            取消
          </button>
          <button
            type="submit"
            form="wb-routing-form"
            className="button button-small button-primary"
            disabled={busy}
          >
            {busy ? '保存中…' : '保存路由'}
          </button>
        </>
      }
    >
      <form id="wb-routing-form" className="stack" onSubmit={(event) => void submit(event)}>
        <div className="field">
          <label className="field-label" htmlFor="wb-routing-difficulty">
            节点难度
          </label>
          <select
            ref={firstRef}
            id="wb-routing-difficulty"
            className="select"
            value={difficulty}
            onChange={(event) => setDifficulty(event.target.value as 'hard' | 'normal' | 'chore')}
          >
            <option value="hard">困难攻坚</option>
            <option value="normal">常规证明</option>
            <option value="chore">机械展开</option>
          </select>
        </div>

        <div className="field">
          <label className="field-label" htmlFor="wb-routing-min-tier">
            最低模型档位
          </label>
          <select
            id="wb-routing-min-tier"
            className="select"
            value={minTier}
            onChange={(event) => setMinTier(event.target.value)}
          >
            <option value="">不限（清除）</option>
            <option value="S">≥ S 前沿</option>
            <option value="A">≥ A 强力</option>
            <option value="B">≥ B 标准</option>
            <option value="C">≥ C 基础</option>
          </select>
        </div>

        <div className="field">
          <label className="field-label" htmlFor="wb-routing-preferred-tier">
            推荐模型档位
          </label>
          <select
            id="wb-routing-preferred-tier"
            className="select"
            value={preferredTier}
            onChange={(event) => setPreferredTier(event.target.value)}
          >
            <option value="">不限（清除）</option>
            <option value="S">S 前沿</option>
            <option value="A">A 强力</option>
            <option value="B">B 标准</option>
            <option value="C">C 基础</option>
          </select>
        </div>

        {error ? (
          <p className="field-error" role="alert">
            {error}
          </p>
        ) : null}
      </form>
    </Modal>
  );
}

/* ----------------------------- Dispatch Modal ----------------------------- */

export function DispatchModal({
  open,
  node,
  onClose,
  onSaved,
}: {
  open: boolean;
  taskId?: string;
  node: NodeRow | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { client } = useSession();
  const toast = useToast();
  const reasonRef = useRef<HTMLTextAreaElement>(null);
  const [paused, setPaused] = useState(true);
  const [category, setCategory] = useState<DispatchPauseCategory>('MANUAL');
  const [reason, setReason] = useState('');
  const [forceRelease, setForceRelease] = useState(false);
  const [stale, setStale] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const nodeId = node?.node_id;
  const epoch = releaseEpoch(node);
  useEffect(() => {
    if (!open || !node) return;
    const targetPaused = !node.dispatch_paused;
    setPaused(targetPaused);
    setCategory(node.pause_category || 'MANUAL');
    setReason(targetPaused ? node.pause_reason || '' : '');
    setForceRelease(false);
    setStale(false);
    setBusy(false);
    setError('');
    // Initialize form only when opening or switching target node.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, nodeId]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!node || busy || stale || (paused && forceRelease && epoch === null)) return;
    if (paused && !reason.trim()) {
      setError('暂停派发时必须填写暂停原因');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const args: Json = {
        action: 'dispatch',
        node_ids: [node.node_id],
        paused,
        ...(paused
          ? {
              category,
              reason: reason.trim(),
              force_release: forceRelease,
              ...(forceRelease ? { expected_lease_epoch: epoch } : {}),
            }
          : {}),
      };
      const resp = await commands.callMcpTool(client, 'update_node', args);
      const parsed = mcpToolResult<SetNodeDispatchResult>(resp);
      const releasedNote =
        parsed && typeof parsed === 'object' && parsed.force_released
          ? `，并已释放租约`
          : '';
      toast.show(
        paused ? `已暂停 ${node.node_id} 派发${releasedNote}` : `已恢复 ${node.node_id} 派发`,
        { tone: 'success' },
      );
      onSaved();
      onClose();
    } catch (caught) {
      if (paused && forceRelease && (
        (caught instanceof ApiError && caught.status === 409) ||
        (caught instanceof Error && caught.message === 'stale_lease')
      )) {
        setError('租约已变更或过期，未执行暂停和释放。请关闭弹窗，核对最新租约后重新确认。');
        setStale(true);
        onSaved();
      } else {
        setError(errorMessage(caught));
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open && Boolean(node)}
      onClose={onClose}
      title={node ? `${paused ? '暂停派发' : '恢复派发'} · ${node.node_id}` : '节点派发控制'}
      size="sm"
      initialFocusRef={paused ? reasonRef : undefined}
      footer={
        <>
          <button type="button" className="button button-small button-quiet" onClick={onClose} disabled={busy}>
            取消
          </button>
          <button
            type="submit"
            form="wb-dispatch-form"
            className={`button button-small ${paused ? 'button-danger' : 'button-primary'}`}
            disabled={busy || stale}
          >
            {busy ? '提交中…' : paused ? '确认暂停' : '确认恢复'}
          </button>
        </>
      }
    >
      <form id="wb-dispatch-form" className="stack" onSubmit={(event) => void submit(event)}>
        <div className="field">
          <label className="field-label" htmlFor="wb-dispatch-mode">
            派发动作
          </label>
          <select
            id="wb-dispatch-mode"
            className="select"
            value={paused ? 'pause' : 'resume'}
            onChange={(event) => setPaused(event.target.value === 'pause')}
          >
            <option value="pause">暂停派发</option>
            <option value="resume">恢复派发</option>
          </select>
        </div>

        {paused ? (
          <>
            <div className="field">
              <label className="field-label" htmlFor="wb-dispatch-category">
                暂停类别（category）
              </label>
              <select
                id="wb-dispatch-category"
                className="select"
                value={category}
                onChange={(event) => setCategory(event.target.value)}
              >
                {DISPATCH_PAUSE_CATEGORIES.map((item) => (
                  <option key={item.value} value={item.value}>
                    {item.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="field">
              <label className="field-label" htmlFor="wb-dispatch-reason">
                暂停原因（reason）*
              </label>
              <textarea
                ref={reasonRef}
                id="wb-dispatch-reason"
                className="textarea"
                rows={3}
                placeholder="说明暂停派发的依据，如重复引理、算力超时或缺少前置模块…"
                required
                value={reason}
                onChange={(event) => setReason(event.target.value)}
              />
            </div>

            <label className="checkbox-row">
              <input
                type="checkbox"
                role="switch"
                className="switch"
                checked={forceRelease}
                disabled={epoch === null || stale}
                onChange={(event) => setForceRelease(event.target.checked)}
              />
              <span>同时强制释放当前租约{epoch !== null ? `（${node?.claimed_by}，第 ${epoch} 轮）` : ''}</span>
            </label>
            {forceRelease && <p className="hint">{FIRST_PROOF_RELEASE_WARNING}</p>}
            {node?.status === 'LEASED' && epoch === null ? <p className="hint">{MISSING_LEASE_EPOCH}</p> : null}
          </>
        ) : (
          <p className="hint">
            恢复后，节点 <code className="wb-mono">{node?.node_id}</code> 将重新进入调度派发队列。
          </p>
        )}

        {error ? (
          <p className="field-error" role="alert">
            {error}
          </p>
        ) : null}
      </form>
    </Modal>
  );
}

/* ------------------------------ Replan Modal ------------------------------ */

type ReplanMode = 'reopen' | 'decompose';

interface ReopenAttempt {
  nodeId: string;
  version?: number;
  operationId: string;
}

function createReopenOperationId(): string {
  const suffix =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  return `web-reopen-${suffix}`;
}

export function ReplanModal({
  open,
  node,
  onClose,
  onSaved,
}: {
  open: boolean;
  taskId?: string;
  node: NodeRow | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { client } = useSession();
  const toast = useToast();
  const modeRef = useRef<HTMLSelectElement>(null);

  const [mode, setMode] = useState<ReplanMode>('reopen');
  const [childSpecsJson, setChildSpecsJson] = useState('');
  const [glueProof, setGlueProof] = useState('');
  const [glueHelpers, setGlueHelpers] = useState('');
  const [keepChildrenRaw, setKeepChildrenRaw] = useState('');
  const [sharedChildIdsRaw, setSharedChildIdsRaw] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [reopenAttempt, setReopenAttempt] = useState<ReopenAttempt | null>(null);
  const reopenAttemptRef = useRef<ReopenAttempt | null>(null);

  const nodeId = node?.node_id;
  const nodeVersion = node?.version;
  const liveVersion =
    typeof nodeVersion === 'number' && Number.isInteger(nodeVersion) && nodeVersion > 0
      ? nodeVersion
      : undefined;

  useEffect(() => {
    if (!open || !node) {
      reopenAttemptRef.current = null;
      setReopenAttempt(null);
      return;
    }
    const nextAttempt: ReopenAttempt = {
      nodeId: node.node_id,
      version: liveVersion,
      operationId: createReopenOperationId(),
    };
    reopenAttemptRef.current = nextAttempt;
    setReopenAttempt(nextAttempt);
    setMode('reopen');
    setChildSpecsJson('[\n  { "node_id": "", "statement": "" }\n]');
    setGlueProof('');
    setGlueHelpers('');
    setKeepChildrenRaw('');
    setSharedChildIdsRaw('');
    setBusy(false);
    setError('');
    // Initialize form, pinned version, and idempotency key ONLY when explicitly opening
    // or switching target node. Background refreshes must not rotate operation_id/expected_version
    // or wipe in-progress decompose drafts.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, nodeId]);

  const pinnedVersion = reopenAttempt?.nodeId === nodeId ? reopenAttempt?.version : liveVersion;
  const versionChanged =
    Boolean(open && node && reopenAttempt?.nodeId === node.node_id) &&
    pinnedVersion !== undefined &&
    liveVersion !== undefined &&
    liveVersion !== pinnedVersion;

  useUnsavedDraftGuard(
    open &&
      Boolean(node) &&
      mode === 'decompose' &&
      Boolean(
        glueProof.trim() ||
          glueHelpers.trim() ||
          keepChildrenRaw.trim() ||
          sharedChildIdsRaw.trim() ||
          childSpecsJson.trim() !== '[\n  { "node_id": "", "statement": "" }\n]',
      ),
  );

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!node || busy) return;
    setError('');

    const payload: Json = {};

    if (mode === 'reopen') {
      // Bare reset only: keep the exact operation_id and expected_version pinned when
      // this modal opened. Never rotate them on background version refreshes so a retry
      // after a client timeout cannot trigger a second prune on a newer version.
      if (!reopenAttemptRef.current || reopenAttemptRef.current.nodeId !== node.node_id) {
        const fallbackAttempt: ReopenAttempt = {
          nodeId: node.node_id,
          version: liveVersion,
          operationId: createReopenOperationId(),
        };
        reopenAttemptRef.current = fallbackAttempt;
        setReopenAttempt(fallbackAttempt);
      }
      payload.operation_id = reopenAttemptRef.current.operationId;
      if (reopenAttemptRef.current.version !== undefined) {
        payload.expected_version = reopenAttemptRef.current.version;
      }
    } else if (mode === 'decompose') {
      let parsedSpecs: unknown;
      try {
        parsedSpecs = JSON.parse(childSpecsJson);
      } catch {
        setError('child_specs 须为合法 JSON 数组');
        return;
      }
      if (!Array.isArray(parsedSpecs)) {
        setError('child_specs 须为 JSON 数组');
        return;
      }
      if (!glueProof.trim()) {
        setError('重新拆解子节点时必须填写胶水证明（glue_proof）');
        return;
      }
      payload.child_specs = parsedSpecs;
      payload.glue_proof = glueProof;
      if (glueHelpers.trim()) payload.glue_helpers = glueHelpers;
      const keep = parseListInput(keepChildrenRaw);
      if (keep.length) payload.keep_children = keep;
      const shared = parseListInput(sharedChildIdsRaw);
      if (shared.length) payload.shared_child_ids = shared;
    }

    setBusy(true);
    try {
      const reply = await commands.callMcpTool(client, 'replan_node', {
        action: 'execute',
        node_id: node.node_id,
        ...payload,
      });
      mcpToolResult(reply);
      reopenAttemptRef.current = null;
      setReopenAttempt(null);
      toast.show(`节点 ${node.node_id} 重规划已提交`, { tone: 'success' });
      onSaved();
      onClose();
    } catch (caught) {
      setError(nodeChangeError(errorMessage(caught)));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open && Boolean(node)}
      onClose={onClose}
      title={node ? `重规划节点 · ${node.node_id}` : '重规划节点'}
      size="lg"
      initialFocusRef={modeRef}
      footer={
        <>
          <button type="button" className="button button-small button-quiet" onClick={onClose} disabled={busy}>
            取消
          </button>
          <button
            type="submit"
            form="wb-replan-form"
            className="button button-small button-primary"
            disabled={busy}
          >
            {busy ? '提交中…' : '执行重规划'}
          </button>
        </>
      }
    >
      <form id="wb-replan-form" className="stack" onSubmit={(event) => void submit(event)}>
        <div className="field">
          <label className="field-label" htmlFor="wb-replan-mode">
            重规划方式
          </label>
          <select
            ref={modeRef}
            id="wb-replan-mode"
            className="select"
            value={mode}
            onChange={(event) => setMode(event.target.value as ReplanMode)}
          >
            <option value="reopen">剪除旧子树并重置为 OPEN（reopen）</option>
            <option value="decompose">重新拆解子节点（child_specs + glue_proof）</option>
          </select>
        </div>

        {versionChanged ? (
          <p className="notice" role="alert">
            {mode === 'reopen'
              ? `节点版本已从打开弹窗时的 v${pinnedVersion} 变为 v${liveVersion}（可能已被其他操作更新，或上次超时请求已在服务端生效）。继续重试将沿用原 v${pinnedVersion} 与原幂等 ID，不会对新版本发起第二次剪枝；如需针对最新 v${liveVersion} 发起新操作，请关闭弹窗后重新打开。`
              : `节点版本已从打开弹窗时的 v${pinnedVersion} 变为 v${liveVersion}，已保留当前拆解草稿；提交前请确认是否需要核对最新节点状态。`}
          </p>
        ) : null}

        {mode === 'reopen' ? (
          <p className="hint">
            将剪除节点 <code className="wb-mono">{node?.node_id}</code> 的既有后代子树并将其重置为开放状态（OPEN），供后续重新认领或拆解。
            {pinnedVersion !== undefined ? (
              <>
                {' '}本次重开已锁定版本校验 <code className="wb-mono">v{pinnedVersion}</code> 与幂等请求 ID，网络超时后重试将复用同一请求，不会重复执行或覆盖更新后的状态。
              </>
            ) : (
              ' 本次重开将附带幂等请求 ID，网络超时后重试不会重复执行。'
            )}
            {' '}如需直接提交叶子证明，请使用认领 + 提交证明流程；如需修改子命题陈述，请重规划其父节点。
          </p>
        ) : (
          <>
            <div className="field">
              <label className="field-label" htmlFor="wb-replan-children">
                子节点规格 JSON（child_specs）*
              </label>
              <textarea
                id="wb-replan-children"
                className="textarea wb-code-input"
                rows={5}
                value={childSpecsJson}
                onChange={(event) => setChildSpecsJson(event.target.value)}
              />
            </div>
            <div className="field">
              <label className="field-label" htmlFor="wb-replan-glue">
                胶水证明（glue_proof）*
              </label>
              <textarea
                id="wb-replan-glue"
                className="textarea wb-code-input"
                rows={3}
                placeholder="exact ..."
                value={glueProof}
                onChange={(event) => setGlueProof(event.target.value)}
              />
            </div>
            <div className="field">
              <label className="field-label" htmlFor="wb-replan-helpers">
                辅助引理（glue_helpers，可选）
              </label>
              <textarea
                id="wb-replan-helpers"
                className="textarea wb-code-input"
                rows={3}
                placeholder="lemma aux_glue : ..."
                value={glueHelpers}
                onChange={(event) => setGlueHelpers(event.target.value)}
              />
            </div>
            <div className="field">
              <label className="field-label" htmlFor="wb-replan-keep">
                保留的旧子节点 ID（keep_children，可选）
              </label>
              <input
                id="wb-replan-keep"
                className="input wb-mono-input"
                placeholder="逗号分隔，例如 child-1, child-2"
                value={keepChildrenRaw}
                onChange={(event) => setKeepChildrenRaw(event.target.value)}
              />
            </div>
            <div className="field">
              <label className="field-label" htmlFor="wb-replan-shared">
                复用的共享子节点 ID（shared_child_ids，可选）
              </label>
              <input
                id="wb-replan-shared"
                className="input wb-mono-input"
                placeholder="逗号分隔，例如 shared-1, shared-2"
                value={sharedChildIdsRaw}
                onChange={(event) => setSharedChildIdsRaw(event.target.value)}
              />
            </div>
          </>
        )}

        {error ? (
          <p className="field-error" role="alert">
            {error}
          </p>
        ) : null}
      </form>
    </Modal>
  );
}

/* -------------------------- Counterexample Modal -------------------------- */

interface CounterexampleModalProps {
  open: boolean;
  taskId: string;
  node: NodeRow | null;
  evidence: CountCounterexample | null;
  onClose: () => void;
  onSaved: () => void;
}

export function CounterexampleModal(props: CounterexampleModalProps) {
  const { open, taskId, node, evidence } = props;
  if (!open || !node || !evidence) return null;
  const canConfirm = node.status !== 'VERIFIED' && node.status !== 'VERIFYING';
  // Start with the correct decision before the dialog receives focus. A
  // refreshed copy of the same evidence must keep the operator's edits.
  return (
    <CounterexampleForm
      key={JSON.stringify([taskId, node.node_id, evidence.failure_id, canConfirm])}
      {...props}
      canConfirm={canConfirm}
    />
  );
}

function CounterexampleForm({
  open, taskId, node, evidence, onClose, onSaved, canConfirm,
}: CounterexampleModalProps & { canConfirm: boolean }) {
  const { client } = useSession();
  const toast = useToast();
  const noteRef = useRef<HTMLTextAreaElement>(null);
  const [decision, setDecision] = useState<'confirm' | 'dismiss'>(canConfirm ? 'confirm' : 'dismiss');
  const [reviewNote, setReviewNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const mounted = useRef(true);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!node || !evidence || busy) return;
    if (!reviewNote.trim()) {
      setError('请填写复核说明（复算结果或驳回依据）');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await commands.nodeCommand(client, taskId, node.node_id, 'review-count-counterexample', {
        failure_id: evidence.failure_id,
        decision,
        review_note: reviewNote.trim(),
      });
      toast.show(
        decision === 'confirm'
          ? `已确认反例 #${evidence.failure_id}，节点转为待重规划`
          : `已驳回反例 #${evidence.failure_id}`,
        { tone: 'success' },
      );
      // Refresh even after Escape, but never close a newer review, including a reopen of the same evidence.
      onSaved();
      if (mounted.current) onClose();
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open && Boolean(node) && Boolean(evidence)}
      onClose={onClose}
      title={evidence ? `复核计数反例 #${evidence.failure_id}` : '复核计数反例'}
      initialFocusRef={noteRef}
      footer={
        <>
          <button type="button" className="button button-small button-quiet" onClick={onClose} disabled={busy}>
            取消
          </button>
          <button
            type="submit"
            form="wb-ce-form"
            className={`button button-small ${decision === 'confirm' ? 'button-danger' : 'button-primary'}`}
            disabled={busy}
          >
            {busy ? '提交中…' : decision === 'confirm' ? '确认反例并停派' : '驳回反例'}
          </button>
        </>
      }
    >
      {evidence ? (
        <form id="wb-ce-form" className="stack" onSubmit={(event) => void submit(event)}>
          <div className="wb-ce-summary">
            <p>
              <strong>反例实例：</strong>
              <code className="wb-mono">{evidence.instance}</code>
            </p>
            <p className="hint">
              左界 {evidence.lhs_lower_bound} &gt; 右界 {evidence.rhs_upper_bound} · 复现：
              <code className="wb-mono">{evidence.reproduction}</code>
            </p>
          </div>

          <div className="field">
            <label className="field-label" htmlFor="wb-ce-decision">
              裁决结论
            </label>
            <select
              id="wb-ce-decision"
              className="select"
              value={decision}
              onChange={(event) => setDecision(event.target.value as 'confirm' | 'dismiss')}
            >
              {canConfirm ? <option value="confirm">确认反例（节点转为 NEEDS_REPLAN）</option> : null}
              <option value="dismiss">驳回反例（继续当前命题）</option>
            </select>
          </div>

          <div className="field">
            <label className="field-label" htmlFor="wb-ce-note">
              复核说明（review_note）*
            </label>
            <textarea
              ref={noteRef}
              id="wb-ce-note"
              className="textarea"
              rows={3}
              required
              placeholder={decision === 'confirm' ? '记录复算验证过程…' : '说明该反例为何不成立…'}
              value={reviewNote}
              onChange={(event) => setReviewNote(event.target.value)}
            />
          </div>

          {error ? (
            <p className="field-error" role="alert">
              {error}
            </p>
          ) : null}
        </form>
      ) : null}
    </Modal>
  );
}
