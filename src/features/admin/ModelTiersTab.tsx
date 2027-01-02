import { useDeferredValue, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { ApiError, errorMessage } from '@/api/client';
import { commands, reads } from '@/api/endpoints';
import type {
  AdminModelTier,
  AdminModelTierAuditEntry,
  AdminOverview,
  ModelTierSource,
  TierReloadSummary,
} from '@/api/types';
import { Badge, useConfirm, useToast, type BadgeTone } from '@/components/ui';
import { useSession } from '@/core/session';
import { useAdminRead } from './useAdminRead';
import { formatTimestamp } from './utils';

const TIERS = ['S', 'A', 'B', 'C', 'U'];
const CUTOVER_PAUSE_ERROR = 'model catalog writes paused during host cutover';

const SOURCE_META: Record<string, { label: string; tone: BadgeTone }> = {
  catalog: { label: '评测基准', tone: 'muted' },
  routing_default: { label: '路由默认', tone: 'flesh' },
  override: { label: '人工覆盖', tone: 'skin' },
  routing_override: { label: '路由覆盖', tone: 'skin' },
  pattern: { label: '历史兼容', tone: 'muted' },
  reserved: { label: '保留项', tone: 'pit' },
  unknown: { label: '待定', tone: 'muted' },
};

const AUDIT_ACTION_META: Record<string, { label: string; tone: BadgeTone }> = {
  put: { label: '写入', tone: 'flesh' },
  delete: { label: '删除', tone: 'pit' },
};

const unavailable = (error: unknown) =>
  error instanceof ApiError && (error.status === 404 || error.status === 405);

function isCutoverWritePause(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    error.status === 503 &&
    error.message.trim() === CUTOVER_PAUSE_ERROR
  );
}

function sourceMeta(source?: ModelTierSource): { label: string; tone: BadgeTone } | null {
  const key = source?.trim();
  if (!key) return null;
  return SOURCE_META[key] ?? { label: key, tone: 'muted' };
}

function formatAuditTime(value: AdminModelTierAuditEntry['changed_at']): string {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return formatTimestamp(value > 1e12 ? Math.floor(value / 1000) : value);
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return '—';
    const ms = Date.parse(trimmed);
    if (Number.isFinite(ms)) return formatTimestamp(Math.floor(ms / 1000));
    return trimmed;
  }
  return '—';
}

function shortDigest(digest: string): string {
  const trimmed = digest.trim();
  if (!trimmed) return '—';
  return trimmed.length > 12 ? trimmed.slice(0, 12) : trimmed;
}

export interface ModelTiersTabProps {
  overview?: AdminOverview | null;
  overviewUpdatedAt?: number;
  overviewError?: Error | null;
  onRefreshOverview?: () => void;
}

export function ModelTiersTab({ overview, overviewUpdatedAt, overviewError, onRefreshOverview }: ModelTiersTabProps = {}) {
  const { client, authEpoch } = useSession();
  const toast = useToast();
  const confirm = useConfirm();
  const overviewReady = overview !== null || !!overviewError;
  const catalog = useAdminRead({
    key: `admin-models:${authEpoch}`,
    enabled: overviewReady,
    fetcher: (signal) => reads.adminModelTiers(client, signal),
  });
  const models = catalog.data?.models ?? [];
  const audit = Array.isArray(catalog.data?.audit) ? catalog.data.audit : null;
  const unsupported = unavailable(catalog.error);
  const [error, setError] = useState('');
  const [cutoverPaused, setCutoverPaused] = useState(false);
  const [busy, setBusy] = useState(false);
  const [reloading, setReloading] = useState(false);
  // Keep POST reload response only until the next successful overview arrives,
  // because tier_reload.version is a per-process counter that resets on cutover/restart.
  const [pendingReload, setPendingReload] = useState<{
    summary: TierReloadSummary;
    baseOverview: AdminOverview | null | undefined;
  } | null>(null);
  const overviewRef = useRef<AdminOverview | null | undefined>(overview);
  overviewRef.current = overview;
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('');
  const [overrideOnly, setOverrideOnly] = useState(false);
  const [modelId, setModelId] = useState('');
  const [tier, setTier] = useState('B');
  const [aliases, setAliases] = useState('');
  const [editing, setEditing] = useState<AdminModelTier | null>(null);

  useEffect(() => {
    if (pendingReload && overview && overview !== pendingReload.baseOverview) {
      setPendingReload(null);
    }
  }, [overview, pendingReload]);

  const overviewTierReload = overview?.tier_reload ?? null;
  const tierReload = pendingReload?.summary ?? overviewTierReload;
  const tierReloadSupported = overview?.config?.tier_reload_supported === true;
  const hasOverrideRules = Boolean(
    tierReload && (tierReload.member_rule_count > 0 || tierReload.global_rule_count > 0),
  );

  const versionById = useMemo(
    () => new Map(models.map((model) => [model.model_id, model.version])),
    [models],
  );
  const hasSource = useMemo(
    () => models.some((model) => typeof model.source === 'string' && model.source.trim().length > 0),
    [models],
  );
  const stale = Boolean(editing && versionById.get(editing.model_id) !== editing.version);
  // Version restarts at 1 and the rules digest excludes audit history.
  // A put/delete followed by a restart can leave both values unchanged.
  const revision = JSON.stringify([
    overview?.live?.runtime?.host_started_at,
    overviewTierReload?.version,
    overviewTierReload?.digest,
  ]);
  const observed = useRef({ revision, overviewUpdatedAt, overviewReady });
  const [refreshAfter, setRefreshAfter] = useState<{ overview: AdminOverview; at?: number } | null>(null);
  const { refresh } = catalog;
  useEffect(() => {
    const last = observed.current;
    observed.current = { revision, overviewUpdatedAt, overviewReady };
    if (refreshAfter) {
      if (!overviewError && refreshAfter.overview === overview && refreshAfter.at === overviewUpdatedAt) return;
      setRefreshAfter(null);
      refresh();
      return;
    }
    // Enabling the initial query already starts a read. Retry on the next
    // successful overview poll even when a legacy Host omits tier_reload.
    if (!last.overviewReady || !overview || overviewError) return;
    const retry = catalog.error && !unsupported && !catalog.loading && last.overviewUpdatedAt !== overviewUpdatedAt;
    if (last.revision !== revision || retry) refresh();
  }, [overview, overviewError, overviewUpdatedAt, overviewReady, revision, refreshAfter, refresh,
    catalog.error, catalog.loading, unsupported]);

  const working = busy || reloading;
  const locked = working || !!refreshAfter || catalog.loading || !!catalog.error;
  const writeLocked = locked || cutoverPaused;
  const channel = useRef<BroadcastChannel | null>(null);
  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') return;
    const updates = new BroadcastChannel('proofmesh-model-tiers');
    channel.current = updates;
    updates.onmessage = refresh;
    return () => {
      channel.current = null;
      updates.close();
    };
  }, [refresh]);

  const writeFailed = (caught: unknown) => {
    if (isCutoverWritePause(caught)) {
      setCutoverPaused(true);
      setError('');
      return;
    }
    setCutoverPaused(false);
    setError(errorMessage(caught));
    if (caught instanceof ApiError && caught.status === 409) refresh();
  };

  // Sequence the two reads to avoid fetching a changed directory twice.
  // Legacy Hosts and cutover retries can still read the directory directly.
  const refreshBoth = () => {
    client.clearReadCache();
    if (overview?.tier_reload && !overviewError && onRefreshOverview && !cutoverPaused) {
      setRefreshAfter({ overview, at: overviewUpdatedAt });
    } else {
      refresh();
    }
    onRefreshOverview?.();
  };

  const afterWrite = (keepPendingReload = false) => {
    setCutoverPaused(false);
    if (!keepPendingReload) setPendingReload(null);
    refreshBoth();
    if (typeof BroadcastChannel === 'undefined') return;
    // Switching tabs can close the listener while the write is in flight.
    const listener = channel.current;
    const sender = listener ?? new BroadcastChannel('proofmesh-model-tiers');
    try {
      sender.postMessage('refresh');
    } finally {
      if (!listener) sender.close();
    }
  };

  const handleRefresh = () => {
    setCutoverPaused(false);
    setPendingReload(null);
    setError('');
    refreshBoth();
  };

  const reloadFileLayer = async () => {
    if (working || refreshAfter || catalog.loading || cutoverPaused) return;
    setReloading(true);
    setError('');
    try {
      const next = await commands.reloadAdminModelTiers(client);
      setPendingReload({ summary: next, baseOverview: overviewRef.current });
      afterWrite(true);
      toast.show(`已重载文件覆盖层（v${next.version}）`, { tone: 'success' });
    } catch (caught) {
      if (isCutoverWritePause(caught)) {
        setCutoverPaused(true);
        setError('');
      } else if (unavailable(caught)) {
        setCutoverPaused(false);
        setError('当前 Host 未提供文件覆盖层热重载接口。');
      } else {
        setCutoverPaused(false);
        setError(errorMessage(caught));
      }
    } finally {
      setReloading(false);
    }
  };

  const deferredQuery = useDeferredValue(query);
  const effectiveNeedle = (models.length >= 250 ? deferredQuery : query).trim().toLowerCase();
  const indexedModels = useMemo(
    () =>
      models.map((model) => {
        const meta = sourceMeta(model.source);
        return {
          model,
          searchText: `${model.model_id}\n${model.aliases.join('\n')}\n${model.source ?? ''}\n${meta?.label ?? ''}`.toLowerCase(),
        };
      }),
    [models],
  );
  const visible = useMemo(
    () =>
      indexedModels
        .filter(
          (item) =>
            (!filter || item.model.tier === filter) &&
            (!overrideOnly || !hasSource || item.model.source === 'override') &&
            (!effectiveNeedle || item.searchText.includes(effectiveNeedle)),
        )
        .map((item) => item.model),
    [indexedModels, filter, overrideOnly, hasSource, effectiveNeedle],
  );

  const reset = () => {
    setError('');
    setModelId('');
    setTier('B');
    setAliases('');
    setEditing(null);
  };
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (writeLocked || stale) return;
    const id = modelId.trim();
    if (!id) {
      setError('请输入规范 model_id');
      return;
    }
    if (!editing && versionById.has(id)) {
      setError('该 model_id 已存在，请在列表中选择编辑。');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await commands.saveAdminModelTier(client, id, editing?.version ?? 'new', {
        tier,
        aliases: aliases
          .split(/[\n,]/)
          .map((x) => x.trim())
          .filter(Boolean),
      });
      reset();
      afterWrite();
      toast.show('模型目录已保存', { tone: 'success' });
    } catch (caught) {
      writeFailed(caught);
    } finally {
      setBusy(false);
    }
  };
  const remove = async (model: AdminModelTier) => {
    if (writeLocked) return;
    const approved = await confirm({
      title: '删除模型',
      body: `确认删除模型 ${model.model_id} 及其全部别名？没有其他匹配规则时，后续认领将按 U 档处理。`,
      confirmLabel: '确认删除',
      tone: 'danger',
    });
    if (!approved) return;
    setBusy(true);
    setError('');
    try {
      await commands.deleteAdminModelTier(client, model.model_id, model.version);
      if (editing && modelId === model.model_id) reset();
      afterWrite();
      toast.show('模型已删除', { tone: 'success' });
    } catch (caught) {
      writeFailed(caught);
    } finally {
      setBusy(false);
    }
  };

  const overrideSummaryParts: string[] = [];
  if (tierReload && tierReload.member_rule_count > 0) {
    overrideSummaryParts.push(
      tierReload.member_count > 0
        ? `成员精确规则 ${tierReload.member_rule_count} 条（${tierReload.member_count} 名成员）`
        : `成员精确规则 ${tierReload.member_rule_count} 条`,
    );
  }
  if (tierReload && tierReload.global_rule_count > 0) {
    overrideSummaryParts.push(`全局覆盖规则 ${tierReload.global_rule_count} 条`);
  }

  return (
    <section className="card admin-panel" aria-label="模型目录管理">
      <div className="section-head">
        <div>
          <h2>模型目录</h2>
          <p className="section-intro">全局模型档位与别名。模型试查显示当前身份的实际判定。</p>
        </div>
        <button className="button button-small" disabled={working} onClick={handleRefresh}>
          刷新
        </button>
      </div>

      {!unsupported && (tierReloadSupported || tierReload) ? (
        <div className="admin-model-meta" aria-label="模型分级快照与文件覆盖层">
          <dl className="admin-model-meta-stats">
            {tierReload ? (
              <>
                <div className="admin-model-meta-item">
                  <dt>快照版本</dt>
                  <dd>v{tierReload.version}</dd>
                </div>
                <div className="admin-model-meta-item">
                  <dt>摘要</dt>
                  <dd>
                    <code title={tierReload.digest}>{shortDigest(tierReload.digest)}</code>
                  </dd>
                </div>
                <div className="admin-model-meta-item">
                  <dt>全局规则</dt>
                  <dd>{tierReload.global_rule_count}</dd>
                </div>
                <div className="admin-model-meta-item">
                  <dt>成员规则</dt>
                  <dd>
                    {tierReload.member_rule_count}
                    {tierReload.member_count > 0 ? `（${tierReload.member_count} 人）` : ''}
                  </dd>
                </div>
              </>
            ) : (
              <div className="admin-model-meta-item">
                <dt>文件覆盖层</dt>
                <dd>已配置文件层</dd>
              </div>
            )}
          </dl>
          {tierReloadSupported ? (
            <button
              type="button"
              className="button button-small"
              disabled={working || !!refreshAfter || catalog.loading || cutoverPaused}
              onClick={() => void reloadFileLayer()}
            >
              {reloading ? '重载中…' : '重载文件覆盖层'}
            </button>
          ) : null}
        </div>
      ) : null}

      {!unsupported && hasOverrideRules ? (
        <div className="admin-callout" role="note" aria-label="生效覆盖规则优先级提示">
          <div className="admin-callout-body">
            <strong>生效中的覆盖规则：{overrideSummaryParts.join(' · ')}</strong>
            <span className="hint">
              分级优先级：成员精确 &gt; 全局精确 &gt; 全局通配符 &gt; 基础目录 &gt; U；修改或删除全局目录条目不会覆盖持有个人精确规则的成员。
            </span>
          </div>
          <Link className="button button-small button-quiet" to="/monitor?tab=models">
            按身份试查
          </Link>
        </div>
      ) : null}

      {unsupported ? (
        <p className="notice" role="status">
          当前 Host 尚未提供模型目录管理接口。请更新 Host 后使用；原有模型只读页仍可查看。
        </p>
      ) : null}

      {cutoverPaused && !unsupported ? (
        <div className="admin-callout" data-tone="pit" role="alert">
          <div className="admin-callout-body">
            <strong>Host 正在发版切流，模型目录暂时只读</strong>
            <span className="hint">已保留当前输入草稿，请稍后刷新目录并重试。</span>
          </div>
          <button
            type="button"
            className="button button-small"
            disabled={working}
            onClick={handleRefresh}
          >
            刷新重试
          </button>
        </div>
      ) : null}

      {stale && !unsupported && (
        <p className="field-error" role="alert">
          该模型已被修改或删除，草稿已保留。请复制需要保留的内容，再取消编辑并核对最新目录。
        </p>
      )}
      {error && !unsupported ? (
        <p className="field-error" role="alert">
          {error}
        </p>
      ) : null}
      {catalog.error && !unsupported ? (
        <p role="alert">
          {catalog.data && '目录和变更记录未能刷新，仍显示上次数据。'}
          <span>{errorMessage(catalog.error)}</span>
        </p>
      ) : null}
      {(!overviewReady || catalog.loading) && !catalog.data ? <p role="status">正在加载模型目录…</p> : null}
      {catalog.data && !unsupported ? (
        <>
          <form className="admin-gate-form admin-model-form" onSubmit={(event) => void save(event)}>
            <label className="field">
              <span className="field-label">规范 model_id</span>
              <input
                className="input"
                value={modelId}
                disabled={!!editing || working}
                onChange={(e) => setModelId(e.target.value)}
                placeholder="example-model"
              />
            </label>
            <label className="field">
              <span className="field-label">等级</span>
              <select
                className="input"
                disabled={working}
                value={tier}
                onChange={(e) => setTier(e.target.value)}
              >
                {TIERS.map((value) => (
                  <option key={value}>{value}</option>
                ))}
              </select>
            </label>
            <label className="field">
              <span className="field-label">别名（逗号或换行分隔）</span>
              <textarea
                className="input"
                disabled={working}
                rows={2}
                value={aliases}
                onChange={(e) => setAliases(e.target.value)}
              />
            </label>
            <div className="admin-op-row">
              <button className="button button-primary button-small" disabled={writeLocked || !!stale}>
                {busy ? '保存中…' : editing ? '保存修改' : '新增模型'}
              </button>
              {editing ? (
                <button type="button" className="button button-small" disabled={working} onClick={reset}>
                  取消编辑
                </button>
              ) : null}
            </div>
          </form>
          <div className="admin-model-filters">
            <input
              className="input"
              disabled={working}
              aria-label="搜索模型或别名"
              placeholder="按 ID 或别名搜索"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            <select
              className="input"
              disabled={working}
              aria-label="按等级筛选"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
            >
              <option value="">全部等级</option>
              {TIERS.map((value) => (
                <option key={value}>{value}</option>
              ))}
            </select>
            {hasSource ? (
              <label className="admin-inline-check">
                <input
                  type="checkbox"
                  disabled={working}
                  checked={overrideOnly}
                  onChange={(e) => setOverrideOnly(e.target.checked)}
                />
                <span>仅看人工覆盖 (override)</span>
              </label>
            ) : null}
          </div>
          {visible.length ? (
            <div className="table-scroll">
              <table className="data-table admin-model-table">
                <thead>
                  <tr>
                    <th>规范 ID</th>
                    <th>等级</th>
                    {hasSource ? <th>来源</th> : null}
                    <th>别名</th>
                    <th>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {visible.map((model) => {
                    const meta = sourceMeta(model.source);
                    return (
                      <tr key={model.model_id}>
                        <td>
                          <code>{model.model_id}</code>
                        </td>
                        <td>
                          <Badge>{model.tier}</Badge>
                        </td>
                        {hasSource ? (
                          <td>
                            {meta ? (
                              <Badge tone={meta.tone} title={model.source}>
                                {meta.label}
                              </Badge>
                            ) : (
                              '—'
                            )}
                          </td>
                        ) : null}
                        <td>{model.aliases.join(', ') || '—'}</td>
                        <td>
                          <div className="admin-model-actions">
                            <button
                              className="button button-small"
                              disabled={writeLocked || !model.version}
                              onClick={() => {
                                setError('');
                                setEditing(model);
                                setModelId(model.model_id);
                                setTier(model.tier);
                                setAliases(model.aliases.join('\n'));
                              }}
                            >
                              编辑
                            </button>
                            <button
                              className="button button-small button-quiet"
                              disabled={writeLocked || !model.version}
                              onClick={() => void remove(model)}
                            >
                              删除
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="hint">{models.length ? '没有匹配的模型。' : '模型目录为空。'}</p>
          )}

          {audit !== null ? (
            <details className="admin-details" aria-label="模型目录变更审计">
              <summary>
                <span>最近变更审计</span>
                <Badge tone="muted">{audit.length} 条</Badge>
              </summary>
              {audit.length ? (
                <div className="table-scroll">
                  <table className="data-table admin-model-table">
                    <thead>
                      <tr>
                        <th>时间</th>
                        <th>操作人</th>
                        <th>动作</th>
                        <th>规范 ID</th>
                        <th>等级</th>
                        <th>别名</th>
                      </tr>
                    </thead>
                    <tbody>
                      {audit.map((entry, idx) => {
                        const actionMeta = AUDIT_ACTION_META[entry.action] ?? {
                          label: entry.action,
                          tone: 'muted' as BadgeTone,
                        };
                        return (
                          <tr key={entry.id ?? `${entry.model_id}:${entry.changed_at}:${idx}`}>
                            <td className="admin-audit-time">{formatAuditTime(entry.changed_at)}</td>
                            <td>
                              <code>{entry.actor}</code>
                            </td>
                            <td>
                              <Badge tone={actionMeta.tone}>{actionMeta.label}</Badge>
                            </td>
                            <td>
                              <code>{entry.model_id}</code>
                            </td>
                            <td>{entry.tier ? <Badge>{entry.tier}</Badge> : '—'}</td>
                            <td>{entry.aliases.length ? entry.aliases.join(', ') : '—'}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              ) : (
                <p className="hint">暂无变更记录。</p>
              )}
            </details>
          ) : null}
        </>
      ) : null}
    </section>
  );
}
