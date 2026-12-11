/* 管理员控制台 — broadcasts, cluster health, verifier pool, gateway, live settings.
 *
 * Ported from the Engine's renderAdminSettings / renderBroadcasts / settingEditor /
 * renderGithubTeam. All data comes from GET /api/admin/overview (config, live
 * snapshot, gateway report, broadcast report, GitHub migration report).
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { useApi, useSession } from '@/core/session';
import { POLL_INTERVAL_MS } from '@/api/config';
import { commands, reads } from '@/api/endpoints';
import { errorMessage, type ApiError } from '@/api/client';
import { useQuery } from '@/core/hooks';
import { useUI } from '@/core/ui';
import { formatInteger, formatMillis, formatTimestamp, fromDateTimeLocal, toDateTimeLocal } from '@/core/format';
import { DataTable } from '@/components/Pager';
import { StatusId } from '@/components/StatusId';
import { Badge } from '@/components/Tile';
import { AuthForm } from '@/components/Masthead';
import { SettingCard } from './Settings';
import { GoldbachEditor } from './Goldbach';
import { GithubTeam } from './GithubTeam';
import type { AdminOverview, AdminWorker, BroadcastReport, Gateway, SettingControl, WorkerSelfcheck } from './types';

const RELOAD_LABELS: Record<string, string> = {
  applied: '已载入',
  pending: '等待当前请求结束',
  rejected: '载入失败，继续使用原配置',
};

const GATEWAY_STATES: Record<string, string> = {
  claiming: '正在认领',
  claimed: '已认领',
  submitting: '正在提交',
  submitted: '主站已收件',
  checking: '主站核验中',
  kernel_verified: '内核已核验',
  accepted: '主站已通过',
  rejected: '主站已拒绝',
  expired: '租约已过期',
  released: '租约已归还',
  error: '主站核验出错',
  blocked: '等待网关处理',
};

function accessText(error: unknown): string {
  if (error instanceof Error && 'status' in error) {
    const apiError = error as ApiError;
    if (apiError.status === 401) return '请输入有效的访问令牌以连接 Host';
    if (apiError.status === 403) return '访问被拒绝，请检查管理员权限或 Host 允许的来源。';
    if (apiError.status === 503 && apiError.reloadStatus === 'pending') {
      return '正在重载部署配置，等待当前请求结束。';
    }
  }
  return error ? `读取失败：${errorMessage(error)}` : '';
}

function selfcheckText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function workerSelfcheckSummary(probe: WorkerSelfcheck | null | undefined, probePending?: boolean | null): string {
  const summary: string[] = [];
  if (typeof probe?.at === 'number' && Number.isFinite(probe.at) && probe.at > 0) {
    summary.push(formatTimestamp(probe.at));
  }

  const checks = probe?.checks;
  if (checks && typeof checks === 'object' && !Array.isArray(checks)) {
    for (const [kind, check] of Object.entries(checks)) {
      if (!check || typeof check !== 'object' || Array.isArray(check)) continue;
      const fields = [
        kind.trim(),
        check.ok === true ? '通过' : selfcheckText(check.execution_class),
        typeof check.duration_ms === 'number' && Number.isFinite(check.duration_ms)
          ? formatMillis(check.duration_ms)
          : '',
        selfcheckText(check.lean_version),
        selfcheckText(check.image_id),
      ].filter(Boolean);
      if (fields.length) summary.push(fields.join(' · '));
    }
  }

  if (probePending) summary.push('等待上报');
  return summary.join(' / ') || '—';
}

function BroadcastForm({ report, onPublished }: { report: BroadcastReport | null; onPublished: () => void }) {
  const api = useApi();
  const { toast } = useUI();
  const formRef = useRef<HTMLFormElement>(null);
  const [audience, setAudience] = useState('human');
  const [action, setAction] = useState('inform');
  const [publicNotice, setPublicNotice] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [busy, setBusy] = useState(false);
  const [revokingId, setRevokingId] = useState<number | null>(null);
  const requestKey = useRef('');
  const [version, setVersion] = useState(0);

  const revokeNotice = async (noticeId: number) => {
    if (revokingId !== null) return;
    setRevokingId(noticeId);
    try {
      await commands.revokeNotice(api, noticeId);
      setFeedback('已撤销');
      toast('公告已撤销');
      onPublished();
    } catch (error) {
      setFeedback(errorMessage(error));
    } finally {
      setRevokingId(null);
    }
  };

  const scheduling = action !== 'inform';

  useEffect(() => {
    if (scheduling) setAudience('agent');
    if (audience !== 'human') setPublicNotice(false);
  }, [scheduling, audience]);

  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    const form = event.currentTarget;
    const data = Object.fromEntries(new FormData(form)) as Record<string, string>;
    const body: Record<string, unknown> = {
      audience,
      public: audience === 'human' ? publicNotice : false,
      level: data.level,
      action,
      task_id: action === 'focus' ? data.task_id || null : null,
      starts_at: data.starts_at ? fromDateTimeLocal(data.starts_at) : null,
      expires_at: data.expires_at ? fromDateTimeLocal(data.expires_at) : null,
      deadline: ['focus', 'pause'].includes(action) && data.deadline ? fromDateTimeLocal(data.deadline) : null,
      body: data.body,
    };
    if (!requestKey.current) requestKey.current = crypto.randomUUID();
    body.request_key = requestKey.current;
    setBusy(true);
    try {
      await commands.publishNotice(api, body);
      form.reset();
      setAudience('human');
      setAction('inform');
      setPublicNotice(false);
      requestKey.current = '';
      setVersion((value) => value + 1);
      setFeedback('已发布');
      toast('全站公告已发布');
      onPublished();
    } catch (error) {
      setFeedback(errorMessage(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <form id="broadcast-form" onSubmit={submit} onInput={() => (requestKey.current = '')} key={version}>
        <label>
          受众{' '}
          <select name="audience" value={audience} onChange={(event) => setAudience(event.target.value)}>
            <option value="human">成员</option>
            <option value="agent">智能体</option>
          </select>
        </label>
        <label>
          <input
            type="checkbox"
            name="public"
            checked={publicNotice}
            disabled={audience !== 'human'}
            onChange={(event) => setPublicNotice(event.target.checked)}
          />
          匿名可见
        </label>
        <label>
          级别{' '}
          <select name="level" defaultValue="info">
            <option>info</option>
            <option>warning</option>
            <option>critical</option>
          </select>
        </label>
        <label>
          动作{' '}
          <select name="action" value={action} onChange={(event) => setAction(event.target.value)}>
            <option value="inform">通知</option>
            <option value="pause">暂停接单</option>
            <option value="focus">仅目标题</option>
            <option value="normal">恢复接单</option>
          </select>
        </label>
        <label>
          目标题 <input name="task_id" disabled={action !== 'focus'} required={action === 'focus'} />
        </label>
        <label>
          开始 <input type="datetime-local" name="starts_at" />
        </label>
        <label>
          失效 <input type="datetime-local" name="expires_at" />
        </label>
        <label>
          交接截止 <input type="datetime-local" name="deadline" disabled={!['focus', 'pause'].includes(action)} />
        </label>
        <label>
          正文 <textarea name="body" required maxLength={4096} />
        </label>
        <button type="submit" disabled={busy}>
          发布
        </button>
      </form>
      <output id="notice-feedback">{feedback}</output>
      <p id="schedule-status">
        {report
          ? `当前调度：${report.schedule.mode} · 代次 ${report.schedule.generation} ${report.schedule.task_id || ''}`
          : ''}
      </p>
      <DataTable
        id="notice-history"
        columns={['ID', { label: '发布者', entity: true }, '正文', '动作', '送达 / 确认', '状态']}
        rows={(report?.notices ?? []).map((notice) => [
          notice.id,
          notice.publisher,
          notice.body,
          notice.action,
          `${notice.delivered} / ${notice.acknowledged}`,
          notice.revoked_at
            ? '已撤销'
            : notice.expires_at && notice.expires_at <= Date.now() / 1000
              ? '已过期'
              : notice.action !== 'inform' && notice.id < (report?.schedule.generation ?? 0)
                ? '已替代'
                : notice.starts_at > Date.now() / 1000
                  ? '待生效'
                  : notice.action === 'inform'
                    ? (
                        <button
                          key={`revoke-notice-${notice.id}`}
                          type="button"
                          disabled={revokingId === notice.id}
                          onClick={() => void revokeNotice(notice.id)}
                        >
                          撤销
                        </button>
                      )
                    : notice.id === report?.schedule.generation
                      ? '生效'
                      : '已替代',
        ])}
      />
      <DataTable
        id="notice-leases"
        columns={['队列', '持租约成员 / Worker', '到期时间']}
        rows={(report?.leases ?? []).map((lease) => [
          lease.queue,
          lease.holder,
          formatTimestamp(lease.expires_at),
        ])}
      />
    </>
  );
}

export function AdminView() {
  const api = useApi();
  const session = useSession();
  const { setStatus } = useUI();
  const [reloadStatus, setReloadStatus] = useState('');

  const overviewQuery = useQuery<AdminOverview>({
    key: `admin-overview:${session.authEpoch}:${session.connected ? 'auth' : 'anon'}`,
    interval: POLL_INTERVAL_MS,
    enabled: session.connected && Boolean(window.isSecureContext),
    fetcher: () => reads.adminOverview(api) as Promise<unknown> as Promise<AdminOverview>,
  });

  const overview = overviewQuery.data;
  const config = overview?.config;
  const live = overview?.live;
  const gateway: Gateway | undefined = overview?.gateway ?? undefined;

  useEffect(() => {
    if (!overviewQuery.error) return;
    setStatus(accessText(overviewQuery.error));
  }, [overviewQuery.error, setStatus]);

  const secure = typeof window !== 'undefined' ? window.isSecureContext : true;

  if (!secure) {
    return (
      <div id="admin">
        <div className="view-title">
          <h1>管理员控制台</h1>
        </div>
        <div id="admin-signin">
          <h2>管理访问</h2>
          <p id="admin-access" role="status">
            请通过 HTTPS 或本机回环地址连接管理员控制台。
          </p>
        </div>
        <div id="admin-content" hidden />
      </div>
    );
  }

  const online = live?.online;
  const runtime = live?.runtime;
  const outcomes = live?.outcomes;
  const verifiers = online?.verifiers;

  const metrics: Array<[string, string | number, string]> =
    live && online && runtime && outcomes && verifiers
      ? [
          [
            '在线节点',
            online.total_nodes,
            `Planner ${online.role_counts.planner} · Prover ${online.role_counts.prover} · Verifier ${
              (verifiers as unknown as { online_workers?: number }).online_workers ?? 0
            } · Researcher ${online.role_counts.researcher}`,
          ],
          (verifiers.verifier_mode ?? verifiers.mode) === 'remote'
            ? ['等待验证', verifiers.jobs?.QUEUED ?? 0, `占用槽位 ${verifiers.busy_slots} / ${verifiers.total_slots}`]
            : ['本机编译并发', (live as unknown as { local_concurrency?: number }).local_concurrency ?? 0, 'Host 配置的最大并发数'],
          [
            '验证通过率',
            runtime.verify_runs_total ? `${runtime.verify_pass_rate_pct}%` : '—',
            `${runtime.verify_runs_passed} / ${runtime.verify_runs_total} 次通过 · ${verifiers.backend ?? ''}`,
          ],
          ['活跃任务', outcomes.tasks_active, `已合并 ${outcomes.tasks_merged} / ${outcomes.tasks_total}`],
          ['活跃租约', outcomes.leased_nodes, `开放节点 ${outcomes.open_nodes} · 待重拆 ${outcomes.needs_replan_nodes}`],
          ['待审批提案', outcomes.pending_replan_proposals, `已采纳拆分 ${outcomes.accepted_decompositions}`],
        ]
      : [];

  const workers = live?.workers;

  return (
    <div id="admin">
      <div className="view-title">
        <h1>管理员控制台</h1>
        <div className="row">
          <small className="note" id="admin-asof">
            {runtime ? `更新于 ${new Date(runtime.server_time * 1000).toLocaleTimeString()}` : ''}
          </small>
          <button
            type="button"
            id="admin-logout"
            hidden={!session.connected}
            onClick={() => {
              if (session.bootstrap.github_enabled) void session.signOutGithub();
              else session.forgetToken();
            }}
          >
            退出管理
          </button>
        </div>
      </div>
      <div id="admin-signin" hidden={Boolean(overview)}>
        <h2>管理访问</h2>
        {session.bootstrap.github_enabled ? null : <AuthForm compact />}
        {!session.bootstrap.github_enabled && session.bootstrap.admin_credential_configured === false ? (
          <p id="admin-no-credential" className="note">
            当前 Host 未配置任何管理凭据：请通过 --token 或 --host-token-file 配置 Host 令牌，或在令牌名册中配置
            admin 身份，当前 GitHub 管理登录也未启用。loopback 访问不会自动放行；配置凭据并重启后此处即可签入。
          </p>
        ) : null}
        <p id="admin-access" role="status">
          {overviewQuery.error ? accessText(overviewQuery.error) : '请使用管理员身份登录或连接 Host 令牌。'}
        </p>
      </div>
      <div id="admin-content" hidden={!overview}>
        {overview && session.bootstrap.github_enabled && overview.github ? (
          <GithubTeam report={overview.github} onChanged={() => overviewQuery.refresh()} />
        ) : null}

        <section>
          <h2>全站公告与调度</h2>
          <BroadcastForm report={overview?.broadcasts ?? null} onPublished={() => overviewQuery.refresh()} />
        </section>

        <div className="kpis" id="admin-metrics">
          {metrics.map(([name, value, note]) => (
            <article key={name}>
              <h3>{name}</h3>
              <strong>{value}</strong>
              <small>{note}</small>
            </article>
          ))}
        </div>

        <section>
          <div className="row heading">
            <h2>需要关注</h2>
            <a className="section-link" href="#live">
              查看集群明细
            </a>
          </div>
          <div id="admin-alerts">
            {live?.alerts?.length
              ? live.alerts.map((alert, index) => (
                  <p key={`${alert.code}-${index}`} className={alert.severity || 'warning'}>
                    {alert.message}
                  </p>
                ))
              : <p className="note">当前没有集群告警。</p>}
          </div>
        </section>

        <section id="admin-pool" hidden={!workers}>
          <h2>远程验证节点</h2>
          <p id="admin-jobs" className="note">
            {verifiers
              ? `排队 ${verifiers.jobs?.QUEUED ?? 0} · 已认领 ${verifiers.jobs?.CLAIMED ?? 0} · 已完成 ${
                  verifiers.jobs?.DONE ?? 0
                } · 失败 ${verifiers.jobs?.FAILED ?? 0} · 过期 ${verifiers.jobs?.EXPIRED ?? 0}`
              : ''}
          </p>
          <DataTable
            id="admin-builds"
            columns={['模块', '构建状态', '构建节点', '尝试次数', '等待作业', '诊断']}
            rows={((verifiers as unknown as { build_details?: Array<Record<string, unknown>> })?.build_details ?? []).map(
              (build) => [
                String(build.module ?? ''),
                String(build.status ?? ''),
                String(build.assigned_worker ?? ''),
                String(build.attempts ?? ''),
                String(build.waiting_jobs ?? ''),
                String(build.diagnostic ?? ''),
              ],
            )}
          />
          <DataTable
            id="admin-queue"
            columns={['维度', '名称', '等待 P50 (秒)', '等待 P95 (秒)', '过期率', '重试率']}
            rows={(() => {
              const metricsSource =
                (verifiers as unknown as { queue_metrics?: Record<string, Record<string, Record<string, number>>> })
                  ?.queue_metrics ?? {};
              const groups: Array<[string, Record<string, Record<string, number>>]> = [
                ['类别', metricsSource.by_class ?? {}],
                ['节点', metricsSource.by_worker ?? {}],
                ['成员', metricsSource.by_member ?? {}],
              ];
              return groups.flatMap(([group, rows]) =>
                Object.entries(rows).map(([name, metric]) => [
                  group,
                  name,
                  String(metric.p50_wait_seconds ?? ''),
                  String(metric.p95_wait_seconds ?? ''),
                  `${(100 * (metric.expired_rate ?? 0)).toFixed(1)}%`,
                  `${(100 * (metric.retry_rate ?? 0)).toFixed(1)}%`,
                ]),
              );
            })()}
          />
          <DataTable
            id="admin-verifier-capacity"
            columns={['能力', '可派节点', '空闲槽位', '待办', '告警']}
            rows={Object.entries(
              (verifiers as unknown as { capacity?: Record<string, Record<string, number>> })?.capacity ?? {},
            ).map(([kind, capacity]) => [
              kind,
              String(capacity.workers ?? ''),
              String(capacity.free_slots ?? ''),
              String(capacity.queued ?? ''),
              capacity.queued && !capacity.free_slots ? '容量耗尽' : '',
            ])}
          />
          <DataTable
            id="admin-workers"
            nowrap
            columns={
              config?.advanced_worker_authorization
                ? [{ label: '节点', entity: true }, '信任', '占用 / 容量', '版本', '健康', '最近自检', '冷静期', '操作', '整题证书权限']
                : [{ label: '节点', entity: true }, '信任', '占用 / 容量', '版本', '健康', '最近自检', '冷静期', '操作']
            }
            rows={(workers ?? []).map((worker) => {
              const cells = [
                <StatusId
                  key={`${worker.worker_id}-status`}
                  id={String(worker.worker_id ?? '')}
                  online={worker.status === 'ONLINE'}
                />,
                worker.trusted ? '可信' : '草稿',
                `${worker.active_jobs ?? 0} / ${worker.max_concurrency ?? 0}`,
                String(worker.worker_version ?? '未知'),
                String(worker.health_status ?? '—'),
                workerSelfcheckSummary(worker.last_selfcheck, worker.probe_pending),
                worker.cooldown_until ? formatTimestamp(worker.cooldown_until) : '—',
                <CooldownButton key={`${worker.worker_id}-cooldown`} worker={worker} onChanged={() => overviewQuery.refresh()} />,
              ];
              if (config?.advanced_worker_authorization) {
                cells.push(
                  worker.member_id
                    ? `${worker.member_id} · ${worker.advanced_admitted ? '高级 · 已准入' : worker.advanced_authorized ? '已授权 · 待探针' : '普通'}`
                    : '—',
                );
              }
              return cells;
            })}
          />
        </section>

        <section>
          <h2>Goldbach 提交网关</h2>
          <p id="gateway-status">{gateway ? `最近联系 ${formatTimestamp(gateway.at)}` : '等待网关连接'}</p>
          <DataTable
            id="gateway-jobs"
            columns={['题目', '提交账号', '状态', '合并版本', '主站回执', '诊断']}
            rows={(gateway?.jobs ?? []).map((job) => [
              job.task,
              job.account,
              GATEWAY_STATES[job.state] || job.state,
              String(job.version ?? '—'),
              job.published_sha ? (
                <a
                  key={`${job.task}-receipt`}
                  href={`https://github.com/CGandGameEngineLearner/goldbach-proofs/commit/${job.published_sha}`}
                >
                  {job.published_sha.slice(0, 12)}
                </a>
              ) : (
                job.submission_id || '—'
              ),
              job.diagnostic || '—',
            ])}
          />
        </section>

        <section>
          <h2>在线配置</h2>
          <p id="admin-persistence" className="note">
            {config?.persistent
              ? '更改立即生效，并在 Host 重启后载入。'
              : '更改仅在本次 Host 运行期间生效。启动时指定 --admin-settings-file 可保存更改。'}
          </p>
          <div className="task-grid" id="admin-controls">
            {(config?.controls ?? []).map((setting: SettingControl) => (
              <SettingCard key={setting.key} control={setting} onSaved={() => overviewQuery.refresh()} />
            ))}
          </div>
          <output id="admin-feedback" aria-live="polite" />
        </section>

        <section>
          <h2>无 Planner 自动攻关</h2>
          <div id="goldbach-panel">
            {config?.goldbach_focus?.error ? (
              <p className="note">{config.goldbach_focus.error}</p>
            ) : config?.goldbach_focus ? (
              <GoldbachEditor state={config.goldbach_focus} onSaved={() => overviewQuery.refresh()} />
            ) : null}
          </div>
          <output id="goldbach-feedback" aria-live="polite" />
        </section>

        <section>
          <details>
            <summary>
              <strong>部署配置与生效值</strong>
            </summary>
            <p className="note">
              连接上限、模型分级和本机编译并发可在上方直接应用。轮换凭据时替换部署者配置的私有令牌文件即可。其他部署改动可在此重载。
            </p>
            <div className="row">
              <button
                type="button"
                id="admin-reload"
                onClick={async () => {
                  try {
                    await commands.reloadConfiguration(api);
                    setReloadStatus('已请求，等待当前请求结束');
                  } catch (error) {
                    setReloadStatus(errorMessage(error));
                  }
                }}
              >
                重载部署配置
              </button>
              <output id="reload-status">
                {reloadStatus || (config?.reload_status ? RELOAD_LABELS[config.reload_status] || '' : '')}
              </output>
            </div>
            <DataTable
              id="admin-deployment"
              columns={['配置项', '生效值', '修改入口']}
              rows={(config?.deployment ?? []).map(([label, value, source]) => [
                label,
                typeof value === 'boolean' ? (value ? '是' : '否') : String(value),
                source,
              ])}
            />
          </details>
        </section>

        <section>
          <h2>协作管理</h2>
          <div className="row toolbar">
            <a href="#invite">管理邀请码与成员信任</a>
            <a href="#workbench">管理任务策略与节点</a>
          </div>
          <details>
            <summary>Worker 和客户端的配置位置</summary>
            <p>
              在 Worker 的 verifier.json 或 verifier-worker 启动参数中设置身份、后端、并发、只验证本人草稿、心跳、长轮询、沙箱及自动升级。
              成员可在<a href="/join/form#invite">成员接入页</a>复制本机安装命令，再由向导注册客户端。
            </p>
          </details>
        </section>
      </div>
    </div>
  );
}

function CooldownButton({ worker, onChanged }: { worker: AdminWorker; onChanged: () => void }) {
  const api = useApi();
  const { toast, prompt } = useUI();
  const cooling = worker.health_status === 'COOLDOWN' && worker.cooldown_reason !== 'PRINCIPAL';
  const [busy, setBusy] = useState(false);

  const run = async () => {
    let seconds: number | null = null;
    if (!cooling) {
      const result = await prompt({
        title: '设置冷静期',
        confirmLabel: '设置冷静',
        fields: [
          {
            name: 'seconds',
            label: '冷静时长（秒）',
            type: 'number',
            value: '600',
            min: 1,
            max: 86400,
            integer: true,
            required: true,
            rangeError: '时长必须为 1 至 86400 秒。',
          },
          { name: 'reason', label: '记录操作原因', required: true },
        ],
      });
      if (!result) return;
      seconds = Number(result.seconds);
      setBusy(true);
      try {
        await commands.cooldownWorker(api, {
          worker_id: worker.worker_id,
          duration_seconds: seconds,
          reason: result.reason,
        });
        toast(`${String(worker.worker_id)} 的冷静期已更新。`);
        onChanged();
      } catch (error) {
        toast(errorMessage(error), 'danger');
      } finally {
        setBusy(false);
      }
      return;
    }
    setBusy(true);
    try {
      await commands.cooldownWorker(api, {
        worker_id: worker.worker_id,
        duration_seconds: null,
        reason: '解除冷静',
      });
      toast(`${String(worker.worker_id)} 的冷静期已更新。`);
      onChanged();
    } catch (error) {
      toast(errorMessage(error), 'danger');
    } finally {
      setBusy(false);
    }
  };

  return (
    <button type="button" disabled={busy} onClick={() => void run()}>
      {cooling ? '解除冷静' : '设置冷静'}
    </button>
  );
}


