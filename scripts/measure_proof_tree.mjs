#!/usr/bin/env node
// Opt-in local benchmark for ProofMesh#1351. Start a production Web build with
// VITE_API_TARGET pointing at the fixture Host. See docs/PROOF_TREE_PAGING.md.
// Usage: node scripts/measure_proof_tree.mjs <legacy-vite-port> <paged-vite-port> [runs=5]
import assert from 'node:assert/strict';
import { createServer, get } from 'node:http';
import { createRequire } from 'node:module';
import { createGzip } from 'node:zlib';

const { chromium } = createRequire(import.meta.url)('playwright-core');
const [, , legacy, paged, runs = '5'] = process.argv;
const token = process.env.PROOFMESH_BENCH_TOKEN;
assert(token, 'Set PROOFMESH_BENCH_TOKEN to the synthetic Planner credential');
assert([legacy, paged].every(port => /^\d+$/.test(port) && port > 0 && port < 65536));
assert(Number.isSafeInteger(+runs) && +runs > 0 && +runs % 2 === 1);

// A loopback-only equivalent of the example proxy's /api/tasks* gzip path.
// Forward the actual Host responses. Do not synthesize API payloads.
async function startProxy(port) {
  const proxy = createServer((req, res) => {
    if (req.method !== 'GET') return res.writeHead(405).end();
    get({ hostname: '127.0.0.1', port, path: req.url, headers: req.headers }, (upstream) => {
      const headers = { ...upstream.headers };
      const compress = req.url.startsWith('/api/tasks') && !headers['content-encoding']
        && /\bgzip\b/.test(req.headers['accept-encoding'] ?? '');
      if (compress) {
        delete headers['content-length'];
        headers['content-encoding'] = 'gzip';
      }
      res.writeHead(upstream.statusCode, headers);
      (compress ? upstream.pipe(createGzip()) : upstream).pipe(res);
    }).on('error', () => res.destroy());
  });
  await new Promise(resolve => proxy.listen(0, '127.0.0.1', resolve));
  return proxy;
}

async function measure(browser, mode, proxy) {
  const base = 'http://127.0.0.1:' + proxy.address().port;
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 }, locale: 'zh-CN' });
  try {
    const cdp = await page.context().newCDPSession(page);
    const requests = new Map();
    const started = new Map();
    let totalWire = 0;
    await cdp.send('Network.enable');
    await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
    cdp.on('Network.requestWillBeSent', ({ requestId, request }) => {
      if (request.url.startsWith(base + '/')) started.set(requestId, new URL(request.url).pathname);
    });
    cdp.on('Network.responseReceived', ({ requestId, response }) => {
      const { origin, pathname, search } = new URL(response.url);
      if (origin === base && pathname.startsWith('/api/')) {
        requests.set(requestId, { path: pathname + search, status: response.status });
      }
    });
    cdp.on('Network.loadingFinished', ({ requestId, encodedDataLength }) => {
      if (started.has(requestId)) totalWire += encodedDataLength;
      const row = requests.get(requestId);
      if (row) row.wire = encodedDataLength;
    });
    await page.addInitScript(({ token, base }) => {
      if (location.origin !== base) return;
      localStorage.setItem('proofmesh_token_' + encodeURIComponent(base),
        JSON.stringify({ token, expiresAt: Date.now() + 3600000 }));
    }, { token, base });
    await page.goto(base + '/workbench/T-1351', { waitUntil: 'domcontentloaded' });
    const ready = await page.waitForFunction(() => {
      const child = document.querySelectorAll('.wb-tree-select')[1];
      if (!child || child.disabled || !child.textContent.includes('b001')) return false;
      const rect = child.getBoundingClientRect();
      if (!child.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2))) return false;
      // One more animation frame after the child is laid out and hit-testable.
      return new Promise(resolve => requestAnimationFrame(() => resolve(Math.round(performance.now()))));
    });
    const ms = await ready.jsonValue();
    // Include late effects (the old inspector fetches the root) outside the timer.
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(750);
    const resources = await page.evaluate(() => performance.getEntriesByType('resource')
      .filter(r => r.name.startsWith(location.origin + '/api/'))
      .map(r => ({ path: r.name.slice(location.origin.length), encoded: r.encodedBodySize, decoded: r.decodedBodySize })));
    const rows = [...requests.values()].map(r => {
      const index = resources.findIndex(s => s.path === r.path);
      assert(index >= 0, 'Missing Resource Timing entry for ' + r.path);
      return { ...r, ...resources.splice(index, 1)[0] };
    });
    assert.equal(resources.length, 0);
    assert.equal(rows.length, [...started.values()].filter(path => path.startsWith('/api/')).length);
    assert(rows.every(r => r.status === 200 && r.wire > 0 && r.decoded > 0));
    const tasks = rows.filter(r => r.path.startsWith('/api/tasks'));
    const count = await page.locator('.wb-tree-row').count();
    assert.equal(count, mode === 'legacy' ? 8723 : 51);
    if (mode === 'paged') {
      assert.equal(tasks.length, 2);
      assert(tasks.some(r => r.path === '/api/tasks/T-1351/tree'));
      assert(tasks.some(r => r.path.startsWith('/api/tasks/T-1351/nodes?')
        && new URL(r.path, base).searchParams.get('parent_node_id') === 'root'));
    } else {
      assert(tasks.some(r => r.path === '/api/tasks/T-1351?include_proofs=0'));
    }
    const sum = (set, key) => set.reduce((n, r) => n + r[key], 0);
    return { ms, count, total: started.size, totalWire, api: rows.length, tasks: tasks.length,
      taskWire: sum(tasks, 'wire'),
      taskEncoded: sum(tasks, 'encoded'), taskDecoded: sum(tasks, 'decoded'), apiWire: sum(rows, 'wire'), rows };
  } finally {
    await page.close();
  }
}

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || '/usr/bin/chromium' });
const proxies = { legacy: await startProxy(legacy), paged: await startProxy(paged) };
try {
  const samples = { legacy: [], paged: [] };
  for (let i = 0; i < +runs; i++) {
    for (const mode of i % 2 ? ['paged', 'legacy'] : ['legacy', 'paged']) {
      const sample = await measure(browser, mode, proxies[mode]);
      console.log(JSON.stringify({ mode, ...sample }));
      samples[mode].push(sample);
    }
  }
  for (const [mode, values] of Object.entries(samples)) {
    const median = key => values.map(s => s[key]).sort((a, b) => a - b)[Math.floor(values.length / 2)];
    const metrics = Object.keys(values[0]).filter(k => k !== 'rows');
    console.log(JSON.stringify({ mode, chromium: browser.version(), median: Object.fromEntries(metrics.map(k => [k, median(k)])) }));
  }
} finally {
  for (const proxy of Object.values(proxies)) proxy.close();
  await browser.close();
}
