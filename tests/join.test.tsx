import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConfirmProvider, ToastProvider } from '../src/components/ui';
import { SITE } from '../src/config/site';
import { SessionProvider } from '../src/core/session';
import {
  installCommand,
  installerChannel,
  safeInstallerOrigin,
} from '../src/core/install';
import { JoinPage } from '../src/pages/JoinPage';
import { mockHost, type Route as MockRoute } from './helpers';

function defaultHost(extra: Record<string, MockRoute> = {}) {
  return {
    'GET /api/web/bootstrap': {
      body: {
        github_enabled: true,
        github_device_pat: true,
        github_username: null,
        github_bound: false,
        installer_origin: 'https://host.proofmesh.test',
        remote_verifier: true,
      },
    },
    ...extra,
  };
}

function renderJoin(initialPath = '/join') {
  return render(
    <MemoryRouter initialEntries={[initialPath]}>
      <SessionProvider>
        <ToastProvider>
          <ConfirmProvider>
            <Routes>
              <Route path="/join" element={<JoinPage />} />
              <Route path="/join/form" element={<JoinPage />} />
              <Route path="/account" element={<div>account-page</div>} />
              <Route path="/monitor" element={<div>monitor-page</div>} />
            </Routes>
          </ConfirmProvider>
        </ToastProvider>
      </SessionProvider>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('join section links', () => {
  async function flushBootstrap() {
    // Wait for installation readiness even when no platform is selected.
    await within(screen.getByRole('region', { name: '独立 Verifier 节点' })).findByText(/选择 Verifier/);
    await act(async () => {});
  }

  it.each(['quick-start', 'verifier', 'community'])('opens #%s after bootstrap', async (id) => {
    mockHost(defaultHost());
    renderJoin('/join#' + id);
    const target = document.getElementById(id)!;
    target.scrollIntoView = vi.fn();
    await waitFor(() => {
      expect(target.scrollIntoView).toHaveBeenCalledTimes(1);
      expect(target).toHaveFocus();
    });
  });

  it.each(['during', 'after'])('restores same-page history %s bootstrap', async (phase) => {
    mockHost(defaultHost());
    renderJoin();
    if (phase === 'after') await flushBootstrap();
    const target = document.getElementById('community')!;
    target.scrollIntoView = vi.fn();
    vi.stubGlobal('scrollY', 120);
    const previous = window.location.href;
    try {
      history.replaceState(null, '', '#community');
      window.dispatchEvent(new HashChangeEvent('hashchange'));
      expect(target).toHaveFocus();
      if (phase === 'during') await flushBootstrap();
      expect(target.scrollIntoView).toHaveBeenCalledTimes(1);
    } finally {
      history.replaceState(null, '', previous);
    }
  });

  it('preserves keyboard focus during bootstrap', async () => {
    mockHost(defaultHost());
    renderJoin('/join#verifier');
    const nav = screen.getByRole('navigation', { name: '接入分区导航' });
    const link = within(nav).getByRole('link', { name: '社群与帮助' });
    link.focus();
    await flushBootstrap();
    expect(link).toHaveFocus();
  });

  it('leaves the visitor in place if they already scrolled during bootstrap', async () => {
    mockHost(defaultHost());
    renderJoin('/join#verifier');
    const target = document.getElementById('verifier')!;
    target.scrollIntoView = vi.fn();
    vi.stubGlobal('scrollY', 120);
    await flushBootstrap();
    expect(target.scrollIntoView).not.toHaveBeenCalled();
    expect(target).not.toHaveFocus();
  });
});

describe('join page — quick start (v3+ installer without legacy client-bundle probe)', () => {
  it('keeps the join heading and Verifier guidance consistent when GitHub login is disabled (#205-21)', async () => {
    mockHost(
      defaultHost({
        'GET /api/web/bootstrap': {
          body: {
            github_enabled: false,
            github_device_pat: false,
            github_username: null,
            github_bound: false,
            installer_origin: 'https://host.proofmesh.test',
            remote_verifier: true,
          },
        },
      }),
    );
    renderJoin('/join/form');
    await waitFor(() =>
      expect(document.querySelector('.join-page .page-head .section-intro')).toHaveTextContent(
        '按安装器提示完成凭据配置',
      ),
    );
    const verifier = screen.getByRole('region', { name: '独立 Verifier 节点' });
    expect(verifier).toHaveTextContent('按安装器提示完成凭据配置后');
    expect(verifier).not.toHaveTextContent('GitHub 设备授权');
  });

  it('renders platform commands, copies them, and never probes retired /client-bundle.json', async () => {
    const { calls } = mockHost(defaultHost());
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });

    renderJoin('/join');
    expect(screen.getByRole('heading', { level: 1, name: '接入指南' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: 'Windows' }));
    await waitFor(() =>
      expect(document.querySelector('.install-command')).toHaveTextContent(
        '& ([scriptblock]::Create((irm https://host.proofmesh.test/install.ps1))) prover',
      ),
    );

    fireEvent.click(screen.getByRole('tab', { name: 'Linux / WSL' }));
    await waitFor(() =>
      expect(document.querySelector('.install-command')).toHaveTextContent(
        'curl -fsSL https://host.proofmesh.test/install.sh | sh -s -- prover',
      ),
    );

    fireEvent.keyDown(screen.getByRole('tab', { name: 'Linux / WSL' }), { key: 'ArrowRight' });
    expect(screen.getByRole('tab', { name: 'macOS' })).toHaveAttribute('aria-selected', 'true');

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '复制安装命令' }));
    });
    expect(writeText).toHaveBeenCalledWith('curl -fsSL https://host.proofmesh.test/install.sh | sh -s -- prover');
    expect(calls.some((call) => call.path === '/client-bundle.json')).toBe(false);
    expect(screen.queryByText('邀请码兑换')).not.toBeInTheDocument();
  });
});

describe('join page — Verifier node onboarding', () => {
  it('uses v3-dist only for the coordinated production build', async () => {
    const production = 'https://prod-fixture.example';
    vi.stubEnv('VITE_PRODUCTION_ORIGIN', production);
    vi.stubEnv('VITE_API_BASE', production);
    vi.stubEnv('VITE_PROOFMESH_INSTALLER_CHANNEL', '');
    expect(installerChannel(null)).toEqual({ scripts: production, dev: false, external: false });

    vi.stubEnv('VITE_PROOFMESH_INSTALLER_CHANNEL', 'v3-dist');
    expect(installerChannel('https://self-host.example/team/')).toEqual({
      scripts: 'https://self-host.example/team',
      dev: false,
      external: false,
    });
    expect(installerChannel('https://unconfigured-stage.example').dev).toBe(false);
    const { calls } = mockHost(
      defaultHost({
        'GET /api/web/bootstrap': { body: { github_enabled: true, github_device_pat: true, installer_origin: production } },
      }),
    );
    renderJoin('/join');
    await screen.findByRole('region', { name: 'AI 代装提示词' });
    fireEvent.click(screen.getByRole('tab', { name: 'Linux / WSL' }));
    await waitFor(() =>
      expect(document.querySelector('.install-command')).toHaveTextContent(
        `curl -fsSL ${production}/client/v3/install.sh | sh -s -- prover`,
      ),
    );
    expect(calls.some((call) => call.path === '/client-bundle.json')).toBe(false);
    expect(screen.queryByText(/worker enroll/)).not.toBeInTheDocument();
  });

  it.each([
    'https://raw.githubusercontent.com/ProofMesh-org/proofmesh-client/v3-dist',
    'https://proofmesh.goldbach.tech/client/v3',
    'https://self-host.example',
  ])('uses the configured v3 channel for %s without probing /client-bundle.json', async (origin) => {
    vi.stubEnv('VITE_API_BASE', 'https://self-host.example');
    vi.stubEnv('VITE_PRODUCTION_ORIGIN', 'https://proofmesh.goldbach.tech');
    vi.stubEnv('VITE_PROOFMESH_INSTALLER_CHANNEL', 'v3-dist');
    const { calls } = mockHost(
      defaultHost({
        'GET /api/web/bootstrap': { body: { github_enabled: true, github_device_pat: true, installer_origin: origin } },
      }),
    );
    renderJoin('/join');
    await screen.findByRole('region', { name: 'AI 代装提示词' });
    expect(calls.some((call) => call.path === '/client-bundle.json')).toBe(false);
    fireEvent.click(screen.getByRole('tab', { name: 'Linux / WSL' }));
    await waitFor(() =>
      expect(document.querySelector('.install-command')).toHaveTextContent(`curl -fsSL ${origin}/install.sh | sh -s -- prover`),
    );
    expect(screen.queryByText(/DEV 测试版/)).not.toBeInTheDocument();
    expect(screen.queryByText(/worker enroll/)).not.toBeInTheDocument();
  });

  it.each([
    ['https://host.proofmesh.test', false],
    ['http://localhost:5173', true],
  ])('keeps ordinary installation available when Verifier is unavailable at %s', async (installer_origin, remote_verifier) => {
    mockHost(
      defaultHost({
        'GET /api/web/bootstrap': { body: { github_enabled: true, installer_origin, remote_verifier, github_device_pat: true } },
      }),
    );
    renderJoin();
    const wizard = screen.getByRole('region', { name: '一键接入向导' });
    expect(await within(wizard).findByRole('checkbox', { name: /Verifier/ })).toBeDisabled();
    expect(within(wizard).getByRole('checkbox', { name: /Prover/ })).toBeEnabled();
    expect(screen.getByRole('region', { name: '独立 Verifier 节点' })).not.toHaveTextContent('选择 Verifier');
  });

  it('shows safe shared verifier guidance sourcing toolchain and memory from SITE config', async () => {
    vi.stubEnv('VITE_API_BASE', 'https://proofmesh.goldbach.tech');
    vi.stubEnv('VITE_PRODUCTION_ORIGIN', 'https://proofmesh.goldbach.tech');
    vi.stubEnv('VITE_PROOFMESH_INSTALLER_CHANNEL', 'v3-dist');
    mockHost(
      defaultHost({
        'GET /api/web/bootstrap': {
          body: {
            github_enabled: true,
            github_device_pat: true,
            installer_origin: 'https://raw.githubusercontent.com/ProofMesh-org/proofmesh-client/v3-dist',
            remote_verifier: true,
          },
        },
      }),
    );
    renderJoin('/join');
    const section = screen.getByRole('region', { name: '独立 Verifier 节点' });
    await within(section).findByText(/选择 Verifier/);
    expect(section).toHaveTextContent(SITE.verifierRequirements.toolchainLabel);
    expect(section).toHaveTextContent(`${SITE.verifierRequirements.minMemoryGiB} GiB`);
    expect(section).toHaveTextContent('PM_VERIFY_LEAN_MEMORY_MB');
    expect(within(section).getAllByText('draft_verifier')).toHaveLength(1);
    for (const phrase of [
      'GitHub 设备授权',
      'draft_verifier',
      'Docker Compose v2',
      'HTTPS',
      '2.17',
      'infra_fault',
      '不受信任的草稿',
      '不签署或提交',
      'pm-verifier-server',
      '选择 Verifier',
      '更新方式与技术说明',
      '--auto-upgrade',
      '-AutoUpgrade',
      '--no-auto-upgrade',
      '独立验证节点文档',
    ]) {
      expect(section).toHaveTextContent(phrase);
    }
    expect(section).not.toHaveTextContent(
      /worker enroll|token\.txt|PM_VERIFY_WORKER_TOKEN|docker compose up -d|deploy\/verifier|集群监控/,
    );
  });

  it('defaults Verifier auto-upgrade OFF and toggles command, security notice, and AI prompt on stable v3 channels', async () => {
    const production = 'https://prod-fixture.example';
    vi.stubEnv('VITE_PRODUCTION_ORIGIN', production);
    vi.stubEnv('VITE_API_BASE', production);
    vi.stubEnv('VITE_PROOFMESH_INSTALLER_CHANNEL', 'v3-dist');
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    mockHost(
      defaultHost({
        'GET /api/web/bootstrap': {
          body: { github_enabled: true, github_device_pat: true, installer_origin: production, remote_verifier: true },
        },
      }),
    );

    renderJoin('/join');
    const wizard = screen.getByRole('region', { name: '一键接入向导' });
    await within(wizard).findByRole('region', { name: 'AI 代装提示词' });

    // Prover-only default stays free of Watchtower/auto-upgrade clutter and --auto-upgrade flags.
    expect(within(wizard).queryByRole('switch', { name: /开启验证节点自动更新/ })).not.toBeInTheDocument();
    expect(wizard).not.toHaveTextContent('/var/run/docker.sock');
    expect(wizard).not.toHaveTextContent('Watchtower');
    fireEvent.click(within(wizard).getByRole('tab', { name: 'Linux / WSL' }));
    const roles = within(wizard).getAllByRole('checkbox');
    expect(roles.map((input) => input.getAttribute('value'))).toEqual(['prover', 'planner', 'verifier']);
    fireEvent.click(roles[0]);
    expect(within(wizard).queryByRole('button', { name: '复制安装命令' })).toBeNull();
    fireEvent.click(roles[0]);
    const posixBase = `curl -fsSL ${production}/client/v3/install.sh | sh -s -- prover`;
    const posixAuto = `curl -fsSL ${production}/client/v3/install.sh | sh -s -- prover verifier --auto-upgrade`;
    const posixNoAuto = `curl -fsSL ${production}/client/v3/install.sh | sh -s -- prover verifier --no-auto-upgrade`;
    expect(document.querySelector('.install-command')).toHaveTextContent(posixBase);
    await act(async () => {
      fireEvent.click(within(wizard).getByRole('button', { name: '复制AI 代装提示词' }));
    });
    expect(writeText).toHaveBeenLastCalledWith(expect.stringContaining(`使用安装命令 ${posixBase}。`));
    expect(writeText).not.toHaveBeenLastCalledWith(expect.stringContaining('--auto-upgrade'));

    // Selecting Verifier never opts the participant into Docker management.
    const verifierCheckbox = within(wizard).getByRole('checkbox', { name: /^Verifier/ });
    fireEvent.click(verifierCheckbox);
    const toggle = within(wizard).getByRole('switch', { name: /开启验证节点自动更新/ });
    expect(toggle).not.toBeChecked();
    expect(wizard).toHaveTextContent('/var/run/docker.sock');
    expect(wizard).toHaveTextContent('主机 root');
    expect(document.querySelector('.install-command')?.textContent).toBe(posixNoAuto);
    fireEvent.click(toggle);
    expect(toggle).toBeChecked();
    expect(document.querySelector('.install-command')).toHaveTextContent(posixAuto);
    await act(async () => {
      fireEvent.click(within(wizard).getByRole('button', { name: '复制安装命令' }));
    });
    expect(writeText).toHaveBeenCalledWith(posixAuto);

    // Switching the target platform requires a new decision.
    fireEvent.click(within(wizard).getByRole('tab', { name: 'Windows' }));
    const winAuto = `& ([scriptblock]::Create((irm ${production}/client/v3/install.ps1))) -AutoUpgrade prover verifier`;
    const winNoAuto = `& ([scriptblock]::Create((irm ${production}/client/v3/install.ps1))) -NoAutoUpgrade prover verifier`;
    expect(toggle).not.toBeChecked();
    expect(document.querySelector('.install-command')?.textContent).toBe(winNoAuto);
    fireEvent.click(toggle);
    expect(document.querySelector('.install-command')?.textContent).toBe(winAuto);
    expect(within(wizard).getByText(/执行前请再次向我确认该权限/)).toHaveTextContent(winAuto);
    await act(async () => {
      fireEvent.click(within(wizard).getByRole('button', { name: '复制AI 代装提示词' }));
    });
    expect(writeText).toHaveBeenLastCalledWith(expect.stringContaining(`使用安装命令 ${winAuto}。`));

    // Toggling OFF with Verifier selected explicitly switches to -NoAutoUpgrade / --no-auto-upgrade.
    fireEvent.click(toggle);
    expect(toggle).not.toBeChecked();
    expect(document.querySelector('.install-command')).toHaveTextContent(winNoAuto);
    expect(within(wizard).getByText(/仅使用固定镜像/)).toHaveTextContent(winNoAuto);

    fireEvent.click(within(wizard).getByRole('tab', { name: 'Linux / WSL' }));
    expect(document.querySelector('.install-command')).toHaveTextContent(posixNoAuto);
  });

  it('guides beginners through opening terminals per OS, step order, confirmation links, and doc links (#291)', async () => {
    mockHost(defaultHost());
    renderJoin('/join');
    const wizard = screen.getByRole('region', { name: '一键接入向导' });
    await within(wizard).findByRole('region', { name: 'AI 代装提示词' });

    fireEvent.click(within(wizard).getByRole('tab', { name: 'Windows' }));
    expect(wizard).toHaveTextContent('Win + R');
    expect(wizard).toHaveTextContent('powershell');

    fireEvent.click(within(wizard).getByRole('tab', { name: 'Linux / WSL' }));
    expect(wizard).toHaveTextContent('桌面「终端」');
    expect(wizard).toHaveTextContent('WSL');
    expect(wizard).toHaveTextContent('发行版');

    fireEvent.click(within(wizard).getByRole('tab', { name: 'macOS' }));
    expect(wizard).toHaveTextContent('Spotlight');
    expect(wizard).toHaveTextContent('终端');

    // Step order: open terminal -> copy/paste/run -> GitHub device auth -> confirm online.
    expect(wizard).toHaveTextContent('打开输入命令的窗口');
    expect(wizard).toHaveTextContent('复制、粘贴并运行');
    expect(wizard).toHaveTextContent('GitHub 设备授权');
    expect(wizard).toHaveTextContent('确认接入成功');
    expect(within(wizard).getByRole('link', { name: '个人中心' })).toHaveAttribute('href', '/account');
    expect(within(wizard).getByRole('link', { name: '集群监控' })).toHaveAttribute('href', '/monitor');
    expect(within(wizard).getByRole('link', { name: /成员接入文档/ })).toHaveAttribute(
      'href',
      expect.stringContaining('docs/MEMBER_ONBOARDING.md'),
    );
    expect(wizard).not.toHaveTextContent('SHA-256');
    expect(wizard).not.toHaveTextContent('Watchtower');
  });

  it('hides the Verifier auto-upgrade toggle on DEV staging channels and notes fixed-image policy', async () => {
    mockHost(
      defaultHost({
        'GET /api/web/bootstrap': {
          body: {
            github_enabled: true,
            github_device_pat: true,
            installer_origin: 'https://stage-new.example',
            installer_channel: 'dev',
            remote_verifier: true,
          },
        },
      }),
    );

    renderJoin('/join');
    await screen.findByText(/DEV 测试版/);
    expect(screen.queryByRole('switch', { name: /开启验证节点自动更新/ })).not.toBeInTheDocument();
    expect(screen.getByRole('region', { name: '独立 Verifier 节点' })).toHaveTextContent('当前预发通道仅支持固定镜像版本');
  });
});

describe('join page — community & static feedback links', () => {
  it('renders official QQ group and strictly static feedback URL without route or code leakage', async () => {
    mockHost(defaultHost());
    renderJoin('/join?code=pmi_secret_should_not_leak#invite');

    expect(await screen.findByText('839963861')).toBeInTheDocument();
    const qr = screen.getByRole('img', { name: 'QQ 群 839963861 二维码' });
    expect(qr).toHaveClass('qr');
    expect(qr.querySelector('svg')).not.toBeNull();
    expect(screen.getByRole('link', { name: '在 QQ 中打开' })).toHaveAttribute('href', SITE.community.qqJoinUrl);

    const feedback = screen.getByRole('link', { name: /问题反馈与功能建议/ });
    expect(feedback).toHaveAttribute('href', `${SITE.repository}/issues`);
    expect(feedback.getAttribute('href')).not.toContain('pmi_secret');
  });
});

describe('join pure helpers', () => {
  it('takes the announced installer channel and origin ahead of legacy deployment configuration', () => {
    vi.stubEnv('VITE_API_BASE', 'https://stage-fixture.example');
    vi.stubEnv('VITE_STAGING_ORIGIN', 'https://stage-fixture.example');

    expect(installerChannel('https://stage-new.example', true, 'dev')).toEqual({
      scripts: 'https://stage-new.example/client/v3', dev: true, external: true,
    });
    expect(installerChannel('https://stage-new.example', false, 'dev')).toEqual({
      scripts: 'https://raw.githubusercontent.com/ProofMesh-org/ProofMesh/v3-dev-dist',
      dev: true, external: true,
    });
    expect(installerChannel('https://stage-fixture.example', true, 'stable')).toEqual({
      scripts: 'https://stage-fixture.example/client/v3', dev: false, external: true,
    });
    // Omitted or null channel is the sole compatibility window for older Hosts.
    expect(installerChannel(null, true)).toEqual({
      scripts: 'https://stage-fixture.example/client/v3', dev: true, external: true,
    });
    expect(installerChannel(null, true, null).dev).toBe(true);
    vi.stubEnv('VITE_STAGING_ORIGIN', '');
    expect(installerChannel(null, true).dev).toBe(false);
  });

  it('selects the explicit production origin without routing other Hosts to it', () => {
    vi.stubEnv('VITE_PRODUCTION_ORIGIN', 'https://production-fixture.example');
    vi.stubEnv('VITE_PROOFMESH_INSTALLER_CHANNEL', 'v3-dist');
    vi.stubEnv('VITE_API_BASE', 'https://production-fixture.example');
    expect(installerChannel(null, true, 'stable')).toEqual({ scripts: 'https://production-fixture.example/client/v3', dev: false, external: true });
    expect(installerChannel(null, false)).toEqual({ scripts: 'https://production-fixture.example/client/v3', dev: false, external: true });
    expect(installerChannel(null, false, 'dev').dev).toBe(true);
    vi.stubEnv('VITE_API_BASE', 'https://self-host.example');
    expect(installerChannel(null, false)).toEqual({ scripts: 'https://self-host.example', dev: false, external: false });
    expect(installerChannel(null, false, 'stable')).toEqual({ scripts: 'https://self-host.example/client/v3', dev: false, external: true });
    vi.stubEnv('VITE_PRODUCTION_ORIGIN', '');
    expect(installerChannel('https://new-explicit-production.example', true, 'stable')).toEqual({ scripts: 'https://new-explicit-production.example/client/v3', dev: false, external: true });
    vi.stubEnv('VITE_API_BASE', 'https://proofmesh.goldbach.tech');
    expect(installerChannel(null, false)).toEqual({ scripts: 'https://proofmesh.goldbach.tech', dev: false, external: false });
    vi.stubEnv('VITE_API_BASE', 'http://insecure.example');
    expect(installerChannel(null, false, 'stable').scripts).toBe('');
    vi.stubEnv('VITE_FALLBACK_INSTALLER_ORIGIN', 'https://self-host.example');
    expect(installerChannel(null, false).scripts).toBe('https://self-host.example');
    expect(installerChannel(null, false, 'stable').scripts).toBe('');
  });

  it('does not fall back to the production host for invalid DEV installer origins', () => {
    vi.stubEnv('VITE_API_BASE', 'javascript:alert(1)');
    expect(installerChannel('http://insecure.example', true, 'dev')).toEqual({
      scripts: '', dev: true, external: true,
    });
  });

  it('validates installer origin and platform commands', () => {
    expect(safeInstallerOrigin('https://proofmesh.goldbach.tech/')).toBe('https://proofmesh.goldbach.tech');
    expect(safeInstallerOrigin('http://localhost:4173')).toBe('http://localhost:4173');
    expect(safeInstallerOrigin('http://host.example')).toBeNull();
    expect(safeInstallerOrigin('https://host.example/x; rm -rf ~')).toBeNull();
    expect(installCommand('windows', 'https://h.example')).toBe('irm https://h.example/install.ps1 | iex');
    expect(installCommand('linux', 'https://h.example')).toBe('curl -fsSL https://h.example/install.sh | sh');
    expect(installCommand('windows', 'https://h.example', { autoUpgrade: 'enable' })).toBe(
      '& ([scriptblock]::Create((irm https://h.example/install.ps1))) -AutoUpgrade',
    );
    expect(installCommand('linux', 'https://h.example', { autoUpgrade: 'enable' })).toBe(
      'curl -fsSL https://h.example/install.sh | sh -s -- --auto-upgrade',
    );
    expect(installCommand('macos', 'http://[::1]:8788', { autoUpgrade: 'enable' })).toBe(
      "curl -fsSL 'http://[::1]:8788/install.sh' | sh -s -- --auto-upgrade",
    );
    expect(installCommand('windows', 'https://h.example', { autoUpgrade: 'disable' })).toBe(
      '& ([scriptblock]::Create((irm https://h.example/install.ps1))) -NoAutoUpgrade',
    );
    expect(installCommand('linux', 'https://h.example', { autoUpgrade: 'disable' })).toBe(
      'curl -fsSL https://h.example/install.sh | sh -s -- --no-auto-upgrade',
    );
  });
});

it('uses the local staging device installer without probing retired invitations', async () => {
  vi.stubEnv('VITE_API_BASE', 'https://stage-fixture.example');
  vi.stubEnv('VITE_STAGING_ORIGIN', 'https://stage-fixture.example');
  const { calls } = mockHost(
    defaultHost({
      'GET /api/web/bootstrap': {
        body: { github_enabled: true, github_device_pat: true, installer_origin: null },
      },
    }),
  );
  renderJoin();
  await screen.findByText(/无需复制个人令牌/);
  fireEvent.click(screen.getByRole('tab', { name: 'Linux / WSL' }));
  expect(document.querySelector('.install-command')).toHaveTextContent(
    'curl -fsSL https://stage-fixture.example/client/v3/install.sh | sh -s -- prover',
  );
  expect(screen.queryByText('邀请码兑换')).not.toBeInTheDocument();
  expect(calls.some(({ path }) => path === '/api/github/join')).toBe(false);
});
