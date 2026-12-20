import { useState } from 'react';
import { errorMessage } from '@/api/client';
import { CopyButton } from '@/components/CopyButton';
import { useQuery } from '@/core/hooks';
import { useSession } from '@/core/session';
import { readCollection, type ClaimableWork, type MemberCollection, type PendingDelivery } from './memberReads';
import './MemberQueues.css';

function Identifier({ label, id }: { label: string; id: string }) {
  return (
    <div className="member-identifier">
      <code>{id}</code>
      <CopyButton text={id} label={label + ' ID ' + id} />
    </div>
  );
}

function WorkRow({ work }: { work: ClaimableWork }) {
  return (
    <li>
      <strong>{work.title}</strong>
      <p>{work.bench_id} · {work.kind} · 清单 {work.manifest_version}</p>
      <p>版本 {work.work_version} · 租约轮次 {work.lease_epoch}</p>
      {work.source_delivery_id && (
        <p>来源交付 <code>{work.source_delivery_id}</code> · 版本 {work.source_version}</p>
      )}
      <Identifier label="工作" id={work.work_id} />
    </li>
  );
}

function DeliveryRow({ item }: { item: PendingDelivery }) {
  const evidence = item.evidence_level === 'numerical' ? '数值证据' : item.evidence_level;
  const verification = item.verification_status === 'unverified' ? '尚未验证' : item.verification_status;
  return (
    <li>
      <strong>{item.work_id} · 版本 {item.version}</strong>
      <p>{item.bench_id} · {item.kind} · 作者 {item.author_id}</p>
      <p>{evidence} · 待复核 · {verification}</p>
      <Identifier label="交付" id={item.delivery_id} />
    </li>
  );
}

function Collection({
  projectId,
  kind,
  refreshToken = 0,
}: {
  projectId: string;
  kind: MemberCollection;
  refreshToken?: number;
}) {
  const { client } = useSession();
  const [history, setHistory] = useState<string[]>([]);
  const after = history.at(-1);
  const { data, error, loading, refresh } = useQuery({
    key: JSON.stringify([projectId, kind, after, refreshToken]),
    fetcher: (signal) => readCollection(client, signal, projectId, kind, after),
  });
  const work = kind === 'work';
  const title = work ? '可认领工作' : '待复核交付';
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
      {error ? (
        <div className="stack" role="alert">
          <p>{errorMessage(error)}</p>
          <button type="button" className="button button-small" disabled={loading} onClick={refresh}>
            {loading ? '重试中…' : '重试'}
          </button>
        </div>
      ) : loading || !data ? (
        <p role="status">正在读取{title}…</p>
      ) : data.rows.length === 0 ? (
        <p role="status">{empty}</p>
      ) : (
        <ul>
          {data.kind === 'work'
            ? data.rows.map((work) => <WorkRow key={work.work_id} work={work} />)
            : data.rows.map((item) => <DeliveryRow key={item.delivery_id} item={item} />)}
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
