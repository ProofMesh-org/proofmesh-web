import { useEffect, useLayoutEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { errorMessage } from '@/api/client';
import { hasPlannerFlow } from '@/api/config';
import { commands, reads } from '@/api/endpoints';
import { formatDateTime, formatDuration } from '@/core/format';
import { isAbortError, useQuery } from '@/core/hooks';
import { detectPlatform, installerChannel, installCommand, type Platform } from '@/core/install';
import { useSession, useSessionAccess } from '@/core/session';
import { InstallCommand } from './InstallCommand';
import { Badge, CopyButton } from './ui';
import '@/styles/planner-access.css';

type Props = { platform?: Platform; onApplied?: () => void; expectedMember?: string };

export function PlannerAccess(props: Props) {
  const { bootstrap, connected, memberId, authEpoch } = useSessionAccess();
  if (!connected || !memberId || !hasPlannerFlow(bootstrap)) return null;
  if (props.expectedMember && props.expectedMember !== memberId) return null;
  return <AccessPanel key={`${authEpoch}:${memberId}`} {...props} />;
}

function AccessPanel({ platform = detectPlatform(), onApplied }: Props) {
  const { client, bootstrap, isAdmin, isPlanner, verifierOnly, token, refreshHealth } = useSession();
  const query = useQuery({
    key: 'planner-status',
    clearDataOnUnauthorized: true,
    fetcher: (signal) => reads.plannerStatus(client, signal),
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [now, setNow] = useState(() => Date.now() / 1000);
  const status = query.data;
  const deadline = status?.cooldown_until ?? 0;
  const cooling = deadline > now;
  // No timer runs while idle. Rebase a new deadline before painting it.
  useLayoutEffect(() => {
    setNow(Date.now() / 1000);
  }, [deadline]);
  useEffect(() => {
    if (!cooling) return;
    const timer = window.setInterval(() => setNow(Date.now() / 1000), 1000);
    return () => window.clearInterval(timer);
  }, [cooling]);

  async function apply() {
    setBusy(true);
    setError('');
    try {
      const updated = await commands.applyPlanner(client);
      query.mutate(updated);
      refreshHealth();
      onApplied?.();
    } catch (err) {
      if (!isAbortError(err)) {
        setError(errorMessage(err));
        query.refresh();
      }
    } finally {
      setBusy(false);
    }
  }

  const { scripts } = installerChannel(bootstrap.installer_origin, bootstrap.github_device_pat, bootstrap.installer_channel);
  const command = scripts && installCommand(platform, scripts, { roles: ['planner'] });
  return (
    <section className="planner-access" aria-label="Planner 出题权限">
      <div className="planner-actions">
        <strong>Planner 出题权限</strong>
        {status && <Badge tone={status.is_planner ? 'flesh' : 'muted'}>
          {{ none: '未申请', provisional: '待后审', approved: '已转正', revoked: '已回收' }[status.audit_status]}
        </Badge>}
        <button type="button" className="button button-small button-quiet" disabled={busy || query.loading}
          onClick={() => { setError(''); query.refresh(); }}>刷新配额</button>
      </div>
      {query.error && <p role="alert">无法获取当前出题配额。{errorMessage(query.error)}</p>}
      {error && <p role="alert">开通失败。{error}</p>}
      {status && !query.error && (status.is_planner ? (
        <>
          <p>{isAdmin ? '管理员建题不受每小时配额限制。' :
            `近一小时已用 ${status.used_in_last_hour} / ${status.hourly_task_limit}，剩余 ${status.remaining_this_hour} 题。`}{' '}
            <Link to="/account?tab=feedback&category=quota_increase">申请提额</Link>
          </p>
          <p><strong>请运行安装命令，并注册独立 MCP 服务 <code>proofmesh-planner</code>。</strong>
            保留原有的 Prover 配置。</p>
          {token && !isPlanner && <p>当前令牌未包含 Planner 权限，开通后需重新授权。</p>}
          {command ? (
            <div className="planner-actions">
              <InstallCommand command={command} />
              <CopyButton label="Planner 安装命令" text={command} />
            </div>
          ) : <p>本站暂未提供有效的安装地址，请联系维护者。</p>}
        </>
      ) : (
        <>
          <p>开通后立即生效，管理员后续审核，未通过会收回权限。
            {status.hourly_task_limit_overridden ? '个人' : '默认'}每小时最多创建 {status.hourly_task_limit} 题。</p>
          {verifierOnly ? (
            <p>纯验证身份无法申请出题权限。请切换成员身份或<Link to="/account?tab=feedback&category=planner_appeal">提交反馈</Link>。</p>
          ) : cooling ? (
            <p>冷却剩余 {formatDuration(Math.ceil(deadline - now))}，至 {formatDateTime(deadline)} 可再次申请。{' '}
              <Link to="/account?tab=feedback&category=planner_appeal">前往反馈申诉</Link>
            </p>
          ) : (
            <div><button type="button" className="button button-small" disabled={busy || query.loading}
              onClick={() => void apply()}>{busy ? '开通中…' : '一键开通 Planner（先通后审）'}</button></div>
          )}
        </>
      ))}
    </section>
  );
}
