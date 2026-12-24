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
import { buildRedeemRoles, isValidMemberId, parseInviteLocation } from '../src/features/join/invite';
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

  it('uses the staging channel, hides legacy artifacts and supports a verifier-only prompt', async () => {
    const { calls } = mockHost(defaultHost({
      'GET /api/web/bootstrap': {
        body: { github_enabled: true, github_bound: true, installer_origin: 'https://proofmesh.dwknowledge.cloud' },
      },
      '/api/github/join': { body: { open_registration: true } },
    }));
    renderJoin('/join#invite?code=advanced-example&scope=planner');
    await screen.findByRole('link', { name: '在个人中心追加身份' });
    await waitFor(() =>
      expect(sessionStorage.getItem('proofmesh_github_invite')).toBe('advanced-example'),
    );
    expect(screen.getByText(/DEV 测试版/)).toBeInTheDocument();
    expect(screen.getByText(/其他成员的共享草稿/)).toBeInTheDocument();
    expect(calls.some((call) => call.path === '/client-bundle.json')).toBe(false);
    fireEvent.click(screen.getByRole('tab', { name: 'Windows' }));
    await waitFor(() => expect(document.querySelector('.install-command')).toHaveTextContent(
    'irm https://raw.githubusercontent.com/ProofMesh-org/ProofMesh/v3-dev-dist/install.ps1 | iex',
  ));
    fireEvent.click(screen.getByRole('checkbox', { name: /Prover/ }));
    fireEvent.click(screen.getByRole('checkbox', { name: /Verifier/ }));
    expect(screen.getByText(/身份为 verifier，使用 Host 返回的成员 ID/)).toHaveTextContent('仅选 Verifier 无需 MCP');
  });

  it.each([
    ['https://host.proofmesh.test', false],
    ['http://localhost:5173', true],
  ])('keeps ordinary installation available when Verifier is unavailable at %s', async (installer_origin, remote_verifier) => {
    mockHost(defaultHost({
      'GET /api/web/bootstrap': { body: { github_enabled: true, installer_origin, remote_verifier, github_device_pat: true } },
      '/client-bundle.json': { body: { ...BUNDLE_MANIFEST, client_version: '3.0.0' } },
    }));
    renderJoin();
    const wizard = screen.getByRole('region', { name: '一键接入向导' });
    expect(await within(wizard).findByRole('checkbox', { name: /Verifier/ })).toBeDisabled();
    expect(within(wizard).getByRole('checkbox', { name: /Prover/ })).toBeEnabled();
    expect(screen.getByRole('region', { name: '独立 Verifier 节点' })).not.toHaveTextContent('选择 4');
  });

  it.each([['v2/unconfirmed', false], ['v3 ready', true]])('shows safe shared verifier guidance in %s mode', async (_label, isV3) => {
    if (isV3) {
      vi.stubEnv('VITE_API_BASE', 'https://proofmesh.goldbach.tech');
      vi.stubEnv('VITE_PROOFMESH_INSTALLER_CHANNEL', 'v3-dist');
    }
    const manifest = isV3 ? { ...BUNDLE_MANIFEST, client_version: '3.0.0' } : BUNDLE_MANIFEST;
    mockHost(defaultHost({
      'GET /api/web/bootstrap': { body: { github_enabled: true, installer_origin: isV3 ? 'https://raw.githubusercontent.com/ProofMesh-org/proofmesh-client/v3-dist' : 'https://host.proofmesh.test' } },
      '/client-bundle.json': { body: manifest },
    }));
    renderJoin('/join');
    const section = screen.getByRole('region', { name: '独立 Verifier 节点' });
    if (isV3) await within(section).findByText(/选择 4/);
    else await screen.findByText('v2.15.0');
    expect(section).toHaveTextContent('Lean 4.36.0');
    expect(section).toHaveTextContent('PM_VERIFY_LEAN_MEMORY_MB');
    expect(within(section).getAllByText('draft_verifier')).toHaveLength(1);
    for (const phrase of ['GitHub 设备授权', 'draft_verifier', 'Docker Compose v2', 'Mathlib', '8 GiB（8192 MiB）', 'HTTPS', '2.17', 'infra_fault', '不受信任的草稿', '不签署或提交', 'pm-verifier-server']) {
      expect(section).toHaveTextContent(phrase);
    }
    expect(section).not.toHaveTextContent(/worker enroll|token\.txt|PM_VERIFY_WORKER_TOKEN|docker compose up -d|deploy\/verifier|集群监控/);
    if (isV3) {
      expect(section).toHaveTextContent('选择 4');
      expect(section).toHaveTextContent('自动更新（可选）');
      expect(section).toHaveTextContent('--auto-upgrade');
      expect(section).toHaveTextContent('-AutoUpgrade');
      expect(section).toHaveTextContent('--no-auto-upgrade');
      expect(section).toHaveTextContent('participant-v3');
    } else {
      expect(section).toHaveTextContent('v3 安装器和独立草稿服务');
      expect(within(section).getByRole('link', { name: '查看官方独立验证节点说明' })).toHaveAttribute(
        'href', 'https://github.com/ProofMesh-org/proofmesh-client#独立验证节点verifier',
      );
      expect(section).not.toHaveTextContent('选择 4');
    }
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

describe('join page — invite redemption', () => {
  it('parses ?code= query, validates member_id, redeems 201 and connects the token immediately', async () => {
    const mintedToken = 'pm_mock_zoe_001';
    const { calls, fetchMock } = mockHost(
      defaultHost({
        'POST /api/invites/redeem': {
          status: 201,
          body: {
            ok: true,
            token: mintedToken,
            token_id: 'tok_mock001',
            member_id: 'zoe',
            role: 'prover',
            roles: ['prover', 'verifier'],
            notice: 'This token is shown only once.',
          },
        },
        '/api/health': {
          body: { ok: true, role: 'prover', roles: ['prover', 'verifier'], member_id: 'zoe' },
        },
      }),
    );

    renderJoin('/join?code=pmi_mockalpha01');

    await waitFor(() => expect(screen.getByLabelText('邀请码')).toHaveValue('pmi_mockalpha01'));
    const inviteSection = document.getElementById('invite');
    expect(inviteSection).toHaveAttribute('data-highlighted', 'true');

    // Invalid member_id rejected client-side
    fireEvent.change(screen.getByLabelText('成员 ID（member_id）'), { target: { value: 'Bad Name' } });
    fireEvent.click(screen.getByRole('button', { name: '兑换个人令牌' }));
    expect(await screen.findByText(/成员 ID 格式不正确/)).toBeInTheDocument();
    expect(calls.some((call) => call.path === '/api/invites/redeem')).toBe(false);

    // Valid member_id + multi-role (prover + researcher + verifier -> deduplicated ['prover', 'verifier'])
    fireEvent.change(screen.getByLabelText('成员 ID（member_id）'), { target: { value: 'zoe' } });
    fireEvent.click(screen.getByRole('checkbox', { name: /Researcher/ }));
    fireEvent.click(screen.getByRole('checkbox', { name: /Verifier/ }));
    fireEvent.click(screen.getByRole('button', { name: '兑换个人令牌' }));

    expect(await screen.findByText('一次性个人令牌已签发')).toBeInTheDocument();
    expect(screen.getByLabelText('一次性个人令牌')).toHaveTextContent(mintedToken);
    expect(screen.getByLabelText('邀请码')).toHaveValue('');

    const redeemCall = calls.find((call) => call.method === 'POST' && call.path === '/api/invites/redeem');
    expect(redeemCall?.body).toEqual({
      code: 'pmi_mockalpha01',
      member_id: 'zoe',
      roles: ['prover', 'verifier'],
    });

    // Click "立即连接此令牌" -> sets session token and authenticates /api/health
    fireEvent.click(screen.getByRole('button', { name: '立即连接此令牌' }));
    expect(await screen.findByRole('button', { name: '已连接当前会话' })).toBeDisabled();

    await waitFor(() => {
      const healthCall = fetchMock.mock.calls.find(([input]) => String(input).endsWith('/api/health'));
      expect((healthCall?.[1]?.headers as Record<string, string>)?.Authorization).toBe(`Bearer ${mintedToken}`);
    });
  });

  it('parses #invite?code=...&scope=planner and #invite?code=...&scope=prover', async () => {
    mockHost(defaultHost());
    const { unmount } = renderJoin('/join#invite?code=pmi_plan02&scope=planner');

    await waitFor(() => expect(screen.getByLabelText('邀请码')).toHaveValue('pmi_plan02'));
    expect(screen.getByLabelText(/Planner/)).toBeChecked();
    expect(screen.getByText('高级邀请 · 含 Planner')).toBeInTheDocument();
    unmount();

    mockHost(defaultHost());
    renderJoin('/join/form#invite?code=pmi_prov03&scope=prover');
    await waitFor(() => expect(screen.getByLabelText('邀请码')).toHaveValue('pmi_prov03'));
    expect(screen.getByLabelText(/Planner/)).toBeDisabled();
    expect(screen.getByText('普通邀请')).toBeInTheDocument();
  });

  it('does not offer a second identity or retain an invite for a bound GitHub account', async () => {
    const { calls } = mockHost(defaultHost({
      'GET /api/web/bootstrap': {
        body: { github_enabled: true, github_username: 'octocat', github_bound: true },
      },
      '/api/health': { body: { ok: true, role: 'prover', roles: ['prover'], member_id: 'octo' } },
      '/api/github/join': { body: {} },
    }));
    renderJoin('/join#invite?code=pmi_mockalpha01');
    expect(await screen.findByText(/当前 GitHub 账号已绑定成员/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '查看个人中心' })).toHaveAttribute('href', '/account');
    expect(screen.queryByRole('button', { name: '兑换个人令牌' })).not.toBeInTheDocument();
    expect(sessionStorage.getItem('proofmesh_github_invite')).toBeNull();
    expect(calls.some((call) => call.path === '/api/invites/redeem')).toBe(false);
  });

  it('keeps a stored invite and offers retry when join policy fails', async () => {
    let attempts = 0;
    const { calls } = mockHost(defaultHost({
      'GET /api/web/bootstrap': {
        body: { github_enabled: true, github_username: 'octocat', github_bound: true },
      },
      '/api/health': { body: { ok: true, role: 'prover', roles: ['prover'], member_id: 'octo' } },
      '/api/github/join': () => {
        attempts += 1;
        return attempts === 1
          ? { status: 503, body: { error: 'temporarily unavailable' } }
          : { body: { open_registration: true } };
      },
    }));
    renderJoin('/join#invite?code=pmi_retry01&scope=prover');
    expect(await screen.findByText(/读取加入方式失败/)).toBeInTheDocument();
    await waitFor(() => expect(sessionStorage.getItem('proofmesh_github_invite')).toBe('pmi_retry01'));
    expect(screen.queryByRole('button', { name: '兑换个人令牌' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '重试读取加入方式' }));
    expect(await screen.findByRole('link', { name: '在个人中心追加身份' })).toBeInTheDocument();
    expect(sessionStorage.getItem('proofmesh_github_invite')).toBe('pmi_retry01');
    expect(calls.filter((call) => call.path === '/api/github/join')).toHaveLength(2);
  });

  it('treats 404/405 join policy as legacy-unsupported and clears stored invite after retry resolves unsupported', async () => {
    let attempts = 0;
    mockHost(defaultHost({
      'GET /api/web/bootstrap': {
        body: { github_enabled: true, github_username: 'octocat', github_bound: true },
      },
      '/api/health': { body: { ok: true, role: 'prover', roles: ['prover'], member_id: 'octo' } },
      '/api/github/join': () => {
        attempts += 1;
        return attempts === 1
          ? { status: 503, body: { error: 'temporarily unavailable' } }
          : { status: 404, body: { error: 'not found' } };
      },
    }));
    renderJoin('/join#invite?code=pmi_legacy01&scope=prover');
    expect(await screen.findByText(/读取加入方式失败/)).toBeInTheDocument();
    await waitFor(() => expect(sessionStorage.getItem('proofmesh_github_invite')).toBe('pmi_legacy01'));

    fireEvent.click(screen.getByRole('button', { name: '重试读取加入方式' }));
    expect(await screen.findByText(/当前 GitHub 账号已绑定成员/)).toBeInTheDocument();
    await waitFor(() => expect(sessionStorage.getItem('proofmesh_github_invite')).toBeNull());
  });

  it('offers manual entry when session storage is disabled', async () => {
    mockHost(defaultHost({ 'GET /api/web/bootstrap': { body: { github_enabled: true } } }));
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('disabled'); });
    renderJoin('/join?code=pmi_storage_disabled');
    expect(await screen.findByText(/请在个人中心手动填写原邀请码/)).toBeInTheDocument();
    expect(screen.queryByLabelText('邀请码')).not.toBeInTheDocument();
  });

  it('reports server errors cleanly when invite redemption fails', async () => {
    mockHost(
      defaultHost({
        'POST /api/invites/redeem': {
          status: 403,
          body: { error: 'invite is invalid, expired or used up' },
        },
      }),
    );

    renderJoin('/join#invite?code=pmi_expired');
    await waitFor(() => expect(screen.getByLabelText('邀请码')).toHaveValue('pmi_expired'));
    fireEvent.change(screen.getByLabelText('成员 ID（member_id）'), { target: { value: 'alice' } });
    fireEvent.click(screen.getByRole('button', { name: '兑换个人令牌' }));

    expect(await screen.findByText('invite is invalid, expired or used up')).toBeInTheDocument();
  });

  it('validates missing code, empty roles, and handles 409 reserved member_id', async () => {
    mockHost(
      defaultHost({
        'POST /api/invites/redeem': {
          status: 409,
          body: { error: 'member_id bob is reserved' },
        },
      }),
    );

    renderJoin('/join#invite');
    await screen.findByLabelText('邀请码');
    fireEvent.click(screen.getByRole('button', { name: '兑换个人令牌' }));
    expect(await screen.findByText('请输入邀请码')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('邀请码'), { target: { value: 'pmi_test' } });
    fireEvent.change(screen.getByLabelText('成员 ID（member_id）'), { target: { value: 'bob' } });
    // Uncheck default Prover role so no role is checked
    fireEvent.click(screen.getByRole('checkbox', { name: /^Prover/ }));
    fireEvent.click(screen.getByRole('button', { name: '兑换个人令牌' }));
    expect(await screen.findByText('请至少选择一个角色')).toBeInTheDocument();

    // Re-check Prover and submit -> 409
    fireEvent.click(screen.getByRole('checkbox', { name: /^Prover/ }));
    fireEvent.click(screen.getByRole('button', { name: '兑换个人令牌' }));
    expect(await screen.findByText('member_id bob is reserved')).toBeInTheDocument();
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
  it('parses invite search & hash formats accurately', () => {
    expect(parseInviteLocation('', '')).toEqual({ code: '', scope: null, shouldFocus: false });
    expect(parseInviteLocation('', '#invite')).toEqual({ code: '', scope: null, shouldFocus: true });
    expect(parseInviteLocation('?code=pmi_a&scope=planner', '')).toEqual({
      code: 'pmi_a',
      scope: 'planner',
      shouldFocus: true,
    });
    expect(parseInviteLocation('', '#invite?code=pmi_b&scope=prover')).toEqual({
      code: 'pmi_b',
      scope: 'prover',
      shouldFocus: true,
    });
    expect(parseInviteLocation('?code=pmi_s', '#invite?code=pmi_h&scope=unknown')).toEqual({
      code: 'pmi_s',
      scope: null,
      shouldFocus: true,
    });
  });

  it('validates member_id and maps roles properly', () => {
    expect(isValidMemberId('alice')).toBe(true);
    expect(isValidMemberId('bob_1-test.2')).toBe(true);
    expect(isValidMemberId('Bad Name')).toBe(false);
    expect(isValidMemberId('-leading')).toBe(false);
    expect(isValidMemberId('a'.repeat(33))).toBe(false);
    expect(isValidMemberId('')).toBe(false);

    expect(
      buildRedeemRoles({ prover: false, planner: true, verifier: true, researcher: true }, 'planner'),
    ).toEqual(['planner', 'prover', 'verifier']);
    expect(
      buildRedeemRoles({ prover: true, planner: true, verifier: false, researcher: true }, 'prover'),
    ).toEqual(['prover']);
  });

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
  expect(calls.some(({ path }) => path === '/api/github/join')).toBe(false);
});
