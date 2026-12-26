// Match the public HTTPS DNS-origin contract used by Verifier production.
// Run before compilation, public probes or SSH deployment.
const origin = process.env.PROOFMESH_PRODUCTION_ORIGIN ?? '';
const label = '[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?';
const pattern = new RegExp(`^https://(?:${label}\\.)+${label}(?::([0-9]{1,5}))?$`);
const match = pattern.exec(origin);
if (!match || match[0] !== origin) {
  console.error('PROOFMESH_PRODUCTION_ORIGIN must be a bare HTTPS DNS origin (no trailing slash, path, query, fragment or credentials).');
  process.exit(1);
}
if (match[1] !== undefined && (Number(match[1]) < 1 || Number(match[1]) > 65535)) {
  console.error('PROOFMESH_PRODUCTION_ORIGIN has an invalid port.');
  process.exit(1);
}
