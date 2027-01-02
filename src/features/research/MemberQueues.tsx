import { memo, useRef } from 'react';
import { Link } from 'react-router-dom';
import { ApiError, errorMessage } from '@/api/client';
import { CopyButton } from '@/components/ui';
import { useQuery } from '@/core/hooks';
import { useSessionAccess } from '@/core/session';
import { readCollection, type ClaimableWork, type MemberCollection, type PendingDelivery } from './memberReads';
import { canReviewDelivery } from './projectAccess';
import { useResearchList } from './researchLists';
import { evidenceLabel, researchKindLabel, verificationLabel } from './verification';
import './MemberQueues.css';

function Identifier({ label, id }: { label: string; id: string }) {
  return (
    <div className="member-identifier">
      <code>{id}</code>
      <CopyButton text={id} label={label + ' ID ' + id} />
    </div>
  );
}

const WorkRow = memo(function WorkRow({
  work,
  locationState,
}: {
  work: ClaimableWork;
  locationState: unknown;
}) {
  return (
    <li>
      <strong><Link state={locationState} to={`/projects/${encodeURIComponent(work.project_id)}/work/${encodeURIComponent(work.work_id)}`}>{work.title}</Link></strong>
      <p>{work.bench_id} · {researchKindLabel(work.kind)} · 清单 {work.manifest_version}</p>
      <p>版本 {work.work_version} · 租约轮次 {work.lease_epoch}</p>
      {work.sources.length === 1 ? (
        <p>来源交付 <code>{work.sources[0].delivery_id}</code> · 版本 {work.sources[0].version}</p>
      ) : work.sources.length > 1 ? <p>来源交付 {work.sources.length} 份，详见工单详情</p> : null}
      <Identifier label="工作" id={work.work_id} />
    </li>
  );
});

const DeliveryRow = memo(function DeliveryRow({
  item,
  locationState,
}: {
  item: PendingDelivery;
  locationState: unknown;
}) {
  const session = useSessionAccess();
  const evidence = evidenceLabel(item.evidence_level);
  return (
    <li>
      <strong><Link state={locationState} to={`/projects/${encodeURIComponent(item.project_id)}/deliveries/${encodeURIComponent(item.delivery_id)}`}>{item.work_id} · 版本 {item.version}</Link></strong>
      <p>{item.bench_id} · {researchKindLabel(item.kind)} · 作者 {item.author_id}</p>
      <p>{evidence} · 复核状态：待复核 · 验证状态：{verificationLabel(item.verification_status)}</p>
      <p className="member-review-guidance">
        {session.memberId === item.author_id ? '你是作者，需他人复核。'
          : canReviewDelivery(session, item.author_id) ? '如已加入本项目，可查看原文后独立复核。'
            : '仅查看。复核需要项目成员身份和规划权限。'}
      </p>
      <Identifier label="交付" id={item.delivery_id} />
    </li>
  );
});

function Collection({
  projectId,
  kind,
  refreshToken = 0,
}: {
  projectId: string;
  kind: MemberCollection;
  refreshToken?: number;
}) {
  const { client, memberId, authEpoch } = useSessionAccess();
  const work = kind === 'work';
  const title = work ? '可认领工作' : '待复核交付';
  const { history, setHistory, listProps, moved, state } = useResearchList(title, projectId);
  const after = history.at(-1);
  const identityRef = useRef<{ authEpoch: number; memberId: string | null; hydrated: boolean; gen: number }>({
    authEpoch,
    memberId,
    hydrated: memberId !== null,
    gen: 0,
  });
  if (identityRef.current.authEpoch !== authEpoch) {
    identityRef.current = { authEpoch, memberId, hydrated: memberId !== null, gen: 0 };
  } else if (identityRef.current.memberId !== memberId) {
    if (!identityRef.current.hydrated && identityRef.current.memberId === null && memberId !== null) {
      identityRef.current = { authEpoch, memberId, hydrated: true, gen: identityRef.current.gen };
    } else {
      identityRef.current = { authEpoch, memberId, hydrated: true, gen: identityRef.current.gen + 1 };
    }
  }
  const { data, error, loading, refresh } = useQuery({
    clearOnAccessError: true,
    key: JSON.stringify([projectId, kind, after, refreshToken, authEpoch, identityRef.current.gen]),
    fetcher: (signal) => readCollection(client, signal, projectId, kind, after),
  });
  const next = data?.next;
  const restart = after ? () => setHistory([]) : refresh;
  const empty = after ? (work ? '本页已无工作' : '本页已无交付') : '暂无' + title;
  return (
    <section className="card member-queue" aria-label={title} aria-busy={loading}>
      <header className="cluster">
        <h2>{title}</h2>
        <button type="button" className="button button-small" disabled={loading} onClick={restart}>
          {after ? '刷新并返回首页' : '刷新'}
        </button>
      </header>
      <p className="hint">{work
        ? '这是上次读取时开放的工单。仅项目成员可申请，认领时还需通过调度检查。'
        : '人工复核与可信验证分别记录。复核通过不会改变验证结论。'}</p>
      {moved && <p role="status">原条目已移出当前队列，请查看更新后的列表。</p>}
      {error ? (
        <div className="stack" role="alert">
          <p>{error instanceof ApiError && error.status === 404 ? '队列不存在或当前身份无权查看。' : errorMessage(error)}</p>
          <button type="button" className="button button-small" disabled={loading} onClick={refresh}>
            {loading ? '重试中…' : '重试'}
          </button>
        </div>
      ) : loading || !data ? (
        <p role="status">正在读取{title}…</p>
      ) : data.rows.length === 0 ? (
        <p role="status">{empty}</p>
      ) : (
        <ul {...listProps} tabIndex={0} aria-label={title + '滚动列表'}>
          {data.kind === 'work'
            ? data.rows.map((work) => <WorkRow key={work.work_id} work={work} locationState={state} />)
            : data.rows.map((item) => <DeliveryRow key={item.delivery_id} item={item} locationState={state} />)}
        </ul>
      )}
      {(after || next) && (
        <footer className="cluster">
          <span aria-live="polite">第 {history.length + 1} 页</span>
          <button type="button" className="button button-small" disabled={!after || loading}
            onClick={() => setHistory(history.slice(0, -1))}>
            上一页
          </button>
          <button type="button" className="button button-small" disabled={!next || loading || !!error}
            onClick={() => next && setHistory([...history, next])}>
            下一页
          </button>
        </footer>
      )}
    </section>
  );
}

export function MemberQueues({
  projectId,
  refreshToken = 0,
}: {
  projectId: string;
  refreshToken?: number;
}) {
  return (
    <div className="member-queues">
      <Collection projectId={projectId} kind="work" refreshToken={refreshToken} />
      <Collection projectId={projectId} kind="deliveries" refreshToken={refreshToken} />
    </div>
  );
}
