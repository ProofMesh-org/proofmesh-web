/* Account page — `GET /auth/github/account` (OAuth landing, `#welcome`) and `/account`.
 *
 * Supports both Host authentication modes:
 *   - GitHub OAuth: reads account summary via `POST /auth/github/account {}`,
 *     shows credits breakdown, personal access tokens, and lease usage and Agent activity.
 *   - Member token (`!bootstrap.github_enabled`): identifies the caller via
 *     `session.health` and renders personal access tokens & lease usage and Agent activity.
 */

import { Suspense, lazy, useCallback, useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { hasPlannerFlow } from '@/api/config';
import { ApiError, errorMessage } from '@/api/client';
import { commands } from '@/api/endpoints';
import type { GithubAccount } from '@/api/types';
import { useQuery } from '@/core/hooks';
import { isVerifierOnlyRoles } from '@/core/roles';
import { githubBindingState, useSession } from '@/core/session';
import { ConfirmProvider, useToast } from '@/components/ui';
import { AccountSummaryCard } from '@/features/account/AccountSummaryCard';
import { AccountPointsPanel } from '@/features/account/AccountPointsPanel';
import { AgentsSection } from '@/features/account/AgentsSection';
import { AccountErrorCard, GithubSignInCard, TokenSignInCard } from '@/features/account/SignedOutCard';
import { TokenIdentityCard } from '@/features/account/TokenIdentityCard';
import '@/styles/account.css';

const MemberFeedback = lazy(() =>
  import('@/features/account/MemberFeedback').then((module) => ({ default: module.MemberFeedback })),
);

export function AccountPage() {
  const {
    bootstrap,
    bootstrapReady,
    token,
    authEpoch,
    client,
    health,
    healthError,
    healthLoading,
    refreshHealth,
    roles,
    memberId,
    setToken,
    signOutGithub,
    refreshBootstrap,
  } = useSession();
  const toast = useToast();
  const location = useLocation();
  const [welcomeDismissed, setWelcomeDismissed] = useState(false);
  const [checkingBinding, setCheckingBinding] = useState(false);

  const welcome = location.hash === '#welcome' && !welcomeDismissed;
  const isTokensRoute = location.pathname.replace(/\/+$/, '').endsWith('/account/tokens');

  /* A member token is a complete Host credential on its own. When one is
     connected (offline mock roles or members on Hosts that also expose GitHub),
     do not query the cookie-only GitHub account surface; the token identity
     panels below are the truthful view. Real GitHub sessions clear the token in
     SessionProvider.applyBootstrap before this page goes ready. */
  const githubAccountEnabled =
    bootstrapReady && bootstrap.github_enabled && !token && githubBindingState(bootstrap) !== 'anonymous';
  const identityKey = JSON.stringify([authEpoch, token ? 'token' : bootstrap.github_username, memberId, [...roles].sort()]);
  const accountQuery = useQuery<GithubAccount>({
    key: githubAccountEnabled && (!bootstrap.github_bound || (health && !healthError))
      ? `github-account:${identityKey}` : null,
    fetcher: (signal) => commands.githubAccount(client, signal),
  });

  useEffect(() => {
    document.title = isTokensRoute ? '个人访问令牌 · 个人中心 · ProofMesh' : '个人中心 · ProofMesh';
  }, [isTokensRoute]);

  useEffect(() => {
    if (location.hash === '#welcome') setWelcomeDismissed(false);
  }, [location.hash]);

  const refreshIdentity = useCallback(() => {
    refreshHealth();
    if (githubAccountEnabled) accountQuery.refresh();
  }, [refreshHealth, githubAccountEnabled, accountQuery.refresh]);

  const handleSignOutToken = () => {
    if (!setToken('')) return;
    toast.show('本机令牌已清除，服务端令牌仍保留', { tone: 'info' });
  };

  const handleCheckBinding = async () => {
    setCheckingBinding(true);
    try {
      const latest = await commands.githubAccount(client);
      accountQuery.mutate(latest);
      await refreshBootstrap();
      if (latest.member_id && bootstrap.github_bound) refreshHealth();
      if (latest.member_id) {
        toast.show(`管理员已核准绑定，成员 ID：${latest.member_id}`, { tone: 'success' });
      } else if (latest.pending) {
        toast.show(`成员 ${latest.pending} 的绑定申请仍在等待管理员审批`, { tone: 'info' });
      } else {
        toast.show('当前尚未绑定成员身份', { tone: 'info' });
      }
    } catch (error) {
      toast.show(errorMessage(error), { tone: 'error' });
    } finally {
      setCheckingBinding(false);
    }
  };

  const account = accountQuery.data;
  const accountError = accountQuery.error;
  const feedbackEnabled = memberId && hasPlannerFlow(bootstrap) &&
    (token || (githubAccountEnabled && account?.member_id === memberId));
  const search = new URLSearchParams(location.search);
  const showFeedback = search.get('tab') === 'feedback';

  const memberControls = (availableRoles: string[]) => {
    if (!memberId) return null;
    if (isVerifierOnlyRoles(roles) || isVerifierOnlyRoles(availableRoles)) {
      return (
        <section className="card account-signin-card" aria-label="核验权限">
          <h2>当前凭据仅限核验</h2>
          <p className="hint">读取个人令牌列表、签发令牌和管理 Agent 授权需要任务读取权限。请切换到获准的成员身份，或联系管理员。</p>
        </section>
      );
    }
    const key = JSON.stringify([identityKey, [...availableRoles].sort()]);
    // The app-wide confirm modal can survive a route or account switch. Keep
    // dialogs containing personal token and Agent metadata scoped to the member.
    return (
      <ConfirmProvider key={key}>
        <AgentsSection
          identityKey={key}
          availableRoles={availableRoles}
          autoFocusSection={isTokensRoute}
          onRevoke={refreshIdentity}
        />
      </ConfirmProvider>
    );
  };

  const renderContent = () => {
    if (!bootstrapReady) {
      return <div className="card skeleton-card" aria-busy="true" />;
    }

    if ((token || bootstrap.github_bound) && (healthError || health?.ok === false)) {
      const status = healthError instanceof ApiError ? healthError.status : null;
      return (
        <section className="card account-signin-card" role="alert">
          <h2>{status === 401 ? '身份鉴权失效' : status === 403 ? '当前凭据无权访问' : '身份校验失败'}</h2>
          <p className="hint">
            {status === 401 ? '当前凭据已失效，请重新登录。' :
              status === 403 ? 'Host 拒绝了身份校验，请检查当前凭据的权限。' :
                '暂时无法确认账号权限。请检查网络和 Host 状态后重试。'}
          </p>
          <div className="account-head-actions">
            <button type="button" className="button button-small" disabled={healthLoading} onClick={refreshHealth}>
              {healthLoading ? '校验中…' : '重试校验'}
            </button>
            {token ? (
              <button type="button" className="button button-small button-quiet" onClick={handleSignOutToken}>清除本机令牌</button>
            ) : (
              <button type="button" className="button button-small button-quiet" onClick={() => void signOutGithub()}>退出此浏览器</button>
            )}
          </div>
          {!token ? <p className="hint">退出时，由当前 GitHub 会话授权的 Agent 将断开，相关解题租约会释放。</p> : null}
        </section>
      );
    }

    if ((token || bootstrap.github_bound) && !health) {
      return <div className="card account-signin-card" role="status" aria-busy="true">正在校验{token ? '成员令牌' : '成员身份'}…</div>;
    }

    if (!bootstrap.github_enabled || token) {
      if (!token) {
        return <TokenSignInCard onConnect={setToken} />;
      }
      return (
        <>
          <TokenIdentityCard
            health={health}
            roles={roles}
            memberId={memberId}
            usingPat={token.startsWith('pmt_')}
            githubLogin={bootstrap.github_username}
            onSignOut={handleSignOutToken}
          />
          <AccountPointsPanel
            key={`token:${authEpoch}:${memberId ?? ''}`}
            memberId={memberId}
            client={client}
            capabilities={bootstrap.capabilities}
          />
          {memberControls(roles)}
        </>
      );
    }

    if (!githubAccountEnabled) return <GithubSignInCard />;

    if (account) {
      if (account.member_id && account.member_id !== memberId) {
        return (
          <section className="card account-signin-card" role="alert">
            <h2>已绑定成员</h2>
            <p className="hint">账号资料与当前身份不一致，已隐藏个人信息。请重新核对账号。</p>
            <button type="button" className="button button-small" onClick={() => void handleCheckBinding()} disabled={checkingBinding}>
              {checkingBinding ? '检查中…' : '重新核对'}
            </button>
          </section>
        );
      }
      return (
        <>
          <AccountSummaryCard
            account={account}
            devicePat={bootstrap.github_device_pat}
            welcome={welcome}
            onDismissWelcome={() => setWelcomeDismissed(true)}
            onRefresh={refreshIdentity}
            onCheckBinding={() => void handleCheckBinding()}
            checkingBinding={checkingBinding}
            onSignOut={() => void signOutGithub()}
            refreshing={accountQuery.loading}
          />

          <AccountPointsPanel
            key={`github:${authEpoch}:${account.member_id ?? ''}`}
            memberId={account.member_id}
            client={client}
            capabilities={bootstrap.capabilities}
            credits={account.credits}
            solved={account.work?.solved?.nodes}
          />
          {accountError ? (
            <div className="notice" role="alert">
              刷新账号信息失败，上方为上次读取的资料。
              <button type="button" className="button button-small" onClick={refreshIdentity}>重新核对</button>
            </div>
          ) : account.member_id ? memberControls(account.roles ?? []) : null}
        </>
      );
    }

    if (accountError) {
      if (accountError instanceof ApiError && accountError.status === 404) {
        return <TokenSignInCard onConnect={setToken} />;
      }

      if (accountError instanceof ApiError && accountError.unauthorized) {
        return <GithubSignInCard />;
      }

      return <AccountErrorCard error={accountError} onRetry={accountQuery.refresh} />;
    }

    return <div className="card skeleton-card" aria-busy="true" />;
  };

  return (
    <div className="account">
      <div className="page-head">
        <h1>个人中心</h1>
        <div className="actions">
          {memberId ? (
            <Link className="button button-small button-quiet" to="/profile">
              个人主页与本地导出
            </Link>
          ) : null}
          {feedbackEnabled && <Link className="button button-small" to={showFeedback ? '/account' : '/account?tab=feedback'}>
            {showFeedback ? '收起反馈' : '我的反馈与提额'}
          </Link>}
        </div>
      </div>
      {feedbackEnabled && showFeedback && (
        <Suspense fallback={<div className="card skeleton-card" aria-busy="true" />}>
          <MemberFeedback key={`${authEpoch}:${memberId}`} category={search.get('category')} />
        </Suspense>
      )}
      {renderContent()}
    </div>
  );
}
