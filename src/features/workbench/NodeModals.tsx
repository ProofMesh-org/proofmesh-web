/* Planner/Admin node-level action modals: guidance, routing, dispatch, replan, counterexample review. */

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ApiError, errorMessage } from '@/api/client';
import { commands, mcpToolResult } from '@/api/endpoints';
import type {
  CountCounterexample,
  DispatchPauseCategory,
  Json,
  ModelTier,
  NodeActionBodies,
  NodeRow,
  SetNodeDispatchResult,
} from '@/api/types';
import { Modal, useToast } from '@/components/ui';
import { MarkdownEditor } from '@/components/MarkdownPreview';
import { useSession } from '@/core/session';
import { DISPATCH_PAUSE_CATEGORIES, parseListInput } from './utils';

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
  node: NodeRow | null;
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
    setGuidance(node.planner_guidance ?? '');
    setBusy(false);
    setError('');
    // Initialize form only when opening or switching target node.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, nodeId]);

  const save = async (nextValue: string) => {
    if (!node || busy) return;
    if (utf8ByteLength(nextValue) > 4096) {
      setError('数学指引限 4096 个 UTF-8 字节');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await commands.nodeCommand(client, taskId, node.node_id, 'guidance', { guidance: nextValue });
      toast.show(nextValue.trim() ? `已保存 ${node.node_id} 的数学指引` : `已清除 ${node.node_id} 的数学指引`, {
        tone: 'success',
      });
      onSaved();
      onClose();
    } catch (caught) {
      setError(errorMessage(caught));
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
      setError(errorMessage(caught));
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
            节点难度（difficulty）
          </label>
          <select
            ref={firstRef}
            id="wb-routing-difficulty"
            className="select"
            value={difficulty}
            onChange={(event) => setDifficulty(event.target.value as 'hard' | 'normal' | 'chore')}
          >
            <option value="hard">攻坚 hard</option>
            <option value="normal">常规 normal</option>
            <option value="chore">常规 chore</option>
          </select>
        </div>

        <div className="field">
          <label className="field-label" htmlFor="wb-routing-min-tier">
            最低模型档位（min_tier）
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
            推荐模型档位（preferred_tier）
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
  const reasonRef = useRef<HTMLTextAreaElement>(null);
  const [paused, setPaused] = useState(true);
  const [category, setCategory] = useState<DispatchPauseCategory>('MANUAL');
  const [reason, setReason] = useState('');
  const [forceRelease, setForceRelease] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const nodeId = node?.node_id;
  useEffect(() => {
    if (!open || !node) return;
    const targetPaused = !node.dispatch_paused;
    setPaused(targetPaused);
    setCategory(node.pause_category || 'MANUAL');
    setReason(targetPaused ? node.pause_reason || '' : '');
    setForceRelease(false);
    setBusy(false);
    setError('');
    // Initialize form only when opening or switching target node.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, nodeId]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!node || busy) return;
    if (paused && !reason.trim()) {
      setError('暂停派发时必须填写暂停原因');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const args: Json = paused
        ? {
            task_id: taskId,
            node_ids: [node.node_id],
            paused: true,
            category,
            reason: reason.trim(),
            force_release: forceRelease,
          }
        : {
            task_id: taskId,
            node_ids: [node.node_id],
            paused: false,
          };
      const resp = await commands.callMcpTool(client, 'set_node_dispatch', args);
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
      setError(errorMessage(caught));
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
            disabled={busy}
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
                onChange={(event) => setForceRelease(event.target.checked)}
              />
              <span>同时强制释放当前租约（force_release）</span>
            </label>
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

type ReplanMode = 'statement' | 'proof' | 'decompose';

export function ReplanModal({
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
  const firstRef = useRef<HTMLTextAreaElement>(null);

  const [mode, setMode] = useState<ReplanMode>('statement');
  const [newStatement, setNewStatement] = useState('');
  const [proofBody, setProofBody] = useState('');
  const [childSpecsJson, setChildSpecsJson] = useState('');
  const [glueProof, setGlueProof] = useState('');
  const [keepChildrenRaw, setKeepChildrenRaw] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const nodeId = node?.node_id;
  useEffect(() => {
    if (!open || !node) return;
    setMode('statement');
    setNewStatement(node.statement ?? '');
    setProofBody('');
    setChildSpecsJson('[\n  { "node_id": "", "statement": "" }\n]');
    setGlueProof('');
    setKeepChildrenRaw('');
    setBusy(false);
    setError('');
    // Initialize form only when opening or switching target node.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, nodeId]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!node || busy) return;
    setError('');

    const payload: Record<string, unknown> = {};
    const trimmedStmt = newStatement.trim();

    if (mode === 'statement') {
      if (!trimmedStmt) {
        setError('请填写修订后的 Lean 命题（new_statement）');
        return;
      }
      payload.new_statement = trimmedStmt;
    } else if (mode === 'proof') {
      if (!proofBody.trim()) {
        setError('请填写叶子证明体（proof_body）');
        return;
      }
      payload.proof_body = proofBody;
      if (trimmedStmt && trimmedStmt !== node.statement.trim()) {
        payload.new_statement = trimmedStmt;
      }
    } else {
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
      const keep = parseListInput(keepChildrenRaw);
      if (keep.length) payload.keep_children = keep;
      if (trimmedStmt && trimmedStmt !== node.statement.trim()) {
        payload.new_statement = trimmedStmt;
      }
    }

    setBusy(true);
    try {
      try {
        await commands.nodeCommand(
          client,
          taskId,
          node.node_id,
          'replan',
          payload as unknown as NodeActionBodies['replan'],
        );
      } catch (replanError) {
        if (!(replanError instanceof ApiError) || ![404, 405].includes(replanError.status)) {
          throw replanError;
        }
        const reply = await commands.callMcpTool(client, 'replan_node', {
          action: 'execute',
          node_id: node.node_id,
          ...payload,
        });
        mcpToolResult(reply);
      }
      toast.show(`节点 ${node.node_id} 重规划已提交`, { tone: 'success' });
      onSaved();
      onClose();
    } catch (caught) {
      setError(errorMessage(caught));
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
      initialFocusRef={firstRef}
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
            id="wb-replan-mode"
            className="select"
            value={mode}
            onChange={(event) => setMode(event.target.value as ReplanMode)}
          >
            <option value="statement">修订节点命题（重置为 OPEN）</option>
            <option value="proof">直接提交叶子证明（标记 VERIFIED）</option>
            <option value="decompose">重新拆解子节点（child_specs + glue_proof）</option>
          </select>
        </div>

        <div className="field">
          <label className="field-label" htmlFor="wb-replan-statement">
            {mode === 'statement' ? '新命题（new_statement）*' : '新命题（可选，留空保持原命题）'}
          </label>
          <textarea
            ref={firstRef}
            id="wb-replan-statement"
            className="textarea wb-code-input"
            rows={4}
            value={newStatement}
            onChange={(event) => setNewStatement(event.target.value)}
          />
        </div>

        {mode === 'proof' ? (
          <div className="field">
            <label className="field-label" htmlFor="wb-replan-proof">
              叶子证明体（proof_body）*
            </label>
            <textarea
              id="wb-replan-proof"
              className="textarea wb-code-input"
              rows={5}
              placeholder="by omega"
              value={proofBody}
              onChange={(event) => setProofBody(event.target.value)}
            />
          </div>
        ) : null}

        {mode === 'decompose' ? (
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
          </>
        ) : null}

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

export function CounterexampleModal({
  open,
  taskId,
  node,
  evidence,
  onClose,
  onSaved,
}: {
  open: boolean;
  taskId: string;
  node: NodeRow | null;
  evidence: CountCounterexample | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { client } = useSession();
  const toast = useToast();
  const noteRef = useRef<HTMLTextAreaElement>(null);
  const [decision, setDecision] = useState<'confirm' | 'dismiss'>('dismiss');
  const [reviewNote, setReviewNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const canConfirm = node ? node.status !== 'VERIFIED' : false;

  const nodeId = node?.node_id;
  const failureId = evidence?.failure_id;
  useEffect(() => {
    if (!open || !evidence) return;
    setDecision(canConfirm ? 'confirm' : 'dismiss');
    setReviewNote('');
    setBusy(false);
    setError('');
    // Initialize form only when opening or switching target evidence.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, nodeId, failureId, canConfirm]);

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
      try {
        await commands.nodeCommand(client, taskId, node.node_id, 'review-count-counterexample', {
          failure_id: evidence.failure_id,
          decision,
          review_note: reviewNote.trim(),
        });
      } catch (reviewError) {
        if (!(reviewError instanceof ApiError) || ![404, 405].includes(reviewError.status)) {
          throw reviewError;
        }
        const reply = await commands.callMcpTool(client, 'review_count_counterexample', {
          node_id: node.node_id,
          failure_id: evidence.failure_id,
          decision,
          review_note: reviewNote.trim(),
        });
        mcpToolResult(reply);
      }
      toast.show(
        decision === 'confirm'
          ? `已确认反例 #${evidence.failure_id}，节点转为待重规划`
          : `已驳回反例 #${evidence.failure_id}`,
        { tone: 'success' },
      );
      onSaved();
      onClose();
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
