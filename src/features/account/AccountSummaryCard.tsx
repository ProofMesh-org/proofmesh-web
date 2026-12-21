import { Link } from 'react-router-dom';
import type { GithubAccount, WorkGroup } from '@/api/types';
import { formatInteger, formatPercent } from '@/core/format';
import { GithubMark } from '@/components/icons';
import { GithubAvatar } from '@/components/GithubAvatar';
import { Badge, CloseIcon } from '@/components/ui';
import { formatScore, formatTimestamp, isFiniteNumber, roleTone } from './format';

export interface AccountSummaryCardProps {
  account: GithubAccount;
  welcome: boolean;
  onDismissWelcome: () => void;
  onRefresh: () => void;
  onCheckBinding: () => void;
  checkingBinding: boolean;
  onSignOut: () => void;
  refreshing?: boolean;
  simplified?: boolean;
}

export function AccountSummaryCard({
  account,
  welcome,
  onDismissWelcome,
  onRefresh,
  onCheckBinding,
  checkingBinding,
  onSignOut,
  refreshing = false,
  simplified = false,
}: AccountSummaryCardProps) {
  const roles = account.roles ?? [];
  const memberLabel = account.member_id
    ? account.member_id
    : account.pending
      ? `${account.pending}（待管理员核准）`
      : '尚未绑定';

  const githubIdText =
    account.github_id !== undefined && account.github_id !== null && String(account.github_id).trim() !== ''
      ? `ID ${account.github_id}`
      : null;

  const welcomeDetail = account.member_id
    ? simplified
      ? `已关联团队成员 ${account.member_id}，可在下方签发 pmt_ 个人访问令牌并管理在线节点。`
      : `已关联团队成员 ${account.member_id}，可在此管理在线节点与已授权设备。`
    : account.pending
      ? `成员 ${account.pending} 的旧令牌绑定申请正在等待管理员审批。`
      : simplified
        ? '当前 GitHub 账号尚未激活成员身份，请联系管理员确认权限。'
        : '请先在下方凭团队邀请码加入，或绑定已有成员令牌以开启完整权限。';

  return (
    <section className="card account-card" aria-label="GitHub 账号">
      {welcome ? (
        <div className="account-welcome" role="status">
          <div className="account-welcome-copy">
            <span className="account-welcome-title">GitHub 登录成功。</span>
            <span className="account-welcome-sub">{welcomeDetail}</span>
          </div>
          <button
            type="button"
            className="toast-close"
            aria-label="关闭欢迎提示"
            onClick={onDismissWelcome}
          >
            <CloseIcon />
          </button>
        </div>
      ) : null}

      <div className="account-identity-top">
        <div className="account-head">
          <GithubAvatar login={account.login} size={52} className="avatar" />
          <div className="account-identity-meta">
            <div className="account-identity-title">
              <h2>{account.login}</h2>
              {account.member_id ? (
                <Badge tone="flesh">已绑定成员</Badge>
              ) : account.pending ? (
                <Badge tone="pit">待管理员审批</Badge>
              ) : (
                <Badge tone="muted">尚未绑定</Badge>
              )}
            </div>
            <p className="muted">
              <GithubMark />
              <span>GitHub 账号</span>
              {githubIdText ? (
                <>
                  <span className="dot-sep" aria-hidden="true">
                    ·
                  </span>
                  <span>{githubIdText}</span>
                </>
              ) : null}
            </p>
            <div className="account-roles" aria-label="账号角色">
              {roles.length > 0 ? (
                roles.map((role) => (
                  <Badge key={role} tone={roleTone(role)}>
                    {role}
                  </Badge>
                ))
              ) : (
                <Badge tone="muted">尚未分配</Badge>
              )}
            </div>
          </div>
        </div>

        <div className="account-head-actions">
          <button
            type="button"
            className="button button-small button-quiet"
            onClick={onRefresh}
            disabled={refreshing}
          >
            {refreshing ? '刷新中…' : '刷新'}
          </button>
          <Link className="button button-small" to="/">
            返回首页
          </Link>
          <button type="button" className="button button-small button-quiet" onClick={onSignOut}>
            退出登录
          </button>
        </div>
      </div>

      {!account.member_id && account.pending ? (
        <div className="account-pending-banner" role="status">
          <div className="account-pending-copy">
            <Badge tone="pit">等待审批</Badge>
            <span>
              已提交旧成员令牌绑定申请（成员 <strong>{account.pending}</strong>），等待管理员核准后生效。
            </span>
          </div>
          <button
            type="button"
            className="button button-small"
            onClick={onCheckBinding}
            disabled={checkingBinding}
          >
            {checkingBinding ? '检查中…' : '检查绑定状态'}
          </button>
        </div>
      ) : null}

      <dl className="stats">
        <div className="stat">
          <dt>团队成员</dt>
          <dd>
            <span className="stat-value stat-text">{memberLabel}</span>
          </dd>
        </div>
        <div className="stat">
          <dt>已解决节点</dt>
          <dd>
            <span className="stat-value">{formatInteger(account.work?.solved?.total ?? 0)}</span>
          </dd>
        </div>
        <div className="stat">
          <dt>进行中</dt>
          <dd>
            <span className="stat-value">{formatInteger(account.work?.active?.total ?? 0)}</span>
          </dd>
        </div>
        {!simplified || (account.devices?.length ?? 0) > 0 ? (
          <div className="stat">
            <dt>已授权设备</dt>
            <dd>
              <span className="stat-value">{formatInteger(account.devices?.length ?? 0)}</span>
            </dd>
          </div>
        ) : null}
      </dl>

      <CreditsBreakdown credits={account.credits} />
      <WorkNodesSummary solved={account.work?.solved} active={account.work?.active} />
    </section>
  );
}

function CreditsBreakdown({ credits }: { credits: GithubAccount['credits'] }) {
  if (!credits) return null;
  const mainSite = credits.main_site;
  const internal = credits.internal;
  const hasMainSite = Boolean(mainSite && isFiniteNumber(mainSite.points));
  const hasInternal = Boolean(internal && isFiniteNumber(internal.score));
  if (!hasMainSite && !hasInternal) return null;

  const mainSiteSource =
    mainSite && typeof mainSite.source === 'string' && mainSite.source.trim() ? mainSite.source.trim() : null;
  const mainSiteSynced =
    mainSite && isFiniteNumber(mainSite.synced_at) && mainSite.synced_at > 0
      ? formatTimestamp(mainSite.synced_at)
      : null;

  return (
    <div className="account-credits" aria-label="积分来源">
      <div className="account-subhead">
        <h3>积分来源</h3>
        <span className="hint">主站积分与 ProofMesh 内部贡献分分别统计</span>
      </div>
      <div className="account-credits-grid">
        {hasMainSite && mainSite ? (
          <div className="account-credit-tile" data-source="main_site">
            <div className="account-credit-head">
              <span className="account-credit-label">主站积分</span>
              <Badge tone="flesh">main_site</Badge>
            </div>
            <strong className="account-credit-value">{formatInteger(mainSite.points)}</strong>
            {mainSiteSource || mainSiteSynced ? (
              <div className="account-credit-meta">
                {mainSiteSource ? <span>来源：{mainSiteSource}</span> : null}
                {mainSiteSynced ? <span>同步于 {mainSiteSynced}</span> : null}
              </div>
            ) : null}
          </div>
        ) : null}

        {hasInternal && internal ? (
          <div className="account-credit-tile" data-source="internal">
            <div className="account-credit-head">
              <span className="account-credit-label">内部贡献分</span>
              <Badge tone="skin">internal</Badge>
            </div>
            <strong className="account-credit-value">{formatScore(internal.score)}</strong>
            {isFiniteNumber(internal.share_pct) || isFiniteNumber(internal.rank) ? (
              <div className="account-credit-meta">
                {isFiniteNumber(internal.share_pct) ? <span>占比 {formatPercent(internal.share_pct)}</span> : null}
                {isFiniteNumber(internal.rank) ? <span>排名 #{formatInteger(internal.rank)}</span> : null}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}

function WorkNodesSummary({ solved, active }: { solved?: WorkGroup; active?: WorkGroup }) {
  const solvedNodes = solved?.nodes ?? [];
  const activeNodes = active?.nodes ?? [];
  if (solvedNodes.length === 0 && activeNodes.length === 0) return null;

  return (
    <div className="account-work" aria-label="参与节点">
      <div className="account-subhead">
        <h3>参与节点</h3>
      </div>
      <div className="account-work-grid">
        {activeNodes.length > 0 ? (
          <div className="account-work-group">
            <div className="account-work-group-head">
              <span>进行中</span>
              {(active?.total ?? 0) > activeNodes.length ? <span>显示前 {activeNodes.length} 个</span> : null}
            </div>
            <ul className="account-work-list">
              {activeNodes.map((node) => (
                <li key={`active-${node.task_id}-${node.node_id}`} className="account-work-chip">
                  {`${node.task_id} / ${node.node_id}`}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        {solvedNodes.length > 0 ? (
          <div className="account-work-group">
            <div className="account-work-group-head">
              <span>已解决</span>
              {(solved?.total ?? 0) > solvedNodes.length ? <span>显示前 {solvedNodes.length} 个</span> : null}
            </div>
            <ul className="account-work-list">
              {solvedNodes.map((node) => (
                <li key={`solved-${node.task_id}-${node.node_id}`} className="account-work-chip">
                  {`${node.task_id} / ${node.node_id}`}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>
    </div>
  );
}
