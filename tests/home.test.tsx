import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../src/App';
import { SITE } from '../src/config/site';
import { installCommand, safeInstallerOrigin } from '../src/features/join/install';
import { mockHost, sampleSnapshot } from './helpers';

const anonymousHost = (live: unknown = { status: 200, body: sampleSnapshot() }) => ({
  'GET /api/web/bootstrap': { status: 401, body: { error: 'bearer token required' } },
  '/api/runtime': { body: { github_login: true, client_artifacts_hosted: true, version: '3.0.0' } },
  '/auth/github/session': { body: { login: null, bound: false } },
  '/api/cluster/live?public=1': live as { status: number; body: unknown },
});

function renderAt(path: string) {
  window.history.pushState({}, '', path);
  return render(<App />);
}

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('landing page', () => {
  it('reports a failed GitHub logout without navigating away or losing the account', async () => {
    mockHost({
      'GET /api/web/bootstrap': {
        body: { github_enabled: true, github_username: 'octocat', github_bound: true },
      },
      '/api/health': { body: { ok: true, member_id: 'octo', roles: ['prover'] } },
      '/api/cluster/live': { body: sampleSnapshot() },
      'POST /auth/github/logout': { status: 503, body: { error: 'temporarily unavailable' } },
    });
    renderAt('/monitor');
    fireEvent.click(await screen.findByRole('button', { name: '退出' }));
    expect(await screen.findByText(/未能确认退出登录/)).toHaveAttribute('role', 'alert');
    expect(location.pathname).toBe('/monitor');
    expect(screen.getByRole('link', { name: 'octocat' })).toBeInTheDocument();
  });

  it('shows the tagline, community contact, online count and GitHub sign-in', async () => {
    mockHost(anonymousHost());
    renderAt('/');

    expect(screen.getByRole('heading', { level: 1, name: 'ProofMesh' })).toBeInTheDocument();
    expect(document.querySelector('.tagline')).toHaveTextContent(SITE.tagline);
    expect(screen.getByText('839963861')).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'QQ 群 839963861 二维码' })).toHaveAttribute('src', SITE.community.qrImage);
    expect(screen.getByRole('link', { name: '在 QQ 中打开' })).toHaveAttribute('href', 'https://qm.qq.com/q/QOqRXRIByy');

    const login = await screen.findByRole('link', { name: 'GitHub 登录' });
    expect(login).toHaveAttribute('href', '/auth/github/start');
    expect(await screen.findByText('44')).toBeInTheDocument();
    expect(screen.getByText('近 5 分钟活跃')).toBeInTheDocument();
  });

  it('builds per-platform install commands from the Host installer origin and copies them', async () => {
    mockHost(anonymousHost());
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    renderAt('/');
    const origin = location.origin;

    fireEvent.click(screen.getByRole('tab', { name: 'Windows' }));
    expect(await screen.findByText(`irm ${origin}/install.ps1 | iex`)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: 'macOS' }));
    expect(screen.getByText(`curl -fsSL ${origin}/install.sh | sh`)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: 'Linux / WSL' }));
    expect(screen.getByRole('tab', { name: 'Linux / WSL' })).toHaveAttribute('aria-selected', 'true');

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '复制安装命令' }));
    });
    expect(writeText).toHaveBeenCalledWith(`curl -fsSL ${origin}/install.sh | sh`);
    expect(screen.getByText('安装命令已复制')).toBeInTheDocument();
  });

  it('moves between platform tabs with the arrow keys', async () => {
    mockHost(anonymousHost());
    renderAt('/');
    const windows = screen.getByRole('tab', { name: 'Windows' });
    fireEvent.click(windows);
    fireEvent.keyDown(windows, { key: 'ArrowRight' });
    expect(screen.getByRole('tab', { name: 'Linux / WSL' })).toHaveAttribute('aria-selected', 'true');
    fireEvent.keyDown(screen.getByRole('tab', { name: 'Linux / WSL' }), { key: 'ArrowLeft' });
    expect(windows).toHaveAttribute('aria-selected', 'true');
    await screen.findByText('44');
  });

  it('reports loading, failure and zero online states distinctly', async () => {
    mockHost(anonymousHost({ status: 500, body: { error: 'boom' } }));
    const { unmount } = renderAt('/');
    expect(screen.getByText('正在统计在线人数…')).toBeInTheDocument();
    expect(await screen.findByText('在线人数暂不可用')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '重试' })).toBeInTheDocument();
    unmount();

    const empty = sampleSnapshot();
    empty.online.total_nodes = 0;
    mockHost(anonymousHost({ status: 200, body: empty }));
    renderAt('/');
    expect(await screen.findByText('当前暂无成员在线')).toBeInTheDocument();
  });

  it('shows the signed-in GitHub account without flashing the sign-in link first (#66)', async () => {
    const { calls } = mockHost({
      'GET /api/web/bootstrap': {
        body: {
          github_enabled: true,
          github_username: 'octocat',
          github_bound: true,
          installer_origin: 'https://proofmesh.goldbach.tech',
        },
      },
      '/api/health': { body: { ok: true, role: 'prover', roles: ['prover'], member_id: 'octo' } },
      '/api/cluster/live': { body: sampleSnapshot() },
    });
    renderAt('/');
    expect(screen.queryByRole('link', { name: 'GitHub 登录' })).not.toBeInTheDocument();

    expect(await screen.findByRole('link', { name: 'octocat' })).toHaveAttribute('href', '/account');
    expect(screen.getByRole('button', { name: '退出' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'GitHub 登录' })).not.toBeInTheDocument();
    expect(
      await screen.findByText(/^(irm|curl -fsSL) https:\/\/proofmesh\.goldbach\.tech\/install\.(ps1|sh)/),
    ).toBeInTheDocument();
    await screen.findByText('44');
    /* The first paint reads the public scope; once the identity resolves the
       snapshot is revalidated in place with the member scope (#66). */
    await waitFor(() =>
      expect(calls.filter((call) => call.path.startsWith('/api/cluster/live')).at(-1)?.path).toBe(
        '/api/cluster/live',
      ),
    );
  });

  it('signs in with a member token when the Host runs without GitHub login', async () => {
    const { fetchMock } = mockHost({
      'GET /api/web/bootstrap': { status: 404, body: {} },
      '/api/runtime': { body: { github_login: false } },
      '/api/cluster/live?public=1': { body: sampleSnapshot() },
      '/api/cluster/live': { body: sampleSnapshot() },
      '/api/health': { body: { ok: true, role: 'prover', roles: ['prover'], member_id: 'alice' } },
    });
    renderAt('/');
    fireEvent.click(await screen.findByRole('button', { name: '令牌登录' }));
    fireEvent.change(screen.getByLabelText('成员令牌'), { target: { value: ' pm-test ' } });
    fireEvent.click(screen.getByRole('button', { name: '连接' }));

    expect(await screen.findByText('alice')).toBeInTheDocument();
    const healthCall = fetchMock.mock.calls.find(([input]) => String(input).endsWith('/api/health'));
    expect((healthCall?.[1]?.headers as Record<string, string>).Authorization).toBe('Bearer pm-test');
    expect(fetchMock.mock.calls.some(([input]) => String(input).endsWith('/auth/github/session'))).toBe(false);
  });

  it('defaults to light and toggles and persists the theme', async () => {
    delete document.documentElement.dataset.theme;
    mockHost(anonymousHost());
    renderAt('/');
    const header = screen.getByRole('banner');
    fireEvent.click(within(header).getByRole('button', { name: '切换到暗色主题' }));
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(document.cookie).toContain('proofmesh_theme=dark');
    fireEvent.click(within(header).getByRole('button', { name: '切换到亮色主题' }));
    expect(document.documentElement.dataset.theme).toBe('light');
    expect(document.cookie).toContain('proofmesh_theme=light');
    await screen.findByText('44');
  });
});

describe('install command helpers', () => {
  it('only accepts bare http(s) origins', () => {
    expect(safeInstallerOrigin('https://proofmesh.goldbach.tech/')).toBe('https://proofmesh.goldbach.tech');
    expect(safeInstallerOrigin('https://host.example/team')).toBe('https://host.example/team');
    expect(safeInstallerOrigin('https://host.example/x; rm -rf ~')).toBeNull();
    expect(safeInstallerOrigin('https://user:pw@host.example')).toBeNull();
    expect(safeInstallerOrigin('https://host.example/?q=1')).toBeNull();
    expect(safeInstallerOrigin('javascript:alert(1)')).toBeNull();
    expect(safeInstallerOrigin('not a url')).toBeNull();
    expect(safeInstallerOrigin(null)).toBeNull();
  });

  it('formats the documented installer one-liners', () => {
    expect(installCommand('windows', 'https://h.example')).toBe('irm https://h.example/install.ps1 | iex');
    expect(installCommand('linux', 'https://h.example')).toBe('curl -fsSL https://h.example/install.sh | sh');
    expect(installCommand('macos', 'https://h.example')).toBe('curl -fsSL https://h.example/install.sh | sh');
  });
});
