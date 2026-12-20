import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import App from '../src/App';
import { paths } from '../src/api/endpoints';
import { SessionProvider, useSession } from '../src/core/session';
import { normalizeBasePath, withBase } from '../src/core/base';
import { inviteFullUrl } from '../src/features/admin/AccessTab';
import { WelcomeLink } from '../src/features/welcome/WelcomeBanner';
import { mockHost } from './helpers';

function invite(over: Record<string, unknown> = {}) {
  return {
    code: 'pmi_x',
    role: 'prover',
    url: '/join#invite?code=pmi_x&scope=prover',
    ...over,
  } as unknown as Parameters<typeof inviteFullUrl>[0];
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  sessionStorage.clear();
  window.history.replaceState(null, '', '/');
});

describe('deployment base path', () => {
  it('normalizes Vite base values to a Router basename and rejects unsafe inputs', () => {
    expect(normalizeBasePath('/')).toBe('');
    expect(normalizeBasePath('/team/')).toBe('/team');
    expect(normalizeBasePath('team')).toBe('/team');
    expect(normalizeBasePath('./')).toBe('');
    expect(normalizeBasePath('./team/')).toBe('/team');
    expect(normalizeBasePath('//evil.com/team/')).toBe('');
    expect(normalizeBasePath('../team/')).toBe('');
    expect(normalizeBasePath('./../team/')).toBe('');
    expect(normalizeBasePath('/team/../admin/')).toBe('');
    expect(normalizeBasePath('/team/..')).toBe('');
    expect(normalizeBasePath('..')).toBe('');
    expect(normalizeBasePath('/\\evil.com')).toBe('');
    expect(normalizeBasePath('\\evil.com')).toBe('');
    expect(normalizeBasePath('/team?x=1')).toBe('');
    expect(normalizeBasePath('/team#frag')).toBe('');
    expect(normalizeBasePath('/team\r\n')).toBe('');
    expect(normalizeBasePath('/team\0')).toBe('');
    expect(normalizeBasePath('javascript:alert(1)')).toBe('');
    expect(normalizeBasePath('ftp://cdn.example/team/')).toBe('');
    expect(normalizeBasePath('data:text/html,hi')).toBe('');
    expect(normalizeBasePath('https://cdn.example/team/')).toBe('/team');
    expect(normalizeBasePath('https://cdn.example/team/../admin/')).toBe('');
    expect(normalizeBasePath('https://cdn.example/team/?x=1')).toBe('');
    expect(normalizeBasePath('https://cdn.example/team/#frag')).toBe('');
    expect(normalizeBasePath('')).toBe('');
  });

  it('prefixes in-app paths with the deployment base without double prefixes', () => {
    expect(withBase('/join', '/team/')).toBe('/team/join');
    expect(withBase('join', '/team')).toBe('/team/join');
    expect(withBase('/', '/team/')).toBe('/team/');
    expect(withBase('/join', '/')).toBe('/join');
    expect(withBase('/', '/')).toBe('/');
    expect(withBase('/team/join', '/team/')).toBe('/team/join');
    expect(withBase('/team?x=1', '/team/')).toBe('/team?x=1');
    expect(withBase('/team#invite', '/team/')).toBe('/team#invite');
    expect(withBase('//evil.com/x', '/')).toBe('/evil.com/x');
    expect(withBase('//evil.com/x', '/team/')).toBe('/team/evil.com/x');
    expect(withBase('/\\evil.com', '/')).toBe('/');
    expect(withBase('\\evil.com', '/team/')).toBe('/team/');
    expect(withBase('/join\r\n', '/team/')).toBe('/team/');
  });

  it('routes and static links honor a non-root BASE_URL', async () => {
    vi.stubEnv('BASE_URL', '/team/');
    window.history.replaceState(null, '', '/team/welcome');

    render(<App />);

    expect(await screen.findByRole('heading', { level: 1, name: '新手指南' })).toBeVisible();
    expect(screen.getByRole('link', { name: '开始接入' })).toHaveAttribute('href', '/team/join');
    for (const link of screen.getAllByRole('link', { name: '返回控制台' })) {
      expect(link).toHaveAttribute('href', '/team/monitor');
    }
  });

  it('prefixes in-app routes, legacy redirects and GitHub start with the base', async () => {
    vi.stubEnv('BASE_URL', '/team/');
    vi.stubEnv('VITE_API_BASE', 'https://host.example/team/');
    expect(paths.githubStart()).toBe('https://host.example/team/auth/github/start');
    vi.stubEnv('VITE_API_BASE', '');
    expect(paths.githubStart()).toBe('/auth/github/start');

    mockHost({
      'GET /api/web/bootstrap': {
        body: { github_enabled: false, tokenless_workbench: false, installer_origin: null },
      },
    });

    window.history.replaceState(null, '', '/team/join');
    const direct = render(<App />);
    expect(await screen.findByRole('heading', { level: 1, name: '接入指南' })).toBeVisible();
    direct.unmount();

    window.history.replaceState(null, '', '/team/#invite?code=pmi_base01');
    render(<App />);
    expect(await screen.findByRole('heading', { level: 1, name: '接入指南' })).toBeVisible();
    await waitFor(() => expect(window.location.pathname).toBe('/team/join'));
    expect(window.location.hash).toMatch(/^#invite/);
    expect(await screen.findByLabelText('邀请码')).toHaveValue('pmi_base01');
    expect(screen.queryByRole('heading', { name: '新手指南' })).toBeNull();
  });

  it('relocates a bare GitHub OAuth callback (with or without trailing slash) under a non-root base before routing', async () => {
    vi.stubEnv('BASE_URL', '/team/');
    mockHost({
      'GET /api/web/bootstrap': {
        body: { github_enabled: false, github_username: null, github_bound: false, installer_origin: null },
      },
    });

    window.history.replaceState(null, '', '/auth/github/account?from=oauth#welcome');
    const first = render(<App />);
    expect(window.location.pathname).toBe('/team/auth/github/account');
    expect(window.location.search).toBe('?from=oauth');
    expect(window.location.hash).toBe('#welcome');
    expect(await screen.findByRole('heading', { level: 1, name: '个人中心' })).toBeVisible();
    first.unmount();

    window.history.replaceState(null, '', '/auth/github/account/?from=oauth#welcome');
    render(<App />);
    expect(window.location.pathname).toBe('/team/auth/github/account');
    expect(window.location.search).toBe('?from=oauth');
    expect(window.location.hash).toBe('#welcome');
    expect(await screen.findByRole('heading', { level: 1, name: '个人中心' })).toBeVisible();
  });

  it('builds invite URLs under the base and rejects unsafe or double-prefixed forms', () => {
    vi.stubEnv('BASE_URL', '/team/');
    const origin = window.location.origin;
    const fallback = `${origin}/team/join#invite?code=pmi_x&scope=prover`;
    expect(inviteFullUrl(invite())).toBe(`${origin}/team/join#invite?code=pmi_x&scope=prover`);
    expect(inviteFullUrl(invite({ url: '/team/join#invite?code=pmi_x' })))
      .toBe(`${origin}/team/join#invite?code=pmi_x`);
    expect(inviteFullUrl(invite({ url: `${origin}/join#invite?code=pmi_x` })))
      .toBe(`${origin}/team/join#invite?code=pmi_x`);
    expect(inviteFullUrl(invite({ url: `${origin}/team/join#invite?code=pmi_x` })))
      .toBe(`${origin}/team/join#invite?code=pmi_x`);
    expect(inviteFullUrl(invite({ url: 'https://host.example/join?x=1' })))
      .toBe('https://host.example/join?x=1');
    expect(inviteFullUrl(invite({ url: '//evil.example/join' }))).toBe(fallback);
    expect(inviteFullUrl(invite({ url: '/\\evil.example/join' }))).toBe(fallback);
    expect(inviteFullUrl(invite({ url: '\\evil.example/join' }))).toBe(fallback);
    expect(inviteFullUrl(invite({ url: 'https://host.example\\@evil.example/join' }))).toBe(fallback);
    expect(inviteFullUrl(invite({ url: '/join\r\n' }))).toBe(fallback);
    expect(inviteFullUrl(invite({ url: '\n/join' }))).toBe(fallback);
    expect(inviteFullUrl(invite({ url: 'ftp://host.example/join' }))).toBe(fallback);
    expect(inviteFullUrl(invite({ url: 'javascript:alert(1)' }))).toBe(fallback);
    expect(inviteFullUrl(invite({ url: 'https://user:pw@host.example/join' }))).toBe(fallback);
    expect(inviteFullUrl(invite({ url: undefined }))).toBe(fallback);
  });

  it('redirects legacy aliases under the non-root base', async () => {
    vi.stubEnv('BASE_URL', '/team/');
    mockHost({
      'GET /api/web/bootstrap': {
        body: { github_enabled: false, tokenless_workbench: false, installer_origin: null },
      },
    });

    window.history.replaceState(null, '', '/team/tasks/L-1');
    const taskAlias = render(<App />);
    expect(await screen.findByRole('heading', { level: 1, name: '证明工作台' })).toBeVisible();
    await waitFor(() => expect(window.location.pathname).toBe('/team/workbench/L-1'));
    taskAlias.unmount();

    window.history.replaceState(null, '', '/team/#live');
    render(<App />);
    expect(await screen.findByRole('heading', { level: 1, name: '集群监控' })).toBeVisible();
    await waitFor(() => expect(window.location.pathname).toBe('/team/monitor'));
  });

  it('sends signOutGithub to the deployment base root', async () => {
    vi.stubEnv('BASE_URL', '/team/');
    const assign = vi.fn();
    const realLocation = window.location;
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { ...realLocation, assign },
    });
    try {
      mockHost({
        'GET /api/web/bootstrap': {
          body: { github_enabled: true, github_username: 'octocat', github_bound: true, installer_origin: null },
        },
        'POST /auth/github/logout': { body: { ok: true } },
      });
      function SignOutProbe() {
        const session = useSession();
        return (
          <button type="button" onClick={() => void session.signOutGithub()}>
            sign-out
          </button>
        );
      }
      render(
        <SessionProvider>
          <SignOutProbe />
        </SessionProvider>,
      );
      fireEvent.click(screen.getByRole('button', { name: 'sign-out' }));
      await waitFor(() => expect(assign).toHaveBeenCalledWith('/team/'));
    } finally {
      Object.defineProperty(window, 'location', { configurable: true, value: realLocation });
    }
  });

  it('prefixes the welcome help link for non-root deployments', () => {
    vi.stubEnv('BASE_URL', '/team/');
    render(<WelcomeLink />);
    expect(screen.getByRole('link', { name: '帮助：新手指南' })).toHaveAttribute(
      'href',
      '/team/welcome',
    );
  });
});
