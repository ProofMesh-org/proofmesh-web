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
  verifierEnrollCommand,
  verifierEnvTemplate,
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

  it('displays worker enroll, 0600 deploy/verifier/.env, docker compose and warns against legacy install.sh', async () => {
    mockHost(defaultHost());
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });

    renderJoin('/join');

    const verifierSection = await screen.findByRole('region', { name: 'Verifier 节点接入' });
    expect(verifierSection).toHaveTextContent('纯 Verifier 节点无需运行旧版 install.sh 脚本。');

    const expectedEnroll =
      'proofmesh-client worker enroll --host https://host.proofmesh.test --name proofmesh-verifier --role draft_verifier --token-out token.txt';
    expect(await within(verifierSection).findByText(expectedEnroll)).toBeInTheDocument();
    expect(within(verifierSection).getByText('权限 0600')).toBeInTheDocument();
    expect(within(verifierSection).getByRole('link', { name: 'deploy/verifier' })).toHaveAttribute(
      'href', 'https://github.com/ProofMesh-org/ProofMesh/tree/dev/deploy/verifier',
    );
    expect(within(verifierSection).getByText('chmod 600 deploy/verifier/.env')).toBeInTheDocument();
    const envBlock = verifierSection.querySelector('.code-block pre code');
    expect(envBlock?.textContent).toContain('PROOFMESH_TOKEN=');
    expect(envBlock?.textContent).toContain('PROOFMESH_URL=https://host.proofmesh.test');
    expect(envBlock?.textContent).not.toContain('PROOFMESH_WORKER_FLAGS');
    expect(within(verifierSection).getByText('docker compose up -d && docker compose ps')).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(within(verifierSection).getByRole('button', { name: '复制Verifier 注册命令' }));
    });
    expect(writeText).toHaveBeenCalledWith(expectedEnroll);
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
    expect(sessionStorage.getItem('proofmesh_github_invite')).toBe('pmi_retry01');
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
    expect(sessionStorage.getItem('proofmesh_github_invite')).toBe('pmi_legacy01');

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

  it('validates installer origin, bundle manifest and verifier commands', () => {
    expect(safeInstallerOrigin('https://proofmesh.goldbach.tech/')).toBe('https://proofmesh.goldbach.tech');
    expect(safeInstallerOrigin('http://localhost:4173')).toBe('http://localhost:4173');
    expect(safeInstallerOrigin('http://host.example')).toBeNull();
    expect(safeInstallerOrigin('https://host.example/x; rm -rf ~')).toBeNull();
    expect(installCommand('windows', 'https://h.example')).toBe('irm https://h.example/install.ps1 | iex');
    expect(installCommand('linux', 'https://h.example')).toBe('curl -fsSL https://h.example/install.sh | sh');
    expect(verifierEnrollCommand('https://h.example')).toBe(
      'proofmesh-client worker enroll --host https://h.example --name proofmesh-verifier --role draft_verifier --token-out token.txt',
    );
    expect(verifierEnvTemplate('https://h.example')).toContain('PROOFMESH_URL=https://h.example');
    expect(extractBundleInfo(BUNDLE_MANIFEST)).toEqual({
      version: '2.15.0',
      sha256: BUNDLE_MANIFEST.files['client.pyz'].sha256,
      sizeBytes: 65536,
    });
    expect(extractBundleInfo(null)).toEqual({ version: null, sha256: null, sizeBytes: null });
  });
});

describe('join page — Cutover-1E simplified auth (#1033)', () => {
  it('skips /api/github/join and shows GitHub Web + PAT onboarding on Cutover-1E bootstrap', async () => {
    sessionStorage.setItem('proofmesh_github_invite', 'pmi_stale');
    const { calls } = mockHost(defaultHost({
      'GET /api/web/bootstrap': {
        body: {
          github_enabled: true,
          github_username: null,
          github_bound: false,
          open_registration: true,
          capabilities: ['core-read', 'core-write', 'github-web'],
        },
      },
    }));

    renderJoin('/join#invite?code=pmi_stale');

    expect(await screen.findByRole('heading', { level: 2, name: 'GitHub 登录与个人访问令牌（PAT）' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '使用 GitHub 登录' })).toHaveAttribute('href', '/auth/github/start');
    expect(screen.queryByRole('link', { name: '邀请码兑换' })).not.toBeInTheDocument();
    expect(document.body.textContent).not.toContain('GitHub 设备授权');
    expect(document.body.textContent).not.toContain('高级邀请码');
    expect(calls.some((call) => call.path === '/api/github/join')).toBe(false);
    await waitFor(() => expect(sessionStorage.getItem('proofmesh_github_invite')).toBeNull());
  });

  it('links bound GitHub users directly to /account/tokens and honors /api/runtime me_tokens detection', async () => {
    const { calls } = mockHost(defaultHost({
      'GET /api/web/bootstrap': { status: 401, body: { error: 'bearer token required' } },
      '/api/runtime': {
        body: {
          github_login: true,
          public_dashboard: true,
          auth_required: true,
          capabilities: ['core-read', 'github-web'],
          endpoints: { me_tokens: '/api/me/tokens', auth_github_session: '/auth/github/session' },
        },
      },
      '/auth/github/session': { body: { login: 'octocat', bound: true } },
      '/api/health': { body: { ok: true, role: 'prover', roles: ['prover'], member_id: 'octo' } },
    }));

    renderJoin('/join');

    expect(await screen.findByRole('link', { name: '签发个人访问令牌（PAT）' })).toHaveAttribute(
      'href',
      '/account/tokens',
    );
    expect(calls.some((call) => call.path === '/api/github/join')).toBe(false);
  });
});
