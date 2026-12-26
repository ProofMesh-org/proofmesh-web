// A production release must use a configured, canonical HTTPS origin.
// This CLI runs before compilation, public probes or SSH deployment.
const origin = process.env.PROOFMESH_PRODUCTION_ORIGIN;
let url;
try { url = new URL(origin); } catch { /* Missing or malformed. */ }
if (!url || url.protocol !== 'https:' || url.origin !== origin || url.port === '0') {
  console.error('PROOFMESH_PRODUCTION_ORIGIN must be a canonical HTTPS origin (no path, credentials, query, fragment or trailing slash).');
  process.exit(1);
}
