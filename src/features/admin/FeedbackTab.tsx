import { memo, useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { ApiError, errorMessage } from '@/api/client';
import { commands, reads } from '@/api/endpoints';
import type { AdminFeedbackPage, FeedbackQuery, FeedbackResolution, FeedbackTicket, PendingPlanner } from '@/api/types';
import { Badge, Pager, useToast } from '@/components/ui';
import { useUnsavedDraftGuard } from '@/core/chunkRecovery';
import { feedbackCategories, feedbackStatuses, MAX_PLANNER_QUOTA, validPlannerQuota } from '@/core/feedback';
import { useQuery } from '@/core/hooks';
import { useSessionAccess } from '@/core/session';
import { formatTimestamp } from './utils';

const PAGE = 10;
const FEEDBACK_STATUS_ENTRIES = Object.entries(feedbackStatuses);
const FEEDBACK_CATEGORY_ENTRIES = Object.entries(feedbackCategories);

function feedbackQueryKey(
  authEpoch: number,
  filters: FeedbackQuery,
  page: number,
  plannerPage: number,
): string {
  return `admin-feedback:${authEpoch}:${JSON.stringify(filters)}:${page}:${plannerPage}`;
}

interface ActionProps {
  write: (action: () => Promise<unknown>, success: string) => Promise<void>;
  locked: boolean;
}

export function FeedbackTab({ onRefreshOverview }: { onRefreshOverview: () => void }) {
  const { client, authEpoch } = useSessionAccess();
  const toast = useToast();
  const [filters, setFilters] = useState<FeedbackQuery>({});
  const [page, setPage] = useState(1);
  const [plannerPage, setPlannerPage] = useState(1);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const currentKey = feedbackQueryKey(authEpoch, filters, page, plannerPage);
  const query = useQuery({
    clearDataOnUnauthorized: true,
    key: currentKey,
    fetcher: (signal) => reads.adminFeedback(client, {
      ...filters, limit: PAGE, offset: (page - 1) * PAGE,
      planner_limit: PAGE, planner_offset: (plannerPage - 1) * PAGE,
    }, signal),
  });
  const { data, loading, refresh } = query;
  // Both queues share a request. Keep the unchanged queue's editors mounted
  // while its sibling pages, but only allow writes against a fresh response.
  const [previous, setPrevious] = useState<{
    authEpoch: number; filters: FeedbackQuery; page: number; plannerPage: number; data: AdminFeedbackPage;
  } | null>(null);
  const denied = query.error instanceof ApiError && query.error.unauthorized;
  useEffect(() => {
    if (data) setPrevious({ authEpoch, filters, page, plannerPage, data });
    else if (denied) setPrevious(null);
  }, [authEpoch, filters, page, plannerPage, data, denied]);
  const retained = !data && !denied && previous?.authEpoch === authEpoch && previous.filters === filters
    ? previous : null;
  const tickets = data?.tickets ?? (retained?.page === page ? retained.data.tickets : undefined);
  const planners = data?.provisional_planners ??
    (retained?.plannerPage === plannerPage ? retained.data.provisional_planners : undefined);
  const locked = busy || loading || !data || !!query.error;
  const lockedRef = useRef(locked);
  lockedRef.current = locked;
  const onRefreshOverviewRef = useRef(onRefreshOverview);
  onRefreshOverviewRef.current = onRefreshOverview;
  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;

  const pages = Math.max(1, Math.ceil((data?.total ?? 0) / PAGE));
  const plannerPages = Math.max(1, Math.ceil((data?.planner_total ?? 0) / PAGE));
  // Resolving the last item can remove the current page from either queue.
  useEffect(() => {
    if (!data) return;
    if (page > pages) setPage(pages);
    if (plannerPage > plannerPages) setPlannerPage(plannerPages);
  }, [data, page, pages, plannerPage, plannerPages]);

  const search = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    const form = new FormData(event.currentTarget);
    const nextFilters: FeedbackQuery = {
      status: form.get('status') as FeedbackQuery['status'],
      category: form.get('category') as FeedbackQuery['category'],
      member_id: String(form.get('member') ?? '').trim(),
      q: String(form.get('q') ?? '').trim(),
    };
    const nextKey = feedbackQueryKey(authEpoch, nextFilters, 1, 1);
    setFilters(nextFilters);
    setPage(1);
    setPlannerPage(1);
    setError('');
    if (nextKey === currentKey) {
      refresh();
    }
  };

  const write: ActionProps['write'] = useCallback(async (action, success) => {
    if (lockedRef.current) return;
    setBusy(true);
    setError('');
    try {
      await action();
      client.clearReadCache();
      onRefreshOverviewRef.current();
      refreshRef.current();
      toast.show(success, { tone: 'success' });
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 409) {
        setError(`记录已变更，请刷新列表并核对后重新处理。 ${errorMessage(caught)}`);
        refreshRef.current();
      } else {
        setError(errorMessage(caught));
      }
    } finally {
      setBusy(false);
    }
  }, [client, toast]);

  const provisionalPlanners = useMemo(
    () => (planners ?? []).filter((p) => p.audit_status === 'provisional'),
    [planners],
  );

  return (
    <div className="admin-panel">
      <section className="card admin-panel" aria-label="反馈工单">
        <div className="section-head">
          <h2>反馈工单</h2>
          <button type="button" className="button button-small" disabled={busy || loading} onClick={refresh}>
            刷新列表
          </button>
        </div>
        <form className="admin-gate-form feedback-filters" onSubmit={search}>
          <label className="field">
            <span className="field-label">工单状态</span>
            <select className="input" name="status">
              <option value="">全部状态</option>
              {FEEDBACK_STATUS_ENTRIES.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
            </select>
          </label>
          <label className="field">
            <span className="field-label">工单类型</span>
            <select className="input" name="category">
              <option value="">全部类型</option>
              {FEEDBACK_CATEGORY_ENTRIES.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
            </select>
          </label>
          <label className="field">
            <span className="field-label">成员 ID</span>
            <input className="input" name="member" maxLength={256} />
          </label>
          <label className="field">
            <span className="field-label">搜索标题或正文</span>
            <input className="input" name="q" type="search" maxLength={256} />
          </label>
          <button className="button button-small" disabled={busy}>筛选</button>
        </form>
        {busy && <p role="status">正在提交审核结果…</p>}
        {error && <p role="alert" className="field-error">{error}</p>}
        {query.error && <p role="alert" className="field-error">读取失败，暂停审核。{errorMessage(query.error)}</p>}
        {loading && <p role="status">正在读取工单和待后审成员…</p>}
        {tickets && (
          <>
            {!tickets.length && <p className="hint">没有符合条件的工单。</p>}
            {tickets.map((ticket) => (
              <Ticket key={JSON.stringify([ticket.ticket_id, ticket.profile_version])} ticket={ticket} locked={locked} write={write} />
            ))}
            {data && pages > 1 && <Pager page={page} pageCount={pages} pageSize={PAGE} total={data.total}
              onPage={(next) => { if (!busy) setPage(next); }} />}
          </>
        )}
      </section>
      {planners && (
        <section className="card admin-panel" aria-label="Planner 待后审">
          <h2>Planner 待后审</h2>
          {!planners.length && <p className="hint">暂无待后审成员。</p>}
          {provisionalPlanners.map((planner) => (
            <Planner key={JSON.stringify([planner.member_id, planner.profile_version, planner.applied_at])} planner={planner} locked={locked} write={write} />
          ))}
          {data && plannerPages > 1 && <Pager page={plannerPage} pageCount={plannerPages} pageSize={PAGE} total={data.planner_total}
            onPage={(next) => { if (!busy) setPlannerPage(next); }} />}
        </section>
      )}
    </div>
  );
}

const Ticket = memo(function Ticket({ ticket, locked, write }: ActionProps & { ticket: FeedbackTicket }) {
  const { client } = useSessionAccess();
  const [status, setStatus] = useState<FeedbackResolution['status']>('resolved');
  const [reply, setReply] = useState('');
  const [grant, setGrant] = useState('');
  const canGrant = status === 'approved' && ticket.category === 'quota_increase';
  const pending = ticket.status === 'pending';
  const invalidGrant = canGrant && grant !== '' && !validPlannerQuota(grant);
  useUnsavedDraftGuard(pending && Boolean(reply || (canGrant && grant)));
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!pending || invalidGrant || !reply.trim()) return;
    void write(() => commands.resolveFeedback(client, ticket.ticket_id, {
      status, admin_reply: reply.trim(),
      ...(canGrant && grant !== '' ? {
        grant_hourly_limit: Number(grant), expected_profile_version: ticket.profile_version,
      } : {}),
    }), '工单已处理');
  };

  return (
    <details className="admin-feedback-row">
      <summary>
        <Badge tone={pending ? 'pit' : 'muted'}>{feedbackStatuses[ticket.status]}</Badge>{' '}
        <strong>{ticket.title}</strong>
        <span className="hint"> · {feedbackCategories[ticket.category]} · {ticket.member_id} · {formatTimestamp(ticket.created_at)}</span>
      </summary>
      <p className="admin-feedback-body">{ticket.body}</p>
      {ticket.requested_hourly_limit != null && <p>申请上限为每小时 {ticket.requested_hourly_limit} 题</p>}
      {ticket.admin_reply && <p className="admin-feedback-body">管理员回复 · {ticket.admin_reply}</p>}
      {ticket.granted_hourly_limit != null && <p>已批上限为每小时 {ticket.granted_hourly_limit} 题</p>}
      {pending && (
        <form className="admin-gate-form" onSubmit={submit}>
          <label className="field">
            <span className="field-label">回复成员</span>
            <textarea className="input" maxLength={4000} value={reply} onChange={(e) => setReply(e.target.value)} disabled={locked} required />
          </label>
          <label className="field">
            <span className="field-label">处理结果</span>
            <select className="input" value={status} disabled={locked} onChange={(e) => setStatus(e.target.value as typeof status)}>
              <option value="resolved">已回复</option>
              <option value="approved">通过</option>
              <option value="rejected">驳回</option>
            </select>
          </label>
          {canGrant && (
            <label className="field">
              <span className="field-label">批复每小时上限（留空不修改，0 禁止建题）</span>
              <input className="input" type="number" min="0" max={MAX_PLANNER_QUOTA} step="1" value={grant}
                disabled={locked} onChange={(e) => setGrant(e.target.value)} />
            </label>
          )}
          {invalidGrant && <p role="alert">批复每小时上限请输入 0 到 {MAX_PLANNER_QUOTA} 之间的整数。</p>}
          <button className="button button-primary button-small" disabled={locked || invalidGrant || !reply.trim()}>
            {canGrant && grant !== '' ? '通过并更新配额' : '提交处理结果'}
          </button>
        </form>
      )}
    </details>
  );
});

const Planner = memo(function Planner({ planner, locked, write }: ActionProps & { planner: PendingPlanner }) {
  const { client } = useSessionAccess();
  const [hours, setHours] = useState('');
  const [note, setNote] = useState('');
  useUnsavedDraftGuard(Boolean(note || hours));
  const audit = (action: 'approve' | 'revoke') => {
    void write(() => commands.auditPlanner(client, {
      member_id: planner.member_id, action, expected_profile_version: planner.profile_version,
      ...(action === 'revoke' && hours !== '' ? { cooldown_hours: Number(hours) } : {}),
      ...(action === 'revoke' && note.trim() ? { review_note: note.trim() } : {}),
    }), action === 'approve' ? 'Planner 已转正' : 'Planner 权限已回收');
  };
  return (
    <article className="admin-feedback-row" aria-label={planner.member_id}>
      <div className="admin-op-row">
        <div className="admin-op-info">
          <strong>{planner.member_id} {planner.github_login && `· @${planner.github_login}`}</strong>
          <span className="hint">
            {formatTimestamp(planner.applied_at)} 开通 · 每小时 {planner.hourly_task_limit} 题
            （{planner.hourly_task_limit_overridden ? '个人上限' : '全局默认'}）
          </span>
          {planner.low_quality_split_count != null &&
            <span className="hint">低质量拆分举报记录 {planner.low_quality_split_count} 次</span>}
          {planner.reflector_rejection_count != null &&
            <span className="hint">语义探针拒绝 {planner.reflector_rejection_count} 次</span>}
          {planner.low_quality_split_penalty != null &&
            <span className="hint">拆题惩罚参数 {planner.low_quality_split_penalty}（用于计算返分）</span>}
        </div>
        <button type="button" className="button button-small button-primary" disabled={locked} onClick={() => audit('approve')}>
          审核通过（转正）
        </button>
      </div>
      <details>
        <summary>驳回并回收权限</summary>
        <p className="hint">回收后，包含 Planner 权限的凭据将失效，冷却期内不能重新申请。</p>
        <form className="admin-gate-form" onSubmit={(event) => { event.preventDefault(); audit('revoke'); }}>
          <label className="field">
            <span className="field-label">审核说明（可选）</span>
            <input className="input" maxLength={4000} value={note} disabled={locked} onChange={(e) => setNote(e.target.value)} />
          </label>
          <label className="field">
            <span className="field-label">冷却时长（小时，留空按站点默认值）</span>
            <input className="input" type="number" min="0" max="8760" step="1" value={hours}
              disabled={locked} onChange={(e) => setHours(e.target.value)} />
          </label>
          <button className="button button-small button-danger" disabled={locked}>确认回收权限</button>
        </form>
      </details>
    </article>
  );
});
