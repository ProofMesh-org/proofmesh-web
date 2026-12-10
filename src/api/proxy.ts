/**
 * Same-origin route split for `/auth/github/account`:
 *   GET  /auth/github/account -> Web SPA page (`/index.html`, handles OAuth `#welcome`)
 *   POST /auth/github/account -> ProofMesh Host JSON account endpoint
 * All other `/auth/github/*` routes (`start`, `callback`, `session`, `logout`, `device/*`)
 * are always proxied to Host.
 */
export function authAccountBypass(req: { method?: string; url?: string }): string | undefined {
  const pathname = (req.url || '').split('?')[0];
  if (req.method === 'GET' && pathname === '/auth/github/account') {
    return '/index.html';
  }
  return undefined;
}
