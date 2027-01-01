import { memo, useCallback, useMemo, useRef, useState, type FormEvent, type MutableRefObject } from 'react';
import { ApiError, errorMessage } from '@/api/client';
import { commands, reads } from '@/api/endpoints';
import type { ContributorChange, ContributorCorrectionBody, NodeAttribution } from '@/api/types';
import { Badge, DataTable, Modal, type DataColumn } from '@/components/ui';
import { summarizeText } from '@/core/format';
import { useQuery } from '@/core/hooks';
import { useSessionAccess } from '@/core/session';
import { difficultyLabel, nodeStatusMeta } from '@/core/proofLabels';
import { formatTimestamp } from './utils';

/** Matches Host `member_identifier`: 1–32 ASCII chars starting with alnum. */
const MEMBER_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/;

/** 404 needs splitting: a missing node (Host `error: node_not_found`) is not
 * the same as a route an older Host or a misconfigured proxy never served. */
function nodeLookupError(error: unknown): string {
  if (error instanceof ApiError && error.status === 404) {
    const body = error.body;
    const code = typeof body === 'object' && body !== null
      ? (body as { error?: unknown }).error
      : undefined;
    return code === 'node_not_found'
      ? '未找到节点，请核对完整节点 ID。'
      : '节点查询接口不可用或未上线（404），请确认 Host 版本与反向代理配置。';
  }
  return `读取节点失败，请重新查询。 ${errorMessage(error)}`;
}

function previewMember(value: string): string | null {
  const parts = value.split(':');
  if (parts.length > 2 || !MEMBER_ID_PATTERN.test(parts[0])) return null;
  if (parts.length === 2 && !/^[a-zA-Z0-9][a-zA-Z0-9._/+\-]{0,63}$/.test(parts[1])) return null;
  return parts[0];
}

interface PendingCorrection {
  node: NodeAttribution;
  member: string;
  body: ContributorCorrectionBody;
}

interface AttributionDraftSnapshot {
  scope: string;
  contributor: string;
  reason: string;
}

const EMPTY_DRAFT: AttributionDraftSnapshot = {
  scope: '',
  contributor: '',
  reason: '',
};

const AttributionCorrectionCard = memo(function AttributionCorrectionCard({
  scope,
  draftRef,
  node,
  editable,
  busy,
  onReview,
}: {
  scope: string;
  draftRef: MutableRefObject<AttributionDraftSnapshot>;
  node: NodeAttribution;
  editable: boolean;
  busy: boolean;
  onReview: (pending: PendingCorrection) => void;
}) {
  const [contributor, setContributor] = useState(() =>
    draftRef.current.scope === scope ? draftRef.current.contributor : '',
  );
  const [reason, setReason] = useState(() =>
    draftRef.current.scope === scope ? draftRef.current.reason : '',
  );

  const name = contributor.trim();
  const member = previewMember(name);
  const explanation = reason.trim();
  // UTF-16 code unit count >= Unicode codepoint count; avoid allocating an
  // Array of up to 1,000 strings on every keystroke while <= 1,000 units.
  const tooLong = explanation.length > 1000 && Array.from(explanation).length > 1000;
  const canSubmit = editable && member && explanation && !tooLong && name !== node.contributor && !busy;

  function updateContributor(next: string) {
    setContributor(next);
    draftRef.current = { scope, contributor: next, reason };
  }

  function updateReason(next: string) {
    setReason(next);
    draftRef.current = { scope, contributor, reason: next };
  }

  function review(event: FormEvent) {
    event.preventDefault();
    if (!member || !canSubmit) return;
    onReview({
      node,
      member,
      body: { contributor: name, reason: explanation, expected_contributor: node.contributor },
    });
  }

  return (
    <section className="card stack" aria-labelledby="attribution-edit">
      <h2 id="attribution-edit">更正归属</h2>
      {!editable ? (
        <p className="notice">
          当前状态为「{nodeStatusMeta(node.status).label}」，仅「已验证」和「已拆解」节点可更正归属。
        </p>
      ) : null}
      <form className="stack" onSubmit={review}>
        <div className="field">
          <label className="field-label" htmlFor="attribution-name">新贡献者</label>
          <input
            id="attribution-name" className="input" autoComplete="off" spellCheck={false}
            value={contributor} required disabled={!editable || busy}
            onChange={(event) => updateContributor(event.target.value)}
            aria-describedby="attribution-preview" aria-invalid={Boolean(name && !member)}
          />
          <span className="field-hint" id="attribution-preview" aria-live="polite">
            {name && !member ? '请检查格式。成员名最多 32 位，工具名最多 64 位，不能包含空白。'
              : member ? `排行榜成员将显示为 ${member}` : '支持 member 或 member:harness，按冒号前的成员名计分。'}
          </span>
          {name && name === node.contributor ? <span className="field-hint">与当前归属相同。</span> : null}
        </div>
        <div className="field">
          <label className="field-label" htmlFor="attribution-reason">更正原因（必填）</label>
          <textarea
            id="attribution-reason" className="textarea" required rows={3} value={reason}
            placeholder="说明代交情况和核实依据，最多 1000 字"
            onChange={(event) => updateReason(event.target.value)} disabled={!editable || busy}
            aria-invalid={tooLong}
          />
          {tooLong ? <span className="field-error">更正原因不能超过 1000 字。</span> : null}
        </div>
        <div className="actions">
          <button type="submit" className="button button-primary button-small" disabled={!canSubmit}>提交更正</button>
        </div>
      </form>
    </section>
  );
});

const AttributionHistoryTable = memo(function AttributionHistoryTable({
  history,
  onViewHistory,
}: {
  history: ContributorChange[];
  onViewHistory: (row: ContributorChange) => void;
}) {
  const historyColumns = useMemo<DataColumn<ContributorChange>[]>(
    () => [
      { key: 'id', header: '审计 ID', mono: true, render: (row) => row.id },
      { key: 'at', header: '时间', render: (row) => formatTimestamp(row.at) },
      { key: 'actor', header: '操作人', render: (row) => row.actor },
      {
        key: 'change',
        header: '贡献归属',
        render: (row) => (
          <div className="admin-cell-wrap">
            {row.old_contributor ?? '未归属'} → {row.new_contributor}
          </div>
        ),
      },
      {
        key: 'reason',
        header: '原因摘要',
        render: (row) => {
          const preview = summarizeText(row.reason, 72, 2);
          return (
            <div className="admin-cell-wrap admin-notice-summary-cell">
              <span>{preview.summary}</span>
              {preview.truncated ? (
                <button
                  type="button"
                  className="admin-link-button"
                  onClick={() => onViewHistory(row)}
                >
                  查看全文
                </button>
              ) : null}
            </div>
          );
        },
      },
      {
        key: 'actions',
        header: '操作',
        render: (row) => (
          <button
            type="button"
            className="button button-small button-quiet"
            onClick={() => onViewHistory(row)}
          >
            详情
          </button>
        ),
      },
    ],
    [onViewHistory],
  );

  return (
    <section className="card" aria-labelledby="attribution-history">
      <div className="card-head"><h2 id="attribution-history">最近变更记录</h2></div>
      <DataTable
        rows={history}
        rowKey={(row) => String(row.id)}
        columns={historyColumns}
        caption="节点归属变更记录"
        empty="暂无归属变更记录"
        pageSize={10}
        maxHeight="360px"
      />
    </section>
  );
});

export function AttributionTab() {
  const { client, authEpoch } = useSessionAccess();
  const [nodeId, setNodeId] = useState('');
  const [selected, setSelected] = useState('');
  const [formResetNonce, setFormResetNonce] = useState(0);
  const draftRef = useRef<AttributionDraftSnapshot>(EMPTY_DRAFT);
  const [pending, setPending] = useState<PendingCorrection | null>(null);
  const [viewingHistory, setViewingHistory] = useState<ContributorChange | null>(null);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  const query = useQuery({
    clearDataOnUnauthorized: true,
    key: selected ? `admin-node:${authEpoch}:${selected}` : null,
    fetcher: (signal) => reads.adminNode(client, selected, signal),
  });
  const authDenied =
    query.error instanceof ApiError && (query.error.status === 401 || query.error.status === 403);
  if (authDenied && draftRef.current.scope !== '') {
    draftRef.current = EMPTY_DRAFT;
  }
  const node = query.error ? null : query.data;
  const editable = Boolean(node && (node.status === 'VERIFIED' || node.status === 'DECOMPOSED'));
  const busy = saving || query.loading || Boolean(pending);
  const draftScope = `${authEpoch}:${selected}:${formResetNonce}`;

  const handleReview = useCallback((nextPending: PendingCorrection) => {
    setPending(nextPending);
  }, []);

  const handleViewHistory = useCallback((row: ContributorChange) => {
    setViewingHistory(row);
  }, []);

  function lookup(event: FormEvent) {
    event.preventDefault();
    const id = nodeId.trim();
    if (!id || busy) return;
    setError('');
    setNotice('');
    if (selected === id) query.refresh();
    else setSelected(id);
  }

  async function save() {
    if (!pending || saving) return;
    setSaving(true);
    setNotice('');
    setError('');
    try {
      const result = await commands.correctContributor(client, pending.node.node_id, pending.body);
      setNotice(result.changed
        ? `归属已更正为 ${result.new_contributor}，审计 ID 为 ${result.audit_id}。`
        : '归属未变化，未新增审计记录。');
      draftRef.current = EMPTY_DRAFT;
      setFormResetNonce((n) => n + 1);
      query.refresh();
    } catch (err) {
      if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
        draftRef.current = EMPTY_DRAFT;
        setFormResetNonce((n) => n + 1);
      }
      if (err instanceof ApiError && err.status === 409) {
        setError('节点状态或归属已变化，本次未写入。请核对最新信息后重新确认。');
        query.refresh();
      } else {
        setError(`更正请求未能确认，请重新查询节点和审计记录。 ${errorMessage(err)}`);
      }
    } finally {
      setPending(null);
      setSaving(false);
    }
  }

  return (
    <div className="admin-panel">
      <section className="card stack" aria-labelledby="attribution-heading">
        <div className="stack" data-gap="sm">
          <h2 id="attribution-heading">查询节点归属</h2>
          <p className="hint">原样代交后，可将排行榜贡献和后续结算权重归还原作者。历史会话和实际使用的工具保持不变。</p>
        </div>
        <form className="admin-gate-form" onSubmit={lookup}>
          <label className="field">
            <span className="field-label">节点 ID</span>
            <input
              className="input" required autoComplete="off" spellCheck={false}
              placeholder="输入完整 node_id" value={nodeId} disabled={saving || Boolean(pending)}
              onChange={(event) => {
                setNodeId(event.target.value);
                setSelected('');
                draftRef.current = EMPTY_DRAFT;
                setFormResetNonce((n) => n + 1);
                setNotice('');
                setError('');
              }}
            />
          </label>
          <button className="button button-primary" type="submit" disabled={!nodeId.trim() || busy}>
            {query.loading ? '查询中…' : '查询节点'}
          </button>
        </form>
        {notice ? <p className="admin-callout" role="status">{notice}</p> : null}
        {error ? <p className="field-error" role="alert">{error}</p> : null}
        {query.error ? (
          <p className="field-error" role="alert">{nodeLookupError(query.error)}</p>
        ) : null}
      </section>

      {node ? (
        <>
          <div className="admin-ops-grid">
            <section className="card" aria-labelledby="attribution-current">
              <div className="card-head">
                <h2 id="attribution-current">当前归属</h2>
                <Badge tone={editable ? 'flesh' : 'muted'}>{nodeStatusMeta(node.status).label}</Badge>
              </div>
              <dl className="kv">
                <dt>节点 ID</dt><dd>{node.node_id}</dd>
                <dt>任务 ID</dt><dd>{node.task_id}</dd>
                <dt>难度</dt><dd>{difficultyLabel(node.difficulty)}</dd>
                <dt>贡献者</dt><dd>{node.contributor ?? '未归属'}</dd>
                <dt>排行榜成员</dt><dd>{node.canonical_member ?? '未归属'}</dd>
              </dl>
            </section>

            <AttributionCorrectionCard
              key={draftScope}
              scope={draftScope}
              draftRef={draftRef}
              node={node}
              editable={editable}
              busy={busy}
              onReview={handleReview}
            />
          </div>
          <AttributionHistoryTable
            history={node.history}
            onViewHistory={handleViewHistory}
          />
        </>
      ) : null}

      <Modal
        open={Boolean(viewingHistory)}
        onClose={() => setViewingHistory(null)}
        title={viewingHistory ? `归属变更详情 #${viewingHistory.id}` : '归属变更详情'}
        size="md"
        footer={
          <button type="button" className="button button-small button-primary" onClick={() => setViewingHistory(null)}>
            关闭
          </button>
        }
      >
        {viewingHistory ? (
          <div className="stack" data-gap="sm">
            <dl className="kv">
              <dt>时间</dt><dd>{formatTimestamp(viewingHistory.at)}</dd>
              <dt>操作人</dt><dd>{viewingHistory.actor}</dd>
              <dt>贡献归属</dt><dd>{viewingHistory.old_contributor ?? '未归属'} → {viewingHistory.new_contributor}</dd>
            </dl>
            <div className="admin-notice-full-body">{viewingHistory.reason}</div>
          </div>
        ) : null}
      </Modal>

      {pending ? (
        <Modal
          open title="确认更正节点归属" onClose={() => { if (!saving) setPending(null); }}
          footer={(
            <>
              <button className="button button-small button-quiet" disabled={saving} onClick={() => setPending(null)}>取消</button>
              <button className="button button-small button-primary" disabled={saving} onClick={() => void save()}>
                {saving ? '提交中…' : '确认更正'}
              </button>
            </>
          )}
        >
          <dl className="kv">
            <dt>节点 ID</dt><dd>{pending.node.node_id}</dd>
            <dt>贡献者</dt><dd>{pending.node.contributor ?? '未归属'} → {pending.body.contributor}</dd>
            <dt>排行榜成员</dt><dd>{pending.node.canonical_member ?? '未归属'} → {pending.member}</dd>
            <dt>更正原因</dt><dd className="admin-cell-wrap">{pending.body.reason}</dd>
          </dl>
        </Modal>
      ) : null}
    </div>
  );
}
