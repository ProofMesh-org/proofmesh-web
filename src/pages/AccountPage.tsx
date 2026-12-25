/* Account page — `GET /auth/github/account` (OAuth landing, `#welcome`) and `/account`.
 *
 * Supports both Host authentication modes:
 *   - GitHub OAuth: reads account summary via `POST /auth/github/account {}`,
 *     shows credits breakdown, online Prover agents, authorized devices, and PATs.
 *   - Member token (`!bootstrap.github_enabled`): identifies the caller via
 *     `session.health` and renders the online Prover agents management panel.
 */

import { useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { ApiError } from '@/api/client';
import { commands } from '@/api/endpoints';
import type { GithubAccount } from '@/api/types';
import { useQuery } from '@/core/hooks';
import { githubBindingState, useSession } from '@/core/session';
import { useToast } from '@/components/ui';
import { AccountSummaryCard } from '@/features/account/AccountSummaryCard';
import { AgentsSection } from '@/features/account/AgentsSection';
import { DevicesSection } from '@/features/account/DevicesSection';
import { PersonalTokensSection } from '@/features/account/PersonalTokensSection';
import { AccountErrorCard, GithubSignInCard, TokenSignInCard } from '@/features/account/SignedOutCard';
import { TokenIdentityCard } from '@/features/account/TokenIdentityCard';
import '@/styles/account.css';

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
  } = useSession();
  const toast = useToast();
  const location = useLocation();
  const [welcomeDismissed, setWelcomeDismissed] = useState(false);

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

  const account = accountQuery.data;
  const accountError = accountQuery.error;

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
      const unbound = !account.member_id;
      const showDevices = Boolean(account.member_id) || (account.devices?.length ?? 0) > 0;

      return (
        <>
          <AccountSummaryCard
            account={account}
            devicePat={bootstrap.github_device_pat}
            welcome={welcome}
            onDismissWelcome={() => setWelcomeDismissed(true)}
            onRefresh={accountQuery.refresh}
            onSignOut={() => void signOutGithub()}
            refreshing={accountQuery.loading}
          />

          {unbound ? <UnboundMemberNotice login={account.login} /> : null}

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

          {showDevices && !bootstrap.github_device_pat ? (
            <DevicesSection
              devices={account.devices ?? []}
              onAccountUpdated={accountQuery.mutate}
              onRefresh={accountQuery.refresh}
            />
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
      </div>
      {renderContent()}
    </div>
  );
}

function UnboundMemberNotice({ login }: { login: string }) {
  return (
    <section className="card stack" aria-label="成员角色指引">
      <h2>尚未获得成员角色</h2>
      <p className="hint">
        GitHub 账号 @{login} 已登录，但当前 Host 没有为该账号分配成员角色。请联系站点管理员授权成员角色，授权后重新刷新本页即可管理 PAT 和工作台权限。
      </p>
      <div className="actions">
        <Link className="button button-small button-quiet" to="/join">
          查看接入向导
        </Link>
      </div>
    </section>
  );
}
