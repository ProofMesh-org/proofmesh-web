/* Installer & Verifier command builders for the Join page.
 *
 * Every Host path comes strictly from `@/api/endpoints` (`paths.*`), and every
 * origin embedded in a copyable shell command is validated by `safeInstallerOrigin`.
 */

import { SITE } from '@/config/site';
import { apiBase } from '@/api/config';
import { paths } from '@/api/endpoints';
import type { ClientBundleManifest } from '@/api/types';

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

const STAGING = 'https://proofmesh.dwknowledge.cloud';
const DEV_CHANNEL = 'https://raw.githubusercontent.com/ProofMesh-org/ProofMesh/v3-dev-dist';
const RELEASE_CHANNEL = 'https://raw.githubusercontent.com/ProofMesh-org/proofmesh-client/v3-dist';
const PRODUCTION_V3 = `${SITE.fallbackInstallerOrigin}${paths.v3InstallerBase()}`;

export function installerChannel(advertised: string | null, devicePat = false) {
  const host = safeInstallerOrigin(apiBase() || location.origin);
  const origin = safeInstallerOrigin(advertised) ?? host ?? SITE.fallbackInstallerOrigin;
  if (host === STAGING || origin === STAGING) return { scripts: devicePat ? STAGING + paths.v3InstallerBase() : DEV_CHANNEL, dev: true, external: true };
  // The same-origin v3 scripts are still external to the root bundle:
  // /client-bundle.json is reserved for v2 profile upgrades.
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

export function installCommand(platform: Platform, origin: string): string {
  return platform === 'windows'
    ? `irm ${origin}${paths.installPs1()} | iex`
    : `curl -fsSL ${quotePosixUrl(`${origin}${paths.installSh()}`)} | sh`;
}

export interface BundleArtifactInfo {
  version: string | null;
  sha256: string | null;
  sizeBytes: number | null;
}

/** Reads client version, SHA-256 and archive size from `GET /client-bundle.json`. */
export function extractBundleInfo(manifest: ClientBundleManifest | null | undefined): BundleArtifactInfo {
  if (!manifest) return { version: null, sha256: null, sizeBytes: null };
  const version =
    typeof manifest.client_version === 'string' && manifest.client_version.trim()
      ? manifest.client_version.trim()
      : null;

  let sha256 =
    typeof manifest.sha256 === 'string' && manifest.sha256.trim() ? manifest.sha256.trim() : null;
  let sizeBytes: number | null = null;

  const files = manifest.files;
  if (files && typeof files === 'object' && !Array.isArray(files)) {
    const pyz = (files as Record<string, unknown>)['client.pyz'];
    if (pyz && typeof pyz === 'object') {
      const record = pyz as { sha256?: unknown; size?: unknown };
      if (!sha256 && typeof record.sha256 === 'string' && record.sha256.trim()) {
        sha256 = record.sha256.trim();
      }
      if (typeof record.size === 'number' && Number.isFinite(record.size) && record.size >= 0) {
        sizeBytes = record.size;
      }
    }
  }

  return { version, sha256, sizeBytes };
}

/* --------------------- Verifier onboarding (client#27) -------------------- */

export const DEFAULT_VERIFIER_NAME = 'proofmesh-verifier';
export const VERIFIER_ENV_PATH = 'deploy/verifier/.env';
export const VERIFIER_CHMOD_COMMAND = `chmod 600 ${VERIFIER_ENV_PATH}`;
export const VERIFIER_COMPOSE_COMMAND = 'docker compose up -d && docker compose ps';

export function verifierEnrollCommand(origin: string, workerName = DEFAULT_VERIFIER_NAME): string {
  return `proofmesh-client worker enroll --host ${quotePosixUrl(origin)} --name ${workerName} --role draft_verifier --token-out token.txt`;
}

export function verifierEnvTemplate(origin: string): string {
  return [
    `PM_VERIFY_URL=${origin}`,
    'PM_VERIFY_WORKER_TOKEN=<粘贴 token.txt 中的令牌>',
    `PM_VERIFY_WORKER_ID=${DEFAULT_VERIFIER_NAME}`,
    'PM_VERIFY_LEAN_MEMORY_MB=8192',
  ].join('\n');
}
