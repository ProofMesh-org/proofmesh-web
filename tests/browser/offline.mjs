import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { realpath } from 'node:fs/promises';
import { request } from 'node:http';
import { createRequire } from 'node:module';
import { resolve, sep } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const dist = await realpath(process.env.PM_BROWSER_DIST || resolve(root, 'dist'));
assert.ok(existsSync(resolve(dist, 'index.html')), 'Build the web app before running browser tests');
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PM_PLAYWRIGHT_CORE
  ? resolve(process.env.PM_PLAYWRIGHT_CORE)
  : 'playwright-core');
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  /^(path|systemroot|windir|userprofile|localappdata|appdata|home|temp|tmp|tmpdir|lang|ld_library_path)$/i.test(key)));

let browser;
before(async () => {
  const executablePath = process.env.PM_CHROMIUM;
  browser = await chromium.launch({
    headless: true, env,
    ...(executablePath ? { executablePath } : { channel: 'chrome' }),
    args: ['--disable-background-networking', '--disable-sync', '--host-resolver-rules=MAP * ~NOTFOUND'],
  });
});
after(() => browser?.close());

// Each journey gets its own stateful mock, including when a write loses its reply.
async function mockOrigin(t) {
  const child = fork(resolve(root, 'mock/server.mjs'), ['--port', '0'], {
    cwd: root, execArgv: [], stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    env: { ...env, MOCK_HOST: '127.0.0.1', MOCK_GITHUB_MODE: 'disabled' },
  });
  const closed = once(child, 'close');
  t.after(async () => {
    if (child.exitCode == null && child.signalCode == null) child.kill();
    await closed;
  });
  const [{ port }] = await Promise.race([
    once(child, 'message', { signal: AbortSignal.timeout(8000) }),
    closed.then(() => { throw new Error('Mock exited before startup'); }),
  ]);
  assert.ok(Number.isInteger(port) && port > 0 && port <= 65535);
  return 'http://127.0.0.1:' + port;
}

// Use a direct loopback connection even when Node has a default HTTP proxy.
// node:http never follows redirects, and the browser gets JSON only.
async function mockReply(origin, req, headers) {
  const url = new URL(req.url());
  const call = request(origin, {
    path: url.pathname + url.search,
    method: req.method(), headers, agent: false, signal: AbortSignal.timeout(5000),
  });
  const response = once(call, 'response');
  call.end(req.postData() ?? undefined);
  const [incoming] = await response;
  let body = '';
  incoming.setEncoding('utf8');
  for await (const chunk of incoming) body += chunk;
  return { status: incoming.statusCode, json: JSON.parse(body) };
}

export function journey(name, run, { token = 'dev-prover', width = 1280, javaScriptEnabled = true } = {}) {
  test(name, { timeout: 30000 }, async (t) => {
    const origin = await mockOrigin(t);
    const storageState = { cookies: [], origins: [{ origin, localStorage: token ? [{
      name: 'proofmesh_token_' + encodeURIComponent(origin),
      value: JSON.stringify({ token, expiresAt: Date.now() + 3600000 }),
    }] : [] }] };
    const context = await browser.newContext({
      storageState, offline: true, serviceWorkers: 'block', reducedMotion: 'reduce', javaScriptEnabled,
      viewport: { width, height: 840 }, locale: 'zh-CN',
    });
    t.after(() => context.close());
    const page = await context.newPage();
    page.setDefaultTimeout(6000);
    const errors = [];
    const state = { page, go: (path) => page.goto(origin + path), writes: [], transform: null };
    page.on('pageerror', () => errors.push('page error'));
    await context.routeWebSocket('**/*', (socket) => socket.close());
    await context.route('**/*', async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.origin !== origin) return route.abort('blockedbyclient');
      try {
        const path = url.pathname;
        const method = req.method();
        if (!path.startsWith('/api/') && path !== '/mcp') {
          const relative = req.isNavigationRequest() ? 'index.html' : decodeURIComponent(path.slice(1));
          const asset = resolve(dist, relative);
          if (method !== 'GET' || !asset.startsWith(dist + sep)) throw new Error('Unexpected asset');
          const file = await realpath(asset);
          if (!file.startsWith(dist + sep)) throw new Error('Asset outside build directory');
          return await route.fulfill({ path: file });
        }

        // Never forward browser cookies, arbitrary credentials, or redirects.
        const authorization = req.headers().authorization;
        const headers = { 'Content-Type': 'application/json' };
        if (authorization) {
          if (!/^Bearer (dev-prover|dev-admin|invalid-test)$/.test(authorization)) throw new Error('Unexpected token');
          headers.authorization = authorization;
        }
        if (method !== 'GET') {
          const body = req.postDataJSON();
          if (method !== 'POST' || !(path === '/api/me/agents/revoke' ||
            (path === '/mcp' && body.params?.name === 'submit_proof' && body.params.arguments?.mode === 'draft'))) {
            throw new Error('Unexpected write');
          }
          state.writes.push({ path, body });
        }
        const reply = await mockReply(origin, req, headers);
        await state.transform?.({ url, method, reply });
        if (reply.drop) return route.abort('failed');
        return await route.fulfill(reply);
      } catch (error) {
        if (!page.isClosed()) errors.push('offline route ' + error.name);
        await route.abort().catch(() => {});
      }
    });
    await run(state);
    assert.deepEqual(errors, []);
  });
}
