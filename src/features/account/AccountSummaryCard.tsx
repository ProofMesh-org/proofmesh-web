import { Link } from 'react-router-dom';
import type { GithubAccount, WorkGroup } from '@/api/types';
import { formatInteger } from '@/core/format';
import { GithubMark } from '@/components/icons';
import { PlannerAccess } from '@/components/PlannerAccess';
import { GithubAvatar } from '@/components/GithubAvatar';
import { Badge, CloseIcon, CopyButton } from '@/components/ui';
import { roleTone } from './format';

export interface AccountSummaryCardProps {
  account: GithubAccount;
  devicePat?: boolean;
  welcome: boolean;
  onDismissWelcome: () => void;
  onRefresh: () => void;
  onCheckBinding: () => void;
  checkingBinding: boolean;
  onSignOut: () => void;
  refreshing?: boolean;
}

export function AccountSummaryCard({
  account,
  devicePat,
  welcome,
  onDismissWelcome,
  onRefresh,
  onCheckBinding,
  checkingBinding,
  onSignOut,
  refreshing = false,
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
    ? `已关联团队成员 ${account.member_id}，可在此查看租约并管理${devicePat ? "个人访问令牌" : "已授权设备"}。`
    : account.pending
      ? `成员 ${account.pending} 的旧令牌绑定申请正在等待管理员审批。`
      : '尚无团队成员身份，请联系管理员。';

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
          <button type="button" className="button button-small button-quiet" onClick={onSignOut} aria-describedby="github-exit-impact">
            退出此浏览器
          </button>
        </div>
      </div>

      <p className="account-access-note" id="github-exit-impact">
        退出此浏览器会结束当前 GitHub 会话，断开由它授权的 Agent 并释放相关解题租约。个人访问令牌仍保留。
      </p>

      {!account.member_id && !account.pending ? (
        <div className="account-pending-banner" role="status">
          <span>GitHub 已登录，尚无成员身份。请将 GitHub 账号信息提供给团队管理员，开通后重新检查。</span>
          <div className="account-head-actions">
            <CopyButton text={[account.login, githubIdText].filter(Boolean).join(' · ')} label="GitHub 账号信息" />
            <button type="button" className="button button-small" onClick={onCheckBinding} disabled={checkingBinding}>
              {checkingBinding ? '检查中…' : '检查绑定状态'}
            </button>
          </div>
        </div>
      ) : null}

      {account.member_id && <PlannerAccess onApplied={onRefresh} expectedMember={account.member_id} />}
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
        {!devicePat && <div className="stat">
          <dt>已授权设备</dt>
          <dd>
            <span className="stat-value">{formatInteger(account.devices?.length ?? 0)}</span>
          </dd>
        </div>}
      </dl>

      <WorkNodesSummary
        solved={account.work?.solved}
        active={account.work?.active}
        showWhenEmpty={Boolean(account.member_id)}
      />
    </section>
  );
}

function WorkNodesSummary({
  solved,
  active,
  showWhenEmpty = false,
}: {
  solved?: WorkGroup;
  active?: WorkGroup;
  showWhenEmpty?: boolean;
}) {
  const solvedNodes = solved?.nodes ?? [];
  const activeNodes = active?.nodes ?? [];
  const solvedTotal = solved?.total ?? solvedNodes.length;
  const activeTotal = active?.total ?? activeNodes.length;
  if (!showWhenEmpty && solvedNodes.length === 0 && activeNodes.length === 0) return null;

  return (
    <div className="account-work" aria-label="参与节点">
      <div className="account-subhead">
        <h3>参与节点</h3>
        <span className="hint">展示你正在处理与已解决的证明节点，长列表支持滚动查看</span>
      </div>
      <div className="account-work-grid">
        <div className="account-work-group" data-empty={activeNodes.length === 0 ? 'true' : undefined}>
          <div className="account-work-group-head">
            <span>进行中</span>
            <span>
              {activeNodes.length === 0
                ? '0 项'
                : activeTotal > activeNodes.length
                  ? `显示前 ${activeNodes.length} / 共 ${activeTotal} 个`
                  : `${activeNodes.length} 个`}
            </span>
          </div>
          {activeNodes.length > 0 ? (
            <ul className="account-work-list" tabIndex={0} aria-label="进行中的参与节点">
              {activeNodes.map((node) => (
                <li key={`active-${node.task_id}-${node.node_id}`} className="account-work-chip">
                  {`${node.task_id} / ${node.node_id}`}
                </li>
              ))}
            </ul>
          ) : (
            <p className="hint" style={{ margin: 0 }}>
              暂无进行中的证明节点，认领节点后会显示于此。
            </p>
          )}
        </div>
        <div className="account-work-group" data-empty={solvedNodes.length === 0 ? 'true' : undefined}>
          <div className="account-work-group-head">
            <span>已解决</span>
            <span>
              {solvedNodes.length === 0
                ? '0 项'
                : solvedTotal > solvedNodes.length
                  ? `显示前 ${solvedNodes.length} / 共 ${solvedTotal} 个`
                  : `${solvedNodes.length} 个`}
            </span>
          </div>
          {solvedNodes.length > 0 ? (
            <ul className="account-work-list" tabIndex={0} aria-label="已解决的参与节点">
              {solvedNodes.map((node) => (
                <li key={`solved-${node.task_id}-${node.node_id}`} className="account-work-chip">
                  {`${node.task_id} / ${node.node_id}`}
                </li>
              ))}
            </ul>
          ) : (
            <p className="hint" style={{ margin: 0 }}>
              暂无已解决的证明节点，通过验证的贡献会显示于此。
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
