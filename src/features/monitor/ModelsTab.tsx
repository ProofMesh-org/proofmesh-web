/* Models & Dispatch tab:
 *   1. Model tier guide + interactive model_id classification lookup (`reads.modelTiers`).
 *   2. Dispatch queue view (`reads.dispatchQueue`, auth-gated with graceful 401 prompt).
 *   3. Verifier cluster health summary (`reads.verifiers` when signed in; raw
 *      `worker_id` is shown only to signed-in members and never in anonymous
 *      public or overview monitor views).
 */

import { memo, useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { ApiError, errorMessage } from '@/api/client';
import { hasVerifierPool, POLL_INTERVAL_MS } from '@/api/config';
import { reads } from '@/api/endpoints';
import type { LiveSnapshot } from '@/api/live';
import type { DispatchQueue, ModelCatalog, PoolWorker, QueueItem, VerifierPool } from '@/api/types';
import { Badge, DataTable, type DataColumn } from '@/components/ui';
import { formatInteger, formatMillis, formatSolvabilityTag, NOT_REPORTED } from '@/core/format';
import { EMPTY_VERIFIER_POOL_HINT, verifierPoolStats } from '@/core/verifierPool';
import {
  isWorkerCooling,
  isWorkerDegraded,
  isWorkerOnline,
  isWorkerProbing,
  isWorkerQuarantined,
  normalizeCapacityReason,
  resolveMonitorWorkerStatusBadges,
} from '@/core/verifierStatus';
import { useSessionAccess } from '@/core/session';
import { MonitorAccess } from './MonitorAccess';
import { QueryTime } from './QueryTime';
import { hardwareSummary, solvabilityTagTone, tierTone } from './types';
import { useMonitorQuery } from './useMonitorQuery';

const TIER_ORDER = ['S', 'A', 'B', 'C', 'U'];

const DEFAULT_TIER_LABELS: Record<string, string> = {
  S: '前沿',
  A: '强力',
  B: '标准',
  C: '基础',
  U: '未定级',
};

function queueNodeUrl(row: QueueItem) {
  return `/workbench/${encodeURIComponent(row.task_id)}?tab=tree&node=${encodeURIComponent(row.node_id)}`;
}
const EMPTY_QUEUE_ROWS: QueueItem[] = [];

const TierCatalogGrid = memo(function TierCatalogGrid({
  keys,
  tierMap,
}: {
  keys: string[];
  tierMap: Map<string, { models: string[]; label?: string; description?: string }>;
}) {
  return (
    <div className="tier-grid">
      {keys.map((tier) => {
        const info = tierMap.get(tier)!;
        return (
          <article key={tier} className="tier-card">
            <div className="tier-card-head">
              <span className="tier-letter">
                <Badge tone={tierTone(tier)}>{tier}</Badge>
                <span>{info.label ?? DEFAULT_TIER_LABELS[tier] ?? tier}</span>
              </span>
              <span className="card-meta">{formatInteger(info.models.length)} 个示例</span>
            </div>
            {info.description ? <p className="tier-desc">{info.description}</p> : null}
            {info.models.length ? (
              <ul className="tier-models">
                {info.models.map((model) => (
                  <li key={model}>{model}</li>
                ))}
              </ul>
            ) : (
              <p className="muted">暂无示例模型</p>
            )}
          </article>
        );
      })}
    </div>
  );
});

const DispatchQueueTable = memo(function DispatchQueueTable({
  rows,
  columns,
  loading,
  onRowClick,
}: {
  rows: QueueItem[];
  columns: Array<DataColumn<QueueItem>>;
  loading: boolean;
  onRowClick: (row: QueueItem) => void;
}) {
  return (
    <DataTable
      rows={rows}
      columns={columns}
      rowKey={(row) => `${row.task_id}:${row.node_id}`}
      label="调度队列列表"
      loading={loading}
      onRowClick={onRowClick}
      empty="当前条件下未返回候选节点"
    />
  );
});

function QueueDependencyStatus({ row }: { row: QueueItem }) {
  const state = row.solvability;
  const deps = row.deps_ready ?? state?.dependencies_ready;
  const primaryLabel = typeof deps === 'boolean' ? (deps ? '依赖就绪' : '等待前置') : null;
  const rawTags = row.solvability_tags?.length ? row.solvability_tags : (state?.tags ?? []);
  const tags = [...new Set(rawTags.map(formatSolvabilityTag))].filter((tag) => Boolean(tag) && tag !== primaryLabel);
  const blockers = new Set<string>();
  if (state?.environment_ready === false || state?.missing_modules?.length ||
      rawTags.some((tag) => ['environment_unavailable', 'imports_unavailable', 'missing_modules', 'missing_imports'].includes(tag))) {
    blockers.add('验证环境未就绪');
  }
  if (state?.signature_index_ready === false || state?.missing_signature_indexes?.length ||
      rawTags.some((tag) => ['missing_signature_index', 'missing_signature_indexes', 'signature_index_unavailable'].includes(tag))) {
    blockers.add('签名索引未就绪');
  }
  if (state?.dependencies_ready === false && deps !== false) blockers.add('前置依赖未就绪');
  if (rawTags.includes('no_open_nodes')) blockers.add('无开放节点');
  for (const reason of state?.blockers ?? []) {
    if (typeof reason === 'string' && reason.trim()) blockers.add(formatSolvabilityTag(reason.trim()));
  }
  const blocked = deps === false || blockers.size > 0 || state?.ready === false ||
    rawTags.some((tag) => ['not_solvable', 'not-solvable', 'dependencies_waiting', 'dependencies_unready'].includes(tag));
  const ready = state?.ready === true && !blocked;

  return (
    <div className="monitor-queue-readiness">
      <Badge tone={blocked ? 'pit' : ready ? 'flesh' : 'muted'}>
        {blocked ? '尚未就绪' : ready ? '全部就绪' : '整体状态未上报'}
      </Badge>
      {blockers.size > 0 && <span className="hint">{[...blockers].join(' · ')}</span>}
      <div className="queue-deps">
        {primaryLabel ? <Badge tone={deps ? 'muted' : 'pit'}>{primaryLabel}</Badge> : null}
        {tags.length ? (
          <details className="queue-deps-details" onClick={(event) => event.stopPropagation()}>
            <summary title={tags.join(' · ')} aria-label={`查看全部 ${tags.length} 项依赖状态`}>
              <span className="queue-deps-count">{tags.length} 项状态</span>
            </summary>
            <div className="queue-deps-popover">
              {tags.map((tag) => (
                <Badge key={tag} tone={solvabilityTagTone(tag)}>
                  {tag}
                </Badge>
              ))}
            </div>
          </details>
        ) : null}
        {!primaryLabel && tags.length === 0 ? <span className="muted">—</span> : null}
      </div>
    </div>
  );
}

export const ModelsTab = memo(function ModelsTab({ snapshot, active }: { snapshot: LiveSnapshot | null; active: boolean }) {
  const { bootstrap, bootstrapReady, authEpoch, connected, client } = useSessionAccess();
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') return;
    const channel = new BroadcastChannel('proofmesh-model-tiers');
    channel.onmessage = () => {
      client.clearReadCache();
      setRevision((value) => value + 1);
    };
    return () => channel.close();
  }, [client]);
  const identity = `${authEpoch}:${connected}`;
  return (
    <div className="tab-section">
      <ModelTiersSection key={`tier:${identity}`} snapshot={snapshot} active={active} revision={revision} />
      <DispatchQueueSection key={`queue:${identity}`} active={active} revision={revision} />
      {bootstrapReady && hasVerifierPool(bootstrap) && <VerifierHealthSection snapshot={snapshot} active={active} />}
    </div>
  );
});

/* ----------------------------- 1. model tiers ----------------------------- */

function ModelTiersSection({ snapshot, active, revision }: { snapshot: LiveSnapshot | null; active: boolean; revision: number }) {
  const { client, authEpoch, bootstrapReady } = useSessionAccess();
  const [modelInput, setModelInput] = useState('');
  const [lookupId, setLookupId] = useState<string | null>(null);
  const lookup = useMonitorQuery({
    enabled: active && bootstrapReady,
    interval: 0,
    key: lookupId ? `lookup:${authEpoch}:${revision}:${lookupId}` : null,
    fetcher: async (signal) => {
      const { classification } = await reads.modelTiers(client, lookupId ?? undefined, signal);
      if (!classification?.tier || !classification.model_id) throw new Error('Host 未返回此模型的分级。');
      return classification;
    },
  });
  const lookupBusy = lookup.loading;
  const lookupResult = !lookupBusy && !lookup.error ? lookup.data : null;
  const lookupError = lookupId === '' ? '请输入要查询的 model_id' : lookup.error ? errorMessage(lookup.error) : '';

  const catalogQuery = useMonitorQuery<ModelCatalog>({
    key: `monitor-model-tiers:${authEpoch}:${revision}`,
    enabled: active && bootstrapReady,
    interval: 4 * POLL_INTERVAL_MS, // Configuration changes less often than the queue.
    fetcher: (signal) => reads.modelTiers(client, undefined, signal),
  });

  const tiersView = useMemo(() => {
    const api = catalogQuery.data;
    const fallback = snapshot?.model_tiers_summary;
    const labels = api?.labels ?? fallback?.labels ?? DEFAULT_TIER_LABELS;
    const descriptions = api?.descriptions ?? fallback?.descriptions ?? {};
    const sources = api?.sources ?? fallback?.sources ?? [];

    const tierMap = new Map<string, { models: string[]; label?: string; description?: string }>();
    if (api?.tiers) {
      for (const [tier, entry] of Object.entries(api.tiers)) {
        tierMap.set(tier, {
          models: entry.models ?? [],
          label: entry.label ?? labels[tier],
          description: entry.description ?? descriptions[tier],
        });
      }
    } else if (fallback?.examples) {
      for (const [tier, models] of Object.entries(fallback.examples)) {
        tierMap.set(tier, {
          models: models ?? [],
          label: labels[tier],
          description: descriptions[tier],
        });
      }
    }

    const keys = [...tierMap.keys()].sort((a, b) => {
      const ia = TIER_ORDER.indexOf(a);
      const ib = TIER_ORDER.indexOf(b);
      if (ia !== -1 && ib !== -1) return ia - ib;
      if (ia !== -1) return -1;
      if (ib !== -1) return 1;
      return a.localeCompare(b);
    });

    return { keys, tierMap, labels, sources };
  }, [catalogQuery.data, snapshot?.model_tiers_summary]);

  const resetLookup = (next: string) => {
    setModelInput(next);
    setLookupId(null);
  };

  const handleLookup = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!active || !bootstrapReady || lookupBusy) return;
    const trimmed = modelInput.trim();
    if (trimmed === lookupId) lookup.refresh();
    else setLookupId(trimmed);
  };

  return (
    <section className="card" aria-labelledby="model-tiers-heading">
      <div className="section-head">
        <div>
          <h2 id="model-tiers-heading">模型分级指南</h2>
          <QueryTime source="模型分级目录" query={catalogQuery} />
          {!catalogQuery.data && tiersView.keys.length > 0 && (
            <span className="card-meta">来源：集群快照</span>
          )}
          <p className="section-intro">试查和队列预览使用当前身份的有效档位，可能与管理员维护的全局目录不同。</p>
        </div>
        {tiersView.sources.length ? (
          <span className="card-meta">基准：{tiersView.sources.join(' · ')}</span>
        ) : null}
      </div>

      <dl className="tier-rules">
        <div>
          <dt>S · A · B</dt>
          <dd>可按节点最低档位要求认领常规与攻坚证明任务</dd>
        </div>
        <div>
          <dt>C · U</dt>
          <dd>仅限补全由高档位模型提交的证明骨架（skeleton）</dd>
        </div>
      </dl>

      <form className="lookup-form" style={{ marginTop: 16 }} onSubmit={(event) => void handleLookup(event)}>
        <div className="field">
          <label className="field-label" htmlFor="model-tier-lookup">
            按 model_id 试查分级
          </label>
          <input
            id="model-tier-lookup"
            type="text"
            className="input"
            placeholder="例如 claude-opus-5、gpt-6.2-astra"
            value={modelInput}
            onChange={(event) => resetLookup(event.target.value)}
            autoComplete="off"
          />
        </div>
        <button type="submit" className="button button-primary button-small" disabled={lookupBusy || !bootstrapReady}>
          {lookupBusy ? '查询中…' : '查询分级'}
        </button>
        {modelInput || lookupBusy || lookupResult || lookupError ? (
          <button
            type="button"
            className="button button-small button-quiet"
            onClick={() => resetLookup('')}
          >
            清除
          </button>
        ) : null}
      </form>

      {lookupError ? (
        <p className="field-error" role="alert" style={{ marginTop: 10 }}>
          {lookupError}
        </p>
      ) : null}

      {lookupResult ? (
        <div className="lookup-result" role="status">
          <span className="mono-text">{lookupResult.model_id}</span>
          <Badge tone={tierTone(lookupResult.tier)}>
            {lookupResult.tier} 档
            {tiersView.labels[lookupResult.tier] ? ` · ${tiersView.labels[lookupResult.tier]}` : ''}
          </Badge>
          {lookupResult.canonical_model && lookupResult.canonical_model !== lookupResult.model_id ? (
            <span className="muted">规范 ID：{lookupResult.canonical_model}</span>
          ) : null}
          {lookupResult.matched_by || lookupResult.source ? (
            <span className="muted">匹配来源：{lookupResult.matched_by ?? lookupResult.source}</span>
          ) : null}
        </div>
      ) : null}

      {catalogQuery.error && !catalogQuery.data && (
        <div className="empty-state" style={{ marginTop: 16 }} role="alert">
          <p>暂时无法加载模型分级目录：{errorMessage(catalogQuery.error)}</p>
          <button type="button" className="button button-small" disabled={catalogQuery.loading} onClick={catalogQuery.refresh}>
            重试
          </button>
        </div>
      )}
      {(!bootstrapReady || catalogQuery.loading) && !catalogQuery.data && !tiersView.keys.length ? (
        <div className="tier-grid" aria-busy="true">
          {[0, 1, 2].map((index) => (
            <div key={index} className="tier-card skeleton-card" />
          ))}
        </div>
      ) : tiersView.keys.length ? (
        <TierCatalogGrid keys={tiersView.keys} tierMap={tiersView.tierMap} />
      ) : catalogQuery.error ? null : (
        <p className="muted" style={{ marginTop: 16 }}>
          暂无模型分级数据
        </p>
      )}
    </section>
  );
}

/* ---------------------------- 2. dispatch queue --------------------------- */

const DispatchQueueSection = memo(function DispatchQueueSection({ active, revision }: { active: boolean; revision: number }) {
  const { client, canOpenWorkbench, authEpoch, bootstrapReady } = useSessionAccess();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const appliedModel = params.get('queue_model') ?? '';
  const readyOnly = params.get('queue_ready') === '1';
  const [draftModel, setDraftModel] = useState(appliedModel);
  useEffect(() => {
    setDraftModel(appliedModel);
  }, [appliedModel]);
  const updateFilter = (name: string, value: string) => {
    const next = new URLSearchParams(params);
    if (value) next.set(name, value);
    else next.delete(name);
    setParams(next, { replace: true });
  };
  const canQuery = bootstrapReady && canOpenWorkbench;

  const queueQuery = useMonitorQuery<DispatchQueue>({
    key: `monitor-dispatch:${authEpoch}:${revision}:${appliedModel}:${readyOnly ? '1' : '0'}`,
    enabled: active && canQuery,
    fetcher: (signal) =>
      reads.dispatchQueue(
        client,
        { model_id: appliedModel || undefined, ready_only: readyOnly },
        signal,
      ),
  });

  const unauthorized = queueQuery.error instanceof ApiError && queueQuery.error.unauthorized;

  const columns = useMemo<Array<DataColumn<QueueItem>>>(
    () => [
      {
        key: 'task_id',
        header: '任务 ID',
        mono: true,
        sortValue: (row) => row.task_id,
        render: (row) => (
          <Link
            to={`/workbench/${encodeURIComponent(row.task_id)}`}
            onClick={(event) => event.stopPropagation()}
          >
            {row.task_id}
          </Link>
        ),
      },
      {
        key: 'node_id',
        header: '节点 ID',
        mono: true,
        sortValue: (row) => row.node_id,
        render: (row) => (
          <Link to={queueNodeUrl(row)} onClick={(event) => event.stopPropagation()}>
            {row.node_id}
          </Link>
        ),
      },
      {
        key: 'priority',
        header: '优先级',
        align: 'right',
        mono: true,
        sortValue: (row) => row.priority,
        render: (row) => formatInteger(row.priority),
      },
      {
        key: 'routing',
        header: '难度 / 最低档位',
        hideOnMobile: true,
        render: (row) => (
          <div className="badge-group">
            {row.difficulty ? <Badge tone="muted">{row.difficulty}</Badge> : null}
            {row.min_tier ? <Badge tone={tierTone(row.min_tier)}>≥ {row.min_tier}</Badge> : null}
            {!row.difficulty && !row.min_tier ? <span className="muted">—</span> : null}
          </div>
        ),
      },
      {
        key: 'deps',
        header: '就绪状态与阻塞原因',
        render: (row) => <QueueDependencyStatus row={row} />,
      },
      {
        key: 'leased',
        header: '任务活跃租约',
        align: 'right',
        mono: true,
        hideOnMobile: true,
        sortValue: (row) => row.active_leased_in_task,
        render: (row) => formatInteger(row.active_leased_in_task),
      },
    ],
    [],
  );

  const queueRows = queueQuery.data?.queue ?? EMPTY_QUEUE_ROWS;
  const handleQueueRowClick = useCallback(
    (row: QueueItem) => {
      navigate(queueNodeUrl(row));
    },
    [navigate],
  );

  const onApply = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const model = draftModel.trim();
    if (model !== appliedModel) updateFilter('queue_model', model);
    else if (!queueQuery.loading) queueQuery.refresh();
  };

  return (
    <section className="card" aria-labelledby="dispatch-queue-heading">
      <div className="section-head">
        <div>
          <h2 id="dispatch-queue-heading">调度队列</h2>
          {canQuery && !unauthorized && <QueryTime source="调度队列" query={queueQuery} />}
          <p className="section-intro">全部就绪要求节点是开放叶子，且前置依赖、验证环境和签名索引均已就绪。</p>
        </div>
        {canQuery && !unauthorized && queueQuery.data?.caller_tier ? (
          <Badge tone={tierTone(queueQuery.data.caller_tier)}>
            调用档位：{queueQuery.data.caller_tier}
          </Badge>
        ) : null}
      </div>

      {!bootstrapReady ? (
        <p role="status">正在确认调度队列访问权限…</p>
      ) : !canQuery || unauthorized ? (
        <MonitorAccess resource="调度队列" query={queueQuery} />
      ) : (
        <>
          <form className="dispatch-controls" onSubmit={onApply}>
            <div className="field">
              <label className="field-label" htmlFor="dispatch-model-id">
                模拟模型 ID（留空按 unknown 查询）
              </label>
              <input
                id="dispatch-model-id"
                type="text"
                className="input"
                placeholder="例如 gpt-6.2-astra"
                value={draftModel}
                onChange={(event) => setDraftModel(event.target.value)}
                autoComplete="off"
              />
            </div>
            <label className="checkbox-row">
              <input
                type="checkbox"
                role="switch"
                className="switch"
                checked={readyOnly}
                onChange={(event) => updateFilter('queue_ready', event.target.checked ? '1' : '')}
              />
              <span>仅看全部就绪</span>
            </label>
            <button
              type="submit"
              className="button button-small"
              disabled={queueQuery.loading && draftModel.trim() === appliedModel}
            >
              筛选队列
            </button>
          </form>

          {queueQuery.error && !queueQuery.data ? (
            <div className="empty-state" role="alert">
              <p>暂时无法读取调度队列：{errorMessage(queueQuery.error)}</p>
              <button type="button" className="button button-small" disabled={queueQuery.loading} onClick={queueQuery.refresh}>
                重试
              </button>
            </div>
          ) : (
            <div className="stack">
              {queueQuery.data ? (
                <>
                  <div className="monitor-scope">
                    <strong>调度预览 · 已返回 {formatInteger(queueQuery.data.queue.length)} 条{queueQuery.data.queue.length <= 50 ? '，最多 50 条' : ''}</strong>
                    <span>Host 未提供候选总数。排序和分页仅限本次结果。</span>
                    <span>已应用模型 {appliedModel || 'unknown'}</span>
                  </div>
                  <dl className="stats">
                    <div className="stat">
                      <dt>因最低档位阻塞</dt>
                      <dd>
                        <span className="stat-value">{formatInteger(queueQuery.data.blocked_by_min_tier)}</span>
                      </dd>
                    </div>
                    <div className="stat">
                      <dt>已暂停派发</dt>
                      <dd>
                        <span className="stat-value">{formatInteger(queueQuery.data.paused_count)}</span>
                      </dd>
                    </div>
                    {typeof queueQuery.data.blocked_by_skeleton_scope === 'number' ? (
                      <div className="stat">
                        <dt>骨架范围限制</dt>
                        <dd>
                          <span className="stat-value">
                            {formatInteger(queueQuery.data.blocked_by_skeleton_scope)}
                          </span>
                        </dd>
                      </div>
                    ) : null}
                  </dl>
                </>
              ) : null}

              <DispatchQueueTable
                key={JSON.stringify([appliedModel, readyOnly])}
                rows={queueRows}
                columns={columns}
                loading={queueQuery.loading && !queueQuery.data}
                onRowClick={handleQueueRowClick}
              />
            </div>
          )}
        </>
      )}
    </section>
  );
});

/* ------------------------- 3. verifier health summary --------------------- */

/**
 * Default verifier ordering: online workers first, then by completed jobs
 * (descending). Equal rows keep the Host's original order so the table is
 * stable until the user picks an explicit column sort.
 */
function orderWorkersByDefault(workers: PoolWorker[]): PoolWorker[] {
  return workers
    .map((worker) => ({ worker, online: Number(isWorkerOnline(worker)) }))
    .sort((a, b) => b.online - a.online || (b.worker.jobs_completed ?? -1) - (a.worker.jobs_completed ?? -1))
    .map(({ worker }) => worker);
}

function queueGroups(pool: VerifierPool) {
  return [
    { label: '正式验证', waiting: pool.queued_trusted_jobs, slots: pool.available_trusted_slots },
    { label: '草稿验证', waiting: pool.queued_draft_jobs, slots: pool.available_draft_slots },
  ].filter(({ waiting, slots }) => waiting != null || slots != null);
}

function VerifierHealthSection({ snapshot, active }: { snapshot: LiveSnapshot | null; active: boolean }) {
  const { client, connected, authEpoch } = useSessionAccess();

  const poolQuery = useMonitorQuery<VerifierPool>({
    key: `monitor-verifiers:${authEpoch}:${connected ? 'auth' : 'anon'}`,
    enabled: active && connected,
    fetcher: (signal) => reads.verifiers(client, signal),
  });

  const workerRows = useMemo(
    () => orderWorkersByDefault(poolQuery.data?.workers ?? []),
    [poolQuery.data],
  );
  const workerCounts = useMemo(() => {
    let online = 0;
    let trusted = 0;
    for (const row of workerRows) {
      if (isWorkerOnline(row)) online += 1;
      if (!isWorkerQuarantined(row) && Boolean(row.trusted)) trusted += 1;
    }
    return { online, trusted };
  }, [workerRows]);

  const columns = useMemo<Array<DataColumn<PoolWorker>>>(
    () => [
      {
        key: 'worker_id',
        header: '验证节点',
        sortValue: (row) => row.display_name?.trim() || row.worker_id || '—',
        render: (row) => (
          <div>
            <bdi dir="auto">{row.display_name?.trim() || row.worker_id || '—'}</bdi>
            {row.display_name?.trim() ? <span className="cell-sub">节点 ID <bdi dir="ltr">{row.worker_id || '—'}</bdi></span> : null}
          </div>
        ),
      },
      {
        key: 'status',
        header: '状态',
        sortValue: (row) => row.status,
        render: (row) => {
          const badges = resolveMonitorWorkerStatusBadges(row);
          return (
            <div className="badge-group">
              {badges.map((badge) => (
                <Badge key={badge.label} tone={badge.tone} title={badge.title}>
                  {badge.label}
                </Badge>
              ))}
            </div>
          );
        },
      },
      {
        key: 'backend',
        header: '后端',
        mono: true,
        render: (row) => row.backend || '—',
      },
      {
        key: 'mode',
        header: '可信登记与派发',
        render: (row) => {
          const onlyOwn = row.capabilities?.only_own === true;
          const sharedDrafts = row.capabilities?.participant_shared_drafts === true;
          const quarantined = isWorkerQuarantined(row);
          const trusted = row.trusted === true && !quarantined;
          const reason = normalizeCapacityReason(row.capacity_reason)?.toLowerCase();
          const paused = !isWorkerOnline(row) || row.ready === false || row.trusted_dispatch === false ||
            isWorkerProbing(row) || isWorkerCooling(row) || isWorkerDegraded(row) || (reason && reason !== 'ready');
          return (
            <div className="badge-group">
              {!quarantined && (
                <Badge tone="muted">{trusted ? '登记可信' : row.trusted === false ? '普通' : '可信状态未上报'}</Badge>
              )}
              {row.capabilities && <Badge tone="muted">{onlyOwn ? '仅本人草稿' : sharedDrafts ? '共享草稿' : '共享池'}</Badge>}
              {trusted && (
                <Badge tone="muted">
                  {paused ? '正式派发暂停' : row.trusted_dispatch === true ? '允许正式派发' : '正式派发状态未上报'}
                </Badge>
              )}
            </div>
          );
        },
      },
      {
        key: 'slots',
        header: '槽位占用',
        align: 'right',
        mono: true,
        sortValue: (row) => row.active_jobs,
        render: (row) => `${formatInteger(row.active_jobs)} / ${formatInteger(row.max_concurrency)}`,
      },
      {
        key: 'jobs',
        header: '完成 / 失败',
        align: 'right',
        mono: true,
        hideOnMobile: true,
        sortValue: (row) => row.jobs_completed,
        render: (row) => `${formatInteger(row.jobs_completed)} / ${formatInteger(row.jobs_failed)}`,
      },
      {
        key: 'compile',
        header: '累计编译',
        align: 'right',
        mono: true,
        hideOnMobile: true,
        sortValue: (row) => row.total_compile_ms ?? -1,
        render: (row) => formatMillis(row.total_compile_ms),
      },
      {
        key: 'hardware',
        header: '硬件规格',
        hideOnMobile: true,
        render: (row) => hardwareSummary(row.hardware),
      },
    ],
    [],
  );

  const publicVerifiers = snapshot?.online?.verifiers;
  const poolStats = verifierPoolStats(publicVerifiers);
  const pool: (VerifierPool & { queued?: { count?: number } }) | null = poolQuery.data;
  const jobsMap = connected ? pool?.jobs : publicVerifiers?.jobs;
  const groups = pool ? queueGroups(pool) : [];
  const emptyPool = pool?.total_workers === 0 && !pool.online_workers && !workerRows.length && !groups.length;
  const noMetrics = !workerRows.length && pool?.total_workers == null && pool?.online_workers == null &&
    pool?.queued?.count == null && !Object.keys(jobsMap ?? {}).length && !groups.length;

  return (
    <section className="card" aria-labelledby="verifier-health-heading">
      <div className="section-head">
        <div>
          <h2 id="verifier-health-heading">验证集群健康摘要</h2>
          {connected && <QueryTime source="验证节点池" query={poolQuery} />}
          <p className="section-intro">在线数按验证节点统计。可信登记、派发权限和当前可用槽位分别上报。</p>
        </div>
        <span className="card-meta">
          模式：{connected ? (poolQuery.data?.verifier_mode ?? '—') : (publicVerifiers?.verifier_mode ?? '—')}
        </span>
      </div>

      {!connected ? (
        <div className="stack">
          <dl className="stats">
            <div className="stat">
              <dt>在线节点</dt>
              <dd>
                <span className="stat-value">{poolStats.online}</span>
                <small>{poolStats.registration}</small>
              </dd>
            </div>
            <div className="stat">
              <dt>槽位占用</dt>
              <dd>
                <span className="stat-value">{poolStats.slots}</span>
              </dd>
            </div>
            <div className="stat">
              <dt>排队作业</dt>
              <dd>
                <span className="stat-value">
                  {formatInteger(poolStats.empty ? undefined : publicVerifiers?.queued?.count ?? jobsMap?.QUEUED)}
                </span>
              </dd>
            </div>
            <div className="stat">
              <dt>已完成作业</dt>
              <dd>
                <span className="stat-value">{formatInteger(poolStats.empty ? undefined : jobsMap?.DONE)}</span>
              </dd>
            </div>
          </dl>
          {!poolStats.empty && (
            <p className="hint">
              未登录公共视图仅展示集群聚合计数。登录后可查看各验证节点的健康状态、真实节点 ID 与负载分布。
            </p>
          )}
        </div>
      ) : poolQuery.error && !poolQuery.data ? (
        <div className="empty-state" role="alert">
          <p>
            {poolQuery.error instanceof ApiError && poolQuery.error.status === 404
              ? '当前 Host 未启用验证池能力组（verifiers，GET /api/verifiers 返回 404），请检查 PROOFMESH_CAPABILITIES 配置。'
              : `暂时无法读取验证节点池：${errorMessage(poolQuery.error)}`}
          </p>
          <button type="button" className="button button-small" disabled={poolQuery.loading} onClick={poolQuery.refresh}>
            重试
          </button>
        </div>
      ) : (
        <div className="stack">
          {pool && !emptyPool && !noMetrics ? (
            <>
              <dl className="stats">
                <div className="stat">
                  <dt>在线节点</dt>
                  <dd>
                    <span className="stat-value">
                      {formatInteger(pool.online_workers)}
                    </span>
                    <small>已登记 {formatInteger(pool.total_workers)}</small>
                  </dd>
                </div>
                <div className="stat">
                  <dt>排队 / 处理中</dt>
                  <dd>
                    <span className="stat-value">
                      {`${formatInteger(pool.queued?.count ?? jobsMap?.QUEUED)} / ${formatInteger(jobsMap?.CLAIMED)}`}
                    </span>
                  </dd>
                </div>
                <div className="stat">
                  <dt>已完成 / 失败</dt>
                  <dd>
                    <span className="stat-value">
                      {`${formatInteger(jobsMap?.DONE)} / ${formatInteger(jobsMap?.FAILED)}`}
                    </span>
                  </dd>
                </div>
              </dl>
              <QueueCapacity groups={groups} />
              <p className="hint">本次返回 {formatInteger(workerRows.length)} 行节点明细，其中在线 {formatInteger(workerCounts.online)}，登记可信 {formatInteger(workerCounts.trusted)}。槽位占用按运行数和并发上限显示。</p>
            </>
          ) : null}

          <DataTable
            rows={workerRows}
            columns={columns}
            rowKey={(row) => row.worker_id}
            label="验证节点状态"
            loading={!pool && !poolQuery.error}
            pageSize={10}
            empty={emptyPool || noMetrics ? EMPTY_VERIFIER_POOL_HINT : '本次未返回节点明细，请参照上方汇总。'}
          />
        </div>
      )}
    </section>
  );
}

function QueueCapacity({ groups }: { groups: ReturnType<typeof queueGroups> }) {
  if (!groups.length) {
    return <p className="hint">节点池未区分正式与草稿队列，无法判断各自余量。</p>;
  }
  const count = (value?: number) => value != null && Number.isSafeInteger(value) && value >= 0 ? formatInteger(value) : NOT_REPORTED;
  return (
    <>
      <dl className="monitor-queues">
        {groups.map(({ label, waiting, slots }) => {
          const blocked = waiting != null && Number.isSafeInteger(waiting) && waiting > 0 && slots === 0;
          return (
            <div key={label} data-waiting={blocked || undefined}>
              <dt>{label}</dt>
              <dd>
                <span>排队 <strong>{count(waiting)}</strong></span>
                <span>可用槽位 <strong>{count(slots)}</strong></span>
                {blocked && <Badge tone="pit">有任务等待槽位</Badge>}
              </dd>
            </div>
          );
        })}
      </dl>
      <p className="hint">
        {groups.length === 1 && '仅上报一类队列。'}
        正式与草稿可能共用槽位，两类可用量不能相加。
      </p>
    </>
  );
}
