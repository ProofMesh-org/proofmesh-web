#!/usr/bin/env node
/**
 * Real-browser cross-version regression runner for Issue #291.
 *
 * Uses zero extra npm dependencies: boots `mock/server.mjs` and `vite preview`
 * on ephemeral loopback ports, drives headless Chrome/Chromium via raw CDP over
 * Node 22 built-in WebSocket, and verifies:
 *   - Zero uncaught JS exceptions across key desktop (1440x900) and mobile (390x844) routes
 *   - Mobile 390px zero horizontal overflow (`scrollWidth <= innerWidth + 1`) across
 *     Home, Join, Monitor, Tasks, Workbench, Deep Proof Tree, Account, and Admin
 *   - Admin console access/overview/config controls & danger styling
 *   - Long-list default 10-row paging & numeric page-size input
 *   - First-time onboarding wizard platform tabs, 4-step sequence & AI install prompt
 *
 * Usage:
 *   npm run build && node scripts/check_291_regression_browser.mjs [--shots-dir <dir>]
 */

import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function parseArgs(argv) {
  const idx = argv.indexOf('--shots-dir');
  return {
    shotsDir: idx >= 0 && argv[idx + 1] ? resolve(argv[idx + 1]) : null,
  };
}

function findChromeBinary() {
  const candidates = [
    process.env.CHROME_BIN,
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].filter(Boolean);
  for (const bin of candidates) {
    if (existsSync(bin)) return bin;
  }
  throw new Error('No headless Chrome/Chromium binary found (set CHROME_BIN to override).');
}

async function freePort() {
  return new Promise((resolvePort, reject) => {
    const srv = createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => resolvePort(port));
    });
  });
}

async function waitForHttp(url, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok || res.status < 500) return;
    } catch {
      /* server still booting */
    }
    await delay(200);
  }
  throw new Error(`Timed out waiting for ${url}`);
}

class CdpSession {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.nextId = 1;
    this.pending = new Map();
    this.exceptions = [];
  }

  async connect() {
    await new Promise((resolveOpen, rejectOpen) => {
      this.ws.addEventListener('open', resolveOpen, { once: true });
      this.ws.addEventListener('error', (err) => rejectOpen(new Error(String(err.message || err))), { once: true });
    });
    this.ws.addEventListener('message', (event) => {
      const msg = JSON.parse(String(event.data));
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve: res, reject: rej } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) rej(new Error(`CDP ${msg.error.code}: ${msg.error.message}`));
        else res(msg.result);
      } else if (msg.method === 'Runtime.exceptionThrown') {
        const details = msg.params?.exceptionDetails;
        const text = details?.exception?.description || details?.text || 'Uncaught exception';
        this.exceptions.push(text);
      }
    });
    await this.send('Page.enable');
    await this.send('Runtime.enable');
    await this.send('DOM.enable');
  }

  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolveCmd, rejectCmd) => {
      this.pending.set(id, { resolve: resolveCmd, reject: rejectCmd });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async setViewport(width, height, mobile = false) {
    await this.send('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor: mobile ? 2 : 1,
      mobile,
    });
  }

  async evalJson(expression) {
    const result = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text || 'Eval failed');
    }
    return result.result?.value;
  }

  async goto(url, waitExpression) {
    await this.send('Page.navigate', { url });
    const deadline = Date.now() + 12_000;
    while (Date.now() < deadline) {
      await delay(250);
      const ready = await this.evalJson(waitExpression);
      if (ready) return;
    }
    throw new Error(`Timed out waiting for ready condition on ${url}`);
  }

  async screenshot(filePath) {
    const { data } = await this.send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(filePath, Buffer.from(data, 'base64'));
  }

  close() {
    try {
      this.ws.close();
    } catch {
      /* ignore */
    }
  }
}

async function run() {
  const { shotsDir } = parseArgs(process.argv.slice(2));
  if (!existsSync(resolve(ROOT, 'dist', 'index.html'))) {
    throw new Error('dist/index.html missing — run `npm run build` first.');
  }
  if (shotsDir) mkdirSync(shotsDir, { recursive: true });

  const chromeBin = findChromeBinary();
  const mockPort = await freePort();
  const webPort = await freePort();
  const cdpPort = await freePort();
  const origin = `http://127.0.0.1:${webPort}`;

  const mock = spawn(process.execPath, ['mock/server.mjs', '--port', String(mockPort)], {
    cwd: ROOT,
    env: { ...process.env, MOCK_HOST: '127.0.0.1', MOCK_TOKENLESS_WORKBENCH: '1' },
    stdio: 'ignore',
  });
  const preview = spawn(
    'npx',
    ['vite', 'preview', '--host', '127.0.0.1', '--port', String(webPort), '--strictPort'],
    {
      cwd: ROOT,
      env: { ...process.env, VITE_API_TARGET: `http://127.0.0.1:${mockPort}` },
      stdio: 'ignore',
    },
  );
  const chrome = spawn(
    chromeBin,
    [
      '--headless=new',
      '--no-sandbox',
      '--disable-gpu',
      '--hide-scrollbars',
      `--remote-debugging-port=${cdpPort}`,
      '--window-size=1440,900',
      'about:blank',
    ],
    { stdio: 'ignore' },
  );

  let cdp = null;
  try {
    await waitForHttp(`http://127.0.0.1:${mockPort}/api/runtime`);
    await waitForHttp(`${origin}/`);
    await waitForHttp(`http://127.0.0.1:${cdpPort}/json/list`);

    const targets = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
    const pageTarget = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
    if (!pageTarget) throw new Error('Could not find CDP page target');

    cdp = new CdpSession(pageTarget.webSocketDebuggerUrl);
    await cdp.connect();

    const results = [];

    // Seed dev-admin token in localStorage for authenticated admin/account/workbench routes
    await cdp.goto(`${origin}/`, `Boolean(document.querySelector('h1'))`);
    const storageKey = `proofmesh_token_${encodeURIComponent(origin)}`;
    const tokenPayload = JSON.stringify({ token: 'dev-admin', expiresAt: Date.now() + 3600_000 });
    await cdp.evalJson(`localStorage.setItem(${JSON.stringify(storageKey)}, ${JSON.stringify(tokenPayload)})`);

    const routeChecks = [
      {
        name: 'home',
        path: '/',
        ready: `Boolean(document.querySelector('.join-card .install-command'))`,
        assert: `({ hasH1: Boolean(document.querySelector('h1')), hasCommand: Boolean(document.querySelector('.install-command')?.textContent?.includes('install')) })`,
      },
      {
        name: 'join-onboarding',
        path: '/join',
        ready: `document.querySelectorAll('.step-item').length >= 4 && Boolean(document.querySelector('.join-prompt-preview'))`,
        assert: `({ steps: document.querySelectorAll('.step-item').length, hasAiPrompt: Boolean(document.querySelector('.join-prompt-preview')?.textContent?.includes('请勿读取或打印任何令牌')), platforms: document.querySelectorAll('[role="tab"]').length })`,
      },
      {
        name: 'workbench-directory',
        path: '/workbench',
        ready: `document.querySelectorAll('.wb-task-item').length > 0 && Boolean(document.querySelector('input.pager-size-input'))`,
        assert: `({ cards: document.querySelectorAll('.wb-task-item').length, defaultPageSize: document.querySelector('input.pager-size-input')?.value ?? null })`,
      },
      {
        name: 'monitor-tasks-table',
        path: '/monitor?tab=tasks',
        ready: `document.querySelectorAll('table tbody tr').length > 0 && Boolean(document.querySelector('input.pager-size-input'))`,
        assert: `({ rows: document.querySelectorAll('table tbody tr').length, defaultPageSize: document.querySelector('input.pager-size-input')?.value ?? null })`,
      },
      {
        name: 'workbench-deep-tree',
        path: '/workbench/L-deep-tree-069',
        ready: `document.querySelectorAll('.wb-tree-row').length > 0`,
        assert: `({ treeRows: document.querySelectorAll('.wb-tree-row').length, hasOverflowBadge: Boolean(document.querySelector('.wb-depth-badge')) })`,
      },
      {
        name: 'account',
        path: '/account',
        ready: `Boolean(document.querySelector('h1')?.textContent?.includes('个人中心')) && Boolean(document.querySelector('.account'))`,
        assert: `({ heading: document.querySelector('h1')?.textContent?.trim() ?? '', hasPatSection: Boolean(document.body.textContent?.includes('个人访问令牌')) })`,
      },
      {
        name: 'admin-overview',
        path: '/admin',
        ready: `Boolean(document.querySelector('button.button-danger'))`,
        assert: `({ hasDangerMaintBtn: Boolean(document.querySelector('button.button-danger')?.textContent?.includes('维护模式')) })`,
      },
      {
        name: 'admin-access',
        path: '/admin?tab=access',
        ready: `Boolean(document.body.textContent?.includes('成员令牌')) && document.querySelectorAll('table tbody tr').length > 0`,
        assert: `({ tokenRows: document.querySelectorAll('table tbody tr').length, hasRoleSelect: Boolean(document.querySelector('select')) })`,
      },
      {
        name: 'admin-config',
        path: '/admin?tab=config',
        ready: `document.querySelectorAll('.admin-help-btn').length > 0`,
        assert: `({ helpButtons: document.querySelectorAll('.admin-help-btn').length })`,
      },
    ];

    for (const viewport of [
      { label: 'desktop', width: 1440, height: 900, mobile: false },
      { label: 'mobile', width: 390, height: 844, mobile: true },
    ]) {
      await cdp.setViewport(viewport.width, viewport.height, viewport.mobile);
      for (const check of routeChecks) {
        await cdp.goto(`${origin}${check.path}`, check.ready);
        await delay(250);
        const metrics = await cdp.evalJson(`(() => {
          const doc = document.documentElement;
          return {
            scrollWidth: doc.scrollWidth,
            innerWidth: window.innerWidth,
            overflowPx: Math.max(0, doc.scrollWidth - window.innerWidth),
            details: ${check.assert},
          };
        })()`);

        if (shotsDir) {
          await cdp.screenshot(resolve(shotsDir, `${check.name}-${viewport.label}.png`));
        }

        const ok = metrics.overflowPx <= 1;
        results.push({ route: check.path, name: check.name, viewport: viewport.label, ok, ...metrics });
        if (!ok) {
          throw new Error(
            `Horizontal overflow on ${check.path} (${viewport.label}): scrollWidth=${metrics.scrollWidth} > innerWidth=${metrics.innerWidth}`,
          );
        }
      }
    }

    if (cdp.exceptions.length > 0) {
      throw new Error(`Uncaught browser exceptions detected:\n${cdp.exceptions.join('\n')}`);
    }

    // Specific #291 invariants check
    const wbDesktop = results.find((r) => r.name === 'workbench-directory' && r.viewport === 'desktop');
    if (!wbDesktop || wbDesktop.details.defaultPageSize !== '10' || wbDesktop.details.cards > 10) {
      throw new Error(`Expected default 10 cards/page on /workbench, got: ${JSON.stringify(wbDesktop?.details)}`);
    }
    const tasksDesktop = results.find((r) => r.name === 'monitor-tasks-table' && r.viewport === 'desktop');
    if (!tasksDesktop || tasksDesktop.details.defaultPageSize !== '10' || tasksDesktop.details.rows > 10) {
      throw new Error(`Expected default 10 rows/page on /monitor?tab=tasks, got: ${JSON.stringify(tasksDesktop?.details)}`);
    }
    const joinDesktop = results.find((r) => r.name === 'join-onboarding' && r.viewport === 'desktop');
    if (!joinDesktop || joinDesktop.details.steps < 4 || !joinDesktop.details.hasAiPrompt) {
      throw new Error(`Onboarding checklist failed on /join: ${JSON.stringify(joinDesktop?.details)}`);
    }

    console.log(JSON.stringify({ ok: true, checked: results.length, exceptions: 0, results }, null, 2));
  } finally {
    cdp?.close();
    chrome.kill();
    preview.kill();
    mock.kill();
    await Promise.allSettled([once(chrome, 'exit'), once(preview, 'exit'), once(mock, 'exit')]);
  }
}

run().catch((error) => {
  console.error('[check_291_regression_browser] FAILED:', error?.stack || error);
  process.exit(1);
});
