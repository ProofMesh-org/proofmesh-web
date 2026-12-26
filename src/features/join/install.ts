/* Installer command builders for the Join page.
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

export const PLATFORMS: Array<{ id: Platform; label: string; hint: string }> = [
  { id: 'windows', label: 'Windows', hint: '在 PowerShell 中运行。' },
  { id: 'linux', label: 'Linux / WSL', hint: '在终端中运行，WSL 同样适用。' },
  { id: 'macos', label: 'macOS', hint: '在「终端」中运行。' },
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

export interface InstallCommandOptions {
  autoUpgrade?: AutoUpgradeFlag;
}

export function installCommand(
  platform: Platform,
  origin: string,
  options?: InstallCommandOptions,
): string {
  const autoUpgrade = options?.autoUpgrade;
  if (platform === 'windows') {
    const scriptUrl = `${origin}${paths.installPs1()}`;
    if (autoUpgrade === 'enable') {
      return `& ([scriptblock]::Create((irm ${scriptUrl}))) -AutoUpgrade`;
    }
    if (autoUpgrade === 'disable') {
      return `& ([scriptblock]::Create((irm ${scriptUrl}))) -NoAutoUpgrade`;
    }
    return `irm ${scriptUrl} | iex`;
  }
  const scriptUrl = quotePosixUrl(`${origin}${paths.installSh()}`);
  if (autoUpgrade === 'enable') {
    return `curl -fsSL ${scriptUrl} | sh -s -- --auto-upgrade`;
  }
  if (autoUpgrade === 'disable') {
    return `curl -fsSL ${scriptUrl} | sh -s -- --no-auto-upgrade`;
  }
  return `curl -fsSL ${scriptUrl} | sh`;
}
