/* Sub-tab 5: Collaborative exploration orders & candidate adoption (admin-only with confirm). */

import { useMemo, useState } from 'react';
import { errorMessage } from '@/api/client';
import { commands } from '@/api/endpoints';
import type { ExplorationEvent, ExplorationFeed, TaskDetail } from '@/api/types';
import { Badge, useConfirm, useToast } from '@/components/ui';
import { formatInteger } from '@/core/format';
import type { QueryResult } from '@/core/hooks';
import { useSession } from '@/core/session';
import { stripUntrustedDelimiter } from './utils';

export interface ExplorationsTabProps {
  task: TaskDetail;
  query: QueryResult<ExplorationFeed>;
  onJumpNode: (nodeId: string) => void;
  onAdopted: () => void;
}

function orderStatusTone(status: string): 'flesh' | 'skin' | 'pit' | 'muted' {
  if (status === 'OPEN' || status === 'ADOPTED') return 'skin';
  if (status === 'CANDIDATE') return 'flesh';
  if (status === 'REJECTED' || status === 'FAILED') return 'pit';
  return 'muted';
}

function candidatePayload(event: ExplorationEvent, delimiter?: string): string | null {
  const extra = (event as unknown as Record<string, unknown>).candidate;
  if (typeof extra === 'string' && extra.trim()) {
    return stripUntrustedDelimiter(extra, delimiter);
  }
  return null;
}

export function ExplorationsTab({ task, query, onJumpNode, onAdopted }: ExplorationsTabProps) {
  const { client, isAdmin } = useSession();
  const confirm = useConfirm();
  const toast = useToast();

  const [selectedWorkId, setSelectedWorkId] = useState<number | null>(null);
  const [adoptingKey, setAdoptingKey] = useState<string | null>(null);

  const { data, error, loading, refresh } = query;

  const orders = data?.orders ?? [];
  const events = data?.events ?? [];
  const delimiter = data?.untrusted_data_delimiter;

  const orderById = useMemo(() => new Map(orders.map((order) => [order.work_id, order])), [orders]);

  const visibleEvents = useMemo(
    () => (selectedWorkId === null ? events : events.filter((event) => event.work_id === selectedWorkId)),
    [events, selectedWorkId],
  );

  const handleAdopt = async (event: ExplorationEvent) => {
    const candidateId = event.candidate_id ?? event.event_id;
    const key = `${event.work_id}:${candidateId}`;
    if (adoptingKey) return;
    const accepted = await confirm({
      title: `采纳探索候选 #${candidateId}？`,
      body: (
        <p className="hint">
          确定采纳工单 <strong className="wb-mono">#{event.work_id}</strong> 提交的候选方案 #{candidateId}？此操作会将该候选并入当前任务的证明树流程。
        </p>
      ),
      confirmLabel: '确认采纳',
      cancelLabel: '取消',
    });
    if (!accepted) return;

    setAdoptingKey(key);
    try {
      await commands.adoptCandidate(client, event.work_id, candidateId);
      toast.show(`已采纳工单 #${event.work_id} 的候选 #${candidateId}`, { tone: 'success' });
      onAdopted();
    } catch (caught) {
      toast.show(errorMessage(caught), { tone: 'error' });
    } finally {
      setAdoptingKey(null);
    }
  };

  return (
    <div className="stack">
      {/* Exploration settings summary */}
      <section className="card" aria-label="探索配额概览">
        <div className="section-head">
          <div className="cluster">
            <h2>协同探索概览</h2>
            <Badge tone={task.exploration?.enabled ? 'skin' : 'muted'}>
              {task.exploration?.enabled ? '已开启' : '未开启'}
            </Badge>
          </div>
          <button type="button" className="button button-small button-quiet" onClick={refresh} disabled={loading}>
            {loading ? '刷新中…' : '刷新'}
          </button>
        </div>
        <dl className="stats wb-compact-stats">
          <div className="stat">
            <dt>并行上限</dt>
            <dd>
              <span className="stat-value">{formatInteger(task.exploration?.max_active ?? 0)}</span>
            </dd>
          </div>
          <div className="stat">
            <dt>已用草稿</dt>
            <dd>
              <span className="stat-value">
                {formatInteger(task.exploration?.drafts_used ?? 0)}
                {task.exploration?.draft_limit != null ? ` / ${formatInteger(task.exploration.draft_limit)}` : ''}
              </span>
            </dd>
          </div>
          <div className="stat">
            <dt>待裁决障碍</dt>
            <dd>
              <span className="stat-value">{formatInteger(task.exploration?.pending_decisions ?? 0)}</span>
            </dd>
          </div>
          <div className="stat">
            <dt>工单 / 事件</dt>
            <dd>
              <span className="stat-value">
                {data ? `${formatInteger(orders.length)} / ${formatInteger(events.length)}` : '—'}
              </span>
            </dd>
          </div>
        </dl>
      </section>

      {error && !data ? (
        <section className="card empty-state" role="alert">
          <p>读取探索工单失败：{errorMessage(error)}</p>
          <button type="button" className="button button-small" onClick={refresh}>
            重试
          </button>
        </section>
      ) : !data ? (
        <div className="card skeleton-card" aria-busy="true" />
      ) : (
        <div className="split" data-ratio="wide-start">
          {/* Orders */}
          <section className="card stack" aria-label="探索工单列表">
            <div className="section-head">
              <h2>探索工单（{orders.length}）</h2>
              {selectedWorkId !== null ? (
                <button
                  type="button"
                  className="button button-small button-quiet"
                  onClick={() => setSelectedWorkId(null)}
                >
                  显示全部事件
                </button>
              ) : null}
            </div>

            {orders.length === 0 ? (
              <div className="empty">当前任务暂无探索工单。</div>
            ) : (
              <div className="stack" data-gap="sm">
                {orders.map((order) => {
                  const selected = selectedWorkId === order.work_id;
                  return (
                    <article
                      key={order.work_id}
                      className="wb-subcard wb-order-card"
                      data-status={order.status}
                      aria-label={`工单 #${order.work_id} ${order.status}`}
                      data-selected={selected ? 'true' : undefined}
                    >
                      <div className="cluster" style={{ justifyContent: 'space-between' }}>
                        <div className="cluster" style={{ gap: 6 }}>
                          <span className="wb-mono">工单 #{order.work_id}</span>
                          <Badge tone={orderStatusTone(order.status)}>{order.status}</Badge>
                          <button
                            type="button"
                            className="wb-chip wb-chip-button wb-mono"
                            onClick={() => onJumpNode(order.node_id)}
                          >
                            {order.node_id} v{order.version}
                          </button>
                          <span className="hint">
                            {formatInteger(order.minutes)} 分钟 · 已申报 Token {formatInteger(order.tokens_used)}
                          </span>
                        </div>
                        <button
                          type="button"
                          className="text-button"
                          onClick={() => setSelectedWorkId(selected ? null : order.work_id)}
                        >
                          {selected ? '取消筛选' : '筛选事件'}
                        </button>
                      </div>
                      <p className="wb-note-body">{stripUntrustedDelimiter(order.direction, delimiter)}</p>
                      <p className="hint">
                        委派：{order.delegated_by} ({order.planner_agent}) · 执行：{order.operator || '待认领'} /{' '}
                        {order.agent || '—'}
                      </p>
                    </article>
                  );
                })}
              </div>
            )}
          </section>

          {/* Events & Candidates */}
          <section className="card stack" aria-label="探索事件与候选方案">
            <div className="section-head">
              <div className="cluster">
                <h2>事件与候选方案（{visibleEvents.length}）</h2>
                <Badge tone="muted">纯文本 · 非权威输出</Badge>
              </div>
            </div>

            {visibleEvents.length === 0 ? (
              <div className="empty">暂无探索事件或候选方案。</div>
            ) : (
              <div className="stack" data-gap="sm">
                {visibleEvents.map((event) => {
                  const isCandidate = event.kind === 'candidate';
                  const candidateId = event.candidate_id ?? event.event_id;
                  const order = orderById.get(event.work_id);
                  const alreadyAdopted = order?.status === 'ADOPTED';
                  const adoptKey = `${event.work_id}:${candidateId}`;
                  const extraCandidate = candidatePayload(event, delimiter);
                  const plainContent = stripUntrustedDelimiter(event.content, delimiter);

                  return (
                    <article key={`${event.work_id}-${event.event_id}`} className="wb-subcard stack" data-gap="sm">
                      <div className="cluster" style={{ justifyContent: 'space-between' }}>
                        <div className="cluster" style={{ gap: 6 }}>
                          <Badge tone={isCandidate ? 'flesh' : 'muted'}>
                            {isCandidate ? '候选方案' : event.kind}
                          </Badge>
                          <span className="wb-mono">
                            #{event.event_id} · 工单 #{event.work_id}
                          </span>
                          <span className="hint">
                            {event.operator} / {event.agent}
                          </span>
                        </div>

                        {isCandidate && isAdmin && !alreadyAdopted ? (
                          <button
                            type="button"
                            className="button button-small button-primary"
                            disabled={adoptingKey === adoptKey}
                            onClick={() => void handleAdopt(event)}
                          >
                            {adoptingKey === adoptKey ? '采纳中…' : '采纳候选'}
                          </button>
                        ) : isCandidate && alreadyAdopted ? (
                          <Badge tone="skin">已采纳</Badge>
                        ) : null}
                      </div>

                      <pre className="wb-pre-plain">{plainContent}</pre>

                      {extraCandidate ? (
                        <div className="stack" data-gap="sm">
                          <span className="hint">候选载荷（不可信纯文本）：</span>
                          <pre className="wb-pre-plain">{extraCandidate}</pre>
                        </div>
                      ) : null}

                      {event.source_content ? (
                        <div className="stack" data-gap="sm">
                          <span className="hint">
                            来源事件 #{event.source_event} · {event.source_operator} / {event.source_agent}
                          </span>
                          <pre className="wb-pre-plain">
                            {stripUntrustedDelimiter(event.source_content, delimiter)}
                          </pre>
                        </div>
                      ) : null}
                    </article>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
