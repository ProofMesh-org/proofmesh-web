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
import { paths, reads } from '@/api/endpoints';
import type { LiveSnapshot } from '@/api/live';
import type { DispatchQueue, ModelCatalog, PoolWorker, QueueItem, VerifierPool } from '@/api/types';
import { Badge, DataTable, type DataColumn } from '@/components/ui';
import { formatInteger, formatMillis, formatSolvabilityTag } from '@/core/format';
import { EMPTY_VERIFIER_POOL_HINT, verifierPoolStats } from '@/core/verifierPool';
import { isWorkerOnline, isWorkerQuarantined, resolveMonitorWorkerStatusBadges } from '@/core/verifierStatus';
import { githubBindingState, useSession } from '@/core/session';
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
      empty="当前条件下暂无可派发节点"
    />
  );
});

function QueueDependencyStatus({ row }: { row: QueueItem }) {
  const hasReady = row.deps_ready !== undefined;
  const primaryLabel = hasReady ? (row.deps_ready ? '依赖就绪' : '等待前置') : null;
  const rawTags = row.solvability_tags?.length ? row.solvability_tags : (row.solvability?.tags ?? []);
  const tags = [...new Set(rawTags.map(formatSolvabilityTag))].filter((tag) => Boolean(tag) && tag !== primaryLabel);

  return (
    <div className="queue-deps">
      {primaryLabel ? <Badge tone={row.deps_ready ? 'flesh' : 'pit'}>{primaryLabel}</Badge> : null}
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
  );
}

export function ModelsTab({ snapshot, active }: { snapshot: LiveSnapshot | null; active: boolean }) {
  const { bootstrap, bootstrapReady, client } = useSession();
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
  return (
    <div className="tab-section">
      <ModelTiersSection snapshot={snapshot} active={active} revision={revision} />
      <DispatchQueueSection active={active} revision={revision} />
      {bootstrapReady && hasVerifierPool(bootstrap) && <VerifierHealthSection snapshot={snapshot} active={active} />}
    </div>
  );
}

/* ----------------------------- 1. model tiers ----------------------------- */

function ModelTiersSection({ snapshot, active, revision }: { snapshot: LiveSnapshot | null; active: boolean; revision: number }) {
  const { client, authEpoch } = useSession();
  const [modelInput, setModelInput] = useState('');
  const [lookupId, setLookupId] = useState<string | null>(null);
  const lookup = useMonitorQuery({
    enabled: active,
    interval: 0,
    key: lookupId ? `lookup:${authEpoch}:${revision}:${lookupId}` : null,
    fetcher: (signal) => reads.modelTiers(client, lookupId ?? undefined, signal),
  });
  const lookupBusy = lookup.loading;
  const lookupResult = lookup.data?.classification;
  const lookupError = lookupId === '' ? '请输入要查询的 model_id' : lookup.error ? errorMessage(lookup.error) : '';
  const catalogQuery = useMonitorQuery<ModelCatalog>({
    key: `monitor-model-tiers:${authEpoch}:${revision}`,
    enabled: active,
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
  }, [catalogQuery.data, snapshot]);

  const handleLookup = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!active || lookupBusy) return;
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
            onChange={(event) => setModelInput(event.target.value)}
            autoComplete="off"
          />
        </div>
        <button type="submit" className="button button-primary button-small" disabled={lookupBusy}>
          {lookupBusy ? '查询中…' : '查询分级'}
        </button>
        {lookupResult || lookupError ? (
          <button
            type="button"
            className="button button-small button-quiet"
            onClick={() => {
              setModelInput('');
              setLookupId(null);
            }}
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
      {catalogQuery.loading && !catalogQuery.data && !tiersView.keys.length ? (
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

function DispatchQueueSection({ active, revision }: { active: boolean; revision: number }) {
  const { client, connected, authEpoch, bootstrap } = useSession();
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
  const githubUnbound = githubBindingState(bootstrap) === 'unbound';

  const canQuery = connected || Boolean(bootstrap.tokenless_workbench);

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
        render: (row) => row.node_id,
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
        header: '依赖状态',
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
      navigate(`/workbench/${encodeURIComponent(row.task_id)}?tab=tree&node=${encodeURIComponent(row.node_id)}`);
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
          <p className="section-intro">按调用方模型档位与依赖就绪状态预览当前可认领节点。</p>
        </div>
        {canQuery && !unauthorized && queueQuery.data ? (
          <Badge tone={tierTone(queueQuery.data.caller_tier)}>
            调用档位：{queueQuery.data.caller_tier}
          </Badge>
        ) : null}
      </div>

      {!canQuery || unauthorized ? (
        <div className="auth-callout" role="status">
          <p>
            {githubUnbound
              ? `GitHub 已登录为 ${bootstrap.github_username}，但尚未绑定 ProofMesh 成员身份；请先完成加入团队。`
              : '登录后可按指定模型查看实时调度队列与档位阻塞情况。'}
          </p>
          <div className="actions">
            {githubUnbound ? (
              <Link className="button button-primary button-small" to="/account">
                完成加入团队
              </Link>
            ) : bootstrap.github_enabled ? (
              <a className="button button-primary button-small" href={paths.githubStart()}>
                使用 GitHub 登录
              </a>
            ) : null}
            {!githubUnbound ? (
              <Link className="button button-small" to="/join">
                使用邀请码接入
              </Link>
            ) : null}
          </div>
        </div>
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
              <span>仅看依赖就绪</span>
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
                <dl className="stats">
                  <div className="stat">
                    <dt>可派发候选</dt>
                    <dd>
                      <span className="stat-value">{formatInteger(queueQuery.data.queue.length)}</span>
                    </dd>
                  </div>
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
              ) : null}

              <DispatchQueueTable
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
}

/* ------------------------- 3. verifier health summary --------------------- */

/**
 * Default verifier ordering: online workers first, then by completed jobs
 * (descending). Equal rows keep the Host's original order so the table is
 * stable until the user picks an explicit column sort.
 */
function orderWorkersByDefault(workers: PoolWorker[]): PoolWorker[] {
  return workers
    .map((worker, index) => ({ worker, index }))
    .sort((a, b) => {
      const onlineDelta = Number(isWorkerOnline(b.worker)) - Number(isWorkerOnline(a.worker));
      if (onlineDelta !== 0) return onlineDelta;
      const completedDelta = b.worker.jobs_completed - a.worker.jobs_completed;
      if (completedDelta !== 0) return completedDelta;
      return a.index - b.index;
    })
    .map(({ worker }) => worker);
}

function VerifierHealthSection({ snapshot, active }: { snapshot: LiveSnapshot | null; active: boolean }) {
  const { client, connected, authEpoch } = useSession();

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
        header: '算力范围',
        render: (row) => {
          const onlyOwn = row.capabilities?.only_own === true;
          const sharedDrafts = row.capabilities?.participant_shared_drafts === true;
          const trusted = !isWorkerQuarantined(row) && Boolean(row.trusted);
          return (
            <div className="badge-group">
              <Badge tone={trusted ? 'skin' : 'muted'}>{trusted ? '可信算力' : '普通'}</Badge>
              <Badge tone="muted">{onlyOwn ? '仅本人草稿' : sharedDrafts ? '共享草稿' : '共享池'}</Badge>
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
  const jobsMap = connected ? poolQuery.data?.jobs : publicVerifiers?.jobs;

  return (
    <section className="card" aria-labelledby="verifier-health-heading">
      <div className="section-head">
        <div>
          <h2 id="verifier-health-heading">验证集群健康摘要</h2>
          {connected && <QueryTime source="验证节点池" query={poolQuery} />}
          <p className="section-intro">
            展示验证节点池的聚合吞吐与节点健康状态；未登录公共视图不公开节点原始标识符。
          </p>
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
                  {formatInteger(publicVerifiers?.queued?.count ?? jobsMap?.QUEUED)}
                </span>
              </dd>
            </div>
            <div className="stat">
              <dt>已完成作业</dt>
              <dd>
                <span className="stat-value">{formatInteger(jobsMap?.DONE)}</span>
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
          {poolQuery.data && workerRows.length > 0 ? (
            <dl className="stats">
              <div className="stat">
                <dt>在线节点</dt>
                <dd>
                  <span className="stat-value">
                    {formatInteger(workerCounts.online)}
                  </span>
                  <small>共 {formatInteger(workerRows.length)} 个</small>
                </dd>
              </div>
              <div className="stat">
                <dt>可信算力</dt>
                <dd>
                  <span className="stat-value">
                    {formatInteger(workerCounts.trusted)}
                  </span>
                </dd>
              </div>
              <div className="stat">
                <dt>排队 / 处理中</dt>
                <dd>
                  <span className="stat-value">
                    {`${formatInteger(jobsMap?.QUEUED)} / ${formatInteger(jobsMap?.CLAIMED)}`}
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
          ) : null}

          <DataTable
            rows={workerRows}
            columns={columns}
            rowKey={(row) => row.worker_id}
            label="验证节点状态"
            loading={poolQuery.loading && !poolQuery.data}
            pageSize={10}
            empty={EMPTY_VERIFIER_POOL_HINT}
          />
        </div>
      )}
    </section>
  );
}
