import assert from 'node:assert/strict';
import { journey } from './offline.mjs';

const button = (root, name) => root.getByRole('button', { name, exact: true });
const task = '/workbench/L-task-001';
const panel = (page, name) => page.getByRole('region', { name, exact: true });
const proofRead = (url) => url.searchParams.get('include_proofs') === '1';

async function assertStartup(page) {
  const startup = page.locator('#pm-startup');
  await startup.getByRole('heading', { name: '页面还没加载完成' }).waitFor();
  assert.equal(await page.locator('#root:empty').count(), 1);
  assert.equal(await page.getByRole('main').count(), 1);
  const home = startup.getByRole('link', { name: '重新打开首页' });
  assert.equal(await home.getAttribute('href'), '/');
  const box = await home.boundingBox();
  assert.ok(box && box.x >= 0 && box.x + box.width <= page.viewportSize().width);
}

journey('A00 · the same fallback survives a slow entry until React paints', async ({ page, go }) => {
  const entry = Promise.withResolvers();
  await page.addInitScript(() => { document.cookie = 'proofmesh_theme=dark'; });
  await page.route(/\/assets\/index-[\w-]+\.js$/, async (route) => {
    await entry.promise;
    await route.fallback();
  });
  const opened = go('/account?fixture=slow#sample');
  try {
    await assertStartup(page);
    assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark');
  } finally {
    entry.resolve();
    await opened;
  }
  await page.getByRole('banner').waitFor();
  assert.equal(await page.locator('#pm-startup').count(), 0);
  assert.equal(await page.getByRole('main').count(), 1);
}, { width: 375 });

journey('A00 · missing assets leave a usable recovery link', async ({ page, go }) => {
  await page.route('**/assets/**', (route) => route.abort());
  await go('/account?fixture=offline#sample');
  await assertStartup(page);
}, { token: '', width: 320 });

journey('A00 · JavaScript disabled keeps the noscript guidance', async ({ page, go }) => {
  await go('/account?fixture=disabled#sample');
  await assertStartup(page);
  const guidance = page.locator('#pm-startup noscript > p');
  await guidance.waitFor({ state: 'visible' });
  assert.equal(await guidance.innerText(), '请先在浏览器中启用 JavaScript。');
}, { token: '', width: 375, javaScriptEnabled: false });

journey('A00 · a failed router mount does not leave an empty page', async ({ page, go }) => {
  // Fail browser history initialization during the first (empty) App commit.
  await page.addInitScript(() => {
    const failure = new Error('Synthetic history initialization failure');
    window.addEventListener('error', (event) => {
      if (event.error !== failure) return;
      event.preventDefault();
      document.documentElement.dataset.routerFailed = 'true';
    });
    Object.defineProperty(history, 'state', { get() { throw failure; } });
  });
  await go('/account?fixture=router#sample');
  await page.locator('html[data-router-failed]').waitFor();
  await assertStartup(page);
}, { token: '' });

async function assertNoProof(page) {
  const view = panel(page, '合并证明');
  assert.ok(!/syntheticMarker|Snapshot\.lean/.test(await page.locator('body').textContent()),
    'Old proof is still mounted');
  assert.equal(await view.getByRole('button', { name: /下载|复制|查看完整/ }).count(), 0,
    'Old export controls are still available');
}

for (const fault of ['403', 'omitted source', 'version mismatch']) {
  journey('A01 · retire proof and exports after ' + fault, async (s) => {
    const { go, page } = s;
    let fail = false;
    s.transform = ({ url, reply }) => {
      if (!url.searchParams.has('include_proofs')) return;
      const data = reply.json;
      data.module_name = 'Snapshot';
      if (!proofRead(url)) return;
      data.merged_source = '-- syntheticMarker';
      if (!fail) return;
      if (fault === '403') Object.assign(reply, { status: 403, json: { error: 'denied' } });
      else if (fault === 'omitted source') delete data.merged_source;
      else data.merge_version++;
    };
    await go(task + '?tab=merged');
    const view = panel(page, '合并证明');
    await button(view, '下载 .lean').waitFor();
    await view.getByText('Snapshot.lean').waitFor();
    assert.ok((await view.innerText()).includes('syntheticMarker'));
    fail = true;
    await button(view, '刷新').click();
    await view.getByText(fault === 'version mismatch' ? /版本.*不一致/ : /当前身份无权/).waitFor();
    await assertNoProof(page);
  }, { token: 'dev-admin' });
}

journey('A01 · a late read cannot restore another member’s proof', async (s) => {
  const { page, go } = s;
  const held = Promise.withResolvers();
  const release = Promise.withResolvers();
  let pause = false;
  s.transform = async ({ url, reply }) => {
    if (!proofRead(url) || !Object.hasOwn(reply.json, 'merged_source')) return;
    reply.json.merged_source = '-- syntheticMarker';
    if (pause) {
      held.resolve();
      await release.promise;
    }
  };
  await go(task + '?tab=merged');
  const view = panel(page, '合并证明');
  await button(view, '下载 .lean').waitFor();
  pause = true;
  await button(view, '刷新').click();
  await held.promise;
  await button(view, '读取中…').waitFor();
  await assertNoProof(page);
  await button(page, '退出').click();
  const banner = page.getByRole('banner');
  await button(banner, '令牌登录').click();
  await banner.getByLabel('成员令牌', { exact: true }).fill('dev-prover');
  await button(banner, '连接').click();
  await page.getByRole('link', { name: 'bob', exact: true }).waitFor();
  release.resolve();
  await view.getByText(/当前身份无权/).waitFor();
  await assertNoProof(page);
}, { token: 'dev-admin' });

const draftText = ['by exact aux', 'lemma aux : True := trivial', 'Mathlib'];
const draftFields = (view) => [/草稿 Lean/, /^辅助引理/, /^额外导入/].map((name) =>
  view.getByRole('textbox', { name }));

async function fillDraft(view) {
  for (const [index, field] of draftFields(view).entries()) await field.fill(draftText[index]);
}

async function assertDraft(view) {
  for (const [index, field] of draftFields(view).entries()) assert.equal(await field.inputValue(), draftText[index]);
}

journey('A02 · unresolved link stays inert until a deliberate selection', async (s) => {
  const { go, page, writes } = s;
  // The legacy mock omits this newer lease field. Preserve the seeded agent.
  s.transform = ({ url, reply }) => {
    if (url.searchParams.get('include_proofs') === '0') {
      reply.json.nodes.find((n) => n.node_id === 'child-3').draft_lease_matches = true;
    }
  };
  await go(task + '?tab=draft&node=removed');
  const view = panel(page, '草稿验证');
  const select = view.getByLabel(/目标节点/);
  const submit = button(view, '提交草稿验证');
  assert.equal(await select.inputValue(), 'removed');
  assert.equal(new URL(page.url()).searchParams.get('node'), 'removed');
  assert.match(await view.getByRole('alert').innerText(), /removed/);
  assert.ok(await submit.isDisabled());
  assert.equal(await button(view, '认领此节点').count(), 0);
  assert.equal(writes.length, 0);
  await select.selectOption('child-3');
  await view.getByText(/目标命题 · child-3/).waitFor();
  assert.equal(new URL(page.url()).searchParams.get('node'), 'child-3');
  assert.equal(await select.inputValue(), 'child-3');
  await fillDraft(view);
  await submit.click();
  await panel(page, '草稿验证结果').getByText('编译通过', { exact: true }).waitFor();
  assert.equal(writes.length, 1);
  const args = writes[0].body.params.arguments;
  assert.equal(args.node_id, 'child-3');
  assert.equal(args.lease_epoch, 1);
  assert.match(args.submission_id, /^[A-Za-z0-9._-]{1,96}$/);
  assert.deepEqual([args.proof_body, args.helpers, ...args.imports], draftText);
  await assertDraft(view);
});

journey('A03 · node, tab, Back and task switch retain each draft field', async ({ page, go, writes }) => {
  await go(task + '?tab=draft&node=child-1');
  const view = panel(page, '草稿验证');
  await fillDraft(view);
  const select = view.getByLabel(/目标节点/);
  await select.selectOption('child-2');
  for (const field of draftFields(view)) assert.equal(await field.inputValue(), '');
  await select.selectOption('child-1');
  const policy = page.getByRole('tab', { name: /提案与策略/ });
  await policy.click();
  const tags = page.getByLabel(/任务标签/);
  await tags.fill('local-edit');
  await page.goBack();
  await view.waitFor();
  await page.getByLabel('快速切换任务').selectOption('L-task-002');
  const dialog = page.getByRole('dialog');
  await dialog.getByText(/Lean 草稿.*策略/).waitFor();
  await button(dialog, '留在任务').click();
  await dialog.waitFor({ state: 'hidden' });
  assert.equal(new URL(page.url()).pathname, task);
  await assertDraft(view);
  await policy.click();
  assert.equal(await tags.inputValue(), 'local-edit');
  assert.equal(writes.length, 0);
}, { token: 'dev-admin' });

journey('A03 · a temporary 404 retires remote data without losing local edits', async (s) => {
  const { page, go, writes } = s;
  let denied = false;
  s.transform = ({ url, reply }) => {
    if (url.searchParams.get('include_proofs') !== '0') return;
    if (denied) Object.assign(reply, { status: 404, json: { error: 'unavailable' } });
    else reply.json.module_name = 'privateMarker';
  };
  await go(task + '?tab=draft&node=child-1');
  const view = panel(page, '草稿验证');
  await fillDraft(view);
  assert.match(await page.locator('body').innerText(), /privateMarker/);
  denied = true;
  await button(page, '刷新任务').click();
  const local = panel(page, '本地未保存内容');
  for (const text of draftText) assert.ok((await local.innerText()).includes(text));
  assert.doesNotMatch(await page.locator('body').innerText(), /privateMarker/);
  assert.equal(await button(page, '提交草稿验证').count(), 0);
  await button(page, '← 返回目录').click();
  await button(page.getByRole('dialog'), '留在任务').click();
  denied = false;
  await button(page, '重试').click();
  await assertDraft(view);
  assert.deepEqual(writes, []);
});

journey('A04 · activity is readable without retired slot controls', async ({ page, go, writes }) => {
  await go('/account');
  const report = page.getByRole('region', { name: '租约与 Agent 活动' });
  await report.getByText('child-3', { exact: true }).waitFor();
  assert.equal(await report.getByRole('button', { name: '撤销授权' }).count(), 2);
  assert.equal(await report.getByRole('spinbutton', { name: '并行 Prover 数量' }).count(), 0);
  assert.equal(await button(report, '全部停止').count(), 0);
  assert.deepEqual(writes, []);
});

for (const path of ['working', 'idle', 'Enter', 'offline', 'lost reply']) {
  journey('A04 · cancel and double-confirm one Agent revocation via ' + path, async (s) => {
    const { go, page, writes } = s;
    let target;
    let readBack = false;
    s.transform = ({ url, method, reply }) => {
      if (url.pathname === '/api/me/agents/revoke' && method === 'POST' && path === 'lost reply') reply.drop = true;
      if (url.pathname !== '/api/me/agents' || method !== 'GET') return;
      const agent = reply.json.agents[path === 'idle' ? 1 : 0];
      if (!writes.length) target = { agent_id: agent.agent_id, access_id: agent.access_id };
      else if (agent.access_id == null) readBack = true;
      if (path === 'offline') Object.assign(agent, { status: 'offline', node_id: null, solved_hour: 0 });
    };
    await go('/account');
    const report = page.getByRole('region', { name: '租约与 Agent 活动' });
    await report.getByRole('button', { name: '撤销授权' }).first().waitFor();
    if (path === 'offline') await report.getByRole('checkbox', { name: /显示仍有授权的离线/ }).check();
    const row = report.getByRole('row').filter({ hasText: target.agent_id });
    const revoke = button(row, '撤销授权');
    const submit = () => path === 'Enter' ? revoke.press('Enter') : revoke.click();
    await submit();
    const dialog = page.getByRole('dialog');
    assert.ok((await dialog.innerText()).includes(target.agent_id));
    assert.ok(!(await dialog.innerText()).includes(target.access_id));
    if (path === 'working') assert.match(await dialog.innerText(), /child-3/);
    await button(dialog, '取消').click();
    await dialog.waitFor({ state: 'hidden' });
    assert.equal(writes.length, 0);
    await submit();
    await button(dialog, '确认撤销').dblclick();
    await row.getByRole('button', { name: /撤销/ }).waitFor({ state: 'hidden' });
    assert.ok(readBack, 'Expected a fresh activity report after the write');
    assert.deepEqual(writes, [{ path: '/api/me/agents/revoke', body: target }]);
    assert.equal(await report.getByRole('button', { name: '撤销授权' }).count(), 1);
    if (path === 'lost reply') {
      assert.equal(await page.getByText(/已撤销 .* 的访问授权/).count(), 0);
      await page.getByText(/撤销结果待确认/).waitFor();
    }
  });
}

journey('B05 · token panel fits narrow viewports, returns focus and recovers from 401', async ({ page, go }) => {
  await go('/');
  const trigger = button(page, '令牌登录');
  const form = page.locator('#token-form');
  const input = page.getByLabel('成员令牌', { exact: true });
  const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth && scrollX === 0 &&
    Array.from(document.querySelectorAll('#token-form, #token-form input, #token-form button')).every((e) => {
      const { left, right } = e.getBoundingClientRect();
      return left >= 0 && right <= innerWidth;
    }));
  for (const width of [320, 360, 375, 390, 520, 768]) {
    await page.setViewportSize({ width, height: 780 });
    await trigger.click();
    await input.waitFor();
    assert.ok(await fits(), 'Panel overflow at ' + width);
    await page.keyboard.press('Escape');
    await form.waitFor({ state: 'hidden' });
    assert.ok(await trigger.evaluate((e) => document.activeElement === e));
    assert.ok(await fits(), 'Page shifted at ' + width);
  }
  await page.setViewportSize({ width: 320, height: 780 });
  await trigger.click();
  await input.fill('invalid-test');
  await input.press('Enter');
  await form.getByText(/令牌无效或已过期/).waitFor();
  assert.equal(await input.inputValue(), '');
  assert.ok(await fits());
  await input.fill('dev-prover');
  await button(form, '更换令牌').click();
  await page.getByRole('link', { name: 'bob', exact: true }).waitFor();
}, { token: null, width: 320 });
