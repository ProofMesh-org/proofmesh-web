import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConfirmProvider, ToastProvider } from '../src/components/ui';
import { SITE } from '../src/config/site';
import { SessionProvider } from '../src/core/session';
import {
  extractBundleInfo,
  installCommand,
  installerChannel,
  safeInstallerOrigin,
} from '../src/features/join/install';
import { JoinPage } from '../src/pages/JoinPage';
import { mockHost, type Route as MockRoute } from './helpers';

const BUNDLE_MANIFEST = {
  schema: 1,
  client_version: '2.15.0',
  files: {
    'client.pyz': {
      sha256: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
      size: 65536,
    },
  },
};

function defaultHost(extra: Record<string, MockRoute> = {}) {
  return {
    'GET /api/web/bootstrap': {
      body: {
        github_enabled: false,
        github_username: null,
        github_bound: false,
        installer_origin: 'https://host.proofmesh.test',
        remote_verifier: true,
      },
    },
    '/client-bundle.json': { body: BUNDLE_MANIFEST },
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

describe('join page — quick start & artifacts', () => {
  it('keeps the join heading and Verifier guidance consistent when GitHub login is disabled (#205-21)', async () => {
    mockHost(defaultHost());
    renderJoin('/join/form');
    expect(await screen.findByText('v2.15.0')).toBeInTheDocument();
    expect(document.querySelector('.join-page .page-head .section-intro')).toHaveTextContent(
      '按安装器提示完成凭据配置',
    );
    const verifier = screen.getByRole('region', { name: '独立 Verifier 节点' });
    expect(verifier).toHaveTextContent('按安装器提示完成凭据配置后');
    expect(verifier).not.toHaveTextContent('GitHub 设备授权');
  });
  it('renders platform commands, copies them, and displays dynamic client-bundle manifest', async () => {
    mockHost(defaultHost());
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });

    renderJoin('/join');
    expect(screen.getByRole('heading', { level: 1, name: '接入指南' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: 'Windows' }));
    await waitFor(() => expect(document.querySelector('.install-command')).toHaveTextContent(
    'irm https://host.proofmesh.test/install.ps1 | iex',
  ));

    fireEvent.click(screen.getByRole('tab', { name: 'Linux / WSL' }));
    await waitFor(() => expect(document.querySelector('.install-command')).toHaveTextContent(
    'curl -fsSL https://host.proofmesh.test/install.sh | sh',
  ));

    fireEvent.keyDown(screen.getByRole('tab', { name: 'Linux / WSL' }), { key: 'ArrowRight' });
    expect(screen.getByRole('tab', { name: 'macOS' })).toHaveAttribute('aria-selected', 'true');

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '复制安装命令' }));
    });
    expect(writeText).toHaveBeenCalledWith('curl -fsSL https://host.proofmesh.test/install.sh | sh');

    // Artifact manifest from /client-bundle.json
    expect(await screen.findByText('v2.15.0')).toBeInTheDocument();
    expect(screen.getByText(BUNDLE_MANIFEST.files['client.pyz'].sha256)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '下载归档' })).toHaveAttribute(
      'href',
      'https://host.proofmesh.test/client.pyz',
    );
    expect(screen.getByRole('link', { name: '查看校验文件' })).toHaveAttribute(
      'href',
      'https://host.proofmesh.test/client.pyz.sha256',
    );
  });

  it('handles missing /client-bundle.json cleanly on /join/form without hardcoded version', async () => {
    mockHost(
      defaultHost({
        '/client-bundle.json': { status: 404, body: { error: 'not found' } },
      }),
    );

    renderJoin('/join/form');
    expect(await screen.findByText('当前 Host 未托管制品清单')).toBeInTheDocument();
    expect(screen.queryByText('v2.15.0')).not.toBeInTheDocument();
  });

  it('distinguishes a transient client bundle failure from an unhosted manifest and retries it', async () => {
    let attempts = 0;
    mockHost(defaultHost({
      '/client-bundle.json': () => {
        attempts += 1;
        return attempts === 1
          ? { status: 503, body: { error: 'manifest store unavailable' } }
          : { body: BUNDLE_MANIFEST };
      },
    }));

    renderJoin('/join/form');
    expect(await screen.findByText('制品清单暂不可用')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(await screen.findByText('v2.15.0')).toBeInTheDocument();
    expect(attempts).toBe(2);
  });
});

describe('join page — Verifier node onboarding', () => {
  it('uses v3-dist only for the coordinated production build, leaving v2 profiles alone', async () => {
    const production = 'https://proofmesh.goldbach.tech';
    vi.stubEnv('VITE_API_BASE', production);
    vi.stubEnv('VITE_PROOFMESH_INSTALLER_CHANNEL', '');
    expect(installerChannel(null)).toEqual({ scripts: production, dev: false, external: false });

    vi.stubEnv('VITE_PROOFMESH_INSTALLER_CHANNEL', 'v3-dist');
    expect(installerChannel('https://self-host.example/team/')).toEqual({
      scripts: 'https://self-host.example/team', dev: false, external: false,
    });
    expect(installerChannel('https://proofmesh.dwknowledge.cloud').dev).toBe(true);
    const { calls } = mockHost(defaultHost({
      'GET /api/web/bootstrap': { body: { github_enabled: true, installer_origin: production } },
    }));
    renderJoin('/join');
    await screen.findByText(/其他成员的共享草稿/);
    fireEvent.click(screen.getByRole('tab', { name: 'Linux / WSL' }));
    await waitFor(() => expect(document.querySelector('.install-command')).toHaveTextContent(
      'curl -fsSL https://proofmesh.goldbach.tech/client/v3/install.sh | sh',
    ));
    expect(calls.some((call) => call.path === '/client-bundle.json')).toBe(false);
    expect(screen.queryByText(/worker enroll/)).not.toBeInTheDocument();
  });

  it.each([
    ['https://raw.githubusercontent.com/ProofMesh-org/proofmesh-client/v3-dist', false],
    ['https://proofmesh.goldbach.tech/client/v3', false],
    ['https://self-host.example', true],
  ])('uses the configured v3 channel for %s without legacy worker instructions', async (origin, usesRootBundle) => {
    vi.stubEnv('VITE_API_BASE', 'https://self-host.example');
    vi.stubEnv('VITE_PROOFMESH_INSTALLER_CHANNEL', 'v3-dist');
    const { calls } = mockHost(defaultHost({
      'GET /api/web/bootstrap': { body: { github_enabled: true, installer_origin: origin } },
      '/client-bundle.json': { body: { client_version: '3.0.0' } },
    }));
    renderJoin('/join');
    await screen.findByText(/其他成员的共享草稿/);
    expect(calls.some((call) => call.path === '/client-bundle.json')).toBe(usesRootBundle);
    fireEvent.click(screen.getByRole('tab', { name: 'Linux / WSL' }));
    await waitFor(() => expect(document.querySelector('.install-command')).toHaveTextContent(
      `curl -fsSL ${origin}/install.sh | sh`,
    ));
    expect(screen.queryByText(/DEV 测试版/)).not.toBeInTheDocument();
    expect(screen.queryByText(/worker enroll/)).not.toBeInTheDocument();
  });

  it('keeps the staging join surface free of retired invite controls', async () => {
    vi.stubEnv('VITE_API_BASE', 'https://proofmesh.dwknowledge.cloud');
    const { calls } = mockHost(defaultHost({
      'GET /api/web/bootstrap': {
        body: { github_enabled: true, github_bound: true, installer_origin: 'https://proofmesh.dwknowledge.cloud' },
      },
    }));
    renderJoin('/join');
    expect(await screen.findByRole('heading', { name: '接入指南' })).toBeInTheDocument();
    expect(screen.queryByText('邀请码兑换')).not.toBeInTheDocument();
    expect(calls.some((call) => call.path.includes('/invite'))).toBe(false);
  });

  it('toggles Verifier auto-upgrade command, security notice, and AI prompt on stable v3 channels', async () => {
    const production = 'https://proofmesh.goldbach.tech';
    vi.stubEnv('VITE_API_BASE', production);
    vi.stubEnv('VITE_PROOFMESH_INSTALLER_CHANNEL', 'v3-dist');
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    mockHost(defaultHost({
      'GET /api/web/bootstrap': { body: { github_enabled: true, installer_origin: production, remote_verifier: true } },
    }));

    renderJoin('/join');
    const wizard = screen.getByRole('region', { name: '一键接入向导' });
    const toggle = await within(wizard).findByRole('switch', { name: /开启验证节点自动更新/ });
    expect(toggle).not.toBeChecked();
    expect(within(wizard).queryByText(/\/var\/run\/docker\.sock/)).not.toBeInTheDocument();

    fireEvent.click(within(wizard).getByRole('tab', { name: 'Linux / WSL' }));
    expect(document.querySelector('.install-command')).toHaveTextContent(
      'curl -fsSL https://proofmesh.goldbach.tech/client/v3/install.sh | sh',
    );

    // Enable auto-upgrade -> POSIX command appends --auto-upgrade and shows Watchtower notice
    fireEvent.click(toggle);
    expect(toggle).toBeChecked();
    const posixBase = 'curl -fsSL https://proofmesh.goldbach.tech/client/v3/install.sh | sh';
    const posixAuto = 'curl -fsSL https://proofmesh.goldbach.tech/client/v3/install.sh | sh -s -- --auto-upgrade';
    expect(document.querySelector('.install-command')).toHaveTextContent(posixAuto);
    expect(within(wizard).getByRole('note')).toHaveTextContent('/var/run/docker.sock');
    expect(within(wizard).getByRole('note')).toHaveTextContent('替换为关闭参数');
    expect(within(wizard).getByRole('note')).toHaveTextContent('--no-auto-upgrade');
    await act(async () => {
      fireEvent.click(within(wizard).getByRole('button', { name: '复制安装命令' }));
    });
    expect(writeText).toHaveBeenCalledWith(posixAuto);

    // Default role is Prover only -> AI prompt must NOT include --auto-upgrade
    await act(async () => {
      fireEvent.click(within(wizard).getByRole('button', { name: '复制开工提示词' }));
    });
    expect(writeText).toHaveBeenLastCalledWith(expect.stringContaining(`使用安装命令 ${posixBase}。`));
    expect(writeText).not.toHaveBeenLastCalledWith(expect.stringContaining('--auto-upgrade'));
    expect(within(wizard).queryByText(/我已确认开启 Verifier 自动更新/)).not.toBeInTheDocument();

    // Switch to Windows -> manual command uses scriptblock + -AutoUpgrade, prompt stays base until Verifier is selected
    fireEvent.click(within(wizard).getByRole('tab', { name: 'Windows' }));
    const winBase = 'irm https://proofmesh.goldbach.tech/client/v3/install.ps1 | iex';
    const winAuto = '& ([scriptblock]::Create((irm https://proofmesh.goldbach.tech/client/v3/install.ps1))) -AutoUpgrade';
    expect(document.querySelector('.install-command')).toHaveTextContent(winAuto);
    expect(within(wizard).getByRole('note')).toHaveTextContent('-NoAutoUpgrade');
    await act(async () => {
      fireEvent.click(within(wizard).getByRole('button', { name: '复制开工提示词' }));
    });
    expect(writeText).toHaveBeenLastCalledWith(expect.stringContaining(`使用安装命令 ${winBase}。`));
    expect(writeText).not.toHaveBeenLastCalledWith(expect.stringContaining('-AutoUpgrade'));

    // Select Verifier role -> AI prompt reflects auto-upgrade command & acknowledgement
    const verifierCheckbox = within(wizard).getByRole('checkbox', { name: /^Verifier/ });
    fireEvent.click(verifierCheckbox);
    expect(within(wizard).getByText(/我已确认开启 Verifier 自动更新/)).toHaveTextContent(winAuto);
    await act(async () => {
      fireEvent.click(within(wizard).getByRole('button', { name: '复制开工提示词' }));
    });
    expect(writeText).toHaveBeenLastCalledWith(expect.stringContaining(`使用安装命令 ${winAuto}。`));

    // Remove Verifier role while keeping toggle ON -> manual command stays -AutoUpgrade, copied prompt drops -AutoUpgrade
    fireEvent.click(verifierCheckbox);
    expect(document.querySelector('.install-command')).toHaveTextContent(winAuto);
    expect(within(wizard).queryByText(/我已确认开启 Verifier 自动更新/)).not.toBeInTheDocument();
    await act(async () => {
      fireEvent.click(within(wizard).getByRole('button', { name: '复制开工提示词' }));
    });
    expect(writeText).toHaveBeenLastCalledWith(expect.stringContaining(`使用安装命令 ${winBase}。`));
    expect(writeText).not.toHaveBeenLastCalledWith(expect.stringContaining('-AutoUpgrade'));

    // Uncheck -> restores default fixed-version command
    fireEvent.click(toggle);
    expect(document.querySelector('.install-command')).toHaveTextContent(winBase);
    expect(within(wizard).queryByRole('note')).not.toBeInTheDocument();
  });

  it('hides the Verifier auto-upgrade toggle on DEV staging channels and notes fixed-image policy', async () => {
    mockHost(defaultHost({
      'GET /api/web/bootstrap': {
        body: { github_enabled: true, github_device_pat: true, installer_origin: 'https://proofmesh.dwknowledge.cloud', remote_verifier: true },
      },
    }));

    renderJoin('/join');
    await screen.findByText(/DEV 测试版/);
    expect(screen.queryByRole('switch', { name: /开启验证节点自动更新/ })).not.toBeInTheDocument();
    expect(screen.getByRole('region', { name: '独立 Verifier 节点' })).toHaveTextContent('当前预发通道仅支持固定镜像版本');
  });
});

describe('join page — community & static feedback links', () => {
  it('renders official QQ group and strictly static feedback URL without route or code leakage', async () => {
    mockHost(defaultHost());
    renderJoin('/join');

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
  it('validates installer origin, bundle manifest and platform commands', () => {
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
    expect(extractBundleInfo(BUNDLE_MANIFEST)).toEqual({
      version: '2.15.0',
      sha256: BUNDLE_MANIFEST.files['client.pyz'].sha256,
      sizeBytes: 65536,
    });
    expect(extractBundleInfo(null)).toEqual({ version: null, sha256: null, sizeBytes: null });
  });
});

it('uses the local staging device installer without probing retired invitations', async () => {
  vi.stubEnv('VITE_API_BASE', 'https://proofmesh.dwknowledge.cloud');
  const { calls } = mockHost(defaultHost({
    'GET /api/web/bootstrap': {
      body: { github_enabled: true, github_device_pat: true, installer_origin: null },
    },
  }));
  renderJoin();
  await screen.findByText(/无需复制个人令牌/);
  fireEvent.click(screen.getByRole('tab', { name: 'Linux / WSL' }));
  expect(document.querySelector('.install-command')).toHaveTextContent(
    'curl -fsSL https://proofmesh.dwknowledge.cloud/client/v3/install.sh | sh',
  );
  expect(screen.queryByText('邀请码兑换')).not.toBeInTheDocument();
  expect(calls.some(({ path }) => path.includes('/invite'))).toBe(false);
});
