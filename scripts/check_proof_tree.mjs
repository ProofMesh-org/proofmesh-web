// Read-only browser regression for the local proof-tree-1351.sql fixture.
// Use the same loopback Vite preview and temporary token as measure_proof_tree.mjs.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const { chromium } = createRequire(import.meta.url)('playwright-core');
const port = process.argv[2];
assert(/^\d+$/.test(port) && +port > 0 && +port < 65536);
const base = 'http://127.0.0.1:' + port;
const token = process.env.PROOFMESH_BENCH_TOKEN;
assert(token, 'Set the local synthetic Planner or Prover token');
const role = process.argv[3];
assert(['planner', 'prover'].includes(role), 'Pass the expected role: planner or prover');
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || '/usr/bin/chromium' });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 }, locale: 'zh-CN' });
  page.setDefaultTimeout(15000);
  const requests = [];
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== base || route.request().method() !== 'GET') return route.abort();
    if (url.pathname.startsWith('/api/tasks')) requests.push(url);
    return route.continue();
  });
  await page.addInitScript(({ token, base }) => {
    if (location.origin === base) localStorage.setItem('proofmesh_token_' + encodeURIComponent(base),
      JSON.stringify({ token, expiresAt: Date.now() + 3600000 }));
  }, { token, base });
  const button = (name, scope = page) => scope.getByRole('button', { name, exact: true });
  const pager = id => page.getByRole('group', { name: id ? id + ' 的子节点分页' : '搜索结果分页' });
  const at = (id, n, count) => pager(id).getByText('第 ' + n + ' 页 · 本页 ' + count + ' 条').waitFor();
  const next = id => button('下一页', pager(id)).click();
  const row = id => page.locator('.wb-tree-select').filter({ has: page.getByText(id, { exact: true }) });
  const url = base + '/workbench/T-1351';
  await page.goto(url);
  await at('root', 1, 50);
  assert.equal(await page.locator('.wb-tree-row').count(), 51);
  await next('root');
  await at('root', 2, 50);
  await next('root');
  await at('root', 3, 40);
  assert(await button('下一页', pager('root')).isDisabled());
  for (const n of [2, 1]) {
    await button('上一页', pager('root')).click();
    await at('root', n, 50);
  }
  await button('展开 b001 的子节点').click();
  await at('b001', 1, 50);
  await next('b001');
  await at('b001', 2, 50);
  const before = requests.length;
  await button('折叠 b001 的子节点').click();
  await button('展开 b001 的子节点').click();
  await at('b001', 2, 50);
  assert.equal(requests.length, before);
  await button('展开 b002 的子节点').click();
  await at('b002', 1, 50);
  await next('b002');
  await at('b002', 2, 50);
  await next('b002');
  await at('b002', 3, 31);
  await at('b001', 2, 50);
  await row('leaf8461').getByText('共享依赖').click();
  await page.locator('.wb-path-chain').getByText('b061', { exact: true }).waitFor();
  await page.getByRole('button', { name: /^OPEN/ }).click();
  for (let n = 1; n <= 4; n++) {
    await at('', n, n === 4 ? 5 : 50);
    if (n < 4) await next('');
  }
  await row('leaf8462').waitFor();
  await page.getByRole('searchbox').fill('DeepNeedle1351');
  await at('', 1, 1);
  await row('leaf8462').click();
  await button('leaf0001', page.locator('.wb-inspector')).waitFor();

  const paths = () => requests.filter(r => r.pathname.endsWith('/path')).length;
  const start = paths();
  await page.goto(url + '?node=leaf8462');
  const chain = page.locator('.wb-path-chain button');
  for (const n of [50, 100, 123]) {
    await chain.nth(n - 1).waitFor();
    assert.equal(await chain.count(), n);
    if (n < 123) await button('继续上溯').click();
  }
  assert.equal(paths() - start, 3);
  assert.equal(await chain.first().textContent(), 'root');
  assert.equal(await chain.last().textContent(), 'leaf8462');
  await button('leaf0001', page.locator('.wb-inspector')).click();
  await page.getByText('SYNTHETIC-DETAIL-ONLY', { exact: true }).waitFor();
  assert.equal(new URL(page.url()).searchParams.get('node'), 'leaf0001');
  assert(requests.every(r => r.pathname.startsWith('/api/tasks/T-1351/')));
  const merged = page.waitForResponse(r => {
    const url = new URL(r.url());
    return url.pathname === '/api/tasks/T-1351' && url.searchParams.get('include_proofs') === '1';
  });
  await page.getByRole('tab', { name: '合并证明' }).click();
  const response = await merged;
  assert.equal(response.status(), 200);
  const data = await response.json();
  assert.equal('merged_source' in data, role === 'planner');
  if (role === 'planner') {
    assert(data.merged_source.startsWith('SYNTHETIC-MERGED-ONLY'));
    await button('下载 .lean').waitFor();
  } else {
    await page.getByText('当前身份无权查看完整合并源码', { exact: true }).waitFor();
  }
  console.log(role, 'PASS: paging, collapse, shared parent, OPEN, full search, deep link, dependency, merged access');
} finally {
  await browser.close();
}
