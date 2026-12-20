/* Deployment contract: same-origin route split and the single URL seam. */

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { authAccountBypass } from '../src/api/proxy';

const root = join(__dirname, '..');

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? sourceFiles(path) : /\.(ts|tsx)$/.test(name) ? [path] : [];
  });
}

describe('GET/POST split on /auth/github/account', () => {
  it('serves the SPA for GET and proxies everything else to the Host in development', () => {
    expect(authAccountBypass({ method: 'GET', url: '/auth/github/account' })).toBe('/index.html');
    expect(authAccountBypass({ method: 'GET', url: '/auth/github/account?x=1' })).toBe('/index.html');
    expect(authAccountBypass({ method: 'POST', url: '/auth/github/account' })).toBeUndefined();
    expect(authAccountBypass({ method: 'GET', url: '/auth/github/start' })).toBeUndefined();
    expect(authAccountBypass({ method: 'GET', url: '/auth/github/callback?code=1' })).toBeUndefined();
  });

  it('keeps the same split in the nginx template', () => {
    const nginx = readFileSync(join(root, 'deploy', 'nginx.conf.example'), 'utf8');
    expect(nginx).toMatch(
      /location = \/auth\/github\/account \{\s*error_page 418 = @proofmesh_host;\s*if \(\$request_method = POST\) \{ return 418; \}\s*try_files \/index\.html =404;/,
    );
    expect(nginx).toContain('location ^~ /auth/github/ { include snippets/proofmesh-host.conf; }');
  });
});

describe('URL seam', () => {
  it('keeps every Host URL literal inside src/api/endpoints.ts', () => {
    const offenders = sourceFiles(join(root, 'src'))
      .filter((path) => !path.endsWith(join('api', 'endpoints.ts')) && !path.endsWith(join('api', 'proxy.ts')))
      .filter((path) => {
        const code = readFileSync(path, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
        return /['"`]\/(api|auth|mcp|install|client)\b/.test(code);
      })
      .map((path) => relative(root, path));
    expect(offenders).toEqual([]);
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

  it('covers every declared SPA route in src/App.tsx while rejecting unknown probe paths', () => {
    const appSource = readFileSync(join(root, 'src', 'App.tsx'), 'utf8');
    const declaredRoutes = Array.from(appSource.matchAll(/<Route\s+path="([^"]+)"/g), (m) => m[1])
      .filter((route) => route !== '*');
    expect(declaredRoutes.length).toBeGreaterThan(0);

    for (const route of declaredRoutes) {
      const sample = '/' + route.replace(/:[^/]+/g, 'sample-id');
      expect(matchesSpaAllowlist(sample), `expected nginx SPA allowlist to match ${sample} (from ${route})`).toBe(true);
    }

    for (const known of ['/', '/projects/', '/monitor/', '/account/', '/account/tokens', '/account/tokens/', '/workbench/L-task-001', '/projects/p1/work/w1', '/projects/p1/deliveries/d1', '/join/form/']) {
      expect(matchesSpaAllowlist(known), `expected ${known} to match SPA allowlist`).toBe(true);
    }

    for (const unknown of ['/openapi.json', '/docs', '/robots.txt', '/client/v3', '/spa/unknown', '/admin/unknown', '/account/unknown', '/projects/p1/unknown/x', '/api/openapi.json', '/monitor.json']) {
      expect(matchesSpaAllowlist(unknown), `expected ${unknown} NOT to fall back to SPA index.html`).toBe(false);
    }
  });

  it('ships a plain-text public/robots.txt and proxies OAuth discovery metadata to the Host', () => {
    const robots = readFileSync(join(root, 'public', 'robots.txt'), 'utf8');
    expect(robots).not.toMatch(/<!doctype|<html/i);
    expect(robots).toContain('User-agent: *');
    expect(robots).toContain('Disallow: /api/');
    expect(robots).toContain('Disallow: /admin');
    expect(nginx).toContain('location ^~ /.well-known/oauth-protected-resource { include snippets/proofmesh-host.conf; }');
    expect(nginx).toContain('location = /.well-known/oauth-authorization-server { include snippets/proofmesh-host.conf; }');
  });
});
