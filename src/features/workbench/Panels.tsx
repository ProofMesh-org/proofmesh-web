/* Workbench panels below the node list.
 *
 * Queue, shared prelude, task notes, replan proposals, verification runs, failure
 * cache, merged proof, credits, leaderboard, verifier pool and the collaborative
 * exploration panel. Each one is a straight port of the Engine's render sections.
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { useApi, useSession } from '@/core/session';
import { commands, paths } from '@/api/endpoints';
import { checkVerificationResult, errorMessage, type ApiError } from '@/api/client';
import { useUI } from '@/core/ui';
import { usePager, Pager, DataTable, slicePage } from '@/components/Pager';
import { TableScroll } from '@/components/TableScroll';
import { StatusId } from '@/components/StatusId';
import { TrustHint } from '@/components/TrustHint';
import { Badge, useCopy } from '@/components/Tile';
import { LeanBlock } from '@/components/LeanBlock';
import { MarkdownBody, MarkdownEditor } from '@/components/MarkdownPreview';
import { solvabilityTitle } from '@/components/Solvability';
import { formatInteger, formatTimestamp, utf8Bytes } from '@/core/format';
import { NodeHardwarePanel } from './NodeHardware';
import type {
  Credits,
  DispatchQueue,
  ExplorationEvent,
  ExplorationFeed,
  ExplorationOrder,
  Leaderboard,
  MergedProof,
  NodeRow,
  ProposalRow,
  TaskNote,
  VerifierPool,
  VerificationRow,
} from './types';

const NOTE_LABELS: Record<string, string> = {
  planner_broadcast: '规划广播',
  mathlib_tip: 'Mathlib 引理',
  proof_idea: '证明思路',
  blocker: '阻塞',
  question: '提问',
};

export function peerText(value: string | null | undefined, delimiter?: string): string {
  const text = value ?? '';
  if (!delimiter) return text;
  const prefix = `<${delimiter}>\n`;
  const suffix = `\n</${delimiter}>`;
  return text.startsWith(prefix) && text.endsWith(suffix)
    ? text.slice(prefix.length, -suffix.length)
    : text;
}

/* --------------------------------- queue --------------------------------- */

export function QueuePanel({
  dispatch,
  modelId,
  readyOnly,
  onModelChange,
  onReadyChange,
}: {
  dispatch: DispatchQueue | null;
  modelId: string;
  readyOnly: boolean;
  onModelChange: (value: string) => void;
  onReadyChange: (value: boolean) => void;
}) {
  const items = dispatch?.queue ?? [];
  const pager = usePager(items.length, { defaultSize: 15, sizes: [15, 30, 50] });
  const page = slicePage(items, pager);

  const fit = dispatch
    ? [
        `[${dispatch.caller_tier}]`,
        `${dispatch.blocked_by_min_tier} 个节点要求更高档位`,
        `${dispatch.paused_count} 个节点已暂停派发`,
        ...(['C', 'U'].includes(dispatch.caller_tier) && dispatch.blocked_by_skeleton_scope
          ? [
              `${dispatch.blocked_by_skeleton_scope} 个节点不符合骨架认领条件${
                dispatch.blocked_by_hard_skeleton
                  ? `（其中 ${dispatch.blocked_by_hard_skeleton} 个骨架孔标为「攻坚 hard」）`
                  : ''
              }`,
            ]
          : []),
      ].join(' · ')
    : '';

  return (
    <section>
      <h2>集群调度队列</h2>
      <div className="queue-filter">
        <label>
          预览模型 ID{' '}
          <input
            id="queue-model"
            list="model-options"
            value={modelId}
            maxLength={96}
            onChange={(event) => onModelChange(event.target.value)}
          />
        </label>
        <label>
          <input
            type="checkbox"
            id="queue-ready-only"
            checked={readyOnly}
            onChange={(event) => onReadyChange(event.target.checked)}
          />
          仅显示就绪节点
        </label>
        <small id="queue-fit">{fit}</small>
      </div>
      <TableScroll nowrap>
        <table className="queue-table">
          <thead>
            <tr>
              <th>顺位</th>
              <th>任务</th>
              <th>负责人</th>
              <th>节点</th>
              <th>优先级</th>
              <th>依赖</th>
              <th>租约 / 权重</th>
              <th>节点分级</th>
            </tr>
          </thead>
          <tbody id="queue">
            {items.length === 0 ? (
              <tr>
                <td colSpan={8}>暂无可派发节点</td>
              </tr>
            ) : (
              page.map((item, index) => {
                const solvability = item.solvability || {};
                const readiness = solvability.ready ? ' · 就绪' : ' · 未就绪';
                return (
                  <tr key={`${item.task_id}-${item.node_id}`}>
                    <td>{pager.start + index + 1}</td>
                    <td>{item.task_id}</td>
                    <td>{item.owner_planner ?? '—'}</td>
                    <td>
                      {item.node_id}
                      <small
                        className="readiness-chip"
                        title={solvabilityTitle(solvability, item.solvability_tags)}
                      >
                        {readiness}
                      </small>
                    </td>
                    <td>{item.priority}</td>
                    <td>
                      {item.deps_assemblable
                        ? '可组装'
                        : item.deps_ready
                          ? '直接依赖就绪，等待前置证明'
                          : '等待前置证明'}
                    </td>
                    <td>{`${item.active_leased_in_task} / ${item.priority}`}</td>
                    <td>
                      <Badge>
                        {({ hard: '攻坚 hard', normal: '常规 normal', chore: '打杂 chore' } as Record<string, string>)[
                          item.difficulty || 'normal'
                        ] || item.difficulty}
                      </Badge>
                      {item.min_tier ? <Badge>{`≥${item.min_tier}`}</Badge> : null}
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </TableScroll>
      <Pager
        total={items.length}
        page={pager.page}
        pageSize={pager.pageSize}
        totalPages={pager.totalPages}
        visible={pager.visible && items.length > 0}
        onPage={pager.setPage}
        onSize={pager.changeSize}
      />
    </section>
  );
}

/* -------------------------------- prelude -------------------------------- */

export function PreludePanel({ source }: { source: string | null | undefined }) {
  const copy = useCopy();
  if (!source) return <section id="shared" hidden />;
  return (
    <section id="shared">
      <LeanBlock
        id="prelude-block"
        title="共享前置声明 · shared_prelude（Lean 4）"
        source={source}
        onCopy={() => void copy(source, '已复制源码')}
        ids={{ toggle: 'toggle-prelude', copy: 'copy-prelude', wrap: 'wrap-prelude', pre: 'prelude' }}
      />
    </section>
  );
}

/* ------------------------------ task notes ------------------------------- */

export function TaskNotesPanel({
  taskId,
  notes,
  nodes,
  role,
  onRefresh,
}: {
  taskId: string;
  notes: TaskNote[];
  nodes: NodeRow[];
  role: string | null;
  onRefresh: () => void;
}) {
  const api = useApi();
  const { toast } = useUI();
  const [kind, setKind] = useState('proof_idea');
  const [nodeId, setNodeId] = useState('');
  const [content, setContent] = useState('');
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);

  const kinds = Object.keys(NOTE_LABELS).filter(
    (key) => key !== 'planner_broadcast' || ['planner', 'admin'].includes(role || ''),
  );

  useEffect(() => {
    if (!kinds.includes(kind)) setKind(kinds[0] || '');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [role]);

  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    if (!content.trim()) {
      setStatus('请填写公告内容');
      return;
    }
    if (utf8Bytes(content) > 2048) {
      setStatus('公告内容限 2048 个 UTF-8 字节');
      return;
    }
    setBusy(true);
    setStatus('');
    try {
      await commands.postNote(api, taskId, {
        kind,
        node_id: nodeId || null,
        content,
      });
      setContent('');
      setStatus('已发布');
      toast('公告已发布');
      onRefresh();
    } catch (error) {
      setStatus(errorMessage(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section>
      <h2>任务公告</h2>
      <div id="task-notes">
        {notes.length === 0
          ? '暂无公告'
          : notes.map((note) => (
              <article key={String(note.note_id)} data-kind={note.kind || ''}>
                <div className="row">
                  <Badge
                    tone={note.kind === 'planner_broadcast' ? 'ok' : note.kind === 'blocker' ? 'bad' : undefined}
                  >
                    {`${note.authority} · ${note.author_role}`}
                  </Badge>
                  <strong>{NOTE_LABELS[note.kind] || note.kind}</strong>
                  <span>{note.author_member}</span>
                </div>
                <small>
                  {[note.task_id, note.node_id, formatTimestamp(note.created_at)].filter(Boolean).join(' · ')}
                </small>
                <MarkdownBody source={note.content} />
              </article>
            ))}
      </div>
      <form id="note-form" onSubmit={submit} autoComplete="off">
        <div className="row heading">
          <div className="row">
            <label>
              类型{' '}
              <select id="note-kind" value={kind} onChange={(event) => setKind(event.target.value)}>
                {kinds.map((key) => (
                  <option key={key} value={key}>
                    {NOTE_LABELS[key]}
                  </option>
                ))}
              </select>
            </label>
            <label>
              关联节点{' '}
              <select id="note-node" value={nodeId} onChange={(event) => setNodeId(event.target.value)}>
                <option value="">整个任务</option>
                {nodes.map((node) => (
                  <option key={node.node_id} value={node.node_id}>
                    {node.node_id}
                  </option>
                ))}
              </select>
            </label>
          </div>
        </div>
        <MarkdownEditor
          idPrefix="note"
          ariaLabel="公告编辑模式"
          textareaId="note-content"
          value={content}
          onChange={setContent}
          rows={4}
          required
          describedBy="note-format"
          label="公告内容"
        >
          <p id="note-format">
            <small>
              支持纯文本、Markdown（含表格与 Lean 代码块）与 LaTeX：行内 <code>$x^2$</code> 或{' '}
              <code>\(x^2\)</code>，独立 <code>$$x^2$$</code> 或 <code>\[x^2\]</code>。
            </small>
          </p>
          <small>启用公开大屏时，访客可阅读最近公告。每条限 2048 个 UTF-8 字节。</small>
          <div className="row">
            <button type="submit" disabled={busy}>
              发布公告
            </button>
            <output id="note-status" aria-live="polite">
              {status}
            </output>
          </div>
        </MarkdownEditor>
      </form>
    </section>
  );
}

/* ------------------------------- proposals ------------------------------- */

export function ProposalsPanel({
  taskId,
  proposals,
  nodes,
  canManage,
  canApprove,
  onRefresh,
}: {
  taskId: string;
  proposals: ProposalRow[];
  nodes: NodeRow[];
  canManage: boolean;
  canApprove: boolean;
  onRefresh: () => void;
}) {
  const api = useApi();
  const { toast, setStatus } = useUI();
  const [drafts, setDrafts] = useState<Record<string, { small: string; counterexample: string; note: string }>>({});
  const [busy, setBusy] = useState('');

  const review = async (proposal: ProposalRow, decision: 'approve' | 'reject') => {
    const draft = drafts[proposal.proposal_id] || { small: '', counterexample: '', note: '' };
    setBusy(proposal.proposal_id);
    try {
      const result = await commands.reviewProposal(api, taskId, proposal.proposal_id, {
        decision,
        small_case: draft.small,
        counterexample: draft.counterexample,
        review_note: draft.note,
      });
      checkVerificationResult(result);
      toast(decision === 'approve' ? '采纳重拆已完成' : '拒绝已完成');
      onRefresh();
    } catch (error) {
      setStatus(errorMessage(error));
    } finally {
      setBusy('');
    }
  };

  return (
    <section>
      <h2>待审重拆提案</h2>
      <div id="proposals">
        {proposals.length === 0
          ? '暂无待审提案'
          : proposals.map((proposal) => {
              const draft = drafts[proposal.proposal_id] || { small: '', counterexample: '', note: '' };
              const update = (key: keyof typeof draft, value: string) =>
                setDrafts((current) => ({
                  ...current,
                  [proposal.proposal_id]: { ...draft, [key]: value },
                }));
              const parent = nodes.find((node) => node.node_id === proposal.target_node_id);
              return (
                <article key={proposal.proposal_id}>
                  <strong>
                    {`${proposal.target_node_id} · ${proposal.proposer_member} [${proposal.proposer_tier}]`}
                  </strong>
                  <p>
                    {`保留：${proposal.keep_children.join('、') || '无'} · 新增：${
                      proposal.child_specs.map((child) => child.node_id).join('、') || '无'
                    }`}
                  </p>
                  <MarkdownBody source={proposal.rationale} />
                  {proposal.glue_check ? (
                    <Badge>{`合并证明 · ${proposal.glue_check}`}</Badge>
                  ) : null}
                  {parent ? (
                    <LeanBlock title="父命题（Lean 4）" source={parent.statement} defaultOpen />
                  ) : null}
                  {proposal.child_specs.map((child) => (
                    <div key={child.node_id}>
                      <strong>{child.node_id}</strong>
                      {child.leaf_check ? <Badge>{`叶子证明 · ${child.leaf_check}`}</Badge> : null}
                      <LeanBlock title="子命题（Lean 4）" source={child.statement} defaultOpen />
                      {(child.hypothesis_changes || []).map((change, index) => (
                        <div key={index}>
                          <p className="alert">
                            {({ added: '新增条件', removed: '移除父级条件', weakened: '弱化父级条件' } as Record<
                              string,
                              string
                            >)[change.kind] || change.kind}
                          </p>
                          <pre>
                            {change.before && change.after
                              ? `${change.before} → ${change.after}`
                              : change.before || change.after}
                          </pre>
                          {change.generalization_reason ? (
                            <p>{`有意泛化 · ${change.generalization_reason}`}</p>
                          ) : null}
                        </div>
                      ))}
                    </div>
                  ))}
                  {canManage && canApprove ? (
                    <>
                      <label>
                        小例检查（新增子命题时填写输入和结果）
                        <textarea value={draft.small} onChange={(event) => update('small', event.target.value)} />
                      </label>
                      <label>
                        反例
                        <textarea
                          value={draft.counterexample}
                          onChange={(event) => update('counterexample', event.target.value)}
                        />
                      </label>
                      <label>
                        处置理由
                        <textarea value={draft.note} onChange={(event) => update('note', event.target.value)} />
                      </label>
                      <div className="row">
                        <button
                          type="button"
                          disabled={busy === proposal.proposal_id}
                          onClick={() => void review(proposal, 'approve')}
                        >
                          采纳重拆
                        </button>
                        <button
                          type="button"
                          disabled={busy === proposal.proposal_id}
                          onClick={() => void review(proposal, 'reject')}
                        >
                          拒绝
                        </button>
                      </div>
                    </>
                  ) : null}
                </article>
              );
            })}
      </div>
    </section>
  );
}

/* --------------------------------- runs ---------------------------------- */

export function RunsPanel({ runs }: { runs: VerificationRow[] }) {
  const pager = usePager(runs.length, { defaultSize: 15, sizes: [15, 30, 50] });
  const page = slicePage(runs, pager);
  return (
    <section>
      <h2>最近验证</h2>
      <TableScroll nowrap>
        <table className="runs-table">
          <thead>
            <tr>
              <th>节点</th>
              <th>层级</th>
              <th>后端</th>
              <th>结果</th>
              <th>耗时 ms</th>
              <th>峰值 RSS MB</th>
            </tr>
          </thead>
          <tbody id="runs">
            {runs.length === 0 ? (
              <tr>
                <td colSpan={6}>暂无记录</td>
              </tr>
            ) : (
              page.map((run, index) => (
                <tr key={`${run.node_id}-${index}`}>
                  <td>{run.node_id}</td>
                  <td>{run.tier}</td>
                  <td>{run.backend}</td>
                  <td>{run.ok ? '通过' : '失败'}</td>
                  <td>{run.duration_ms}</td>
                  <td>{run.peak_rss_mb ?? '—'}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </TableScroll>
      <Pager
        total={runs.length}
        page={pager.page}
        pageSize={pager.pageSize}
        totalPages={pager.totalPages}
        visible={pager.visible && runs.length > 0}
        onPage={pager.setPage}
        onSize={pager.changeSize}
      />
    </section>
  );
}

/* ------------------------------- failures -------------------------------- */

export function FailuresPanel({ nodes }: { nodes: NodeRow[] }) {
  const entries = useMemo(
    () =>
      nodes.flatMap((node) =>
        (node.negative_cache || []).map((failure) => ({
          key: `${node.node_id}|${failure.failure_class}|${failure.strategy_fingerprint}`,
          nodeId: node.node_id,
          failure,
        })),
      ),
    [nodes],
  );
  return (
    <section>
      <h2>失败记录</h2>
      <div id="cache">
        {entries.length === 0
          ? '暂无记录'
          : entries.map((entry) => (
              <details key={entry.key} data-key={entry.key}>
                <summary>{`${entry.nodeId} · ${entry.failure.failure_class}`}</summary>
                <pre>{JSON.stringify(entry.failure, null, 2)}</pre>
              </details>
            ))}
      </div>
    </section>
  );
}

/* ------------------------------ merged proof ----------------------------- */

export function MergedProofPanel({
  moduleName,
  merged,
}: {
  moduleName: string;
  merged: MergedProof | null;
}) {
  const { toast } = useUI();
  const source = merged?.merged_source || '';
  const copy = useCopy();

  const download = () => {
    if (!source) return;
    const url = URL.createObjectURL(new Blob([source], { type: 'text/plain;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `${moduleName}.lean`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <section>
      <div className="row heading">
        <h2>合并证明</h2>
        <div className="row">
          <button type="button" id="copy-proof" disabled={!source} onClick={() => void copy(source, '已复制源码')}>
            复制源码
          </button>
          <button type="button" id="download" disabled={!source} onClick={download}>
            下载 .lean
          </button>
        </div>
      </div>
      <pre id="merge-status" hidden={Boolean(source)}>
        {merged?.merge_error || '等待所有叶子完成'}
      </pre>
      {source ? (
        <LeanBlock
          id="proof-source"
          title="Lean 4 源码"
          source={source}
          defaultOpen
          onCopy={() => {
            void copy(source, '已复制源码');
            toast('已复制合并证明');
          }}
          ids={{ toggle: 'toggle-proof', wrap: 'wrap-proof', pre: 'proof' }}
        />
      ) : null}
    </section>
  );
}

/* -------------------------------- credits -------------------------------- */

const CREDIT_COLUMNS = [
  '成员',
  '内部贡献分',
  '占比',
  '验证叶子',
  '已采纳拆分',
  '协助交接',
  '探索记录',
  '活跃分钟',
  '核验次数',
  '探索 Token',
  '自报 Token',
];

function creditRows(members: Credits['members']) {
  return members.map((member) => [
    member.member,
    member.total_score.toLocaleString('zh-CN', { maximumFractionDigits: 2 }),
    `${member.share_pct}%`,
    formatInteger(member.verified_leaves),
    formatInteger(member.accepted_decompositions),
    formatInteger(member.assisted_handoffs),
    formatInteger(member.research_events),
    formatInteger(member.active_minutes),
    formatInteger(member.verify_calls),
    formatInteger(member.research_self_reported_tokens),
    formatInteger(member.self_reported_tokens),
  ]);
}

export function CreditsPanel({
  credits,
  leaderboard,
}: {
  credits: Credits | null;
  leaderboard: Leaderboard | null;
}) {
  const copy = useCopy();
  const attribution = credits?.attribution_markdown ?? '';
  return (
    <>
      <section>
        <h2>本任务成员贡献</h2>
        <DataTable
          id="task-members"
          nowrap
          columns={CREDIT_COLUMNS}
          rows={creditRows(credits?.members ?? [])}
          empty="暂无成员贡献"
        />
        <div className="row heading">
          <h2>贡献记录</h2>
          <button type="button" id="copy-credits" onClick={() => void copy(attribution, '已复制鸣谢')}>
            复制鸣谢 Markdown
          </button>
        </div>
        <pre id="credits">{attribution}</pre>
      </section>
      <section>
        <h2>全黑板成员贡献榜</h2>
        <p className="note">
          [SERVER-MEASURED] 证明节点活跃分钟由服务器测量；探索工单以事件记录计数，租约预算不计入活跃时间。
          [SELF-REPORTED] 探索 Token 与证明 Token 均由成员自报，探索用量按事件明细汇总。
        </p>
        <DataTable
          id="leaderboard"
          nowrap
          columns={CREDIT_COLUMNS}
          rows={creditRows(leaderboard?.members ?? [])}
          empty="暂无成员贡献"
        />
        <details>
          <summary>计分公式</summary>
          <pre id="formula">{leaderboard?.scoring_formula ?? ''}</pre>
        </details>
      </section>
    </>
  );
}

/* --------------------------------- pool ---------------------------------- */

export function PoolPanel({ pool }: { pool: VerifierPool | null }) {
  const workers = pool?.workers ?? [];
  const pager = usePager(workers.length, { defaultSize: 15, sizes: [15, 30, 50] });
  const page = slicePage(workers, pager);
  const summary = pool
    ? `${pool.verifier_mode === 'local' ? 'local 本机内嵌' : 'remote 独立验证节点池'} · ${Object.entries(
        pool.jobs || {},
      )
        .map(([status, count]) => `${status} ${count}`)
        .join(' / ')}`
    : '';
  return (
    <section id="pool" hidden={!pool}>
      <h2>验证节点池 · Verifier Pool</h2>
      <p id="pool-summary">
        <span>{summary}</span>
      </p>
      <TableScroll nowrap>
        <table>
          <thead>
            <tr>
              <th>验证节点</th>
              <th>后端</th>
              <th>运行 / 并发槽</th>
              <th>通过</th>
              <th>失败</th>
              <th>平均 ms</th>
              <th>模式</th>
            </tr>
          </thead>
          <tbody id="workers">
            {page.map((worker) => {
              const runs = worker.jobs_completed + worker.jobs_failed;
              return (
                <tr key={worker.worker_id}>
                  <td>
                    <StatusId id={worker.worker_id} online={worker.status === 'ONLINE'} />
                  </td>
                  <td>{worker.backend}</td>
                  <td>{`${worker.active_jobs} / ${worker.max_concurrency}`}</td>
                  <td>{worker.jobs_completed}</td>
                  <td>{worker.jobs_failed}</td>
                  <td>{runs ? Math.round(worker.total_compile_ms / runs) : '—'}</td>
                  <td>
                    {worker.trusted ? (
                      <Badge>
                        {worker.capabilities?.only_own ? '可信 · 仅本人' : '可信 · 共享'}
                      </Badge>
                    ) : (
                      <TrustHint />
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </TableScroll>
      <Pager
        total={workers.length}
        page={pager.page}
        pageSize={pager.pageSize}
        totalPages={pager.totalPages}
        visible={pager.visible && workers.length > 0}
        onPage={pager.setPage}
        onSize={pager.changeSize}
      />
      {/* 传 page 而不是 workers：表格只画当前页，硬件块必须同页，否则 20 个节点时
          表格 15 行、硬件 20 张卡，两边对不上。 */}
      <NodeHardwarePanel workers={page} />
    </section>
  );
}

/* -------------------------------- research ------------------------------- */

interface McpReply {
  error?: { message: string };
  result?: { content: Array<{ text: string }>; isError?: boolean };
}

export function ResearchPanel({
  taskId,
  exploration,
  ownerPlanner,
  health,
  canManage,
}: {
  taskId: string;
  exploration: Record<string, unknown> | undefined;
  ownerPlanner: string | null;
  health: ReturnType<typeof useSession>['health'];
  canManage: boolean;
}) {
  const api = useApi();
  const { toast, prompt, setStatus } = useUI();
  const [mode, setMode] = useState<'orders' | 'decisions' | null>(null);
  const [orders, setOrders] = useState<ExplorationOrder[]>([]);
  const [events, setEvents] = useState<ExplorationEvent[]>([]);
  const [decisions, setDecisions] = useState<Array<Record<string, unknown>>>([]);
  const [delimiter, setDelimiter] = useState<string | undefined>(undefined);
  const [candidates, setCandidates] = useState<Record<string, Record<string, unknown>>>({});
  const [busy, setBusy] = useState(false);
  const since = useRef(0);
  const afterWork = useRef(0);

  const settings = (exploration || {}) as {
    enabled?: boolean;
    max_active?: number;
    drafts_used?: number;
    draft_limit?: number | null;
    pending_decisions?: number;
  };
  const host = Boolean(health && health.role === 'planner' && health.member_id === null);
  const canOwnerMcp = Boolean(
    !host && health?.member_id && (health.role === 'admin' || health.member_id === ownerPlanner),
  );
  const hidden =
    (!health?.member_id && !host && health?.role !== 'admin') ||
    (!settings.enabled && settings.draft_limit == null);

  useEffect(() => {
    since.current = 0;
    afterWork.current = 0;
    setMode(null);
    setOrders([]);
    setEvents([]);
    setDecisions([]);
    setCandidates({});
  }, [taskId]);

  const researchCall = async (name: string, args: Record<string, unknown>) => {
    const reply = (await commands.callMcpTool(api, name, {
      ...args,
      ...(health?.member_id ? { agent_id: health.member_id } : {}),
    })) as McpReply;
    if (reply.error) throw new Error(reply.error.message);
    const text = reply.result?.content?.[0]?.text ?? '';
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch {
      if (reply.result?.isError) throw new Error(text);
      throw new Error('无法解析 MCP 结果');
    }
    if (reply.result?.isError) {
      checkVerificationResult(value);
      throw new Error(text);
    }
    return value;
  };

  const load = async (which: 'orders' | 'decisions', reset = false) => {
    if (busy) return;
    if (reset) {
      since.current = 0;
      afterWork.current = 0;
      setOrders([]);
      setEvents([]);
      setDecisions([]);
      setMode(which);
    }
    setBusy(true);
    try {
      const url =
        `${paths.task(taskId)}/explorations?limit=30` +
        (which === 'decisions'
          ? `&decisions_only=true&since_id=${since.current}`
          : `&after_work_id=${afterWork.current}`);
      const data = (await api.get<ExplorationFeed & { decisions: Array<Record<string, unknown>> }>(url)) as
        & ExplorationFeed
        & { decisions: Array<Record<string, unknown>> };
      setDelimiter(data.untrusted_data_delimiter);
      if (which === 'decisions') {
        setDecisions((current) => [...current, ...(data.decisions || [])]);
        for (const decision of data.decisions || []) since.current = Number(decision.first_event) || since.current;
      } else {
        setOrders((current) => [...current, ...(data.orders || [])]);
        setEvents((current) => [...current, ...(data.events || [])]);
        for (const order of data.orders || []) afterWork.current = order.work_id;
        for (const event of data.events || []) since.current = event.event_id;
      }
    } catch (error) {
      setStatus(errorMessage(error));
    } finally {
      setBusy(false);
    }
  };

  const loadCandidate = async (workId: number, candidateId: number) => {
    const key = `${workId}-${candidateId}`;
    if (candidates[key]) return;
    try {
      const detail = (await api.get<ExplorationFeed & { decisions?: unknown }>(
        `${paths.task(taskId)}/explorations?work_id=${workId}&since_id=${candidateId - 1}&limit=1`,
      )) as ExplorationFeed & { decisions?: unknown };
      const candidate = (detail.events || []).find((event) => event.event_id === candidateId);
      if (candidate) setCandidates((current) => ({ ...current, [key]: candidate as unknown as Record<string, unknown> }));
    } catch (error) {
      setStatus(errorMessage(error));
    }
  };

  const reviewCandidate = async (workId: number, candidateId: number, action: 'return' | 'reject') => {
    const label = action === 'return' ? '退回原工单修订' : '驳回候选';
    const result = await prompt({
      title: label,
      confirmLabel: label,
      danger: action === 'reject',
      fields: [{ name: 'note', label: `${label}的理由`, type: 'textarea', required: true }],
    });
    if (!result) return;
    try {
      await researchCall('review_exploration_candidate', {
        work_id: workId,
        candidate_id: candidateId,
        action,
        review_note: result.note,
      });
      toast(`${label}已完成`);
      await load('orders', true);
    } catch (error) {
      setStatus(errorMessage(error));
    }
  };

  const adoptCandidate = async (workId: number, candidateId: number) => {
    try {
      if (host || health?.role === 'admin') {
        const response = await commands.adoptCandidate(api, String(workId), candidateId);
        checkVerificationResult(response);
      } else if (health?.allow_planner_adopt) {
        const response = await researchCall('apply_exploration_candidate', {
          work_id: workId,
          candidate_id: candidateId,
        });
        checkVerificationResult(response);
      } else {
        setStatus('采用须由管理员在工作台确认。');
        return;
      }
      toast('采用并检查胶水已完成');
      await load(mode ?? 'orders', true);
    } catch (error) {
      setStatus(errorMessage(error));
    }
  };

  const resolveDecision = async (decisionId: number) => {
    const result = await prompt({
      title: `记录裁决 #${decisionId}`,
      confirmLabel: '保存裁决',
      fields: [{ name: 'resolution', label: '路线取舍和后续安排', type: 'textarea', required: true }],
    });
    if (!result) return;
    try {
      await researchCall('resolve_exploration', {
        decision_id: decisionId,
        resolution: result.resolution,
      });
      toast('裁决已记录');
      await load('decisions', true);
    } catch (error) {
      setStatus(errorMessage(error));
    }
  };

  if (hidden) return <section id="research" hidden />;

  const summary = `${settings.enabled ? '进行中' : '已关闭'} · 主 Planner ${
    ownerPlanner || '未指定'
  } · 待决 ${settings.pending_decisions || 0} · 并发上限 ${settings.max_active ?? '—'} · 已用验证配额 ${
    settings.drafts_used ?? 0
  } / ${settings.draft_limit ?? '—'}`;

  return (
    <section id="research">
      <h2>协同探索</h2>
      <p id="research-summary">{summary}</p>
      <div className="row toolbar" id="research-actions">
        <button type="button" onClick={() => void load('orders', true)} disabled={busy}>
          查看探索与候选
        </button>
        {canManage ? (
          <button type="button" onClick={() => void load('decisions', true)} disabled={busy}>
            查看待决事项
          </button>
        ) : null}
      </div>
      <div id="research-results">
        {mode === null ? null : mode === 'decisions' ? (
          decisions.length === 0 && !busy ? (
            <p>暂无待决事项</p>
          ) : (
            <>
              {decisions.map((decision) => {
                if (decision.kind === 'candidate') {
                  const workId = Number(decision.work_id);
                  const candidateId = Number(decision.candidate_id);
                  const key = `${workId}-${candidateId}`;
                  const candidate = candidates[key];
                  return (
                    <details
                      key={`decision-candidate-${key}`}
                      onToggle={(toggleEvent) => {
                        if (toggleEvent.currentTarget.open) void loadCandidate(workId, candidateId);
                      }}
                    >
                      <summary>
                        {`待审候选 #${candidateId} · 工单 #${workId} · ${String(decision.node_id ?? '')} v${String(
                          decision.version ?? '',
                        )} · ${String(decision.operator ?? '')} / ${String(decision.agent ?? '')}`}
                      </summary>
                      <pre>{peerText(String(decision.rationale ?? ''), delimiter)}</pre>
                      {candidate ? (
                        <>
                          <pre>
                            {peerText(String(candidate.candidate ?? candidate.content ?? ''), delimiter)}
                          </pre>
                          {candidate.last_failure ? (
                            <pre>{`上次核验失败 · ${peerText(String(candidate.last_failure), delimiter)}`}</pre>
                          ) : null}
                        </>
                      ) : (
                        <p>正在读取候选…</p>
                      )}
                      {settings.enabled && (host || health?.role === 'admin' || health?.member_id === ownerPlanner) ? (
                        <div className="row">
                          {canOwnerMcp ? (
                            <>
                              <button
                                type="button"
                                onClick={() => void reviewCandidate(workId, candidateId, 'return')}
                              >
                                退回原工单修订
                              </button>
                              <button
                                type="button"
                                onClick={() => void reviewCandidate(workId, candidateId, 'reject')}
                              >
                                驳回候选
                              </button>
                            </>
                          ) : null}
                          <button type="button" onClick={() => void adoptCandidate(workId, candidateId)}>
                            采用并检查胶水
                          </button>
                        </div>
                      ) : null}
                    </details>
                  );
                }
                const decisionId = Number(decision.decision_id);
                return (
                  <div key={String(decision.decision_id)}>
                    <p>
                      {`#${decision.decision_id} · ${decision.node_id} v${decision.version} · ${peerText(
                        String(decision.obstacle ?? ''),
                        delimiter,
                      )} · 工单 ${(decision.work_ids as number[] | undefined || []).join('、')} · 证据事件 ${
                        (decision.event_ids as number[] | undefined || []).join('、')
                      } · ${decision.reports} 条报告`}
                    </p>
                    {canOwnerMcp ? (
                      <button type="button" onClick={() => void resolveDecision(decisionId)}>
                        {`记录裁决 #${decisionId}`}
                      </button>
                    ) : null}
                  </div>
                );
              })}
              <button type="button" onClick={() => void load('decisions')} disabled={busy}>
                加载更多
              </button>
            </>
          )
        ) : (
          <>
            {orders.map((order) => (
              <p key={order.work_id}>
                {`工单 #${order.work_id} ${order.status} · ${order.node_id} v${order.version} · ${peerText(
                  order.direction,
                  delimiter,
                )} · 委派 ${order.delegated_by} / ${order.planner_agent} · 执行 ${
                  order.operator || '待认领'
                } / ${order.agent || '—'} · ${order.minutes} 分钟 · 已申报 Token ${order.tokens_used}`}
              </p>
            ))}
            {events.map((event) => {
              const key = `${event.work_id}-${event.event_id}`;
              const candidate = candidates[key];
              return (
                <details
                  key={key}
                  onToggle={(toggleEvent) => {
                    if (toggleEvent.currentTarget.open && event.kind === 'candidate') {
                      void loadCandidate(event.work_id, event.event_id);
                    }
                  }}
                >
                  <summary>
                    {`${event.kind === 'candidate' ? '候选' : event.kind} #${event.event_id} · 工单 #${event.work_id} · ${event.operator} / ${event.agent}`}
                  </summary>
                  <pre>{peerText(event.content, delimiter)}</pre>
                  {event.source_event ? (
                    <>
                      <p>{`来源事件 #${event.source_event} · ${event.source_operator} / ${event.source_agent} · ${event.source_kind}`}</p>
                      <pre>{peerText(event.source_content, delimiter)}</pre>
                    </>
                  ) : null}
                  {event.kind === 'candidate' ? (
                    <>
                      {candidate ? (
                        <>
                          <pre>
                            {peerText(String(candidate.candidate ?? candidate.content ?? ''), delimiter)}
                          </pre>
                          {candidate.last_failure ? (
                            <pre>{`上次核验失败 · ${peerText(String(candidate.last_failure), delimiter)}`}</pre>
                          ) : null}
                        </>
                      ) : (
                        <p>正在读取候选…</p>
                      )}
                      {settings.enabled && (host || health?.role === 'admin' || health?.member_id === ownerPlanner) ? (
                        <div className="row">
                          {canOwnerMcp ? (
                            <>
                              <button
                                type="button"
                                onClick={() => void reviewCandidate(event.work_id, event.event_id, 'return')}
                              >
                                退回原工单修订
                              </button>
                              <button
                                type="button"
                                onClick={() => void reviewCandidate(event.work_id, event.event_id, 'reject')}
                              >
                                驳回候选
                              </button>
                            </>
                          ) : null}
                          <button
                            type="button"
                            onClick={() => void adoptCandidate(event.work_id, event.event_id)}
                          >
                            采用并检查胶水
                          </button>
                        </div>
                      ) : null}
                    </>
                  ) : null}
                </details>
              );
            })}
            <button type="button" onClick={() => void load('orders')} disabled={busy}>
              加载更多
            </button>
          </>
        )}
      </div>
    </section>
  );
}
