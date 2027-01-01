/* Shared installer command builders for onboarding and account setup.
 *
 * Every Host path comes strictly from `@/api/endpoints` (`paths.*`), and every
 * origin embedded in a copyable shell command is validated by `safeInstallerOrigin`.
 */

import { SITE } from '@/config/site';
import { apiBase } from '@/api/config';
import { paths } from '@/api/endpoints';
import type { InstallerChannel } from '@/api/types';
import { safeInstallerOrigin } from '@/core/base';
export { safeInstallerOrigin } from '@/core/base';

export type Platform = 'windows' | 'linux' | 'macos';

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

export function detectPlatform(): Platform {
  const agent = typeof navigator === 'undefined' ? '' : navigator.userAgent;
  if (/Windows/i.test(agent)) return 'windows';
  if (/Macintosh|Mac OS X/i.test(agent) && !/iPhone|iPad/i.test(agent)) return 'macos';
  return 'linux';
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

export type InstallRole = 'prover' | 'planner' | 'verifier';

export interface InstallCommandOptions {
  roles?: InstallRole[];
  autoUpgrade?: AutoUpgradeFlag;
}

export function installCommand(
  platform: Platform,
  origin: string,
  options?: InstallCommandOptions,
): string {
  const args: string[] = [...(options?.roles ?? [])];
  if (options?.autoUpgrade) {
    const enable = options.autoUpgrade === 'enable';
    args.push(platform === 'windows'
      ? (enable ? '-AutoUpgrade' : '-NoAutoUpgrade')
      : (enable ? '--auto-upgrade' : '--no-auto-upgrade'));
  }
  if (platform === 'windows') {
    const scriptUrl = `${origin}${paths.installPs1()}`;
    return args.length ? `& ([scriptblock]::Create((irm ${scriptUrl}))) ${args.join(' ')}` : `irm ${scriptUrl} | iex`;
  }
  const scriptUrl = quotePosixUrl(`${origin}${paths.installSh()}`);
  return `curl -fsSL ${scriptUrl} | sh${args.length ? ' -s -- ' + args.join(' ') : ''}`;
}
