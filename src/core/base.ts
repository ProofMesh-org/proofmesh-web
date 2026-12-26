/* Deployment base path helpers (`vite --base=/team/`).
 *
 * The SPA can be served under a non-root prefix. Vite exposes that prefix as
 * `import.meta.env.BASE_URL`; the React Router basename, static links, logout
 * redirect and invite URLs must all use the same normalized prefix.
 */

import { paths } from '@/api/endpoints';

const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;

/** Normalizes a Vite base value to a mount path without a trailing slash. */
export function normalizeBasePath(raw: string | undefined): string {
  const value = (raw ?? '/').trim();
  if (!value || CONTROL_CHAR_RE.test(value) || value.includes('\\')) return '';
  let pathname = value;
  if (/^[a-zA-Z][a-zA-Z\d+.-]*:/.test(value)) {
    if (!/^https?:\/\//i.test(value)) return '';
    try {
      const parsed = new URL(value);
      if (parsed.search || parsed.hash) return '';
      pathname = parsed.pathname;
    } catch {
      return '';
    }
  }
  if (pathname.includes('?') || pathname.includes('#')) return '';
  // Protocol-relative prefixes (`//host/...`) and parent segments are never
  // valid mount paths; fall back to the site root rather than open-redirecting.
  if (pathname.startsWith('//')) return '';
  pathname = pathname.replace(/^(?:\.\/)+/, '');
  const segments: string[] = [];
  for (const segment of pathname.split('/')) {
    if (!segment || segment === '.') continue;
    if (segment === '..') return '';
    segments.push(segment);
  }
  return segments.length ? `/${segments.join('/')}` : '';
}

/** Normalized deployment base path ('' for the site root). */
export function basePath(): string {
  return normalizeBasePath(import.meta.env.BASE_URL);
}

/** Prefixes an absolute in-app path with the deployment base. Paths already
 *  carrying the same prefix are left untouched, and protocol-relative inputs
 *  (`//host/...`, `/\host/...`) are folded to a single leading slash. */
export function withBase(path: string, rawBase: string = import.meta.env.BASE_URL): string {
  const base = normalizeBasePath(rawBase);
  const cleaned = path.replace(/^[\\/]+/, '/');
  const suffix = cleaned.startsWith('/') ? cleaned : `/${cleaned}`;
  if (!base) return suffix;
  if (
    suffix === base
    || suffix.startsWith(`${base}/`)
    || suffix.startsWith(`${base}?`)
    || suffix.startsWith(`${base}#`)
  ) {
    return suffix;
  }
  return suffix === '/' ? `${base}/` : `${base}${suffix}`;
}

/** Host OAuth callbacks may land on the origin root (`/auth/github/account#welcome`)
 *  even when the SPA is mounted under a non-root base. Relocate the bare path
 *  under the base before the Router reads the URL so the callback route matches. */
export function relocateBareAuthCallback(): void {
  if (typeof window === 'undefined') return;
  const base = basePath();
  if (!base) return;
  const { pathname, search, hash } = window.location;
  const callbackPath = paths.githubAccount();
  if (pathname.replace(/\/+$/, '') !== callbackPath) return;
  window.history.replaceState(
    window.history.state,
    '',
    `${base}${callbackPath}${search}${hash}`,
  );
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
