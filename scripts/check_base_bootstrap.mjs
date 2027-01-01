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
import { JSDOM } from 'jsdom';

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
  // Both Web release checks and the staging receiver look for this literal
  // marker. A comment, duplicate root or fallback inside it is not a mount.
  const marker = '<div id="root"></div>';
  const shell = new JSDOM(html).window.document;
  const roots = shell.querySelectorAll('#root');
  if (!html.includes(marker) || roots.length !== 1 || roots[0].outerHTML !== marker) {
    throw new Error(`expected one empty React mount in the built HTML: ${marker}`);
  }
  if (shell.querySelector('#pm-startup a')?.getAttribute('href') !== BASE) {
    throw new Error(`startup fallback must link to the site root under ${BASE}`);
  }
  const expected = `${BASE}bootstrap.js`;
  if (!html.includes(`<script src="${expected}"></script>`)) {
    console.error(`bootstrap reference missing or not base-rewritten: expected <script src="${expected}">`);
    process.exit(1);
  }
  const assetRefs = [...html.matchAll(/(?:src|href)="([^"]+)"/g)]
    .map((match) => match[1])
    .filter((ref) => ref.includes('/assets/'));
  if (assetRefs.length === 0 || assetRefs.some((ref) => !ref.startsWith(`${BASE}assets/`))) {
    console.error(`static asset references are not base-rewritten under ${BASE}assets/: ${assetRefs.join(', ')}`);
    process.exit(1);
  }
  if (!existsSync(join(outDir, 'bootstrap.js'))) {
    console.error('bootstrap.js not emitted to the build root');
    process.exit(1);
  }
  console.log(
    `base check OK: <script src="${expected}">, ${assetRefs.length} asset ref(s) under ${BASE}assets/, bootstrap.js at build root`,
  );
} finally {
  rmSync(outDir, { recursive: true, force: true });
}
