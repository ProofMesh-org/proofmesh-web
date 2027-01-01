/* Site header: brand, page links, sign-in control and theme switch. */

import { memo, useState, type FormEvent } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { projectApi } from '@/api/config';
import { paths } from '@/api/endpoints';
import { SITE } from '@/config/site';
import { githubBindingState, useSession, useSessionAccess } from '@/core/session';
import { useSlidingIndicator } from '@/core/useSlidingIndicator';
import { GithubMark, ProofMeshMark } from './icons';
import { GithubAvatar } from './GithubAvatar';
import { ThemeToggle } from './ThemeToggle';
import { WelcomeLink } from './WelcomeLink';

export interface SiteHeaderProps {
  onPrefetchRoute?: (to: string) => void;
}

export function BellIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      width="18"
      height="18"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9" />
      <path d="M10 21h4" />
    </svg>
  );
}

export const SiteHeader = memo(function SiteHeader({
  noticeCount = 0,
  onPrefetchRoute,
}: SiteHeaderProps & { noticeCount?: number }) {
  const { isAdmin, bootstrap } = useSessionAccess();
  const showProjects = projectApi(bootstrap) !== 'disabled';
  const location = useLocation();
  const navRef = useSlidingIndicator<HTMLElement>(`${location.pathname}:${showProjects}:${isAdmin ? 1 : 0}`);
  const matches = (base: string, exact = false) =>
    exact
      ? location.pathname === base
      : location.pathname === base || location.pathname.startsWith(`${base}/`);
  const prefetch = (to: string) => onPrefetchRoute?.(to);

  return (
    <header className="site-header">
      <Link className="brand" to="/" aria-label="ProofMesh 首页">
        <ProofMeshMark size={26} className="brand-mark" />
        <span>ProofMesh</span>
      </Link>
      <div className="header-actions">
        <Link
          className="icon-button notice-link"
          to="/notices"
          onPointerEnter={() => prefetch('/notices')}
          onFocus={() => prefetch('/notices')}
          aria-label={noticeCount > 0 ? `公告，${noticeCount} 条未读` : '公告'}
          aria-current={location.pathname.startsWith('/notices') ? 'page' : undefined}
          title="站点公告"
        >
          <BellIcon />
          {noticeCount > 0 ? (
            <span className="header-count" aria-hidden="true">
              {noticeCount > 99 ? '99+' : noticeCount}
            </span>
          ) : null}
        </Link>
        <a
          className="icon-button repo-link"
          href={SITE.repository}
          target="_blank"
          rel="noreferrer"
          aria-label="ProofMesh GitHub 仓库"
          title="ProofMesh GitHub 仓库"
        >
          <GithubMark />
        </a>
        <WelcomeLink />
        <AuthControl />
        <ThemeToggle />
      </div>
      <nav ref={navRef} className="site-nav sliding-tabs" aria-label="主导航">
        <span className="sliding-indicator" aria-hidden="true" />
        <Link to="/" aria-current={matches('/', true) ? 'page' : undefined}>
          首页
        </Link>
        <Link
          to="/leaderboard"
          aria-current={matches('/leaderboard') ? 'page' : undefined}
          onPointerEnter={() => prefetch('/leaderboard')}
          onFocus={() => prefetch('/leaderboard')}
        >
          排行榜
        </Link>
        <Link
          to="/monitor"
          aria-current={matches('/monitor') ? 'page' : undefined}
          onPointerEnter={() => prefetch('/monitor')}
          onFocus={() => prefetch('/monitor')}
        >
          监控
        </Link>
        <Link
          to="/workbench"
          aria-current={matches('/workbench') ? 'page' : undefined}
          onPointerEnter={() => prefetch('/workbench')}
          onFocus={() => prefetch('/workbench')}
        >
          工作台
        </Link>
        {showProjects ? (
          <Link
            to="/projects"
            aria-current={matches('/projects') ? 'page' : undefined}
            onPointerEnter={() => prefetch('/projects')}
            onFocus={() => prefetch('/projects')}
          >
            研究项目
          </Link>
        ) : null}
        <Link
          to="/join"
          aria-current={matches('/join') ? 'page' : undefined}
          onPointerEnter={() => prefetch('/join')}
          onFocus={() => prefetch('/join')}
        >
          接入
        </Link>
        <a href={SITE.docs}>文档</a>
        {isAdmin ? (
          <Link
            to="/admin"
            aria-current={matches('/admin') ? 'page' : undefined}
            onPointerEnter={() => prefetch('/admin')}
            onFocus={() => prefetch('/admin')}
          >
            管理
          </Link>
        ) : null}
      </nav>
    </header>
  );
});

/** Waits for the deployment facts before rendering, so a signed-in visitor never
 *  sees the anonymous control flash first (#66).
 *
 *  A member token is accepted by the Host even when GitHub login is available
 *  (local mock identities and CI use this path). Show that connected identity
 *  instead of asking the visitor to sign in again with GitHub. */
function AuthControl() {
  const { bootstrap, bootstrapReady, token } = useSession();
  if (!bootstrapReady) return <span className="auth-placeholder" aria-hidden="true" />;
  if (token) return <TokenAuth />;
  const githubState = githubBindingState(bootstrap);
  if (githubState !== 'anonymous' || bootstrap.github_enabled) return <GithubAuth />;
  return <TokenAuth />;
}

function GithubAuth() {
  const { bootstrap, signOutGithub } = useSession();
  const location = useLocation();
  const accountPage =
    location.pathname === '/account'
    || location.pathname.startsWith('/account/')
    || location.pathname.startsWith(paths.githubAccount());
  const login = bootstrap.github_username;
  const state = githubBindingState(bootstrap);
  if (!login) {
    if (state === 'bound') {
      return (
        <div className={accountPage ? 'account-chip is-current' : 'account-chip'}>
          <Link to="/account" className="account-name" title="个人中心" aria-current={accountPage ? 'page' : undefined}>
            <span className="account-name-text">已绑定成员</span>
          </Link>
          <button type="button" className="text-button" onClick={() => void signOutGithub()}>
            退出
          </button>
        </div>
      );
    }
    return (
      <a className="button button-primary button-small" href={paths.githubStart()}>
        <GithubMark />
        <span>GitHub 登录</span>
      </a>
    );
  }
  const unbound = state === 'unbound';
  return (
    <div
      className={`account-chip${unbound ? ' account-chip-unbound' : ''}${accountPage ? ' is-current' : ''}`}
    >
      <Link
        to="/account"
        className="account-name"
        title={unbound ? '个人中心：完成加入团队' : '个人中心'}
        aria-current={accountPage ? 'page' : undefined}
      >
        <GithubAvatar login={login} size={18} className="header-avatar" />
        <span className="account-name-text">{login}</span>
        {unbound ? <span className="account-unbound-status"> · 待绑定身份</span> : null}
      </Link>
      <button type="button" className="text-button" onClick={() => void signOutGithub()}>
        退出
      </button>
    </div>
  );
}

/** Member-token sign-in for Hosts that run without GitHub login. */
function TokenAuth() {
  const { token, setToken, health } = useSession();
  const location = useLocation();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState('');
  const accountPage =
    location.pathname === '/account'
    || location.pathname.startsWith('/account/')
    || location.pathname.startsWith(paths.githubAccount());

  if (token) {
    return (
      <div className={accountPage ? 'account-chip is-current' : 'account-chip'}>
        <Link to="/account" className="account-name" title="个人中心" aria-current={accountPage ? 'page' : undefined}>
          {health?.member_id || '令牌已连接'}
        </Link>
        <button type="button" className="text-button" onClick={() => setToken('')}>
          退出
        </button>
      </div>
    );
  }

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setToken(draft);
    setDraft('');
    setOpen(false);
  };

  return (
    <div className="token-auth">
      <button
        type="button"
        className="button button-primary button-small"
        aria-expanded={open}
        aria-controls="token-form"
        onClick={() => setOpen((value) => !value)}
      >
        令牌登录
      </button>
      {open ? (
        <form
          id="token-form"
          className="token-form"
          onSubmit={submit}
          onKeyDown={(event) => {
            if (event.key === 'Escape') setOpen(false);
          }}
          autoComplete="off"
        >
          <label htmlFor="token-input">成员令牌</label>
          <input
            id="token-input"
            type="password"
            value={draft}
            autoComplete="off"
            autoFocus
            required
            onChange={(event) => setDraft(event.target.value)}
          />
          <button type="submit" className="button button-primary button-small">
            连接
          </button>
        </form>
      ) : null}
    </div>
  );
}
