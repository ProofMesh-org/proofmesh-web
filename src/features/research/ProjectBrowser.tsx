/* Public project reads share the member views. The embedded editors
 * independently gate every write on the current role and fresh detail. */

import { memo, useMemo } from 'react';
import { Link } from 'react-router-dom';
import { ApiError, errorMessage } from '@/api/client';
import { Badge, type BadgeTone } from '@/components/ui';
import { formatClock } from '@/core/format';
import { useQuery } from '@/core/hooks';
import { useSessionAccess } from '@/core/session';
import {
  readDeliveryDetail,
  readDeliveryList,
  readWorkDetail,
  readWorkList,
  type DeliveryDetail,
  type DeliverySummary,
  type WorkDetail,
  type WorkSummary,
} from './memberReads';
import { DeliveryReviewControls, WorkActionControls } from './ProjectWorkbenchControls';
import { useResearchDetail } from './researchDetail';
import { ResearchFinder, useResearchList, useResearchOrigin } from './researchLists';
import { evidenceLabel, researchKindLabel, verificationLabel } from './verification';
import './ProjectBrowser.css';
export { evidenceLabel, researchKindLabel };

export function workStatusLabel(status: string): string {
  switch (status) {
    case 'OPEN': return '开放';
    case 'LEASED': return '进行中';
    case 'SUBMITTED': return '已提交';
    case 'ACCEPTED': return '已接受';
    case 'NEEDS_REVISION': return '需修订';
    default: return status;
  }
}

function workStatusTone(status: string): BadgeTone {
  if (status === 'ACCEPTED') return 'skin';
  if (status === 'OPEN') return 'flesh';
  if (status === 'LEASED' || status === 'SUBMITTED') return 'pit';
  return 'muted';
}

export function reviewStatusLabel(status: string): string {
  switch (status) {
    case 'pending': return '待复核';
    case 'accepted': return '已通过';
    case 'needs_revision': return '需修订';
    default: return status;
  }
}

function reviewStatusTone(status: string): BadgeTone {
  if (status === 'accepted') return 'skin';
  if (status === 'pending') return 'pit';
  return 'flesh';
}

function eventKindLabel(kind: string): string {
  switch (kind) {
    case 'created':
    case 'work.created': return '创建工单';
    case 'claimed':
    case 'work.claimed': return '认领工单';
    case 'submitted':
    case 'delivery.submitted': return '提交交付';
    case 'reviewed':
    case 'delivery.reviewed': return '复核交付';
    case 'released':
    case 'work.released': return '释放租约';
    case 'expired':
    case 'work.expired': return '租约到期';
    case 'paused':
    case 'work.paused': return '暂停工单';
    case 'resumed':
    case 'work.resumed': return '恢复工单';
    default: return kind;
  }
}

function runnerStateLabel(state: string): string {
  switch (state) {
    case 'pending_dispatch': return '待派发';
    case 'dispatched': return '复算中';
    case 'completed': return '已完成';
    case 'failed': return '失败';
    default: return state;
  }
}

function runnerOutcomeLabel(outcome: string): string {
  switch (outcome) {
    case 'passed': return '通过';
    case 'matched': return '一致';
    case 'failed': return '未通过';
    case 'mismatch': return '不一致';
    case 'error': return '执行异常';
    default: return outcome;
  }
}

export function workPath(projectId: string, workId: string): string {
  return `/projects/${encodeURIComponent(projectId)}/work/${encodeURIComponent(workId)}`;
}

export function deliveryPath(projectId: string, deliveryId: string): string {
  return `/projects/${encodeURIComponent(projectId)}/deliveries/${encodeURIComponent(deliveryId)}`;
}

function stamp(value: unknown): string {
  if (typeof value === 'number' && Number.isFinite(value)) return formatClock(value);
  if (typeof value === 'string' && value.trim()) {
    const numeric = Number(value);
    return Number.isFinite(numeric) && /^\d+(\.\d+)?$/.test(value.trim()) ? formatClock(numeric) : value;
  }
  return '—';
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null;
}

function fieldText(value: unknown): string {
  if (typeof value === 'string' && value.trim()) return value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return '—';
}

function ListError({
  error,
  loading,
  retry,
  what,
}: {
  error: Error;
  loading: boolean;
  retry: () => void;
  what: string;
}) {
  const status = error instanceof ApiError ? error.status : null;
  return (
    <div className="stack" role="alert" data-gap="xs">
      <p>
        {status === 404
          ? `${what}不存在，或当前账号无权查看。`
          : status === 401 || status === 403
            ? `${what}读取被拒绝（HTTP ${status}）：公开项目对访客只读开放，请确认会话状态后重试。`
            : errorMessage(error)}
      </p>
      <div className="cluster">
        <button type="button" className="button button-small" disabled={loading} onClick={retry}>
          {loading ? '重试中…' : '重试'}
        </button>
      </div>
    </div>
  );
}

const WorkRow = memo(function WorkRow({ projectId, work }: { projectId: string; work: WorkSummary }) {
  const state = useResearchOrigin();
  return (
    <li>
      <div className="cluster project-browser-row-head">
        <strong>
          <Link state={state} to={workPath(projectId, work.work_id)}>{work.title}</Link>
        </strong>
        <Badge tone={workStatusTone(work.status)}>{workStatusLabel(work.status)}</Badge>
      </div>
      <p>{work.bench_id} · {researchKindLabel(work.kind)} · 清单 {work.manifest_version}</p>
      <p>
        工作版本 {work.work_version} · 租约轮次 {work.lease_epoch} · {work.claimable && work.enabled && work.status === 'OPEN' ? '项目成员可申请，需通过调度检查' : '当前不可认领'}
      </p>
      <p className="hint">
        工单 ID <code>{work.work_id}</code> · {verificationLabel(work.verification_status)}
      </p>
      {work.sources.length === 1 ? (
        <p className="hint">来源交付 {work.sources[0].delivery_id} · 版本 {work.sources[0].version}</p>
      ) : work.sources.length > 1 ? <p className="hint">来源交付 {work.sources.length} 份，详见工单详情</p> : null}
      {work.delivery_id ? (
        <p className="hint">
          当前交付 <Link state={state} to={deliveryPath(projectId, work.delivery_id)}>{work.delivery_id}</Link>
        </p>
      ) : null}
      <p>
        <Link className="button button-small button-quiet" state={state} to={workPath(projectId, work.work_id)}>
          查看工单详情
        </Link>
      </p>
    </li>
  );
});

const DeliveryRow = memo(function DeliveryRow({ projectId, item }: { projectId: string; item: DeliverySummary }) {
  const state = useResearchOrigin();
  return (
    <li>
      <div className="cluster project-browser-row-head">
        <strong>
          <Link state={state} to={deliveryPath(projectId, item.delivery_id)}>
            {item.work_id} · 版本 {item.version}
          </Link>
        </strong>
        <Badge tone={reviewStatusTone(item.review_status)}>{reviewStatusLabel(item.review_status)}</Badge>
      </div>
      <p>{item.bench_id} · {researchKindLabel(item.kind)} · 作者 {item.author_id}</p>
      <p>{evidenceLabel(item.evidence_level)} · {verificationLabel(item.verification_status)}</p>
      <p className="hint">
        交付 ID <code>{item.delivery_id}</code> · {item.is_current ? '当前版本' : '历史版本'}
      </p>
      <p>
        <Link className="button button-small button-quiet" state={state} to={deliveryPath(projectId, item.delivery_id)}>
          查看交付详情
        </Link>
      </p>
    </li>
  );
});

function WorkBrowser({ projectId, refreshToken = 0 }: { projectId: string; refreshToken?: number }) {
  const { client, authEpoch } = useSessionAccess();
  const list = useResearchList('工单', projectId);
  const { history, setHistory } = list;
  const after = history.at(-1);
  const { data, error, loading, refresh } = useQuery({
    clearOnAccessError: true,
    key: JSON.stringify(['browser-work', projectId, after ?? null, authEpoch, refreshToken]),
    fetcher: (signal) => readWorkList(client, signal, projectId, after),
  });
  const next = data?.next_after;
  const rows = data?.items.filter((work) => list.matches(work.title, work.work_id)) ?? [];
  const restart = after ? () => setHistory([]) : refresh;
  return (
    <section className="card member-queue" aria-label="工单列表" aria-busy={loading}>
      <header className="cluster">
        <h2>工单</h2>
        <button type="button" className="button button-small" disabled={loading} onClick={restart}>
          {after ? '刷新并返回首页' : '刷新'}
        </button>
      </header>
      <ResearchFinder kind="工单" list={list} path={(id) => workPath(projectId, id)} />
      {error ? (
        <ListError error={error} loading={loading} retry={refresh} what="工单列表" />
      ) : loading || !data ? (
        <p role="status">正在读取工单…</p>
      ) : data.items.length === 0 ? (
        <p role="status">{after ? '本页已无工单' : '暂无可浏览的工单'}</p>
      ) : rows.length === 0 ? (
        <p role="status">本页没有匹配的工单。</p>
      ) : (
        <ul {...list.listProps} tabIndex={0} aria-label="工单滚动列表">
          {rows.map((work) => (
            <WorkRow key={work.work_id} projectId={projectId} work={work} />
          ))}
        </ul>
      )}
      {(after || next) && (
        <footer className="cluster">
          <span aria-live="polite">第 {history.length + 1} 页</span>
          <button
            type="button"
            className="button button-small"
            disabled={!after || loading}
            onClick={() => setHistory(history.slice(0, -1))}
          >
            上一页
          </button>
          <button
            type="button"
            className="button button-small"
            disabled={!next || loading || !!error}
            onClick={() => next && setHistory([...history, next])}
          >
            下一页
          </button>
        </footer>
      )}
    </section>
  );
}

function VerificationGuide() {
  return (
    <details className="verification-guide hint">
      <summary>验证状态说明</summary>
      <p><code>pending</code> 作业正在等待验证，暂时没有结论。</p>
      <p><code>completed + verified</code> 可信验证通过，证明可以进入正式证明链。</p>
      <p><code>completed + unverified</code> 作业已完成，但未获可信确认。尚无验证作业时也会显示 <code>unverified</code>。</p>
      <p><code>exhausted</code> 重试次数已用尽，未得到证明结论。</p>
      <p><code>infra_fault</code> 验证环境或资源出现问题，无法判断证明是否通过。</p>
      <p>草稿验证始终为 <code>untrusted</code>，即使编译通过也不会提交或签署正式证明。</p>
    </details>
  );
}

function DeliveryBrowser({ projectId, refreshToken = 0 }: { projectId: string; refreshToken?: number }) {
  const { client, authEpoch } = useSessionAccess();
  const list = useResearchList('交付', projectId);
  const { history, setHistory } = list;
  const after = history.at(-1);
  const { data, error, loading, refresh } = useQuery({
    clearOnAccessError: true,
    key: JSON.stringify(['browser-deliveries', projectId, after ?? null, authEpoch, refreshToken]),
    fetcher: (signal) => readDeliveryList(client, signal, projectId, after),
  });
  const sortedDeliveries = useMemo(
    () =>
      data
        ? data.items
            .map((item, index) => ({ item, index }))
            .sort((a, b) => Number(Boolean(b.item.is_current)) - Number(Boolean(a.item.is_current)) || a.index - b.index)
            .map(({ item }) => item)
        : [],
    [data],
  );
  const next = data?.next_after;
  const rows = sortedDeliveries.filter((item) => list.matches(item.delivery_id, item.work_id, item.author_id));
  const restart = after ? () => setHistory([]) : refresh;
  return (
    <section className="card member-queue" aria-label="交付列表" aria-busy={loading}>
      <header className="cluster">
        <h2>交付记录</h2>
        <button type="button" className="button button-small" disabled={loading} onClick={restart}>
          {after ? '刷新并返回首页' : '刷新'}
        </button>
      </header>
      <VerificationGuide />
      <ResearchFinder kind="交付" list={list} path={(id) => deliveryPath(projectId, id)} />
      {error ? (
        <ListError error={error} loading={loading} retry={refresh} what="交付列表" />
      ) : loading || !data ? (
        <p role="status">正在读取交付记录…</p>
      ) : data.items.length === 0 ? (
        <p role="status">{after ? '本页已无交付' : '暂无交付记录'}</p>
      ) : rows.length === 0 ? (
        <p role="status">本页没有匹配的交付。</p>
      ) : (
        <ul {...list.listProps} tabIndex={0} aria-label="交付记录滚动列表">
          {rows.map((item) => (
            <DeliveryRow key={item.delivery_id} projectId={projectId} item={item} />
          ))}
        </ul>
      )}
      {(after || next) && (
        <footer className="cluster">
          <span aria-live="polite">第 {history.length + 1} 页</span>
          <button
            type="button"
            className="button button-small"
            disabled={!after || loading}
            onClick={() => setHistory(history.slice(0, -1))}
          >
            上一页
          </button>
          <button
            type="button"
            className="button button-small"
            disabled={!next || loading || !!error}
            onClick={() => next && setHistory([...history, next])}
          >
            下一页
          </button>
        </footer>
      )}
    </section>
  );
}

export function ProjectBrowser({
  projectId,
  refreshToken = 0,
}: {
  projectId: string;
  refreshToken?: number;
}) {
  return (
    <div className="member-queues project-browser" aria-label="项目进度">
      <WorkBrowser projectId={projectId} refreshToken={refreshToken} />
      <DeliveryBrowser projectId={projectId} refreshToken={refreshToken} />
    </div>
  );
}

/* ------------------------------ detail views ---------------------------- */

function DetailFailure({
  error,
  loading,
  retry,
  what,
}: {
  error: Error;
  loading: boolean;
  retry: () => void;
  what: string;
}) {
  const status = error instanceof ApiError ? error.status : null;
  const heading =
    status === 404
      ? `${what}不存在或无权查看`
      : status === 401
        ? '读取身份已失效'
        : status === 403
          ? '当前身份无权查看'
          : '读取失败';
  return (
    <section className="card" role="alert">
      <h2>{heading}</h2>
      <p>
        {status === 404
          ? '该资源不存在，或所属项目为私有且当前账号不是项目成员（服务端统一返回 404，不泄露项目是否存在）。'
          : errorMessage(error)}
      </p>
      <button type="button" className="button button-small" disabled={loading} onClick={retry}>
        {loading ? '重试中…' : '重新读取'}
      </button>
    </section>
  );
}

export function WorkDetailView({ projectId, workId, stale = false }: { projectId: string; workId: string; stale?: boolean }) {
  const session = useSessionAccess();
  const state = useResearchOrigin();
  const { data, error, loading, refresh } = useResearchDetail<WorkDetail>({
    key: JSON.stringify(['work-detail', projectId, workId, session.authEpoch]),
    fetcher: (signal) => readWorkDetail(session.client, signal, projectId, workId),
  }, 'work');
  const specJson = useMemo(() => (data ? JSON.stringify(data.spec ?? null, null, 2) : ''), [data?.spec, Boolean(data)]);
  const manifestJson = useMemo(
    () => (data && data.manifest !== undefined ? JSON.stringify(data.manifest, null, 2) : null),
    [data?.manifest, Boolean(data)],
  );
  if (error && !data) {
    return <DetailFailure error={error} loading={loading} retry={refresh} what="工单" />;
  }
  if (!data) return <p role="status">正在读取工单详情…</p>;
  return (
    <article className="card project-detail" aria-label="工单详情">
      {error && <StaleDetail error={error} loading={loading} retry={refresh} what="工单" />}
      <div className="cluster project-browser-row-head">
        <h2>{data.title}</h2>
        <Badge tone={workStatusTone(data.status)}>{workStatusLabel(data.status)}</Badge>
      </div>
      <p className="hint">工单 ID <code>{data.work_id}</code> · 项目 <code>{data.project_id}</code></p>
      <dl className="project-detail-grid">
        <dt>类型</dt>
        <dd>{researchKindLabel(data.kind)}</dd>
        <dt>研究台</dt>
        <dd>{data.bench_id} · 清单 {data.manifest_version}</dd>
        <dt>工作版本</dt>
        <dd>{data.work_version}</dd>
        <dt>租约轮次</dt>
        <dd>{data.lease_epoch}</dd>
        <dt>启用状态</dt>
        <dd>{data.enabled ? '已启用' : '已停用'}</dd>
        <dt>持有者</dt>
        <dd>{fieldText(data.holder_id)}</dd>
        <dt>租约到期</dt>
        <dd>{data.expires_at === null ? '—' : stamp(data.expires_at)}</dd>
        <dt>验证状态</dt>
        <dd>{verificationLabel(data.verification_status)}</dd>
        <dt>当前交付</dt>
        <dd>
          {data.delivery_id ? (
            <Link state={state} to={deliveryPath(projectId, data.delivery_id)}>{data.delivery_id}</Link>
          ) : (
            '—'
          )}
        </dd>
      </dl>
      <VerificationGuide />
      {data.sources.length > 0 ? (
        <section className="stack project-detail-section" data-gap="xs" aria-label="来源交付">
          <h3>来源交付（{data.sources.length}）</h3>
          {data.sources.map((source) => (
            <div key={JSON.stringify([source.delivery_id, source.version])}>
              <p>
                <Link state={state} to={deliveryPath(projectId, source.delivery_id)}>{source.delivery_id}</Link>
                {' '}· 版本 {source.version} · {evidenceLabel(fieldText(source.evidence_level))} ·{' '}
                {reviewStatusLabel(fieldText(source.review_status))}
              </p>
              <p className="hint">
                来源工单 {fieldText(source.work_id)} · 复核者 {fieldText(source.reviewer_id)} · 验证状态{' '}
                {verificationLabel(fieldText(source.verification_status))}
              </p>
              <p className="hint">内容摘要 <code>{fieldText(source.content_sha256)}</code></p>
            </div>
          ))}
        </section>
      ) : null}
      <WorkActionControls work={data} onUpdated={refresh} stale={stale || loading || Boolean(error)} />
      <details className="project-detail-section">
        <summary>查看工单规格原始 JSON</summary>
        <pre className="project-json" style={{ marginTop: 8 }}>{specJson}</pre>
      </details>
      {manifestJson !== null ? (
        <details className="project-detail-section">
          <summary>查看锁定的研究台清单原始 JSON</summary>
          <pre className="project-json" style={{ marginTop: 8 }}>{manifestJson}</pre>
        </details>
      ) : null}
      <details className="project-detail-section" data-empty={data.events.length === 0 ? 'true' : undefined}>
        <summary>查看事件历史（{data.events.length} 条）</summary>
        {data.events.length === 0 ? (
          <p className="hint" style={{ marginTop: 8 }}>暂无事件记录。</p>
        ) : (
          <ol className="project-event-list" tabIndex={0} aria-label="工单事件历史" style={{ marginTop: 8 }}>
            {data.events.map((event, index) => {
              const eventDeliveryId = nonEmptyString(event.delivery_id);
              return (
                <li key={String(event.event_id ?? index)}>
                  <strong>{eventKindLabel(fieldText(event.event_kind))}</strong>
                  {' '}· 执行者 {fieldText(event.actor_id)}
                  {' '}· 版本 {fieldText(event.work_version)}
                  {' '}· 轮次 {fieldText(event.lease_epoch)}
                  {eventDeliveryId ? (
                    <>
                      {' '}· 交付{' '}
                      <Link state={state} to={deliveryPath(projectId, eventDeliveryId)}>
                        {eventDeliveryId}
                      </Link>
                    </>
                  ) : null}
                  {' '}· {stamp(event.created_at)}
                </li>
              );
            })}
          </ol>
        )}
      </details>
    </article>
  );
}

function StaleDetail(props: Parameters<typeof DetailFailure>[0]) {
  return (
    <div className="stack" data-gap="xs">
      <p role="status">{props.what}刷新失败。已保留当前输入和上次读取的数据，重新读取成功前暂停写入。</p>
      <DetailFailure {...props} />
    </div>
  );
}

export function DeliveryDetailView({ projectId, deliveryId, stale = false }: { projectId: string; deliveryId: string; stale?: boolean }) {
  const session = useSessionAccess();
  const state = useResearchOrigin();
  const { data, error, loading, refresh } = useResearchDetail<DeliveryDetail>({
    key: JSON.stringify(['delivery-detail', projectId, deliveryId, session.authEpoch]),
    fetcher: (signal) => readDeliveryDetail(session.client, signal, projectId, deliveryId),
  }, 'delivery');
  if (error && !data) {
    return <DetailFailure error={error} loading={loading} retry={refresh} what="交付" />;
  }
  if (!data) return <p role="status">正在读取交付详情…</p>;
  return (
    <article className="card project-detail" aria-label="交付详情">
      {error && <StaleDetail error={error} loading={loading} retry={refresh} what="交付" />}
      <div className="cluster project-browser-row-head">
        <h2>交付 {data.delivery_id}</h2>
        <Badge tone={reviewStatusTone(data.review_status)}>{reviewStatusLabel(data.review_status)}</Badge>
      </div>
      <p className="hint">
        项目 <code>{data.project_id}</code> · 工单{' '}
        <Link state={state} to={workPath(projectId, data.work_id)}>{data.work_id}</Link>
      </p>
      <dl className="project-detail-grid">
        <dt>版本</dt>
        <dd>{data.version}</dd>
        <dt>作者</dt>
        <dd>{data.author_id}</dd>
        <dt>类型</dt>
        <dd>{researchKindLabel(data.kind)}</dd>
        <dt>研究台</dt>
        <dd>{data.bench_id} · 清单 {data.manifest_version}</dd>
        <dt>证据等级</dt>
        <dd>{evidenceLabel(data.evidence_level)}</dd>
        <dt>复核状态</dt>
        <dd>{reviewStatusLabel(data.review_status)}</dd>
        <dt>复核者</dt>
        <dd>{fieldText(data.reviewer_id)}</dd>
        <dt>复核说明</dt>
        <dd>{fieldText(data.review_note)}</dd>
        {data.runner && (
          <>
            <dt>实验复核方式</dt>
            <dd>
              {data.runner.mode === 'manual' ? '仅人工复核' : (
                <>
                  {`自动复算 · 派发状态 ${runnerStateLabel(data.runner.state)}${data.runner.outcome ? ` · 结果 ${runnerOutcomeLabel(data.runner.outcome)}` : ''}`}
                  {data.runner.state === 'pending_dispatch' || data.runner.state === 'dispatched' ? (
                    <p className="hint">
                      等待复算结果，请稍后刷新。{' '}
                      <button type="button" className="button button-small" disabled={loading} onClick={refresh}>
                        刷新复算状态
                      </button>
                    </p>
                  ) : (
                    <p className="hint">
                      {data.runner.state === 'completed'
                        ? '请核对复算结果与报告。复算成功仍需独立复核。'
                        : '复算未完成，请联系规划者核对工单规格和通道。'}
                    </p>
                  )}
                </>
              )}
            </dd>
          </>
        )}
        <dt>验证状态</dt>
        <dd>{verificationLabel(data.verification_status)}</dd>
        <dt>租约轮次</dt>
        <dd>{data.lease_epoch}</dd>
        <dt>请求 ID</dt>
        <dd><code>{data.request_id}</code></dd>
        <dt>内容摘要（SHA-256）</dt>
        <dd><code>{data.content_sha256}</code></dd>
        <dt>输入指纹</dt>
        <dd><code>{data.input_fingerprint}</code></dd>
        <dt>配置摘要</dt>
        <dd><code>{data.config_sha256}</code></dd>
      </dl>
      <VerificationGuide />
      <section className="stack project-detail-section" data-gap="xs">
        <h3>报告原文</h3>
        <pre className="project-delivery-content">{data.content}</pre>
      </section>
      <DeliveryReviewControls
        key={JSON.stringify([data.delivery_id, data.version, data.content_sha256, data.author_id])}
        delivery={data}
        onReviewed={refresh}
        stale={stale || loading || Boolean(error)}
      />
    </article>
  );
}
