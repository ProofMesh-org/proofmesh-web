/* Tab 1: 总览与运维 (overview)
 *
 * Reads GET /api/admin/overview: runtime status, verification queue & module builds,
 * outcome stats, system alerts, maintenance mode toggle
 * (POST /api/admin/maintenance { enabled }), and read-only deployment config status.
 */

import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { hasVerifierPool } from '@/api/config';
import { errorMessage } from '@/api/client';
import { commands } from '@/api/endpoints';
import type { AdminOverview } from '@/api/types';
import { Badge, DataTable, useToast, type DataColumn } from '@/components/ui';
import { PassRateValue } from '@/components/PassRateValue';
import { alertAction, alertLabel, alertSeverity, ALERT_SEVERITY_LABEL, sortAlerts } from '@/core/alerts';
import { formatCompact, formatDuration, formatInteger, formatRunsHint, NOT_REPORTED } from '@/core/format';
import { VerifierCapacityTable } from '@/components/VerifierCapacityTable';
import { verifierPoolStats } from '@/core/verifierPool';
import { useSession } from '@/core/session';
import { AdminPreview, uncertainWrite, useAdminConfirm } from './AdminPreview';
import { formatTimestamp, isCapabilityUnavailableError, jobCount, reportedCount, RELOAD_LABELS } from './utils';

interface BuildDetailRow {
  module: string;
  status: string;
  assigned_worker: string;
  attempts?: number;
  waiting_jobs?: number;
  diagnostic: string;
}

interface DeploymentRow {
  label: string;
  value: string;
  source: string;
}

function readBuildDetails(verifiers: unknown): BuildDetailRow[] {
  if (!verifiers || typeof verifiers !== 'object') return [];
  const raw = (verifiers as { build_details?: unknown }).build_details;
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
    .map((item) => ({
      module: String(item.module ?? ''),
      status: String(item.status ?? ''),
      assigned_worker: String(item.assigned_worker ?? '—'),
      attempts: typeof item.attempts === 'number' ? reportedCount(item.attempts) : undefined,
      waiting_jobs: typeof item.waiting_jobs === 'number' ? reportedCount(item.waiting_jobs) : undefined,
      diagnostic: String(item.diagnostic ?? '—'),
    }));
}

function buildTone(status: string): 'flesh' | 'skin' | 'pit' | 'muted' {
  const upper = status.toUpperCase();
  if (upper === 'READY' || upper === 'OK' || upper === 'DONE') return 'flesh';
  if (upper === 'BUILDING' || upper === 'PENDING') return 'skin';
  if (upper === 'FAILED' || upper === 'ERROR') return 'pit';
  return 'muted';
}

const BUILD_STATUS_LABEL: Record<string, string> = {
  READY: '构建就绪',
  OK: '构建就绪',
  DONE: '构建完成',
  BUILDING: '构建中',
  PENDING: '等待构建',
  FAILED: '构建失败',
  ERROR: '构建失败',
};

function buildStatusLabel(status: string): string {
  return BUILD_STATUS_LABEL[status.toUpperCase()] ?? '未知状态';
}

const BUILD_COLUMNS: Array<DataColumn<BuildDetailRow>> = [
  { key: 'module', header: '模块', render: (row) => row.module, mono: true, sortValue: (row) => row.module },
  {
    key: 'status',
    header: '构建状态',
    render: (row) => <Badge tone={buildTone(row.status)} title={row.status}>{buildStatusLabel(row.status)}</Badge>,
    sortValue: (row) => row.status,
  },
  { key: 'worker', header: '构建节点', render: (row) => row.assigned_worker, mono: true, hideOnMobile: true },
  { key: 'attempts', header: '尝试次数', render: (row) => formatInteger(row.attempts), align: 'right', mono: true },
  { key: 'waiting', header: '等待作业', render: (row) => formatInteger(row.waiting_jobs), align: 'right', mono: true },
  {
    key: 'diagnostic',
    header: '诊断信息',
    render: (row) => <div className="admin-cell-wrap">{row.diagnostic}</div>,
  },
];

const DEPLOYMENT_COLUMNS: Array<DataColumn<DeploymentRow>> = [
  { key: 'label', header: '配置项', render: (row) => row.label },
  { key: 'value', header: '生效值', render: (row) => <div className="admin-cell-wrap">{row.value}</div> },
  { key: 'source', header: '来源', render: (row) => row.source, mono: true, hideOnMobile: true },
];

export interface OverviewTabProps {
  overview: AdminOverview | null;
  loading: boolean;
  error: Error | null;
  onRefresh: () => void;
  onSelectTab: (tab: 'github' | 'verifiers' | 'config' | 'goldbach') => void;
}

export function OverviewTab({ overview, loading, error, onRefresh, onSelectTab }: OverviewTabProps) {
  const { client, bootstrap } = useSession();
  const showPool = hasVerifierPool(bootstrap);
  const { review } = useAdminConfirm(JSON.stringify([overview?.maintenance, Boolean(error)]));
  const toast = useToast();

  const [maintBusy, setMaintBusy] = useState(false);

  const verifiers = overview?.live?.online?.verifiers;
  const alerts = useMemo(() => sortAlerts(overview?.live?.alerts ?? []), [overview?.live?.alerts]);
  const builds = useMemo(() => readBuildDetails(verifiers), [verifiers]);
  const deploymentRows = useMemo<DeploymentRow[]>(
    () =>
      (overview?.config?.deployment ?? []).map(([label, value, source]) => ({
        label,
        value: typeof value === 'boolean' ? (value ? '是' : '否') : String(value ?? '—'),
        source,
      })),
    [overview?.config?.deployment],
  );

  if (!overview && loading) {
    return (
      <div className="monitor-grid" aria-busy="true">
        {[0, 1, 2, 3].map((idx) => (
          <div key={idx} className="card skeleton-card" />
        ))}
      </div>
    );
  }

  if (!overview && error) {
    return (
      <section className="card empty-state" role="alert">
        <p>
          {isCapabilityUnavailableError(error)
            ? '当前 Host 未启用管理概览能力组（admin-control，GET /api/admin/overview 返回 404），请检查 PROOFMESH_CAPABILITIES 配置。'
            : `读取管理总览失败：${errorMessage(error)}`}
        </p>
        <button type="button" className="button button-small" onClick={onRefresh}>
          重试
        </button>
      </section>
    );
  }

  if (!overview) return null;

  const runtime = overview.live?.runtime;
  const online = overview.live?.online;
  const outcomes = overview.live?.outcomes;
  const poolStats = verifierPoolStats(verifiers);
  const job = (value?: number) => formatInteger(jobCount(value, poolStats.empty));
  const roles = online?.role_counts;
  const verifiedLinesText = formatCompact(outcomes?.verified_lines);
  const maintenanceKnown = typeof overview.maintenance?.enabled === 'boolean' && !error;
  const maintenanceEnabled = overview.maintenance?.enabled === true;
  const maintenanceUpdatedAt = overview.maintenance?.updated_at;
  const reloadStatus = overview.config?.reload_status;

  const uptimeSeconds =
    typeof runtime?.uptime_seconds === 'number'
      ? runtime.uptime_seconds
      : typeof runtime?.server_time === 'number' && typeof runtime?.host_started_at === 'number'
        ? Math.max(0, runtime.server_time - runtime.host_started_at)
        : null;

  const toggleMaintenance = async () => {
    if (maintBusy || !maintenanceKnown) return;
    const next = !maintenanceEnabled;
    const ok = await review({
      title: next ? '开启维护模式' : '关闭维护模式',
      body: (
        <AdminPreview rows={[['全站维护', next ? '关闭 → 开启' : '开启 → 关闭']]}>
          <p>{next
            ? '全站将暂停新任务派发与写操作，已在验证节点执行的作业会继续结算。请保留管理会话，可在控制台的维护模式恢复入口关闭维护。'
            : '全站将恢复任务派发、写操作与调度，需要时可再次开启维护。'}</p>
        </AdminPreview>
      ),
      confirmLabel: next ? '确认开启维护' : '恢复正常运行',
    });
    if (!ok) return;
    setMaintBusy(true);
    try {
      const result = await commands.setMaintenance(client, next);
      if (result.enabled !== next) throw new Error('Host 返回状态与预期不符。');
      toast.show(result.enabled ? '维护模式已开启' : '维护模式已关闭', { tone: 'success' });
      onRefresh();
    } catch (err) {
      if (uncertainWrite(err)) {
        toast.show('维护切换结果尚未确认。正在重新读取站点状态，未自动重试。', { tone: 'error' });
        onRefresh();
      } else {
        toast.show(`切换维护模式失败：${errorMessage(err)}`, { tone: 'error' });
      }
    } finally {
      setMaintBusy(false);
    }
  };

  return (
    <div className="admin-panel">
      <div className="admin-ops-grid">
        <section className="card" aria-labelledby="admin-maint-heading">
          <div className="card-head">
            <h2 id="admin-maint-heading">维护模式</h2>
            <Badge tone={!maintenanceKnown ? 'muted' : maintenanceEnabled ? 'pit' : 'flesh'}>
              {!maintenanceKnown ? '状态待确认' : maintenanceEnabled ? '维护中' : '运行正常'}
            </Badge>
          </div>
          <div className="admin-op-row">
            <div className="admin-op-info">
              <strong>{!maintenanceKnown ? '请先刷新总览核对维护状态' : maintenanceEnabled ? '当前已暂停新任务派发' : '集群正在正常派发任务'}</strong>
              <span className="hint">
                {maintenanceUpdatedAt && maintenanceUpdatedAt > 0
                  ? `最近变更：${formatTimestamp(maintenanceUpdatedAt)}`
                  : '切换维护状态会立即通知所有接入客户端与大屏。'}
              </span>
            </div>
            <button
              type="button"
              className={`button button-small ${maintenanceEnabled ? 'button-primary' : 'button-danger'}`}
              disabled={maintBusy || !maintenanceKnown}
              onClick={() => void toggleMaintenance()}
            >
              {maintBusy ? '处理中…' : maintenanceEnabled ? '关闭维护模式' : '开启维护模式'}
            </button>
          </div>
        </section>

        <section className="card" aria-labelledby="admin-reload-heading">
          <div className="card-head">
            <h2 id="admin-reload-heading">配置变更与生效</h2>
            <Badge tone={reloadStatus === 'rejected' ? 'pit' : 'muted'}>
              {RELOAD_LABELS[reloadStatus ?? ''] ?? RELOAD_LABELS.unsupported}
            </Badge>
          </div>
          <div className="admin-op-row">
            <div className="admin-op-info">
              <strong>配置变更需重启生效</strong>
              <span className="hint" role="status" aria-live="polite">
                当前纯 Rust pm-host 不支持运行期热重载，修改环境变量或部署参数后请通过重启服务生效。
              </span>
            </div>
          </div>
        </section>
      </div>

      <div className="monitor-grid">
        <section className="card panel" aria-labelledby="admin-runtime-heading">
          <div className="card-head">
            <h2 id="admin-runtime-heading">运行时状态</h2>
            <span className="card-meta">{runtime?.backend ?? verifiers?.backend ?? 'host'}</span>
          </div>
          <dl className="stats">
            <div className="stat">
              <dt>Host 版本</dt>
              <dd>
                <span className="stat-value stat-text">{runtime?.version ? `v${runtime.version}` : '—'}</span>
                <small>运行时长 {formatDuration(uptimeSeconds)}</small>
              </dd>
            </div>
            <div className="stat">
              <dt>在线节点</dt>
              <dd>
                <span className="stat-value">{formatInteger(online?.total_nodes)}</span>
                <small>
                  Planner {formatInteger(roles?.planner)} · Prover {formatInteger(roles?.prover)}
                  {showPool && !poolStats.empty && ` · Verifier ${formatInteger(verifiers?.online_workers ?? roles?.verifier)}`}
                </small>
              </dd>
            </div>
            <div className="stat">
              <dt>验证通过率</dt>
              <dd>
                <PassRateValue value={runtime?.verify_pass_rate_pct} />
                <small>
                  {formatRunsHint(runtime?.verify_runs_passed, runtime?.verify_runs_total)}
                </small>
              </dd>
            </div>
            <div className="stat">
              <dt>累计编译</dt>
              <dd>
                <span className="stat-value">{formatDuration(runtime?.total_compile_seconds)}</span>
                <small>
                  活跃 {formatDuration(typeof runtime?.total_active_minutes === 'number' ? runtime.total_active_minutes * 60 : null)}
                </small>
              </dd>
            </div>
          </dl>
        </section>

        <section className="card panel" aria-labelledby="admin-outcomes-heading">
          <div className="card-head">
            <h2 id="admin-outcomes-heading">成果统计</h2>
            <span className="card-meta">任务与证明</span>
          </div>
          <dl className="stats">
            <div className="stat">
              <dt>活跃任务</dt>
              <dd>
                <span className="stat-value">{formatInteger(outcomes?.tasks_active)}</span>
                <small>
                  已合并 {formatInteger(outcomes?.tasks_merged)} / 共 {formatInteger(outcomes?.tasks_total)}
                </small>
              </dd>
            </div>
            <div className="stat">
              <dt>已验证叶子</dt>
              <dd>
                <span className="stat-value">{formatInteger(outcomes?.verified_leaves)}</span>
                <small>采纳拆分 {formatInteger(outcomes?.accepted_decompositions)}</small>
              </dd>
            </div>
            <div className="stat">
              <dt>开放 / 租约</dt>
              <dd>
                <span className="stat-value">
                  {formatInteger(outcomes?.open_nodes)} / {formatInteger(outcomes?.leased_nodes)}
                </span>
                <small>待重规划 {formatInteger(outcomes?.needs_replan_nodes)}</small>
              </dd>
            </div>
            <div className="stat">
              <dt>验证代码</dt>
              <dd>
                <span className="stat-value">
                  {verifiedLinesText}
                  {verifiedLinesText === NOT_REPORTED ? null : <span className="stat-unit">行</span>}
                </span>
                <small>待审提案 {formatInteger(outcomes?.pending_replan_proposals)}</small>
              </dd>
            </div>
          </dl>
        </section>

        {showPool && (
          <section className="card panel panel-wide" aria-labelledby="admin-queue-heading">
            <div className="card-head">
              <h2 id="admin-queue-heading">验证作业队列与构建状态</h2>
              <button type="button" className="text-button" onClick={() => onSelectTab('verifiers')}>
                查看节点明细
              </button>
            </div>
            <dl className="stats">
              <div className="stat">
                <dt>排队中</dt>
                <dd>
                  <span className="stat-value">{job(verifiers?.jobs?.QUEUED)}</span>
                </dd>
              </div>
              <div className="stat">
                <dt>执行中</dt>
                <dd>
                  <span className="stat-value">{job(verifiers?.jobs?.CLAIMED)}</span>
                  <small>{poolStats.empty ? poolStats.registration : `槽位 ${poolStats.slots}`}</small>
                </dd>
              </div>
              <div className="stat">
                <dt>已完成</dt>
                <dd>
                  <span className="stat-value">{job(verifiers?.jobs?.DONE)}</span>
                </dd>
              </div>
              <div className="stat">
                <dt>失败 / 过期</dt>
                <dd>
                  <span className="stat-value">
                    {job(verifiers?.jobs?.FAILED)} / {job(verifiers?.jobs?.EXPIRED)}
                  </span>
                </dd>
              </div>
            </dl>

            {!poolStats.empty && Object.keys(verifiers?.capacity ?? {}).length > 0 ? (
              <div style={{ marginTop: 22 }}>
                <VerifierCapacityTable capacity={verifiers?.capacity} caption="各验证能力容量" />
              </div>
            ) : null}

            <div style={{ marginTop: 20 }}>
              {builds.length > 0 ? (
                <DataTable
                  rows={builds}
                  columns={BUILD_COLUMNS}
                  rowKey={(row) => `${row.module}:${row.assigned_worker}`}
                  caption="依赖模块构建状态"
                  pageSize={0}
                />
              ) : (
                <details className="admin-details" data-empty="true">
                  <summary>
                    <span>依赖模块构建状态</span>
                    <span className="card-meta">0 项</span>
                  </summary>
                  <p className="muted" style={{ padding: '12px 16px', margin: 0 }}>
                    当前无待构建或异常的依赖模块记录。
                  </p>
                </details>
              )}
            </div>
          </section>
        )}
        <section className="card panel panel-wide" aria-labelledby="admin-alerts-heading">
          <div className="card-head">
            <h2 id="admin-alerts-heading">系统告警</h2>
            <Badge tone={alerts.length > 0 ? 'pit' : 'flesh'}>
              {alerts.length > 0 ? `${alerts.length} 条告警` : '一切正常'}
            </Badge>
          </div>
          {alerts.length === 0 ? (
            <p className="muted">当前没有集群告警。</p>
          ) : (
            <ul className="alerts">
              {alerts.map((alert, index) => (
                <li key={`${alert.code}-${index}`} data-severity={alertSeverity(alert)}>
                  <div className="admin-alert-heading">
                    <span className="alert-severity">{ALERT_SEVERITY_LABEL[alertSeverity(alert)]}</span>
                    <strong>{alertLabel(alert, outcomes?.needs_replan_nodes)}</strong>
                  </div>
                  <span className="hint">{alert.message}</span>
                  <Link className="text-link" to={alertAction(alert).to}>
                    {alertAction(alert).label}
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      <details className="admin-details" data-empty={deploymentRows.length === 0 ? 'true' : undefined}>
        <summary>
          <span>部署配置与生效值</span>
          <span className="card-meta">{deploymentRows.length} 项</span>
        </summary>
        {deploymentRows.length === 0 ? (
          <p className="muted" style={{ padding: '12px 16px', margin: 0 }}>
            当前 Host 未返回只读部署配置条目。
          </p>
        ) : (
          <DataTable
            rows={deploymentRows}
            columns={DEPLOYMENT_COLUMNS}
            rowKey={(row) => row.label}
            label="部署配置"
            pageSize={0}
          />
        )}
      </details>
    </div>
  );
}
