/**
 * Contract test for the standalone mock backend.
 *
 * It boots `mock/server.mjs` on an ephemeral port and asserts the response shapes
 * the React console reads. When the real Engine API changes, this test is the
 * quickest way to see which fields the frontend still depends on.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 8798;
const BASE = `http://127.0.0.1:${PORT}`;
/* BRK-5：另起一个 MOCK_LEGACY_HEALTH=1 的实例，验证旧 Host 响应形状仍可被覆盖。 */
const LEGACY_PORT = 8797;
const LEGACY_BASE = `http://127.0.0.1:${LEGACY_PORT}`;
let child;
let legacyChild;

async function waitForServer(base = BASE) {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try {
      const response = await fetch(`${base}/api/web/bootstrap`);
      if (response.ok) return;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('mock server did not start');
}

async function get(path, token = 'dev-admin') {
  const response = await fetch(BASE + path, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  return { status: response.status, headers: response.headers, body: await response.json() };
}

async function post(path, body, token = 'dev-admin') {
  const response = await fetch(BASE + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body ?? {}),
  });
  return { status: response.status, body: await response.json() };
}

before(async () => {
  child = spawn(process.execPath, ['mock/server.mjs', '--port', String(PORT)], {
    cwd: ROOT,
    stdio: 'ignore',
  });
  legacyChild = spawn(process.execPath, ['mock/server.mjs', '--port', String(LEGACY_PORT)], {
    cwd: ROOT,
    stdio: 'ignore',
    env: { ...process.env, MOCK_LEGACY_HEALTH: '1' },
  });
  await Promise.all([waitForServer(), waitForServer(LEGACY_BASE)]);
});

after(() => {
  child?.kill();
  legacyChild?.kill();
});

describe('bootstrap & public reads', () => {
  it('exposes the deployment flags the console needs', async () => {
    const { body } = await get('/api/web/bootstrap', null);
    for (const key of [
      'github_enabled',
      'github_username',
      'github_bound',
      'installer_origin',
      'remote_verifier',
      'tokenless_workbench',
      'metacognition',
      'admin_credential_configured',
    ]) {
      assert.ok(key in body, `missing ${key}`);
    }
    assert.equal(typeof body.remote_verifier, 'boolean');
    assert.ok(body.model_catalog?.tiers?.S?.models?.length);
  });

  it('serves the cluster snapshot with the fields renderLive reads', async () => {
    const { body } = await get('/api/cluster/live', null);
    for (const key of ['online', 'outcomes', 'runtime', 'tokens', 'leaderboards', 'recent_activity', 'tasks_summary', 'alerts', 'model_tiers_summary']) {
      assert.ok(key in body, `missing ${key}`);
    }
    assert.ok(body.online.role_counts.planner >= 0);
    assert.ok(body.leaderboards.members[0].self_reported_tokens >= 0);
    assert.ok(body.tasks_summary[0].task_id);
    assert.ok(Array.isArray(body.model_tiers_summary.sources));
  });

  it('supports conditional reads with ETag', async () => {
    // ETag 是响应体的 sha256，而 clusterSnapshot() 把秒级 now() 塞进
    // runtime.server_time：跨过整秒边界重取就会换 ETag（这不是 bug，真实 Host
    // 的 server_time 同样在动）。所以在同一秒内取一对重试几次，避免用例随机红。
    let reused = null;
    for (let attempt = 0; attempt < 5 && !reused; attempt += 1) {
      const first = await fetch(`${BASE}/api/cluster/live`);
      const etag = first.headers.get('etag');
      await first.arrayBuffer();
      assert.ok(etag, 'cluster/live must advertise an ETag');
      const second = await fetch(`${BASE}/api/cluster/live`, { headers: { 'If-None-Match': etag } });
      await second.arrayBuffer();
      if (second.status === 304) reused = second;
    }
    assert.ok(reused, 'a matching If-None-Match must answer 304');
  });

  it('never carries hardware in the anonymous cluster snapshot (HW-4)', async () => {
    // 红线回归：匿名大屏一个 hardware 字样都不能有。硬件是设备指纹，只能出现在
    // /api/verifiers（按 scope 裁剪）里，不能漏进公开快照。
    const response = await fetch(`${BASE}/api/cluster/live`);
    const raw = await response.text();
    assert.equal(response.status, 200);
    assert.ok(!raw.includes('hardware'), 'anonymous cluster snapshot leaked a hardware key');
    assert.ok(!raw.includes('hardware_at'), 'anonymous cluster snapshot leaked hardware_at');

    const snapshot = JSON.parse(raw);
    // 结构上也再查一遍：worker 明细挂在 leaderboards.verifiers，而不是
    // online.verifiers.workers（那个键不存在）。
    assert.ok(Array.isArray(snapshot.leaderboards?.verifiers));
    assert.ok(!('workers' in (snapshot.online?.verifiers ?? {})));
    for (const worker of snapshot.leaderboards.verifiers) {
      assert.ok(!('hardware' in worker), `${worker.worker_id} exposed hardware anonymously`);
      assert.ok(!('hardware_at' in worker), `${worker.worker_id} exposed hardware_at anonymously`);
    }
    // 匿名读不到受保护的 pool 端点。
    const denied = await get('/api/verifiers', null);
    assert.equal(denied.status, 401);
  });

  it('rejects protected reads without a token', async () => {
    const { status, body } = await get('/api/health', null);
    assert.equal(status, 401);
    assert.ok(body.error);
  });

  it('serves the BRK-5 approval flag and keeps the legacy switch', async () => {
    const current = await get('/api/health');
    assert.equal(current.status, 200);
    assert.equal(current.body.planner_can_approve_replan, true);
    assert.equal('allow_agent_approve_replan' in current.body, false);
    const prover = await get('/api/health', 'dev-prover');
    assert.equal(prover.body.planner_can_approve_replan, false);

    const legacyResponse = await fetch(`${LEGACY_BASE}/api/health`, {
      headers: { Authorization: 'Bearer dev-admin' },
    });
    const legacy = await legacyResponse.json();
    assert.equal(legacy.allow_agent_approve_replan, true);
    assert.equal('planner_can_approve_replan' in legacy, false);
  });

  it('returns the catalog for the tier guide', async () => {
    const { body } = await get('/api/models/tiers', null);
    assert.ok(body.labels.S);
    assert.ok(body.tiers.S.models.includes('gpt-6.2-astra'));
  });
});

describe('workbench reads', () => {
  it('lists tasks and a task detail with nodes and proposals', async () => {
    const list = await get('/api/tasks');
    assert.equal(list.status, 200);
    assert.ok(list.body.length > 20);
    const taskId = list.body[0].task_id;
    const detail = await get(`/api/tasks/${encodeURIComponent(taskId)}`);
    assert.equal(detail.status, 200);
    for (const key of ['nodes', 'pending_proposals', 'recent_notes', 'solvability', 'exploration', 'counts']) {
      assert.ok(key in detail.body, `missing ${key}`);
    }
    assert.ok(detail.body.nodes.some((node) => node.status === 'LEASED'));
  });

  it('serves merged proof, credits, runs, queue and pool', async () => {
    const merged = await get('/api/tasks/L-task-001/merged');
    assert.equal(merged.status, 200);
    assert.ok(merged.body.merged_source.includes('theorem') || merged.body.merged_source.includes('lemma'));
    const credits = await get('/api/tasks/L-task-001/credits');
    assert.ok(credits.body.attribution_markdown);
    const runs = await get('/api/tasks/L-task-001/verifications');
    assert.ok(Array.isArray(runs.body) && runs.body[0].duration_ms >= 0);
    const queue = await get('/api/dispatch/queue?model_id=gpt-6.2-astra&ready_only=true');
    assert.equal(queue.body.caller_tier, 'S');
    assert.ok(Array.isArray(queue.body.queue));
    const pool = await get('/api/verifiers');
    assert.ok(pool.body.workers.length > 0);
    // HW-5：节点详情要能拿到 hardware / hardware_at，同时保留一条老 Host 形态的节点
    // （没有 hardware 键）来演示整节隐藏。
    const detailed = pool.body.workers.find((worker) => worker.hardware);
    assert.ok(detailed, 'mock needs a worker with hardware for the node detail block');
    assert.equal(typeof detailed.hardware_at, 'number');
    assert.ok(detailed.hardware.memory.total_bytes > 0);
    assert.ok('memory_max_bytes' in detailed.hardware.container);
    assert.ok(
      pool.body.workers.some((worker) => !('hardware' in worker)),
      'mock keeps an old-Host worker without hardware',
    );
  });

  it('scopes node hardware to the caller like verifier_pool.hardware_visible', async () => {
    // 管理员看全部；成员只看自己节点的硬件；别人的节点连键都不发（不是 null）。
    const admin = await get('/api/verifiers');
    assert.deepEqual(
      admin.body.workers.map((worker) => (worker.hardware ? worker.worker_id : null)),
      ['worker-01', 'worker-02', null],
    );

    const own = await get('/api/verifiers', 'dev-verifier'); // vera 拥有 worker-01
    const byId = new Map(own.body.workers.map((worker) => [worker.worker_id, worker]));
    assert.ok(byId.get('worker-01').hardware, 'a member must still see their own hardware');
    assert.equal(typeof byId.get('worker-01').hardware_at, 'number');
    assert.ok(!('hardware' in byId.get('worker-02')), 'a member must not see another member hardware');
    assert.ok(!('hardware_at' in byId.get('worker-02')));

    const stranger = await get('/api/verifiers', 'dev-prover'); // bob 不拥有任何 worker
    assert.ok(stranger.body.workers.every((worker) => !('hardware' in worker)));
  });

  it('hides merged proofs from non-planners', async () => {
    const { status } = await get('/api/tasks/L-task-001/merged', 'dev-prover');
    assert.equal(status, 403);
  });

  it('accepts a guidance update and echoes the new value', async () => {
    const saved = await post('/api/tasks/L-task-001/nodes/child-1/guidance', { guidance: '先证小例' });
    assert.equal(saved.status, 200);
    assert.equal(saved.body.planner_guidance, '先证小例');
  });
});

describe('admin surface', () => {
  it('returns the admin overview for admins only', async () => {
    const denied = await get('/api/admin/overview', 'dev-prover');
    assert.equal(denied.status, 403);
    const { body } = await get('/api/admin/overview');
    for (const key of ['config', 'live', 'gateway', 'broadcasts', 'github']) assert.ok(key in body);
    assert.ok(Array.isArray(body.config.controls));
    assert.ok(body.config.goldbach_focus.candidates.length > 0);
    assert.ok(body.broadcasts.notices.length > 0);
    assert.ok(Array.isArray(body.live.workers));
    const checkedWorker = body.live.workers.find((worker) => Object.keys(worker.last_selfcheck?.checks ?? {}).length > 0);
    assert.ok(checkedWorker, 'admin overview needs a Worker selfcheck example');
    const check = Object.values(checkedWorker.last_selfcheck.checks)[0];
    for (const key of ['ok', 'execution_class', 'duration_ms', 'lean_version', 'image_id']) {
      assert.ok(key in check, `missing Worker selfcheck field ${key}`);
    }
  });

  it('reflects Worker cooldown changes in the admin overview', async () => {
    const set = await post('/api/admin/verifiers/cooldown', {
      worker_id: 'worker-01',
      duration_seconds: 600,
      reason: 'contract test',
    });
    assert.equal(set.status, 200);
    const cooling = (await get('/api/admin/overview')).body.live.workers.find((worker) => worker.worker_id === 'worker-01');
    assert.equal(cooling.health_status, 'COOLDOWN');
    assert.equal(cooling.cooldown_reason, 'MANUAL');
    assert.ok(cooling.cooldown_until > Math.floor(Date.now() / 1000));

    const cleared = await post('/api/admin/verifiers/cooldown', {
      worker_id: 'worker-01',
      duration_seconds: null,
      reason: 'contract test cleanup',
    });
    assert.equal(cleared.status, 200);
    const healthy = (await get('/api/admin/overview')).body.live.workers.find((worker) => worker.worker_id === 'worker-01');
    assert.equal(healthy.health_status, 'HEALTHY');
    assert.equal(healthy.cooldown_until, null);
    assert.equal(healthy.cooldown_reason, null);
  });

  it('applies a setting and reports the effective value', async () => {
    const result = await post('/api/admin/settings', { key: 'max_concurrency', expected: 4, value: 7 });
    assert.equal(result.status, 200);
    assert.equal(result.body.value, 7);
  });

  it('creates an invite and returns the redeem URL', async () => {
    const created = await post('/api/admin/invites', {
      role: 'prover',
      roles: ['prover'],
      max_uses: 5,
      expires_hours: 24,
      note: 'test',
    });
    assert.equal(created.status, 200);
    assert.ok(created.body.code);
    assert.ok(created.body.url.startsWith('/#invite?code='));
    const invites = await get('/api/admin/invites');
    assert.ok(invites.body.some((invite) => invite.invite_id === created.body.code));
  });

  it('redeems an invite into a token with roles', async () => {
    const redeemed = await post('/api/invites/redeem', { code: 'inv_alpha01', member_id: 'zoe', roles: ['prover'] }, null);
    assert.equal(redeemed.status, 200);
    assert.ok(redeemed.body.token);
    assert.deepEqual(redeemed.body.roles, ['prover']);
  });

  it('manages parallel agents', async () => {
    const report = await post('/api/me/agents', { count: 3 }, 'dev-prover');
    assert.equal(report.body.desired_count, 3);
    assert.ok(report.body.agents.length >= 1);
    const stopped = await post('/api/me/agents', { stop: [2] }, 'dev-prover');
    assert.ok(stopped.body.agents.every((agent) => agent.slot !== 2 || !agent.enabled));
  });
});

describe('mcp + github flows', () => {
  it('answers tools/call for verify_draft', async () => {
    const reply = await post('/mcp', {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'verify_draft', arguments: {} },
    });
    assert.equal(reply.status, 200);
    const payload = JSON.parse(reply.body.result.content[0].text);
    assert.equal(payload.ok, true);
  });

  it('serves the account summary and logout', async () => {
    const account = await post('/auth/github/account', {}, null);
    assert.equal(account.status, 200);
    for (const key of ['login', 'github_id', 'work', 'devices', 'roles']) assert.ok(key in account.body);
    const signedOut = await post('/auth/github/account', { mock_logout: true }, null);
    assert.equal(signedOut.status, 401);
    const session = await get('/auth/github/session', null);
    assert.deepEqual(session.body, { login: null, bound: false });
  });
});
