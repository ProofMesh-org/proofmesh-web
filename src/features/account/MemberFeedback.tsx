import { useEffect, useState, type FormEvent } from 'react';
import { errorMessage } from '@/api/client';
import { commands, reads } from '@/api/endpoints';
import type { FeedbackCategory, FeedbackTicket } from '@/api/types';
import { Badge } from '@/components/ui';
import { feedbackCategories, feedbackStatuses } from '@/core/feedback';
import { formatDateTime } from '@/core/format';
import { isAbortError, useQuery } from '@/core/hooks';
import { useSessionAccess } from '@/core/session';

function normalizeCategory(value: string | null) {
  return value && Object.hasOwn(feedbackCategories, value) ? value as FeedbackCategory : 'general';
}

export function MemberFeedback({ category: initial }: { category: string | null }) {
  const { client } = useSessionAccess();
  const [category, setCategory] = useState(() => normalizeCategory(initial));
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [limit, setLimit] = useState('');
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState('');
  const feedback = useQuery({
    key: 'my-feedback',
    clearDataOnUnauthorized: true,
    fetcher: (signal) => reads.myFeedback(client, signal),
  });
  const quota = category === 'quota_increase';

  useEffect(() => {
    setCategory(normalizeCategory(initial));
    document.getElementById('member-feedback')?.focus();
  }, [initial]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !title.trim() || !body.trim()) return;
    setBusy(true);
    setError('');
    setSent(false);
    try {
      await commands.submitFeedback(client, {
        category, title: title.trim(), body: body.trim(),
        ...(quota && limit ? { requested_hourly_limit: Number(limit) } : {}),
      });
      setTitle('');
      setBody('');
      setLimit('');
      setSent(true);
      feedback.refresh();
    } catch (err) {
      if (!isAbortError(err)) setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card stack member-feedback" id="member-feedback" tabIndex={-1} aria-label="我的反馈">
      <h2>我的反馈</h2>
      <form className="stack" onSubmit={(event) => void submit(event)}>
        <div className="feedback-fields">
          <label>反馈类型
            <select className="input" value={category} onChange={(e) => setCategory(normalizeCategory(e.target.value))} disabled={busy}>
              {Object.entries(feedbackCategories).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
            </select>
          </label>
          {quota && <label>期望每小时配额（可选）
            <input className="input" type="number" min={1} max={1000000} step={1} value={limit} disabled={busy}
              onChange={(e) => setLimit(e.target.value)} />
          </label>}
        </div>
        <label>标题
          <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} required maxLength={160} disabled={busy} />
        </label>
        <label>详细说明
          <textarea className="input" value={body} onChange={(e) => setBody(e.target.value)} rows={4} maxLength={4000}
            required disabled={busy} placeholder="请说明用途或遇到的问题，请勿填写密码、令牌或设备码。" />
        </label>
        <div>
          <button className="button button-primary" disabled={busy || !title.trim() || !body.trim()} type="submit">
            {busy ? '提交中…' : '提交反馈'}
          </button>
        </div>
        {error && <p role="alert">{error}</p>}
        {sent && <p role="status">反馈已提交，请在处理进度中查看回复。</p>}
      </form>
      <div className="card-head">
        <h3>处理进度</h3>
        <button type="button" className="button button-small" onClick={feedback.refresh}
          disabled={feedback.loading}>刷新进度</button>
      </div>
      {feedback.error && <p role="alert">无法读取反馈。{errorMessage(feedback.error)}</p>}
      {feedback.data?.tickets.length === 0 && <p className="hint">还没有提交过反馈。</p>}
      {feedback.data?.tickets.map((ticket) => <FeedbackEntry key={ticket.ticket_id} ticket={ticket} />)}
    </section>
  );
}

function FeedbackEntry({ ticket }: { ticket: FeedbackTicket }) {
  const { status } = ticket;
  return (
    <article className="feedback-entry">
      <div className="card-head">
        <strong>{ticket.title}</strong>
        <Badge tone={status === 'approved' ? 'flesh' : status === 'rejected' ? 'pit' : 'muted'}>
          {feedbackStatuses[status]}
        </Badge>
      </div>
      <span className="hint">{feedbackCategories[ticket.category]} · 提交于 {formatDateTime(ticket.created_at)}</span>
      <p>{ticket.body}</p>
      {ticket.requested_hourly_limit != null && <p>申请每小时 {ticket.requested_hourly_limit} 题</p>}
      {ticket.admin_reply && <p><strong>管理员回复</strong>　{ticket.admin_reply}</p>}
      {ticket.granted_hourly_limit != null && <p>已批复每小时 {ticket.granted_hourly_limit} 题</p>}
    </article>
  );
}
