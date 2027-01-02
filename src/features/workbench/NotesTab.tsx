/* Sub-tab 3: Task notes & planner broadcasts timeline + composer. */

import { memo, useCallback, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { errorMessage } from '@/api/client';
import { hasMcpCapability } from '@/api/config';
import { commands, mcpToolResult } from '@/api/endpoints';
import type { TaskDetail, TaskNote } from '@/api/types';
import { Badge, Modal, useToast } from '@/components/ui';
import { MarkdownBody, MarkdownEditor } from '@/components/MarkdownPreview';
import { useUnsavedDraftGuard } from '@/core/chunkRecovery';
import { summarizeText } from '@/core/format';
import type { QueryResult } from '@/core/hooks';
import { isVerifierOnlyRoles } from '@/core/roles';
import { useSession } from '@/core/session';
import { useLocalEdits } from './DraftRevisions';
import { NodePicker } from './NodePicker';
import {
  NOTE_KIND_OPTIONS,
  formatTimestamp,
  nodeStatusMeta,
  noteKindMeta,
  stripUntrustedDelimiter,
  type NotesEnvelope,
} from './utils';

export interface NotesTabProps {
  task: TaskDetail;
  query: QueryResult<NotesEnvelope>;
  onJumpNode: (nodeId: string) => void;
  onNotePosted: () => void;
  setNoteDirty: (dirty: boolean) => void;
  historyRows?: TaskNote[];
  onToggleHistory: () => void;
  onLoadMoreHistory?: () => void;
}

// Native Hosts return the inserted record. Older Hosts can acknowledge with
// { ok: true } or wrap the record in "note". An empty response is ambiguous.
type NoteReceipt = Partial<TaskNote> & { ok?: boolean; note?: Partial<TaskNote> };

function confirmsNote(receipt: NoteReceipt | string | null, taskId: string, nodeId: string, kind: string) {
  if (!receipt || typeof receipt !== 'object' || receipt.ok === false) return false;
  const id = receipt.note?.note_id ?? receipt.note_id;
  if (receipt.ok !== true && !(typeof id === 'string' ? id.trim() : Number.isSafeInteger(id))) return false;
  return [receipt, receipt.note].every((note) => !note || (
    (note.task_id === undefined || note.task_id === taskId)
    && (note.node_id === undefined || (note.node_id ?? '') === nodeId)
    && (note.kind === undefined || note.kind === kind)
  ));
}

const NotesTimeline = memo(function NotesTimeline({
  notes,
  delimiter,
  onJumpNode,
  onViewNote,
}: {
  notes: TaskNote[];
  delimiter: string | undefined;
  onJumpNode: (nodeId: string) => void;
  onViewNote: (note: TaskNote, cleanContent: string) => void;
}) {
  return (
    <ol className="wb-timeline wb-history-scroll-lg" tabIndex={0} aria-label="笔记时间线滚动列表">
      {notes.map((note) => {
        const kindMeta = noteKindMeta(note.kind);
        const isAuthoritative =
          note.authority === 'authoritative'
          || (note.authority === 'planner' && note.kind === 'planner_broadcast');
        const cleanContent = stripUntrustedDelimiter(note.content, delimiter);
        const preview = summarizeText(cleanContent, 180, 3);
        return (
          <li key={String(note.note_id)} className="wb-timeline-item">
            <div className="wb-timeline-head">
              <div className="cluster" style={{ gap: 6 }}>
                <Badge tone={kindMeta.tone}>{kindMeta.label}</Badge>
                {isAuthoritative ? <Badge tone="flesh">权威广播</Badge> : null}
                <strong className="wb-note-author">{note.author_member || note.author_role}</strong>
                <span className="hint">{note.author_role}</span>
                {note.node_id ? (
                  <button
                    type="button"
                    className="wb-chip wb-chip-button wb-mono"
                    onClick={() => onJumpNode(note.node_id!)}
                  >
                    节点 {note.node_id}
                  </button>
                ) : null}
              </div>
              <time className="hint wb-mono">{formatTimestamp(note.created_at)}</time>
            </div>
            {preview.truncated ? (
              <div className="stack" data-gap="xs">
                <p className="wb-summary-text">{preview.summary}</p>
                <div>
                  <button
                    type="button"
                    className="button button-small button-quiet"
                    onClick={() => onViewNote(note, cleanContent)}
                  >
                    查看详情
                  </button>
                </div>
              </div>
            ) : (
              <MarkdownBody source={cleanContent} className="wb-note-body" />
            )}
          </li>
        );
      })}
    </ol>
  );
});

export function NotesTab({
  task, query, onJumpNode, onNotePosted, setNoteDirty, historyRows, onToggleHistory, onLoadMoreHistory,
}: NotesTabProps) {
  const { client, connected, isPlanner, isAdmin, roles, rolesReady, bootstrap } = useSession();
  const toast = useToast();

  const { data, error, loading, refresh } = query;
  const notes = historyRows ?? data?.notes ?? task.recent_notes ?? [];
  const delimiter = historyRows ? undefined : data ? data.untrusted_data_delimiter : task.untrusted_data_delimiter;
  const hasMcp = hasMcpCapability(bootstrap);
  const canPost = connected && rolesReady && !isVerifierOnlyRoles(roles) && hasMcp;
  const canBroadcast = isPlanner || isAdmin;

  const edits = useLocalEdits();
  const [kind, setKind] = useState(edits.note.kind);
  const [nodeId, setNodeId] = useState(edits.note.nodeId);
  const [content, setContent] = useState(edits.note.content);
  const nodeOptions = useMemo(() => canPost ? [
    { value: '', label: '整个任务' },
    ...(task.nodes ?? []).map((node) => ({
      value: node.node_id,
      status: node.status,
      priority: ['VERIFIED', 'PRUNED', 'DECOMPOSED'].includes(node.status) ? 1 : 0,
      label: `${node.node_id}（${nodeStatusMeta(node.status).label}）`,
    })),
  ] : [], [canPost, task.nodes]);
  const target = useMemo(() => nodeId ? task.nodes?.find((node) => node.node_id === nodeId) : undefined,
    [nodeId, task.nodes]);
  const canUseTemplate = target && Number.isInteger(target.version) && (kind === 'proof_idea' || kind === 'blocker');
  const [editorRevision, setEditorRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState('');
  const [viewingNote, setViewingNote] = useState<{ note: TaskNote; content: string } | null>(null);

  const jumpNodeRef = useRef(onJumpNode);
  useLayoutEffect(() => {
    jumpNodeRef.current = onJumpNode;
  }, [onJumpNode]);
  const handleJumpNode = useCallback((id: string) => jumpNodeRef.current(id), []);
  const handleViewNote = useCallback(
    (note: TaskNote, cleanContent: string) => setViewingNote({ note, content: cleanContent }),
    [],
  );

  const dirty = Boolean(content || nodeId || kind !== 'proof_idea');
  useUnsavedDraftGuard(dirty);
  useLayoutEffect(() => { setNoteDirty(dirty); }, [dirty, setNoteDirty]);
  const revision = useRef(0);
  useLayoutEffect(() => {
    edits.note = { content, nodeId, kind };
    return () => { revision.current += 1; };
  }, [edits, content, nodeId, kind]);
  const missingTarget = Boolean(nodeId && !target);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canPost || busy || missingTarget || (kind === 'planner_broadcast' && !canBroadcast)) return;
    const trimmed = content.trim();
    if (!trimmed) {
      setFormError('请输入笔记内容');
      return;
    }
    const posting = revision.current;
    setBusy(true);
    setFormError('');
    try {
      const reply = await commands.callMcpTool(client, 'task_notes', {
        action: 'post',
        task_id: task.task_id,
        kind,
        content: trimmed,
        ...(nodeId ? { node_id: nodeId } : {}),
      });
      if (posting !== revision.current) return;
      if (!confirmsNote(mcpToolResult<NoteReceipt>(reply), task.task_id, nodeId, kind)) {
        setFormError('无法确认这条笔记是否已发布，已保留草稿。请刷新时间线核对后再试。');
        return;
      }
      setContent('');
      setEditorRevision((value) => value + 1);
      setNodeId('');
      setKind('proof_idea');
      toast.show('笔记已发布', { tone: 'success' });
      onNotePosted();
    } catch (caught) {
      setFormError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="split" data-ratio="wide-start">
      <section className="card stack" aria-label="笔记与公告时间线">
        <div className="section-head">
          <h2>{data || historyRows?.length ? `时间线（${notes.length}）` : '时间线'}</h2>
          <button type="button" className="button button-small button-quiet" onClick={onToggleHistory}>
            {historyRows ? '返回最新记录' : '从最早记录浏览'}
          </button>
          <button type="button" className="button button-small button-quiet" onClick={refresh} disabled={loading}>
            {loading ? '刷新中…' : '刷新'}
          </button>
        </div>

        {error ? (
          <div className="empty-state" role="alert">
            <p>读取笔记失败：{errorMessage(error)}</p>
            <button type="button" className="button button-small" onClick={refresh}>
              重试
            </button>
          </div>
        ) : null}
        {onLoadMoreHistory && !error && (
          <button type="button" className="button button-small button-quiet" disabled={loading} onClick={onLoadMoreHistory}>
            继续读取记录
          </button>
        )}
        {!historyRows && !data && notes.length > 0 ? <p className="hint">仅显示任务摘要中的近期笔记。</p> : null}
        {data && notes.length === 0 ? (
          <div className="empty">该任务暂无笔记或规划广播。</div>
        ) : null}
        {notes.length > 0 ? (
          <NotesTimeline
            notes={notes}
            delimiter={delimiter}
            onJumpNode={handleJumpNode}
            onViewNote={handleViewNote}
          />
        ) : null}
      </section>

      <section className="card stack" aria-label="发布新笔记">
        <div className="section-head">
          <h2>发布新笔记</h2>
        </div>

        {!hasMcp ? (
          <p className="hint" role="status">
            当前 Host 未启用 MCP 写通道（mcp 能力组），笔记区当前为只读模式，仍可浏览已有时间线。
          </p>
        ) : !canPost ? (
          <p className="hint">登录后（且非仅 Verifier 身份）可向当前任务发布思路、阻塞反馈或提问。</p>
        ) : (
          <form className="stack" onSubmit={(event) => void submit(event)}>
            <div className="field">
              <label className="field-label" htmlFor="wb-note-kind">
                笔记类型
              </label>
              <select
                id="wb-note-kind"
                disabled={busy}
                className="select"
                value={kind}
                onChange={(event) => setKind(event.target.value)}
              >
                {NOTE_KIND_OPTIONS.filter((opt) => !opt.plannerOnly || canBroadcast).map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="field">
              <label className="field-label" htmlFor="wb-note-node">
                关联节点（可选）
              </label>
              <NodePicker
                id="wb-note-node"
                aria-label="关联节点（可选）"
                disabled={busy}
                value={nodeId}
                options={nodeOptions}
                onChange={setNodeId}
                placeholder={`${nodeId}（不在当前节点列表中）`}
              />
              {missingTarget && <p role="alert">关联节点已不可用，请重新选择后发布。</p>}
            </div>

            <div className="field">
              <label className="field-label" htmlFor="wb-note-content">
                内容 *
              </label>
              {canUseTemplate ? (
                <button
                  type="button"
                  className="button button-small"
                  disabled={busy || content.length > 0}
                  onClick={() => {
                    if (busy || content) return;
                    setContent([
                      `目标　${target.node_id} v${target.version}`,
                      '成果　', '条件　', '证据　', '障碍　', '下一步　',
                    ].join('\n\n'));
                    setFormError('');
                  }}
                >
                  填写交接模板
                </button>
              ) : null}
              <MarkdownEditor
                key={editorRevision}
                idPrefix="wb-note"
                ariaLabel="笔记 Markdown 编辑"
                textareaId="wb-note-content"
                readOnly={busy}
                rows={5}
                required
                invalid={Boolean(formError)}
                describedBy={formError ? 'wb-note-error' : undefined}
                placeholder="记录证明思路、Mathlib 引理提示、阻塞点或协作广播…"
                value={content}
                onChange={setContent}
              />
            </div>

            {formError ? (
              <p id="wb-note-error" className="field-error" role="alert">
                {formError}
              </p>
            ) : null}

            <div>
              <button type="submit" className="button button-small button-primary" disabled={busy || missingTarget}>
                {busy ? '发布中…' : '发布笔记'}
              </button>
            </div>
          </form>
        )}
      </section>

      <Modal
        open={Boolean(viewingNote)}
        onClose={() => setViewingNote(null)}
        title={viewingNote ? `笔记详情 #${viewingNote.note.note_id}` : '笔记详情'}
        size="md"
        footer={
          <button type="button" className="button button-small button-primary" onClick={() => setViewingNote(null)}>
            关闭
          </button>
        }
      >
        {viewingNote ? (
          <div className="stack" data-gap="sm">
            <div className="cluster" style={{ gap: 8 }}>
              <Badge tone={noteKindMeta(viewingNote.note.kind).tone}>
                {noteKindMeta(viewingNote.note.kind).label}
              </Badge>
              <strong>{viewingNote.note.author_member || viewingNote.note.author_role}</strong>
              <span className="hint wb-mono">{formatTimestamp(viewingNote.note.created_at)}</span>
              {viewingNote.note.node_id ? (
                <button
                  type="button"
                  className="wb-chip wb-chip-button wb-mono"
                  onClick={() => {
                    const targetNode = viewingNote.note.node_id!;
                    setViewingNote(null);
                    onJumpNode(targetNode);
                  }}
                >
                  节点 {viewingNote.note.node_id}
                </button>
              ) : null}
            </div>
            <MarkdownBody source={viewingNote.content} className="wb-note-body" />
          </div>
        ) : null}
      </Modal>
    </div>
  );
}
