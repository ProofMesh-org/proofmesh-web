/* Pre-paint bootstrap, externalized from index.html so a strict CSP
 * (script-src 'self') keeps working. Classic script in <head>: runs
 * synchronously before first paint. Restores the persisted theme and
 * initializes the optional runtime config hook; deployments may override
 * this file (e.g. proxy injection of window.__PROOFMESH_CONFIG__).
 */
try {
  if (document.cookie.split('; ').includes('proofmesh_theme=dark')) {
    document.documentElement.dataset.theme = 'dark';
  }
} catch (_) {
  /* Browser privacy settings can disable cookies. */
}
/* Optional pre-injected runtime config (same feature flags the Engine used to
   render server-side). Everything is optional; the app probes /api/web/bootstrap. */
window.__PROOFMESH_CONFIG__ = window.__PROOFMESH_CONFIG__ || {};
