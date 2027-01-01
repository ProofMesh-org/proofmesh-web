/* Shared installer command builders for onboarding and account setup.
 *
 * Every Host path comes strictly from `@/api/endpoints` (`paths.*`), and every
 * origin embedded in a copyable shell command is validated by `safeInstallerOrigin`.
 */

import { SITE } from '@/config/site';
import { apiBase } from '@/api/config';
import { paths } from '@/api/endpoints';
import type { BootstrapResponse, HostRuntime, InstallerChannel } from '@/api/types';
import { safeInstallerOrigin } from '@/core/base';
export { safeInstallerOrigin } from '@/core/base';

export type Platform = 'windows' | 'linux' | 'macos';
export const INSTALL_ROLES = ['prover', 'planner', 'verifier'] as const;
export type InstallRole = typeof INSTALL_ROLES[number];

/** Rebuild handoff links from public choices only. In particular, never forward
 * invite/device codes, an arbitrary return URL or permission choices. */
export function joinPath(role: InstallRole | readonly InstallRole[], platform?: Platform): string {
  const query = new URLSearchParams();
  const roles = typeof role === 'string' ? [role] : role;
  for (const id of INSTALL_ROLES) if (roles.includes(id)) query.append('role', id);
  if (platform && PLATFORMS.some(({ id }) => platform === id)) query.set('platform', platform);
  return `/join${query.size ? `?${query}` : ''}#quick-start`;
}

export function joinChoices(search: string) {
  const query = new URLSearchParams(search);
  const requested = query.has('role') ? query.getAll('role').map((role) => role === 'researcher' ? 'prover' : role) : ['prover'];
  const roles = INSTALL_ROLES.filter((id) => requested.includes(id));
  const platform = PLATFORMS.find(({ id }) => id === query.get('platform'))?.id;
  return { roles, platform };
}

export const PLATFORMS: Array<{ id: Platform; label: string; hint: string; openTerminal: string }> = [
  {
    id: 'windows',
    label: 'Windows',
    hint: '按 Win + R，输入 powershell 后回车打开 PowerShell。',
    openTerminal: '按 Win + R，输入 powershell 后回车，打开 Windows PowerShell 窗口。',
  },
  {
    id: 'linux',
    label: 'Linux / WSL',
    hint: '打开桌面「终端」；若使用 WSL，请打开对应的 Linux 发行版。',
    openTerminal: '打开桌面「终端」；使用 WSL 的用户请打开对应的 Linux 发行版窗口。',
  },
  {
    id: 'macos',
    label: 'macOS',
    hint: '用 Spotlight（Command + Space）搜索「终端」并打开。',
    openTerminal: '打开 Spotlight（Command + Space），搜索「终端」并回车打开。',
  },
];

export function browserPlatform(): Platform | undefined {
  if (typeof navigator === 'undefined') return;
  const agent = navigator.userAgent;
  if (/Android|iPhone|iPad|iPod|Mobile/i.test(agent)
      || (navigator.maxTouchPoints > 1 && /Macintosh/.test(agent))) return;
  if (/Windows|Win32|Win64/i.test(agent)) return 'windows';
  if (/Macintosh|Mac OS X|MacIntel|Darwin/i.test(agent)) return 'macos';
  if (/Linux/i.test(agent)) return 'linux';
}

export function detectPlatform(): Platform {
  return browserPlatform() ?? 'linux';
}

/** Single-quotes a POSIX shell URL argument when brackets (e.g. IPv6 `[::1]`) are present
 *  so zsh/sh do not fail with glob expansion errors. */
function quotePosixUrl(value: string): string {
  return /[[\]]/.test(value) ? `'${value}'` : value;
}

const DEV_CHANNEL = 'https://raw.githubusercontent.com/ProofMesh-org/ProofMesh/v3-dev-dist';
const RELEASE_CHANNEL = 'https://raw.githubusercontent.com/ProofMesh-org/proofmesh-client/v3-dist';

export function installerChannel(
  advertised: string | null,
  devicePat = false,
  channel?: InstallerChannel | null,
) {
  const host = safeInstallerOrigin(apiBase() || location.origin);
  const advertisedOrigin = safeInstallerOrigin(advertised);
  const production = safeInstallerOrigin(SITE.productionOrigin);
  const productionV3 = production ? production + paths.v3InstallerBase() : null;
  const origin = advertisedOrigin ?? host ?? safeInstallerOrigin(SITE.fallbackInstallerOrigin) ?? '';
  const staging = safeInstallerOrigin(SITE.stagingOrigin);
  if (channel === 'dev') {
    const devOrigin = advertisedOrigin ?? host;
    return {
      scripts: devicePat ? (devOrigin ? devOrigin + paths.v3InstallerBase() : '') : DEV_CHANNEL,
      dev: true,
      external: true,
    };
  }
  if (channel === 'stable') {
    const stableOrigin = advertisedOrigin ?? host;
    return {
      scripts: stableOrigin ? stableOrigin + paths.v3InstallerBase() : '',
      dev: false,
      external: true,
    };
  }
  // Old Hosts may still rely on the staging origin injected by the deployment.
  // An explicit stable channel always wins over that compatibility fallback.
  if (staging && (host === staging || origin === staging)) {
    return { scripts: devicePat ? staging + paths.v3InstallerBase() : DEV_CHANNEL, dev: true, external: true };
  }
  if (import.meta.env.VITE_PROOFMESH_INSTALLER_CHANNEL === 'v3-dist' &&
      productionV3 && host === production && origin === host) {
    return { scripts: productionV3, dev: false, external: true };
  }
  return {
    scripts: origin,
    dev: false,
    external: origin === RELEASE_CHANNEL || origin === productionV3,
  };
}

export type AutoUpgradeFlag = 'enable' | 'disable';

/** An announced channel identifies a distribution path, not a release or a
 * Client version. Only the old coordinated deployments also configure a path
 * at build time. Other missing origins need runtime evidence of local hosting. */
export function installation(
  bootstrap: BootstrapResponse & Pick<HostRuntime, 'client_artifacts_hosted'>,
  ready: boolean,
  runtime?: HostRuntime | null,
) {
  const advertised = bootstrap.installer_origin ?? runtime?.installer_origin;
  const channel = installerChannel(advertised ?? null, bootstrap.github_device_pat, bootstrap.installer_channel ?? runtime?.installer_channel);
  const legacyChannel = !bootstrap.installer_channel && !runtime?.installer_channel && channel.external;
  const needsRuntime = ready && !advertised && !legacyChannel && !bootstrap.maintenance && bootstrap.client_artifacts_hosted == null;
  const local = safeInstallerOrigin(apiBase() || location.origin);
  const hosted = bootstrap.client_artifacts_hosted ?? runtime?.client_artifacts_hosted;
  const localSource = !advertised || safeInstallerOrigin(advertised) === local;
  let problem: string | null = null;
  if (!ready) problem = '正在读取站点接入条件…';
  else if (bootstrap.maintenance || runtime?.maintenance) problem = '站点维护中，请稍后重试。';
  else if (!channel.scripts || (advertised && !safeInstallerOrigin(advertised))) {
    problem = '安装地址无效，请向维护者确认本站的 HTTPS 安装地址。';
  } else if (localSource && hosted === false) {
    problem = '这台主机没有发布安装包，请向维护者索取本站接入说明。';
  } else if (needsRuntime && hosted !== true) {
    problem = '暂时无法确认本站是否提供安装包，请重试或查看成员接入文档。';
  } else if (!bootstrap.github_enabled || bootstrap.github_device_pat === false) {
    problem = '本站未开启新设备授权。已有有效凭据可继续使用，首次接入请联系维护者。';
  } else if (bootstrap.github_device_pat !== true) {
    problem = '本站未说明是否支持设备授权，请重试或向维护者确认客户端版本。';
  }
  const canInstallVerifier = !problem && bootstrap.remote_verifier === true && channel.scripts.startsWith('https://');
  return { ...channel, problem, needsRuntime, canInstallVerifier };
}

export interface InstallCommandOptions {
  autoUpgrade?: AutoUpgradeFlag;
  roles?: readonly InstallRole[];
}

export function installCommand(
  platform: Platform,
  origin: string,
  options?: InstallCommandOptions,
): string {
  const roles = INSTALL_ROLES.filter((role) => options?.roles?.includes(role));
  if (options?.roles && !roles.length) return '';
  // An omitted flag can enable Watchtower in a non-interactive install. Callers
  // that explicitly request a Verifier must opt in for the current device.
  const autoUpgrade = roles.includes('verifier')
    ? options?.autoUpgrade ?? 'disable'
    : options?.roles ? undefined : options?.autoUpgrade;
  const args: string[] = [...roles];
  if (platform === 'windows') {
    const scriptUrl = `${origin}${paths.installPs1()}`;
    if (autoUpgrade) args.unshift(autoUpgrade === 'enable' ? '-AutoUpgrade' : '-NoAutoUpgrade');
    return args.length
      ? `& ([scriptblock]::Create((irm ${scriptUrl}))) ${args.join(' ')}`
      : `irm ${scriptUrl} | iex`;
  }
  const scriptUrl = quotePosixUrl(`${origin}${paths.installSh()}`);
  if (autoUpgrade) args.push(autoUpgrade === 'enable' ? '--auto-upgrade' : '--no-auto-upgrade');
  return `curl -fsSL ${scriptUrl} | sh${args.length ? ' -s -- ' + args.join(' ') : ''}`;
}
