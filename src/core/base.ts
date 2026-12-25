/* Deployment base path helpers (`vite --base=/team/`).
 *
 * The SPA can be served under a non-root prefix. Vite exposes that prefix as
 * `import.meta.env.BASE_URL`; the React Router basename, static links, logout
 * redirect and in-app URLs must all use the same normalized prefix.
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
