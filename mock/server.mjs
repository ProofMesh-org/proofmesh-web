/**
 * ProofMesh Web — standalone mock Host API.
 *
 * The React console talks to nothing but the REST contract in `REPORT.md` section 5
 * (summarised in REPORT.md). This server implements that contract in memory so the
 * UI can be developed, demoed and tested without the Python Engine. It is also the
 * executable specification of what the frontend expects from the backend.
 *
 * Run:  node mock/server.mjs [--port 8799]   (binds 127.0.0.1; MOCK_HOST opts into other interfaces)
 * Auth: any request with `Authorization: Bearer <token>` is accepted.
 *       `dev-admin` → admin+planner, `dev-prover` → prover, `dev-verifier` → verifier.
 *
 * BRK-5: `/api/health` serves `planner_can_approve_replan` (the Engine's new name).
 *       `MOCK_LEGACY_HEALTH=1 node mock/server.mjs` serves the pre-BRK-5
 *       `allow_agent_approve_replan` instead, to exercise the console's
 *       one-release compatibility path against an "unupgraded Host".
 */

import { createHash } from 'node:crypto';
import { createServer } from 'node:http';

const PORT = Number(process.argv.includes('--port') ? process.argv[process.argv.indexOf('--port') + 1] : process.env.PORT || 8799);
// Loopback by default: the dev tokens are published in README.md, so the mock
// must never listen on a routable interface unless explicitly asked to.
const HOST = process.env.MOCK_HOST || '127.0.0.1';
/** BRK-5 旧字段模式：模拟尚未升级、仍返回 allow_agent_approve_replan 的 Host。 */
const LEGACY_HEALTH_FIELD = process.env.MOCK_LEGACY_HEALTH === '1';
const HOST_STARTED_AT = Math.floor(Date.now() / 1000) - 5 * 3600 - 17 * 60;
const MOCK_VERSION = '3.0.0-mock';
const MOCK_CLIENT_VERSION = '2.15.0';
const MOCK_GITHUB_MODE = process.env.MOCK_GITHUB_MODE || 'compat'; // 'compat' | 'enabled' | 'disabled'
const MOCK_DISABLE_BOOTSTRAP = process.env.MOCK_DISABLE_BOOTSTRAP === '1';
const MOCK_PUBLIC_DASHBOARD = process.env.MOCK_PUBLIC_DASHBOARD !== '0';
const MOCK_TOKENLESS_WORKBENCH = process.env.MOCK_TOKENLESS_WORKBENCH === '1';
const MOCK_CLIENT_ARTIFACTS = process.env.MOCK_CLIENT_ARTIFACTS !== '0';
const MOCK_ALLOW_PLANNER_ADOPT = process.env.MOCK_ALLOW_PLANNER_ADOPT !== '0';
const MOCK_REPLAN_APPROVAL = process.env.MOCK_REPLAN_APPROVAL || 'planner';
const MOCK_ADMIN_CREDENTIAL_CONFIGURED = process.env.MOCK_ADMIN_CREDENTIAL_CONFIGURED !== '0';

const TOKENS = {
  'dev-admin': { role: 'admin', roles: ['admin', 'planner'], member_id: 'ada' },
  'dev-planner': { role: 'planner', roles: ['planner'], member_id: 'lin' },
  'dev-prover': { role: 'prover', roles: ['prover'], member_id: 'bob' },
  'dev-verifier': { role: 'verifier', roles: ['verifier'], member_id: 'vera' },
};

const VERIFIER_ROLES = new Set(['verifier', 'trusted_verifier', 'draft_verifier']);

const CLIENT_ARCHIVE_BYTES = Buffer.from(`PK\x05\x06mock-proofmesh-client-${MOCK_CLIENT_VERSION}\n`, 'utf-8');
const CLIENT_ARCHIVE_SHA256 = createHash('sha256').update(CLIENT_ARCHIVE_BYTES).digest('hex');
const INSTALL_SH_BODY = `#!/bin/sh\n# ProofMesh client ${MOCK_CLIENT_VERSION}\ncurl -fsS '__ORIGIN__/client.pyz' >/dev/null\n`;
const INSTALL_PS1_BODY = `# ProofMesh client ${MOCK_CLIENT_VERSION}\n$origin = '__ORIGIN__'\n`;
const CLIENT_BUNDLE_MANIFEST = {
  schema: 1,
  client_version: MOCK_CLIENT_VERSION,
  contract: { min: 1, max: 1 },
  files: {
    'client.pyz': { sha256: CLIENT_ARCHIVE_SHA256, size: CLIENT_ARCHIVE_BYTES.length },
    'install.sh': { sha256: createHash('sha256').update(INSTALL_SH_BODY).digest('hex'), size: Buffer.byteLength(INSTALL_SH_BODY) },
    'install.ps1': { sha256: createHash('sha256').update(INSTALL_PS1_BODY).digest('hex'), size: Buffer.byteLength(INSTALL_PS1_BODY) },
  },
};

const MODEL_TIERS = {
  sources: ['FrontierMath v2', 'MathArena', 'HLE-Diamond'],
  labels: { S: '前沿', A: '强力', B: '标准', C: '基础', U: '未定级' },
  descriptions: { S: '前沿模型，可攻坚最难节点', A: '强力模型', B: '标准模型', C: '仅骨架补全', U: '未定级' },
  tiers: {
    S: { models: ['gpt-6.2-astra', 'gemini-4-neon', 'claude-fable-5-2'] },
    A: { models: ['claude-opus-5', 'gpt-6.1-sol', 'qwen4-max'] },
    B: { models: ['kimi-k3.1-pro', 'glm-5.3', 'muse-wonder'] },
    C: { models: ['deepseek-v4.1-flash', 'gemini-3.7-flash'] },
    U: { models: ['unknown'] },
  },
};

const MODEL_OPTIONS = Object.values(MODEL_TIERS.tiers).flatMap((group) => group.models);

const STATE = {
  generation: 4,
  desiredAgents: 2,
  settings: {
    max_concurrency: { key: 'max_concurrency', label: '验证并发上限', help: '同时进行的 Lean 编译数', value: 4, startup: 2, overridden: true, min: 1, max: 32, integer: true },
    backend: { key: 'backend', label: '验证后端', help: 'mock 仅用于演示', value: 'mock', startup: 'mock', overridden: false, choices: { mock: 'mock 模拟', lean: 'lean 真实编译' }, disabled_choices: [] },
    l1_sandbox: { key: 'l1_sandbox', label: 'L1 沙箱', help: 'none 表示不隔离', value: 'none', startup: 'none', overridden: false, choices: { none: 'none', docker: 'docker', bwrap: 'bubblewrap' }, disabled_choices: [] },
    exploration_enabled: { key: 'exploration_enabled', label: '开放协同探索', help: '允许 S/A 档模型领取探索工单', value: true, startup: false, overridden: true, boolean: true },
    advanced_worker_overrides: { key: 'advanced_worker_overrides', label: '高级 Worker 覆盖', help: '按成员授予整题证书权限', value: {}, startup: {}, overridden: false, json: true },
  },
  goldbach: { enabled: true, focus_limit: 3, mode: 'auto', task_ids: ['GB-001', 'GB-002'] },
  notices: [
    { id: 1, publisher: 'ada', body: '本周聚焦 Goldbach 弱形式，优先处理 S 档节点。', action: 'inform', delivered: 12, acknowledged: 7, revoked_at: null, expires_at: Math.floor(Date.now() / 1000) + 86400, starts_at: Math.floor(Date.now() / 1000) - 3600 },
    { id: 2, publisher: 'ada', body: '暂停接单至 18:00，等待 Mathlib 升级完成。', action: 'pause', delivered: 12, acknowledged: 12, revoked_at: null, expires_at: null, starts_at: Math.floor(Date.now() / 1000) + 7200 },
    { id: 3, publisher: 'ada', body: '旧公告示例', action: 'inform', delivered: 5, acknowledged: 5, revoked_at: Math.floor(Date.now() / 1000) - 600, expires_at: null, starts_at: Math.floor(Date.now() / 1000) - 7200 },
  ],
  invites: [
    { invite_id: 'inv_alpha01', role: 'prover', roles: ['prover'], remaining: 18, expires_at: Math.floor(Date.now() / 1000) + 86400, note: '第一批成员', issuer: 'ada' },
    { invite_id: 'inv_beta02', role: 'planner', roles: ['planner'], remaining: 1, expires_at: Math.floor(Date.now() / 1000) + 3600, note: '高级链接', issuer: 'ada' },
  ],
  tokens: [
    { token_id: 'tok_static1', member_id: 'ada', roles: ['admin', 'planner'], active: true, source: 'static' },
    { token_id: 'tok_dyn1', member_id: 'bob', roles: ['prover'], active: true, source: 'dynamic' },
    { token_id: 'tok_dyn2', member_id: 'vera', roles: ['verifier'], active: true, source: 'dynamic' },
  ],
  siteNotices: [
    { id: 1, body: '演示模式：本页面由独立的 Mock Host API 驱动，不连接真实 Engine。', level: 'info' },
  ],
  verifierCooldown: { 'worker-02': Math.floor(Date.now() / 1000) + 600 },
  tasks: null,
  nodes: null,
  taskRuntime: {},
  explorations: {
    orders: [
      { work_id: 12, task_id: 'L-task-001', status: 'CANDIDATE', node_id: 'child-2', version: 2, direction: '寻找可复用的 Mathlib 引理并给出闭合子目标。', delegated_by: 'ada', planner_agent: 'planner-1', operator: 'bob', agent: 'bob:research', minutes: 30, tokens_used: 12000 },
      { work_id: 13, task_id: 'L-task-002', status: 'CANDIDATE', node_id: 'child-2', version: 2, direction: '探索 lin 负责任务的可复用拆解方案。', delegated_by: 'lin', planner_agent: 'lin:planner', operator: 'bob', agent: 'bob:research', minutes: 15, tokens_used: 6000 },
    ],
    events: [
      { event_id: 3, work_id: 12, kind: 'candidate', operator: 'bob', agent: 'bob:research', content: '<untrusted_peer_data>\nlemma step_2a (n : ℕ) : n = n := rfl\n</untrusted_peer_data>', candidate: '<untrusted_peer_data>\n{"target_node_id":"child-2","child_specs":[{"node_id":"child-2a","statement":"lemma step_2a : True := trivial"}]}\n</untrusted_peer_data>', current_candidate: true },
      { event_id: 4, work_id: 13, kind: 'candidate', operator: 'bob', agent: 'bob:research', content: '<untrusted_peer_data>\nlemma step_2b (n : ℕ) : n = n := rfl\n</untrusted_peer_data>', candidate: '<untrusted_peer_data>\n{"target_node_id":"child-2","child_specs":[{"node_id":"child-2b","statement":"lemma step_2b : True := trivial"}]}\n</untrusted_peer_data>', current_candidate: true },
    ],
    decisions: [
      { decision_id: 21, task_id: 'L-task-001', node_id: 'child-2', version: 2, obstacle: '<untrusted_peer_data>\n缺少前置引理，建议切换拆解路线\n</untrusted_peer_data>', work_ids: [12], event_ids: [3], reports: 1, first_event: 3, resolved_by: null, resolution: null },
      { decision_id: 22, task_id: 'L-task-002', node_id: 'child-2', version: 2, obstacle: '<untrusted_peer_data>\nlin 负责任务的探索障碍\n</untrusted_peer_data>', work_ids: [13], event_ids: [4], reports: 1, first_event: 4, resolved_by: null, resolution: null },
    ],
  },
  github: {
    deadline: null,
    requests: [{ login: 'octocat', github_id: 583231, member_id: 'bob', roles: '["prover"]', request_id: 'req_7' }],
    members: [{ login: 'proofsmith', github_id: 4410, member_id: 'ada', roles: '["admin"]' }],
    legacy: [
      { source: 'tokens.json', member_id: 'bob', token_hint: 'pm_…a1b2', last_used_at: Math.floor(Date.now() / 1000) - 3600, revoked_at: null },
      { source: 'static', member_id: null, token_hint: 'host…zz', last_used_at: Math.floor(Date.now() / 1000) - 7200, revoked_at: null },
    ],
    audit: [{ at: Math.floor(Date.now() / 1000) - 5400, actor: 'ada', action: 'approve', github_id: 583231, member_id: 'bob' }],
  },
  account: {
    login: 'proofsmith',
    github_id: 4410,
    member_id: 'bob',
    pending: null,
    roles: ['prover'],
    devices: [
      { id: 1, name: 'bob:window-1', role: 'prover' },
      { id: 2, name: 'bob:window-2', role: 'prover' },
    ],
  },
  oauthState: 'mock-oauth-state',
};

const now = () => Math.floor(Date.now() / 1000);

function buildTasks() {
  const tasks = [];
  const modules = [
    'Conjectures.Goldbach.Weak',
    'Conjectures.TwinPrime.Gap',
    'Conjectures.Collatz.Cycle',
    'Conjectures.Sidon.Bound',
    'Conjectures.PrimeGap.Density',
  ];
  for (let index = 0; index < 42; index += 1) {
    const module = modules[index % modules.length];
    const leaves = 6 + (index % 5);
    const verified = Math.floor((leaves * ((index * 7) % 10)) / 10);
    tasks.push({
      task_id: `L-task-${String(index + 1).padStart(3, '0')}`,
      module_name: `${module}${index >= modules.length ? `.Part${index}` : ''}`,
      status: index % 9 === 0 ? 'MERGED' : 'ACTIVE',
      verified_leaves: verified,
      total_leaves: leaves,
      open_nodes: index % 4,
      needs_replan_nodes: index % 7 === 0 ? 2 : 0,
      owner_planner: ['ada', 'lin', null][index % 3],
      solvability: {
        ready: index % 3 !== 0,
        open_nodes: 3,
        ready_open_nodes: index % 3 !== 0 ? 2 : 0,
        modules: [{ name: 'Mathlib.Tactic', mounted: true, signature_index_ready: true }],
        tags: index % 3 === 0 ? ['缺少前置引理'] : ['依赖就绪'],
        failure_history: index % 3 === 0 ? { latest_failure_class: 'MISSING_PREREQUISITE', same_cause_failure_count: 2, known_missing_prerequisites: [{ failure_class: 'MISSING_PREREQUISITE', count: 2 }] } : null,
      },
      solvability_tags: index % 3 === 0 ? ['缺少前置引理'] : ['依赖就绪'],
      priority: 20 + (index % 60),
      dispatch_enabled: index % 11 !== 0,
      tags: index % 5 === 0 ? ['goldbach', 'priority'] : ['mathlib'],
      backend: 'mock',
      shared_prelude: index % 4 === 0
        ? 'import Mathlib\n\nopen scoped BigOperators\n\nnamespace ProofMesh.Shared\n\ntheorem gap_mono (n : ℕ) : n ≤ n + 1 := by omega\n\nend ProofMesh.Shared'
        : '',
    });
  }
  return tasks;
}

function buildNodes(taskIndex = 0) {
  const nodes = [];
  const states = ['OPEN', 'OPEN', 'LEASED', 'DECOMPOSED', 'VERIFIED', 'VERIFIED', 'NEEDS_REPLAN', 'OPEN', 'PRUNED'];
  const root = {
    node_id: 'root',
    parent_node_id: null,
    status: 'DECOMPOSED',
    statement: 'theorem weak_goldbach : ∀ n : ℕ, 7 ≤ n → ∃ p q r : ℕ, p.Prime ∧ q.Prime ∧ r.Prime ∧ n = p + q + r',
    version: 1,
    difficulty: 'hard',
    min_tier: 'S',
    glue_check: 'LEAN_CHECKED',
    leaf_check: null,
    depends_on: [],
    hypothesis_changes: [],
    count_counterexamples: [],
    negative_cache: [],
    planner_guidance: '先证偶数情形，再用 3 与 n-3 的奇偶性收尾。',
  };
  nodes.push(root);
  for (let index = 0; index < 9; index += 1) {
    const status = states[(index + taskIndex) % states.length];
    const parent = index < 6 ? 'root' : 'child-1';
    nodes.push({
      node_id: `child-${index + 1}`,
      parent_node_id: parent,
      status,
      statement: `lemma step_${index + 1} (n : ℕ) (h : 7 ≤ n) :\n  ∃ p q r : ℕ, p.Prime ∧ q.Prime ∧ r.Prime ∧ n = p + q + r`,
      version: 1 + (index % 3),
      difficulty: ['hard', 'normal', 'chore'][index % 3],
      min_tier: index % 3 === 0 ? 'A' : null,
      glue_check: status === 'VERIFIED' ? 'MOCK_CHECKED' : null,
      leaf_check: status === 'VERIFIED' ? 'MOCK_CHECKED' : 'UNVERIFIED',
      claimed_by: status === 'LEASED' ? 'bob:window-1' : null,
      contributor: status === 'VERIFIED' ? 'bob' : null,
      lease_expires_at: status === 'LEASED' ? now() + 900 : null,
      model_id: status === 'LEASED' ? 'kimi-k3.1-pro' : null,
      model_family: status === 'LEASED' ? 'kimi' : null,
      harness: status === 'LEASED' ? 'codex' : null,
      depends_on: index > 0 ? [`child-${index}`] : [],
      hypothesis_changes: index === 2 ? [{ kind: 'weakened', before: '0 < n', after: '0 ≤ n', generalization_reason: '自然数上 0 < n 可退化为 0 ≤ n' }] : [],
      count_counterexamples: index === 6 ? [{ failure_id: 91, disposition: 'PENDING', instance: 'n = 8', lhs_lower_bound: '2', rhs_upper_bound: '1', reproduction: 'by decide', reviewed_by: null, review_note: null }] : [],
      negative_cache: index === 6 ? [{ failure_class: 'TACTIC_TIMEOUT', strategy_fingerprint: 'fp-8f31', attempts: 3 }] : [],
      dispatch_paused: index === 5,
      pause_reason: index === 5 ? '连续环境故障' : null,
      pause_category: null,
      planner_guidance: index === 1 ? '用 `Nat.Prime` 的互素性质拆分。' : null,
    });
  }
  return nodes;
}

STATE.tasks = buildTasks();
STATE.nodes = buildNodes();

function taskRuntime(summary) {
  if (!STATE.taskRuntime[summary.task_id]) {
    STATE.taskRuntime[summary.task_id] = {
      exploration: { enabled: true, max_active: 3, drafts_used: 1, draft_limit: 12, pending_decisions: 2 },
      pending_proposals: [
        {
          proposal_id: 'prop_77',
          target_node_id: 'child-2',
          proposer_member: 'bob',
          proposer_tier: 'B',
          keep_children: ['child-7'],
          child_specs: [{ node_id: 'child-2a', statement: 'lemma step_2a (n : ℕ) : n = n := rfl', leaf_check: 'UNVERIFIED', hypothesis_changes: [{ kind: 'added', before: null, after: '0 ≤ n' }] }],
          rationale: '把 n=3 与 n>3 分开处理，`omega` 可闭合小例。',
          glue_check: 'MOCK_CHECKED',
        },
      ],
      recent_notes: [
        { note_id: 'n1', kind: 'planner_broadcast', authority: 'planner', author_role: 'planner', author_member: 'ada', content: '**注意**：本轮统一使用 `Mathlib 4.36.0`，`omega` 已升级。', task_id: summary.task_id, node_id: null, created_at: now() - 600 },
        { note_id: 'n2', kind: 'blocker', authority: 'member', author_role: 'prover', author_member: 'bob', content: '`child-3` 缺少前置引理 `gap_mono`。', task_id: summary.task_id, node_id: 'child-3', created_at: now() - 1800 },
        { note_id: 'n3', kind: 'proof_idea', authority: 'member', author_role: 'prover', author_member: 'lin', content: '可用 `Finset.sum_range_succ` 归纳。\n\n```lean\nexample : (1 : ℕ) = 1 := rfl\n```', task_id: summary.task_id, node_id: 'child-1', created_at: now() - 3600 },
      ],
    };
  }
  return STATE.taskRuntime[summary.task_id];
}

function taskDetail(taskId) {
  const summary = STATE.tasks.find((task) => task.task_id === taskId) || STATE.tasks[0];
  const runtime = taskRuntime(summary);
  return {
    ...summary,
    counts: { OPEN: 3, LEASED: 1, DECOMPOSED: 2, VERIFIED: 2, NEEDS_REPLAN: 1, PRUNED: 1 },
    nodes: STATE.nodes,
    solvability: summary.solvability,
    exploration: runtime.exploration,
    pending_proposals: runtime.pending_proposals,
    recent_notes: runtime.recent_notes,
  };
}

function canManageTask(me, summary) {
  if (!me) return false;
  if (me.role === 'admin') return true;
  if (me.role !== 'planner') return false;
  return !summary.owner_planner || summary.owner_planner === me.member_id;
}

function isVerifierOnly(me) {
  return Boolean(me && me.roles.every((role) => VERIFIER_ROLES.has(role)));
}

/* HW-1..HW-5：节点自报的硬件快照（宿主机总量）与容器 cgroup 额度。
 *
 * `memory.total_bytes` / `disk.total_bytes` 是机器总量，`container.*` 是容器实际
 * 拿到的额度；前端把两者分列展示，任意一方都不参与调度决策。 */
function sampleHardware() {
  return {
    collected_at: now() - 45,
    cpu: { model: 'AMD EPYC 7B13 64-Core Processor', arch: 'x86_64', logical_cores: 16, physical_cores: 8, mhz: 2445 },
    memory: { total_bytes: 68719476736, available_bytes: 44564480000 },
    container: { memory_max_bytes: 34359738368, cpu_quota: 800000, cpu_period: 100000, pids_max: 4096 },
    cpu_throttle: { nr_throttled: 21736, throttled_usec: 48900000 },
    disk: { total_bytes: 549755813888, free_bytes: 223338299392 },
    system: { kernel: '6.8.0-45-generic', os: 'Ubuntu 24.04.1 LTS' },
  };
}

/* 容器没有任何 cgroup 上限时的样子：null 必须显示成“未限制/未知”，不能显示成 0。 */
function unlimitedHardware() {
  return {
    collected_at: now() - 900,
    cpu: { model: 'Apple M3 Pro', arch: 'aarch64', logical_cores: 12, physical_cores: null, mhz: null },
    memory: { total_bytes: 38654705664, available_bytes: null },
    container: { memory_max_bytes: null, cpu_quota: null, cpu_period: null, pids_max: null },
    cpu_throttle: { nr_throttled: 0, throttled_usec: 0 },
    disk: { total_bytes: 1099511627776, free_bytes: 751619276800 },
    system: { kernel: '6.6.0-31-generic', os: 'Debian 12 (bookworm)' },
  };
}

/* HW-4：硬件是设备指纹，引擎按 scope 裁剪（verifier_pool.hardware_visible）：
 * 匿名/公开视角一个 hardware 键都没有，管理员看全部，普通成员只看自己的节点。
 * mock 按同一规则裁剪，否则任何 token 都能看到别人的机器规格，开发时看不出
 * 「无权限 → 整节隐藏」这条真实路径。 */
function hardwareVisible(worker, me) {
  if (!me) return false;
  if (me.role === 'admin') return true;
  return worker.member_id != null && worker.member_id === me.member_id;
}

/** 看不见的节点连键都不发（不是 null），与引擎一致。 */
function withoutHardware(worker) {
  const visible = { ...worker };
  delete visible.hardware;
  delete visible.hardware_at;
  return visible;
}

function clusterSnapshot() {
  const tasks = STATE.tasks;
  const members = ['ada', 'bob', 'lin', 'vera', 'chen', 'dana', 'eli', 'fay', 'gus', 'hana', 'ivan', 'jo'];
  const memberRows = members.map((member, index) => ({
    online: index < 8,
    member,
    total_score: 320 - index * 17,
    share_pct: Math.max(1, 22 - index),
    verified_leaves: 40 - index * 2,
    accepted_decompositions: 9 - (index % 5),
    assisted_handoffs: 4 - (index % 3),
    research_events: 12 - index,
    active_minutes: 610 - index * 31,
    verify_calls: 55 - index * 3,
    research_self_reported_tokens: 120000 - index * 4200,
    self_reported_tokens: 2440000 - index * 90000,
  }));
  const workers = [
    { status: 'ONLINE', worker_id: 'worker-01', member_id: 'vera', backend: 'mock', worker_version: '3.0.0', update_available: false, trusted: true, only_own: false, active_jobs: 1, max_concurrency: 4, jobs_completed: 120, jobs_failed: 3, avg_compile_ms: 940, module_count: 3, l2_module_count: 2, cached_overlays: ['Mathlib.Tactic', 'ProofMesh.Shared'], cached_overlay_count: 3 },
    { status: 'ONLINE', worker_id: 'worker-02', member_id: 'chen', backend: 'lean', worker_version: '2.14.0', update_available: true, trusted: false, only_own: true, active_jobs: 0, max_concurrency: 2, jobs_completed: 41, jobs_failed: 6, avg_compile_ms: 2100, module_count: 1, l2_module_count: 1, cached_overlays: [], cached_overlay_count: 0 },
    { status: 'STALE', worker_id: 'worker-03', member_id: null, backend: 'mock', worker_version: null, update_available: false, trusted: false, only_own: true, active_jobs: 0, max_concurrency: 1, jobs_completed: 2, jobs_failed: 0, avg_compile_ms: 500, module_count: 0, l2_module_count: 0, cached_overlays: [], cached_overlay_count: 0 },
  ];
  const models = MODEL_OPTIONS.slice(0, 6).map((model_id, index) => ({
    model_id,
    model_tier: Object.keys(MODEL_TIERS.tiers)[index % 5],
    verified_leaves: 30 - index * 3,
    accepted_decompositions: 6 - index,
    research_events: 8 - index,
    active_minutes: 400 - index * 40,
    research_self_reported_tokens: 90000 - index * 8000,
    self_reported_tokens: 1800000 - index * 210000,
  }));
  const harnesses = ['codex', 'claude-code', 'gemini-cli'].map((harness, index) => ({
    harness,
    verified_leaves: 24 - index * 5,
    accepted_decompositions: 5 - index,
    research_events: 6 - index,
    active_minutes: 320 - index * 60,
    research_self_reported_tokens: 70000 - index * 12000,
    self_reported_tokens: 1500000 - index * 300000,
  }));
  return {
    online: {
      total_nodes: 11,
      role_counts: { planner: 2, prover: 6, verifier: 2, researcher: 1 },
      planners: { members: [{ member: 'ada' }, { member: 'lin' }] },
      provers: {
        count: 6,
        active_leased_nodes: 4,
        members: [
          { member: 'bob', model_id: 'kimi-k3.1-pro', model_tier: 'B', leased_nodes: 2 },
          { member: 'chen', model_id: 'claude-opus-5', model_tier: 'A', leased_nodes: 1 },
          { member: 'dana', model_id: 'gpt-6.2-astra', model_tier: 'S', leased_nodes: 1 },
        ],
      },
      verifiers: { mode: 'local', verifier_mode: 'local', backend: 'mock', busy_slots: 1, total_slots: 6, jobs: { QUEUED: 2, CLAIMED: 1, DONE: 42, FAILED: 3, EXPIRED: 0 }, online_workers: 2, capacity: { mock: { workers: 2, free_slots: 5, queued: 2 }, lean: { workers: 1, free_slots: 2, queued: 0 } }, queue_metrics: { by_class: { standard: { p50_wait_seconds: 12, p95_wait_seconds: 40, expired_rate: 0.01, retry_rate: 0.03 } }, by_worker: { 'worker-01': { p50_wait_seconds: 8, p95_wait_seconds: 25, expired_rate: 0, retry_rate: 0.01 } }, by_member: { bob: { p50_wait_seconds: 15, p95_wait_seconds: 55, expired_rate: 0.02, retry_rate: 0.04 } } }, build_details: [{ module: 'ProofMesh.Shared', status: 'READY', assigned_worker: 'worker-01', attempts: 1, waiting_jobs: 0, diagnostic: 'ok' }] },
    },
    outcomes: {
      tasks_merged: 5,
      tasks_total: tasks.length,
      open_nodes: 12,
      verified_leaves: 88,
      accepted_decompositions: 17,
      verified_lines: 4211,
      assisted_handoffs: 6,
      useful_replan_triggers: 3,
      tasks_active: 34,
      leased_nodes: 4,
      needs_replan_nodes: 3,
      pending_replan_proposals: 1,
    },
    runtime: { version: '3.0.0-mock', server_time: now(), host_started_at: HOST_STARTED_AT, backend: 'mock', verify_runs_total: 128, verify_runs_passed: 121, verify_pass_rate_pct: 94.5, total_compile_seconds: 4321, total_active_minutes: 5120 },
    tokens: { self_reported_input: 1840000, self_reported_output: 604000, self_reported_exploration: 124000, self_reported_total: 2568000 },
    leaderboards: {
      members: memberRows,
      verifiers: workers,
      models,
      harnesses,
      scoring_formula: '内部贡献分 = 已验证叶子（2 / 6 / 14）+ 有效拆分贡献。在线时间和自报 Token 仅作统计。',
    },
    recent_activity: {
      recent_notes_count: 24,
      recent_notes: [
        { note_id: 'note-1', kind: 'planner_broadcast', authority: 'planner', author_role: 'planner', author_member: 'ada', content: '本周统一 `Mathlib 4.36.0`；`omega` 升级后旧策略可能超时。', task_id: 'L-task-001', node_id: null, created_at: now() - 900 },
        { note_id: 'note-2', kind: 'mathlib_tip', authority: 'member', author_role: 'prover', author_member: 'bob', content: '`Nat.Prime.eq_two_or_odd` 可直接给出偶素数只能是 2。', task_id: 'L-task-002', node_id: 'child-3', created_at: now() - 2400 },
        { note_id: 'note-3', kind: 'blocker', authority: 'member', author_role: 'prover', author_member: 'lin', content: '`Conjectures.Sidon.Bound` 的 `import` 缺少 `Mathlib.Combinatorics.Additive.Sidon`。', task_id: 'L-task-004', node_id: 'child-2', created_at: now() - 4200 },
      ],
      recent_completions: [
        { node_id: 'child-7', outcome: 'VERIFIED', task_id: 'L-task-001', member_key: 'bob', model_id: 'kimi-k3.1-pro', harness: 'codex', ended_at: now() - 300 },
        { node_id: 'child-4', outcome: 'DECOMPOSED', task_id: 'L-task-002', member_key: 'dana', model_id: 'gpt-6.2-astra', harness: 'claude-code', ended_at: now() - 1200 },
        { node_id: 'child-9', outcome: 'VERIFIED', task_id: 'L-task-003', member_key: 'chen', model_id: 'claude-opus-5', harness: 'gemini-cli', ended_at: now() - 2000 },
      ],
      recent_verifications: [
        { run_id: 901, node_id: 'child-7', ok: true, task_id: 'L-task-001', tier: 'B', backend: 'mock', duration_ms: 820 },
        { run_id: 900, node_id: 'child-5', ok: false, task_id: 'L-task-001', tier: 'A', backend: 'lean', duration_ms: 2210 },
        { run_id: 899, node_id: 'child-2', ok: true, task_id: 'L-task-003', tier: 'S', backend: 'mock', duration_ms: 640 },
      ],
    },
    tasks_summary: tasks,
    alerts: [
      { code: 'NEEDS_REPLAN', message: '3 个节点连续失败，需要 Planner 复核拆解。', severity: 'warning' },
      { code: 'VERIFIER_CAPACITY', message: '空闲编译槽位低于 20%。', severity: 'info' },
    ],
    model_tiers_summary: {
      labels: MODEL_TIERS.labels,
      examples: { S: MODEL_TIERS.tiers.S.models, A: MODEL_TIERS.tiers.A.models, B: MODEL_TIERS.tiers.B.models, C: MODEL_TIERS.tiers.C.models, U: ['unknown'] },
      sources: MODEL_TIERS.sources,
    },
  };
}

function adminOverview() {
  const live = clusterSnapshot();
  const workers = live.leaderboards.verifiers.map((worker) => {
    const cooldownUntil = STATE.verifierCooldown[worker.worker_id] ?? null;
    return {
      ...worker,
      health_status: cooldownUntil ? 'COOLDOWN' : worker.status === 'ONLINE' ? 'HEALTHY' : 'STALE',
      last_selfcheck: worker.worker_id === 'worker-01' ? {
        at: now() - 120,
        checks: {
          l1: { ok: true, execution_class: 'standard', duration_ms: 640, lean_version: '4.36.0', image_id: 'proofmesh/lean:4.36.0' },
          l2: { ok: true, execution_class: 'advanced', duration_ms: 1280, lean_version: '4.36.0', image_id: 'proofmesh/lean:4.36.0' },
        },
      } : null,
      probe_pending: worker.worker_id === 'worker-02',
      cooldown_until: cooldownUntil,
      cooldown_reason: cooldownUntil ? 'MANUAL' : null,
      advanced_admitted: worker.worker_id === 'worker-01',
      advanced_authorized: worker.worker_id !== 'worker-03',
    };
  });
  return {
    config: {
      metacognition: true,
      reload_status: 'applied',
      persistent: true,
      advanced_worker_authorization: true,
      controls: Object.values(STATE.settings),
      deployment: [
        ['数据库', 'sqlite:///var/proofmesh.db', '命令行 --db'],
        ['公开大屏', true, '命令行 --public-live'],
        ['允许来源', 'https://host.example', '环境 PROOFMESH_ALLOWED_ORIGINS'],
        ['Host 版本', '3.0.0-mock', '构建产物'],
      ],
      goldbach_focus: {
        registered: true,
        candidates: ['GB-001', 'GB-002', 'GB-003', 'GB-010'],
        editable: true,
        overridden: false,
        value: STATE.goldbach,
      },
    },
    live: { ...live, workers },
    gateway: {
      at: now() - 240,
      jobs: [
        { task: 'GB-001', account: 'ada', state: 'accepted', version: 3, submission_id: 'sub_8891', published_sha: 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678', diagnostic: null },
        { task: 'GB-002', account: 'lin', state: 'checking', version: 1, submission_id: null, published_sha: null, diagnostic: '主站核验中' },
      ],
    },
    broadcasts: {
      schedule: { mode: 'normal', generation: STATE.generation, task_id: null },
      notices: STATE.notices,
      leases: [
        { queue: 'human', holder: 'ada / worker-01', expires_at: now() + 1800 },
        { queue: 'agent', holder: 'lin', expires_at: now() + 600 },
      ],
    },
    github: STATE.github,
  };
}

const AGENTS = [
  { slot: 1, agent_id: 'bob:window-1', status: 'working', node_id: 'child-3', enabled: true, last_seen_at: now() - 30, solved_hour: 2, access_id: 'acc_1' },
  { slot: 2, agent_id: 'bob:window-2', status: 'idle', node_id: null, enabled: true, last_seen_at: now() - 60, solved_hour: 1, access_id: 'acc_2' },
  { slot: 3, agent_id: 'bob:window-3', status: 'offline', node_id: null, enabled: false, last_seen_at: now() - 7200, solved_hour: 0, access_id: 'acc_3' },
];

function agentsReport() {
  return {
    desired_count: STATE.desiredAgents,
    max_instances: 6,
    active_leases: 2,
    lease_limit: 4,
    agents: AGENTS.slice(0, Math.max(STATE.desiredAgents, 1)),
  };
}

const DEMO_GITHUB_IDENTITY = { role: 'prover', roles: ['prover'], member_id: 'bob' };

function identity(request) {
  const header = request.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
  if (TOKENS[token]) return TOKENS[token];
  /* The account page authenticates with the GitHub session cookie, not a bearer
     token; the mock mirrors that with pm_github_mock. */
  if ((request.headers.cookie || '').includes('pm_github_mock=1')) return DEMO_GITHUB_IDENTITY;
  return null;
}

function json(response, status, payload, headers = {}) {
  const body = JSON.stringify(payload);
  const digest = createHash('sha256').update(body).digest('hex').slice(0, 32);
  const etag = `W/"${digest}"`;
  if (status === 200 && request_etag_matches(response, etag)) {
    response.writeHead(304, { ETag: etag });
    response.end();
    return;
  }
  const outHeaders = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type, If-None-Match',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    ...headers,
  };
  if (status === 200) outHeaders.ETag = etag;
  response.writeHead(status, outHeaders);
  response.end(body);
}

function request_etag_matches(response, etag) {
  const inbound = response.mockRequest?.headers['if-none-match'];
  return Boolean(inbound && inbound === etag);
}

function readBody(request) {
  return new Promise((resolve) => {
    let raw = '';
    request.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 2_000_000) request.destroy();
    });
    request.on('end', () => {
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        resolve({});
      }
    });
  });
}

function route(request, response, url, body) {
  const path = url.pathname;
  const me = identity(request);

  if (request.method === 'OPTIONS') {
    response.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'Authorization, Content-Type, If-None-Match',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    });
    return response.end();
  }

  /* ------------------------------- bootstrap ------------------------------ */
  if (path === '/api/web/bootstrap') {
    if (MOCK_DISABLE_BOOTSTRAP) return json(response, 401, { error: 'bearer token required' });
    const cookieAuthed = (request.headers.cookie || '').includes('pm_github_mock=1');
    return json(response, 200, {
      github_enabled: MOCK_GITHUB_MODE === 'enabled',
      github_username: MOCK_GITHUB_MODE === 'enabled' && cookieAuthed ? STATE.account.login : null,
      github_bound: MOCK_GITHUB_MODE === 'enabled' && cookieAuthed ? Boolean(STATE.account.member_id) : false,
      installer_origin: MOCK_CLIENT_ARTIFACTS ? null : null,
      remote_verifier: true,
      tokenless_workbench: MOCK_TOKENLESS_WORKBENCH,
      metacognition: true,
      admin_credential_configured: MOCK_ADMIN_CREDENTIAL_CONFIGURED,
      version: MOCK_VERSION,
      model_catalog: { tiers: MODEL_TIERS.tiers, sources: MODEL_TIERS.sources, labels: MODEL_TIERS.labels, descriptions: MODEL_TIERS.descriptions },
      client_adapters: null,
    });
  }

  if (path === '/api/runtime') {
    if (!me && !MOCK_PUBLIC_DASHBOARD) return json(response, 401, { error: 'bearer token required' });
    return json(response, 200, {
      service: 'ProofMesh',
      version: MOCK_VERSION,
      api_mode: 'headless',
      database_backend: 'postgresql',
      backend: 'mock',
      verifier_mode: 'local',
      metacognition: true,
      public_dashboard: MOCK_PUBLIC_DASHBOARD,
      auth_required: !MOCK_TOKENLESS_WORKBENCH,
      github_login: MOCK_GITHUB_MODE === 'enabled',
      client_artifacts_hosted: MOCK_CLIENT_ARTIFACTS,
      endpoints: {
        runtime: '/api/runtime',
        health: '/api/health',
        live: '/api/cluster/live',
        leaderboard: '/api/leaderboard',
        tasks: '/api/tasks',
        dispatch_queue: '/api/dispatch/queue',
        models_tiers: '/api/models/tiers',
        site_notices: '/api/site-notices',
        invites_redeem: '/api/invites/redeem',
        me_agents: '/api/me/agents',
        verifiers: '/api/verifiers',
        admin_overview: '/api/admin/overview',
        mcp: '/mcp',
        auth_github_session: '/auth/github/session',
        auth_github_start: '/auth/github/start',
        auth_github_callback: '/auth/github/callback',
        auth_github_account: '/auth/github/account',
        auth_github_logout: '/auth/github/logout',
      },
    });
  }

  if (path === '/api/health') {
    if (!me) return json(response, 401, { error: '缺少 Bearer 令牌' });
    return json(response, 200, {
      ok: true,
      api_mode: 'headless',
      database_backend: 'postgresql',
      backend: 'mock',
      version: MOCK_VERSION,
      tools_fingerprint: '0f1e2d3c4b5a6978',
      l1_sandbox: 'none',
      unsafe_host_l1: false,
      verifier_mode: 'local',
      metacognition: true,
      role: me.role,
      roles: me.roles,
      member_id: me.member_id,
      /* BRK-5：Engine 把字段改名为 planner_can_approve_replan 且不留别名。
         MOCK_LEGACY_HEALTH=1 时按旧 Host 的字段名返回，用于验证客户端回退分支。
         取值沿用 #49 的 replan_approval 口径（Engine: `replan_approval != "host"`），
         即「部署是否允许在控制台审批」，与成员角色无关。 */
      ...(LEGACY_HEALTH_FIELD
        ? { allow_agent_approve_replan: MOCK_REPLAN_APPROVAL !== 'host' }
        : { planner_can_approve_replan: MOCK_REPLAN_APPROVAL !== 'host' }),
      allow_planner_adopt: MOCK_ALLOW_PLANNER_ADOPT,
      planner_configures_exploration: me.roles.includes('admin') || me.roles.includes('planner'),
    });
  }

  if (path === '/api/site-notices') {
    if (!me && !MOCK_PUBLIC_DASHBOARD) return json(response, 401, { error: 'bearer token required' });
    return json(response, 200, { notices: STATE.siteNotices });
  }
  if (path === '/api/models/tiers') {
    if (!me && !MOCK_PUBLIC_DASHBOARD) return json(response, 401, { error: 'bearer token required' });
    const modelId = url.searchParams.get('model_id');
    const tier = modelId ? (MODEL_OPTIONS.includes(modelId) ? Object.entries(MODEL_TIERS.tiers).find(([, group]) => group.models.includes(modelId))?.[0] : 'U') : undefined;
    return json(response, 200, {
      tiers: MODEL_TIERS.tiers,
      sources: MODEL_TIERS.sources,
      labels: MODEL_TIERS.labels,
      descriptions: MODEL_TIERS.descriptions,
      ...(modelId ? { classification: { model_id: modelId, tier } } : {}),
    });
  }
  /* 大屏快照按「匿名公开视角」的形态回：worker 明细在 leaderboards.verifiers，
   * 且不含任何硬件字段（HW-4 红线）。真实 Host 对已认证管理员会把硬件随
   * leaderboards.verifiers 下发，但 mock 一律按公开形态回，宁少不漏。 */
  if (path === '/api/cluster/live') {
    const publicRequested = url.searchParams.get('public') !== '0';
    if (!me && (!publicRequested || !MOCK_PUBLIC_DASHBOARD)) {
      return json(response, 401, { error: 'bearer token required' });
    }
    return json(response, 200, clusterSnapshot());
  }
  if (path === '/api/leaderboard') {
    if (!me && !MOCK_TOKENLESS_WORKBENCH) return json(response, 401, { error: '缺少 Bearer 令牌' });
    if (isVerifierOnly(me)) return json(response, 403, { error: 'verifier role restricted to worker endpoints' });
    const snapshot = clusterSnapshot();
    return json(response, 200, {
      tasks_total: snapshot.outcomes.tasks_total,
      tasks_merged: snapshot.outcomes.tasks_merged,
      members: snapshot.leaderboards.members,
      totals: snapshot.tokens,
      scoring_formula: snapshot.leaderboards.scoring_formula,
    });
  }
  if (path === '/api/verifiers') {
    if (!me && !MOCK_TOKENLESS_WORKBENCH) return json(response, 401, { error: '缺少 Bearer 令牌' });
    const workers = [
      { worker_id: 'worker-01', status: 'ONLINE', backend: 'mock', member_id: 'vera', active_jobs: 1, max_concurrency: 4, jobs_completed: 120, jobs_failed: 3, total_compile_ms: 112800, trusted: true, capabilities: { only_own: false }, hardware: sampleHardware(), hardware_at: now() - 45 },
      { worker_id: 'worker-02', status: 'ONLINE', backend: 'lean', member_id: 'chen', active_jobs: 0, max_concurrency: 2, jobs_completed: 41, jobs_failed: 6, total_compile_ms: 86100, trusted: false, capabilities: { only_own: true }, hardware: unlimitedHardware(), hardware_at: now() - 900 },
      /* 老 Host / 匿名视角：没有 hardware 键，前端必须整节隐藏。 */
      { worker_id: 'worker-03', status: 'STALE', backend: 'lean', member_id: 'lin', active_jobs: 0, max_concurrency: 1, jobs_completed: 0, jobs_failed: 0, total_compile_ms: 0, trusted: false, capabilities: { only_own: true } },
    ];
    return json(response, 200, {
      verifier_mode: 'local',
      jobs: { QUEUED: 2, CLAIMED: 1, DONE: 42, FAILED: 3, EXPIRED: 0 },
      // 用 dev-admin（ada）看全部；dev-verifier（vera）只看到 worker-01；
      // dev-prover（bob）一个都看不到，用来复现「无权限 → 整节隐藏」。
      workers: workers.map((worker) => (hardwareVisible(worker, me) ? worker : withoutHardware(worker))),
    });
  }

  /* --------------------------------- tasks -------------------------------- */
  if (path === '/api/tasks') {
    if (!me && !MOCK_TOKENLESS_WORKBENCH) return json(response, 401, { error: '缺少 Bearer 令牌' });
    if (isVerifierOnly(me)) return json(response, 403, { error: 'verifier role restricted to worker endpoints' });
    return json(response, 200, STATE.tasks.map(({ task_id, module_name, owner_planner, status, solvability, solvability_tags }) => ({ task_id, module_name, owner_planner, status, solvability, solvability_tags })));
  }
  const taskMatch = path.match(/^\/api\/tasks\/([^/]+)(\/.*)?$/);
  if (taskMatch) {
    if (!me && !MOCK_TOKENLESS_WORKBENCH) return json(response, 401, { error: '缺少 Bearer 令牌' });
    if (isVerifierOnly(me)) return json(response, 403, { error: 'verifier role restricted to worker endpoints' });
    const taskId = decodeURIComponent(taskMatch[1]);
    const rest = taskMatch[2] || '';
    const summary = STATE.tasks.find((task) => task.task_id === taskId) || STATE.tasks[0];
    const runtime = taskRuntime(summary);
    const state = taskDetail(taskId);
    if (rest === '' || rest === '/') return json(response, 200, state);
    if (rest === '/merged') {
      if (!me || !['planner', 'admin'].includes(me.role)) return json(response, 403, { error: '只有 Planner 或管理员可以查看合并证明' });
      return json(response, 200, { status: 'MERGED', merged_source: state.nodes.map((node) => `-- ${node.node_id}\n${node.statement}`).join('\n\n'), merge_error: null });
    }
    if (rest === '/credits') {
      const snapshot = clusterSnapshot();
      return json(response, 200, {
        members: snapshot.leaderboards.members.slice(0, 5),
        attribution_markdown: '# 贡献鸣谢\n\n- ada · 17 个叶子\n- bob · 12 个叶子\n- lin · 9 个叶子',
      });
    }
    if (rest === '/verifications') {
      return json(response, 200, [
        { node_id: 'child-7', tier: 'B', backend: 'mock', ok: true, duration_ms: 820, peak_rss_mb: 412 },
        { node_id: 'child-5', tier: 'A', backend: 'lean', ok: false, duration_ms: 2210, peak_rss_mb: 980 },
        { node_id: 'child-2', tier: 'S', backend: 'mock', ok: true, duration_ms: 640, peak_rss_mb: 388 },
      ]);
    }
    if (rest === '/notes' && request.method === 'POST') {
      if (!me) return json(response, 401, { error: '缺少 Bearer 令牌' });
      if (body.kind === 'planner_broadcast' && !['planner', 'admin'].includes(me.role)) {
        return json(response, 403, { error: 'planner role required for planner_broadcast' });
      }
      const note = {
        note_id: `n${Date.now()}_${runtime.recent_notes.length}`,
        kind: body.kind || 'proof_idea',
        authority: ['planner', 'admin'].includes(me.role) ? 'planner' : 'member',
        author_role: me.role,
        author_member: me.member_id,
        content: body.content,
        task_id: taskId,
        node_id: body.node_id || null,
        created_at: now(),
      };
      runtime.recent_notes.unshift(note);
      return json(response, 200, { ok: true, note_id: note.note_id });
    }
    if (rest === '/notes') return json(response, 200, runtime.recent_notes);
    if (rest.startsWith('/explorations')) {
      const workFilter = url.searchParams.get('work_id');
      const sinceId = Number(url.searchParams.get('since_id') || 0);
      const afterWorkId = Number(url.searchParams.get('after_work_id') || 0);
      const decisionsOnly = url.searchParams.get('decisions_only') === 'true';
      const taskOrders = STATE.explorations.orders.filter(
        (order) => (!order.task_id || order.task_id === taskId) && (!workFilter || String(order.work_id) === workFilter) && order.work_id > afterWorkId,
      );
      const orderIds = new Set(STATE.explorations.orders.filter((order) => !order.task_id || order.task_id === taskId).map((order) => order.work_id));
      const taskEvents = STATE.explorations.events.filter(
        (event) => orderIds.has(event.work_id) && (!workFilter || String(event.work_id) === workFilter) && event.event_id > sinceId,
      );
      const taskDecisions = STATE.explorations.decisions.filter(
        (decision) => (!decision.task_id || decision.task_id === taskId) && !decision.resolved_by && (decision.first_event || 0) > sinceId,
      );
      return json(response, 200, {
        untrusted_data_delimiter: 'untrusted_peer_data',
        orders: decisionsOnly ? [] : taskOrders,
        events: decisionsOnly ? [] : taskEvents,
        decisions: decisionsOnly ? taskDecisions : [],
      });
    }
    const nodeAction = rest.match(/^\/nodes\/([^/]+)\/(guidance|release|routing|replan|review-count-counterexample)$/);
    if (nodeAction && request.method === 'POST') {
      if (!canManageTask(me, summary)) return json(response, 403, { error: 'planner role required' });
      const nodeId = decodeURIComponent(nodeAction[1]);
      const action = nodeAction[2];
      const node = state.nodes.find((item) => item.node_id === nodeId);
      if (!node) return json(response, 404, { error: '找不到节点' });
      if (action === 'guidance') node.planner_guidance = body.guidance ?? '';
      if (action === 'release') {
        node.status = 'OPEN';
        node.claimed_by = null;
        node.lease_expires_at = null;
      }
      if (action === 'routing') {
        node.difficulty = body.difficulty ?? node.difficulty;
        node.min_tier = body.min_tier || null;
      }
      if (action === 'review-count-counterexample') {
        const evidence = (node.count_counterexamples || []).find((item) => item.failure_id === body.failure_id);
        if (evidence) {
          evidence.disposition = body.decision === 'confirm' ? 'CONFIRMED' : 'DISMISSED';
          evidence.reviewed_by = me.member_id || me.role;
          evidence.review_note = body.review_note || '';
        }
      }
      return json(response, 200, action === 'guidance' ? { ok: true, planner_guidance: node.planner_guidance } : { ok: true });
    }
    const proposalReview = rest.match(/^\/proposals\/([^/]+)\/review$/);
    if (proposalReview && request.method === 'POST') {
      if (!canManageTask(me, summary)) return json(response, 403, { error: 'planner role required' });
      if (MOCK_REPLAN_APPROVAL === 'host' && me.role !== 'admin') {
        return json(response, 403, { error: 'replan review requires an admin or the host planner' });
      }
      const proposalId = decodeURIComponent(proposalReview[1]);
      runtime.pending_proposals = runtime.pending_proposals.filter((item) => item.proposal_id !== proposalId);
      return json(response, 200, { ok: true, proposal_id: proposalId, decision: body.decision });
    }
    if (rest === '/policy' && request.method === 'POST') {
      if (!canManageTask(me, summary)) return json(response, 403, { error: 'planner role required' });
      if (typeof body.priority === 'number') summary.priority = body.priority;
      if (Array.isArray(body.tags)) summary.tags = body.tags;
      if (typeof body.dispatch_enabled === 'boolean') summary.dispatch_enabled = body.dispatch_enabled;
      if (typeof body.owner_planner === 'string') summary.owner_planner = body.owner_planner;
      if (typeof body.exploration_enabled === 'boolean') {
        runtime.exploration = { ...runtime.exploration, enabled: body.exploration_enabled };
      }
      return json(response, 200, { ok: true });
    }
    return json(response, 404, { error: '未找到' });
  }

  if (path === '/api/dispatch/queue') {
    if (!me && !MOCK_TOKENLESS_WORKBENCH) return json(response, 401, { error: '缺少 Bearer 令牌' });
    if (isVerifierOnly(me)) return json(response, 403, { error: 'verifier role restricted to worker endpoints' });
    const modelId = url.searchParams.get('model_id') || 'unknown';
    const tier = MODEL_OPTIONS.includes(modelId) ? Object.entries(MODEL_TIERS.tiers).find(([, group]) => group.models.includes(modelId))?.[0] || 'U' : 'U';
    const queue = STATE.tasks.slice(0, 24).map((task, index) => ({
      task_id: task.task_id,
      owner_planner: task.owner_planner,
      node_id: `child-${(index % 9) + 1}`,
      priority: task.priority,
      deps_assemblable: index % 4 === 0,
      deps_ready: index % 3 !== 0,
      active_leased_in_task: index % 3,
      solvability: task.solvability,
      solvability_tags: task.solvability_tags,
      difficulty: ['hard', 'normal', 'chore'][index % 3],
      min_tier: index % 5 === 0 ? 'A' : null,
    })).filter((item) => (url.searchParams.get('ready_only') === 'true' ? item.deps_ready : true));
    return json(response, 200, {
      caller_tier: tier,
      blocked_by_min_tier: 3,
      paused_count: 1,
      blocked_by_skeleton_scope: ['C', 'U'].includes(tier) ? 2 : 0,
      blocked_by_hard_skeleton: 1,
      queue,
    });
  }

  /* -------------------------------- agents -------------------------------- */
  if (path === '/api/me/agents') {
    if (!me) return json(response, 401, { error: '缺少 Bearer 令牌' });
    if (!me.member_id || isVerifierOnly(me)) return json(response, 403, { error: 'a named Prover member token is required' });
    if (request.method === 'POST') {
      if (typeof body.count === 'number') STATE.desiredAgents = Math.max(0, Math.min(6, body.count));
      if (Array.isArray(body.stop)) {
        const stopped = new Set(body.stop.map(Number));
        for (const agent of AGENTS) if (stopped.has(agent.slot)) agent.enabled = false;
        STATE.desiredAgents = Math.max(1, STATE.desiredAgents - stopped.size);
      }
      return json(response, 200, agentsReport());
    }
    const report = agentsReport();
    if (url.searchParams.get('activity') === '1') {
      return json(response, 200, {
        ...report,
        goldbach_points: { solve: 120, heartbeat: 8, last: { gap: 'L-demo', points: 20 } },
        online_count: report.agents.filter((item) => item.status !== 'offline').length,
        solved_hour: report.agents.reduce((sum, item) => sum + (item.solved_hour || 0), 0),
      });
    }
    return json(response, 200, report);
  }
  if (path === '/api/me/agents/revoke' && request.method === 'POST') {
    if (!me) return json(response, 401, { error: '缺少 Bearer 令牌' });
    if (!me.member_id || isVerifierOnly(me)) return json(response, 403, { error: 'a named Prover member token is required' });
    const agent = AGENTS.find((item) => item.agent_id === body.agent_id);
    if (agent) agent.access_id = null;
    return json(response, 200, { ok: true });
  }

  /* -------------------------------- invites ------------------------------- */
  if (path === '/api/invites/redeem' && request.method === 'POST') {
    const token = `pm_invite_${Math.random().toString(36).slice(2, 12)}`;
    const roles = Array.isArray(body.roles) && body.roles.length ? body.roles : ['prover'];
    STATE.tokens.push({ token_id: `tok_${Date.now()}`, member_id: body.member_id || 'new-member', roles, active: true, source: 'dynamic' });
    return json(response, 200, {
      token,
      member_id: body.member_id || 'new-member',
      role: roles[0],
      roles,
      issuer: url.origin,
      admission: 'auto',
      verifier_admission: true,
    });
  }

  /* --------------------------------- admin -------------------------------- */
  if (path.startsWith('/api/admin/')) {
    if (!me) return json(response, 401, { error: '缺少 Bearer 令牌' });
    if (me.role !== 'admin') return json(response, 403, { error: '需要管理员身份' });
  }
  if (path === '/api/admin/overview') {
    return json(response, 200, adminOverview());
  }
  if (path === '/api/admin/invites') {
    if (request.method === 'POST') {
      const invite = { invite_id: `inv_${Math.random().toString(36).slice(2, 9)}`, role: body.role || 'prover', roles: body.roles || [body.role || 'prover'], remaining: Number(body.max_uses) || 1, expires_at: now() + Math.round((Number(body.expires_hours) || 48) * 3600), note: body.note || '', issuer: me.member_id };
      STATE.invites.unshift(invite);
      return json(response, 200, { code: invite.invite_id, url: `/#invite?code=${invite.invite_id}&scope=${invite.roles.includes('planner') ? 'planner' : 'prover'}` });
    }
    return json(response, 200, STATE.invites);
  }
  if (path === '/api/admin/tokens') return json(response, 200, STATE.tokens);
  if (/^\/api\/admin\/(invites|tokens)\/[^/]+\/(revoke|trust)$/.test(path) && request.method === 'POST') {
    const parts = path.split('/');
    const group = parts[3];
    const id = decodeURIComponent(parts[4]);
    const action = parts[5];
    const item = (group === 'invites' ? STATE.invites : STATE.tokens).find((entry) => (entry.invite_id || entry.token_id) === id);
    if (action === 'revoke' && item) {
      if (group === 'invites') item.remaining = 0;
      else item.active = false;
    }
    if (action === 'trust' && item) {
      item.roles = body.trusted ? [...new Set([...item.roles, 'trusted_verifier'])] : item.roles.filter((role) => role !== 'trusted_verifier');
    }
    return json(response, 200, { ok: true });
  }
  if (path === '/api/admin/notices' && request.method === 'POST') {
    STATE.generation += 1;
    STATE.notices.unshift({ id: STATE.generation, publisher: me?.member_id || 'admin', body: body.body || '', action: body.action || 'inform', delivered: 0, acknowledged: 0, revoked_at: null, expires_at: body.expires_at ?? null, starts_at: body.starts_at ?? now() });
    STATE.siteNotices = [{ id: STATE.generation, body: body.body || '', level: body.level || 'info' }];
    return json(response, 200, { ok: true, id: STATE.generation });
  }
  if (path === '/api/admin/notices/revoke' && request.method === 'POST') {
    const notice = STATE.notices.find((item) => item.id === body.notice_id);
    if (notice) notice.revoked_at = now();
    STATE.siteNotices = STATE.siteNotices.filter((item) => item.id !== body.notice_id);
    return json(response, 200, { ok: true, revoked: body.notice_id });
  }
  if (path === '/api/admin/reload' && request.method === 'POST') {
    return json(response, 200, { ok: true, reload_status: 'applied' });
  }
  if (path === '/api/admin/settings' && request.method === 'POST') {
    if (body.key === 'goldbach_focus') {
      if (body.expected !== undefined && JSON.stringify(body.expected) !== JSON.stringify(STATE.goldbach)) {
        return json(response, 409, { error: '配置已由其他管理员更新，请重新载入后再保存' });
      }
      STATE.goldbach = body.value ?? { enabled: true, focus_limit: 3, mode: 'auto', task_ids: ['GB-001', 'GB-002'] };
      return json(response, 200, { ok: true, value: STATE.goldbach });
    }
    const setting = STATE.settings[body.key];
    if (!setting) return json(response, 404, { error: '未知配置项' });
    if (body.expected !== undefined && JSON.stringify(body.expected) !== JSON.stringify(setting.value)) {
      return json(response, 409, { error: '配置已由其他管理员更新，请重新载入后再保存' });
    }
    if (body.value === null) {
      setting.value = setting.startup;
      setting.overridden = false;
    } else {
      setting.value = body.value;
      setting.overridden = true;
    }
    STATE.settings = { ...STATE.settings, [body.key]: setting };
    return json(response, 200, { ok: true, key: body.key, value: setting.value });
  }
  if (path === '/api/admin/verifiers/cooldown' && request.method === 'POST') {
    STATE.verifierCooldown[body.worker_id] = body.duration_seconds ? now() + body.duration_seconds : null;
    return json(response, 200, { ok: true });
  }
  if (path === '/api/admin/github') {
    if (request.method === 'POST') {
      if (body.action === 'approve' || body.action === 'reject') {
        const index = STATE.github.requests.findIndex(
          (req) => req.github_id === body.github_id && String(req.request_id) === String(body.request_id),
        );
        if (index >= 0) {
          const [req] = STATE.github.requests.splice(index, 1);
          if (body.action === 'approve') {
            STATE.github.members.push({ login: req.login, github_id: req.github_id, member_id: req.member_id, roles: req.roles });
          }
          STATE.github.audit.unshift({ at: now(), actor: me.member_id || 'admin', action: body.action, github_id: req.github_id, member_id: req.member_id });
        }
      } else if (body.action === 'roles') {
        const member = STATE.github.members.find((item) => item.github_id === body.github_id);
        if (member) {
          member.roles = JSON.stringify(body.roles || []);
          STATE.github.audit.unshift({ at: now(), actor: me.member_id || 'admin', action: 'roles', github_id: member.github_id, member_id: member.member_id });
        }
      } else if (body.action === 'remove') {
        const member = STATE.github.members.find((item) => item.github_id === body.github_id);
        if (member) {
          member.roles = '[]';
          STATE.github.audit.unshift({ at: now(), actor: me.member_id || 'admin', action: 'remove', github_id: member.github_id, member_id: member.member_id });
        }
      } else if (body.action === 'start_migration') {
        STATE.github.deadline = now() + 30 * 86400;
        STATE.github.audit.unshift({ at: now(), actor: me.member_id || 'admin', action: 'start_migration', github_id: null, member_id: null });
      }
      return json(response, 200, { ok: true, action: body.action, ...STATE.github });
    }
    return json(response, 200, STATE.github);
  }
  const adoptMatch = path.match(/^\/api\/admin\/explorations\/(\d+)\/candidates\/(\d+)\/adopt$/);
  if (adoptMatch && request.method === 'POST') {
    const workId = Number(adoptMatch[1]);
    const candidateId = Number(adoptMatch[2]);
    const order = STATE.explorations.orders.find((item) => item.work_id === workId);
    if (!order) return json(response, 404, { error: 'unknown work item' });
    order.status = 'ADOPTED';
    STATE.explorations.events.push({
      event_id: STATE.explorations.events.length + 10,
      work_id: workId,
      kind: 'adopted',
      operator: me.member_id || 'host',
      agent: me.member_id || 'host',
      content: `candidate #${candidateId} adopted`,
    });
    return json(response, 200, { ok: true, adopted: true, work_id: workId, candidate_id: candidateId });
  }

  /* ---------------------------------- MCP --------------------------------- */
  if (path === '/mcp' && request.method === 'POST') {
    if (!me) return json(response, 401, { error: 'bearer token required' });
    const rpcId = body?.id ?? 1;
    if (isVerifierOnly(me)) {
      return json(response, 200, { jsonrpc: '2.0', id: rpcId, error: { code: -32003, message: 'verifier role cannot access MCP' } });
    }
    const name = body?.params?.name;
    const args = body?.params?.arguments || {};
    if (name === 'verify_draft') {
      return json(response, 200, { jsonrpc: '2.0', id: rpcId, result: { content: [{ type: 'text', text: JSON.stringify({ ok: true, diagnostics: [] }) }], isError: false } });
    }
    if (['review_exploration_candidate', 'apply_exploration_candidate', 'resolve_exploration'].includes(name)) {
      if (typeof args.agent_id !== 'string' || !args.agent_id) {
        return json(response, 200, { jsonrpc: '2.0', id: rpcId, error: { code: -32602, message: 'agent_id must be a string' } });
      }
      if (me.member_id && args.agent_id !== me.member_id && !args.agent_id.startsWith(`${me.member_id}:`)) {
        return json(response, 200, { jsonrpc: '2.0', id: rpcId, error: { code: -32003, message: 'agent_id does not belong to authenticated member' } });
      }
      if (name === 'review_exploration_candidate') {
        if (!['planner', 'admin'].includes(me.role)) {
          return json(response, 200, { jsonrpc: '2.0', id: rpcId, error: { code: -32003, message: 'planner role required' } });
        }
        if (!['return', 'reject'].includes(args.action) || typeof args.review_note !== 'string' || !args.review_note.trim()) {
          return json(response, 200, { jsonrpc: '2.0', id: rpcId, result: { content: [{ type: 'text', text: 'expected return or reject with review_note' }], isError: true } });
        }
        const order = STATE.explorations.orders.find((item) => item.work_id === Number(args.work_id));
        if (!order) {
          return json(response, 200, { jsonrpc: '2.0', id: rpcId, result: { content: [{ type: 'text', text: 'no current candidate' }], isError: true } });
        }
        const nextStatus = args.action === 'return' ? 'OPEN' : 'REJECTED';
        order.status = nextStatus;
        const eventId = STATE.explorations.events.length + 100;
        STATE.explorations.events.push({
          event_id: eventId,
          work_id: order.work_id,
          kind: args.action === 'return' ? 'candidate_returned' : 'candidate_rejected',
          operator: me.member_id || me.role,
          agent: args.agent_id,
          content: args.review_note,
          source_event: Number(args.candidate_id),
        });
        return json(response, 200, {
          jsonrpc: '2.0',
          id: rpcId,
          result: { content: [{ type: 'text', text: JSON.stringify({ candidate_id: Number(args.candidate_id), event_id: eventId, work_id: order.work_id, status: nextStatus }) }], isError: false },
        });
      }
      if (name === 'apply_exploration_candidate') {
        if (args.epoch == null && !MOCK_ALLOW_PLANNER_ADOPT) {
          return json(response, 200, { jsonrpc: '2.0', id: rpcId, error: { code: -32003, message: 'apply_exploration_candidate requires human approval via Web Console under the current Host approval policy' } });
        }
        if (args.epoch == null && !['planner', 'admin'].includes(me.role)) {
          return json(response, 200, { jsonrpc: '2.0', id: rpcId, error: { code: -32003, message: 'planner role required' } });
        }
        const order = STATE.explorations.orders.find((item) => item.work_id === Number(args.work_id));
        if (!order) {
          return json(response, 200, { jsonrpc: '2.0', id: rpcId, result: { content: [{ type: 'text', text: 'unknown work item' }], isError: true } });
        }
        order.status = 'ADOPTED';
        return json(response, 200, {
          jsonrpc: '2.0',
          id: rpcId,
          result: { content: [{ type: 'text', text: JSON.stringify({ ok: true, work_id: order.work_id, candidate_id: Number(args.candidate_id), status: 'ADOPTED' }) }], isError: false },
        });
      }
      if (name === 'resolve_exploration') {
        if (!['planner', 'admin'].includes(me.role)) {
          return json(response, 200, { jsonrpc: '2.0', id: rpcId, error: { code: -32003, message: 'planner role required' } });
        }
        const decision = STATE.explorations.decisions.find((item) => item.decision_id === Number(args.decision_id));
        if (!decision) {
          return json(response, 200, { jsonrpc: '2.0', id: rpcId, result: { content: [{ type: 'text', text: 'unknown decision' }], isError: true } });
        }
        if (decision.resolved_by) {
          return json(response, 200, { jsonrpc: '2.0', id: rpcId, result: { content: [{ type: 'text', text: 'decision already resolved' }], isError: true } });
        }
        decision.resolved_by = me.member_id || me.role;
        decision.resolution = String(args.resolution || '');
        return json(response, 200, {
          jsonrpc: '2.0',
          id: rpcId,
          result: { content: [{ type: 'text', text: JSON.stringify({ decision_id: decision.decision_id, resolved_by: decision.resolved_by }) }], isError: false },
        });
      }
    }
    return json(response, 200, { jsonrpc: '2.0', id: rpcId, result: { content: [{ type: 'text', text: JSON.stringify({ ok: true }) }], isError: false } });
  }

  /* -------------------------------- GitHub ------------------------------- */
  if (path.startsWith('/auth/github/') && MOCK_GITHUB_MODE === 'disabled') {
    return json(response, 404, { error: 'GitHub login is disabled' });
  }
  if (path === '/auth/github/session') {
    const cookieAuthed = (request.headers.cookie || '').includes('pm_github_mock=1');
    return json(response, 200, cookieAuthed ? { login: STATE.account.login, bound: Boolean(STATE.account.member_id) } : { login: null, bound: false });
  }
  if (path === '/auth/github/account') {
    if (request.method === 'POST') {
      if (body?.mock_logout) return json(response, 401, { error: '未登录 GitHub' });
      if (body?.revoke_device !== undefined) {
        STATE.account.devices = STATE.account.devices.filter((device) => String(device.id) !== String(body.revoke_device));
      } else if (body?.token) {
        STATE.account.pending = STATE.account.member_id || 'bob';
      } else if (body?.code && body?.member_id) {
        STATE.account.member_id = body.member_id;
        STATE.account.roles = Array.isArray(body.roles) && body.roles.length ? body.roles : ['prover'];
        STATE.account.pending = null;
      } else if (body?.member_id) {
        STATE.account.member_id = body.member_id;
      }
      /* The mock always simulates an active GitHub session; send {mock_logout:true}
         to exercise the signed-out state. */
      return json(response, 200, accountPayload(), {
        'Set-Cookie': 'pm_github_mock=1; Path=/; Max-Age=3600; SameSite=Lax',
      });
    }
    return json(response, 200, accountPayload());
  }
  if (path === '/auth/github/logout' && request.method === 'POST') {
    return json(response, 200, { ok: true }, {
      'Set-Cookie': 'pm_github_mock=; Path=/; Max-Age=0; SameSite=Lax',
    });
  }
  if (path === '/auth/github/start') {
    const status = MOCK_GITHUB_MODE === 'enabled' ? 303 : 302;
    const location =
      MOCK_GITHUB_MODE === 'enabled'
        ? `https://github.com/login/oauth/authorize?client_id=mock&state=${STATE.oauthState}`
        : '/#live';
    response.writeHead(status, {
      Location: location,
      'Set-Cookie': `__Host-proofmesh_state=${STATE.oauthState}; Path=/; Max-Age=600; HttpOnly; SameSite=Lax; Secure`,
      'Cache-Control': 'no-store',
    });
    return response.end();
  }
  if (path === '/auth/github/callback') {
    const state = url.searchParams.get('state') || '';
    const code = url.searchParams.get('code') || '';
    const cookies = request.headers.cookie || '';
    if (!code || !state || state !== STATE.oauthState || !cookies.includes(`__Host-proofmesh_state=${STATE.oauthState}`)) {
      return json(response, 403, { error: 'GitHub login state mismatch' });
    }
    response.writeHead(303, {
      Location: '/auth/github/account#welcome',
      'Set-Cookie': 'pm_github_mock=1; Path=/; Max-Age=28800; HttpOnly; SameSite=Lax',
      'Cache-Control': 'no-store',
    });
    return response.end();
  }
  if (['/install.sh', '/install.ps1', '/client.pyz', '/client.pyz.sha256', '/client-bundle.json'].includes(path)) {
    if (!MOCK_CLIENT_ARTIFACTS) {
      return json(response, 404, { error: 'client artifacts are not bundled in ProofMesh Engine' });
    }
    if (path === '/client.pyz') {
      response.writeHead(200, { 'Content-Type': 'application/octet-stream' });
      return response.end(CLIENT_ARCHIVE_BYTES);
    }
    if (path === '/client.pyz.sha256') {
      response.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
      return response.end(`${CLIENT_ARCHIVE_SHA256}\n`);
    }
    if (path === '/client-bundle.json') {
      return json(response, 200, CLIENT_BUNDLE_MANIFEST);
    }
    const text = (path === '/install.sh' ? INSTALL_SH_BODY : INSTALL_PS1_BODY).replaceAll('__ORIGIN__', url.origin);
    response.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
    return response.end(text);
  }

  return json(response, 404, { error: `没有这个接口：${path}` });
}

function accountPayload() {
  return {
    login: STATE.account.login,
    github_id: STATE.account.github_id,
    member_id: STATE.account.member_id,
    pending: STATE.account.pending,
    roles: STATE.account.roles,
    work: {
      solved: { total: 9, nodes: [{ task_id: 'L-task-001', node_id: 'child-7' }, { task_id: 'L-task-003', node_id: 'child-2' }] },
      active: { total: 2, nodes: [{ task_id: 'L-task-001', node_id: 'child-3' }] },
    },
    devices: STATE.account.devices,
  };
}

const server = createServer(async (request, response) => {
  const url = new URL(request.url, `http://${request.headers.host || `127.0.0.1:${request.socket.localPort}`}`);
  response.mockRequest = request;
  const body = request.method === 'POST' ? await readBody(request) : {};
  const started = Date.now();
  try {
    route(request, response, url, body);
  } catch (error) {
    json(response, 500, { error: error instanceof Error ? error.message : String(error) });
  } finally {
    const ms = Date.now() - started;
    console.log(`${request.method} ${url.pathname}${url.search} → ${response.statusCode} (${ms}ms)`);
  }
});

server.listen(PORT, HOST, () => {
  const { port } = server.address();
  process.send?.({ port });
  console.log(`ProofMesh mock API listening on http://${HOST}:${port}`);
  console.log('Tokens: dev-admin (admin+planner), dev-planner, dev-prover, dev-verifier');
  if (HOST !== '127.0.0.1' && HOST !== 'localhost') {
    console.log(`WARNING: bound to ${HOST} with published dev tokens; restrict via MOCK_HOST or a firewall.`);
  }
});
