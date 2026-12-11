/* Masthead: brand, host version, credential form, GitHub chip, theme switch. */

import { useEffect, useState, type FormEvent } from 'react';
import { useSession } from '@/core/session';
import { useOptionalUI } from '@/core/ui';
import { paths } from '@/api/endpoints';
import { useTheme } from '@/core/theme';
import { BrandMark, GithubMark, SunMoonGlyph } from './icons';

/** Token sign-in form. Rendered in the masthead, or under #admin-signin in GitHub mode. */
export function AuthForm({ compact = false }: { compact?: boolean }) {
  const { token, setToken, forgetToken, identity, connected } = useSession();
  const [draft, setDraft] = useState(token);

  useEffect(() => setDraft(token), [token]);

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setToken(draft);
  };

  return (
    <form id="auth" onSubmit={submit} autoComplete="off" aria-label="访问令牌">
      <label>
        访问令牌
        <input
          type="password"
          id="token"
          value={draft}
          autoComplete="off"
          onChange={(event) => setDraft(event.target.value)}
        />
      </label>
      <button type="submit">{compact ? '连接' : '连接'}</button>
      <button
        type="button"
        id="forget-token"
        hidden={!token}
        onClick={() => {
          setDraft('');
          forgetToken();
        }}
      >
        清除令牌
      </button>
      <span id="identity" aria-live="polite">
        {connected && identity ? <span className="badge">{identity}</span> : null}
      </span>
    </form>
  );
}

export function ThemeToggle() {
  const { theme, toggle } = useTheme();
  return (
    <label
      className="theme-choice theme-toggle"
      htmlFor="dark-mode"
      title={theme === 'dark' ? '当前暗色模式，点击切换亮色' : '当前亮色模式，点击切换暗色'}
    >
      <input
        type="checkbox"
        id="dark-mode"
        role="switch"
        aria-label="暗色模式"
        checked={theme === 'dark'}
        onChange={toggle}
      />
      <SunMoonGlyph className="sun-and-moon" width={22} height={22} aria-hidden="true" />
    </label>
  );
}

export interface MastheadProps {
  hostVersion?: string | null;
  showAuthForm?: boolean;
}

export function Masthead({ hostVersion, showAuthForm = true }: MastheadProps) {
  const { bootstrap, signOutGithub, logoutError } = useSession();
  const ui = useOptionalUI();
  const githubUser = bootstrap.github_username;

  useEffect(() => {
    // Logout failures leave the current identity visible and use the shared
    // status line so the user can retry without losing their session.
    if (logoutError) ui?.setStatus(logoutError);
  }, [logoutError, ui]);

  return (
    <header className="masthead">
      <a className="brand" href="#live" aria-label="ProofMesh 集群概览">
        <BrandMark />
        <b>ProofMesh</b>
      </a>
      <span id="host-version" className="version">
        {hostVersion ? `v${hostVersion}` : ''}
      </span>
      {showAuthForm ? <AuthForm /> : null}
      {bootstrap.github_enabled ? (
        githubUser ? (
          <div className="github-account">
            <a href={paths.githubAccount()} id="github-username">
              {githubUser}
            </a>
            <button type="button" id="github-logout" onClick={() => void signOutGithub().catch(() => undefined)}>
              登出
            </button>
          </div>
        ) : (
          <a className="github-login" id="github-login" href={paths.githubStart()}>
            <GithubMark className="github-mark" />
            使用GitHub登录
          </a>
        )
      ) : null}
      {/* GitHub 模式下账号名由 GitHub chip 展示；不再渲染空的 #identity。 */}
      <ThemeToggle />
    </header>
  );
}
