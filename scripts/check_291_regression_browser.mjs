#!/usr/bin/env node
/**
 * Real-browser cross-version regression runner for Issue #291.
 *
 * Uses zero extra npm dependencies: boots `mock/server.mjs` and `vite preview`
 * on ephemeral loopback ports, drives headless Chrome/Chromium with an isolated
 * temporary `--user-data-dir` via raw CDP over Node 22 built-in WebSocket, and
 * verifies across both desktop (1440x900) and mobile (390x844) viewports:
 *   - Zero uncaught JS exceptions and zero horizontal overflow (`scrollWidth <= innerWidth + 1`)
 *   - Desktop & mobile default 10-row paging + live numeric page-size interaction on 390px
 *   - Account PAT section & deep proof tree rendering
 *   - Admin overview maintenance confirmation dialog (cancel closes dialog without changing
 *     maintenance state), access tab strict `verifier` role filter, and config tab clickable
 *     setting help disclosure
 *   - First-time onboarding platform tabs, 4-step sequence & safe AI install prompt
 *
 * Env:
 *   CHROME_BIN       Override headless Chrome/Chromium binary path
 *   PM_291_TMP_DIR   Base directory for isolated Chrome profile (defaults to os.tmpdir())
 *
 * Usage:
 *   npm run build && node scripts/check_291_regression_browser.mjs [--shots-dir <dir>]
 */

import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CDP_CMD_TIMEOUT_MS = 15_000;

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

function createIsolatedProfileDir() {
  const base = process.env.PM_291_TMP_DIR ? resolve(process.env.PM_291_TMP_DIR) : tmpdir();
  mkdirSync(base, { recursive: true });
  return mkdtempSync(join(base, 'pm-291-chrome-'));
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
      const res = await fetch(url, { signal: AbortSignal.timeout(2_000) });
      if (res.ok || res.status < 500) return;
    } catch {
      /* server still booting */
    }
    await delay(200);
  }
  throw new Error(`Timed out waiting for ${url}`);
}

function signalProcess(child, signal) {
  if (process.platform !== 'win32' && child.pid) {
    try {
      process.kill(-child.pid, signal);
      return true;
    } catch {
      /* fall through to direct child.kill */
    }
  }
  try {
    return child.kill(signal);
  } catch {
    return false;
  }
}

/** Terminate a child process (and its POSIX process group) without hanging if already exited. */
async function stopProcess(child, timeoutMs = 4_000) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, 'exit').catch(() => undefined);
  if (!signalProcess(child, 'SIGTERM')) return;
  let timer;
  const timedOut = await Promise.race([
    exited.then(() => false),
    new Promise((res) => {
      timer = setTimeout(() => res(true), timeoutMs);
    }),
  ]);
  clearTimeout(timer);
  if (timedOut && child.exitCode === null && child.signalCode === null) {
    signalProcess(child, 'SIGKILL');
    let killTimer;
    await Promise.race([
      exited,
      new Promise((res) => {
        killTimer = setTimeout(res, 1_500);
      }),
    ]);
    clearTimeout(killTimer);
  }
}

class CdpSession {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.nextId = 1;
    this.pending = new Map();
    this.exceptions = [];
    this.closed = false;
  }

  rejectAllPending(reason) {
    for (const { reject, timer } of this.pending.values()) {
      clearTimeout(timer);
      reject(reason);
    }
    this.pending.clear();
  }

  async connect(timeoutMs = CDP_CMD_TIMEOUT_MS) {
    let timer;
    await new Promise((resolveOpen, rejectOpen) => {
      timer = setTimeout(() => rejectOpen(new Error(`CDP WebSocket connect timed out after ${timeoutMs}ms`)), timeoutMs);
      this.ws.addEventListener(
        'open',
        () => {
          clearTimeout(timer);
          resolveOpen();
        },
        { once: true },
      );
      this.ws.addEventListener(
        'error',
        (err) => {
          clearTimeout(timer);
          rejectOpen(new Error(String(err.message || err)));
        },
        { once: true },
      );
    });
    this.ws.addEventListener('close', () => {
      this.closed = true;
      this.rejectAllPending(new Error('CDP WebSocket closed while command was in flight'));
    });
    this.ws.addEventListener('error', () => {
      this.rejectAllPending(new Error('CDP WebSocket error while command was in flight'));
    });
    this.ws.addEventListener('message', (event) => {
      const msg = JSON.parse(String(event.data));
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve: res, reject: rej, timer: cmdTimer } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        clearTimeout(cmdTimer);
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

  send(method, params = {}, timeoutMs = CDP_CMD_TIMEOUT_MS) {
    if (this.closed) {
      return Promise.reject(new Error(`CDP session already closed before ${method}`));
    }
    const id = this.nextId++;
    return new Promise((resolveCmd, rejectCmd) => {
      const timer = setTimeout(() => {
        if (this.pending.delete(id)) {
          rejectCmd(new Error(`CDP command ${method} timed out after ${timeoutMs}ms`));
        }
      }, timeoutMs);
      this.pending.set(id, { resolve: resolveCmd, reject: rejectCmd, timer });
      try {
        this.ws.send(JSON.stringify({ id, method, params }));
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        rejectCmd(err);
      }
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
      await delay(200);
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
    this.closed = true;
    this.rejectAllPending(new Error('CDP session closed'));
    try {
      this.ws.close();
    } catch {
      /* ignore */
    }
  }
}

function assertCondition(cond, message) {
  if (!cond) throw new Error(message);
}

async function run() {
  const { shotsDir } = parseArgs(process.argv.slice(2));
  if (!existsSync(resolve(ROOT, 'dist', 'index.html'))) {
    throw new Error('dist/index.html missing — run `npm run build` first.');
  }
  if (shotsDir) mkdirSync(shotsDir, { recursive: true });

  const chromeBin = findChromeBinary();
  const chromeProfileDir = createIsolatedProfileDir();
  const mockPort = await freePort();
  const webPort = await freePort();
  const cdpPort = await freePort();
  const origin = `http://127.0.0.1:${webPort}`;

  let mock = null;
  let preview = null;
  let chrome = null;
  let cdp = null;

  try {
    const posixDetached = process.platform !== 'win32';
    mock = spawn(process.execPath, ['mock/server.mjs', '--port', String(mockPort)], {
      cwd: ROOT,
      env: { ...process.env, MOCK_HOST: '127.0.0.1', MOCK_TOKENLESS_WORKBENCH: '1', MOCK_GITHUB_MODE: 'enabled' },
      detached: posixDetached,
      stdio: 'ignore',
    });
    preview = spawn(
      'npx',
      ['vite', 'preview', '--host', '127.0.0.1', '--port', String(webPort), '--strictPort'],
      {
        cwd: ROOT,
        env: { ...process.env, VITE_API_TARGET: `http://127.0.0.1:${mockPort}` },
        detached: posixDetached,
        stdio: 'ignore',
      },
    );
    chrome = spawn(
      chromeBin,
      [
        '--headless=new',
        '--no-sandbox',
        '--disable-gpu',
        '--hide-scrollbars',
        '--no-first-run',
        '--no-default-browser-check',
        `--user-data-dir=${chromeProfileDir}`,
        `--remote-debugging-port=${cdpPort}`,
        '--window-size=1440,900',
        'about:blank',
      ],
      { detached: posixDetached, stdio: 'ignore' },
    );

    await waitForHttp(`http://127.0.0.1:${mockPort}/api/runtime`);
    await waitForHttp(`${origin}/`);
    await waitForHttp(`http://127.0.0.1:${cdpPort}/json/list`);

    const targets = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`, { signal: AbortSignal.timeout(5_000) })).json();
    const pageTarget = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
    if (!pageTarget) throw new Error('Could not find CDP page target');

    cdp = new CdpSession(pageTarget.webSocketDebuggerUrl);
    await cdp.connect();

    const results = [];

    // Seed dev-admin token in isolated browser localStorage for authenticated admin/account/workbench checks
    await cdp.goto(`${origin}/`, `Boolean(document.querySelector('h1'))`);
    const storageKey = `proofmesh_token_${encodeURIComponent(origin)}`;
    const tokenPayload = JSON.stringify({ token: 'dev-admin', expiresAt: Date.now() + 3600_000 });
    await cdp.evalJson(`localStorage.setItem(${JSON.stringify(storageKey)}, ${JSON.stringify(tokenPayload)})`);

    async function readMockMaintenance() {
      const res = await fetch(`http://127.0.0.1:${mockPort}/api/admin/overview`, {
        headers: { Authorization: 'Bearer dev-admin' },
        signal: AbortSignal.timeout(5_000),
      });
      assertCondition(res.ok, `GET /api/admin/overview failed with status ${res.status}`);
      const payload = await res.json();
      return {
        enabled: payload?.maintenance?.enabled,
        updatedAt: payload?.maintenance?.updated_at,
      };
    }

    const routeChecks = [
      {
        name: 'home',
        path: '/',
        ready: `Boolean(document.querySelector('.join-card .install-command'))`,
        assert: `({ hasH1: Boolean(document.querySelector('h1')), hasCommand: Boolean(document.querySelector('.install-command')?.textContent?.includes('install')) })`,
        verify: (d, vp) => {
          assertCondition(d.hasH1 && d.hasCommand, `Home missing heading/command on ${vp}`);
        },
      },
      {
        name: 'join-onboarding',
        path: '/join',
        ready: `document.querySelectorAll('#quick-start .step-title').length >= 4 && Boolean(document.querySelector('.join-prompt-preview'))`,
        assert: `({ steps: document.querySelectorAll('#quick-start .step-title').length, hasAiPrompt: Boolean(document.querySelector('.join-prompt-preview')?.textContent?.includes('请勿读取或输出令牌或设备码')), platforms: document.querySelectorAll('#quick-start [role="tab"]').length })`,
        verify: (d, vp) => {
          assertCondition(d.steps >= 4 && d.platforms === 3 && d.hasAiPrompt, `Join onboarding incomplete on ${vp}: ${JSON.stringify(d)}`);
        },
      },
      {
        name: 'workbench-directory',
        path: '/workbench',
        ready: `document.querySelectorAll('.wb-task-item').length > 0 && Boolean(document.querySelector('input.pager-size-input'))`,
        assert: `({ cards: document.querySelectorAll('.wb-task-item').length, defaultPageSize: document.querySelector('input.pager-size-input')?.value ?? null })`,
        verify: (d, vp) => {
          assertCondition(d.defaultPageSize === '10' && d.cards > 0 && d.cards <= 10, `Expected <=10 cards (size=10) on /workbench (${vp}), got ${JSON.stringify(d)}`);
        },
      },
      {
        name: 'monitor-tasks-table',
        path: '/monitor?tab=tasks',
        ready: `document.querySelectorAll('table tbody tr').length > 0 && Boolean(document.querySelector('input.pager-size-input'))`,
        assert: `(() => {
          const input = document.querySelector('input.pager-size-input');
          const initialSize = input?.value ?? null;
          const initialRows = document.querySelectorAll('table tbody tr').length;
          return { initialRows, initialSize };
        })()`,
        interactive: async () => {
          // Verify live numeric page-size change (10 -> 5) works on both desktop and 390px mobile
          await cdp.evalJson(`(() => {
            const input = document.querySelector('input.pager-size-input');
            const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
            setter.call(input, '5');
            input.dispatchEvent(new Event('input', { bubbles: true }));
            input.dispatchEvent(new Event('change', { bubbles: true }));
            input.dispatchEvent(new Event('blur'));
          })()`);
          await delay(150);
          return cdp.evalJson(`({ resizedRows: document.querySelectorAll('table tbody tr').length })`);
        },
        verify: (d, vp) => {
          assertCondition(d.initialSize === '10' && d.initialRows > 0 && d.initialRows <= 10, `Expected default 10 rows on /monitor?tab=tasks (${vp}): ${JSON.stringify(d)}`);
          assertCondition(d.resizedRows === 5, `Expected 5 rows after numeric page-size change on /monitor?tab=tasks (${vp}): ${JSON.stringify(d)}`);
        },
      },
      {
        name: 'workbench-deep-tree',
        path: '/workbench/L-deep-tree-069',
        ready: `document.querySelectorAll('.wb-tree-row').length > 0`,
        assert: `({ treeRows: document.querySelectorAll('.wb-tree-row').length, hasDepthBadge: Boolean(document.querySelector('.wb-depth-badge')) })`,
        verify: (d, vp) => {
          assertCondition(d.treeRows > 0 && d.hasDepthBadge, `Deep proof tree missing rows/depth badge on ${vp}: ${JSON.stringify(d)}`);
        },
      },
      {
        name: 'account',
        path: '/account',
        ready: `Boolean(document.querySelector('h1')?.textContent?.includes('个人中心')) && Boolean(document.body.textContent?.includes('个人访问令牌'))`,
        assert: `({ heading: document.querySelector('h1')?.textContent?.trim() ?? '', hasPatSection: Boolean(document.body.textContent?.includes('个人访问令牌')) })`,
        verify: (d, vp) => {
          assertCondition(d.heading === '个人中心' && d.hasPatSection, `Account page missing PAT section on ${vp}: ${JSON.stringify(d)}`);
        },
      },
      {
        name: 'admin-overview',
        path: '/admin',
        ready: `Boolean(document.querySelector('section[aria-labelledby="admin-maint-heading"] button.button-danger'))`,
        assert: `(() => {
          const card = document.querySelector('section[aria-labelledby="admin-maint-heading"]');
          const btn = card?.querySelector('button.button-danger');
          const badge = card?.querySelector('.badge');
          return {
            hasMaintBtn: Boolean(btn?.textContent?.includes('维护模式')),
            maintBtnTextBefore: btn?.textContent?.trim() ?? '',
            maintBadgeBefore: badge?.textContent?.trim() ?? '',
          };
        })()`,
        interactive: async () => {
          // Open maintenance confirmation dialog, assert impact warning & cancel button exist,
          // then click cancel and assert the dialog closes without altering maintenance state.
          const maintApiBefore = await readMockMaintenance();
          await cdp.evalJson(`document.querySelector('section[aria-labelledby="admin-maint-heading"] button.button-danger')?.click()`);
          await delay(150);
          const opened = await cdp.evalJson(`(() => {
            const dlg = document.querySelector('[role="dialog"]');
            const hasImpactText = Boolean(dlg?.textContent?.includes('全站将暂停新任务派发与写操作'));
            const cancelBtn = Array.from(dlg?.querySelectorAll('button') ?? []).find((b) => b.textContent?.trim() === '取消');
            const hasCancelButton = Boolean(cancelBtn);
            if (cancelBtn) cancelBtn.click();
            return { dialogOpened: Boolean(dlg), hasImpactText, hasCancelButton };
          })()`);
          await delay(150);
          const afterUi = await cdp.evalJson(`(() => {
            const card = document.querySelector('section[aria-labelledby="admin-maint-heading"]');
            const btn = card?.querySelector('button');
            const badge = card?.querySelector('.badge');
            return {
              dialogClosed: document.querySelector('[role="dialog"]') === null,
              maintBtnTextAfter: btn?.textContent?.trim() ?? '',
              maintBtnStillDanger: Boolean(btn?.classList.contains('button-danger')),
              maintBadgeAfter: badge?.textContent?.trim() ?? '',
            };
          })()`);
          const maintApiAfter = await readMockMaintenance();
          return {
            ...opened,
            ...afterUi,
            maintApiBefore,
            maintApiAfter,
          };
        },
        verify: (d, vp) => {
          assertCondition(d.hasMaintBtn && d.dialogOpened && d.hasImpactText, `Admin maintenance danger confirm failed on ${vp}: ${JSON.stringify(d)}`);
          assertCondition(d.hasCancelButton, `Admin maintenance confirm dialog missing cancel button on ${vp}: ${JSON.stringify(d)}`);
          assertCondition(d.dialogClosed, `Admin maintenance confirm dialog stayed open after cancel on ${vp}: ${JSON.stringify(d)}`);
          const maintenanceUnchanged =
            d.maintApiBefore?.enabled === false &&
            d.maintApiAfter?.enabled === false &&
            d.maintApiAfter?.updatedAt === d.maintApiBefore?.updatedAt &&
            d.maintBadgeAfter === d.maintBadgeBefore &&
            d.maintBtnTextAfter === d.maintBtnTextBefore &&
            d.maintBtnStillDanger === true;
          assertCondition(maintenanceUnchanged, `Admin maintenance mode changed after cancel on ${vp}: ${JSON.stringify(d)}`);
        },
      },
      {
        name: 'admin-access',
        path: '/admin?tab=access',
        ready: `Array.from(document.querySelectorAll('table tbody tr')).some((tr) => !tr.classList.contains('data-table-skeleton') && !tr.querySelector('.empty')) && Boolean(document.querySelector('select[aria-label="按角色筛选令牌"]'))`,
        assert: `(() => {
          const dataRows = Array.from(document.querySelectorAll('table tbody tr')).filter(
            (tr) => !tr.classList.contains('data-table-skeleton') && !tr.querySelector('.empty'),
          );
          return {
            initialRows: dataRows.length,
            hasRoleSelect: Boolean(document.querySelector('select[aria-label="按角色筛选令牌"]')),
          };
        })()`,
        interactive: async () => {
          // Exercise strict `verifier` role filter: fail if target option is missing (no fallback),
          // and confirm filtered rows are non-empty, strictly fewer than before, and all match `verifier`.
          const targetRole = 'verifier';
          const applied = await cdp.evalJson(`(() => {
            const target = ${JSON.stringify(targetRole)};
            const sel = document.querySelector('select[aria-label="按角色筛选令牌"]');
            const options = Array.from(sel?.options ?? []).map((o) => o.value);
            const hasTargetRole = options.includes(target);
            if (sel && hasTargetRole) {
              const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
              setter.call(sel, target);
              sel.dispatchEvent(new Event('change', { bubbles: true }));
            }
            return { targetRole: target, hasTargetRole, options };
          })()`);
          await delay(150);
          const after = await cdp.evalJson(`(() => {
            const target = ${JSON.stringify(targetRole)};
            const sel = document.querySelector('select[aria-label="按角色筛选令牌"]');
            const dataRows = Array.from(document.querySelectorAll('table tbody tr')).filter(
              (tr) => !tr.classList.contains('data-table-skeleton') && !tr.querySelector('.empty'),
            );
            const rowRoles = dataRows.map((tr) => {
              const table = tr.closest('table');
              const headers = Array.from(table?.querySelectorAll('thead th') ?? []).map((th) => th.textContent?.trim() ?? '');
              const roleColIdx = headers.findIndex((h) => h.includes('角色'));
              const cell = tr.querySelectorAll('td')[roleColIdx >= 0 ? roleColIdx : 1];
              if (!cell) return [];
              return Array.from(cell.querySelectorAll('.badge')).map((el) => el.textContent?.trim() ?? '').filter(Boolean);
            });
            return {
              selectedValue: sel?.value ?? '',
              filteredRows: dataRows.length,
              rowRoles,
              allRowsMatchTargetRole: dataRows.length > 0 && rowRoles.every((roles) => roles.includes(target)),
            };
          })()`);
          return { ...applied, ...after };
        },
        verify: (d, vp) => {
          assertCondition(d.initialRows > 0 && d.hasRoleSelect, `Admin access controls incomplete on ${vp}: ${JSON.stringify(d)}`);
          assertCondition(d.hasTargetRole, `Admin access role filter missing required option "${d.targetRole}" on ${vp}: ${JSON.stringify(d)}`);
          assertCondition(d.selectedValue === d.targetRole, `Admin access role filter did not select "${d.targetRole}" on ${vp}: ${JSON.stringify(d)}`);
          assertCondition(d.filteredRows > 0, `Admin access role filter returned no rows for "${d.targetRole}" on ${vp}: ${JSON.stringify(d)}`);
          assertCondition(
            d.filteredRows < d.initialRows,
            `Admin access role filter did not narrow rows (${d.initialRows} -> ${d.filteredRows}) on ${vp}: ${JSON.stringify(d)}`,
          );
          assertCondition(
            d.allRowsMatchTargetRole,
            `Admin access role filter returned rows without "${d.targetRole}" role on ${vp}: ${JSON.stringify(d)}`,
          );
        },
      },
      {
        name: 'admin-config',
        path: '/admin?tab=config',
        ready: `document.querySelectorAll('.admin-help-btn').length > 0`,
        assert: `({ helpButtons: document.querySelectorAll('.admin-help-btn').length })`,
        interactive: async () => {
          // Toggle the first setting help button and confirm aria-expanded + note disclosure
          await cdp.evalJson(`document.querySelector('.admin-help-btn')?.click()`);
          await delay(100);
          return cdp.evalJson(`({ expanded: document.querySelector('.admin-help-btn')?.getAttribute('aria-expanded'), hasNote: Boolean(document.querySelector('.admin-help-box[role="note"]')) })`);
        },
        verify: (d, vp) => {
          assertCondition(d.helpButtons > 0 && d.expanded === 'true' && d.hasNote, `Admin config help disclosure failed on ${vp}: ${JSON.stringify(d)}`);
        },
      },
    ];

    for (const viewport of [
      { label: 'desktop', width: 1440, height: 900, mobile: false },
      { label: 'mobile', width: 390, height: 844, mobile: true },
    ]) {
      await cdp.setViewport(viewport.width, viewport.height, viewport.mobile);
      for (const check of routeChecks) {
        await cdp.goto(`${origin}${check.path}`, check.ready);
        await delay(200);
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

        if (check.interactive) {
          const extra = await check.interactive();
          Object.assign(metrics.details, extra);
        }

        assertCondition(
          metrics.overflowPx <= 1,
          `Horizontal overflow on ${check.path} (${viewport.label}): scrollWidth=${metrics.scrollWidth} > innerWidth=${metrics.innerWidth}`,
        );
        check.verify(metrics.details, viewport.label);
        results.push({ route: check.path, name: check.name, viewport: viewport.label, ok: true, ...metrics });
      }
    }

    assertCondition(cdp.exceptions.length === 0, `Uncaught browser exceptions detected:\n${cdp.exceptions.join('\n')}`);

    console.log(JSON.stringify({ ok: true, checked: results.length, exceptions: 0, results }, null, 2));
  } finally {
    cdp?.close();
    await Promise.allSettled([stopProcess(chrome), stopProcess(preview), stopProcess(mock)]);
    try {
      rmSync(chromeProfileDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 150 });
    } catch (cleanupErr) {
      console.warn(`[check_291_regression_browser] Warning: failed to remove ${chromeProfileDir}: ${cleanupErr?.message || cleanupErr}`);
    }
  }
}

run().catch((error) => {
  console.error('[check_291_regression_browser] FAILED:', error?.stack || error);
  process.exit(1);
});
