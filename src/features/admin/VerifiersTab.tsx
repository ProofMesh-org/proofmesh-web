/* Tab 4: 验证节点 (verifiers)
 *
 * Reads GET /api/verifiers (merged with overview.live.workers admin metadata)
 * and GET /api/admin/verifiers/health-events(?after=).
 * Supports setting or lifting worker/member cooldown via Modal -> POST /api/admin/verifiers/cooldown.
 */

import { useMemo, useState, type FormEvent } from 'react';
import { errorMessage } from '@/api/client';
import { commands, reads } from '@/api/endpoints';
import type {
  AdminOverview,
  AdminWorker,
  HealthEvent,
  HealthEventsResponse,
  PoolWorker,
  VerifierPool,
  WorkerHardware,
  WorkerSelfcheck,
} from '@/api/types';
import { Badge, DataTable, Modal, useToast, type DataColumn } from '@/components/ui';
import { formatInteger } from '@/core/format';
import { EMPTY_VERIFIER_POOL_HINT } from '@/core/verifierPool';
import { useQuery } from '@/core/hooks';
import { useSession } from '@/core/session';
import {
  formatHardwareSummary,
  formatTimestamp,
  HEALTH_EVENT_LABELS,
  isCapabilityUnavailableError,
  workerSelfcheckSummary,
} from './utils';

interface MergedWorker {
  trusted_dispatch?: boolean;
  verification_checks?: number;
  environment_faults?: number;
  canary_passed?: number;
  canary_failed?: number;
  quarantined?: boolean;
  quarantine_reason?: string | null;
  worker_id: string;
  display_name: string | null;
  status: string;
  backend: string;
  member_id: string | null;
  active_jobs: number;
  max_concurrency: number;
  jobs_completed: number;
  jobs_failed: number;
  trusted: boolean;
  sharedDrafts: boolean;
  worker_version: string | null;
  health_status: string | null;
  cooldown_until: number | null;
  cooldown_reason: string | null;
  last_selfcheck: WorkerSelfcheck | null;
  probe_pending: boolean;
  hardware?: WorkerHardware | null;
}

function mergeWorkers(poolWorkers: PoolWorker[] | undefined, adminWorkers: AdminWorker[] | undefined): MergedWorker[] {
  const byId = new Map<string, MergedWorker>();
  const adminById = new Map<string, AdminWorker>();
  for (const w of adminWorkers ?? []) {
    if (!w.worker_id) continue;
    adminById.set(w.worker_id, w);
    byId.set(w.worker_id, {
      worker_id: w.worker_id,
      display_name: w.display_name?.trim() || null,
      status: w.status ?? 'UNKNOWN',
      backend: '—',
      member_id: w.member_id ?? null,
      active_jobs: w.active_jobs ?? 0,
      max_concurrency: w.max_concurrency ?? 0,
      jobs_completed: 0,
      jobs_failed: 0,
      trusted: Boolean(w.trusted),
      trusted_dispatch: w.trusted_dispatch,
      verification_checks: w.verification_checks,
      environment_faults: w.environment_faults,
      canary_passed: w.canary_passed,
      canary_failed: w.canary_failed,
      quarantined: Boolean(w.quarantined || w.status === 'QUARANTINED'),
      quarantine_reason: w.quarantine_reason ?? null,
      sharedDrafts: w.participant_shared_drafts === true,
      worker_version: w.worker_version ?? null,
      health_status: w.health_status ?? null,
      cooldown_until: w.cooldown_until ?? null,
      cooldown_reason: w.cooldown_reason ?? null,
      last_selfcheck: w.last_selfcheck ?? null,
      probe_pending: Boolean(w.probe_pending),
    });
  }
  for (const w of poolWorkers ?? []) {
    const existing = byId.get(w.worker_id);
    const adminRaw = adminById.get(w.worker_id);
    const quarantined = Boolean(
      w.quarantined || w.status === 'QUARANTINED' || existing?.quarantined || existing?.status === 'QUARANTINED',
    );
    const status = quarantined
      ? 'QUARANTINED'
      : existing?.status && existing.status !== 'UNKNOWN'
        ? existing.status
        : w.status;
    const trusted = !quarantined && (adminRaw?.trusted ?? w.trusted ?? false);
    const trusted_dispatch = quarantined ? false : (existing?.trusted_dispatch ?? w.trusted_dispatch);
    byId.set(w.worker_id, {
      worker_id: w.worker_id,
      display_name: w.display_name === undefined
        ? (existing?.display_name ?? null)
        : (w.display_name?.trim() || null),
      status,
      backend: w.backend ?? existing?.backend ?? '—',
      member_id: w.member_id ?? existing?.member_id ?? null,
      active_jobs: w.active_jobs,
      max_concurrency: w.max_concurrency,
      jobs_completed: w.jobs_completed,
      jobs_failed: w.jobs_failed,
      trusted,
      trusted_dispatch,
      verification_checks: existing?.verification_checks ?? w.verification_checks,
      environment_faults: existing?.environment_faults ?? w.environment_faults,
      canary_passed: existing?.canary_passed ?? w.canary_passed,
      canary_failed: existing?.canary_failed ?? w.canary_failed,
      quarantined,
      quarantine_reason: existing?.quarantine_reason ?? w.quarantine_reason ?? null,
      sharedDrafts: w.capabilities?.participant_shared_drafts ?? existing?.sharedDrafts ?? false,
      worker_version: w.worker_version ?? existing?.worker_version ?? null,
      health_status: quarantined
        ? 'QUARANTINED'
        : (existing?.health_status ?? (status === 'ONLINE' ? 'HEALTHY' : status)),
      cooldown_until: existing?.cooldown_until ?? null,
      cooldown_reason: existing?.cooldown_reason ?? null,
      last_selfcheck: existing?.last_selfcheck ?? null,
      probe_pending: existing?.probe_pending ?? false,
      hardware: w.hardware,
    });
  }
  return [...byId.values()];
}

function isCooling(worker: MergedWorker): boolean {
  if (worker.health_status === 'COOLDOWN' && worker.cooldown_reason !== 'PRINCIPAL') return true;
  if (typeof worker.cooldown_until === 'number' && worker.cooldown_until * 1000 > Date.now()) return true;
  return false;
}

function eventTone(eventName: string): 'flesh' | 'skin' | 'pit' | 'muted' {
  if (eventName.includes('CLEARED') || eventName.includes('PASSED')) return 'flesh';
  if (eventName.includes('COOLDOWN') || eventName.includes('FAILED') || eventName.includes('TIMEOUT')) return 'pit';
  return 'muted';
}

export interface VerifiersTabProps {
  overview: AdminOverview | null;
  onRefreshOverview: () => void;
}

export function VerifiersTab({ overview, onRefreshOverview }: VerifiersTabProps) {
  const { client, authEpoch } = useSession();
  const toast = useToast();

  const [afterCursor, setAfterCursor] = useState<number | undefined>(undefined);

  /* Cooldown modal state */
  const [modalWorker, setModalWorker] = useState<MergedWorker | null>(null);
  const [cooldownScope, setCooldownScope] = useState<'worker' | 'member'>('worker');
  const [cooldownSeconds, setCooldownSeconds] = useState('600');
  const [cooldownReason, setCooldownReason] = useState('');
  const [cooldownBusy, setCooldownBusy] = useState(false);
  const [cooldownError, setCooldownError] = useState('');

  const verifiersQuery = useQuery<VerifierPool>({
    key: `admin-verifiers:${authEpoch}`,
    fetcher: (signal) => reads.verifiers(client, signal),
  });

  const eventsQuery = useQuery<HealthEventsResponse>({
    key: `admin-health-events:${authEpoch}:${afterCursor ?? 'all'}`,
    fetcher: (signal) => reads.healthEvents(client, afterCursor, signal),
  });

  const workers = useMemo(
    () => mergeWorkers(verifiersQuery.data?.workers, overview?.live?.workers),
    [verifiersQuery.data?.workers, overview?.live?.workers],
  );

  const events = useMemo(
    () => [...(eventsQuery.data?.events ?? [])].sort((a, b) => b.id - a.id),
    [eventsQuery.data?.events],
  );

  const latestEventId = useMemo(
    () => (eventsQuery.data?.events ?? []).reduce((max, item) => Math.max(max, item.id), afterCursor ?? 0),
    [eventsQuery.data?.events, afterCursor],
  );
  const healthEventsRetired = isCapabilityUnavailableError(eventsQuery.error) && !verifiersQuery.error;

  const openCooldownModal = (worker: MergedWorker) => {
    const cooling = isCooling(worker);
    setModalWorker(worker);
    setCooldownScope('worker');
    setCooldownSeconds('600');
    setCooldownReason(cooling ? '解除冷静' : '');
    setCooldownError('');
  };

  const closeCooldownModal = () => {
    if (cooldownBusy) return;
    setModalWorker(null);
    setCooldownError('');
  };

  const cooldownTarget = cooldownScope === 'member'
    ? `成员 ${modalWorker?.member_id} 的所有节点`
    : `节点 ${modalWorker?.worker_id ?? ''}`;
  const cooldownAction = modalWorker && isCooling(modalWorker) ? '解除冷静期' : '设置冷静期';

  const submitCooldown = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!modalWorker || cooldownBusy) return;
    setCooldownError('');
    const cooling = isCooling(modalWorker);
    const trimmedReason = cooldownReason.trim();
    if (!trimmedReason) {
      setCooldownError('请填写操作原因。');
      return;
    }
    let durationSeconds: number | null = null;
    if (!cooling) {
      const parsed = Number(cooldownSeconds);
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > 30 * 86400) {
        setCooldownError('冷静时长须为 1 至 2592000 秒之间的整数。');
        return;
      }
      durationSeconds = parsed;
    }
    setCooldownBusy(true);
    try {
      await commands.cooldownWorker(client, {
        worker_id: modalWorker.worker_id,
        duration_seconds: durationSeconds,
        reason: trimmedReason,
        scope: cooldownScope,
      });
      toast.show(
        cooling
          ? `已解除冷静期 · ${cooldownTarget}`
          : `已设置 ${durationSeconds} 秒冷静期 · ${cooldownTarget}`,
        { tone: 'success' },
      );
      setModalWorker(null);
      verifiersQuery.refresh();
      eventsQuery.refresh();
      onRefreshOverview();
    } catch (err) {
      const msg = errorMessage(err);
      setCooldownError(msg);
      toast.show(`更新冷静期失败：${msg}`, { tone: 'error' });
    } finally {
      setCooldownBusy(false);
    }
  };

  const refreshAll = () => {
    verifiersQuery.refresh();
    eventsQuery.refresh();
    onRefreshOverview();
  };

  const workerColumns: Array<DataColumn<MergedWorker>> = [
    {
      key: 'worker_id',
      header: '节点名称',
      mono: true,
      sortValue: (row) => row.display_name?.trim() || row.worker_id || '—',
      render: (row) => {
        const online = row.status === 'ONLINE';
        const cooling = isCooling(row);
        return (
          <div>
            <span className="admin-status-id">
              <span
                className="admin-dot"
                data-online={online && !cooling ? 'true' : undefined}
                data-cooldown={cooling ? 'true' : undefined}
                aria-hidden="true"
              />
              <bdi dir="auto">{row.display_name || row.worker_id}</bdi>
            </span>
            {row.display_name ? <span className="admin-cell-sub">节点 ID <bdi dir="ltr">{row.worker_id}</bdi></span> : null}
            {row.member_id ? <span className="admin-cell-sub">成员 <bdi dir="auto">{row.member_id}</bdi></span> : null}
          </div>
        );
      },
    },
    {
      key: 'status',
      header: '状态',
      sortValue: (row) => row.status,
      render: (row) => (
        <div className="admin-badge-list">
          {row.quarantined ? (
            <Badge tone="pit">已熔断隔离</Badge>
          ) : (
            <Badge tone={row.status === 'ONLINE' ? 'flesh' : 'muted'}>
              {row.status === 'ONLINE' ? '在线' : row.status === 'STALE' ? '陈旧' : row.status}
            </Badge>
          )}
          <Badge tone={row.trusted ? 'skin' : 'muted'}>{row.trusted ? '可信' : row.sharedDrafts ? '共享草稿' : '草稿'}</Badge>
          {!row.quarantined && row.trusted && row.trusted_dispatch != null && (
            <Badge tone={row.trusted_dispatch ? 'flesh' : 'muted'}>
              {row.trusted_dispatch ? '可接正式 L1' : row.probe_pending ? '等待自检' : '暂停正式接单'}
            </Badge>
          )}
        </div>
      ),
    },
    {
      key: 'version',
      header: '版本 / 后端',
      mono: true,
      hideOnMobile: true,
      render: (row) => (
        <div>
          <span>{row.worker_version ?? '—'}</span>
          {row.backend && row.backend !== '—' ? <span className="admin-cell-sub">{row.backend}</span> : null}
        </div>
      ),
    },
    {
      key: 'slots',
      header: '槽位',
      align: 'right',
      mono: true,
      sortValue: (row) => row.active_jobs,
      render: (row) => (
        <div>
          <span>
            {formatInteger(row.active_jobs)} / {formatInteger(row.max_concurrency)}
          </span>
          <span className="admin-cell-sub">
            {row.verification_checks != null && row.environment_faults != null
              ? `有效回执 ${formatInteger(row.verification_checks)} · 环境故障 ${formatInteger(row.environment_faults)}`
              : `完成 ${formatInteger(row.jobs_completed)} · 失败 ${formatInteger(row.jobs_failed)}`}
          </span>
          {row.canary_passed != null && row.canary_passed > 0 && !row.quarantined ? (
            <span className="admin-cell-sub">蜜罐通过 {formatInteger(row.canary_passed)}</span>
          ) : null}
        </div>
      ),
    },
    {
      key: 'hardware',
      header: '硬件',
      hideOnMobile: true,
      render: (row) => <div className="admin-cell-wrap">{formatHardwareSummary(row.hardware)}</div>,
    },
    {
      key: 'cooldown',
      header: '冷静期 / 健康',
      render: (row) => {
        const cooling = isCooling(row);
        return (
          <div className="admin-cell-wrap">
            {row.quarantined ? (
              <>
                <Badge tone="pit">已熔断隔离</Badge>
                {row.quarantine_reason ? <span className="admin-cell-sub">{row.quarantine_reason}</span> : null}
              </>
            ) : (
              <>
                <Badge tone={cooling ? 'pit' : row.status === 'ONLINE' ? 'flesh' : 'muted'}>
                  {cooling ? '冷静中' : row.health_status ?? '正常'}
                </Badge>
                {cooling && row.cooldown_until ? (
                  <span className="admin-cell-sub">
                    至 {formatTimestamp(row.cooldown_until)}
                    {row.cooldown_reason ? ` · ${row.cooldown_reason}` : ''}
                  </span>
                ) : row.last_selfcheck || row.probe_pending ? (
                  <span className="admin-cell-sub">{workerSelfcheckSummary(row.last_selfcheck, row.probe_pending)}</span>
                ) : null}
              </>
            )}
          </div>
        );
      },
    },
    ...(healthEventsRetired
      ? []
      : [
          {
            key: 'actions',
            header: '操作',
            render: (row: MergedWorker) => {
              const cooling = isCooling(row);
              return (
                <button
                  type="button"
                  className={`button button-small ${cooling ? 'button-primary' : 'button-quiet'}`}
                  onClick={() => openCooldownModal(row)}
                >
                  {cooling ? '解除冷静期' : '设置冷静期'}
                </button>
              );
            },
          },
        ]),
  ];

  const eventColumns: Array<DataColumn<HealthEvent>> = [
    { key: 'id', header: 'ID', mono: true, sortValue: (row) => row.id, render: (row) => `#${row.id}` },
    { key: 'worker_id', header: '节点', mono: true, sortValue: (row) => row.worker_id, render: (row) => row.worker_id },
    {
      key: 'event',
      header: '事件类型',
      sortValue: (row) => row.event,
      render: (row) => (
        <div className="admin-badge-list">
          <Badge tone={eventTone(row.event)}>{HEALTH_EVENT_LABELS[row.event] ?? row.event}</Badge>
          {row.capability ? <Badge tone="muted">{row.capability}</Badge> : null}
        </div>
      ),
    },
    {
      key: 'reason',
      header: '原因与详情',
      render: (row) => {
        const untilRaw =
          typeof row.until === 'number'
            ? row.until
            : typeof (row as Record<string, unknown>).cooldown_until === 'number'
              ? ((row as Record<string, unknown>).cooldown_until as number)
              : null;
        const scopeRaw = typeof (row as Record<string, unknown>).scope === 'string'
          ? String((row as Record<string, unknown>).scope)
          : null;
        return (
          <div className="admin-cell-wrap">
            <span>{row.reason || '—'}</span>
            {untilRaw || scopeRaw ? (
              <span className="admin-cell-sub">
                {scopeRaw ? `范围 ${scopeRaw}` : ''}
                {scopeRaw && untilRaw ? ' · ' : ''}
                {untilRaw ? `冷静至 ${formatTimestamp(untilRaw)}` : ''}
              </span>
            ) : null}
          </div>
        );
      },
    },
    {
      key: 'at',
      header: '时间',
      mono: true,
      sortValue: (row) => row.at,
      render: (row) => formatTimestamp(row.at),
    },
  ];

  const jobs = verifiersQuery.data?.jobs ?? {};
  const onlineCount = workers.filter((w) => w.status === 'ONLINE').length;
  const coolingCount = workers.filter((w) => isCooling(w)).length;

  return (
    <div className="admin-panel">
      <section className="card" aria-labelledby="admin-verifiers-summary-heading">
        <div className="card-head">
          <h2 id="admin-verifiers-summary-heading">验证节点池</h2>
          <div className="cluster">
            <Badge tone="skin">{verifiersQuery.data?.verifier_mode ?? 'remote'}</Badge>
            <button type="button" className="button button-small button-quiet" onClick={refreshAll}>
              刷新节点
            </button>
          </div>
        </div>
        <dl className="stats">
          <div className="stat">
            <dt>在线 / 总节点</dt>
            <dd>
              <span className="stat-value">
                {workers.length ? `${formatInteger(onlineCount)} / ${formatInteger(workers.length)}` : '—'}
              </span>
              {workers.length > 0 && <small>冷静期 {formatInteger(coolingCount)} 个</small>}
            </dd>
          </div>
          <div className="stat">
            <dt>排队作业</dt>
            <dd>
              <span className="stat-value">{formatInteger(jobs.QUEUED ?? 0)}</span>
            </dd>
          </div>
          <div className="stat">
            <dt>执行中</dt>
            <dd>
              <span className="stat-value">{formatInteger(jobs.CLAIMED ?? 0)}</span>
            </dd>
          </div>
          <div className="stat">
            <dt>完成 / 失败</dt>
            <dd>
              <span className="stat-value">
                {formatInteger(jobs.DONE ?? 0)} / {formatInteger(jobs.FAILED ?? 0)}
              </span>
            </dd>
          </div>
        </dl>

        <div style={{ marginTop: 22 }}>
          {verifiersQuery.error && workers.length === 0 ? (
            <p className="field-error" role="alert">
              {isCapabilityUnavailableError(verifiersQuery.error)
                ? '当前 Host 未启用验证池能力组（verifiers，GET /api/verifiers 返回 404），请检查 PROOFMESH_CAPABILITIES 配置。'
                : `读取验证节点失败：${errorMessage(verifiersQuery.error)}`}
            </p>
          ) : (
            <DataTable
              rows={workers}
              columns={workerColumns}
              rowKey={(row) => row.worker_id}
              label="已登记验证节点"
              searchable
              searchPlaceholder="按节点名或成员筛选…"
              searchText={(row) => `${row.display_name ?? ''} ${row.worker_id} ${row.member_id ?? ''} ${row.status} ${row.backend}`}
              loading={verifiersQuery.loading && !verifiersQuery.data && workers.length === 0}
              empty={workers.length === 0 ? EMPTY_VERIFIER_POOL_HINT : undefined}
              pageSize={20}
            />
          )}
        </div>
      </section>

      <section className="card" aria-labelledby="admin-health-events-heading">
        <div className="card-head">
          <h2 id="admin-health-events-heading">验证节点健康事件流</h2>
          <div className="cluster">
            {afterCursor !== undefined ? (
              <button
                type="button"
                className="button button-small button-quiet"
                onClick={() => setAfterCursor(undefined)}
              >
                显示全部
              </button>
            ) : latestEventId > 0 ? (
              <button
                type="button"
                className="button button-small button-quiet"
                onClick={() => setAfterCursor(latestEventId)}
              >
                仅拉取 #{latestEventId} 之后
              </button>
            ) : null}
            <button type="button" className="button button-small button-quiet" onClick={eventsQuery.refresh}>
              刷新事件
            </button>
          </div>
        </div>
        {eventsQuery.error ? (
          healthEventsRetired ? (
            <p className="hint">当前 Host 已停用节点健康事件流与冷静期接口。</p>
          ) : (
            <p className="field-error" role="alert">
              {isCapabilityUnavailableError(eventsQuery.error)
                ? '当前 Host 未启用验证池能力组（verifiers，健康事件接口返回 404），请检查 PROOFMESH_CAPABILITIES 配置。'
                : `读取健康事件失败：${errorMessage(eventsQuery.error)}`}
            </p>
          )
        ) : (
          <DataTable
            rows={events}
            columns={eventColumns}
            rowKey={(row) => String(row.id)}
            label="验证节点健康事件"
            searchable
            searchPlaceholder="按节点名、事件类型或原因搜索…"
            searchText={(row) => `${row.worker_id} ${row.event} ${HEALTH_EVENT_LABELS[row.event] ?? ''} ${row.reason ?? ''}`}
            loading={eventsQuery.loading && !eventsQuery.data}
            empty={afterCursor !== undefined ? `事件 #${afterCursor} 之后暂无新记录` : '暂无健康事件记录'}
            pageSize={20}
          />
        )}
      </section>

      {/* Cooldown Modal */}
      <Modal
        open={Boolean(modalWorker)}
        onClose={closeCooldownModal}
        title={<span className="admin-cooldown-label">{cooldownAction} · {cooldownTarget}</span>}
        size="sm"
        footer={
          <>
            <button type="button" className="button button-small button-quiet" disabled={cooldownBusy} onClick={closeCooldownModal}>
              取消
            </button>
            <button
              type="submit"
              form="admin-cooldown-form"
              className={`button button-small admin-cooldown-label ${modalWorker && isCooling(modalWorker) ? 'button-primary' : 'button-danger'}`}
              disabled={cooldownBusy}
            >
              {cooldownBusy ? '提交中…' : `确认${cooldownAction} · ${cooldownTarget}`}
            </button>
          </>
        }
      >
        {modalWorker ? (
          <form id="admin-cooldown-form" className="stack" onSubmit={(event) => void submitCooldown(event)}>
            <dl className="kv">
              <dt>目标节点</dt>
              <dd>{modalWorker.worker_id}</dd>
              {modalWorker.member_id ? (
                <>
                  <dt>所属成员</dt>
                  <dd>{modalWorker.member_id}</dd>
                </>
              ) : null}
              {isCooling(modalWorker) && modalWorker.cooldown_until ? (
                <>
                  <dt>当前冷静至</dt>
                  <dd>{formatTimestamp(modalWorker.cooldown_until)}</dd>
                </>
              ) : null}
            </dl>

            <label className="field">
              <span className="field-label">作用范围</span>
              <select
                className="select"
                value={cooldownScope}
                disabled={cooldownBusy}
                onChange={(event) => setCooldownScope(event.target.value as 'worker' | 'member')}
              >
                <option value="worker">worker（仅此验证节点）</option>
                <option value="member" disabled={!modalWorker.member_id}>member（该成员名下所有节点）</option>
              </select>
            </label>

            {!isCooling(modalWorker) ? (
              <div className="field">
                <label htmlFor="admin-cooldown-seconds" className="field-label">
                  冷静时长（秒）
                </label>
                <input
                  id="admin-cooldown-seconds"
                  type="number"
                  className="input"
                  min={1}
                  max={30 * 86400}
                  step={1}
                  required
                  disabled={cooldownBusy}
                  value={cooldownSeconds}
                  onChange={(event) => setCooldownSeconds(event.target.value)}
                />
                <span className="field-hint">常用：300（5 分钟）、600（10 分钟）、3600（1 小时）。</span>
              </div>
            ) : null}

            <label className="field">
              <span className="field-label">操作原因</span>
              <input
                type="text"
                className="input"
                maxLength={512}
                required
                placeholder={isCooling(modalWorker) ? '例如：环境已修复' : '例如：编译环境异常'}
                disabled={cooldownBusy}
                value={cooldownReason}
                onChange={(event) => setCooldownReason(event.target.value)}
              />
            </label>

            {cooldownError ? (
              <p className="field-error" role="alert">
                {cooldownError}
              </p>
            ) : null}
          </form>
        ) : null}
      </Modal>
    </div>
  );
}
