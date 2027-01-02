/* Overview tab: the v2 minimalist read-out of the cluster snapshot.
 *
 * Privacy rule: anonymous/public views only render aggregate counters — never
 * `alerts[].message`, raw `worker_id`, `online.*.members`, or
 * `recent_verifications[].node_id`. Named `online.provers.members` rows are
 * rendered strictly for authenticated (`connected`) callers.
 */

import { memo, useEffect, useId, useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { hasVerifierPool } from '@/api/config';
import { useSessionAccess } from '@/core/session';
import { useSlidingIndicator } from '@/core/useSlidingIndicator';
import type {
  LiveAlert,
  LiveOutcomes,
  LiveProverMember,
  LiveProverState,
  LiveSnapshot,
  LiveTaskRow,
  LiveVerificationRun,
} from '@/api/live';
import {
  formatClock,
  formatCompact,
  formatDuration,
  formatInteger,
  formatMillis,
  formatRunsHint,
  NOT_REPORTED,
} from '@/core/format';
import { Badge, DataTable, type DataColumn } from '@/components/ui';
import { VerifierCapacityTable } from '@/components/VerifierCapacityTable';
import {
  LEGACY_PROVER_STATE_META,
  normalizeProverState,
  PROVER_STATE_META,
  proverMemberLeasedNodes,
  proverPresenceSummary,
  sortProverMembers,
} from '@/core/proverPresence';
import { verifierPoolStats } from '@/core/verifierPool';
import { PassRateValue } from '@/components/PassRateValue';
import {
  alertAction,
  alertLabel,
  alertSeverity,
  ALERT_SEVERITY_LABEL,
  sortAlerts,
} from '@/core/alerts';
import { hasExactTaskStatusCounts, TASK_STATUS, tierTone } from './types';
import './monitor.css';

export const OverviewTab = memo(function OverviewTab({ snapshot }: { snapshot: LiveSnapshot }) {
  const { bootstrap, connected } = useSessionAccess();
  const showPool = hasVerifierPool(bootstrap);
  const online = snapshot.online;
  const roles = online?.role_counts;
  // role_counts is exclusive. The presence feed includes members with another primary role.
  const provers = proverPresenceSummary(online?.provers);
  const stateTotal = provers.workingCount !== null && provers.connectedCount !== null
    ? provers.workingCount + provers.connectedCount
    : null;
  const proverMembers = useMemo(
    () => (connected ? sortProverMembers(online?.provers?.members) : []),
    [connected, online?.provers?.members],
  );
  const outcomes = snapshot.outcomes;
  const { counts, complete } = useMemo(
    () => statusBreakdown(outcomes, snapshot.tasks_summary),
    [outcomes, snapshot.tasks_summary],
  );
  const active = complete ? counts.find(({ status }) => status === 'ACTIVE')?.count ?? 0 : outcomes?.tasks_active;
  const merged = complete ? counts.find(({ status }) => status === 'MERGED')?.count ?? 0 : outcomes?.tasks_merged;
  const runtime = snapshot.runtime;
  const verifiers = online?.verifiers;
  const poolStats = verifierPoolStats(verifiers);
  const windowSeconds = online?.window_seconds;
  const windowHint = typeof windowSeconds === 'number' && windowSeconds > 0 && Number.isFinite(windowSeconds)
    ? `近 ${windowSeconds % 60 === 0 ? `${windowSeconds / 60} 分钟` : `${windowSeconds} 秒`}活跃`
    : undefined;

  return (
    <div className="monitor-grid">
      <PriorityAlerts alerts={snapshot.alerts ?? []} needsReplan={outcomes?.needs_replan_nodes} />

      <Panel title="在线" meta="成员按主要角色去重，验证节点单独计数" wide>
        <dl className="stats">
          <Stat label="在线节点" value={formatInteger(online?.total_nodes)} unit="个" hint={windowHint} emphasis />
          <Stat label="Prover" value={formatInteger(roles?.prover)} unit="人" />
          {showPool && !poolStats.empty && <Stat label="Verifier" value={formatInteger(roles?.verifier)} unit="个" />}
          <Stat label="Planner" value={formatInteger(roles?.planner)} unit="人" />
          <Stat label="Researcher" value={formatInteger(roles?.researcher)} unit="人" />
        </dl>
        <div className="monitor-scope">
          <strong>证明活动与连接 {withUnit(formatInteger(provers.totalCount), '人')}</strong>
          <span>含兼任其他角色的成员</span>
          {provers.activeLeasedNodes !== null && (
            <span>活跃租约 · <span>正在证明 {formatInteger(provers.activeLeasedNodes)} 个节点</span></span>
          )}
        </div>
        {provers.workingCount !== null && provers.connectedCount !== null && stateTotal === provers.totalCount ? (
          <ProverStateBar working={provers.workingCount} connected={provers.connectedCount} />
        ) : (
          <p className="hint">
            {stateTotal === null ? '状态分项未完整上报' : '状态分项与参与人数不一致'}。
            解题中 {formatInteger(provers.workingCount)} · 待命 {formatInteger(provers.connectedCount)}
          </p>
        )}
        {connected && proverMembers.length > 0 ? <ProverMembersSection members={proverMembers} /> : null}
      </Panel>

      <Panel title="任务" meta="当前快照">
        <dl className="stats">
          <Stat label="任务总数" value={formatInteger(outcomes?.tasks_total)} unit="项" />
          <Stat label="进行中" value={formatInteger(active)} unit="项" />
          <Stat label={complete ? "已合并" : "累计合并"} value={formatInteger(merged)} unit="项" />
          <Stat
            label="待认领节点"
            value={formatInteger(outcomes?.open_nodes)}
            unit="个"
            hint={`已认领 ${withUnit(formatInteger(outcomes?.leased_nodes), '个')}`}
          />
        </dl>
        <TaskStatusBar counts={counts} partial={!complete} />
        <Link className="monitor-link" to="/monitor?tab=tasks">查看任务明细</Link>
      </Panel>

      <Panel title="成果" meta="累计">
        <dl className="stats">
          <Stat label="已验证叶子" value={formatInteger(outcomes?.verified_leaves)} unit="个" />
          <Stat label="采纳拆分" value={formatInteger(outcomes?.accepted_decompositions)} unit="次" />
          <Stat
            label="验证代码"
            value={outcomes?.verified_lines == null ? NOT_REPORTED : (
              <span className="verified-lines">{formatCompact(outcomes.verified_lines)}<small>行</small></span>
            )}
          />
          <Stat label="协助交接" value={formatInteger(outcomes?.assisted_handoffs)} unit="次" />
        </dl>
      </Panel>

      <Panel title="验证集群" meta="当前容量" wide>
        {showPool ? <>
          <dl className="stats">
            <Stat
              label="验证通过率"
              value={<PassRateValue value={runtime?.verify_pass_rate_pct} />}
              hint={formatRunsHint(runtime?.verify_runs_passed, runtime?.verify_runs_total)}
            />
            <Stat
              label="在线 Worker"
              value={poolStats.online}
              unit={poolStats.empty ? undefined : '个'}
              hint={poolStats.registration}
            />
            <Stat label="槽位占用" value={poolStats.slots} />
            <Stat
              label="排队任务"
              value={formatInteger(poolStats.empty ? undefined : verifiers?.queued?.count ?? verifiers?.jobs?.QUEUED)}
              unit="个"
              hint={poolStats.empty ? undefined : `P95 等待 ${formatMillis(verifiers?.queue_wait_ms?.p95)}`}
            />
          </dl>
          <div className="verifier-detail">
            {!poolStats.empty && <VerifierCapacityTable capacity={verifiers?.capacity} />}
            <RecentRuns runs={snapshot.recent_activity?.recent_verifications ?? []} />
          </div>
          <Link className="monitor-link" to="/monitor?tab=models">查看验证节点与调度</Link>
        </> : <p className="hint">当前站点暂未提供独立验证节点的在线和队列统计。</p>}
      </Panel>

      <Panel title="运行" meta="本次实例">
        <dl className="stats runtime-stats">
          <Stat label="Host 版本" value={runtime?.version ? `v${runtime.version}` : NOT_REPORTED} />
          <Stat label="本次运行" value={formatDuration(runtime?.uptime_seconds)} />
          <Stat label="累计编译" value={formatDuration(runtime?.total_compile_seconds)} />
          <Stat
            label="累计活跃"
            value={formatDuration(
              typeof runtime?.total_active_minutes === 'number' ? runtime.total_active_minutes * 60 : null,
            )}
          />
          <Stat label="自报 Token" value={formatCompact(snapshot.tokens?.self_reported_total)} hint="模型自报，未核验" />
        </dl>
      </Panel>
    </div>
  );
});

function Panel({
  title,
  meta,
  wide = false,
  children,
}: {
  title: string;
  meta?: string;
  wide?: boolean;
  children: ReactNode;
}) {
  const headingId = useId();
  return (
    <section className={wide ? 'card panel panel-wide' : 'card panel'} aria-labelledby={headingId}>
      <div className="panel-heading">
        <h2 id={headingId}>{title}</h2>
        {meta ? <span className="panel-meta">{meta}</span> : null}
      </div>
      {children}
    </section>
  );
}

/** Appends a unit only when the metric was actually reported. */
function withUnit(value: string, unit: string): string {
  return value === NOT_REPORTED ? value : `${value} ${unit}`;
}

function Stat({
  label,
  value,
  hint,
  emphasis = false,
  unit,
}: {
  label: string;
  value: ReactNode;
  hint?: string;
  emphasis?: boolean;
  unit?: string;
}) {
  const unitNode = unit && value !== NOT_REPORTED ? <span className="stat-unit">{unit}</span> : null;
  return (
    <div className={emphasis ? 'stat stat-emphasis' : 'stat'}>
      <dt>{label}</dt>
      <dd>
        <span className="stat-value">{value}{unitNode}</span>
        {hint ? <small>{hint}</small> : null}
      </dd>
    </div>
  );
}

/* ---------------------------- prover presence ------------------------------ */

function ProverStateBar({ working, connected }: { working: number; connected: number }) {
  const total = working + connected;
  return (
    <figure className="status-bar prover-state-bar" aria-label="Prover 在线状态分布">
      {total > 0 ? (
        <div className="bar" aria-hidden="true">
          {working > 0 ? <span data-tone="flesh" style={{ flexGrow: working }} /> : null}
          {connected > 0 ? <span data-tone="muted" style={{ flexGrow: connected }} /> : null}
        </div>
      ) : null}
      <figcaption>
        <span className="muted">Prover 状态</span>
        <ul className="legend">
          <li data-tone="flesh" title={PROVER_STATE_META.working.hint}>
            {PROVER_STATE_META.working.label} {formatInteger(working)}
          </li>
          <li data-tone="muted" title={PROVER_STATE_META.connected.hint}>
            {PROVER_STATE_META.connected.label} {formatInteger(connected)}
          </li>
        </ul>
      </figcaption>
    </figure>
  );
}

type ProverStateFilter = 'all' | LiveProverState;

function ProverMembersSection({ members }: { members: LiveProverMember[] }) {
  const [filter, setFilter] = useState<ProverStateFilter>('all');
  const workingCount = useMemo(
    () => members.filter((row) => normalizeProverState(row.state) === 'working').length,
    [members],
  );
  const connectedCount = useMemo(
    () => members.filter((row) => normalizeProverState(row.state) === 'connected').length,
    [members],
  );
  const hasState = workingCount > 0 || connectedCount > 0;

  useEffect(() => {
    if (!hasState && filter !== 'all') setFilter('all');
  }, [hasState, filter]);

  const activeFilter: ProverStateFilter = hasState ? filter : 'all';
  const filterTabsRef = useSlidingIndicator<HTMLDivElement>(activeFilter);
  const visibleMembers = useMemo(
    () =>
      activeFilter === 'all'
        ? members
        : members.filter((row) => normalizeProverState(row.state) === activeFilter),
    [members, activeFilter],
  );

  const columns = useMemo<Array<DataColumn<LiveProverMember>>>(
    () => [
      {
        key: 'member',
        header: '成员',
        mono: true,
        sortValue: (row) => row.member,
        render: (row) => row.member,
      },
      {
        key: 'state',
        header: '状态',
        sortValue: (row) => {
          const state = normalizeProverState(row.state);
          return state === 'working' ? 0 : state === 'connected' ? 1 : 2;
        },
        render: (row) => {
          const state = normalizeProverState(row.state);
          const meta = state ? PROVER_STATE_META[state] : LEGACY_PROVER_STATE_META;
          return (
            <Badge tone={meta.tone} title={meta.hint}>
              {meta.label}
            </Badge>
          );
        },
      },
      {
        key: 'leased',
        header: '活跃租约',
        align: 'right',
        mono: true,
        sortValue: (row) => proverMemberLeasedNodes(row) ?? -1,
        render: (row) => formatInteger(proverMemberLeasedNodes(row)),
      },
      {
        key: 'model',
        header: '模型',
        mono: true,
        sortValue: (row) => row.model_id ?? '',
        render: (row) => {
          const model = row.model_id && row.model_id !== 'unknown' ? row.model_id : null;
          const tier = row.model_tier && row.model_tier !== 'U' ? row.model_tier : null;
          if (!model && !tier) return '—';
          return (
            <span className="prover-model-cell">
              {model ? <span>{model}</span> : null}
              {tier ? <Badge tone={tierTone(tier)}>{tier}</Badge> : null}
            </span>
          );
        },
      },
      {
        key: 'harness',
        header: '客户端',
        mono: true,
        hideOnMobile: true,
        sortValue: (row) => row.harness ?? '',
        render: (row) => (row.harness && row.harness !== 'unknown' ? row.harness : '—'),
      },
      {
        key: 'seen',
        header: '最近活跃',
        align: 'right',
        mono: true,
        hideOnMobile: true,
        sortValue: (row) => (typeof row.last_seen_at === 'number' ? row.last_seen_at : -1),
        render: (row) => (
          <span title={row.last_action && row.last_action !== 'unknown' ? `最近动作：${row.last_action}` : undefined}>
            {formatClock(row.last_seen_at)}
          </span>
        ),
      },
    ],
    [],
  );

  const emptyMessage =
    activeFilter === 'working'
      ? '当前无「解题中」Prover'
      : activeFilter === 'connected'
        ? '当前无「已接入待命」Prover'
        : '当前暂无在线 Prover';

  return (
    <section className="prover-members" aria-label="在线 Prover 成员">
      <div className="prover-members-head">
        <div className="prover-members-title">
          <h3>在线 Prover 成员</h3>
          <span className="panel-meta">本次返回 <span>共 {formatInteger(members.length)} 位</span></span>
        </div>
        {hasState ? (
          <div ref={filterTabsRef} className="filter-pills sliding-tabs" role="group" aria-label="按 Prover 状态筛选">
            <span className="sliding-indicator" aria-hidden="true" />
            {(
              [
                ['all', '全部', members.length],
                ['working', PROVER_STATE_META.working.label, workingCount],
                ['connected', PROVER_STATE_META.connected.label, connectedCount],
              ] as const
            ).map(([key, label, count]) => {
              const isEmpty = key !== 'all' && count === 0 && activeFilter !== key;
              return (
                <button
                  key={key}
                  type="button"
                  className="filter-pill"
                  data-empty={isEmpty ? 'true' : undefined}
                  title={isEmpty ? `当前暂无「${label}」Prover` : undefined}
                  aria-pressed={activeFilter === key}
                  onClick={() => setFilter(key)}
                >
                  <span>{label}</span>
                  <span className="filter-pill-count">{formatInteger(count)}</span>
                </button>
              );
            })}
          </div>
        ) : null}
      </div>
      <DataTable
        rows={visibleMembers}
        columns={columns}
        rowKey={(row) => row.member}
        label="在线 Prover 成员列表"
        filterKey={activeFilter}
        pageSize={10}
        empty={emptyMessage}
      />
    </section>
  );
}

/* ------------------------------- task statuses ------------------------------ */

export function taskStatusCounts(tasks: LiveTaskRow[]): Array<{ status: string; count: number }> {
  const counts = new Map<string, number>();
  for (const task of tasks) {
    const status = task.status || 'UNKNOWN';
    counts.set(status, (counts.get(status) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([status, count]) => ({ status, count }))
    .sort((a, b) => b.count - a.count);
}

// Hosts can include exact status counts even when they omit the detailed catalogue.
// Invalid group totals must not replace the independently reported cumulative merges.
function statusBreakdown(
  outcomes?: LiveOutcomes & { task_status_counts?: Record<string, number> },
  tasks: LiveTaskRow[] = [],
) {
  const total = outcomes?.tasks_total;
  const groups = outcomes?.task_status_counts;
  if (groups && hasExactTaskStatusCounts(outcomes)) {
    const counts = Object.entries(groups).filter(([, count]) => count > 0)
      .map(([status, count]) => ({ status, count }))
      .sort((a, b) => b.count - a.count);
    return { counts, complete: true };
  }
  const complete = tasks.length === total && tasks.every((task) => task.task_id && task.status)
    && new Set(tasks.map((task) => task.task_id)).size === tasks.length;
  return { counts: taskStatusCounts(tasks), complete };
}

function TaskStatusBar({ counts, partial }: { counts: ReturnType<typeof taskStatusCounts>; partial: boolean }) {
  const total = counts.reduce((sum, item) => sum + item.count, 0);
  if (!total) return <p className="muted">{partial ? '暂无任务明细' : '暂无任务'}</p>;
  return (
    <figure className="status-bar">
      <div className="bar" aria-hidden="true">
        {counts.map(({ status, count }) => (
          <span
            key={status}
            data-tone={TASK_STATUS[status]?.tone ?? 'muted'}
            style={{ flexGrow: count }}
          />
        ))}
      </div>
      <figcaption>
        {partial && <span className="muted">以下为当前返回的 {formatInteger(total)} 项任务</span>}
        <ul className="legend">
          {counts.map(({ status, count }) => (
            <li
              key={status}
              data-tone={TASK_STATUS[status]?.tone ?? 'muted'}
              title={TASK_STATUS[status] ? undefined : status}
            >
              {TASK_STATUS[status]?.label ?? '其他状态'} {formatInteger(count)}
            </li>
          ))}
        </ul>
      </figcaption>
    </figure>
  );
}

/* ------------------------------ verifier detail ----------------------------- */

function RecentRuns({ runs }: { runs: LiveVerificationRun[] }) {
  if (!runs.length) return null;
  const ordered = [...runs].reverse();
  const passed = runs.filter((run) => run.ok === true).length;
  const failed = runs.filter((run) => run.ok === false).length;
  const unknown = runs.length - passed - failed;
  return (
    <section className="recent-runs" aria-label="最近验证记录">
      <div className="recent-runs-head">
        <span>最近 {runs.length} 次验证</span>
        <span className="run-legend">
          <span data-ok="true">通过 {passed}</span>
          <span data-ok="false">失败 {failed}</span>
          {unknown > 0 && <span>未上报 {unknown}</span>}
        </span>
      </div>
      <ol className="run-list">
        {ordered.map((run, index) => (
          <li key={run.run_id ?? index} data-ok={typeof run.ok === 'boolean' ? String(run.ok) : undefined}>
            <span className="run-outcome">{run.ok === true ? '通过' : run.ok === false ? '失败' : NOT_REPORTED}</span>
            <span className="run-tier">{run.tier || '默认档位'}</span>
            <span className="run-duration">{formatMillis(run.duration_ms)}</span>
          </li>
        ))}
      </ol>
    </section>
  );
}

/* ---------------------------------- alerts ---------------------------------- */

export { alertLabel };

function PriorityAlerts({ alerts, needsReplan }: { alerts: LiveAlert[]; needsReplan?: number }) {
  const { connected } = useSessionAccess();
  if (!alerts.length) return null;
  const ordered = sortAlerts(alerts);
  return (
    <section className="card priority-alerts panel-wide" aria-labelledby="priority-alerts-heading">
      <div className="priority-alerts-heading">
        <div>
          <p className="eyebrow">需要处理</p>
          <h2 id="priority-alerts-heading">{ordered.length} 项需要关注</h2>
        </div>
        <span className="panel-meta">按严重程度排序</span>
      </div>
      <ul className="priority-alert-list">
        {ordered.map((alert, index) => {
          const severity = alertSeverity(alert);
          const action = alertAction(alert);
          const ids = (alert as LiveAlert & { task_ids?: string[] }).task_ids;
          const targets = connected && alert.code === 'NEEDS_REPLAN' && Array.isArray(ids)
            ? [...new Set(ids.filter((id) => typeof id === 'string' && id.trim()))]
            : [];
          return (
            <li
              key={`${alert.code ?? 'alert'}-${index}`}
              className="priority-alert"
              data-severity={severity}
              title={alert.code || undefined}
            >
              <span className="alert-severity">{ALERT_SEVERITY_LABEL[severity]}</span>
              <div className="priority-alert-label">
                <span>{alertLabel(alert, needsReplan)}</span>
                {targets.length > 0 && (
                  <details className="monitor-targets">
                    <summary>涉及 {formatInteger(targets.length)} 个任务</summary>
                    {targets.map((id) => (
                      <Link key={id} to={`/workbench/${encodeURIComponent(id)}`}>{id}</Link>
                    ))}
                  </details>
                )}
              </div>
              <Link className="button button-small" to={action.to}>
                {action.label}
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
