import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../src/App';
import { SITE } from '../src/config/site';
import { readStoredToken, writeStoredToken } from '../src/core/session';
import { registerUnsavedDraftGuard } from '../src/core/chunkRecovery';
import { installCommand, safeInstallerOrigin } from '../src/core/install';
import { mockHost, sampleSnapshot } from './helpers';

const anonymousHost = (live: unknown = { status: 200, body: sampleSnapshot() }) => ({
  'GET /api/web/bootstrap': { status: 401, body: { error: 'bearer token required' } },
  '/api/runtime': { body: { github_login: true, client_artifacts_hosted: true, version: '3.0.0' } },
  '/auth/github/session': { body: { login: null, bound: false } },
  '/api/cluster/live?public=1&view=online': live as { status: number; body: unknown },
  '/api/cluster/live?public=1&omit=leaderboards': live as { status: number; body: unknown },
});

function renderAt(path: string) {
  window.history.pushState({}, '', path);
  return render(<App />);
}

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  delete window.__PROOFMESH_CONFIG__;
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('landing page', () => {
  it('does not clear the stored identity when a member cancels leaving unsaved work', async () => {
    writeStoredToken('local-example');
    mockHost({
      ...anonymousHost(),
      '/api/health': { body: { ok: true, roles: ['prover'], member_id: 'alice' } },
      '/api/cluster/live?view=online': { body: sampleSnapshot() },
    });
    renderAt('/');
    const button = await screen.findByRole('button', { name: '退出' });
    const unregister = registerUnsavedDraftGuard(() => true);
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
    try {
      fireEvent.click(button);
      expect(confirm).toHaveBeenCalledWith(expect.stringContaining('未保存'));
      expect(readStoredToken()).toBe('local-example');
      expect(screen.getByText('alice')).toBeInTheDocument();
      await act(async () => { fireEvent.click(button); });
      expect(readStoredToken()).toBe('');
    } finally {
      unregister();
    }
  });

  it('asks before requesting GitHub logout with unsaved work and coalesces duplicate confirmations', async () => {
    const { calls } = mockHost({
      'GET /api/web/bootstrap': {
        body: { github_enabled: true, github_username: 'octocat', github_bound: true },
      },
      '/api/health': { body: { ok: true, member_id: 'octo', roles: ['prover'] } },
      '/api/cluster/live?view=online': { body: sampleSnapshot() },
      'POST /auth/github/logout': { status: 503, body: { error: 'temporarily unavailable' } },
    });
    renderAt('/');
    const button = await screen.findByRole('button', { name: '退出' });
    const unregister = registerUnsavedDraftGuard(() => true);
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValue(true);
    try {
      fireEvent.click(button);
      expect(confirm).toHaveBeenCalledWith(expect.stringContaining('租约'));
      expect(calls.some((c) => c.path === '/auth/github/logout')).toBe(false);
      fireEvent.click(button);
      fireEvent.click(button);
      await screen.findByText(/未能确认退出登录/);
      expect(calls.filter((c) => c.path === '/auth/github/logout')).toHaveLength(1);
      expect(confirm).toHaveBeenCalledTimes(2);
      expect(screen.getByRole('link', { name: 'octocat' })).toBeInTheDocument();
    } finally {
      unregister();
    }
  });

  it('reports a failed GitHub logout without navigating away or losing the account', async () => {
    mockHost({
      'GET /api/web/bootstrap': {
        body: { github_enabled: true, github_username: 'octocat', github_bound: true },
      },
      '/api/health': { body: { ok: true, member_id: 'octo', roles: ['prover'] } },
      '/api/cluster/live?view=online': { body: sampleSnapshot() },
      '/api/cluster/live?omit=leaderboards': { body: sampleSnapshot() },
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
    const repo = within(screen.getByRole('banner')).getByRole('link', { name: 'ProofMesh GitHub 仓库' });
    const feedback = screen.getByRole('link', { name: '用户反馈' });
    expect(repo).toHaveAttribute('href', SITE.repository);
    expect(feedback).toHaveAttribute('href', SITE.feedbackUrl);
    for (const link of [repo, feedback]) {
      expect(link).toHaveAttribute('target', '_blank');
      expect(link).toHaveAttribute('rel', 'noreferrer');
    }
    expect(screen.getByText('839963861')).toBeInTheDocument();
    const qr = screen.getByRole('img', { name: 'QQ 群 839963861 二维码' });
    expect(qr).toHaveClass('qr');
    expect(qr.querySelector('svg')).not.toBeNull();
    expect(screen.getByRole('link', { name: '在 QQ 中打开' })).toHaveAttribute('href', 'https://qm.qq.com/q/QOqRXRIByy');

    const login = await screen.findByRole('link', { name: 'GitHub 登录' });
    expect(login).toHaveAttribute('href', '/auth/github/start?next=%2Fauth%2Fgithub%2Faccount%23welcome');
    expect(await screen.findByText('44')).toBeInTheDocument();
    expect(screen.getByText('近 5 分钟活跃')).toBeInTheDocument();
  });

  it('lets a visitor step through a local illustration without submitting anything', async () => {
    mockHost(anonymousHost());
    renderAt('/');
    const example = within(screen.getByRole('region', { name: '协作证明示例' }));
    expect(example.getByRole('button', { name: '拆分' })).toHaveAttribute('aria-pressed', 'true');
    const parallel = example.getByRole('button', { name: '并行证明' });
    fireEvent.click(parallel);
    expect(parallel).toHaveAttribute('aria-pressed', 'true');
    expect(example.getByText(/两个 AI 分头证明/)).toHaveAttribute('aria-live', 'polite');
    fireEvent.click(example.getByRole('button', { name: '合并核验' }));
    expect(parallel).toHaveAttribute('aria-pressed', 'false');
    expect(example.getByText(/Lean 会检查每一步/)).toBeInTheDocument();
    expect(await example.findByRole('link', { name: '看公开研究' })).toHaveAttribute('href', '/projects');
    expect(location.pathname).toBe('/');
  });

  it('links to public progress and omits unsupported setup actions when the Host lacks capabilities', async () => {
    mockHost({
      ...anonymousHost(),
      'GET /api/web/bootstrap': { body: {
        github_enabled: true, github_device_pat: false, capabilities: [], client_artifacts_hosted: true,
      } },
    });
    renderAt('/');
    await screen.findByText(/本站未开启新设备授权/);
    expect(screen.queryByRole('button', { name: '复制安装命令' })).toBeNull();
    expect(screen.queryByRole('link', { name: '看公开研究' })).toBeNull();
    expect(screen.getByRole('link', { name: '看任务进度' })).toHaveAttribute('href', '/monitor?tab=tasks');
    expect(screen.getByRole('link', { name: '了解核验要求' })).toHaveAttribute('href', '/join#verifier');
  });

  it('does not offer a prover command when installation is available but AI tools are disabled', async () => {
    mockHost({
      ...anonymousHost(),
      'GET /api/web/bootstrap': { body: {
        github_enabled: true, github_device_pat: true, installer_origin: 'https://client.example.org',
        capabilities: ['projects'], remote_verifier: true,
      } },
    });
    renderAt('/');
    fireEvent.click(screen.getByRole('tab', { name: 'Windows' }));
    expect(await screen.findByText(/本站未开放 AI 工具/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '复制安装命令' })).toBeNull();
    expect(screen.getByRole('link', { name: '了解参与方式' })).toHaveAttribute('href', '/join#community');
    expect(screen.getByRole('link', { name: '提供核验算力' })).toHaveAttribute(
      'href', '/join?role=verifier&platform=windows#quick-start',
    );
  });

  it('passes the chosen platform and exactly one requested role to the guide', async () => {
    mockHost({
      ...anonymousHost(),
      'GET /api/web/bootstrap': { body: {
        github_enabled: true, github_device_pat: true, installer_origin: 'https://client.example.org',
        remote_verifier: true,
      } },
    });
    renderAt('/');
    const verifier = await screen.findByRole('link', { name: '提供核验算力' });
    fireEvent.click(screen.getByRole('tab', { name: 'macOS' }));
    expect(screen.getByRole('link', { name: '让我的 AI 参与' })).toHaveAttribute(
      'href', '/join?role=prover&platform=macos#quick-start',
    );
    expect(verifier).toHaveAttribute('href', '/join?role=verifier&platform=macos#quick-start');
  });

  it('places a decorative current-line layer behind the landing content', async () => {
    mockHost(anonymousHost());
    renderAt('/');

    const layer = document.querySelector('.home-flow');
    expect(layer).toHaveAttribute('aria-hidden', 'true');
    expect(layer?.querySelector('svg')).toHaveAttribute('focusable', 'false');
    expect(layer?.querySelectorAll('.home-flow-rail')).toHaveLength(5);
    expect(layer?.querySelectorAll('.home-flow-trace')).toHaveLength(5);
    for (const path of layer?.querySelectorAll('.home-flow-trace') ?? []) {
      expect(path).toHaveAttribute('pathLength', '1000');
    }
    expect(document.querySelector('.home-flow')?.parentElement).toHaveClass('home');
    await screen.findByText('44');
  });

  it('builds per-platform install commands from the Host installer origin and copies them', async () => {
    mockHost(anonymousHost());
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    renderAt('/');
    const origin = location.origin;

    fireEvent.click(screen.getByRole('tab', { name: 'Windows' }));
    await waitFor(() => expect(document.querySelector('.install-command')).toHaveTextContent(
      `& ([scriptblock]::Create((irm ${origin}/install.ps1))) prover`,
    ));

    fireEvent.click(screen.getByRole('tab', { name: 'macOS' }));
    await waitFor(() => expect(document.querySelector('.install-command')).toHaveTextContent(
      `curl -fsSL ${origin}/install.sh | sh -s -- prover`,
    ));

    fireEvent.click(screen.getByRole('tab', { name: 'Linux / WSL' }));
    expect(screen.getByRole('tab', { name: 'Linux / WSL' })).toHaveAttribute('aria-selected', 'true');

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '复制安装命令' }));
    });
    expect(writeText).toHaveBeenCalledWith(`curl -fsSL ${origin}/install.sh | sh -s -- prover`);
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

  it('never turns a missing online count into zero members', async () => {
    mockHost(anonymousHost({ status: 200, body: { online: {} } }));
    renderAt('/');
    expect(await screen.findByText('在线人数暂不可用')).toBeInTheDocument();
    expect(screen.queryByText('当前暂无成员在线')).toBeNull();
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
      '/api/cluster/live?view=online': { body: sampleSnapshot() },
      '/api/cluster/live?omit=leaderboards': { body: sampleSnapshot() },
    });
    renderAt('/');
    expect(screen.queryByRole('link', { name: 'GitHub 登录' })).not.toBeInTheDocument();

    expect(await screen.findByRole('link', { name: 'octocat' })).toHaveAttribute('href', '/account');
    expect(screen.getByRole('button', { name: '退出' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'GitHub 登录' })).not.toBeInTheDocument();
    expect(await screen.findByText(/本站未说明是否支持设备授权/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '复制安装命令' })).not.toBeInTheDocument();
    await screen.findByText('44');
    /* The first paint reads the public scope; once the identity resolves the
       snapshot is revalidated in place with the member scope (#66). */
    await waitFor(() =>
      expect(calls.filter((call) => call.path.startsWith('/api/cluster/live')).at(-1)?.path).toBe(
        '/api/cluster/live?view=online',
      ),
    );
  });

  it('signs in with a member token when the Host runs without GitHub login', async () => {
    const { fetchMock } = mockHost({
      'GET /api/web/bootstrap': { status: 404, body: {} },
      '/api/runtime': { body: { github_login: false } },
      '/api/cluster/live?public=1&view=online': { body: sampleSnapshot() },
      '/api/cluster/live?public=1&omit=leaderboards': { body: sampleSnapshot() },
      '/api/cluster/live?view=online': { body: sampleSnapshot() },
      '/api/cluster/live?omit=leaderboards': { body: sampleSnapshot() },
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

  it('shows a connected token identity instead of a GitHub prompt when both auth modes exist', async () => {
    writeStoredToken('pm-mock-admin');
    mockHost({
      'GET /api/web/bootstrap': {
        body: {
          github_enabled: true,
          github_username: null,
          github_bound: false,
          installer_origin: 'https://proofmesh.goldbach.tech',
          admin_credential_configured: true,
        },
      },
      '/api/health': { body: { ok: true, role: 'admin', roles: ['admin', 'planner'], member_id: 'ada' } },
      '/api/cluster/live?view=online': { body: sampleSnapshot() },
      '/api/cluster/live?omit=leaderboards': { body: sampleSnapshot() },
    });
    renderAt('/');
    expect(await screen.findByRole('link', { name: 'ada' })).toHaveAttribute('href', '/account');
    expect(screen.queryByRole('link', { name: 'GitHub 登录' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '退出' }));
    expect(await screen.findByRole('link', { name: 'GitHub 登录' })).toBeInTheDocument();
  });

  it('keeps an injected GitHub session ahead of a leftover token on the first render', async () => {
    writeStoredToken('pm-leftover');
    window.__PROOFMESH_CONFIG__ = {
      bootstrap: {
        github_enabled: true,
        github_username: 'octocat',
        github_bound: true,
        installer_origin: 'https://proofmesh.goldbach.tech',
      },
    };
    const { fetchMock } = mockHost({
      '/api/health': { body: { ok: true, role: 'prover', roles: ['prover'], member_id: 'octo' } },
      '/api/cluster/live?view=online': { body: sampleSnapshot() },
      '/api/cluster/live?omit=leaderboards': { body: sampleSnapshot() },
      '/api/site-notices': { body: { notices: [] } },
    });

    renderAt('/');
    expect(screen.getByRole('link', { name: 'octocat' })).toBeInTheDocument();
    expect(screen.queryByText('令牌已连接')).not.toBeInTheDocument();
    expect(readStoredToken()).toBe('');
    await screen.findByText('44');
    await waitFor(() => expect(fetchMock.mock.calls.some(([input]) => String(input).includes('/api/health'))).toBe(true));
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

describe.each(['/', '/join'])('installer on %s', (path) => {
  it.each([
    ['https://prod-new.example', 'https://prod-new.example/client/v3', false],
    ['https://stage-new.example', 'https://stage-new.example/client/v3', true],
  ])('shows and copies the selected platform command for %s', async (host, scripts, expectDev) => {
    vi.stubEnv('VITE_API_BASE', host);
    vi.stubEnv('VITE_PRODUCTION_ORIGIN', 'https://prod-new.example');
    vi.stubEnv('VITE_PROOFMESH_INSTALLER_CHANNEL', 'v3-dist');
    const { calls } = mockHost({
      ...anonymousHost(),
      'GET /api/web/bootstrap': {
        body: {
          github_enabled: true, github_device_pat: true, installer_origin: host,
          installer_channel: expectDev ? 'dev' : 'stable',
        },
      },
    });
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    renderAt(path);

    const copy = await screen.findByRole('button', { name: '复制安装命令' });
    expect(Boolean(screen.queryByText(/DEV 测试版/))).toBe(expectDev);
    for (const [tab, command] of [
      ['Windows', `& ([scriptblock]::Create((irm ${scripts}/install.ps1))) prover`],
      ['Linux / WSL', `curl -fsSL ${scripts}/install.sh | sh -s -- prover`],
      ['macOS', `curl -fsSL ${scripts}/install.sh | sh -s -- prover`],
    ]) {
      fireEvent.click(screen.getByRole('tab', { name: tab }));
      expect(document.querySelector('.install-command')?.textContent).toBe(command);
      await act(async () => { fireEvent.click(copy); });
      expect(writeText).toHaveBeenLastCalledWith(command);
      if (path === '/join') {
        const prompt = screen.getByText(/请帮我接入 ProofMesh/).textContent;
        expect(prompt).toContain(`使用安装命令 ${command}。`);
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: '复制AI 代装提示词' })); });
        expect(writeText).toHaveBeenLastCalledWith(prompt);
      }
    }
    expect(calls.some((call) => call.path === '/client-bundle.json')).toBe(false);
  });
});

describe('install command helpers', () => {
  it('only accepts HTTPS origins or loopback HTTP origins', () => {
    expect(safeInstallerOrigin('https://proofmesh.goldbach.tech/')).toBe('https://proofmesh.goldbach.tech');
    expect(safeInstallerOrigin('https://host.example/team')).toBe('https://host.example/team');
    expect(safeInstallerOrigin('http://localhost:5173')).toBe('http://localhost:5173');
    expect(safeInstallerOrigin('http://127.0.0.1:5173/team/')).toBe('http://127.0.0.1:5173/team');
    expect(safeInstallerOrigin('http://[::1]:5173')).toBe('http://[::1]:5173');
    expect(safeInstallerOrigin('http://host.example')).toBeNull();
    expect(safeInstallerOrigin('http://localhost.evil.example')).toBeNull();
    expect(safeInstallerOrigin('http://127.0.0.1.evil.com')).toBeNull();
    expect(safeInstallerOrigin('https://host.example/a[1-5]b')).toBeNull();
    expect(safeInstallerOrigin('http://user:pw@localhost:5173')).toBeNull();
    expect(safeInstallerOrigin('http://localhost:5173/?q=1')).toBeNull();
    expect(safeInstallerOrigin('https://host.example/x; rm -rf ~')).toBeNull();
    expect(safeInstallerOrigin('https://user:pw@host.example')).toBeNull();
    expect(safeInstallerOrigin('https://host.example/?q=1')).toBeNull();
    expect(safeInstallerOrigin('javascript:alert(1)')).toBeNull();
    expect(safeInstallerOrigin('not a url')).toBeNull();
    expect(safeInstallerOrigin(null)).toBeNull();
  });

  it('formats the documented installer one-liners and quotes IPv6 loopback URLs for POSIX shells', () => {
    expect(installCommand('windows', 'https://h.example')).toBe('irm https://h.example/install.ps1 | iex');
    expect(installCommand('linux', 'https://h.example')).toBe('curl -fsSL https://h.example/install.sh | sh');
    expect(installCommand('macos', 'https://h.example')).toBe('curl -fsSL https://h.example/install.sh | sh');
    expect(installCommand('linux', 'http://[::1]:5173')).toBe("curl -fsSL 'http://[::1]:5173/install.sh' | sh");
  });
});
