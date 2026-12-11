#!/usr/bin/env node
/* Verify that a non-root vite base rewrites the pre-paint bootstrap reference
 * consistently with the public asset layout. Deployments under a prefix serve
 * dist/ under that prefix, so the bootstrap URL in index.html must carry the
 * base (public/bootstrap.js is copied to the build root as-is).
 *
 * Drives the vite CLI (not the JS API): vite.config.ts pins build.outDir, and
 * an inline API outDir does not win over it — the CLI --outDir flag does.
 *
 * Run: node scripts/check_base_bootstrap.mjs
 */

import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const require = createRequire(import.meta.url);
const viteBin = join(dirname(require.resolve('vite/package.json')), 'bin', 'vite.js');
const BASE = '/team/';
const outDir = mkdtempSync(join(tmpdir(), 'proofmesh-base-check-'));
try {
  const built = spawnSync(
    process.execPath,
    [viteBin, 'build', `--base=${BASE}`, '--outDir', outDir, '--emptyOutDir', '--logLevel', 'error'],
    { stdio: 'inherit' },
  );
  if (built.status !== 0) {
    console.error('vite build with a non-root base failed');
    process.exit(1);
  }
  const html = readFileSync(join(outDir, 'index.html'), 'utf8');
  const expected = `${BASE}bootstrap.js`;
  if (!html.includes(`<script src="${expected}"></script>`)) {
    console.error(`bootstrap reference missing or not base-rewritten: expected <script src="${expected}">`);
    process.exit(1);
  }
  if (!existsSync(join(outDir, 'bootstrap.js'))) {
    console.error('bootstrap.js not emitted to the build root');
    process.exit(1);
  }
  console.log(`base bootstrap check OK: <script src="${expected}"> + bootstrap.js at build root`);
} finally {
  rmSync(outDir, { recursive: true, force: true });
}
