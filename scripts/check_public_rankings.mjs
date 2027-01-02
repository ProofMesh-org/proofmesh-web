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

const REQUEST_TIMEOUT_MS = 60_000;

for (const omit of ['', '&omit=tasks_summary']) {
  const path = `/api/cluster/live?public=1${omit}`;
  const url = new URL(path, origin);

  let response;
  try {
    response = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  } catch (err) {
    if (err?.name === 'TimeoutError' || err?.name === 'AbortError') {
      process.stderr.write(`Public rankings gate failed (${path}): request timed out after ${REQUEST_TIMEOUT_MS}ms.\n`);
    } else {
      const detail = err instanceof Error ? err.message : String(err);
      process.stderr.write(`Public rankings gate failed (${path}): network/fetch error (${detail}).\n`);
    }
    process.exit(1);
  }

  if (!response.ok || response.status >= 300 || response.status < 200) {
    process.stderr.write(`Public rankings gate failed (${path}): unexpected HTTP status ${response.status}.\n`);
    process.exit(1);
  }

  let body;
  try {
    body = await response.json();
  } catch {
    process.stderr.write(`Public rankings gate failed (${path}): response body is not valid JSON.\n`);
    process.exit(1);
  }

  const boards = body?.leaderboards;
  const failures = [];
  if (!Array.isArray(boards?.members) || boards.members.length !== 0) {
    failures.push('leaderboards.members (expected empty array)');
  }
  if (!Array.isArray(boards?.verifiers) || boards.verifiers.length !== 0) {
    failures.push('leaderboards.verifiers (expected empty array)');
  }
  if (!Array.isArray(boards?.models)) {
    failures.push('leaderboards.models (expected array)');
  }
  if (!Array.isArray(boards?.harnesses)) {
    failures.push('leaderboards.harnesses (expected array)');
  }
  if (failures.length > 0) {
    process.stderr.write(`Public rankings gate failed (${path}): anonymous cluster snapshot is not safely redacted (${failures.join(', ')}).\n`);
    process.exit(1);
  }
}

process.stdout.write('Public rankings privacy gate passed.\n');
