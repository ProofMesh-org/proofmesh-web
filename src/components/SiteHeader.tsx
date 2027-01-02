/* Site header: brand, page links, sign-in control and theme switch. */

import { memo, useEffect, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { ApiError } from '@/api/client';
import { projectApi } from '@/api/config';
import { paths } from '@/api/endpoints';
import { SITE } from '@/config/site';
import { githubBindingState, useSession, useSessionAccess } from '@/core/session';
import { useSlidingIndicator } from '@/core/useSlidingIndicator';
import { GithubMark, ProofMeshMark } from './icons';
import { ProofMeshWordmark } from './ProofMeshWordmark';
import { GithubAvatar } from './GithubAvatar';
import { ThemeToggle } from './ThemeToggle';
import { WelcomeLink } from './WelcomeLink';
import './SiteHeader.css';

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

/** Keep every destination a native link. Arrows can also reveal the ends of
 *  the narrow rail without navigating or disabling normal Tab traversal. */
function moveNavFocus(event: KeyboardEvent<HTMLElement>) {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.nativeEvent.isComposing) return;
  if (!(event.target instanceof HTMLAnchorElement)) return;
  const links = Array.from(event.currentTarget.querySelectorAll<HTMLAnchorElement>('a[href]'));
  const index = links.indexOf(event.target);
  let next: number;
  switch (event.key) {
    case 'Home': next = 0; break;
    case 'End': next = links.length - 1; break;
    case 'ArrowRight': next = (index + 1) % links.length; break;
    case 'ArrowLeft': next = (index + links.length - 1) % links.length; break;
    default: return;
  }
  event.preventDefault();
  links[next]?.focus();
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
        <ProofMeshWordmark className="brand-wordmark" />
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
        <HeaderTools />
        <AuthControl />
        <ThemeToggle />
      </div>
      <nav ref={navRef} className="site-nav sliding-tabs" aria-label="主导航" onKeyDown={moveNavFocus}>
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

/** These are non-modal disclosures. Leaving by pointer or Tab should keep
 *  focus at the new destination. Escape explicitly returns to the trigger. */
function useHeaderDisclosure() {
  const { key } = useLocation();
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  // Close for navigation before any first-paint click can open the new panel.
  useLayoutEffect(() => setOpen(false), [key]);
  useEffect(() => {
    if (!open) return;
    const outside = (event: Event) => {
      if (event.target instanceof Node && !root.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('focusin', outside, true);
    document.addEventListener('click', outside, true);
    return () => {
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('focusin', outside, true);
      document.removeEventListener('click', outside, true);
    };
  }, [open]);
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!open || event.key !== 'Escape' || event.nativeEvent.isComposing) return;
    event.preventDefault();
    event.stopPropagation();
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  };
  return { open, setOpen, root, trigger, onKeyDown };
}

function HeaderTools() {
  const { open, setOpen, root, trigger, onKeyDown } = useHeaderDisclosure();
  const repo = useRef<HTMLAnchorElement>(null);
  useLayoutEffect(() => {
    if (open) repo.current?.focus({ preventScroll: true });
  }, [open]);
  return (
    <div className="header-tools" ref={root} onKeyDown={onKeyDown}>
      <button
        ref={trigger}
        type="button"
        className="icon-button header-more"
        aria-label="更多工具"
        aria-expanded={open}
        aria-controls="header-tool-links"
        onClick={() => setOpen(!open)}
      >
        更多
      </button>
      <div id="header-tool-links" className="header-tool-links">
        <a
          ref={repo}
          className="icon-button repo-link"
          href={SITE.repository}
          target="_blank"
          rel="noreferrer"
          aria-label="ProofMesh GitHub 仓库"
          title="ProofMesh GitHub 仓库"
        >
          <GithubMark />
          <span>GitHub 仓库</span>
        </a>
        <WelcomeLink />
      </div>
    </div>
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
          <GithubLogout onLogout={signOutGithub} />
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
        aria-label={unbound ? `${login} · 待绑定身份` : undefined}
        aria-current={accountPage ? 'page' : undefined}
      >
        <GithubAvatar login={login} size={18} className="header-avatar" />
        <span className="account-name-text" title={login}>{login}</span>
        {unbound ? <span className="account-unbound-status"><span> · </span>待绑定<span>身份</span></span> : null}
      </Link>
      <GithubLogout onLogout={signOutGithub} />
    </div>
  );
}

function GithubLogout({ onLogout }: { onLogout: () => Promise<void> }) {
  return (
    <button
      type="button"
      className="text-button"
      title="退出 GitHub 登录将清理当前会话关联的 Agent，并释放相应租约"
      onClick={() => void onLogout()}
    >
      退出
    </button>
  );
}

/** Member-token sign-in for Hosts that run without GitHub login. */
function TokenAuth() {
  const { token, setToken, health, healthLoading, healthError, refreshHealth, roles, authEpoch } = useSession();
  const location = useLocation();
  const { open, setOpen, root, trigger, onKeyDown } = useHeaderDisclosure();
  const account = useRef<HTMLAnchorElement>(null);
  const accountPage =
    location.pathname === '/account'
    || location.pathname.startsWith('/account/')
    || location.pathname.startsWith(paths.githubAccount());

  const verified = Boolean(token && health && health.ok !== false && !healthError &&
    (health.member_id || (health.member_id === null && roles.length > 0)));
  useLayoutEffect(() => {
    if (verified && open) {
      setOpen(false);
      account.current?.focus({ preventScroll: true });
    }
  }, [verified, open, setOpen]);

  if (verified) {
    return (
      <div className={accountPage ? 'account-chip is-current' : 'account-chip'}>
        <Link ref={account} to="/account" className="account-name" title="个人中心" aria-current={accountPage ? 'page' : undefined}>
          <span className="account-name-text" title={health?.member_id || undefined}>{health?.member_id || '令牌已连接'}</span>
        </Link>
        <button type="button" className="text-button" title="仅清除此浏览器保存的令牌，不吊销令牌" onClick={() => setToken('')}>
          退出
        </button>
      </div>
    );
  }

  const checking = Boolean(token && healthLoading && !healthError);
  const status = healthError instanceof ApiError ? healthError.status : null;
  const label = !token ? '令牌登录' : checking ? '校验中…'
    : status === 401 ? '令牌失效' : status === 403 ? '权限受限' : '校验失败';

  return (
    <div className="token-auth" ref={root} onKeyDown={onKeyDown}>
      <button
        ref={trigger}
        type="button"
        className="button button-primary button-small"
        aria-expanded={open}
        aria-controls={open ? 'token-form' : undefined}
        onClick={() => setOpen(!open)}
      >
        <span aria-live={open ? 'off' : 'polite'}>{label}</span>
      </button>
      {open ? (
        <TokenForm
          key={authEpoch}
          checking={checking}
          status={status}
          onConnect={(next) => {
            trigger.current?.focus({ preventScroll: true });
            if (next === token) refreshHealth();
            else setToken(next);
          }}
        />
      ) : null}
    </div>
  );
}

/** The password stays in the mounted input only. Dismissal, substitution and
 *  submission all discard it, including when the server echoes an error. */
function TokenForm({ checking, status, onConnect }: {
  checking: boolean;
  status: number | null;
  onConnect: (value: string) => void;
}) {
  const { token, healthLoading, refreshHealth } = useSession();
  const input = useRef<HTMLInputElement>(null);
  const [empty, setEmpty] = useState(false);
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (checking || !input.current) return;
    const next = input.current.value.trim();
    if (!next) {
      setEmpty(true);
      input.current.focus();
      return;
    }
    input.current.value = '';
    onConnect(next);
  };
  const guidance = status === 401 ? '令牌无效或已过期，请更换令牌。'
    : status === 403 ? '当前令牌无权访问，请核对权限或更换令牌。'
      : '暂时无法确认身份，请重试或更换令牌。';
  return (
    <form id="token-form" className="token-form" aria-label="令牌登录" onSubmit={submit} autoComplete="off" noValidate>
      {checking ? <p role="status">正在校验令牌…</p> : (
        <>
          {token ? <p id="token-guidance" role="alert">{guidance}</p> : null}
          <label htmlFor="token-input">成员令牌</label>
          <input
            ref={input}
            id="token-input"
            type="password"
            autoComplete="off"
            autoFocus
            required
            aria-invalid={empty || undefined}
            aria-describedby={empty ? 'token-empty' : token ? 'token-guidance' : undefined}
            onChange={() => setEmpty(false)}
          />
          {empty ? <p id="token-empty" role="alert">请输入成员令牌。</p> : null}
          <button type="submit" className="button button-primary button-small">
            {token ? '更换令牌' : '连接'}
          </button>
          {token ? (
            <button type="button" className="button button-small" disabled={healthLoading} onClick={refreshHealth}>
              {healthLoading ? '正在重试…' : '重新校验令牌'}
            </button>
          ) : null}
        </>
      )}
      {token ? (
        <button type="button" className="text-button" onClick={() => onConnect('')}>
          清除本机令牌
        </button>
      ) : null}
    </form>
  );
}
