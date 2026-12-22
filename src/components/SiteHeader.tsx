/* Site header: brand, page links, sign-in control and theme switch. */

import { useState, type FormEvent } from 'react';
import { Link, NavLink, useLocation } from 'react-router-dom';
import { hasPatrol, projectApi } from '@/api/config';
import { paths } from '@/api/endpoints';
import { SITE } from '@/config/site';
import { githubBindingState, useSession } from '@/core/session';
import { useSlidingIndicator } from '@/core/useSlidingIndicator';
import { WelcomeLink } from '@/features/welcome/WelcomeBanner';
import { PARITY_LAB_NAV_LABEL, PARITY_LAB_PROJECT_ID } from '@/features/research/parityLab';
import { useTheme } from '@/core/theme';
import { GithubMark, MoonIcon, ProofMeshMark, SunIcon } from './icons';
import { GithubAvatar } from './GithubAvatar';

const ROUTE_PREFETCH: Record<string, () => Promise<unknown>> = {
  '/monitor': () => import('@/pages/MonitorPage'),
  '/workbench': () => import('@/pages/WorkbenchPage'),
  '/projects': () => import('@/pages/ProjectsPage'),
  '/patrol': () => import('@/pages/PatrolPage'),
  '/join': () => import('@/pages/JoinPage'),
  '/admin': () => import('@/pages/AdminPage'),
};

function prefetchRoute(to: string): void {
  const load = ROUTE_PREFETCH[to];
  if (load) void load().catch(() => undefined);
}

export function SiteHeader() {
  const { isAdmin, bootstrap } = useSession();
  const showProjects = projectApi(bootstrap) !== 'disabled';
  const showPatrol = hasPatrol(bootstrap);
  const location = useLocation();
  const navRef = useSlidingIndicator<HTMLElement>(
    `${location.pathname}:${isAdmin ? 1 : 0}:${showProjects}:${showPatrol}`,
  );

  return (
    <header className="site-header">
      <Link className="brand" to="/" aria-label="ProofMesh 首页">
        <ProofMeshMark size={26} className="brand-mark" />
        <span>ProofMesh</span>
      </Link>
      <nav ref={navRef} className="site-nav sliding-tabs" aria-label="主导航">
        <span className="sliding-indicator" aria-hidden="true" />
        <NavLink to="/" end>
          首页
        </NavLink>
        <NavLink to="/monitor" onPointerEnter={() => prefetchRoute('/monitor')} onFocus={() => prefetchRoute('/monitor')}>
          监控
        </NavLink>
        <NavLink to="/workbench" onPointerEnter={() => prefetchRoute('/workbench')} onFocus={() => prefetchRoute('/workbench')}>
          工作台
        </NavLink>
        {showProjects && <>
          <NavLink
            to={`/projects/${PARITY_LAB_PROJECT_ID}`}
            onPointerEnter={() => prefetchRoute('/projects')}
            onFocus={() => prefetchRoute('/projects')}
          >
            {PARITY_LAB_NAV_LABEL}
          </NavLink>
          <NavLink to="/projects" end onPointerEnter={() => prefetchRoute('/projects')} onFocus={() => prefetchRoute('/projects')}>
            研究项目
          </NavLink>
        </>}
        {showPatrol ? (
          <NavLink to="/patrol" onPointerEnter={() => prefetchRoute('/patrol')} onFocus={() => prefetchRoute('/patrol')}>
            巡检
          </NavLink>
        ) : null}
        <NavLink to="/join" onPointerEnter={() => prefetchRoute('/join')} onFocus={() => prefetchRoute('/join')}>
          接入
        </NavLink>
        {isAdmin ? (
          <NavLink to="/admin" onPointerEnter={() => prefetchRoute('/admin')} onFocus={() => prefetchRoute('/admin')}>
            管理
          </NavLink>
        ) : null}
      </nav>
      <div className="header-actions">
        <WelcomeLink />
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
        <AuthControl />
        <ThemeToggle />
      </div>
    </header>
  );
}

export function ThemeToggle() {
  const { theme, toggle } = useTheme();
  const dark = theme === 'dark';
  return (
    <button
      type="button"
      className="icon-button theme-toggle"
      onClick={toggle}
      aria-pressed={dark}
      aria-label={dark ? '切换到亮色主题' : '切换到暗色主题'}
      title={dark ? '切换到亮色主题' : '切换到暗色主题'}
    >
      <span className="theme-icons" aria-hidden="true">
        <SunIcon className="theme-icon theme-icon-sun" />
        <MoonIcon className="theme-icon theme-icon-moon" />
      </span>
    </button>
  );
}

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
  const login = bootstrap.github_username;
  const state = githubBindingState(bootstrap);
  if (!login) {
    if (state === 'bound') {
      return (
        <div className="account-chip">
          <Link to="/account" className="account-name" title="个人中心">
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
    <div className={unbound ? 'account-chip account-chip-unbound' : 'account-chip'}>
      <Link
        to="/account"
        className="account-name"
        title={unbound ? '个人中心：完成加入团队' : '个人中心'}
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
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState('');

  if (token) {
    return (
      <div className="account-chip">
        <Link to="/account" className="account-name" title="个人中心">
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
