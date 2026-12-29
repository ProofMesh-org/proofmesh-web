/* Deployment, URL seam, and module-architecture contracts. */

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { authAccountBypass } from '../src/api/proxy';

const root = join(__dirname, '..');
const srcRoot = join(root, 'src');

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? sourceFiles(path) : /\.(ts|tsx)$/.test(name) ? [path] : [];
  });
}

function stripComments(code: string): string {
  return code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
}

const IMPORT_RE =
  /(?:import\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?|export\s+(?:type\s+)?(?:\*|\{[\s\S]*?\})\s+from\s+|import\s*\(\s*)['"]([^'"]+)['"]/g;

function resolveSrcImport(importer: string, specifier: string): string | null | 'MISSING' {
  const clean = specifier.split('?', 1)[0];
  let base: string;
  if (clean.startsWith('@/')) {
    base = join(srcRoot, clean.slice(2));
  } else if (clean.startsWith('.')) {
    base = resolve(dirname(importer), clean);
  } else {
    return null;
  }
  if (/\.(css|svg|png|json)$/.test(base)) {
    return existsSync(base) ? base : 'MISSING';
  }
  for (const candidate of [
    `${base}.ts`,
    `${base}.tsx`,
    join(base, 'index.ts'),
    join(base, 'index.tsx'),
    base,
  ]) {
    if (existsSync(candidate) && statSync(candidate).isFile()) {
      return candidate;
    }
  }
  return 'MISSING';
}

function layerOf(relFromSrc: string): string {
  const parts = relFromSrc.split('/');
  if (['config', 'api', 'core', 'pages', 'styles'].includes(parts[0])) return parts[0];
  if (parts[0] === 'components') return parts[1] === 'ui' ? 'components/ui' : 'components';
  if (parts[0] === 'features' && parts[1]) return `features/${parts[1]}`;
  return 'root';
}

function dirOf(relFromSrc: string): string {
  const idx = relFromSrc.lastIndexOf('/');
  return idx === -1 ? '.' : relFromSrc.slice(0, idx);
}

function findDirectoryCycles(edges: Map<string, Set<string>>): string[][] {
  let nextIndex = 0;
  const index = new Map<string, number>();
  const lowlink = new Map<string, number>();
  const stack: string[] = [];
  const onStack = new Set<string>();
  const cycles: string[][] = [];

  const nodes = new Set<string>(edges.keys());
  for (const targets of edges.values()) {
    for (const target of targets) nodes.add(target);
  }

  function strongConnect(v: string): void {
    index.set(v, nextIndex);
    lowlink.set(v, nextIndex);
    nextIndex += 1;
    stack.push(v);
    onStack.add(v);

    for (const w of edges.get(v) ?? []) {
      if (!index.has(w)) {
        strongConnect(w);
        lowlink.set(v, Math.min(lowlink.get(v)!, lowlink.get(w)!));
      } else if (onStack.has(w)) {
        lowlink.set(v, Math.min(lowlink.get(v)!, index.get(w)!));
      }
    }

    if (lowlink.get(v) === index.get(v)) {
      const component: string[] = [];
      let w: string;
      do {
        w = stack.pop()!;
        onStack.delete(w);
        component.push(w);
      } while (w !== v);
      if (component.length > 1) cycles.push(component.sort());
    }
  }

  for (const node of [...nodes].sort()) {
    if (!index.has(node)) strongConnect(node);
  }
  return cycles;
}

describe('GET/POST split on /auth/github/account', () => {
  it('serves the SPA for HTML or headerless GET requests and proxies JSON/POST/other routes to the Host', () => {
    expect(authAccountBypass({ method: 'GET', url: '/auth/github/account', headers: { accept: 'text/html,application/xhtml+xml' } })).toBe('/index.html');
    expect(authAccountBypass({ method: 'GET', url: '/auth/github/account?x=1', headers: { accept: 'text/html' } })).toBe('/index.html');
    expect(authAccountBypass({ method: 'GET', url: '/auth/github/account' })).toBe('/index.html');
    expect(authAccountBypass({ method: 'GET', url: '/auth/github/account', headers: { accept: 'application/json' } })).toBeUndefined();
    expect(authAccountBypass({ method: 'POST', url: '/auth/github/account', headers: { accept: 'text/html' } })).toBeUndefined();
    expect(authAccountBypass({ method: 'GET', url: '/auth/github/start', headers: { accept: 'text/html' } })).toBeUndefined();
    expect(authAccountBypass({ method: 'GET', url: '/auth/github/callback?code=1', headers: { accept: 'text/html' } })).toBeUndefined();
  });

  it('keeps the same split with Accept negotiation and no-store in the nginx template', () => {
    const nginx = readFileSync(join(root, 'deploy', 'nginx.conf.example'), 'utf8');
    expect(nginx).toMatch(
      /location = \/auth\/github\/account \{\s*error_page 418 = @proofmesh_host;\s*set \$account_to_host 0;\s*if \(\$request_method != GET\) \{ set \$account_to_host 1; \}\s*if \(\$http_accept !~\* "text\/html"\) \{ set \$account_to_host 1; \}\s*if \(\$account_to_host = 1\) \{ return 418; \}\s*rewrite \^ \/index\.html last;\s*\}/,
    );
    expect(nginx).toMatch(/location = \/index\.html \{[\s\S]*?add_header Cache-Control "no-store" always;[\s\S]*?add_header Vary "Accept" always;/);
    expect(nginx).toMatch(
      /location @proofmesh_host \{[\s\S]*?client_max_body_size 64k;[\s\S]*?add_header Cache-Control "no-store" always;[\s\S]*?include snippets\/proofmesh-host\.conf;\s*\}/,
    );
    expect(nginx).toMatch(
      /location \^~ \/auth\/github\/ \{[\s\S]*?client_max_body_size 64k;[\s\S]*?add_header Cache-Control "no-store" always;[\s\S]*?include snippets\/proofmesh-host\.conf;\s*\}/,
    );
  });
});

describe('URL seam & retired endpoint removal', () => {
  it('keeps every Host URL literal inside src/api/endpoints.ts', () => {
    const offenders = sourceFiles(srcRoot)
      .filter((path) => !path.endsWith(join('api', 'endpoints.ts')) && !path.endsWith(join('api', 'proxy.ts')))
      .filter((path) => /['"`]\/(api|auth|mcp|install|client)\b/.test(stripComments(readFileSync(path, 'utf8'))))
      .map((path) => relative(root, path));
    expect(offenders).toEqual([]);
  });

  it('confines every ProofMesh deployment origin (https://proofmesh.*) to src/config/site.ts', () => {
    const offenders = sourceFiles(srcRoot)
      .filter((path) => !path.endsWith(join('config', 'site.ts')))
      .filter((path) => /https?:\/\/proofmesh\./i.test(stripComments(readFileSync(path, 'utf8'))))
      .map((path) => relative(root, path));
    expect(offenders).toEqual([]);
  });

  it('keeps external https:// literals strictly on approved non-Host references', () => {
    const allowedExternal = new Set([
      'src/config/site.ts',
      'src/components/GithubAvatar.tsx',
      'src/features/join/install.ts',
      'src/features/join/VerifierEnrollSection.tsx',
      'src/features/research/parityLab.ts',
      'src/features/welcome/WelcomePage.tsx',
    ]);
    const offenders: string[] = [];
    for (const file of sourceFiles(srcRoot)) {
      const rel = relative(root, file).replace(/\\/g, '/');
      if (allowedExternal.has(rel)) continue;
      const code = stripComments(readFileSync(file, 'utf8'));
      if (/https?:\/\/[^\s'"`)]+/.test(code)) offenders.push(rel);
    }
    expect(offenders).toEqual([]);
  });

  it('contains zero retired v2/v3 endpoints in src/api/endpoints.ts', () => {
    const endpoints = stripComments(readFileSync(join(srcRoot, 'api', 'endpoints.ts'), 'utf8'));
    const retired = [
      '/api/patrol',
      '/api/toolkit',
      '/api/invites',
      '/api/research/projects',
      '/api/research/closeout',
      '/api/admin/reload',
      '/api/admin/invites',
      '/api/admin/verifiers/cooldown',
      '/api/admin/verifiers/health-events',
      '/api/admin/explorations',
      '/client.pyz',
      '/client-bundle.json',
      '/merged',
      '/verifications',
      '/explorations',
    ];
    for (const fragment of retired) {
      expect(endpoints, `retired endpoint ${fragment} must not appear in src/api/endpoints.ts`).not.toContain(fragment);
    }
  });
});

describe('Module architecture invariants (C-057 / C-070 / DEC-34 / SEAM-04)', () => {
  const files = sourceFiles(srcRoot);

  it('has zero broken imports, zero layer inversions, zero cross-feature imports, and zero directory cycles', () => {
    const broken: string[] = [];
    const inversions: string[] = [];
    const crossFeature: string[] = [];
    const dirEdges = new Map<string, Set<string>>();

    for (const file of files) {
      const rel = relative(srcRoot, file).replace(/\\/g, '/');
      const srcLayer = layerOf(rel);
      const srcDir = dirOf(rel);
      const code = stripComments(readFileSync(file, 'utf8'));
      for (const match of code.matchAll(IMPORT_RE)) {
        const spec = match[1];
        const target = resolveSrcImport(file, spec);
        if (target === null) continue;
        if (target === 'MISSING') {
          broken.push(`${rel} -> ${spec}`);
          continue;
        }
        const targetRel = relative(srcRoot, target).replace(/\\/g, '/');
        if (targetRel.endsWith('.css')) continue;
        const targetLayer = layerOf(targetRel);
        const targetDir = dirOf(targetRel);

        if (srcDir !== targetDir) {
          let targets = dirEdges.get(srcDir);
          if (!targets) {
            targets = new Set<string>();
            dirEdges.set(srcDir, targets);
          }
          targets.add(targetDir);
        }

        if (
          ['config', 'api', 'core', 'components', 'components/ui'].includes(srcLayer) &&
          (targetLayer.startsWith('features/') || targetLayer === 'pages')
        ) {
          inversions.push(`${rel} -> ${targetRel}`);
        }
        if (srcLayer === 'components/ui' && targetLayer === 'components') {
          inversions.push(`${rel} -> ${targetRel}`);
        }
        if (srcLayer.startsWith('features/') && targetLayer.startsWith('features/') && srcLayer !== targetLayer) {
          crossFeature.push(`${rel} -> ${targetRel}`);
        }
      }
    }

    expect(broken).toEqual([]);
    expect(inversions).toEqual([]);
    expect(crossFeature).toEqual([]);
    expect(findDirectoryCycles(dirEdges)).toEqual([]);
  });

  it('prevents raw client.get/post/put calls outside src/api and src/core/session.tsx', () => {
    const allowed = new Set(['src/api/client.ts', 'src/api/endpoints.ts', 'src/core/session.tsx']);
    const offenders = files
      .map((file) => ({ file, rel: relative(root, file).replace(/\\/g, '/') }))
      .filter(({ rel }) => !allowed.has(rel))
      .filter(({ file }) => /\bclient\.(get|post|put)\b/.test(stripComments(readFileSync(file, 'utf8'))))
      .map(({ rel }) => rel);
    expect(offenders).toEqual([]);
  });

  it('prevents .admin-* CSS classes from leaking outside AdminPage and features/admin/', () => {
    const offenders = files
      .map((file) => ({ file, rel: relative(root, file).replace(/\\/g, '/') }))
      .filter(({ rel }) => rel !== 'src/pages/AdminPage.tsx' && !rel.startsWith('src/features/admin/'))
      .filter(({ file }) => /className\s*=\s*["'`{][^"'`}]*\badmin-[a-z0-9-]+/.test(stripComments(readFileSync(file, 'utf8'))))
      .map(({ rel }) => rel);
    expect(offenders).toEqual([]);
  });

  it('keeps SiteHeader bench-agnostic (DEC-34 Option A) and gates Goldbach admin via hasGoldbachAdmin (SEAM-04)', () => {
    const header = readFileSync(join(srcRoot, 'components', 'SiteHeader.tsx'), 'utf8');
    expect(header).not.toMatch(/PARITY_LAB|parity-lab|\/patrol|hasPatrol/);

    const adminPage = readFileSync(join(srcRoot, 'pages', 'AdminPage.tsx'), 'utf8');
    expect(adminPage).toContain('hasGoldbachAdmin(bootstrap)');
    expect(adminPage.indexOf('goldbachBlocked')).toBeLessThan(adminPage.indexOf('<SubTabs'));

    const policyTab = readFileSync(join(srcRoot, 'features', 'workbench', 'ProposalsPolicyTab.tsx'), 'utf8');
    expect(policyTab).toContain('hasGoldbachAdmin(');
  });
});

describe('SPA route allowlist and machine-probe paths (#149)', () => {
  const nginx = readFileSync(join(root, 'deploy', 'nginx.conf.example'), 'utf8');
  const spaRegexes = Array.from(
    nginx.matchAll(/location\s+~\s+(\S+)\s*\{\s*rewrite\s+\^\s+\/index\.html\s+last;\s*\}/g),
    (match) => new RegExp(match[1]),
  );
  const matchesSpaAllowlist = (path: string): boolean =>
    path === '/' || path === '/auth/github/account' || spaRegexes.some((re) => re.test(path));

  it('serves only static files on location / and never falls back unknown paths to index.html', () => {
    expect(nginx).toMatch(/location \/ \{\s*try_files \$uri =404;\s*\}/);
    expect(nginx).not.toMatch(/location \/ \{[^}]*\/index\.html/);
    expect(nginx).toMatch(/location = \/ \{\s*rewrite \^ \/index\.html last;\s*\}/);
    expect(spaRegexes.length).toBeGreaterThanOrEqual(4);
  });

  it('covers every declared SPA route in src/App.tsx while rejecting unknown and retired probe paths', () => {
    const appSource = readFileSync(join(root, 'src', 'App.tsx'), 'utf8');
    const declaredRoutes = Array.from(appSource.matchAll(/<Route\s+path="([^"]+)"/g), (m) => m[1])
      .filter((route) => route !== '*');
    expect(declaredRoutes.length).toBeGreaterThan(0);

    for (const route of declaredRoutes) {
      const sample = '/' + route.replace(/:[^/]+/g, 'sample-id');
      expect(matchesSpaAllowlist(sample), `expected nginx SPA allowlist to match ${sample} (from ${route})`).toBe(true);
    }

    for (const known of ['/', '/projects/', '/monitor/', '/account/', '/account/tokens', '/account/tokens/', '/workbench/L-task-001', '/projects/p1/work/w1', '/projects/p1/deliveries/d1', '/join/form/', '/notices', '/notices/9']) {
      expect(matchesSpaAllowlist(known), `expected ${known} to match SPA allowlist`).toBe(true);
    }

    for (const unknown of ['/patrol', '/patrol/', '/openapi.json', '/docs', '/robots.txt', '/client/v3', '/spa/unknown', '/admin/unknown', '/account/unknown', '/projects/p1/unknown/x', '/api/openapi.json', '/monitor.json', '/notices/9/x', '/v1/capacity', '/v1/stats', '/metrics', '/internal/verifiers/quarantine']) {
      expect(matchesSpaAllowlist(unknown), `expected ${unknown} NOT to fall back to SPA index.html`).toBe(false);
    }
  });

  it('ships a plain-text public/robots.txt and does not proxy retired OAuth or static client bundles to pm-host', () => {
    const robots = readFileSync(join(root, 'public', 'robots.txt'), 'utf8');
    expect(robots).not.toMatch(/<!doctype|<html/i);
    expect(robots).toContain('User-agent: *');
    expect(robots).toContain('Disallow: /api/');
    expect(robots).toContain('Disallow: /admin');
    expect(nginx).not.toContain('/.well-known/oauth-protected-resource');
    expect(nginx).not.toContain('/.well-known/oauth-authorization-server');
    expect(nginx).not.toMatch(/location\s+\^~\s+\/client\.pyz\s*\{[^}]*proofmesh-host\.conf/);
    expect(nginx).not.toMatch(/location\s+=\s+\/client-bundle\.json\s*\{[^}]*proofmesh-host\.conf/);
    expect(nginx).toContain('location = /client.pyz.sha256 { default_type text/plain; try_files $uri =404; }');
    expect(nginx).toContain('location = /install.sh   { include snippets/proofmesh-host.conf; }');
    expect(nginx).toContain('location = /install.ps1  { include snippets/proofmesh-host.conf; }');
  });
});

describe('nginx upstream, body limits, and /v1/* verifier worker proxy contract', () => {
  const nginx = readFileSync(join(root, 'deploy', 'nginx.conf.example'), 'utf8');

  it('targets deployed Rust pm-host port 8788 (never retired 8765) and worker-only verifier port 8792', () => {
    expect(nginx).toContain('proxy_pass http://127.0.0.1:8788;');
    expect(nginx).not.toContain('8765');
    expect(nginx).toContain('proxy_pass http://127.0.0.1:8792;');
    expect(nginx).not.toContain('127.0.0.1:8791');
  });

  it('sets explicit request body limits above Nginx 1 MiB default across server, /api/, /mcp, and /auth/github/', () => {
    expect(nginx).toMatch(/^\s*client_max_body_size 4m;/m);
    expect(nginx).toMatch(/location \^~ \/api\/ \{\s*client_max_body_size 16m;\s*include snippets\/proofmesh-host\.conf;\s*\}/);
    expect(nginx).toMatch(/location = \/mcp \{\s*client_max_body_size 4m;\s*include snippets\/proofmesh-host\.conf;\s*\}/);
  });

  it('proxies exactly the 13 worker POST routes on /v1/* with 64k body cap and blocks internal routes', () => {
    expect(nginx).toContain('location = /metrics { return 404; }');
    expect(nginx).toContain('location = /internal { return 404; }');
    expect(nginx).toContain('location ^~ /internal/ { return 404; }');
    expect(nginx).toContain('location = /v1 { return 404; }');

    const v1BlockMatch = nginx.match(
      /location \^~ \/v1\/ \{\s*location ~ (\^\/v1\/\(([^)]+)\)\$) \{([\s\S]*?)\}\s*return 404;\s*\}/,
    );
    expect(v1BlockMatch).not.toBeNull();

    const workerRegex = new RegExp(v1BlockMatch![1]);
    const declaredAlternates = v1BlockMatch![2].split('|');
    const expectedWorkerRoutes = [
      '/v1/capacity',
      '/v1/resource-claim',
      '/v1/dispatch-ack',
      '/v1/start',
      '/v1/decline',
      '/v1/claim',
      '/v1/payload',
      '/v1/runner-payload',
      '/v1/renew',
      '/v1/complete',
      '/v1/enroll',
      '/v1/draft/enroll',
      '/v1/draft/plan',
    ];
    expect(declaredAlternates).toHaveLength(expectedWorkerRoutes.length);
    expect(new Set(declaredAlternates)).toEqual(
      new Set(expectedWorkerRoutes.map((route) => route.replace(/^\/v1\//, ''))),
    );

    for (const route of expectedWorkerRoutes) {
      expect(workerRegex.test(route), `expected worker proxy regex to match ${route}`).toBe(true);
    }

    for (const blocked of [
      '/v1',
      '/v1/',
      '/v1/enqueue',
      '/v1/enqueue-lean',
      '/v1/enqueue-runner',
      '/v1/status',
      '/v1/stats',
      '/v1/workers/unquarantine',
      '/v1/capacity/extra',
      '/v1/dispatch-ack/',
      '/v1/dispatch-ack/extra',
      '/v1/runner-payload/extra',
    ]) {
      expect(workerRegex.test(blocked), `expected ${blocked} NOT to match worker proxy regex`).toBe(false);
    }

    const innerBody = v1BlockMatch![3];
    expect(innerBody).toContain('if ($request_method != POST)');
    expect(innerBody).toContain('add_header Allow "POST" always;');
    expect(innerBody).toContain('return 405;');
    expect(innerBody).toContain('client_max_body_size 64k;');
    expect(innerBody).toContain('proxy_pass_request_headers on;');
    expect(innerBody).toContain('proxy_cache off;');
    expect(innerBody).toContain('proxy_intercept_errors off;');
    expect(innerBody).toContain('proxy_next_upstream off;');
    expect(innerBody).toContain('include snippets/proofmesh-verifier-worker.conf;');
  });
});
