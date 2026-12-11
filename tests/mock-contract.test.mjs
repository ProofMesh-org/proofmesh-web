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
    assert.equal(invites.find((item) => item.invite_id === 'inv_beta02').remaining, 0);

    // Optimistic concurrency 409 on stale expected setting
    assert.equal((await post('/api/admin/settings', { key: 'max_concurrency', expected: 999, value: 8 }, 'dev-admin')).status, 409);

    // Reload + GitHub admin actions
    assert.equal((await post('/api/admin/reload', {}, 'dev-admin')).status, 200);
    assert.equal((await post('/api/admin/github', { action: 'approve', github_id: 583231, request_id: 'req_7' }, 'dev-admin')).status, 200);
    assert.equal((await post('/api/admin/github', { action: 'start_migration' }, 'dev-admin')).status, 200);
    const overviewAfter = (await get('/api/admin/overview', 'dev-admin')).body;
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
