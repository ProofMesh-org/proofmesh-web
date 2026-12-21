/* Tab 1: 总览与运维 (overview)
 *
 * Reads GET /api/admin/overview: runtime status, verification queue & module builds,
 * outcome stats, system alerts, pending GitHub binding callout, maintenance mode toggle
 * (POST /api/admin/maintenance { enabled }), and hot config reload (POST /api/admin/reload).
 */

import { useState } from 'react';
import { hasVerifierPool } from '@/api/config';
import { ApiError, errorMessage } from '@/api/client';
import { commands } from '@/api/endpoints';
import type { AdminOverview, CommandResult } from '@/api/types';
import { Badge, DataTable, useConfirm, useToast, type DataColumn } from '@/components/ui';
import { PassRateValue } from '@/components/PassRateValue';
import { formatCompact, formatDuration, formatInteger } from '@/core/format';
import { useSession } from '@/core/session';
import { formatTimestamp, isCapabilityUnavailableError, RELOAD_LABELS } from './utils';

interface BuildDetailRow {
  module: string;
  status: string;
  assigned_worker: string;
  attempts: number;
  waiting_jobs: number;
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
      attempts: typeof item.attempts === 'number' ? item.attempts : 0,
      waiting_jobs: typeof item.waiting_jobs === 'number' ? item.waiting_jobs : 0,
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
  const confirm = useConfirm();
  const toast = useToast();

  const [maintBusy, setMaintBusy] = useState(false);
  const [reloadBusy, setReloadBusy] = useState(false);
  const [reloadResult, setReloadResult] = useState<string>('');
  const [reloadUnavailable, setReloadUnavailable] = useState(false);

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
  const verifiers = online?.verifiers;
  const roles = online?.role_counts;
  const alerts = overview.live?.alerts ?? [];
  const maintenanceEnabled = Boolean(overview.maintenance?.enabled);
  const maintenanceUpdatedAt = overview.maintenance?.updated_at;
  const pendingGithub = overview.github?.requests?.length ?? 0;
  const reloadSupported =
    overview.config?.reload_supported === true &&
    overview.config?.reload_status !== 'unsupported' &&
    !reloadUnavailable;

  const uptimeSeconds =
    typeof runtime?.uptime_seconds === 'number'
      ? runtime.uptime_seconds
      : typeof runtime?.server_time === 'number' && typeof runtime?.host_started_at === 'number'
        ? Math.max(0, runtime.server_time - runtime.host_started_at)
        : null;

  const toggleMaintenance = async () => {
    if (maintBusy) return;
    const next = !maintenanceEnabled;
    const ok = await confirm({
      title: next ? '开启维护模式' : '关闭维护模式',
      body: next
        ? '开启维护模式后，Host 将暂停新任务派发并在监控与管理页面显示维护提示。确认开启？'
        : '关闭维护模式后，集群将恢复正常任务派发与调度。确认关闭？',
      confirmLabel: next ? '确认开启维护' : '恢复正常运行',
      tone: next ? 'danger' : 'default',
    });
    if (!ok) return;
    setMaintBusy(true);
    try {
      const result = await commands.setMaintenance(client, next);
      toast.show(result.enabled ? '维护模式已开启' : '维护模式已关闭', { tone: 'success' });
      onRefresh();
    } catch (err) {
      toast.show(`切换维护模式失败：${errorMessage(err)}`, { tone: 'error' });
    } finally {
      setMaintBusy(false);
    }
  };

  const triggerReload = async () => {
    if (reloadBusy) return;
    const ok = await confirm({
      title: '热重载部署配置',
      body: '将重新加载 Host 的部署配置文件并在当前进行中请求结束后生效，确定立即重载？',
      confirmLabel: '确认重载',
    });
    if (!ok) return;
    setReloadBusy(true);
    try {
      const result: CommandResult = await commands.reloadConfiguration(client);
      const statusCode = typeof result.reload_status === 'string' ? result.reload_status : 'applied';
      const label = RELOAD_LABELS[statusCode] ?? statusCode;
      const countPart = typeof result.reloads === 'number' ? `（累计第 ${result.reloads} 次）` : '';
      const summary = `配置热重载完成：${label}${countPart}`;
      setReloadResult(summary);
      toast.show(summary, { tone: 'success' });
      onRefresh();
    } catch (err) {
      if (err instanceof ApiError && (err.status === 404 || err.status === 501)) {
        setReloadUnavailable(true);
        const msg = '当前 Host 不支持配置热重载，请修改环境变量或部署配置后重启服务生效。';
        setReloadResult(msg);
        toast.show(msg, { tone: 'error' });
      } else {
        const msg = `配置热重载失败：${errorMessage(err)}`;
        setReloadResult(msg);
        toast.show(msg, { tone: 'error' });
      }
    } finally {
      setReloadBusy(false);
    }
  };

  const builds = readBuildDetails(verifiers);
  const buildColumns: Array<DataColumn<BuildDetailRow>> = [
    { key: 'module', header: '模块', render: (row) => row.module, mono: true, sortValue: (row) => row.module },
    {
      key: 'status',
      header: '构建状态',
      render: (row) => <Badge tone={buildTone(row.status)}>{row.status}</Badge>,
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

  const deploymentRows: DeploymentRow[] = (overview.config?.deployment ?? []).map(([label, value, source]) => ({
    label,
    value: typeof value === 'boolean' ? (value ? '是' : '否') : String(value ?? '—'),
    source,
  }));
  const deploymentColumns: Array<DataColumn<DeploymentRow>> = [
    { key: 'label', header: '配置项', render: (row) => row.label },
    { key: 'value', header: '生效值', render: (row) => <div className="admin-cell-wrap">{row.value}</div> },
    { key: 'source', header: '来源', render: (row) => row.source, mono: true, hideOnMobile: true },
  ];

  const capacityEntries = Object.entries(verifiers?.capacity ?? {});

  return (
    <div className="admin-panel">
      {pendingGithub > 0 ? (
        <div className="admin-callout" data-tone="pit" role="status">
          <div className="admin-callout-body">
            <strong>待审批 GitHub 绑定申请（{formatInteger(pendingGithub)} 条）</strong>
            <span className="hint">有成员提交了旧令牌到 GitHub 账号的绑定请求，请及时核准或拒绝。</span>
          </div>
          <button
            type="button"
            className="button button-small button-primary"
            onClick={() => onSelectTab('github')}
          >
            前往审批
          </button>
        </div>
      ) : null}

      <div className="admin-ops-grid">
        <section className="card" aria-labelledby="admin-maint-heading">
          <div className="card-head">
            <h2 id="admin-maint-heading">维护模式</h2>
            <Badge tone={maintenanceEnabled ? 'pit' : 'flesh'}>
              {maintenanceEnabled ? '维护中' : '运行正常'}
            </Badge>
          </div>
          <div className="admin-op-row">
            <div className="admin-op-info">
              <strong>{maintenanceEnabled ? '当前已暂停新任务派发' : '集群正在正常派发任务'}</strong>
              <span className="hint">
                {maintenanceUpdatedAt && maintenanceUpdatedAt > 0
                  ? `最近变更：${formatTimestamp(maintenanceUpdatedAt)}`
                  : '切换维护状态会立即通知所有接入客户端与大屏。'}
              </span>
            </div>
            <button
              type="button"
              className={`button button-small ${maintenanceEnabled ? 'button-primary' : 'button-danger'}`}
              disabled={maintBusy}
              onClick={() => void toggleMaintenance()}
            >
              {maintBusy ? '处理中…' : maintenanceEnabled ? '关闭维护模式' : '开启维护模式'}
            </button>
          </div>
        </section>

        <section className="card" aria-labelledby="admin-reload-heading">
          <div className="card-head">
            <h2 id="admin-reload-heading">配置变更与生效</h2>
            <Badge
              tone={
                !reloadSupported
                  ? 'muted'
                  : overview.config?.reload_status === 'rejected'
                    ? 'pit'
                    : 'skin'
              }
            >
              {!reloadSupported
                ? RELOAD_LABELS.unsupported
                : (RELOAD_LABELS[overview.config?.reload_status ?? ''] ?? overview.config?.reload_status ?? '已就绪')}
            </Badge>
          </div>
          <div className="admin-op-row">
            <div className="admin-op-info">
              <strong>{reloadSupported ? '重新读取部署配置' : '配置变更需重启生效'}</strong>
              <span className="hint" role="status" aria-live="polite">
                {reloadResult ||
                  (reloadSupported
                    ? '修改令牌文件或部署参数后可在此触发热重载，无需中断 Host。'
                    : '当前纯 Rust pm-host 不支持运行期热重载，修改环境变量或部署参数后请通过重启服务生效。')}
              </span>
            </div>
            {reloadSupported ? (
              <button
                type="button"
                className="button button-small"
                disabled={reloadBusy}
                onClick={() => void triggerReload()}
              >
                {reloadBusy ? '重载中…' : '热重载配置'}
              </button>
            ) : null}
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
                  P {formatInteger(roles?.planner)} · Pr {formatInteger(roles?.prover)}
                  {showPool && ` · V ${formatInteger(verifiers?.online_workers ?? roles?.verifier)}`}
                </small>
              </dd>
            </div>
            <div className="stat">
              <dt>验证通过率</dt>
              <dd>
                <PassRateValue value={runtime?.verify_pass_rate_pct} />
                <small>
                  {formatInteger(runtime?.verify_runs_passed)} / {formatInteger(runtime?.verify_runs_total)} 次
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
                <small>待重拆 {formatInteger(outcomes?.needs_replan_nodes)}</small>
              </dd>
            </div>
            <div className="stat">
              <dt>验证代码</dt>
              <dd>
                <span className="stat-value">{formatCompact(outcomes?.verified_lines)}</span>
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
                  <span className="stat-value">{formatInteger(verifiers?.jobs?.QUEUED ?? 0)}</span>
                </dd>
              </div>
              <div className="stat">
                <dt>执行中</dt>
                <dd>
                  <span className="stat-value">{formatInteger(verifiers?.jobs?.CLAIMED ?? 0)}</span>
                  <small>
                    槽位 {formatInteger(verifiers?.busy_slots)} / {formatInteger(verifiers?.total_slots)}
                  </small>
                </dd>
              </div>
              <div className="stat">
                <dt>已完成</dt>
                <dd>
                  <span className="stat-value">{formatInteger(verifiers?.jobs?.DONE ?? 0)}</span>
                </dd>
              </div>
              <div className="stat">
                <dt>失败 / 过期</dt>
                <dd>
                  <span className="stat-value">
                    {formatInteger(verifiers?.jobs?.FAILED ?? 0)} / {formatInteger(verifiers?.jobs?.EXPIRED ?? 0)}
                  </span>
                </dd>
              </div>
            </dl>

            {capacityEntries.length > 0 ? (
              <div className="stack" data-gap="sm" style={{ marginTop: 22 }}>
                <table className="capacity">
                  <caption>各验证能力容量</caption>
                  <thead>
                    <tr>
                      <th scope="col">能力 / 后端</th>
                      <th scope="col">可派节点</th>
                      <th scope="col">空闲槽位</th>
                      <th scope="col">排队作业</th>
                    </tr>
                  </thead>
                  <tbody>
                    {capacityEntries.map(([kind, cap]) => (
                      <tr key={kind} data-idle={cap.workers ? undefined : 'true'}>
                        <th scope="row">{kind}</th>
                        <td>{formatInteger(cap.workers)}</td>
                        <td>{formatInteger(cap.free_slots)}</td>
                        <td>{formatInteger(cap.queued)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}

            {builds.length > 0 ? (
              <div style={{ marginTop: 20 }}>
                <DataTable
                  rows={builds}
                  columns={buildColumns}
                  rowKey={(row) => `${row.module}:${row.assigned_worker}`}
                  caption="依赖模块构建状态"
                  pageSize={0}
                />
              </div>
            ) : null}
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
                <li key={`${alert.code}-${index}`} data-severity={alert.severity || 'info'}>
                  <Badge tone={alert.severity === 'warning' || alert.severity === 'critical' || alert.severity === 'warn' ? 'pit' : 'muted'}>
                    {alert.code}
                  </Badge>
                  <span>{alert.message}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      {deploymentRows.length > 0 ? (
        <details className="admin-details">
          <summary>
            <span>部署配置与生效值</span>
            <span className="card-meta">{deploymentRows.length} 项</span>
          </summary>
          <DataTable
            rows={deploymentRows}
            columns={deploymentColumns}
            rowKey={(row) => row.label}
            label="部署配置"
            pageSize={0}
          />
        </details>
      ) : null}
    </div>
  );
}
