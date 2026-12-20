/* Deployment base path helpers (`vite --base=/team/`).
 *
 * The SPA can be served under a non-root prefix. Vite exposes that prefix as
 * `import.meta.env.BASE_URL`; the React Router basename, static links, logout
 * redirect and invite URLs must all use the same normalized prefix.
 */

import { paths } from '@/api/endpoints';

const CONTROL_RE = /[\u0000-\u001f\u007f]/;
const SCHEME_RE = /^[a-zA-Z][a-zA-Z\d+.-]*:/;

/** Normalizes a Vite base value to a mount path without a trailing slash. */
export function normalizeBasePath(raw: string | undefined): string {
  if (raw == null || CONTROL_RE.test(raw)) return '';
  const value = raw.trim();
  if (!value || value === '/' || value === '.') return '';
  if (value.includes('\\') || value.includes('?') || value.includes('#')) return '';

  let pathname = value;
  if (SCHEME_RE.test(value)) {
    if (!/^https?:\/\//i.test(value)) return '';
    // Check raw path segments before `new URL` resolves `..` traversal.
    const afterScheme = value.slice(value.indexOf('://') + 3);
    const slashIdx = afterScheme.indexOf('/');
    const rawPath = slashIdx >= 0 ? afterScheme.slice(slashIdx) : '';
    if (rawPath.split('/').some((seg) => seg === '..')) return '';
    try {
      const parsed = new URL(value);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
      if (parsed.username || parsed.password || parsed.search || parsed.hash) return '';
      pathname = parsed.pathname;
    } catch {
      return '';
    }
  }

  // Protocol-relative prefixes (`//host/...`) and parent segments (`..`) are
  // never valid mount paths; fall back to the site root rather than open-redirecting.
  if (pathname.startsWith('//')) return '';
  pathname = pathname.replace(/^(?:\.\/)+/, '');
  if (!pathname || pathname === '.' || pathname === '/') return '';
  const segments = pathname.split('/');
  if (segments.some((seg) => seg === '..')) return '';
  const cleaned = segments.filter((seg) => seg !== '' && seg !== '.');
  if (cleaned.length === 0) return '';
  return `/${cleaned.join('/')}`;
}

/** Normalized deployment base path ('' for the site root). */
export function basePath(): string {
  return normalizeBasePath(import.meta.env.BASE_URL);
}

/** Prefixes an absolute in-app path with the deployment base. Paths already
 *  carrying the same prefix are left untouched, protocol-relative inputs
 *  (`//host/...`) are folded to a single leading slash, and inputs containing
 *  backslashes or control characters fall back to the deployment root. */
export function withBase(path: string, rawBase: string = import.meta.env.BASE_URL): string {
  const base = normalizeBasePath(rawBase);
  if (CONTROL_RE.test(path) || path.includes('\\')) {
    return base ? `${base}/` : '/';
  }
  const suffix = (path.startsWith('/') ? path : `/${path}`).replace(/^\/+/, '/');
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
 *  (with or without a trailing slash) under the base before the Router reads the
 *  URL so the callback route matches. */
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
