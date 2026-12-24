/* Sub-tab 3: Task notes & planner broadcasts timeline + composer. */

import { useEffect, useState, type FormEvent } from 'react';
import { ApiError, errorMessage } from '@/api/client';
import { commands, mcpToolResult } from '@/api/endpoints';
import type { TaskDetail, TaskNotesResponse, TaskNote } from '@/api/types';
import { Badge, useToast } from '@/components/ui';
import { MarkdownBody, MarkdownEditor } from '@/components/MarkdownPreview';
import type { QueryResult } from '@/core/hooks';
import { useSession } from '@/core/session';
import {
  NOTE_KIND_OPTIONS,
  formatTimestamp,
  isVerifierOnlyRoles,
  noteKindMeta,
  stripUntrustedDelimiter,
} from './utils';

export interface NotesTabProps {
  task: TaskDetail;
  query: QueryResult<TaskNotesResponse | TaskNote[]>;
  onJumpNode: (nodeId: string) => void;
  onNotePosted: () => void;
  onBrowseHistory: () => void;
  onLatestRecords: () => void;
  onLoadMoreHistory: (cursor: number) => void;
  historyMode: boolean;
  onCountChange: (count: number) => void;
}

export function NotesTab({ task, query, onJumpNode, onNotePosted, onBrowseHistory, onLatestRecords, onLoadMoreHistory, historyMode, onCountChange }: NotesTabProps) {
  const { client, connected, isPlanner, isAdmin, roles, rolesReady } = useSession();
  const toast = useToast();

  const { data, error, loading, refresh } = query;
  const fetchedNotes = (Array.isArray(data) ? data : data?.notes) ?? task.recent_notes ?? [];
  const [historyRows, setHistoryRows] = useState<TaskNote[]>([]);
  useEffect(() => { setHistoryRows([]); }, [task.task_id]);
  useEffect(() => {
    if (!historyMode || !data) return;
    const page = Array.isArray(data) ? data : data.notes;
    const pageDelimiter = Array.isArray(data) ? task.untrusted_data_delimiter : data.untrusted_data_delimiter ?? task.untrusted_data_delimiter;
    setHistoryRows((current) => {
      const byId = new Map(current.map((note) => [String(note.note_id), note]));
      for (const note of page) {
        // Delimiters are per-response random values, so unwrap each page before merging it.
        byId.set(String(note.note_id), { ...note, content: stripUntrustedDelimiter(note.content, pageDelimiter) });
      }
      return [...byId.values()];
    });
  }, [data, historyMode, task.task_id, task.untrusted_data_delimiter]);
  const notes = historyMode ? historyRows : fetchedNotes;
  useEffect(() => { onCountChange(notes.length); }, [notes.length, onCountChange]);
  const delimiter = Array.isArray(data) ? task.untrusted_data_delimiter : data?.untrusted_data_delimiter ?? task.untrusted_data_delimiter;
  const canPost = connected && rolesReady && !isVerifierOnlyRoles(roles);
  const canBroadcast = isPlanner || isAdmin;

  const [kind, setKind] = useState('proof_idea');
  const [nodeId, setNodeId] = useState('');
  const [content, setContent] = useState('');
  const [editorRevision, setEditorRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState('');

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canPost || busy) return;
    const trimmed = content.trim();
    if (!trimmed) {
      setFormError('请输入笔记内容');
      return;
    }
    setBusy(true);
    setFormError('');
    try {
      try {
        await commands.postNote(client, task.task_id, {
          kind,
          node_id: nodeId || null,
          content: trimmed,
        });
      } catch (postError) {
        if (!(postError instanceof ApiError) || ![404, 405].includes(postError.status)) {
          throw postError;
        }
        const reply = await commands.callMcpTool(client, 'task_notes', {
          action: 'post',
          task_id: task.task_id,
          kind,
          content: trimmed,
          ...(nodeId ? { node_id: nodeId } : {}),
        });
        mcpToolResult(reply);
      }
      setContent('');
      setEditorRevision((value) => value + 1);
      setNodeId('');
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
          <h2>{data ? `时间线（${notes.length}）` : '时间线'}</h2>
          <button type="button" className="button button-small button-quiet" onClick={refresh} disabled={loading}>
            {loading ? '刷新中…' : '刷新'}
          </button>
          {historyMode ? (
            <button type="button" className="button button-small button-quiet" onClick={onLatestRecords}>返回最新记录</button>
          ) : (
            <button type="button" className="button button-small button-quiet" onClick={() => { setHistoryRows([]); onBrowseHistory(); }}>从最早记录浏览</button>
          )}
        </div>

        {error ? (
          <div className="empty-state" role="alert">
            <p>读取笔记失败：{errorMessage(error)}</p>
            <button type="button" className="button button-small" onClick={refresh}>
              重试
            </button>
          </div>
        ) : null}
        {historyMode && fetchedNotes.length >= 50 && !error ? (
          <button type="button" className="button button-small button-quiet" disabled={loading} onClick={() => {
            const lastId = Number(historyRows[historyRows.length - 1]?.note_id);
            if (Number.isSafeInteger(lastId) && lastId >= 0) onLoadMoreHistory(lastId);
          }}>
            {loading ? '读取中…' : '继续读取记录'}
          </button>
        ) : null}
        {!data && notes.length > 0 ? <p className="hint">仅显示任务摘要中的近期笔记。</p> : null}
        {data && notes.length === 0 ? (
          <div className="empty">该任务暂无笔记或规划广播。</div>
        ) : null}
        {notes.length > 0 ? (
          <ol className="wb-timeline">
            {notes.map((note) => {
              const kindMeta = noteKindMeta(note.kind);
              return (
                <li key={String(note.note_id)} className="wb-timeline-item">
                  <div className="wb-timeline-head">
                    <div className="cluster" style={{ gap: 6 }}>
                      <Badge tone={kindMeta.tone}>{kindMeta.label}</Badge>
                      {note.authority === 'planner' ? <Badge tone="flesh">权威广播</Badge> : null}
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
                  <MarkdownBody source={historyMode ? note.content : stripUntrustedDelimiter(note.content, delimiter)} className="wb-note-body" />
                </li>
              );
            })}
          </ol>
        ) : null}
      </section>

      <section className="card stack" aria-label="发布新笔记">
        <div className="section-head">
          <h2>发布新笔记</h2>
        </div>

        {!canPost ? (
          <p className="hint">登录后（且非仅 Verifier 身份）可向当前任务发布思路、阻塞反馈或提问。</p>
        ) : (
          <form className="stack" onSubmit={(event) => void submit(event)}>
            <div className="field">
              <label className="field-label" htmlFor="wb-note-kind">
                笔记类型
              </label>
              <select
                id="wb-note-kind"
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
              <select
                id="wb-note-node"
                className="select"
                value={nodeId}
                onChange={(event) => setNodeId(event.target.value)}
              >
                <option value="">整个任务（不绑定特定节点）</option>
                {(task.nodes ?? []).map((node) => (
                  <option key={node.node_id} value={node.node_id}>
                    {node.node_id} ({node.status})
                  </option>
                ))}
              </select>
            </div>

            <div className="field">
              <label className="field-label" htmlFor="wb-note-content">
                内容 *
              </label>
              <MarkdownEditor
                key={editorRevision}
                idPrefix="wb-note"
                ariaLabel="笔记 Markdown 编辑"
                textareaId="wb-note-content"
                rows={5}
                required
                placeholder="记录证明思路、Mathlib 引理提示、阻塞点或协作广播…"
                value={content}
                onChange={setContent}
              />
            </div>

            {formError ? (
              <p className="field-error" role="alert">
                {formError}
              </p>
            ) : null}

            <div>
              <button type="submit" className="button button-small button-primary" disabled={busy}>
                {busy ? '发布中…' : '发布笔记'}
              </button>
            </div>
          </form>
        )}
      </section>
    </div>
  );
}
