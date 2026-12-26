const base = process.argv[2];
if (!base) {
  process.stderr.write('Usage: node scripts/check_public_rankings.mjs <health-check-base-url>\n');
  process.exit(2);
}

const origin = new URL(base);
if (!['http:', 'https:'].includes(origin.protocol) || origin.username || origin.password) {
  process.stderr.write('Public rankings gate: invalid base URL.\n');
  process.exit(2);
}

for (const omit of ['', '&omit=tasks_summary']) {
  const url = new URL(`/api/cluster/live?public=1${omit}`, origin);
  try {
    const response = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(10_000) });
    if (!response.ok || response.status >= 300 || response.status < 200) throw new Error('status');
    const body = await response.json();
    const boards = body?.leaderboards;
    if (!Array.isArray(boards?.members) || boards.members.length !== 0
        || !Array.isArray(boards?.verifiers) || boards.verifiers.length !== 0
        || !Array.isArray(boards?.models)
        || !Array.isArray(boards?.harnesses)) throw new Error('shape');
  } catch {
    process.stderr.write('Public rankings gate failed: anonymous cluster snapshot is not safely redacted.\n');
    process.exit(1);
  }
}
process.stdout.write('Public rankings privacy gate passed.\n');
