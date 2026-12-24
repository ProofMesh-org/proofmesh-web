/* Sub-tab 7: Draft Lean proof verification via MCP `verify_draft`. */

import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { ApiError, errorMessage } from '@/api/client';
import { commands, mcpToolResult } from '@/api/endpoints';
import type { Json, NodeRow, TaskDetail } from '@/api/types';
import { Badge, LeanCode, useToast } from '@/components/ui';
import { formatMillis } from '@/core/format';
import { useSession } from '@/core/session';
import { isVerifierOnlyRoles, parseListInput } from './utils';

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

interface DraftResponse extends DraftVerifyResult {
  job_id?: string;
  pending?: boolean;
  result?: DraftVerifyResult | null;
}

export interface DraftVerifyTabProps {
  task: TaskDetail;
  initialNodeId?: string | null;
  onVerified?: () => void;
}

function leaseProblem(node: NodeRow, memberId: string | null) {
  if (node.status !== 'LEASED') return '请先通过客户端认领节点，再刷新工作台。';
  if (!(node.draft_lease_matches ?? (memberId && node.claimed_by === memberId))) {
    return '租约属于其他成员或代理，请使用认领节点的身份验证草稿。';
  }
  if (!node.lease_expires_at || node.lease_expires_at * 1000 <= Date.now()) {
    return '租约已到期或期限未知，请刷新工作台确认。';
  }
  return '';
}

export function DraftVerifyTab({ task, initialNodeId, onVerified }: DraftVerifyTabProps) {
  const { client, connected, roles, rolesReady, memberId } = useSession();
  const toast = useToast();
  const nodes = task.nodes ?? [];
  const canVerify = connected && rolesReady && !isVerifierOnlyRoles(roles);

  const defaultNodeId = useMemo(() => {
    if (initialNodeId && nodes.some((node) => node.node_id === initialNodeId)) return initialNodeId;
    return (
      nodes.find((node) => !leaseProblem(node, memberId))?.node_id ??
      nodes[0]?.node_id ??
      ''
    );
  }, [initialNodeId, nodes, memberId]);

  const [chosenNodeId, setChosenNodeId] = useState(defaultNodeId);
  const nodeId = nodes.some((node) => node.node_id === chosenNodeId) ? chosenNodeId : defaultNodeId;
  const [proofBody, setProofBody] = useState('');
  const [helpers, setHelpers] = useState('');
  const [importsRaw, setImportsRaw] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [parsedResult, setParsedResult] = useState<DraftVerifyResult | string | null>(null);
  const [pendingJob, setPendingJob] = useState<string | null>(null);

  const selectedNode = useMemo(
    () => nodes.find((node) => node.node_id === nodeId) ?? null,
    [nodes, nodeId],
  );

  // Re-render when this lease expires, without polling or changing the draft target.
  const [, setExpiredAt] = useState(0);
  const expiry = selectedNode?.lease_expires_at;
  useEffect(() => {
    if (!expiry) return;
    const delay = expiry * 1000 - Date.now();
    if (delay <= 0 || delay > 2147483647) return;
    const timer = window.setTimeout(() => setExpiredAt(expiry), delay);
    return () => window.clearTimeout(timer);
  }, [expiry]);
  const unavailable = selectedNode ? leaseProblem(selectedNode, memberId) : '请选择目标证明节点';

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!canVerify || busy || pendingJob) return;
    if (!selectedNode || leaseProblem(selectedNode, memberId)) {
      setError(selectedNode ? leaseProblem(selectedNode, memberId) : '请选择目标证明节点');
      return;
    }
    if (!proofBody.trim()) {
      setError('请输入待验证的 Lean 草稿代码');
      return;
    }

    const args: Json = {
      task_id: task.task_id,
      node_id: nodeId,
      proof_body: proofBody,
    };
    const imports = parseListInput(importsRaw);
    if (imports.length) args.imports = imports;
    if (helpers.trim()) args.helpers = helpers;

    await requestVerification('verify_draft', args);
  };

  const requestVerification = async (tool: 'verify_draft' | 'get_verification_job', args: Json) => {
    setBusy(true);
    setError('');
    setParsedResult(null);
    try {
      const response = await commands.callMcpTool(client, tool, args);
      const payload = mcpToolResult<DraftResponse>(response);
      // Native Host returns a job envelope. Older hosts may return a direct result.
      if (payload && typeof payload === 'object' && (payload.pending || payload.status === 'pending')) {
        if (!payload.job_id) throw new Error('验证作业缺少作业 ID');
        setPendingJob(payload.job_id);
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
      setPendingJob(null);
      const verdict = draftVerdict(result);
      setParsedResult(typeof result === 'string' && verdict.detail ? { error: result } : result);
      toast.show(`草稿验证 · ${verdict.label}`, { tone: verdict.tone });
      onVerified?.();
    } catch (caught) {
      const msg = errorMessage(caught);
      // A gateway may fail before the Host can return an MCP envelope. Preserve
      // specific Host errors (e.g. maintenance or authorization) as such.
      const gatewayUnavailable = caught instanceof ApiError && [502, 503, 504].includes(caught.status)
        && /^(?:HTTP 50[234]|Bad Gateway|Service Unavailable|Gateway Timeout)$/i.test(msg);
      if (gatewayUnavailable || externalServiceUnavailable(msg) || retriesExhausted(msg)) {
        const failure = { error: msg, execution_class: gatewayUnavailable ? 'TRANSPORT' : null };
        const verdict = draftVerdict(failure);
        setParsedResult(failure);
        toast.show(verdict.label, { tone: verdict.tone });
      } else {
        setError(msg);
        toast.show(msg, { tone: 'error' });
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="stack">
      <section className="card stack" aria-label="草稿验证">
        <div className="section-head">
          <div>
            <h2>Lean 草稿验证（MCP verify_draft）</h2>
            <p className="hint">草稿始终不受信任（untrusted），即使编译通过也不会提交或签署证明、变更节点状态或进入正式证明链。</p>
          </div>
        </div>

        {!canVerify ? (
          <div className="wb-callout">
            <strong>需要成员身份方可调用草稿验证</strong>
            <p className="hint">请使用 Prover、Planner 或管理员账号登录后使用远程 Lean 编译草稿校验。</p>
          </div>
        ) : (
          <form
            className="stack"
            onSubmit={(event) => void submit(event)}
            onChange={() => {
              setParsedResult(null);
              setError('');
            }}
          >
            <div className="form-grid">
              <div className="field">
                <label className="field-label" htmlFor="wb-draft-node">
                  目标节点 *
                </label>
                <select
                  id="wb-draft-node"
                  disabled={busy || Boolean(pendingJob)}
                  className="select"
                  value={nodeId}
                  onChange={(event) => setChosenNodeId(event.target.value)}
                >
                  {nodes.map((node) => (
                    <option key={node.node_id} value={node.node_id}>
                      {node.node_id} · {node.status}{leaseProblem(node, memberId) ? '' : ' · 可验证'}
                    </option>
                  ))}
                </select>
              </div>

              <div className="field">
                <label className="field-label" htmlFor="wb-draft-imports">
                  额外导入（imports，可选）
                </label>
                <input
                  id="wb-draft-imports"
                  disabled={busy || Boolean(pendingJob)}
                  className="input wb-mono-input"
                  placeholder="例如 Mathlib.Data.Nat.Prime.Basic"
                  value={importsRaw}
                  onChange={(event) => setImportsRaw(event.target.value)}
                />
              </div>
            </div>

            {!pendingJob && unavailable && <p role="status" className="hint">{unavailable}</p>}
            {selectedNode ? (
              <LeanCode
                code={selectedNode.statement || ''}
                title={`目标命题 · ${selectedNode.node_id}`}
                maxHeight={180}
              />
            ) : null}

            <div className="field">
              <label className="field-label" htmlFor="wb-draft-code">
                草稿 Lean 代码（proof_body）*
              </label>
              <textarea
                id="wb-draft-code"
                disabled={busy || Boolean(pendingJob)}
                className="textarea wb-code-input"
                rows={8}
                required
                placeholder="by&#10;  intro n hn&#10;  omega"
                value={proofBody}
                onChange={(event) => setProofBody(event.target.value)}
              />
            </div>

            <div className="field">
              <label className="field-label" htmlFor="wb-draft-helpers">
                辅助引理（helpers，可选）
              </label>
              <textarea
                id="wb-draft-helpers"
                disabled={busy || Boolean(pendingJob)}
                className="textarea wb-code-input"
                rows={3}
                placeholder="private lemma aux_step : ..."
                value={helpers}
                onChange={(event) => setHelpers(event.target.value)}
              />
            </div>

            {error ? (
              <p className="field-error" role="alert">
                {error}
              </p>
            ) : null}

            <div className="cluster">
              {pendingJob ? (
                <>
                  <span role="status">等待验证结果 · {pendingJob}</span>
                  <button
                    type="button"
                    className="button button-small button-primary"
                    disabled={busy}
                    onClick={() => void requestVerification('get_verification_job', { job_id: pendingJob })}
                  >
                    {busy ? '查询中…' : '查询验证结果'}
                  </button>
                  <button
                    type="button"
                    className="button button-small button-quiet"
                    disabled={busy}
                    onClick={() => {
                      setPendingJob(null);
                      setError('');
                    }}
                  >
                    继续编辑（不取消作业）
                  </button>
                </>
              ) : (
                <button type="submit" className="button button-small button-primary" disabled={busy || Boolean(unavailable)}>
                  {busy ? '正在编译验证…' : '提交草稿验证'}
                </button>
              )}
              {parsedResult !== null ? (
                <button
                  type="button"
                  className="button button-small button-quiet"
                  onClick={() => setParsedResult(null)}
                >
                  清空结果
                </button>
              ) : null}
            </div>
          </form>
        )}
      </section>

      {parsedResult !== null ? <DraftResultPanel result={parsedResult} /> : null}
    </div>
  );
}

function DraftResultPanel({ result }: { result: DraftVerifyResult | string }) {
  if (typeof result === 'string') {
    return (
      <section className="card stack" aria-label="草稿验证结果">
        <div className="section-head">
          <h2>验证返回</h2>
        </div>
        <pre className="wb-pre-plain">{result}</pre>
      </section>
    );
  }

  const verdict = draftVerdict(result);
  const diagnostics = Array.isArray(result.diagnostics) ? result.diagnostics : [];
  const errors = Array.isArray(result.errors) ? result.errors : [];
  const messages = [result.error, result.stderr, result.stdout, result.output, ...errors, result.diagnostic]
    .filter((part): part is string => typeof part === 'string' && part.trim().length > 0)
    .filter((part) => !diagnostics.some((diag) => diag.message === part));
  if (!messages.length && !diagnostics.length && typeof result.lean_error_digest === 'string') {
    messages.push(result.lean_error_digest);
  }
  const rawOutput = [...new Set(messages)].join('\n\n');

  return (
    <section className="card stack" aria-label="草稿验证结果">
      <div className="section-head">
        <div className="cluster">
          <h2>验证结果</h2>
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
                  {diag.severity || 'error'}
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

      {rawOutput ? <pre className="wb-pre-plain">{rawOutput}</pre> : null}
    </section>
  );
}

function externalServiceUnavailable(message: string): boolean {
  return /built-in verifier queue retired/i.test(message)
    || /(?:external verifier|draft verifier|ProofMesh-Verifier|verification service) (?:is )?(?:not configured|no longer configured|not available|(?:temporarily )?unavailable|unreachable)/i.test(message)
    || /(?:external|draft) verifier (?:(?:read|request) failed|(?:enqueue|submit|status) failed with HTTP (?:429|5[0-9]{2}))/i.test(message);
}

function retriesExhausted(message: string): boolean {
  return /external verifier exhausted retry attempts/i.test(message);
}

function draftVerdict(value: DraftVerifyResult | string): {
  label: string;
  tone: 'info' | 'success' | 'error';
  detail?: string;
} {
  const result = typeof value === 'string' ? { error: value } : value;
  const execution = result.execution_class ?? result.failure_class;
  const message = result.error ?? '';
  if (execution === 'PROOF_REJECTED') {
    return { label: '证明未通过验证', tone: 'error', detail: '验证器已检查草稿并拒绝了该证明（PROOF_REJECTED）。' };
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
  if (result.ok === true) return { label: '编译通过', tone: 'success', detail: '草稿通过编译，仍为未受信任草稿，不会提交或签署。' };
  if (result.ok === false) return { label: '编译未通过', tone: 'error' };
  return { label: '未返回编译结论', tone: 'info' };
}
