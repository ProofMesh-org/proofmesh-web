/**
 * Contract test for the standalone mock backend.
 *
 * It boots `mock/server.mjs` on an ephemeral port and asserts the response shapes
 * the React console reads. When the real Engine API changes, this test is the
 * quickest way to see which fields the frontend still depends on.
 */
import { createHash } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { fork, spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const suiteCleanups = [];
let base;
let legacyBase;

function startMockServer(extraEnv = {}, registerCleanup = (stop) => suiteCleanups.push(stop)) {
  const proc = fork(resolve(ROOT, 'mock/server.mjs'), ['--port', '0'], {
    cwd: ROOT,
    env: { ...process.env, ...extraEnv, MOCK_HOST: '127.0.0.1' },
    execArgv: [],
    stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
  });
  return mockServerOrigin(proc, registerCleanup);
}

async function mockServerOrigin(proc, registerCleanup) {
  const closed = new Promise((done) => {
    proc.once('close', (code, signal) => done({ code, signal }));
  });
  const stop = async () => {
    if (!proc.killed && proc.exitCode === null && proc.signalCode === null) proc.kill();
    await closed;
  };
  registerCleanup(stop);

  const startup = new AbortController();
  const signal = AbortSignal.any([startup.signal, AbortSignal.timeout(6_000)]);
  try {
    const [{ port }] = await Promise.race([
      once(proc, 'message', { signal }),
      closed.then(({ code, signal }) => {
        const reason = signal ? `signal ${signal}` : `exit code ${code}`;
        throw new Error(`child exited with ${reason} before publishing its listening port`);
      }),
    ]);
    assert.ok(Number.isInteger(port) && port > 0, 'mock must report its assigned port');
    return `http://127.0.0.1:${port}`;
  } catch (cause) {
    await stop();
    const reason = cause.name === 'AbortError' ? 'timed out waiting for a listening port' : cause.message;
    throw new Error(`Mock server startup failed: ${reason}`, { cause });
  } finally {
    startup.abort();
  }
}

async function get(path, token = 'dev-admin') {
  const response = await fetch(base + path, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  return { status: response.status, headers: response.headers, body: await response.json() };
}

async function post(path, body, token = 'dev-admin') {
  const response = await fetch(base + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body ?? {}),
  });
  return { status: response.status, body: await response.json() };
}

before(async () => {
  [base, legacyBase] = await Promise.all([startMockServer(), startMockServer({ MOCK_LEGACY_HEALTH: '1' })]);
});

after(async () => {
  await Promise.all(suiteCleanups.map((stop) => stop()));
});

it('reports a mock child exiting before it publishes its port', async (t) => {
  const proc = spawn(process.execPath, ['-e', 'process.exit(23)'], {
    stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
  });
  await assert.rejects(
    mockServerOrigin(proc, (stop) => t.after(stop)),
    /exit code 23 before publishing its listening port/,
  );
  assert.equal(proc.exitCode, 23);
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

  it('isolates the online count and omits unrequested dashboard sections', async () => {
    const badge = await get('/api/cluster/live?public=1&view=online', null);
    assert.deepEqual(Object.keys(badge.body), ['online']);
    assert.equal(typeof badge.body.online.total_nodes, 'number');
    assert.ok(!('provers' in badge.body.online));
    const slim = await get('/api/cluster/live?omit=tasks_summary%2Cleaderboards', null);
    assert.ok(!('tasks_summary' in slim.body));
    assert.ok(!('leaderboards' in slim.body));
    assert.ok(slim.body.runtime);
  });

  it('supports conditional reads with ETag', async () => {
    // ETag 是响应体的 sha256，而 clusterSnapshot() 把秒级 now() 塞进
    // runtime.server_time：跨过整秒边界重取就会换 ETag（这不是 bug，真实 Host
    // 的 server_time 同样在动）。所以在同一秒内取一对重试几次，避免用例随机红。
    let reused = null;
    for (let attempt = 0; attempt < 5 && !reused; attempt += 1) {
      const first = await fetch(`${base}/api/cluster/live`);
      const etag = first.headers.get('etag');
      await first.arrayBuffer();
      assert.ok(etag, 'cluster/live must advertise an ETag');
      const second = await fetch(`${base}/api/cluster/live`, { headers: { 'If-None-Match': etag } });
      await second.arrayBuffer();
      if (second.status === 304) reused = second;
    }
    assert.ok(reused, 'a matching If-None-Match must answer 304');
  });

  it('never carries hardware in the anonymous cluster snapshot (HW-4)', async () => {
    // 红线回归：匿名大屏一个 hardware 字样都不能有。硬件是设备指纹，只能出现在
    // /api/verifiers（按 scope 裁剪）里，不能漏进公开快照。
    const response = await fetch(`${base}/api/cluster/live`);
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
    /* 取值是部署级 replan_approval（Engine `server.py`: `replan_approval != "host"`），
       不是成员角色；#49 引入 MOCK_REPLAN_APPROVAL 后，默认 'planner' 部署对任何成员都为 true。 */
    const prover = await get('/api/health', 'dev-prover');
    assert.equal(prover.body.planner_can_approve_replan, true);
    assert.equal('allow_agent_approve_replan' in prover.body, false);

    const legacyResponse = await fetch(`${legacyBase}/api/health`, {
      headers: { Authorization: 'Bearer dev-admin' },
    });
    const legacy = await legacyResponse.json();
    assert.equal(legacy.allow_agent_approve_replan, true);
    assert.equal('planner_can_approve_replan' in legacy, false);
  });

  it('keeps the deployment-level switch behind the renamed field', async (t) => {
    /* MOCK_REPLAN_APPROVAL=host（审批在 Host 侧）时，新字段名同样要如实降为 false。 */
    const hostBase = await startMockServer({ MOCK_REPLAN_APPROVAL: 'host' }, (stop) => t.after(stop));
    const response = await fetch(`${hostBase}/api/health`, {
      headers: { Authorization: 'Bearer dev-admin' },
    });
    const body = await response.json();
    assert.equal(body.planner_can_approve_replan, false);
    assert.equal('allow_agent_approve_replan' in body, false);
  });

  it('returns the catalog for the tier guide', async () => {
    const { body } = await get('/api/models/tiers', null);
    assert.ok(body.labels.S);
    assert.ok(body.tiers.S.models.includes('gpt-6.2-astra'));
  });
});

describe('workbench reads', () => {
  it('returns public project summaries anonymously and a separate bench detail', async () => {
    const path = '/api/v4/projects';
    const anon = await get(path, null);
    assert.equal(anon.status, 200);
    assert.equal(anon.headers.get('vary'), 'Authorization, Cookie');
    const sample = { project_id: 'sample', owner_id: 'Plan', title: 'Synthetic', visibility: 'public' };
    const sampleSummary = anon.body.items.find((item) => item.project_id === 'sample');
    assert.deepEqual(sampleSummary, sample);
    assert.equal(anon.body.items.some((item) => item.project_id === 'hidden'), false);
    assert.ok(anon.body.items.every((item) => !('members' in item)));

    const detail = await get(path + '/sample', null);
    assert.equal(detail.status, 200);
    assert.equal(detail.body.project_id, 'sample');
    assert.equal(detail.body.visibility, 'public');
    assert.equal('members' in detail.body, false);
    assert.deepEqual(detail.body.benches.map((bench) => bench.bench_id), ['parity-725']);
    assert.equal(detail.body.benches[0].manifest_version, '0.1.0');
    assert.equal(detail.body.benches[0].revision, 1);
    assert.equal(detail.body.benches[0].manifest.schema_version, 1);
    assert.equal((await get(path + '/missing', null)).status, 404);
    assert.equal((await get(path + '/hidden', null)).body.error, 'project_resource_not_found');
  });

  it('serves separate work and review summaries without loading a delivery body', async () => {
    const base = '/api/v4/projects/sample';
    const work = base + '/work?claimable=true&limit=4';
    const inbox = base + '/deliveries?pending=true&limit=4';
    assert.equal((await get(work, null)).status, 200);
    assert.equal((await get(base + '/work?pending=true', null)).status, 400);
    assert.equal((await get('/api/v4/projects/absent/deliveries', null)).status, 404);
    assert.equal((await get(inbox + '&limit=8', null)).status, 400);
    const w = (await get(work, null)).body.items[0];
    assert.equal(w.work_id, 'probe-01');
    assert.equal(w.claimable, true);
    const allWork = await get(base + '/work', null);
    assert.deepEqual(allWork.body.items.map((item) => item.work_id), ['probe-01', 'probe-02']);
    assert.equal(allWork.body.items[1].claimable, false);
    const d = (await get(inbox, null)).body.items[0];
    assert.equal(d.delivery_id, 'delivery-01');
    assert.equal(d.review_status, 'pending');
    assert.equal(d.verification_status, 'unverified');
    assert.equal('content' in d, false);
    assert.deepEqual((await get(inbox + '&after=' + d.delivery_id)).body.items, []);
    const allDeliveries = await get(base + '/deliveries', null);
    assert.deepEqual(allDeliveries.body.items.map((item) => item.delivery_id), ['delivery-01']);
    assert.equal('content' in allDeliveries.body.items[0], false);

    const workDetail = await get(base + '/work/probe-01', null);
    assert.equal(workDetail.status, 200);
    assert.equal(workDetail.body.work_id, 'probe-01');
    assert.equal(workDetail.body.status, 'OPEN');
    assert.equal(workDetail.body.work_version, 1);
    assert.ok(Array.isArray(workDetail.body.events) && workDetail.body.events.length > 0);
    assert.equal(workDetail.body.verification_status, 'unverified');
    const deliveryDetail = await get(base + '/deliveries/delivery-01', null);
    assert.equal(deliveryDetail.status, 200);
    assert.equal(deliveryDetail.body.delivery_id, 'delivery-01');
    assert.equal(deliveryDetail.body.review_status, 'pending');
    assert.equal(deliveryDetail.body.verification_status, 'unverified');
    assert.ok(deliveryDetail.body.content.includes('样本间距复查报告'));
    assert.equal(deliveryDetail.body.content_sha256, 'a'.repeat(64));
    assert.equal((await get(base + '/deliveries/missing', null)).status, 404);
    assert.equal((await get(base + '/work/missing', null)).status, 404);
  });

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
    assert.ok(
      !body.config.controls.some((control) => control.key === 'advanced_worker_overrides'),
      'the retired member override control must not be advertised by the Host-shaped mock',
    );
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
    // Host: 201 + CreatedInvite (InviteRecord flattened + one-time `code`) + `/join#invite` URL.
    assert.equal(created.status, 201);
    assert.ok(created.body.code);
    assert.ok(created.body.url.startsWith('/join#invite?code='));
    const invites = await get('/api/admin/invites');
    assert.ok(invites.body.some((invite) => invite.invite_id === created.body.invite_id));
  });

  it('redeems an invite into a token with roles', async () => {
    // Host: the secret invite code (not the invite_id) is redeemed, answering 201.
    const redeemed = await post('/api/invites/redeem', { code: 'pmi_mockalpha01', member_id: 'zoe', roles: ['prover'] }, null);
    assert.equal(redeemed.status, 201);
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

describe('itemized multi-role contract acceptance (#1)', () => {
  it('enforces anonymous, verifier, prover, planner, and admin permission matrix across core endpoints', async () => {
    // §1 public vs protected reads
    assert.equal((await get('/api/runtime', null)).status, 200);
    assert.equal((await get('/api/site-notices', null)).status, 200);
    assert.equal((await get('/api/models/tiers', null)).status, 200);
    assert.equal((await get('/api/cluster/live?public=1', null)).status, 200);
    assert.equal((await get('/api/cluster/live?public=0', null)).status, 401);
    assert.equal((await get('/api/health', null)).status, 401);
    assert.equal((await get('/api/leaderboard', null)).status, 401);
    assert.equal((await get('/api/verifiers', null)).status, 401);

    // verifier role boundary (allowed on worker/health/live/verifiers, 403 on task/leaderboard/mcp/admin)
    assert.equal((await get('/api/health', 'dev-verifier')).status, 200);
    assert.equal((await get('/api/verifiers', 'dev-verifier')).status, 200);
    assert.equal((await get('/api/tasks', 'dev-verifier')).status, 403);
    assert.equal((await get('/api/leaderboard', 'dev-verifier')).status, 403);
    assert.equal((await get('/api/dispatch/queue', 'dev-verifier')).status, 403);
    assert.equal((await get('/api/me/agents', 'dev-verifier')).status, 403);
    assert.equal((await get('/api/admin/overview', 'dev-verifier')).status, 403);
    const verifierMcp = await post('/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'verify_draft', arguments: {} } }, 'dev-verifier');
    assert.equal(verifierMcp.body.error.code, -32003);

    // prover & planner cannot access admin endpoints (401 anonymous, 403 non-admin)
    for (const adminPath of ['/api/admin/overview', '/api/admin/invites', '/api/admin/tokens']) {
      assert.equal((await get(adminPath, null)).status, 401, `anonymous ${adminPath}`);
      assert.equal((await get(adminPath, 'dev-prover')).status, 403, `prover ${adminPath}`);
      assert.equal((await get(adminPath, 'dev-planner')).status, 403, `planner ${adminPath}`);
      assert.equal((await get(adminPath, 'dev-admin')).status, 200, `admin ${adminPath}`);
    }
  });

  it('persists workbench write operations across reload (policy, notes, routing, release, counterexample, proposal)', async () => {
    // Non-owner planner (lin) cannot mutate ada-owned L-task-001, but CAN mutate lin-owned L-task-002
    assert.equal((await post('/api/tasks/L-task-001/policy', { priority: 55 }, 'dev-planner')).status, 403);
    assert.equal((await post('/api/tasks/L-task-002/policy', { priority: 88, dispatch_enabled: false, exploration_enabled: false }, 'dev-planner')).status, 200);
    const reloadedTask2 = (await get('/api/tasks/L-task-002', 'dev-planner')).body;
    assert.equal(reloadedTask2.priority, 88);
    assert.equal(reloadedTask2.dispatch_enabled, false);
    assert.equal(reloadedTask2.exploration.enabled, false);

    // Prover can post non-broadcast notes (403 on planner_broadcast) and notes persist on reload
    assert.equal((await post('/api/tasks/L-task-001/notes', { kind: 'planner_broadcast', node_id: null, content: 'forbidden' }, 'dev-prover')).status, 403);
    assert.equal((await post('/api/tasks/L-task-001/notes', { kind: 'proof_idea', node_id: 'child-1', content: 'persisted proof note' }, 'dev-prover')).status, 200);
    const notesReloaded = (await get('/api/tasks/L-task-001', 'dev-prover')).body.recent_notes;
    assert.ok(notesReloaded.some((note) => note.content === 'persisted proof note'));

    // Node routing, release, counterexample review persist across reload
    assert.equal((await post('/api/tasks/L-task-001/nodes/child-1/routing', { difficulty: 'chore', min_tier: 'S' }, 'dev-admin')).status, 200);
    assert.equal((await post('/api/tasks/L-task-001/nodes/child-3/release', {}, 'dev-admin')).status, 200);
    assert.equal(
      (await post('/api/tasks/L-task-001/nodes/child-7/review-count-counterexample', { failure_id: 91, decision: 'confirm', review_note: 'verified n=8' }, 'dev-admin')).status,
      200,
    );
    const detailAfterNodes = (await get('/api/tasks/L-task-001', 'dev-admin')).body;
    const child1 = detailAfterNodes.nodes.find((node) => node.node_id === 'child-1');
    const child3 = detailAfterNodes.nodes.find((node) => node.node_id === 'child-3');
    const child7 = detailAfterNodes.nodes.find((node) => node.node_id === 'child-7');
    assert.equal(child1.difficulty, 'chore');
    assert.equal(child1.min_tier, 'S');
    assert.equal(child3.status, 'OPEN');
    assert.equal(child7.count_counterexamples[0].disposition, 'CONFIRMED');
    assert.equal(child7.count_counterexamples[0].review_note, 'verified n=8');

    // Proposal review persists and removes the reviewed proposal
    assert.equal((await post('/api/tasks/L-task-001/proposals/prop_77/review', { decision: 'reject', small_case: '', counterexample: 'n=7', review_note: 'edge case' }, 'dev-prover')).status, 403);
    assert.equal((await post('/api/tasks/L-task-001/proposals/prop_77/review', { decision: 'reject', small_case: '', counterexample: 'n=7', review_note: 'edge case' }, 'dev-admin')).status, 200);
    const detailAfterProposal = (await get('/api/tasks/L-task-001', 'dev-admin')).body;
    assert.equal(detailAfterProposal.pending_proposals.length, 0);
  });

  it('verifies exploration adoption and all 3 MCP tools (parameters, roles, state transitions)', async () => {
    // Missing/non-string agent_id rejected with JSON-RPC -32602
    const badAgent = await post('/mcp', {
      jsonrpc: '2.0',
      id: 10,
      method: 'tools/call',
      params: { name: 'review_exploration_candidate', arguments: { work_id: 12, candidate_id: 3, action: 'return', review_note: 'fix', agent_id: null } },
    }, 'dev-admin');
    assert.equal(badAgent.body.error.code, -32602);

    // Prover denied planner MCP tools (-32003)
    const proverReview = await post('/mcp', {
      jsonrpc: '2.0',
      id: 11,
      method: 'tools/call',
      params: { name: 'review_exploration_candidate', arguments: { work_id: 12, candidate_id: 3, action: 'return', review_note: 'fix', agent_id: 'bob' } },
    }, 'dev-prover');
    assert.equal(proverReview.body.error.code, -32003);

    // 1) review_exploration_candidate (return -> OPEN)
    const reviewed = await post('/mcp', {
      jsonrpc: '2.0',
      id: 12,
      method: 'tools/call',
      params: { name: 'review_exploration_candidate', arguments: { work_id: 13, candidate_id: 4, action: 'return', review_note: 'add base case', agent_id: 'lin' } },
    }, 'dev-planner');
    assert.equal(reviewed.body.result.isError, false);
    assert.equal(JSON.parse(reviewed.body.result.content[0].text).status, 'OPEN');

    // 2) apply_exploration_candidate via MCP (planner -> ADOPTED)
    const applied = await post('/mcp', {
      jsonrpc: '2.0',
      id: 13,
      method: 'tools/call',
      params: { name: 'apply_exploration_candidate', arguments: { work_id: 13, candidate_id: 4, agent_id: 'lin' } },
    }, 'dev-planner');
    assert.equal(applied.body.result.isError, false);
    assert.equal(JSON.parse(applied.body.result.content[0].text).status, 'ADOPTED');

    // 3) resolve_exploration via MCP (resolves obstacle decision and removes from pending decisions)
    const resolved = await post('/mcp', {
      jsonrpc: '2.0',
      id: 14,
      method: 'tools/call',
      params: { name: 'resolve_exploration', arguments: { decision_id: 22, resolution: 'switch proof direction', agent_id: 'lin' } },
    }, 'dev-planner');
    assert.equal(resolved.body.result.isError, false);
    assert.equal(JSON.parse(resolved.body.result.content[0].text).resolved_by, 'lin');
    const pendingAfterResolve = (await get('/api/tasks/L-task-002/explorations?decisions_only=true&limit=30&since_id=0', 'dev-planner')).body;
    assert.equal(pendingAfterResolve.decisions.length, 0);

    // 4) Admin REST adoption endpoint (prover 403, admin 200 -> ADOPTED)
    assert.equal((await post('/api/admin/explorations/12/candidates/3/adopt', {}, 'dev-prover')).status, 403);
    assert.equal((await post('/api/admin/explorations/12/candidates/3/adopt', {}, 'dev-admin')).status, 200);
    const expAfterAdopt = (await get('/api/tasks/L-task-001/explorations?limit=30&after_work_id=0', 'dev-admin')).body;
    assert.equal(expAfterAdopt.orders.find((order) => order.work_id === 12).status, 'ADOPTED');
  });

  it('verifies admin mutations (notice publish+revoke, invite/token revoke+trust, settings 409, reload, github actions)', async () => {
    // Publish & revoke notice
    const published = await post('/api/admin/notices', { audience: 'human', public: true, level: 'warning', action: 'inform', body: 'acceptance notice', request_key: 'rk-1' }, 'dev-admin');
    assert.equal(published.status, 200);
    const revoked = await post('/api/admin/notices/revoke', { notice_id: published.body.id }, 'dev-admin');
    assert.equal(revoked.status, 200);
    const siteNotices = (await get('/api/site-notices', null)).body;
    assert.equal(siteNotices.notices.some((item) => item.id === published.body.id), false);

    // Token trust & revoke + invite revoke
    assert.equal((await post('/api/admin/tokens/tok_dyn2/trust', { trusted: true }, 'dev-admin')).status, 200);
    assert.equal((await post('/api/admin/tokens/tok_dyn2/revoke', {}, 'dev-admin')).status, 200);
    const tokens = (await get('/api/admin/tokens', 'dev-admin')).body;
    const tok = tokens.find((item) => item.token_id === 'tok_dyn2');
    assert.equal(tok.active, false);
    assert.ok(tok.roles.includes('trusted_verifier'));

    assert.equal((await post('/api/admin/invites/inv_beta02/revoke', {}, 'dev-admin')).status, 200);
    const invites = (await get('/api/admin/invites', 'dev-admin')).body;
    const beta = invites.find((item) => item.invite_id === 'inv_beta02');
    assert.equal(beta.active, false);
    assert.ok(beta.revoked_at > 0);

    // Optimistic concurrency 409 on stale expected setting
    assert.equal((await post('/api/admin/settings', { key: 'max_concurrency', expected: 999, value: 8 }, 'dev-admin')).status, 409);

    // Reload + GitHub admin actions
    assert.equal((await post('/api/admin/reload', {}, 'dev-admin')).status, 200);
    assert.equal((await post('/api/admin/github', { action: 'approve', github_id: 583231, request_id: 'req_7' }, 'dev-admin')).status, 200);
    assert.equal((await post('/api/admin/github', { action: 'start_migration' }, 'dev-admin')).status, 200);
    const overviewAfter = (await get('/api/admin/overview', 'dev-admin')).body;
    const roles = ['prover', 'draft_verifier'];
    await post('/api/admin/github', { action: 'roles', github_id: 583231, roles }, 'dev-admin');
    const promote = { github_id: 583231, member_id: 'octo', expected_roles: roles };
    const path = '/api/admin/github/promote-verifier';
    assert.equal((await post(path, promote, 'dev-prover')).status, 403);
    assert.deepEqual((await post(path, promote, 'dev-admin')).body, { promoted_devices: 0 });
    assert.equal((await post(path, promote, 'dev-admin')).status, 409);
    // Real Hosts expose no GET /api/admin/github; the report comes from the admin overview.
    assert.equal((await get('/api/admin/github', 'dev-admin')).status, 404);
    const report = (await get('/api/admin/overview', 'dev-admin')).body.github;
    const promoted = report.members.find((item) => item.github_id === 583231);
    assert.deepEqual(JSON.parse(promoted.roles), ['prover', 'trusted_verifier']);
    assert.ok(overviewAfter.github.deadline > Math.floor(Date.now() / 1000));
    assert.ok(overviewAfter.github.members.some((item) => item.github_id === 583231));
  });

  it('verifies client installer scripts, zipapp archive, sha256 digest, and client-bundle.json alignment', async () => {
    const [shRes, ps1Res, pyzRes, shaRes, manifestRes] = await Promise.all([
      fetch(`${base}/install.sh`),
      fetch(`${base}/install.ps1`),
      fetch(`${base}/client.pyz`),
      fetch(`${base}/client.pyz.sha256`),
      fetch(`${base}/client-bundle.json`),
    ]);

    assert.equal(shRes.status, 200);
    assert.equal(ps1Res.status, 200);
    assert.equal(pyzRes.status, 200);
    assert.equal(shaRes.status, 200);
    assert.equal(manifestRes.status, 200);

    const shText = await shRes.text();
    const ps1Text = await ps1Res.text();
    const pyzBytes = Buffer.from(await pyzRes.arrayBuffer());
    const shaText = (await shaRes.text()).trim();
    const manifest = await manifestRes.json();

    assert.ok(shText.includes(`${base}/client.pyz`), 'install.sh must substitute canonical origin');
    assert.ok(ps1Text.includes(base), 'install.ps1 must substitute canonical origin');
    const actualHash = createHash('sha256').update(pyzBytes).digest('hex');
    assert.equal(shaText, actualHash);
    assert.equal(manifest.schema, 1);
    assert.equal(manifest.files['client.pyz'].sha256, actualHash);
    assert.equal(manifest.files['client.pyz'].size, pyzBytes.length);
  });

  it('verifies OAuth redirects (enabled mode) and GitHub-disabled headless fallback (disabled mode)', async (t) => {
    const registerCleanup = (stop) => t.after(stop);
    const [enabledBase, disabledBase] = await Promise.all([
      startMockServer({ MOCK_GITHUB_MODE: 'enabled' }, registerCleanup),
      startMockServer({ MOCK_GITHUB_MODE: 'disabled', MOCK_DISABLE_BOOTSTRAP: '1' }, registerCleanup),
    ]);
    // GitHub-enabled OAuth start (303) & callback (303 -> /auth/github/account#welcome + 403 on bad state)
    const startRes = await fetch(`${enabledBase}/auth/github/start`, { redirect: 'manual' });
    assert.equal(startRes.status, 303);
    assert.ok(startRes.headers.get('location')?.startsWith('https://github.com/login/oauth/authorize'));
    const stateCookie = startRes.headers.get('set-cookie') || '';
    assert.ok(stateCookie.includes('__Host-proofmesh_state='));

    const badCb = await fetch(`${enabledBase}/auth/github/callback?state=wrong&code=abc`, { redirect: 'manual' });
    assert.equal(badCb.status, 403);

    const goodCb = await fetch(`${enabledBase}/auth/github/callback?state=mock-oauth-state&code=abc`, {
      redirect: 'manual',
      headers: { Cookie: '__Host-proofmesh_state=mock-oauth-state' },
    });
    assert.equal(goodCb.status, 303);
    assert.equal(goodCb.headers.get('location'), '/auth/github/account#welcome');

    // GitHub-disabled headless mode: /api/web/bootstrap 401 -> /api/runtime 200 (github_login:false), /auth/github/* 404
    const bootRes = await fetch(`${disabledBase}/api/web/bootstrap`);
    assert.equal(bootRes.status, 401);
    const runtimeRes = await fetch(`${disabledBase}/api/runtime`);
    assert.equal(runtimeRes.status, 200);
    const runtime = await runtimeRes.json();
    assert.equal(runtime.github_login, false);
    assert.equal(runtime.api_mode, 'headless');
    assert.equal((await fetch(`${disabledBase}/auth/github/session`)).status, 404);
    assert.equal((await fetch(`${disabledBase}/auth/github/start`, { redirect: 'manual' })).status, 404);
    assert.equal((await fetch(`${disabledBase}/auth/github/callback`, { redirect: 'manual' })).status, 404);
  });
});

/* ========================================================================== */
/*   Stateful mock Host v2 — every group runs against its own fresh server so  */
/*   write-then-read assertions never depend on the order of other suites.     */
/* ========================================================================== */

const ROLE_TOKENS = { anon: null, verifier: 'dev-verifier', prover: 'dev-prover', planner: 'dev-planner', admin: 'dev-admin' };

function client(origin) {
  async function call(method, path, { token = 'dev-admin', body, cookie, raw, contentType = 'application/json' } = {}) {
    const headers = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    if (cookie) headers.Cookie = cookie;
    const init = { method, headers, redirect: 'manual' };
    if (method === 'POST') {
      headers['Content-Type'] = contentType;
      init.body = raw ?? JSON.stringify(body ?? {});
    }
    const response = await fetch(origin + path, init);
    const textBody = await response.text();
    let parsed = null;
    try {
      parsed = textBody ? JSON.parse(textBody) : null;
    } catch {
      parsed = textBody;
    }
    return { status: response.status, headers: response.headers, body: parsed };
  }
  return {
    call,
    get: (path, token = 'dev-admin', extra = {}) => call('GET', path, { token, ...extra }),
    post: (path, body, token = 'dev-admin', extra = {}) => call('POST', path, { token, body, ...extra }),
  };
}

async function freshClient(env = {}) {
  return client(await startMockServer(env));
}

const rpc = (name, args = {}, id = 1) => ({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } });
const toolPayload = (reply) => JSON.parse(reply.body.result.content[0].text);

function nodeDepths(nodes) {
  const byId = new Map(nodes.map((node) => [node.node_id, node]));
  const depth = (node) => (node.parent_node_id ? 1 + depth(byId.get(node.parent_node_id)) : 0);
  return new Map(nodes.map((node) => [node.node_id, depth(node)]));
}

describe('v2 · auth & role matrix', () => {
  let api;
  before(async () => {
    api = await freshClient();
  });

  it('answers 401 without a credential and 403 for the wrong role on every route group', async () => {
    const all200 = { anon: 401, verifier: 200, prover: 200, planner: 200, admin: 200 };
    const members = { anon: 401, verifier: 403, prover: 200, planner: 200, admin: 200 };
    const plannerOnly = { anon: 401, verifier: 403, prover: 403, planner: 200, admin: 200 };
    const adminOnly = { anon: 401, verifier: 403, prover: 403, planner: 403, admin: 200 };
    const matrix = [
      ['GET', '/api/notices', null, all200],
      ['GET', '/api/tasks', null, members],
      ['GET', `/api/tasks/${'L-deep-tree-069'}`, null, members],
      ['GET', '/api/tasks/L-task-003/notes', null, members],
      ['GET', '/api/tasks/L-task-003/explorations?limit=5', null, members],
      ['GET', '/api/toolkit/search?query=prime', null, members],
      ['GET', '/api/dispatch/queue', null, members],
      ['GET', '/api/me/agents', null, members],
      ['GET', '/api/tasks/L-task-003/merged', null, plannerOnly],
      ['GET', '/api/admin/goldbach', null, adminOnly],
      ['GET', '/api/admin/goldbach/L-task-003', null, adminOnly],
      ['GET', '/api/admin/overview', null, adminOnly],
      ['GET', '/api/admin/settings', null, adminOnly],
      ['GET', '/api/admin/invites', null, adminOnly],
      ['GET', '/api/admin/tokens', null, adminOnly],
      ['GET', '/api/admin/verifiers/health-events', null, adminOnly],
      ['GET', '/api/admin/goldbach/catalogue', null, adminOnly],
      ['POST', '/api/admin/maintenance', { enabled: false }, adminOnly],
      ['POST', '/api/admin/reload', {}, adminOnly],
      ['POST', '/api/tasks', { module_name: 'Conjectures.Matrix.Demo', frozen_statement: 'theorem m : True := trivial' }, { anon: 401, verifier: 403, prover: 403, planner: 201, admin: 201 }],
      ['POST', '/api/tasks/L-task-002/policy', { priority: 50 }, plannerOnly],
      ['POST', '/api/tasks/L-task-002/nodes/child-1/guidance', { guidance: 'matrix' }, plannerOnly],
      ['POST', '/api/tasks/L-task-003/notes', { kind: 'question', content: 'matrix note' }, members],
    ];
    for (const [method, path, body, expected] of matrix) {
      for (const [role, status] of Object.entries(expected)) {
        const reply = await api.call(method, path, { token: ROLE_TOKENS[role], body });
        assert.equal(reply.status, status, `${role} ${method} ${path} → ${reply.status} ${JSON.stringify(reply.body)}`);
        if (status >= 400) assert.equal(typeof reply.body.error, 'string', `${method} ${path} must answer a Host-like {error}`);
      }
    }
  });

  it('rejects unknown/revoked bearer tokens, wrong methods, unknown paths and malformed bodies', async () => {
    assert.equal((await api.get('/api/tasks', 'not-a-real-token')).status, 401);
    assert.equal((await api.get('/api/runtime', 'not-a-real-token')).status, 200, 'runtime stays readable for the login screen');
    const wrongMethod = await api.get('/api/admin/maintenance');
    assert.equal(wrongMethod.status, 405);
    assert.ok(wrongMethod.headers.get('allow').includes('POST'));
    assert.equal((await api.get('/api/definitely-not-here')).status, 404);
    assert.equal((await api.call('POST', '/api/admin/reload', { raw: '{oops' })).status, 400);
    assert.equal((await api.call('POST', '/api/admin/reload', { raw: '[1,2]' })).status, 400);
    assert.equal((await api.call('POST', '/api/admin/reload', { raw: '{}', contentType: 'text/plain' })).status, 415);
    assert.equal((await api.get('/api/tasks?unknown=1')).status, 400);
    assert.equal((await api.get('/api/models/tiers?model_id=%20')).status, 400);
    const classified = await api.get('/api/models/tiers?model_id=Kimi-K3.1-Pro', null);
    assert.equal(classified.body.classification.tier, 'B');
    assert.equal(classified.body.classification.model_id, 'kimi-k3.1-pro');
    assert.equal((await api.get('/api/dispatch/queue?ready_only=maybe')).status, 400);
  });
});

describe('v2 · site & agent notices', () => {
  let api;
  before(async () => {
    api = await freshClient();
  });

  it('shows anonymous visitors only public human notices and members the member-only ones', async () => {
    const anon = await api.get('/api/site-notices', null);
    assert.equal(anon.status, 200);
    assert.deepEqual(anon.body.notices.map((notice) => notice.id), [2, 1]);
    assert.equal(anon.body.next_cursor, 2);
    for (const notice of anon.body.notices) {
      for (const key of ['id', 'body', 'level', 'action', 'task_id', 'starts_at', 'expires_at', 'deadline', 'audience', 'public', 'created_at']) {
        assert.ok(key in notice, `site notice missing ${key}`);
      }
      assert.ok(['info', 'warning', 'critical'].includes(notice.level));
    }
    assert.deepEqual(anon.body.notices.map((notice) => notice.level), ['warning', 'info']);
    const member = await api.get('/api/site-notices', 'dev-prover');
    assert.deepEqual(member.body.notices.map((notice) => notice.id), [3, 2, 1]);
    assert.ok(!member.body.notices.some((notice) => notice.id === 6), 'revoked notices never show');
    assert.deepEqual((await api.get('/api/site-notices?after_id=1', null)).body.notices.map((notice) => notice.id), [2]);
    assert.equal((await api.get('/api/site-notices?unread=2', null)).status, 400);
    assert.equal((await api.get('/api/site-notices?after_id=-1', null)).status, 400);
    assert.equal((await api.get('/api/site-notices?audience=agent', null)).status, 400);

    const agent = await api.get('/api/notices', 'dev-prover');
    assert.deepEqual(agent.body.notices.map((notice) => notice.id), [4, 5]);
    assert.equal(agent.body.schedule.mode, 'focus');
    assert.equal(agent.body.schedule.task_id, 'L-task-001');
  });

  it('publishes, deduplicates and revokes notices with write-then-read persistence', async () => {
    const published = await api.post('/api/admin/notices', { request_key: 'v2-public', body: '公开紧急公告', audience: 'human', level: 'critical', public: true });
    assert.equal(published.status, 200);
    assert.equal(published.body.level, 'critical');
    assert.equal(published.body.publisher, 'ada');
    assert.ok((await api.get('/api/site-notices', null)).body.notices.some((notice) => notice.id === published.body.id && notice.level === 'critical'));

    const again = await api.post('/api/admin/notices', { request_key: 'v2-public', body: '公开紧急公告', audience: 'human', level: 'critical', public: true });
    assert.equal(again.body.id, published.body.id, 'request_key makes publishing idempotent');

    const members = await api.post('/api/admin/notices', { request_key: 'v2-member', body: '仅成员可见', audience: 'human' });
    assert.ok(!(await api.get('/api/site-notices', null)).body.notices.some((notice) => notice.id === members.body.id));
    assert.ok((await api.get('/api/site-notices', 'dev-prover')).body.notices.some((notice) => notice.id === members.body.id));

    const revoked = await api.post('/api/admin/notices/revoke', { notice_id: published.body.id });
    assert.deepEqual(revoked.body, { revoked: published.body.id });
    assert.ok(!(await api.get('/api/site-notices', null)).body.notices.some((notice) => notice.id === published.body.id));
    assert.ok((await api.get('/api/admin/overview')).body.broadcasts.notices.find((notice) => notice.id === published.body.id).revoked_at > 0);

    const pause = await api.post('/api/admin/notices', { request_key: 'v2-pause', body: '暂停派发', audience: 'agent', action: 'pause', level: 'warning' });
    const schedule = (await api.get('/api/notices', 'dev-prover')).body.schedule;
    assert.equal(schedule.mode, 'pause');
    assert.equal(schedule.generation, 6);
    assert.equal((await api.post('/api/admin/notices/revoke', { notice_id: pause.body.id })).status, 400, 'a live pause must be lifted by a normal generation');
    await api.post('/api/admin/notices', { request_key: 'v2-normal', body: '恢复派发', audience: 'agent', action: 'normal' });
    assert.equal((await api.get('/api/notices', 'dev-prover')).body.schedule.mode, 'normal');
    assert.equal((await api.post('/api/admin/notices/revoke', { notice_id: 9999 })).status, 404);
  });

  it('validates notice bodies like PublishNoticePayload', async () => {
    const bad = [
      { body: 'missing key' },
      { request_key: 'k1', body: '   ' },
      { request_key: 'k2', body: 'x', audience: 'agent', public: true },
      { request_key: 'k3', body: 'x', level: 'severe' },
      { request_key: 'k4', body: 'x', audience: 'human', action: 'pause' },
      { request_key: 'k5', body: 'x', audience: 'agent', action: 'focus' },
      { request_key: 'k6', body: 'x', extra: true },
    ];
    for (const body of bad) assert.equal((await api.post('/api/admin/notices', body)).status, 400, JSON.stringify(body));
    assert.equal((await api.post('/api/admin/notices/revoke', { notice_id: 'one' })).status, 400);
    assert.equal((await api.post('/api/admin/notices', { request_key: 'p', body: 'x' }, 'dev-planner')).status, 403);
  });
});

describe('v2 · maintenance mode', () => {
  let api;
  before(async () => {
    api = await freshClient();
  });

  it('toggles maintenance and reflects it in live, runtime and the admin overview', async () => {
    assert.equal((await api.get('/api/cluster/live', null)).body.maintenance, false);
    const on = await api.post('/api/admin/maintenance', { enabled: true });
    assert.equal(on.status, 200);
    assert.equal(on.body.enabled, true);
    assert.ok(on.body.updated_at > 0);
    const live = (await api.get('/api/cluster/live', null)).body;
    assert.equal(live.maintenance, true);
    assert.ok(live.alerts.some((alert) => alert.code === 'MAINTENANCE'));
    assert.equal((await api.get('/api/runtime', null)).body.maintenance, true);
    assert.equal((await api.get('/api/admin/overview')).body.maintenance.enabled, true);

    assert.equal((await api.post('/api/admin/maintenance', { enabled: 'yes' })).status, 400);
    assert.equal((await api.post('/api/admin/maintenance', { enabled: true, message: 'x' })).status, 400);
    assert.equal((await api.post('/api/admin/maintenance', {})).status, 400);

    await api.post('/api/admin/maintenance', { enabled: false });
    assert.equal((await api.get('/api/cluster/live', null)).body.maintenance, false);
    assert.equal((await api.get('/api/runtime', null)).body.maintenance, false);
  });

  it('can start in maintenance via MOCK_MAINTENANCE=1', async (t) => {
    const other = client(await startMockServer({ MOCK_MAINTENANCE: '1' }, (stop) => t.after(stop)));
    assert.equal((await other.get('/api/cluster/live', null)).body.maintenance, true);
  });
});

describe('v2 · invites, redeemed tokens and token trust', () => {
  let api;
  before(async () => {
    api = await freshClient();
  });

  it('creates an invite, redeems it into a working token and revokes both', async () => {
    const created = await api.post('/api/admin/invites', { role: 'prover', max_uses: 2, expires_hours: 1, note: 'wave 2' });
    assert.equal(created.status, 201);
    for (const key of ['invite_id', 'code', 'code_hint', 'role', 'roles', 'max_uses', 'uses_count', 'expires_at', 'created_by', 'created_at', 'revoked_at', 'note', 'active', 'url']) {
      assert.ok(key in created.body, `created invite missing ${key}`);
    }
    assert.ok(created.body.url.startsWith(`/join#invite?code=${created.body.code}`));
    const listed = (await api.get('/api/admin/invites')).body.find((invite) => invite.invite_id === created.body.invite_id);
    assert.equal(listed.uses_count, 0);
    assert.equal(listed.active, true);
    assert.equal('code' in listed, false, 'the list never re-exposes the secret code');

    const redeemed = await api.post('/api/invites/redeem', { code: created.body.code, member_id: 'wendy' }, null);
    assert.equal(redeemed.status, 201);
    for (const key of ['ok', 'token', 'token_id', 'token_hint', 'member_id', 'role', 'roles', 'invite_id', 'trusted_verifier', 'notice']) {
      assert.ok(key in redeemed.body, `redeem response missing ${key}`);
    }
    assert.equal(redeemed.body.invite_id, created.body.invite_id);
    const health = await api.get('/api/health', redeemed.body.token);
    assert.equal(health.status, 200, 'a redeemed token authenticates');
    assert.equal(health.body.member_id, 'wendy');
    assert.deepEqual(health.body.roles, ['prover']);

    const tokens = (await api.get('/api/admin/tokens')).body;
    const minted = tokens.find((token) => token.token_id === redeemed.body.token_id);
    assert.equal(minted.invite_id, created.body.invite_id, 'PR #78: token records carry invite_id');
    assert.equal(minted.source, 'dynamic');
    for (const token of tokens) assert.ok('invite_id' in token, 'every token record has invite_id (string|null)');
    const statics = tokens.filter((token) => token.source === 'static');
    assert.ok(statics.length >= 4 && statics.every((token) => token.token_id === null && token.invite_id === null));
    assert.equal((await api.get('/api/admin/invites')).body.find((invite) => invite.invite_id === created.body.invite_id).uses_count, 1);

    const revokedInvite = await api.post(`/api/admin/invites/${created.body.invite_id}/revoke`, {});
    assert.equal(revokedInvite.body.active, false);
    assert.ok(revokedInvite.body.revoked_at > 0);
    assert.equal((await api.post('/api/invites/redeem', { code: created.body.code, member_id: 'wendy2' }, null)).status, 403);

    const revokedToken = await api.post(`/api/admin/tokens/${redeemed.body.token_id}/revoke`, {});
    assert.equal(revokedToken.body.active, false);
    assert.ok(revokedToken.body.revoked_at > 0);
    assert.equal((await api.get('/api/health', redeemed.body.token)).status, 401, 'revoked tokens stop authenticating');
    assert.equal((await api.post('/api/admin/tokens/tok_nope/revoke', {})).status, 404);
    assert.equal((await api.post('/api/admin/invites/inv_nope/revoke', {})).status, 404);
  });

  it('accepts an ordinary invite for Prover and draft verification without granting Planner', async () => {
    const created = await api.post('/api/admin/invites', { role: 'prover', roles: ['prover'], max_uses: 2 });
    assert.equal(created.status, 201);
    const code = created.body.code;
    const roles = ['prover', 'verifier'];
    const rejected = await api.post('/api/invites/redeem', { code, member_id: 'A.b', roles: ['planner'] }, null);
    assert.equal(rejected.status, 403);
    const redeemed = await api.post('/api/invites/redeem', { code, member_id: 'A.b', roles }, null);
    assert.equal(redeemed.status, 201);
    assert.equal(redeemed.body.role, 'prover');
    assert.deepEqual(redeemed.body.roles, ['draft_verifier', 'prover']);
    const joined = await api.post('/auth/github/account', { code, member_id: 'Z', roles }, null);
    assert.equal(joined.status, 200);
    assert.deepEqual(joined.body.roles, ['draft_verifier', 'prover']);
  });

  it('persists trust changes and validates trust, invite and redeem bodies', async () => {
    const trusted = await api.post('/api/admin/tokens/tok_dyn2/trust', { trusted: true });
    assert.ok(trusted.body.roles.includes('trusted_verifier'));
    assert.ok((await api.get('/api/admin/tokens')).body.find((token) => token.token_id === 'tok_dyn2').roles.includes('trusted_verifier'));
    const untrusted = await api.post('/api/admin/tokens/tok_dyn2/trust', { trusted: false });
    assert.ok(!untrusted.body.roles.includes('trusted_verifier'));
    assert.equal((await api.post('/api/admin/tokens/tok_dyn1/trust', { trusted: true })).status, 400, 'only verifier tokens can be trusted');
    assert.equal((await api.post('/api/admin/tokens/tok_dyn3/trust', { trusted: true })).status, 400, 'revoked token');
    assert.equal((await api.post('/api/admin/tokens/tok_dyn2/trust', { trusted: 'yes' })).status, 400);
    assert.equal((await api.post('/api/admin/tokens/tok_dyn2/trust', { trusted: true, note: 1 })).status, 400);
    assert.equal((await api.post('/api/admin/tokens/tok_nope/trust', { trusted: true })).status, 404);

    for (const body of [{ role: 'admin' }, { role: 'prover', roles: ['prover', 'planner'] }, { max_uses: 0 }, { expires_hours: 1000 }, { note: 'x'.repeat(241) }, { bogus: 1 }]) {
      assert.equal((await api.post('/api/admin/invites', body)).status, 400, JSON.stringify(body));
    }
    assert.equal((await api.post('/api/invites/redeem', { code: 'pmi_mockalpha01', member_id: 'bob' }, null)).status, 409, 'reserved member');
    assert.equal((await api.post('/api/invites/redeem', { code: 'pmi_mockalpha01', member_id: 'Bad Name' }, null)).status, 400);
    assert.equal((await api.post('/api/invites/redeem', { code: 'pmi_unknown', member_id: 'zed' }, null)).status, 403);
    assert.equal((await api.post('/api/invites/redeem', { code: 'pmi_mockalpha01', member_id: 'zed', roles: ['planner'] }, null)).status, 403);
    assert.equal((await api.post('/api/invites/redeem', { code: 'pmi_mockgamma03', member_id: 'zed' }, null)).status, 403, 'used-up invite');
    assert.equal((await api.post('/api/invites/redeem', { code: '', member_id: 'zed' }, null)).status, 400);
  });
});

describe('v2 · workbench writes', () => {
  let api;
  before(async () => {
    api = await freshClient();
  });

  it('creates tasks (201) visible in the list and overview, with Host validation', async () => {
    const created = await api.post('/api/tasks', { task_id: 'L-new-task-1', module_name: 'Conjectures.New.Demo', frozen_statement: 'theorem demo : True := trivial', priority: 40, tags: ['demo'] }, 'dev-planner');
    assert.equal(created.status, 201);
    assert.equal(created.body.task_id, 'L-new-task-1');
    assert.equal(created.body.owner_planner, 'lin');
    assert.equal(created.body.nodes.length, 1);
    assert.equal(created.body.nodes[0].status, 'OPEN');
    assert.ok((await api.get('/api/tasks')).body.some((task) => task.task_id === 'L-new-task-1' && task.priority === 40));
    assert.equal((await api.get('/api/tasks/L-new-task-1')).body.frozen_statement, 'theorem demo : True := trivial');

    const decomposed = await api.post('/api/tasks', { module_name: 'Conjectures.New.Split', frozen_statement: 'theorem s : True := trivial', child_specs: [{ node_id: 'split-a', statement: 'lemma a : True := trivial' }], glue_proof: 'exact a' });
    assert.equal(decomposed.status, 201);
    assert.ok(decomposed.body.task_id.startsWith('task_'));
    assert.deepEqual(decomposed.body.nodes.map((node) => node.status).sort(), ['DECOMPOSED', 'OPEN']);

    assert.equal((await api.post('/api/tasks', { task_id: 'L-new-task-1', module_name: 'A.B', frozen_statement: 'x' })).status, 409);
    for (const body of [
      { module_name: 'A.B', statement: 'x' },
      { module_name: 'A.B' },
      { module_name: 'bad name', frozen_statement: 'x' },
      { module_name: 'A.B', frozen_statement: 'x', priority: 0 },
      { module_name: 'A.B', frozen_statement: 'x', priority: null },
      { module_name: 'A.B', frozen_statement: 'x', tags: 'demo' },
      { module_name: 'A.B', frozen_statement: 'x', dispatch_enabled: 'yes' },
      { module_name: 'A.B', frozen_statement: 'x', shared_child_ids: ['child-1'] },
    ]) {
      assert.equal((await api.post('/api/tasks', body)).status, 400, JSON.stringify(body));
    }
  });

  it('honours the planner_can_create_tasks operator setting (CAS by version)', async () => {
    const settings = (await api.get('/api/admin/settings')).body;
    assert.deepEqual(settings.planner_can_create_tasks, { value: true, startup: true, overridden: false, version: 0 });
    const off = await api.post('/api/admin/settings', { key: 'planner_can_create_tasks', expected: 0, value: false });
    assert.deepEqual(off.body, { value: false, startup: true, overridden: true, version: 1 });
    assert.equal((await api.post('/api/tasks', { module_name: 'A.B', frozen_statement: 'x' }, 'dev-planner')).status, 403);
    assert.equal((await api.post('/api/tasks', { module_name: 'A.B', frozen_statement: 'x' }, 'dev-admin')).status, 201);
    assert.equal((await api.post('/api/admin/settings', { key: 'planner_can_create_tasks', expected: 0, value: true })).status, 409);
    assert.equal((await api.post('/api/admin/settings', { key: 'planner_can_create_tasks', expected: 1, value: 'no' })).status, 400);
    assert.equal((await api.post('/api/admin/settings', { key: 'planner_can_create_tasks', value: true })).status, 400);
    const restored = await api.post('/api/admin/settings', { key: 'planner_can_create_tasks', expected: 1, value: null });
    assert.deepEqual(restored.body, { value: true, startup: true, overridden: false, version: 2 });
    assert.equal((await api.post('/api/admin/settings', { key: 'max_concurrency', expected: 4, value: 99 })).status, 400, 'integer range');
    assert.equal((await api.post('/api/admin/settings', { key: 'backend', expected: 'mock', value: 'gpu' })).status, 400, 'choice set');
    assert.equal((await api.post('/api/admin/settings', { key: 'nope', value: 1 })).status, 404);
  });

  it('persists notes and validates them', async () => {
    const posted = await api.post('/api/tasks/L-task-003/notes', { kind: 'question', content: 'v2 note', node_id: 'child-2' }, 'dev-prover');
    assert.equal(posted.status, 200);
    assert.ok(posted.body.note_id);
    const notes = (await api.get('/api/tasks/L-task-003/notes', 'dev-prover')).body;
    assert.equal(notes[0].note_id, posted.body.note_id);
    assert.equal(notes[0].author_member, 'bob');
    assert.ok((await api.get('/api/tasks/L-task-003')).body.recent_notes.some((note) => note.content === 'v2 note'));
    assert.equal((await api.post('/api/tasks/L-task-003/notes', { kind: 'question', content: ' ' }, 'dev-prover')).status, 400);
    assert.equal((await api.post('/api/tasks/L-task-003/notes', { kind: 'rant', content: 'x' }, 'dev-prover')).status, 400);
    assert.equal((await api.post('/api/tasks/L-task-003/notes', { content: 'x', node_id: 'nope' }, 'dev-prover')).status, 400);
    assert.equal((await api.post('/api/tasks/L-nope/notes', { content: 'x' }, 'dev-prover')).status, 404);
    assert.equal((await api.get('/api/tasks/L-nope')).status, 404);
  });

  it('persists node guidance, routing, release, replan, dispatch and counterexample reviews', async () => {
    const task = 'L-deep-tree-069';
    const node = async (id) => (await api.get(`/api/tasks/${task}`)).body.nodes.find((item) => item.node_id === id);

    const guidance = await api.post(`/api/tasks/${task}/nodes/deep-6/guidance`, { guidance: '保持 hWindow' }, 'dev-planner');
    assert.deepEqual(guidance.body, { node_id: 'deep-6', planner_guidance: '保持 hWindow' });
    assert.equal((await node('deep-6')).planner_guidance, '保持 hWindow');
    assert.equal((await api.post(`/api/tasks/${task}/nodes/deep-6/guidance`, { guidance: 7 })).status, 400);
    assert.equal((await api.post(`/api/tasks/${task}/nodes/deep-6/guidance`, { guidance: 'x', extra: 1 })).status, 400);
    assert.equal((await api.post(`/api/tasks/${task}/nodes/nope/guidance`, { guidance: 'x' })).status, 404);

    const routing = await api.post(`/api/tasks/${task}/nodes/deep-6-side/routing`, { difficulty: 'normal', min_tier: 'A', preferred_tier: 'S' });
    assert.deepEqual(routing.body, { node_id: 'deep-6-side', difficulty: 'normal', min_tier: 'A', preferred_tier: 'S' });
    await api.post(`/api/tasks/${task}/nodes/deep-6-side/routing`, { min_tier: '' });
    const routed = await node('deep-6-side');
    assert.equal(routed.min_tier, null);
    assert.equal(routed.preferred_tier, 'S');
    assert.equal((await api.post(`/api/tasks/${task}/nodes/deep-6-side/routing`, { difficulty: 'extreme' })).status, 400);
    assert.equal((await api.post(`/api/tasks/${task}/nodes/deep-6-side/routing`, { min_tier: 'Z' })).status, 400);

    assert.equal((await api.post(`/api/tasks/${task}/nodes/deep-8/release`, {})).status, 400, 'node is not leased');
    const released = await api.post(`/api/tasks/${task}/nodes/deep-8-alt/release`, { reason: 'stuck' });
    assert.deepEqual(released.body, { node_id: 'deep-8-alt', status: 'OPEN', released: true, reason: 'stuck' });
    assert.equal((await node('deep-8-alt')).claimed_by, null);

    const before = await node('deep-4-side');
    const replanned = await api.post(`/api/tasks/${task}/nodes/deep-4-side/replan`, { new_statement: 'lemma deep_4_side_v2 : True := trivial' });
    assert.equal(replanned.body.version, before.version + 1);
    assert.equal((await node('deep-4-side')).statement, 'lemma deep_4_side_v2 : True := trivial');
    assert.equal((await api.post(`/api/tasks/${task}/nodes/deep-4-side/replan`, {})).status, 400);

    const paused = await api.post('/mcp', rpc('set_node_dispatch', { task_id: task, node_ids: ['deep-6-side'], paused: true, reason: '等待复核', category: 'MANUAL' }), 'dev-planner');
    assert.deepEqual(toolPayload(paused), { node_ids: ['deep-6-side'], paused: true, force_released: false, released_node_ids: [] });
    assert.equal((await node('deep-6-side')).dispatch_paused, true);
    assert.equal((await node('deep-6-side')).pause_reason, '等待复核');
    await api.post('/mcp', rpc('set_node_dispatch', { task_id: task, node_ids: ['deep-6-side'], paused: false }), 'dev-planner');
    assert.equal((await node('deep-6-side')).dispatch_paused, false);

    const reviewed = await api.post(`/api/tasks/${task}/nodes/deep-2-side/review-count-counterexample`, { failure_id: 692, decision: 'dismiss', review_note: 'n=38 = 7+31' });
    assert.equal(reviewed.body.disposition, 'DISMISSED');
    assert.equal((await node('deep-2-side')).count_counterexamples[0].disposition, 'DISMISSED');
    assert.equal((await api.post(`/api/tasks/${task}/nodes/deep-2-side/review-count-counterexample`, { failure_id: 692, decision: 'confirm', review_note: 'again' })).status, 400);
    assert.equal((await api.post(`/api/tasks/${task}/nodes/deep-2-side/review-count-counterexample`, { failure_id: 692, decision: 'maybe', review_note: 'x' })).status, 400);
  });

  it('approves proposals into new children and validates policy updates', async () => {
    const task = 'L-deep-tree-069';
    assert.equal((await api.post(`/api/tasks/${task}/proposals/prop_deep_1/review`, { decision: 'maybe' })).status, 400);
    assert.equal((await api.post(`/api/tasks/${task}/proposals/nope/review`, { decision: 'approve' })).status, 404);
    const approved = await api.post(`/api/tasks/${task}/proposals/prop_deep_1/review`, { decision: 'approve', review_note: 'ok' });
    assert.equal(approved.body.status, 'APPROVED');
    assert.deepEqual(approved.body.children, ['deep-2-side-a', 'deep-2-side-b']);
    const overview = (await api.get(`/api/tasks/${task}`)).body;
    assert.equal(overview.pending_proposals.length, 0);
    assert.equal(overview.nodes.find((node) => node.node_id === 'deep-2-side').status, 'DECOMPOSED');
    assert.ok(overview.nodes.some((node) => node.node_id === 'deep-2-side-b' && node.parent_node_id === 'deep-2-side'));

    assert.equal((await api.post('/api/tasks/L-task-002/policy', { bogus: 1 }, 'dev-planner')).status, 400);
    assert.equal((await api.post('/api/tasks/L-task-002/policy', { priority: 500 }, 'dev-planner')).status, 400);
    assert.equal((await api.post('/api/tasks/L-task-002/policy', { tags: ['x'], expected_tags: ['stale'] }, 'dev-planner')).status, 409);
    const tagged = await api.post('/api/tasks/L-task-002/policy', { tags: ['mathlib', 'v2'], expected_tags: ['mathlib'], co_planners: ['ada'] }, 'dev-planner');
    assert.deepEqual(tagged.body.tags, ['mathlib', 'v2']);
    assert.deepEqual(Object.keys(tagged.body).sort(), ['backend', 'catalogue_paused', 'co_planners', 'dispatch_enabled', 'module_name', 'owner_planner', 'priority', 'status', 'tags', 'task_id']);
    assert.equal((await api.post('/api/tasks/L-task-002/policy', { catalogue_paused: true }, 'dev-planner')).status, 403, 'catalogue policy is admin-only');
    assert.equal((await api.post('/api/tasks/L-task-002/policy', { catalogue_paused: true }, 'dev-admin')).body.catalogue_paused, true);
    assert.equal((await api.get('/api/tasks/L-task-002')).body.catalogue_paused, true);
    assert.deepEqual((await api.get('/api/tasks/L-task-002')).body.tags, ['mathlib', 'v2'], 'the pause tag never leaks into tags');
  });
});

describe('v2 · deep proof tree fixture (upstream #69)', () => {
  let api;
  before(async () => {
    api = await freshClient();
  });

  it('seeds a task whose tree is ≥ 6 deep with long statements and every node status', async () => {
    const overview = (await api.get('/api/tasks/L-deep-tree-069')).body;
    const depths = nodeDepths(overview.nodes);
    assert.ok(Math.max(...depths.values()) >= 6, `max depth ${Math.max(...depths.values())}`);
    assert.equal(depths.get('deep-8'), 8);
    const statuses = new Set(overview.nodes.map((node) => node.status));
    for (const status of ['OPEN', 'LEASED', 'VERIFIED', 'DECOMPOSED', 'NEEDS_REPLAN', 'FAILED', 'PRUNED']) assert.ok(statuses.has(status), `missing ${status}`);
    assert.ok(overview.nodes.every((node) => node.statement.length > 200 && node.statement.includes('\n')), 'long multi-line Lean statements');
    assert.ok(overview.nodes.some((node) => node.planner_guidance));
    assert.ok(overview.nodes.some((node) => node.dispatch_paused && node.pause_reason && node.pause_category));
    assert.ok(overview.nodes.some((node) => node.min_tier === 'S' && node.preferred_tier === 'A'));
    const leased = overview.nodes.find((node) => node.status === 'LEASED');
    assert.ok(leased.claimed_by && leased.lease_expires_at);
    assert.ok(overview.nodes.filter((node) => node.status !== 'LEASED').every((node) => node.claimed_by === null), 'claimed_by only on LEASED nodes');
    const ids = new Set(overview.nodes.map((node) => node.node_id));
    assert.ok(overview.nodes.every((node) => !node.parent_node_id || ids.has(node.parent_node_id)));
    assert.ok(overview.pending_proposals.length > 0 && ids.has(overview.pending_proposals[0].target_node_id));
    for (const key of ['frozen_statement', 'co_planners', 'catalogue_paused', 'paused_count', 'imports', 'merged_source', 'merge_error']) assert.ok(key in overview, `overview missing ${key}`);
    assert.equal('merged_source' in (await api.get('/api/tasks/L-deep-tree-069', 'dev-prover')).body, false, 'merged_source is planner-only');
    const row = (await api.get('/api/tasks')).body[0];
    assert.equal(row.task_id, 'L-deep-tree-069');
    assert.equal(row.counts.FAILED, 1);
  });
});

describe('v2 · toolkit search', () => {
  let api;
  before(async () => {
    api = await freshClient();
  });

  it('validates parameters like the Rust route', async () => {
    for (const query of ['', '?query=', '?query=a&limit=0', '?query=a&limit=51', '?query=a&limit=abc', '?query=a&offset=-1', '?query=a&only_importable=maybe', '?query=a&mystery=1', '?query=a&query=b', '?query=a&kind=lemma', '?query=a&task_id=']) {
      const reply = await api.get(`/api/toolkit/search${query}`);
      assert.equal(reply.status, 400, `${query} → ${reply.status}`);
      assert.ok(reply.body.error);
    }
    assert.equal((await api.get('/api/toolkit/search?query=a&task_id=L-nope')).status, 404);
  });

  it('returns ranked, annotated, paginated entries', async () => {
    const reply = await api.get('/api/toolkit/search?query=prime');
    assert.equal(reply.status, 200);
    for (const key of ['available', 'schema_version', 'revision', 'source_repo', 'lean_toolchain', 'mathlib_rev', 'task_id', 'catalog_policy', 'entries', 'next_offset']) assert.ok(key in reply.body, `missing ${key}`);
    assert.equal(reply.body.available, true);
    assert.equal(reply.body.task_id, null);
    assert.ok(reply.body.entries.length > 0 && reply.body.entries.every((entry) => entry.id && entry.kind && entry.summary));

    const scoped = await api.get('/api/toolkit/search?query=goldbach&task_id=L-task-001&only_importable=1');
    assert.equal(scoped.body.task_id, 'L-task-001');
    assert.ok(scoped.body.entries.length > 0);
    assert.ok(scoped.body.entries.every((entry) => entry.import && entry.importable_in_task === true));
    assert.equal(scoped.body.entries.find((entry) => entry.id === 'goldbach-scaffold').reuse_mode, 'direct_import');
    const outOfScope = await api.get('/api/toolkit/search?query=goldbach&task_id=L-task-002&only_importable=true');
    assert.ok(!outOfScope.body.entries.some((entry) => entry.id === 'goldbach-scaffold'), 'ProofMesh.Goldbach is not in L-task-002 allowed imports');

    const barriers = await api.get('/api/toolkit/search?query=goldbach&kind=barrier');
    assert.ok(barriers.body.entries.length > 0 && barriers.body.entries.every((entry) => entry.kind === 'barrier' && entry.reuse_mode === 'barrier_warning'));

    const first = await api.get('/api/toolkit/search?query=a&limit=2');
    assert.equal(first.body.entries.length, 2);
    assert.equal(first.body.next_offset, 2);
    const second = await api.get(`/api/toolkit/search?query=a&limit=2&offset=${first.body.next_offset}`);
    assert.notEqual(second.body.entries[0].id, first.body.entries[0].id);
  });

  it('answers {available:false} when no catalog is configured', async (t) => {
    const other = client(await startMockServer({ MOCK_TOOLKIT: '0' }, (stop) => t.after(stop)));
    const reply = await other.get('/api/toolkit/search?query=prime');
    assert.deepEqual(reply.body, { available: false, task_id: null, entries: [], next_offset: null, hint: 'No toolkit catalog is configured on this Host.' });
  });
});

describe('v2 · Goldbach gateway & catalogue', () => {
  let api;
  before(async () => {
    api = await freshClient();
  });

  it('serves the plan and gap views with Rust-route validation', async () => {
    assert.equal((await api.get('/api/admin/goldbach', 'dev-planner')).status, 403, 'Rust gateway_plan is admin-only');
    assert.equal((await api.get('/api/admin/goldbach/L-task-002', 'dev-planner')).status, 403, 'Rust gateway_gap is admin-only');
    assert.equal((await api.get('/api/admin/goldbach/GB-001', 'dev-planner')).status, 400, 'gap id is validated before auth');
    const plan = await api.get('/api/admin/goldbach');
    assert.deepEqual(Object.keys(plan.body).sort(), ['account', 'candidates', 'mode', 'submit_format']);
    assert.ok(plan.body.candidates.includes('L-task-002'));
    assert.ok(!plan.body.candidates.includes('L-task-008'), 'catalogue-paused gaps are not candidates');

    for (const gap of ['GB-001', 'L-Task-001', 'L--x', 'L-', 'L-a_b']) {
      const reply = await api.get(`/api/admin/goldbach/${gap}`, null);
      assert.equal(reply.status, 400, `${gap} (validated before auth)`);
      assert.equal(reply.body.error, 'invalid gap id');
    }
    for (const query of ['?submit_format=pdf', '?foo=1', '?submit_format=source&submit_format=kproof', '?submit_format=source&x=1']) {
      const reply = await api.get(`/api/admin/goldbach/L-task-002${query}`);
      assert.equal(reply.status, 400, query);
      assert.equal(reply.body.error, 'invalid Goldbach submission format query');
    }
    assert.equal((await api.get('/api/admin/goldbach/L-nope')).status, 404);

    const merged = await api.get('/api/admin/goldbach/L-task-010?submit_format=kproof');
    for (const key of ['account', 'mode', 'submit_format', 'task_id', 'backend', 'frozen_statement', 'shared_prelude', 'module_name', 'merge_version', 'status', 'dispatch_enabled', 'root', 'progress', 'certificate_ready', 'source', 'catalogue_paused', 'imports']) assert.ok(key in merged.body, `gap view missing ${key}`);
    assert.equal(merged.body.submit_format, 'kproof');
    assert.equal(merged.body.certificate_ready, true);
    assert.ok(merged.body.source.includes('theorem'));
    const active = await api.get('/api/admin/goldbach/L-task-002');
    assert.equal(active.body.submit_format, 'source');
    assert.equal(active.body.source, null);
    assert.equal(active.body.root, 'root');
  });

  it('keeps the catalogue admin-only and persists catalogue creates and pauses', async () => {
    assert.equal((await api.get('/api/admin/goldbach/catalogue', 'dev-planner')).status, 403);
    const catalogue = (await api.get('/api/admin/goldbach/catalogue')).body;
    assert.deepEqual(catalogue['L-task-008'], { root: 'root', dispatch_enabled: true, priority: 27, catalogue_paused: true, tags: ['mathlib'] });
    assert.ok(Object.keys(catalogue).every((taskId) => /^L-[a-z0-9]+(-[a-z0-9]+)*$/.test(taskId)));

    const created = await api.post('/api/admin/goldbach/catalogue', { task_id: 'L-gap-new', module_name: 'Goldbach.Gap.New', frozen_statement: 'theorem gap_new : True := trivial' });
    assert.equal(created.status, 201);
    assert.ok('L-gap-new' in (await api.get('/api/admin/goldbach/catalogue')).body);
    assert.equal((await api.post('/api/admin/goldbach/catalogue', { task_id: 'task-x', module_name: 'A.B', frozen_statement: 'x' })).status, 400);
    assert.equal((await api.post('/api/admin/goldbach/catalogue', { module_name: 'A.B', frozen_statement: 'x' }, 'dev-planner')).status, 403);

    const paused = await api.post('/api/admin/goldbach/catalogue/L-task-002', { catalogue_paused: true, priority: 77 });
    assert.equal(paused.status, 200);
    assert.equal(paused.body.catalogue_paused, true);
    assert.equal(paused.body.priority, 77);
    assert.equal((await api.get('/api/admin/goldbach/L-task-002')).body.catalogue_paused, true);
    assert.ok(!(await api.get('/api/admin/goldbach')).body.candidates.includes('L-task-002'));
    assert.equal((await api.get('/api/tasks/L-task-002')).body.catalogue_paused, true);

    assert.equal((await api.post('/api/admin/goldbach/catalogue/GB-1', { catalogue_paused: true })).status, 404);
    assert.equal((await api.post('/api/admin/goldbach/catalogue/L-missing', { catalogue_paused: true })).status, 404);
    assert.equal((await api.post('/api/admin/goldbach/catalogue/L-task-002', { priority: 1 })).status, 400);
    assert.equal((await api.post('/api/admin/goldbach/catalogue/L-task-002', { catalogue_paused: false, priority: 'high' })).status, 400);
    assert.equal((await api.post('/api/admin/goldbach/catalogue/L-task-002', { catalogue_paused: false }, 'dev-planner')).status, 403);
  });
});

describe('v2 · verifier health events & cooldown', () => {
  let api;
  before(async () => {
    api = await freshClient();
  });

  it('lists health events with the `after` cursor and appends cooldown events', async () => {
    const listed = (await api.get('/api/admin/verifiers/health-events')).body.events;
    assert.deepEqual(listed.map((event) => event.id), [1, 2, 3]);
    for (const event of listed) for (const key of ['id', 'worker_id', 'at', 'event']) assert.ok(key in event);
    assert.deepEqual((await api.get('/api/admin/verifiers/health-events?after=2')).body.events.map((event) => event.id), [3]);
    for (const query of ['?after=-1', '?after=x', '?after=1&after=2']) assert.equal((await api.get(`/api/admin/verifiers/health-events${query}`)).status, 400, query);

    const cooled = await api.post('/api/admin/verifiers/cooldown', { worker_id: 'worker-03', duration_seconds: 300, reason: 'flaky', scope: 'member' });
    assert.equal(cooled.body.id, 4);
    assert.equal(cooled.body.event, 'WORKER_MANUAL_COOLDOWN');
    assert.equal(cooled.body.scope, 'member');
    assert.deepEqual((await api.get('/api/admin/verifiers/health-events?after=3')).body.events.map((event) => event.id), [4]);
    assert.equal((await api.get('/api/admin/overview')).body.live.workers.find((worker) => worker.worker_id === 'worker-03').health_status, 'COOLDOWN');

    for (const body of [{ worker_id: 'worker-03', duration_seconds: 1 }, { worker_id: 'worker-03', duration_seconds: 1, reason: 'x', extra: 1 }, { worker_id: 'worker-03', duration_seconds: 1, reason: 'x', scope: 'cluster' }, { worker_id: 'worker-03', duration_seconds: -5, reason: 'x' }]) {
      assert.equal((await api.post('/api/admin/verifiers/cooldown', body)).status, 400, JSON.stringify(body));
    }
    assert.equal((await api.post('/api/admin/verifiers/cooldown', { worker_id: 'worker-99', duration_seconds: 1, reason: 'x' })).status, 404);
    assert.equal((await api.post('/api/admin/verifiers/cooldown', { worker_id: 'worker-03', duration_seconds: 1, reason: 'x' }, 'dev-prover')).status, 403);
  });
});

describe('v2 · prover agents', () => {
  let api;
  before(async () => {
    api = await freshClient();
  });

  it('serves the snapshot and activity views', async () => {
    const plain = (await api.get('/api/me/agents', 'dev-prover')).body;
    for (const key of ['desired_count', 'max_instances', 'lease_limit', 'active_leases', 'agents', 'online_count', 'solved_hour']) assert.ok(key in plain, `missing ${key}`);
    assert.equal(plain.desired_count, 2);
    assert.equal(plain.agents.length, 3);
    assert.equal(plain.online_count, null);
    assert.ok(plain.agents.every((agent) => agent.access_id === null && agent.solved_hour === null));
    for (const flag of ['1', 'true', 'yes']) {
      const activity = (await api.get(`/api/me/agents?activity=${flag}`, 'dev-prover')).body;
      assert.equal(activity.online_count, 2);
      assert.equal(activity.solved_hour, 3);
      assert.equal(activity.agents.find((agent) => agent.slot === 1).status, 'working');
      assert.equal(typeof activity.agents.find((agent) => agent.slot === 2).access_id, 'string');
    }
    assert.equal((await api.get('/api/me/agents?activity=0', 'dev-prover')).body.online_count, null);
    assert.deepEqual((await api.get('/api/me/agents', 'dev-planner')).body.agents, []);
  });

  it('persists count/stop and revokes sessions by access_id', async () => {
    const grown = (await api.post('/api/me/agents', { count: 4 }, 'dev-prover')).body;
    assert.equal(grown.desired_count, 4);
    assert.equal(grown.agents.length, 4);
    assert.equal(grown.agents[3].status, 'offline');
    const stopped = (await api.post('/api/me/agents', { stop: [4] }, 'dev-prover')).body;
    assert.equal(stopped.agents.find((agent) => agent.slot === 4).enabled, false);
    assert.equal((await api.get('/api/me/agents', 'dev-prover')).body.desired_count, 3);
    for (const body of [{}, { count: 1, stop: [1] }, { count: 9 }, { count: 1.5 }, { stop: [] }, { stop: [7] }, { stop: [5] }, { count: 1, extra: true }]) {
      assert.equal((await api.post('/api/me/agents', body, 'dev-prover')).status, 400, JSON.stringify(body));
    }

    const activity = (await api.get('/api/me/agents?activity=1', 'dev-prover')).body;
    const slot2 = activity.agents.find((agent) => agent.slot === 2);
    const revoked = await api.post('/api/me/agents/revoke', { agent_id: slot2.agent_id, access_id: slot2.access_id }, 'dev-prover');
    assert.equal(revoked.status, 200);
    const after = revoked.body.agents.find((agent) => agent.slot === 2);
    assert.equal(after.status, 'offline');
    assert.equal(after.access_id, null);
    assert.equal((await api.get('/api/me/agents?activity=1', 'dev-prover')).body.online_count, 1);
    assert.equal((await api.post('/api/me/agents/revoke', { agent_id: slot2.agent_id, access_id: slot2.access_id }, 'dev-prover')).status, 409);
    assert.equal((await api.post('/api/me/agents/revoke', { agent_id: 'bob:nope', access_id: 'x' }, 'dev-prover')).status, 404);
    assert.equal((await api.post('/api/me/agents/revoke', { agent_id: slot2.agent_id }, 'dev-prover')).status, 400);
    assert.equal((await api.post('/api/me/agents/revoke', { agent_id: slot2.agent_id, access_id: 'x' }, 'dev-verifier')).status, 403);
  });
});

describe('v2 · GitHub account bodies', () => {
  let api;
  before(async () => {
    api = await freshClient();
  });

  it('answers every account body and keeps the binding stateful', async () => {
    const summary = (await api.post('/auth/github/account', {}, null)).body;
    assert.equal(summary.member_id, 'bob');
    assert.equal(summary.credits.main_site.points, 1280);
    assert.equal(typeof summary.credits.main_site.source, 'string');
    assert.equal(typeof summary.credits.internal.score, 'number');
    assert.equal(typeof summary.credits.internal.share_pct, 'number');

    assert.equal((await api.post('/auth/github/account', { token: 'dev-planner' }, null)).body.pending, 'lin');
    assert.equal((await api.post('/auth/github/account', { token: 'pm_unknown' }, null)).status, 403);

    const devices = (await api.post('/auth/github/account', { revoke_device: 2 }, null)).body.devices;
    assert.deepEqual(devices.map((device) => device.id), [1]);
    assert.equal((await api.post('/auth/github/account', { revoke_device: 99 }, null)).status, 404);

    const joined = (await api.post('/auth/github/account', { code: 'pmi_mockalpha01', member_id: 'bobby', roles: ['prover'] }, null)).body;
    assert.equal(joined.member_id, 'bobby');
    assert.deepEqual(joined.roles, ['prover']);
    assert.equal(joined.pending, null);
    assert.equal((await api.get('/api/health', null, { cookie: 'pm_github_mock=1' })).body.member_id, 'bobby', 'the cookie session follows the new binding');
    assert.equal((await api.post('/auth/github/account', { code: 'pmi_bad', member_id: 'bobby2' }, null)).status, 403);
    assert.equal((await api.post('/auth/github/account', { surprise: 1 }, null)).status, 400);
    assert.equal((await api.get('/auth/github/account', null)).body.member_id, 'bobby');
  });

  it('omits credits for an older Host (MOCK_ACCOUNT_CREDITS=0)', async (t) => {
    const other = client(await startMockServer({ MOCK_ACCOUNT_CREDITS: '0' }, (stop) => t.after(stop)));
    assert.equal('credits' in (await other.post('/auth/github/account', {}, null)).body, false);
  });
});

describe('v2 · MCP JSON-RPC', () => {
  let api;
  before(async () => {
    api = await freshClient();
  });

  it('returns proper JSON-RPC errors', async () => {
    const parse = await api.call('POST', '/mcp', { raw: '{bad' });
    assert.equal(parse.status, 400);
    assert.equal(parse.body.error.code, -32700);
    assert.equal((await api.post('/mcp', { id: 1, method: 'tools/call' })).body.error.code, -32600);
    assert.equal((await api.post('/mcp', { jsonrpc: '2.0', id: 2, method: 'nope' })).body.error.code, -32601);
    assert.equal((await api.post('/mcp', rpc('no_such_tool'))).body.error.code, -32602);
    assert.equal((await api.post('/mcp', { jsonrpc: '2.0', id: 3, method: 'tools/call', params: {} })).body.error.code, -32602);
    assert.equal((await api.post('/mcp', { jsonrpc: '2.0', method: 'notifications/initialized' })).status, 202);
    assert.equal((await api.call('POST', '/mcp', { raw: '{}', contentType: 'text/plain' })).status, 415);
    assert.equal((await api.post('/mcp', rpc('verify_draft'), null)).status, 401);
  });

  it('lists role-scoped tools and runs merged-proof / dispatch / verify tools', async () => {
    const proverTools = (await api.post('/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/list' }, 'dev-prover')).body.result.tools.map((tool) => tool.name);
    const plannerTools = (await api.post('/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/list' }, 'dev-planner')).body.result.tools.map((tool) => tool.name);
    assert.ok(proverTools.includes('verify_draft') && !proverTools.includes('set_node_dispatch'));
    assert.ok(plannerTools.includes('set_node_dispatch') && plannerTools.includes('get_merged_proof'));

    assert.equal((await api.post('/mcp', rpc('get_merged_proof', { task_id: 'L-task-004' }), 'dev-prover')).body.error.code, -32003);
    const merged = toolPayload(await api.post('/mcp', rpc('get_merged_proof', { task_id: 'L-task-004' }), 'dev-planner'));
    assert.ok(merged.merged_source.includes('lemma'));
    const missing = await api.post('/mcp', rpc('get_merged_proof', { task_id: 'L-nope' }), 'dev-planner');
    assert.equal(missing.body.result.isError, true);

    const noReason = await api.post('/mcp', rpc('set_node_dispatch', { task_id: 'L-task-004', node_ids: ['child-1'], paused: true }), 'dev-admin');
    assert.equal(noReason.body.result.isError, true);
    assert.equal((await api.post('/mcp', rpc('set_node_dispatch', { task_id: 'L-task-001', node_ids: ['child-1'], paused: true, reason: 'x' }), 'dev-planner')).body.error.code, -32003, 'lin does not manage ada-owned L-task-001');

    const failing = toolPayload(await api.post('/mcp', rpc('verify_draft', { task_id: 'L-task-004', node_id: 'child-1', proof: 'theorem x : True := by\n  sorry' }), 'dev-prover'));
    assert.equal(failing.ok, false);
    assert.equal(failing.diagnostics[0].line, 2);
    const runs = (await api.get('/api/tasks/L-task-004/verifications')).body;
    assert.equal(runs[0].node_id, 'child-1');
    assert.equal(runs[0].ok, false);
  });
});

describe('result patrol routes (#642)', () => {
  const CANDIDATE_KEYS = ['task_id', 'node_id', 'status_class', 'statement', 'has_merged_source',
    'merge_version', 'depends_on', 'first_seen_at', 'last_seen_at', 'seen_count',
    'status_history', 'review_state', 'review_note', 'reviewed_at'];

  it('serves the queue in the #687 wire shape without raw source', async () => {
    const list = await get('/api/patrol/candidates', 'dev-prover');
    assert.equal(list.status, 200);
    assert.ok(Array.isArray(list.body) && list.body.length >= 4);
    for (const candidate of list.body) {
      for (const key of CANDIDATE_KEYS) assert.ok(key in candidate, `candidate must carry ${key}`);
      assert.equal('merged_source' in candidate, false, 'raw merged source must never leave the controlled routes');
      assert.equal(typeof candidate.has_merged_source, 'boolean');
    }
    const rank = { goldbach_proved: 0, merged: 1, preflight_passed: 2, closed_subtree: 3 };
    for (let i = 1; i < list.body.length; i += 1) {
      assert.ok(rank[list.body[i - 1].status_class] <= rank[list.body[i].status_class],
        'queue must stay urgency-ordered');
    }
    const preflight = list.body.filter((row) => row.status_class === 'preflight_passed');
    const pendingIdx = preflight.findIndex((row) => row.review_state === 'pending');
    const reviewedIdx = preflight.findIndex((row) => row.review_state !== 'pending');
    assert.ok(pendingIdx >= 0 && reviewedIdx >= 0 && pendingIdx < reviewedIdx,
      'pending must sort before reviewed within the same status_class');
  });

  it('filters and validates the query surface', async () => {
    const pending = await get('/api/patrol/candidates?review_state=pending', 'dev-planner');
    assert.equal(pending.status, 200);
    assert.ok(pending.body.length >= 1 && pending.body.every((row) => row.review_state === 'pending'));
    const merged = await get('/api/patrol/candidates?status_class=merged', 'dev-planner');
    assert.equal(merged.status, 200);
    assert.ok(merged.body.every((row) => row.status_class === 'merged'));
    const limited = await get('/api/patrol/candidates?limit=2', 'dev-planner');
    assert.equal(limited.body.length, 2);
    assert.equal((await get('/api/patrol/candidates?review_state=bogus', 'dev-planner')).status, 400);
    assert.equal((await get('/api/patrol/candidates?status_class=bogus', 'dev-planner')).status, 400);
    assert.equal((await get('/api/patrol/candidates?limit=0', 'dev-planner')).status, 400);
    assert.equal((await get('/api/patrol/candidates?limit=201', 'dev-planner')).status, 400);
    assert.equal((await get('/api/patrol/candidates?limit=2&limit=3', 'dev-planner')).status, 400);
    assert.equal((await get('/api/patrol/candidates?bogus=1', 'dev-planner')).status, 400);
  });

  it('gates reads and writes by role', async () => {
    assert.equal((await get('/api/patrol/candidates', null)).status, 401);
    assert.equal((await get('/api/patrol/digest', null)).status, 401);
    assert.equal((await get('/api/patrol/candidates', 'dev-verifier')).status, 403);
    assert.equal((await get('/api/patrol/digest', 'dev-verifier')).status, 403);
    assert.equal((await post('/api/patrol/candidates/review',
      { task_id: 'L-task-006', node_id: 'leaf-01', state: 'reviewed' }, null)).status, 401);
    assert.equal((await post('/api/patrol/run', {}, null)).status, 401);
    assert.equal((await post('/api/patrol/candidates/review',
      { task_id: 'L-task-006', node_id: 'leaf-01', state: 'reviewed' }, 'dev-prover')).status, 403);
    assert.equal((await post('/api/patrol/run', {}, 'dev-prover')).status, 403);
    assert.equal((await post('/api/patrol/candidates/review',
      { task_id: 'L-task-006', node_id: 'leaf-01', state: 'reviewed' }, 'dev-verifier')).status, 403);
    assert.equal((await post('/api/patrol/run', {}, 'dev-verifier')).status, 403);
  });

  it('rejects patrol writes without a JSON content type', async () => {
    const noCt = await fetch(base + '/api/patrol/run', {
      method: 'POST', headers: { Authorization: 'Bearer dev-planner' },
    });
    assert.equal(noCt.status, 415);
    const textPlain = await fetch(base + '/api/patrol/candidates/review', {
      method: 'POST',
      headers: { Authorization: 'Bearer dev-planner', 'Content-Type': 'text/plain' },
      body: '{}',
    });
    assert.equal(textPlain.status, 415);
  });

  it('reports digest counts, suppressed repeats and upgrades', async () => {
    const digest = await get('/api/patrol/digest', 'dev-planner');
    assert.equal(digest.status, 200);
    assert.deepEqual(Object.keys(digest.body.counts).sort(),
      ['hold_publication', 'literature_covered', 'needs_recheck', 'pending', 'reviewed']);
    assert.ok(digest.body.counts.pending >= 1);
    const alertIds = digest.body.alerts.map((row) => `${row.task_id}/${row.node_id}`);
    assert.ok(alertIds.includes('L-task-006/leaf-01'), 'high-impact pending must keep alerting');
    assert.equal(alertIds.includes('L-task-003/leaf-02'), false,
      'low-impact repeat without upgrade must be suppressed');
    assert.ok(digest.body.alerts.every((row) => row.review_state === 'pending'));
    assert.ok(digest.body.upgrades.length >= 1);
    const upgrade = digest.body.upgrades[0];
    assert.deepEqual(Object.keys(upgrade).sort(), ['at', 'from', 'node_id', 'task_id', 'to']);
    assert.equal(upgrade.from, 'preflight_passed');
    assert.equal(upgrade.to, 'merged');
  });

  it('records, persists and validates review conclusions', async () => {
    const done = await post('/api/patrol/candidates/review',
      { task_id: ' L-task-006 ', node_id: 'leaf-01', state: 'needs_recheck', note: 'checked against the survey' },
      'dev-planner');
    assert.equal(done.status, 200);
    assert.equal(done.body.ok, true);
    assert.equal(done.body.task_id, 'L-task-006');
    assert.equal(done.body.review_state, 'needs_recheck');
    assert.equal(typeof done.body.reviewed_at, 'number');
    const after = await get('/api/patrol/candidates?review_state=needs_recheck', 'dev-prover');
    assert.ok(after.body.some((row) => row.task_id === 'L-task-006' && row.node_id === 'leaf-01'
      && row.review_note === 'checked against the survey'));
    const gone = await get('/api/patrol/candidates?review_state=pending', 'dev-prover');
    assert.equal(gone.body.some((row) => row.task_id === 'L-task-006' && row.node_id === 'leaf-01'), false);
    assert.equal((await post('/api/patrol/candidates/review',
      { task_id: 'L-task-006', node_id: 'leaf-01', state: 'bogus' }, 'dev-planner')).status, 400);
    assert.equal((await post('/api/patrol/candidates/review',
      { task_id: '   ', state: 'reviewed' }, 'dev-planner')).status, 400);
    assert.equal((await post('/api/patrol/candidates/review',
      { task_id: 'L-task-999', state: 'reviewed' }, 'dev-planner')).status, 404);
    assert.equal((await post('/api/patrol/candidates/review',
      { task_id: 'L-task-006', node_id: 'leaf-01', state: 'reviewed', bogus: 1 }, 'dev-planner')).status, 400);
    // A bare prefix mention is prose, not a credential — the Host accepts it.
    assert.equal((await post('/api/patrol/candidates/review',
      { task_id: 'L-task-006', node_id: 'leaf-01', state: 'reviewed', note: 'token pmi_abc' }, 'dev-planner')).status, 200);
    // A real-length token must be rejected, matching pm_domain::contains_proofmesh_secret.
    assert.equal((await post('/api/patrol/candidates/review',
      { task_id: 'L-task-006', node_id: 'leaf-01', state: 'reviewed', note: 'leaked pmi_abcdefghijklmnopqrstuvwx' }, 'dev-planner')).status, 400);
  });

  it('runs a manual pass and bumps seen counts', async () => {
    const before = await get('/api/patrol/candidates?review_state=literature_covered', 'dev-prover');
    const seenBefore = before.body.find((row) => row.task_id === 'L-task-005').seen_count;
    const report = await post('/api/patrol/run', {}, 'dev-planner');
    assert.equal(report.status, 200);
    assert.deepEqual(Object.keys(report.body).sort(), ['new_candidates', 'reappeared', 'status_upgrades', 'total']);
    assert.equal(report.body.total, report.body.reappeared);
    assert.ok(report.body.total >= 4);
    assert.deepEqual(report.body.new_candidates, []);
    const after = await get('/api/patrol/candidates?review_state=literature_covered', 'dev-prover');
    assert.equal(after.body.find((row) => row.task_id === 'L-task-005').seen_count, seenBefore + 1);
  });

  it('lets admins record reviews and trigger passes', async () => {
    const review = await post('/api/patrol/candidates/review',
      { task_id: 'L-task-001', node_id: '', state: 'reviewed', note: 'admin triage' }, 'dev-admin');
    assert.equal(review.status, 200);
    assert.equal(review.body.ok, true);
    const run = await post('/api/patrol/run', {}, 'dev-admin');
    assert.equal(run.status, 200);
    assert.ok(run.body.total >= 4);
  });
});

describe('public project browsing and visibility (#969 / #878)', () => {
  async function request(path, { method = 'GET', token, cookie, body } = {}) {
    const headers = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    if (cookie) headers.Cookie = cookie;
    if (method === 'POST') headers['Content-Type'] = 'application/json';
    const response = await fetch(base + path, {
      method, headers, body: method === 'POST' ? JSON.stringify(body ?? {}) : undefined,
    });
    return { status: response.status, headers: response.headers, body: await response.json() };
  }

  it('serves public projects and their work/deliveries anonymously while private stays 404', async () => {
    const list = await get('/api/v4/projects', null);
    assert.equal(list.status, 200);
    assert.equal(list.headers.get('vary'), 'Authorization, Cookie');
    assert.ok(list.body.items.some((item) => item.project_id === 'sample' && item.visibility === 'public'));
    assert.equal(list.body.items.some((item) => item.project_id === 'hidden'), false);
    assert.ok(list.body.items.every((item) => !('members' in item)));

    for (const path of [
      '/api/v4/projects/sample',
      '/api/v4/projects/sample/work',
      '/api/v4/projects/sample/work/probe-01',
      '/api/v4/projects/sample/deliveries',
      '/api/v4/projects/sample/deliveries/delivery-01',
    ]) {
      const response = await get(path, null);
      assert.equal(response.status, 200, path);
      assert.equal(response.headers.get('vary'), 'Authorization, Cookie', path);
      assert.equal(response.headers.get('cache-control'), 'no-store', path);
    }

    for (const path of [
      '/api/v4/projects/hidden',
      '/api/v4/projects/hidden/work',
      '/api/v4/projects/hidden/work/hidden-01',
      '/api/v4/projects/hidden/deliveries',
      '/api/v4/projects/hidden/deliveries/hidden-d-01',
    ]) {
      const response = await get(path, null);
      assert.equal(response.status, 404, path);
      assert.equal(response.body.error, 'project_resource_not_found', path);
    }

    // An unbound browser cookie reads public projects as anonymous.
    const unbound = { cookie: '__Host-proofmesh_session=unbound-browser-session' };
    assert.equal((await request('/api/v4/projects/sample', unbound)).status, 200);
    assert.equal((await request('/api/v4/projects/sample/work/probe-01', unbound)).status, 200);
    assert.equal((await request('/api/v4/projects/sample/deliveries/delivery-01', unbound)).status, 200);
    assert.equal((await request('/api/v4/projects/hidden', unbound)).status, 404);

    // A named member sees their private project; non-member admin does not.
    const memberList = await get('/api/v4/projects', 'dev-planner');
    assert.ok(memberList.body.items.some((item) => item.project_id === 'hidden' && item.visibility === 'private'));
    const hiddenDetail = await get('/api/v4/projects/hidden', 'dev-planner');
    assert.equal(hiddenDetail.status, 200);
    assert.equal(hiddenDetail.body.visibility, 'private');
    assert.equal('members' in hiddenDetail.body, false);
    assert.equal((await get('/api/v4/projects/hidden', 'dev-admin')).status, 404);
    const adminList = await get('/api/v4/projects', 'dev-admin');
    assert.equal(adminList.body.items.some((item) => item.project_id === 'hidden'), false);
  });

  it('rejects verifier-only, invalid and delegated credentials on public reads', async () => {
    for (const path of ['/api/v4/projects', '/api/v4/projects/sample', '/api/v4/projects/sample/work', '/api/v4/projects/sample/deliveries']) {
      const verifier = await get(path, 'dev-verifier');
      assert.equal(verifier.status, 403, path);
      const unknown = await get(path, 'dev-nobody');
      assert.equal(unknown.status, 401, path);
      const delegated = await request(path, { token: 'pmx_forbidden' });
      assert.equal(delegated.status, 403, path);
      assert.equal(delegated.body.error, 'research credential restricted to MCP', path);
    }
    const delegatedWrite = await request('/api/v4/projects', {
      method: 'POST',
      token: 'pmx_forbidden',
      body: { project_id: 'pmx-write-156', title: 'Blocked' },
    });
    assert.equal(delegatedWrite.status, 403);
    assert.equal(delegatedWrite.body.error, 'research credential restricted to MCP');
  });

  it('serves probe-02 events in ascending event_id order with ISO-8601 timestamps', async () => {
    const detail = await get('/api/v4/projects/sample/work/probe-02', null);
    assert.equal(detail.status, 200);
    assert.deepEqual(detail.body.events.map((event) => event.event_id), [1, 2, 3]);
    for (const event of detail.body.events) {
      assert.equal(typeof event.created_at, 'string');
      assert.match(event.created_at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    }
  });

  it('enforces planner-only project creation and public/private visibility', async () => {
    const body = { project_id: 'public-lab-138', title: 'Public Lab 138', visibility: 'public' };
    assert.equal((await post('/api/v4/projects', body, null)).status, 401);
    const unbound = await request('/api/v4/projects', {
      method: 'POST', cookie: '__Host-proofmesh_session=unbound-browser-session', body,
    });
    assert.equal(unbound.status, 401);
    assert.equal((await post('/api/v4/projects', body, 'dev-prover')).status, 403);
    assert.equal((await post('/api/v4/projects', body, 'dev-verifier')).status, 403);

    const invalid = await post('/api/v4/projects', {
      project_id: 'bad-vis-138', title: 'Bad visibility', visibility: 'unlisted',
    }, 'dev-planner');
    assert.equal(invalid.status, 400);
    assert.equal(invalid.body.error, 'invalid_project_request');

    const badTitle = await post('/api/v4/projects', {
      project_id: 'bad-title-156', title: '   ', visibility: 'private',
    }, 'dev-planner');
    assert.equal(badTitle.status, 400);
    assert.equal(badTitle.body.error, 'invalid_project_request');

    const unknownField = await post('/api/v4/projects', {
      project_id: 'bad-field-156', title: 'Extra', extra: true,
    }, 'dev-planner');
    assert.equal(unknownField.status, 400);
    assert.equal(unknownField.body.error, 'invalid_project_request');

    const created = await post('/api/v4/projects', body, 'dev-planner');
    assert.equal(created.status, 200);
    assert.deepEqual(created.body, { project_id: 'public-lab-138', owner_id: 'lin', visibility: 'public' });
    const duplicate = await post('/api/v4/projects', body, 'dev-planner');
    assert.equal(duplicate.status, 409);
    assert.equal(duplicate.body.error, 'project_exists');

    const anonDetail = await get('/api/v4/projects/public-lab-138', null);
    assert.equal(anonDetail.status, 200);
    assert.equal(anonDetail.body.visibility, 'public');
    assert.equal('members' in anonDetail.body, false);
    const anonList = await get('/api/v4/projects', null);
    assert.ok(anonList.body.items.some((item) => item.project_id === 'public-lab-138'));

    const privateBody = { project_id: 'private-lab-138', title: 'Private Lab 138' };
    const privateCreated = await post('/api/v4/projects', privateBody, 'dev-planner');
    assert.equal(privateCreated.status, 200);
    assert.deepEqual(privateCreated.body, {
      project_id: 'private-lab-138', owner_id: 'lin', visibility: 'private',
    });
    assert.equal((await get('/api/v4/projects/private-lab-138', null)).status, 404);
    assert.equal((await get('/api/v4/projects/private-lab-138', 'dev-planner')).body.visibility, 'private');
    assert.equal((await get('/api/v4/projects', null)).body.items
      .some((item) => item.project_id === 'private-lab-138'), false);
    assert.equal((await get('/api/v4/projects', 'dev-planner')).body.items
      .some((item) => item.project_id === 'private-lab-138'), true);
    assert.equal((await get('/api/v4/projects/private-lab-138', 'dev-admin')).status, 404);
  });

  it('keeps anonymous and non-planner writes on the 401/403 error shape', async () => {
    const anon = await post('/api/v4/projects', { project_id: 'anon-try-138', title: 'No' }, null);
    assert.equal(anon.status, 401);
    assert.equal(typeof anon.body.error, 'string');
    const cookieOnly = await request('/api/v4/projects', {
      method: 'POST',
      cookie: 'pm_github_mock=1',
      body: { project_id: 'anon-try-138', title: 'No' },
    });
    assert.equal(cookieOnly.status, 403);
    assert.equal(cookieOnly.body.error, 'planner role required');
  });

  it('respects runtime planner_can_create_tasks toggle and maintenance mode 503 on project creation', async () => {
    const initial = await get('/api/admin/settings', 'dev-admin');
    const v0 = initial.body.planner_can_create_tasks.version;
    try {
      const disabled = await post('/api/admin/settings', {
        key: 'planner_can_create_tasks', expected: v0, value: false,
      }, 'dev-admin');
      assert.equal(disabled.status, 200);
      assert.equal(disabled.body.value, false);

      const blocked = await post('/api/v4/projects', {
        project_id: 'planner-blocked-156', title: 'Blocked Planner', visibility: 'private',
      }, 'dev-planner');
      assert.equal(blocked.status, 403);
      assert.equal(blocked.body.error, 'planner_creation_disabled');

      const adminAllowed = await post('/api/v4/projects', {
        project_id: 'admin-allowed-156', title: 'Admin Allowed', visibility: 'private',
      }, 'dev-admin');
      assert.equal(adminAllowed.status, 200);

      const maintOn = await post('/api/admin/maintenance', { enabled: true }, 'dev-admin');
      assert.equal(maintOn.status, 200);
      const duringMaint = await post('/api/v4/projects', {
        project_id: 'maint-blocked-156', title: 'Blocked Maint', visibility: 'private',
      }, 'dev-admin');
      assert.equal(duringMaint.status, 503);
    } finally {
      await post('/api/admin/maintenance', { enabled: false }, 'dev-admin');
      const cur = await get('/api/admin/settings', 'dev-admin');
      await post('/api/admin/settings', {
        key: 'planner_can_create_tasks', expected: cur.body.planner_can_create_tasks.version, value: true,
      }, 'dev-admin');
    }
  });
});
