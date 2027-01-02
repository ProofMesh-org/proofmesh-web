import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SessionProvider } from '../src/core/session';
import { installCommand, joinPath, type Platform } from '../src/core/install';
import { JoinPage } from '../src/pages/JoinPage';
import { mockHost, type Route } from './helpers';

const origin = 'https://team.example';
const base = { github_enabled: true, github_device_pat: true, installer_origin: origin, remote_verifier: true };
const writeText = vi.fn(async (_text: string) => undefined);
const command = () => document.querySelector('.install-command')?.textContent;
const prompt = () => screen.getByText(/请帮我接入 ProofMesh/).textContent;
const byRole = (name: RegExp) => screen.getByRole('checkbox', { name });
const copy = async (name: string) => {
  await act(async () => { fireEvent.click(screen.getByRole('button', { name })); });
  return writeText.mock.calls.at(-1)?.[0];
};

function join(path: string, bootstrap: Route = { body: base }, runtime?: Route) {
  const mock = mockHost({
    '/api/web/bootstrap': bootstrap,
    ...(runtime && { '/api/runtime': runtime }),
  });
  render(<MemoryRouter initialEntries={[path]}><SessionProvider><JoinPage /></SessionProvider></MemoryRouter>);
  return mock.calls;
}

beforeEach(() => {
  writeText.mockClear();
  localStorage.clear();
  sessionStorage.clear();
  vi.stubGlobal('navigator', { userAgent: navigator.userAgent, clipboard: { writeText } });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('installation consent and role persistence', () => {
  it.each([
    ['windows', '& ([scriptblock]::Create((irm https://team.example/install.ps1))) -NoAutoUpgrade prover planner verifier'],
    ['linux', 'curl -fsSL https://team.example/install.sh | sh -s -- prover planner verifier --no-auto-upgrade'],
    ['macos', 'curl -fsSL https://team.example/install.sh | sh -s -- prover planner verifier --no-auto-upgrade'],
  ] as const)('keeps preview, actual clipboard and assistant instructions identical on %s', async (platform, expected) => {
    join(joinPath(['verifier', 'prover', 'planner'], platform));
    await screen.findByRole('switch');
    expect(command()).toBe(expected);
    expect(prompt()).toContain(`使用安装命令 ${expected}。`);
    expect(prompt()).not.toMatch(/我已确认|默认开启|我已选择/);
    expect(await copy('复制安装命令')).toBe(expected);
    expect(await copy('复制AI 代装提示词')).toBe(prompt());
    expect(screen.getByRole('link', { name: '研究项目' })).toHaveAttribute('href', '/projects');
    expect(screen.getByRole('link', { name: '证明工作台' })).toHaveAttribute('href', '/workbench');
    expect(screen.getByRole('region', { name: '本机接入检查' })).toHaveTextContent('待本机确认');
  });

  it('does not grant Docker permissions through links and resets the switch on withdrawal', async () => {
    join('/join/form?role=verifier&platform=linux&autoUpgrade=enable&code=pmi_private');
    const toggle = await screen.findByRole('switch');
    expect(toggle).not.toBeChecked();
    expect(command()).toBe('curl -fsSL https://team.example/install.sh | sh -s -- verifier --no-auto-upgrade');
    expect(prompt()).toContain('先征得我同意再启动容器');
    expect(prompt()).not.toMatch(/pmi_private|配置 MCP|领取证明|已确认/);
    const status = screen.getByRole('region', { name: '本机接入检查' });
    expect(status).toHaveTextContent('ready');
    expect(status).toHaveTextContent('节点未就绪');
    expect(status).toHaveTextContent('logs -f');
    expect(within(status).queryByRole('link')).not.toBeInTheDocument();
    fireEvent.click(toggle);
    expect(command()).toMatch(/ verifier --auto-upgrade$/);
    expect(await copy('复制AI 代装提示词')).toContain('请再次向我确认该权限');
    expect(await copy('复制安装命令')).toMatch(/ verifier --auto-upgrade$/);
    fireEvent.click(toggle);
    expect(screen.getByRole('button', { name: '复制安装命令' })).toHaveAttribute('data-state', 'idle');
    fireEvent.click(toggle);
    fireEvent.click(byRole(/^Verifier/));
    expect(command()).toBeUndefined();
    expect(screen.queryByRole('button', { name: '复制AI 代装提示词' })).not.toBeInTheDocument();
    expect(screen.getByText(/请至少选择一个用途/)).toBeVisible();
    fireEvent.click(byRole(/^Verifier/));
    expect(screen.getByRole('switch')).not.toBeChecked();
    expect(command()).toMatch(/ verifier --no-auto-upgrade$/);
  });

  it('never enables auto-update on DEV, even on a multi-role deep link', async () => {
    join('/join?role=verifier&role=prover&platform=windows&autoUpgrade=1', { body: { ...base, installer_channel: 'dev' } });
    await screen.findByText(/DEV 测试版/);
    expect(screen.queryByRole('switch')).toBeNull();
    expect(command()).toBe('& ([scriptblock]::Create((irm https://team.example/client/v3/install.ps1))) -NoAutoUpgrade prover verifier');
    expect(prompt()).not.toContain('-AutoUpgrade');
    expect(prompt()).toContain('仅使用固定镜像');
  });

  it('only forwards public enumerated choices to the computer and never assumes a phone is Linux', async () => {
    Object.defineProperty(navigator, 'userAgent', { configurable: true, value: 'Android Mobile' });
    join('/join?role=researcher&role=bad%3Bsh&code=pmi_secret&platform=android#invite');
    await screen.findByText(/请选择运行助手或节点的电脑系统/);
    expect(command()).toBeUndefined();
    expect(await copy('复制电脑接入链接')).toBe(`${location.origin}/join?role=prover#quick-start`);
    fireEvent.click(screen.getByRole('tab', { name: 'macOS' }));
    fireEvent.click(byRole(/^Verifier/));
    fireEvent.click(screen.getByRole('switch'));
    expect(await copy('复制电脑接入链接')).toBe(`${location.origin}/join?role=prover&role=verifier&platform=macos#quick-start`);
    expect(prompt()).not.toMatch(/pmi_secret|bad;sh/);
  });

  it('waits for an explicit choice on unknown systems and rejects invalid role parameters', async () => {
    Object.defineProperty(navigator, 'userAgent', { configurable: true, value: 'Unknown browser' });
    join('/join?role=invalid%3Buname&platform=unknown');
    await screen.findByText(/请至少选择一个用途/);
    expect(command()).toBeUndefined();
    expect(screen.queryByRole('button', { name: '复制电脑接入链接' })).toBeNull();
    fireEvent.click(byRole(/^Verifier/));
    expect(screen.queryByRole('switch')).toBeNull();
    expect(screen.getByText(/请选择运行助手或节点/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: 'Windows' }));
    expect(screen.getByRole('switch')).not.toBeChecked();
    expect(command()).toMatch(/ -NoAutoUpgrade verifier$/);
  });

  it('maps legacy researcher links to Prover and checks the assistant without writes', async () => {
    const calls = join('/join?role=researcher&platform=linux');
    await screen.findByRole('button', { name: '复制只读检查说明' });
    const check = await copy('复制只读检查说明');
    expect(check).toContain('initialize');
    expect(check).toContain('tools/list');
    expect(check).toContain('不领取');
    expect(screen.getByRole('link', { name: '研究项目' })).toHaveAttribute('href', '/projects');
    expect(screen.getByRole('link', { name: '证明工作台' })).toHaveAttribute('href', '/workbench');
    expect(command()).toMatch(/ -- prover$/);
    expect(screen.getByText(/工具列表为空/)).toBeInTheDocument();
    expect(screen.getByText(/设备码过期/)).toBeInTheDocument();
    expect(calls).toEqual([{ method: 'GET', path: '/api/web/bootstrap' }]);
  });

  it('does not permit an empty role set or verifier flags on ordinary role installs', () => {
    for (const platform of ['linux', 'macos', 'windows'] as Platform[]) {
      expect(installCommand(platform, origin, { roles: [] })).toBe('');
      expect(installCommand(platform, origin, { roles: ['planner'], autoUpgrade: 'enable' })).not.toMatch(/upgrade/i);
    }
  });
});

describe('deployment availability', () => {
  it.each([
    [{ ...base, installer_origin: 'http://insecure.example' }, /安装地址无效/],
    [{ ...base, github_device_pat: false }, /未开启新设备授权/],
    [{ ...base, github_device_pat: undefined }, /未说明是否支持设备授权/],
    [{ ...base, installer_origin: null }, /没有发布安装包/],
  ] as const)('does not offer a command without a verified installer and authorization flow: %j', async (body, message) => {
    join('/join', { body }, { body: { client_artifacts_hosted: false } });
    expect(await screen.findByText(message)).toBeVisible();
    expect(command()).toBeUndefined();
    expect(screen.queryByRole('button', { name: '复制AI 代装提示词' })).toBeNull();
    expect(screen.getByRole('button', { name: '重新检查站点' })).toBeEnabled();
  });

  it('keeps user intent when runtime fails and then confirms local hosting', async () => {
    vi.stubEnv('VITE_API_BASE', origin);
    let online = false;
    const calls = join('/join?role=planner&platform=windows', { body: { ...base, installer_origin: null } },
      () => online ? { body: { client_artifacts_hosted: true } } : { status: 404 });
    expect(await screen.findByText(/暂时无法确认本站/)).toBeVisible();
    expect(command()).toBeUndefined();
    online = true;
    fireEvent.click(screen.getByRole('button', { name: '重新检查站点' }));
    await waitFor(() => expect(command()).toBe('& ([scriptblock]::Create((irm https://team.example/install.ps1))) planner'));
    expect(byRole(/^Planner/)).toBeChecked();
    expect(calls.filter(({ path }) => path === '/api/runtime')).toHaveLength(2);
  });

  it('accepts an announced external source when local hosting is disabled', async () => {
    vi.stubEnv('VITE_API_BASE', 'https://self-host.example');
    join('/join?platform=linux', { body: { ...base, installer_origin: null } },
      { body: { client_artifacts_hosted: false, installer_origin: origin } });
    await screen.findByRole('button', { name: '复制安装命令' });
    expect(command()).toBe('curl -fsSL https://team.example/install.sh | sh -s -- prover');
  });

  it('does not override an explicit local unavailability signal with an inferred local address', async () => {
    vi.stubEnv('VITE_API_BASE', origin);
    const calls = join('/join', { body: { ...base, client_artifacts_hosted: false } });
    expect(await screen.findByText(/没有发布安装包/)).toBeVisible();
    expect(command()).toBeUndefined();
    expect(calls.map(({ path }) => path)).toEqual(['/api/web/bootstrap']);
  });

  it('never silently switches roles when the requested Verifier is unavailable', async () => {
    join('/join?role=verifier', { body: { ...base, remote_verifier: false } });
    await screen.findByRole('button', { name: '重新检查站点' });
    expect(byRole(/^Verifier/)).toBeChecked();
    expect(byRole(/^Prover/)).not.toBeChecked();
    expect(command()).toBeUndefined();
    fireEvent.click(byRole(/^Verifier/));
    fireEvent.click(byRole(/^Prover/));
    expect(command()).toMatch(/ prover$/);
  });
});
