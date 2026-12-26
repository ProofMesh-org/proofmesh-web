/* Installer command builders for the Join page.
 *
 * Every Host path comes strictly from `@/api/endpoints` (`paths.*`), and every
 * origin embedded in a copyable shell command is validated by `safeInstallerOrigin`.
 */

import { SITE } from '@/config/site';
import { apiBase } from '@/api/config';
import { paths } from '@/api/endpoints';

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

/** Loopback hosts may use http:// for local development; everything else must be HTTPS. */
function isLoopbackHost(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]';
}

/** Accepts only a bare https origin (plus optional deployment path); plaintext http
 *  is limited to loopback development hosts so copied install commands cannot be
 *  fetched over an interceptable channel. Brackets are only allowed on IPv6 hosts,
 *  never inside the deployment pathname (which would trigger curl/shell globbing). */
export function safeInstallerOrigin(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.protocol === 'http:') {
      if (!isLoopbackHost(url.hostname)) return null;
    } else if (url.protocol !== 'https:') {
      return null;
    }
    if (url.username || url.password || url.search || url.hash) return null;
    const baseOrigin = url.origin;
    const pathname = url.pathname.replace(/\/+$/, '');
    if (!/^[A-Za-z0-9:/._~%[\]-]+$/.test(baseOrigin)) return null;
    if (!/^[A-Za-z0-9/._~%-]*$/.test(pathname)) return null;
    return `${baseOrigin}${pathname}`;
  } catch {
    return null;
  }
}

/** Single-quotes a POSIX shell URL argument when brackets (e.g. IPv6 `[::1]`) are present
 *  so zsh/sh do not fail with glob expansion errors. */
function quotePosixUrl(value: string): string {
  return /[[\]]/.test(value) ? `'${value}'` : value;
}

const STAGING = SITE.stagingOrigin;
const DEV_CHANNEL = 'https://raw.githubusercontent.com/ProofMesh-org/ProofMesh/v3-dev-dist';
const RELEASE_CHANNEL = 'https://raw.githubusercontent.com/ProofMesh-org/proofmesh-client/v3-dist';
const PRODUCTION_V3 = `${SITE.fallbackInstallerOrigin}${paths.v3InstallerBase()}`;

export function installerChannel(advertised: string | null, devicePat = false) {
  const host = safeInstallerOrigin(apiBase() || location.origin);
  const origin = safeInstallerOrigin(advertised) ?? host ?? SITE.fallbackInstallerOrigin;
  if (host === STAGING || origin === STAGING) return { scripts: devicePat ? STAGING + paths.v3InstallerBase() : DEV_CHANNEL, dev: true, external: true };
  if (import.meta.env.VITE_PROOFMESH_INSTALLER_CHANNEL === 'v3-dist' &&
      host === SITE.fallbackInstallerOrigin && origin === host) {
    return { scripts: PRODUCTION_V3, dev: false, external: true };
  }
  return {
    scripts: origin,
    dev: false,
    external: origin === RELEASE_CHANNEL || origin === PRODUCTION_V3,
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
