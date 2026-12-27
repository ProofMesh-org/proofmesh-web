/**
 * Same-origin route split for `/auth/github/account`:
 *   GET  /auth/github/account (Accept: text/html or headerless) -> Web SPA page (`/index.html`, handles OAuth `#welcome`)
 *   GET  /auth/github/account (non-HTML Accept, e.g. application/json) -> ProofMesh Host
 *   POST /auth/github/account -> ProofMesh Host JSON account endpoint
 * All other `/auth/github/*` routes (`start`, `callback`, `session`, `logout`, `device/*`)
 * are always proxied to Host.
 */
export function authAccountBypass(
  req: { method?: string; url?: string; headers?: { accept?: string } },
): string | undefined {
  const pathname = (req.url || '').split('?')[0];
  if (req.method === 'GET' && pathname === '/auth/github/account') {
    const accept = req.headers?.accept;
    if (!accept || /text\/html/i.test(accept)) {
      return '/index.html';
    }
  }
  return undefined;
}
