/* Account page — `GET /auth/github/account` (OAuth landing, `#welcome`) and `/account`.
 *
 * Supports both Host authentication modes:
 *   - GitHub OAuth: reads account summary via `POST /auth/github/account {}`,
 *     shows credits breakdown, personal access tokens, and lease usage and Agent activity.
 *   - Member token (`!bootstrap.github_enabled`): identifies the caller via
 *     `session.health` and renders personal access tokens & lease usage and Agent activity.
 */

import { Suspense, lazy, useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { hasPlannerFlow } from '@/api/config';
import { ApiError, errorMessage } from '@/api/client';
import { commands } from '@/api/endpoints';
import type { GithubAccount } from '@/api/types';
import { useQuery } from '@/core/hooks';
import { githubBindingState, useSession } from '@/core/session';
import { useToast } from '@/components/ui';
import { AccountSummaryCard } from '@/features/account/AccountSummaryCard';
import { AccountPointsPanel } from '@/features/account/AccountPointsPanel';
import { AgentsSection } from '@/features/account/AgentsSection';
import { PersonalTokensSection } from '@/features/account/PersonalTokensSection';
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
  const accountQuery = useQuery<GithubAccount>({
    key: githubAccountEnabled ? `github-account:${authEpoch}` : null,
    fetcher: (signal) => commands.githubAccount(client, signal),
  });

  useEffect(() => {
    document.title = isTokensRoute ? '个人访问令牌 · 个人中心 · ProofMesh' : '个人中心 · ProofMesh';
  }, [isTokensRoute]);

  useEffect(() => {
    if (location.hash === '#welcome') setWelcomeDismissed(false);
  }, [location.hash]);

  const handleConnectToken = (value: string) => {
    setToken(value);
    toast.show('已连接成员令牌', { tone: 'success' });
  };

  const handleSignOutToken = () => {
    setToken('');
    toast.show('已退出成员令牌会话', { tone: 'info' });
  };

  const handleCheckBinding = async () => {
    setCheckingBinding(true);
    try {
      const latest = await commands.githubAccount(client);
      accountQuery.mutate(latest);
      await refreshBootstrap();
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

  const renderContent = () => {
    if (!bootstrapReady) {
      return <div className="card skeleton-card" aria-busy="true" />;
    }

    if (!bootstrap.github_enabled || token) {
      if (!token) {
        return <TokenSignInCard onConnect={handleConnectToken} />;
      }
      return (
        <>
          <TokenIdentityCard
            health={health}
            roles={roles}
            memberId={memberId}
            onSignOut={handleSignOutToken}
          />
          <AccountPointsPanel
            key={`token:${authEpoch}:${memberId ?? ''}`}
            memberId={memberId}
            client={client}
            capabilities={bootstrap.capabilities}
          />
          {memberId ? (
            <PersonalTokensSection
              identityKey={`token:${authEpoch}:${memberId}`}
              availableRoles={roles}
              autoFocusSection={isTokensRoute}
            />
          ) : null}
          <AgentsSection identityKey={`token:${authEpoch}:${memberId ?? ''}`} />
        </>
      );
    }

    if (!githubAccountEnabled) return <GithubSignInCard />;

    if (account) {
      return (
        <>
          <AccountSummaryCard
            account={account}
            devicePat={bootstrap.github_device_pat}
            welcome={welcome}
            onDismissWelcome={() => setWelcomeDismissed(true)}
            onRefresh={accountQuery.refresh}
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
          {account.member_id ? (
            <PersonalTokensSection
              identityKey={`github:${authEpoch}:${account.member_id}`}
              availableRoles={account.roles ?? []}
              autoFocusSection={isTokensRoute}
            />
          ) : null}

          {account.member_id ? (
            <AgentsSection identityKey={`github:${authEpoch}:${account.member_id}`} />
          ) : null}
        </>
      );
    }

    if (accountError) {
      if (accountError instanceof ApiError && accountError.status === 404) {
        return <TokenSignInCard onConnect={handleConnectToken} />;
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
        {feedbackEnabled && <Link className="button button-small" to={showFeedback ? '/account' : '/account?tab=feedback'}>
          {showFeedback ? '收起反馈' : '我的反馈与提额'}
        </Link>}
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
