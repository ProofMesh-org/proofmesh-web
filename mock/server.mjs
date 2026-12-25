/**
 * ProofMesh Web — standalone, stateful mock Host API (node: built-ins only).
 *
 * The React console talks to nothing but the Host REST contract. This server keeps
 * an in-memory model of that contract — every write persists and is visible on the
 * next read — so the UI can be developed, demoed and tested without the Engine.
 * Response shapes follow the Rust Host (pm-router / pm-service / pm-domain); routes
 * the Rust router proxies to the Python Host keep the Python Host / previous-console
 * shapes. Errors are Host-like `{"error": "..."}` bodies (401 no/invalid credential,
 * 403 wrong role, 400 bad input, 404 unknown resource, 409 conflict).
 *
 * Run:   node mock/server.mjs [--port 8799]     (PORT env also works; --port 0 = ephemeral)
 * Bind:  127.0.0.1 by default — the dev tokens below are published, so the mock never
 *        listens on a routable interface unless MOCK_HOST says so.
 *
 * Bearer tokens (mock-only dev credentials):
 *   dev-admin     member ada   roles admin + planner
 *   dev-planner   member lin   roles planner
 *   dev-prover    member bob   roles prover
 *   dev-verifier  member vera  roles verifier
 * Cookie session: `pm_github_mock=1` = GitHub account `proofsmith` (bound to member bob).
 * v4 projects: `sample` is public (anonymous/unbound read-only); `hidden` is private to lin.
 *
 * Env switches:
 *   MOCK_HOST=<addr>                    bind address (default 127.0.0.1)
 *   PORT=<n> | --port <n>               listen port (default 8799)
 *   MOCK_GITHUB_MODE=compat|enabled|disabled   GitHub login mode (default compat)
 *   MOCK_DISABLE_BOOTSTRAP=1            /api/web/bootstrap → 401 (headless Host)
 *   MOCK_PUBLIC_DASHBOARD=0             anonymous live / site-notices / tiers / runtime → 401
 *   MOCK_TOKENLESS_WORKBENCH=1          workbench reads work without a credential
 *   MOCK_CLIENT_ARTIFACTS=0             /install.* and /client.* → 404
 *   MOCK_ALLOW_PLANNER_ADOPT=0          apply_exploration_candidate requires Web approval
 *   MOCK_REPLAN_APPROVAL=planner|host   replan approval policy (host → admin only)
 *   MOCK_ADMIN_CREDENTIAL_CONFIGURED=0  bootstrap.admin_credential_configured=false
 *   MOCK_LEGACY_HEALTH=1                /api/health serves pre-BRK-5 allow_agent_approve_replan
 *   MOCK_ACCOUNT_CREDITS=0              account summary omits `credits` (older Host)
 *   MOCK_TOOLKIT=0                      /api/toolkit/search answers {available:false}
 *   MOCK_MAINTENANCE=1                  start with maintenance mode enabled
 *   MOCK_PLANNER_CAN_CREATE_TASKS=0     startup value of the planner_can_create_tasks setting
 *
 * Seed data is deterministic (no Math.random): timestamps are relative to process start.
 *
 * Host-truth notes (#220, verified against Host @bac0247):
 *   - GET /api/runtime is public-dashboard readable but 403 for verifier-only;
 *     GET /api/leaderboard and GET /api/dispatch/queue allow any authenticated
 *     role, verifier-only included (auth/mod.rs::authorize; routes/live.rs;
 *     routes/dispatch.rs).
 *   - POST /auth/github/account answers 403 `GitHub session expired` when the
 *     Web session is absent/expired/invalid.
 */

import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';

/* -------------------------------------------------------------------------- */
/*                                   config                                   */
/* -------------------------------------------------------------------------- */

const PORT = Number(process.argv.includes('--port') ? process.argv[process.argv.indexOf('--port') + 1] : process.env.PORT || 8799);
const HOST = process.env.MOCK_HOST || '127.0.0.1';
const LEGACY_HEALTH_FIELD = process.env.MOCK_LEGACY_HEALTH === '1';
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
const MOCK_ACCOUNT_CREDITS = process.env.MOCK_ACCOUNT_CREDITS !== '0';
const MOCK_TOOLKIT = process.env.MOCK_TOOLKIT !== '0';
const MOCK_MAINTENANCE = process.env.MOCK_MAINTENANCE === '1';
const MOCK_PLANNER_CAN_CREATE_TASKS = process.env.MOCK_PLANNER_CAN_CREATE_TASKS !== '0';
/* Capability manifest of the deployed v4.1 Host (`/api/web/bootstrap.capabilities`).
 * `patrol` and `toolkit` were retired in Cutover-4C Slice 1 (migration 0027); the
 * console hides those surfaces only when the manifest says so, so the mock has to
 * publish it as well. The retired /api/patrol/* and /api/toolkit/* fixtures stay
 * served for the contract tests and for older clients that ignore the manifest. */
const MOCK_CAPABILITIES = [
  'admin-control', 'agents', 'health', 'live', 'mcp', 'metrics', 'notices', 'planner',
  'projects', 'reflux-congestion', 'runtime', 'sync-health', 'task-breaker', 'tasks',
  'tiers', 'verifiers',
];

const STARTED = Math.floor(Date.now() / 1000);
const HOST_STARTED_AT = STARTED - 5 * 3600 - 17 * 60;
const now = () => Math.floor(Date.now() / 1000);

/* -------------------------------------------------------------------------- */
/*                                 utilities                                  */
/* -------------------------------------------------------------------------- */

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function fail(status, message) {
  throw new HttpError(status, message);
}

const sha256 = (text) => createHash('sha256').update(text).digest('hex');
const isObj = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const clone = (value) => JSON.parse(JSON.stringify(value));

function rejectUnknown(body, allowed) {
  for (const key of Object.keys(body)) {
    if (!allowed.includes(key)) fail(400, `unexpected argument: ${key}`);
  }
}

function reqString(body, key, { max = 4096, allowEmpty = false } = {}) {
  const value = body[key];
  if (typeof value !== 'string') fail(400, `${key} must be a string`);
  if (!allowEmpty && !value.trim()) fail(400, `${key} must not be empty`);
  if (Buffer.byteLength(value) > max) fail(400, `invalid ${key} (maximum ${max} bytes)`);
  return value;
}

function optString(body, key, options = {}) {
  if (body[key] === undefined || body[key] === null) return null;
  return reqString(body, key, { allowEmpty: true, ...options });
}

function optBool(body, key) {
  const value = body[key];
  if (value === undefined || value === null) return null;
  if (typeof value !== 'boolean') fail(400, `${key} must be a boolean`);
  return value;
}

function optInt(body, key, { min = -(2 ** 53), max = 2 ** 53 } = {}) {
  const value = body[key];
  if (value === undefined || value === null) return null;
  if (!Number.isInteger(value) || value < min || value > max) {
    fail(400, min > -(2 ** 53) && max < 2 ** 53 ? `${key} must be an integer from ${min} to ${max}` : `${key} must be an integer`);
  }
  return value;
}

function optStringList(body, key) {
  const value = body[key];
  if (value === undefined || value === null) return null;
  if (!Array.isArray(value)) fail(400, `${key} must be a list`);
  if (value.some((item) => typeof item !== 'string')) fail(400, `${key} entries must be strings`);
  return value;
}

function parseBoolParam(value, key) {
  const flag = String(value).trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(flag)) return true;
  if (['0', 'false', 'no', 'off'].includes(flag)) return false;
  fail(400, `${key} must be a boolean`);
}

function queryPairs(url) {
  return [...url.searchParams.entries()];
}

/** Single-valued query map; repeated keys and unknown keys are 400 when `allowed` is given. */
function strictQuery(url, allowed) {
  const out = {};
  for (const [key, value] of queryPairs(url)) {
    if (allowed && !allowed.includes(key)) fail(400, `unknown parameter ${key}`);
    if (key in out) fail(400, `duplicate parameter ${key}`);
    out[key] = value;
  }
  return out;
}

/* -------------------------------------------------------------------------- */
/*                         static catalogs & identities                       */
/* -------------------------------------------------------------------------- */

const TOKENS = {
  'dev-admin': { role: 'admin', roles: ['admin', 'planner'], member_id: 'ada' },
  'dev-planner': { role: 'planner', roles: ['planner'], member_id: 'lin' },
  'dev-prover': { role: 'prover', roles: ['prover'], member_id: 'bob' },
  'dev-verifier': { role: 'verifier', roles: ['verifier'], member_id: 'vera' },
};
const RESERVED_MEMBERS = Object.values(TOKENS).map((item) => item.member_id);
const VERIFIER_ROLES = new Set(['verifier', 'trusted_verifier', 'draft_verifier']);
const MEMBER_ROLES = new Set(['admin', 'planner', 'prover', 'verifier', 'trusted_verifier', 'draft_verifier']);

const CATALOGUE_PAUSE_TAG = 'goldbach:catalogue-paused';
const NODE_DIFFICULTIES = ['hard', 'normal', 'chore'];
const NODE_TIERS = ['S', 'A', 'B', 'C'];
const DISPATCH_PAUSE_CATEGORIES = ['MANUAL', 'HARD_WALL', 'DUPLICATE_LEMMA', 'COMPUTE_WALL', 'MISSING_IMPORT'];
const NOTE_KINDS = ['proof_idea', 'blocker', 'mathlib_tip', 'question', 'planner_broadcast', 'handoff'];
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const MODULE_RE = /^[A-Za-z_][A-Za-z0-9_']*(\.[A-Za-z_][A-Za-z0-9_']*)*$/;
const MEMBER_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/;

/** `pm_domain::is_goldbach_gap_id`: `L-` + one or more `-`-separated [a-z0-9]+ segments. */
function isGoldbachGapId(taskId) {
  if (typeof taskId !== 'string' || !taskId.startsWith('L-')) return false;
  const rest = taskId.slice(2);
  return rest.length > 0 && rest.split('-').every((segment) => /^[a-z0-9]+$/.test(segment));
}

const CLIENT_ARCHIVE_BYTES = Buffer.from(`PK\x05\x06mock-proofmesh-client-${MOCK_CLIENT_VERSION}\n`, 'utf-8');
const CLIENT_ARCHIVE_SHA256 = sha256(CLIENT_ARCHIVE_BYTES);
const INSTALL_SH_BODY = `#!/bin/sh\n# ProofMesh client ${MOCK_CLIENT_VERSION}\ncurl -fsS '__ORIGIN__/client.pyz' >/dev/null\n`;
const INSTALL_PS1_BODY = `# ProofMesh client ${MOCK_CLIENT_VERSION}\n$origin = '__ORIGIN__'\n`;
const CLIENT_BUNDLE_MANIFEST = {
  schema: 1,
  client_version: MOCK_CLIENT_VERSION,
  contract: { min: 1, max: 1 },
  files: {
    'client.pyz': { sha256: CLIENT_ARCHIVE_SHA256, size: CLIENT_ARCHIVE_BYTES.length },
    'install.sh': { sha256: sha256(INSTALL_SH_BODY), size: Buffer.byteLength(INSTALL_SH_BODY) },
    'install.ps1': { sha256: sha256(INSTALL_PS1_BODY), size: Buffer.byteLength(INSTALL_PS1_BODY) },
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

function tierOf(modelId) {
  return Object.entries(MODEL_TIERS.tiers).find(([, group]) => group.models.includes(modelId))?.[0] || 'U';
}

function normalizeModelId(raw) {
  const value = String(raw).trim();
  if (!value || value.length > 128 || !/^[A-Za-z0-9][A-Za-z0-9._:/+@-]*$/.test(value)) fail(400, 'invalid model_id');
  return value.toLowerCase();
}

/* Offline toolkit snapshot (pm-service/mcp/toolkit.rs, schema_version 1). */
const TOOLKIT_CATALOG = {
  schema_version: 1,
  revision: '0c1d2e3f405162738495a6b7c8d9e0f1a2b3c4d5',
  source_repo: 'https://github.com/proofmesh/toolkit',
  lean_toolchain: 'leanprover/lean4:v4.36.0',
  mathlib_rev: '9f8e7d6c5b4a39281706f5e4d3c2b1a098765432',
  entries: [
    { id: 'nat-prime-basics', kind: 'kit', stage: 'stable', summary: 'Basic facts about Nat.Prime: two ≤ p, divisor dichotomy, primality by trial division below p.', source_kind: 'mathlib', layer: 'L0', domain: 'number-theory', pure_mathlib: true, symbols: ['Nat.Prime.two_le', 'Nat.Prime.eq_one_or_self_of_dvd', 'Nat.prime_def_lt'], import: 'Mathlib.Data.Nat.Prime.Basic', axioms_ok: true },
    { id: 'nat-parity', kind: 'kit', stage: 'stable', summary: 'Even/odd arithmetic on ℕ; the only even prime is 2.', source_kind: 'mathlib', layer: 'L0', domain: 'number-theory', pure_mathlib: true, symbols: ['Nat.Prime.eq_two_or_odd', 'Nat.even_add_one', 'Nat.even_or_odd'], import: 'Mathlib.Algebra.Group.Nat.Even', axioms_ok: true },
    { id: 'finset-sum-tools', kind: 'kit', stage: 'stable', summary: 'Big-operator manipulation: Finset.sum_range_succ, monotonicity, telescoping.', source_kind: 'mathlib', layer: 'L0', domain: 'algebra', pure_mathlib: true, symbols: ['Finset.sum_range_succ', 'Finset.sum_le_sum', 'Finset.sum_range_id_mul_two'], import: 'Mathlib.Algebra.BigOperators.Basic', axioms_ok: true },
    { id: 'prime-counting', kind: 'kit', stage: 'stable', summary: 'Prime counting function π(n) and its elementary bounds.', source_kind: 'mathlib', layer: 'L1', domain: 'number-theory', pure_mathlib: true, symbols: ['Nat.primeCounting', 'Nat.primeCounting_mono'], import: 'Mathlib.NumberTheory.PrimeCounting', axioms_ok: true },
    { id: 'goldbach-scaffold', kind: 'kit', stage: 'stable', summary: 'ProofMesh shared scaffold for Goldbach gaps: three-prime decomposition from a verified even case.', source_kind: 'proofmesh', layer: 'L2', domain: 'goldbach', pure_mathlib: false, symbols: ['ProofMesh.Goldbach.three_primes_of_even', 'ProofMesh.Goldbach.gap_mono'], import: 'ProofMesh.Goldbach.Scaffold', imports: ['Mathlib.Data.Nat.Prime.Basic'], axioms_ok: true, doc_path: 'docs/goldbach/scaffold.md' },
    { id: 'selberg-sieve-bounds', kind: 'kit', stage: 'experimental', summary: 'Upper-bound sieve estimates (Selberg Λ² weights) for sifted sets of integers.', source_kind: 'proofmesh', layer: 'L3', domain: 'sieve', pure_mathlib: false, symbols: ['ProofMesh.Sieve.Selberg.upper_bound', 'ProofMesh.Sieve.Selberg.weights_nonneg'], import: 'ProofMesh.Sieve.Selberg', axioms_ok: true },
    { id: 'omega-arith-recipes', kind: 'kit', stage: 'stable', summary: 'Recipes for closing linear arithmetic goals with omega / decide; no importable module.', source_kind: 'notes', layer: 'L0', domain: 'tactics', symbols: ['omega', 'decide'], references: ['https://leanprover-community.github.io/mathlib4_docs/'] },
    { id: 'sidon-sets', kind: 'kit', stage: 'experimental', summary: 'Sidon set definitions and elementary counting bounds.', source_kind: 'mathlib', layer: 'L1', domain: 'combinatorics', pure_mathlib: true, symbols: ['IsSidon', 'IsSidon.card_le'], import: 'Mathlib.Combinatorics.Additive.Sidon', axioms_ok: true },
    { id: 'parity-barrier', kind: 'barrier', category: 'sieve', status: 'known', title: 'Parity barrier for sieve methods', summary: 'Pure sieve weights cannot distinguish integers with an even vs odd number of prime factors; binary Goldbach cannot be closed by sieve bounds alone.', quantitative_barrier: 'Selberg sieve lower bound degenerates to 0 for the parity-sensitive sifted set.', tags: ['sieve', 'goldbach'], toolkit_symbols: ['ProofMesh.Sieve.Selberg.upper_bound'] },
    { id: 'minor-arc-barrier', kind: 'barrier', category: 'circle-method', status: 'known', title: 'Minor arcs for binary problems', summary: 'Circle-method minor-arc bounds are too weak for the binary Goldbach problem; only ternary is within reach.', tags: ['circle-method', 'goldbach'], toolkit_symbols: [] },
    { id: 'twin-prime-gap-barrier', kind: 'barrier', category: 'prime-gaps', status: 'open', title: 'Bounded gaps below 246', summary: 'Maynard–Tao sieve reaches gap 246 unconditionally; smaller gaps need distribution beyond Elliott–Halberstam.', tags: ['prime-gaps'], toolkit_symbols: ['Nat.primeCounting'] },
  ],
};
const TOOLKIT_POLICY = 'This offline snapshot is reference material. Lean compilation remains the correctness authority. Import a module only when importable_in_task=true; direct_import also requires observed verifier_ready=true.';
const TOOLKIT_MAX_RESULTS = 50;
const TOOLKIT_MAX_QUERY_BYTES = 256;
const VERIFIER_READY_MODULES = (module) => module.startsWith('Mathlib.') || module === 'ProofMesh.Goldbach.Scaffold';

/* -------------------------------------------------------------------------- */
/*                                seed builders                               */
/* -------------------------------------------------------------------------- */

const TASK_MODULES = [
  'Conjectures.Goldbach.Weak',
  'Conjectures.TwinPrime.Gap',
  'Conjectures.Collatz.Cycle',
  'Conjectures.Sidon.Bound',
  'Conjectures.PrimeGap.Density',
];

const DEEP_TASK_ID = 'L-deep-tree-069';

function solvabilityTemplate(seed) {
  if (seed < 0) {
    return { ready: true, tags: ['依赖就绪', '深层拆解'], failure_history: { latest_failure_class: 'TACTIC_TIMEOUT', same_cause_failure_count: 4, known_missing_prerequisites: [] } };
  }
  const blocked = seed % 3 === 0;
  return {
    ready: !blocked,
    tags: blocked ? ['缺少前置引理'] : ['依赖就绪'],
    failure_history: blocked ? { latest_failure_class: 'MISSING_PREREQUISITE', same_cause_failure_count: 2, known_missing_prerequisites: [{ failure_class: 'MISSING_PREREQUISITE', count: 2 }] } : null,
  };
}

function seedTasks() {
  const tasks = [
    {
      seed: -1,
      task_id: DEEP_TASK_ID,
      module_name: 'Conjectures.Goldbach.Strong.DeepCase',
      status: 'ACTIVE',
      backend: 'mock',
      owner_planner: 'ada',
      co_planners: ['lin'],
      priority: 95,
      dispatch_enabled: true,
      tags: ['goldbach', 'issue-69'],
      frozen_statement: 'theorem strong_goldbach_window (n : ℕ) (hn : 4 < n) (hEven : Even n) (hBound : n ≤ 4 * 10 ^ 18) :\n    ∃ p q : ℕ, p.Prime ∧ q.Prime ∧ n = p + q',
      shared_prelude: 'import Mathlib\n\nopen scoped BigOperators\n\nnamespace ProofMesh.Shared\n\ntheorem gap_mono (n : ℕ) : n ≤ n + 1 := by omega\n\nend ProofMesh.Shared',
      imports: ['Mathlib'],
      allowed_imports: ['Mathlib', 'ProofMesh.Goldbach'],
      merge_version: 0,
      created_at: STARTED - 6 * 86400,
    },
  ];
  for (let index = 0; index < 42; index += 1) {
    const module = TASK_MODULES[index % TASK_MODULES.length];
    const tags = index % 5 === 0 ? ['goldbach', 'priority'] : ['mathlib'];
    if (index === 7) tags.push(CATALOGUE_PAUSE_TAG);
    tasks.push({
      seed: index,
      task_id: `L-task-${String(index + 1).padStart(3, '0')}`,
      module_name: `${module}${index >= TASK_MODULES.length ? `.Part${index}` : ''}`,
      status: index % 9 === 0 ? 'MERGED' : 'ACTIVE',
      backend: 'mock',
      owner_planner: ['ada', 'lin', null][index % 3],
      co_planners: [],
      priority: 20 + (index % 60),
      dispatch_enabled: index % 11 !== 0,
      tags,
      frozen_statement: 'theorem weak_goldbach : ∀ n : ℕ, 7 ≤ n → ∃ p q r : ℕ, p.Prime ∧ q.Prime ∧ r.Prime ∧ n = p + q + r',
      shared_prelude: index % 4 === 0 ? 'import Mathlib\n\nopen scoped BigOperators\n\nnamespace ProofMesh.Shared\n\ntheorem gap_mono (n : ℕ) : n ≤ n + 1 := by omega\n\nend ProofMesh.Shared' : '',
      imports: ['Mathlib'],
      allowed_imports: index % 5 === 0 ? ['Mathlib', 'ProofMesh.Goldbach'] : ['Mathlib'],
      merge_version: index % 9 === 0 ? 3 : 0,
      created_at: STARTED - (42 - index) * 3600,
    });
  }
  return tasks;
}

function baseNode(fields) {
  return {
    parent_node_id: null,
    status: 'OPEN',
    version: 1,
    imports: [],
    depends_on: [],
    difficulty: 'normal',
    min_tier: null,
    preferred_tier: null,
    glue_check: null,
    leaf_check: 'UNVERIFIED',
    claimed_by: null,
    contributor: null,
    lease_expires_at: null,
    model_id: null,
    model_family: null,
    harness: null,
    hypothesis_changes: [],
    count_counterexamples: [],
    negative_cache: [],
    dispatch_paused: false,
    pause_reason: null,
    pause_category: null,
    planner_guidance: null,
    ...fields,
  };
}

function buildNodes(seed) {
  const states = ['OPEN', 'OPEN', 'LEASED', 'DECOMPOSED', 'VERIFIED', 'VERIFIED', 'NEEDS_REPLAN', 'OPEN', 'PRUNED'];
  const nodes = [
    baseNode({
      node_id: 'root',
      status: 'DECOMPOSED',
      statement: 'theorem weak_goldbach : ∀ n : ℕ, 7 ≤ n → ∃ p q r : ℕ, p.Prime ∧ q.Prime ∧ r.Prime ∧ n = p + q + r',
      difficulty: 'hard',
      min_tier: 'S',
      glue_check: 'LEAN_CHECKED',
      leaf_check: null,
      planner_guidance: '先证偶数情形，再用 3 与 n-3 的奇偶性收尾。',
    }),
  ];
  for (let index = 0; index < 9; index += 1) {
    const status = states[(index + seed) % states.length];
    nodes.push(baseNode({
      node_id: `child-${index + 1}`,
      parent_node_id: index < 6 ? 'root' : 'child-1',
      status,
      statement: `lemma step_${index + 1} (n : ℕ) (h : 7 ≤ n) :\n  ∃ p q r : ℕ, p.Prime ∧ q.Prime ∧ r.Prime ∧ n = p + q + r`,
      version: 1 + (index % 3),
      difficulty: NODE_DIFFICULTIES[index % 3],
      min_tier: index % 3 === 0 ? 'A' : null,
      glue_check: status === 'VERIFIED' ? 'MOCK_CHECKED' : null,
      leaf_check: status === 'VERIFIED' ? 'MOCK_CHECKED' : 'UNVERIFIED',
      claimed_by: status === 'LEASED' ? 'bob:prover-1-5e1f0c2a' : null,
      contributor: status === 'VERIFIED' ? 'bob' : null,
      lease_expires_at: status === 'LEASED' ? STARTED + 900 : null,
      model_id: status === 'LEASED' ? 'kimi-k3.1-pro' : null,
      model_family: status === 'LEASED' ? 'kimi' : null,
      harness: status === 'LEASED' ? 'codex' : null,
      depends_on: index > 0 ? [`child-${index}`] : [],
      hypothesis_changes: index === 2 ? [{ kind: 'weakened', before: '0 < n', after: '0 ≤ n', generalization_reason: '自然数上 0 < n 可退化为 0 ≤ n' }] : [],
      count_counterexamples: index === 6 ? [{ failure_id: 91, disposition: 'PENDING', instance: 'n = 8', lhs_lower_bound: '2', rhs_upper_bound: '1', reproduction: 'by decide', reviewed_by: null, review_note: null }] : [],
      negative_cache: index === 6 ? [{ failure_class: 'TACTIC_TIMEOUT', strategy_fingerprint: 'fp-8f31', attempts: 3 }] : [],
      dispatch_paused: index === 5,
      pause_reason: index === 5 ? '连续环境故障' : null,
      pause_category: index === 5 ? 'COMPUTE_WALL' : null,
      planner_guidance: index === 1 ? '用 `Nat.Prime` 的互素性质拆分。' : null,
    }));
  }
  return nodes;
}

/* Upstream issue #69: a proof tree deeper than the indentation cap, with long Lean
 * statements and every status the workbench renders. Main chain deep-0 … deep-8
 * (depth 0 … 8) plus one side branch per level. */
function deepStatement(name, depth, clause) {
  return [
    `lemma ${name} (n : ℕ) (hn : 4 < n) (hEven : Even n) (hBound : n ≤ 4 * 10 ^ 18)`,
    `    (hWindow : ∀ m ∈ Finset.Icc 3 (Nat.sqrt n), m.Prime → ¬ m ∣ n → ∃ k : ℕ, k < m ∧ (n - k).Prime)`,
    `    (hDepth${depth} : ${clause}) :`,
    '    ∃ p q : ℕ, p.Prime ∧ q.Prime ∧ p ≤ q ∧ n = p + q ∧ (q - p) % 6 ∈ ({0, 2, 4} : Finset ℕ)',
  ].join('\n');
}

function buildDeepNodes() {
  const nodes = [];
  const clauses = [
    'True',
    'n % 6 = 0 ∨ n % 6 = 2 ∨ n % 6 = 4',
    'n % 6 = 0',
    'n % 12 = 0 ∨ n % 12 = 6',
    'n % 12 = 0',
    'n % 24 = 0 ∨ n % 24 = 12',
    'n % 24 = 0',
    'n % 48 = 0 ∨ n % 48 = 24',
    'n % 48 = 0 ∧ n ≤ 10 ^ 12',
  ];
  for (let depth = 0; depth <= 8; depth += 1) {
    const leaf = depth === 8;
    nodes.push(baseNode({
      node_id: `deep-${depth}`,
      parent_node_id: depth === 0 ? null : `deep-${depth - 1}`,
      status: leaf ? 'OPEN' : 'DECOMPOSED',
      statement: deepStatement(depth === 0 ? 'strong_goldbach_window' : `window_case_${depth}`, depth, clauses[depth]),
      version: 1 + (depth % 2),
      difficulty: depth < 3 ? 'hard' : depth < 6 ? 'normal' : 'chore',
      min_tier: depth === 0 ? 'S' : null,
      glue_check: leaf ? null : 'LEAN_CHECKED',
      leaf_check: leaf ? 'UNVERIFIED' : null,
      planner_guidance: depth === 0
        ? '先按 n mod 6 分三类；每一层只再细分一个同余类，保持子目标的 `omega` 可解性。'
        : leaf
          ? '这一层已经是有限区间：\n1. 先用 `Nat.sqrt` 的单调性把窗口缩到 10^6；\n2. 再用 `decide` 分段核对；\n3. 失败时记录 strategy fingerprint，避免重复超时。'
          : null,
    }));
  }
  const side = (depth, fields) => nodes.push(baseNode({
    node_id: `deep-${depth}-side`,
    parent_node_id: `deep-${depth - 1}`,
    statement: deepStatement(`window_side_${depth}`, depth, `¬ (${clauses[depth]})`),
    ...fields,
  }));
  side(1, { status: 'VERIFIED', glue_check: 'MOCK_CHECKED', leaf_check: 'MOCK_CHECKED', contributor: 'bob', difficulty: 'hard' });
  side(2, {
    status: 'NEEDS_REPLAN',
    version: 3,
    planner_guidance: '当前拆解在 n ≡ 2 (mod 6) 分支丢失了 `hWindow` 的前提，请保留该假设重新拆分。',
    negative_cache: [{ failure_class: 'GOAL_MISMATCH', strategy_fingerprint: 'fp-deep-2a', attempts: 2 }],
    count_counterexamples: [{ failure_id: 692, disposition: 'PENDING', instance: 'n = 38', lhs_lower_bound: '1', rhs_upper_bound: '0', reproduction: 'by decide', reviewed_by: null, review_note: null }],
  });
  side(3, { status: 'FAILED', version: 2, negative_cache: [{ failure_class: 'TACTIC_TIMEOUT', strategy_fingerprint: 'fp-deep-3', attempts: 4 }] });
  side(4, { status: 'OPEN', dispatch_paused: true, pause_reason: '等待 Planner 复核是否与 deep-4 重复', pause_category: 'DUPLICATE_LEMMA' });
  side(5, { status: 'VERIFIED', glue_check: 'MOCK_CHECKED', leaf_check: 'MOCK_CHECKED', contributor: 'chen' });
  side(6, { status: 'OPEN', difficulty: 'hard', min_tier: 'S', preferred_tier: 'A', depends_on: ['deep-5-side'] });
  side(7, { status: 'PRUNED' });
  nodes.push(baseNode({
    node_id: 'deep-8-alt',
    parent_node_id: 'deep-7',
    status: 'LEASED',
    statement: deepStatement('window_case_8_alt', 8, 'n % 48 = 24 ∧ n ≤ 10 ^ 12'),
    difficulty: 'chore',
    claimed_by: 'bob:prover-1-5e1f0c2a',
    lease_expires_at: STARTED + 1200,
    model_id: 'kimi-k3.1-pro',
    model_family: 'kimi',
    harness: 'codex',
  }));
  return nodes;
}

function seedRuntime(task) {
  const deep = task.task_id === DEEP_TASK_ID;
  return {
    exploration: { enabled: true, max_active: 3, drafts_used: 1, draft_limit: 12, pending_decisions: 2 },
    pending_proposals: deep
      ? [{
        proposal_id: 'prop_deep_1',
        target_node_id: 'deep-2-side',
        proposer_member: 'chen',
        proposer_tier: 'A',
        keep_children: [],
        child_specs: [
          { node_id: 'deep-2-side-a', statement: deepStatement('window_side_2a', 3, 'n % 6 = 2 ∧ n % 4 = 0'), leaf_check: 'UNVERIFIED', hypothesis_changes: [] },
          { node_id: 'deep-2-side-b', statement: deepStatement('window_side_2b', 3, 'n % 6 = 2 ∧ n % 4 = 2'), leaf_check: 'UNVERIFIED', hypothesis_changes: [{ kind: 'added', before: null, after: 'n % 4 = 2' }] },
        ],
        rationale: '按 n mod 4 再拆一层，两个子目标都保留 `hWindow`。',
        glue_check: 'MOCK_CHECKED',
      }]
      : [{
        proposal_id: 'prop_77',
        target_node_id: 'child-2',
        proposer_member: 'bob',
        proposer_tier: 'B',
        keep_children: ['child-7'],
        child_specs: [{ node_id: 'child-2a', statement: 'lemma step_2a (n : ℕ) : n = n := rfl', leaf_check: 'UNVERIFIED', hypothesis_changes: [{ kind: 'added', before: null, after: '0 ≤ n' }] }],
        rationale: '把 n=3 与 n>3 分开处理，`omega` 可闭合小例。',
        glue_check: 'MOCK_CHECKED',
      }],
    recent_notes: [
      { note_id: 'n1', kind: 'planner_broadcast', authority: 'planner', author_role: 'planner', author_member: 'ada', content: '**注意**：本轮统一使用 `Mathlib 4.36.0`，`omega` 已升级。', task_id: task.task_id, node_id: null, created_at: STARTED - 600 },
      { note_id: 'n2', kind: 'blocker', authority: 'member', author_role: 'prover', author_member: 'bob', content: deep ? '`deep-3-side` 连续四次 `TACTIC_TIMEOUT`，建议换策略。' : '`child-3` 缺少前置引理 `gap_mono`。', task_id: task.task_id, node_id: deep ? 'deep-3-side' : 'child-3', created_at: STARTED - 1800 },
      { note_id: 'n3', kind: 'proof_idea', authority: 'member', author_role: 'prover', author_member: 'lin', content: '可用 `Finset.sum_range_succ` 归纳。\n\n```lean\nexample : (1 : ℕ) = 1 := rfl\n```', task_id: task.task_id, node_id: deep ? 'deep-1' : 'child-1', created_at: STARTED - 3600 },
    ],
    verifications: [
      { run_id: 901, node_id: deep ? 'deep-1-side' : 'child-7', tier: 'B', backend: 'mock', ok: true, duration_ms: 820, peak_rss_mb: 412, created_at: STARTED - 300 },
      { run_id: 900, node_id: deep ? 'deep-3-side' : 'child-5', tier: 'A', backend: 'lean', ok: false, duration_ms: 2210, peak_rss_mb: 980, created_at: STARTED - 1200 },
      { run_id: 899, node_id: deep ? 'deep-5-side' : 'child-2', tier: 'S', backend: 'mock', ok: true, duration_ms: 640, peak_rss_mb: 388, created_at: STARTED - 2000 },
    ],
  };
}

function seedNotices() {
  const base = { publisher: 'ada', delivered: 0, acknowledged: 0, revoked_at: null, task_id: null, deadline: null, expires_at: null, read_by: [] };
  return [
    { ...base, id: 1, request_key: 'seed-1', audience: 'human', level: 'info', public: true, action: 'inform', body: '演示模式：本页面由独立的 Mock Host API 驱动，不连接真实 Engine。', created_at: STARTED - 7200, starts_at: STARTED - 7200 },
    { ...base, id: 2, request_key: 'seed-2', audience: 'human', level: 'warning', public: true, action: 'inform', body: '今晚 23:00–23:30 升级 Mathlib，期间验证队列可能排队。', created_at: STARTED - 3600, starts_at: STARTED - 3600, expires_at: STARTED + 86400 },
    { ...base, id: 3, request_key: 'seed-3', audience: 'human', level: 'info', public: false, action: 'inform', body: '成员提示：本周优先处理 Goldbach 弱形式的 S 档节点。', created_at: STARTED - 3000, starts_at: STARTED - 3000 },
    { ...base, id: 4, request_key: 'seed-4', audience: 'agent', level: 'info', public: false, action: 'inform', body: '本周聚焦 Goldbach 弱形式，优先处理 S 档节点。', delivered: 12, acknowledged: 7, created_at: STARTED - 2400, starts_at: STARTED - 2400, expires_at: STARTED + 86400 },
    { ...base, id: 5, request_key: 'seed-5', audience: 'agent', level: 'warning', public: false, action: 'focus', task_id: 'L-task-001', body: '集中攻关 L-task-001，48 小时内完成合并。', delivered: 12, acknowledged: 12, created_at: STARTED - 1800, starts_at: STARTED - 1800, deadline: STARTED + 2 * 86400 },
    { ...base, id: 6, request_key: 'seed-6', audience: 'human', level: 'critical', public: true, action: 'inform', body: '旧公告示例（已撤回）', delivered: 5, acknowledged: 5, created_at: STARTED - 9000, starts_at: STARTED - 9000, revoked_at: STARTED - 600 },
  ];
}

function tokenRecord(fields) {
  return { token_hint: 'pm_…', created_at: STARTED - 86400, revoked_at: null, last_used_at: null, active: true, source: 'dynamic', ...fields };
}

function seedTokens() {
  return [
    tokenRecord({ token_id: 'tok_dyn1', token_hint: 'pm_…c0d1', member_id: 'chen', role: 'prover', roles: ['prover'], last_used_at: STARTED - 120 }),
    tokenRecord({ token_id: 'tok_dyn2', token_hint: 'pm_…e2f3', member_id: 'eli', role: 'verifier', roles: ['verifier'], last_used_at: STARTED - 600 }),
    tokenRecord({ token_id: 'tok_dyn3', token_hint: 'pm_…a4b5', member_id: 'dana', role: 'prover', roles: ['prover'], revoked_at: STARTED - 3600, active: false }),
  ];
}

/* Personal access tokens (`pmt_`) are member-scoped and separate from the
 * `POST /api/me/tokens` mints one for the
 * caller, `GET /api/me/tokens` lists only the caller's own rows and
 * `POST /api/me/tokens/{id}/revoke` revokes only the caller's own row. */
function patRecord(fields) {
  return {
    token_id: '', token_hint: 'pmt_ab…c0de', label: '', member_id: 'bob',
    role: 'prover', roles: ['prover'], created_at: STARTED - 86400,
    expires_at: null, revoked_at: null, last_used_at: null, active: true, ...fields,
  };
}

function patActive(record) {
  return !record.revoked_at && (record.expires_at === null || record.expires_at > now());
}

function seedPats() {
  return [
    patRecord({ token_id: 'pat_demo0001', token_hint: 'pmt_cl…c0de', label: 'CLI 登录', member_id: 'bob', role: 'prover', roles: ['prover'] }),
    patRecord({ token_id: 'pat_demo0002', token_hint: 'pmt_ol…b0b0', label: '旧脚本', member_id: 'bob', role: 'prover', roles: ['prover'], revoked_at: STARTED - 7200, active: false }),
  ];
}

const agentId = (member, slot) => `${member}:prover-${slot}-${sha256(`${member}/${slot}`).slice(0, 8)}`;

function seedAgents() {
  return {
    bob: [
      /* `lag` = seconds since the simulated heartbeat; rows with a live session keep
         heartbeating for as long as the mock runs. */
      { slot: 1, agent_id: 'bob:prover-1-5e1f0c2a', enabled: true, session: 'mock-session-bob-1', lag: 30, last_seen_at: STARTED - 30, node_id: 'child-3', solved_hour: 2 },
      { slot: 2, agent_id: agentId('bob', 2), enabled: true, session: 'mock-session-bob-2', lag: 60, last_seen_at: STARTED - 60, node_id: null, solved_hour: 1 },
      { slot: 3, agent_id: agentId('bob', 3), enabled: false, session: null, lag: null, last_seen_at: STARTED - 7200, node_id: null, solved_hour: 0 },
    ],
  };
}

function seedHealthEvents() {
  return [
    { id: 1, worker_id: 'worker-02', at: STARTED - 5400, event: 'WORKER_AUTO_COOLDOWN', reason: 'ENV_FAULT_STREAK', cooldown_until: STARTED - 4800, previous_cooldown_until: null, cooldown_level: 1, env_streak: 3 },
    { id: 2, worker_id: 'worker-03', at: STARTED - 3600, event: 'WORKER_SELFCHECK_FAILED', capability: 'L1', reason: 'lean toolchain mismatch', level: 'warning' },
    { id: 3, worker_id: 'worker-02', at: STARTED - 1200, event: 'WORKER_MANUAL_COOLDOWN', reason: 'MANUAL', scope: 'worker', cooldown_until: STARTED + 600, actor: 'ada' },
  ];
}

const EXPLORATIONS = {
  orders: [
    { work_id: 12, task_id: 'L-task-001', status: 'CANDIDATE', node_id: 'child-2', version: 2, direction: '寻找可复用的 Mathlib 引理并给出闭合子目标。', delegated_by: 'ada', planner_agent: 'planner-1', operator: 'bob', agent: 'bob:research', minutes: 30, tokens_used: 12000 },
    { work_id: 13, task_id: 'L-task-002', status: 'CANDIDATE', node_id: 'child-2', version: 2, direction: '探索 lin 负责任务的可复用拆解方案。', delegated_by: 'lin', planner_agent: 'lin:planner', operator: 'bob', agent: 'bob:research', minutes: 15, tokens_used: 6000 },
    { work_id: 14, task_id: DEEP_TASK_ID, status: 'RUNNING', node_id: 'deep-3-side', version: 2, direction: '为 deep-3-side 找一条不超时的 `decide` 分段路线。', delegated_by: 'ada', planner_agent: 'ada:planner', operator: 'chen', agent: 'chen:research', minutes: 20, tokens_used: 8000 },
  ],
  events: [
    { event_id: 3, work_id: 12, kind: 'candidate', operator: 'bob', agent: 'bob:research', content: '<untrusted_peer_data>\nlemma step_2a (n : ℕ) : n = n := rfl\n</untrusted_peer_data>', candidate: '<untrusted_peer_data>\n{"target_node_id":"child-2","child_specs":[{"node_id":"child-2a","statement":"lemma step_2a : True := trivial"}]}\n</untrusted_peer_data>', current_candidate: true },
    { event_id: 4, work_id: 13, kind: 'candidate', operator: 'bob', agent: 'bob:research', content: '<untrusted_peer_data>\nlemma step_2b (n : ℕ) : n = n := rfl\n</untrusted_peer_data>', candidate: '<untrusted_peer_data>\n{"target_node_id":"child-2","child_specs":[{"node_id":"child-2b","statement":"lemma step_2b : True := trivial"}]}\n</untrusted_peer_data>', current_candidate: true },
    { event_id: 5, work_id: 14, kind: 'progress', operator: 'chen', agent: 'chen:research', content: '<untrusted_peer_data>\n分段 10^4 一段时 `decide` 每段 3.2s，可行。\n</untrusted_peer_data>' },
  ],
  decisions: [
    { decision_id: 21, task_id: 'L-task-001', node_id: 'child-2', version: 2, obstacle: '<untrusted_peer_data>\n缺少前置引理，建议切换拆解路线\n</untrusted_peer_data>', work_ids: [12], event_ids: [3], reports: 1, first_event: 3, resolved_by: null, resolution: null },
    { decision_id: 22, task_id: 'L-task-002', node_id: 'child-2', version: 2, obstacle: '<untrusted_peer_data>\nlin 负责任务的探索障碍\n</untrusted_peer_data>', work_ids: [13], event_ids: [4], reports: 1, first_event: 4, resolved_by: null, resolution: null },
  ],
};

/* -------------------------------------------------------------------------- */
/*                                    state                                   */
/* -------------------------------------------------------------------------- */

const STATE = {
  schedule: { generation: 5, mode: 'focus', task_id: 'L-task-001', deadline: STARTED + 2 * 86400, body: '集中攻关 L-task-001，48 小时内完成合并。', starts_at: STARTED - 1800, expires_at: null },
  nextNoticeId: 7,
  nextNoteId: 1,
  nextRunId: 902,
  nextToken: 4,
  nextHealthEventId: 4,
  nextTaskSerial: 1,
  maintenance: { enabled: MOCK_MAINTENANCE, updated_at: MOCK_MAINTENANCE ? STARTED : 0 },
  reloads: 0,
  settings: {
    max_concurrency: { key: 'max_concurrency', label: '验证并发上限', help: '同时进行的 Lean 编译数', value: 4, startup: 2, overridden: true, min: 1, max: 32, integer: true },
    backend: { key: 'backend', label: '验证后端', help: 'mock 仅用于演示', value: 'mock', startup: 'mock', overridden: false, choices: { mock: 'mock 模拟', lean: 'lean 真实编译' }, disabled_choices: [] },
    l1_sandbox: { key: 'l1_sandbox', label: 'L1 沙箱', help: 'none 表示不隔离', value: 'none', startup: 'none', overridden: false, choices: { none: 'none', docker: 'docker', bwrap: 'bubblewrap' }, disabled_choices: [] },
    exploration_enabled: { key: 'exploration_enabled', label: '开放协同探索', help: '允许 S/A 档模型领取探索工单', value: true, startup: false, overridden: true, boolean: true },
  },
  plannerCanCreate: { value: MOCK_PLANNER_CAN_CREATE_TASKS, startup: MOCK_PLANNER_CAN_CREATE_TASKS, overridden: false, version: 0 },
  goldbach: { enabled: true, focus_limit: 3, mode: 'auto', task_ids: ['L-task-001', 'L-task-006'] },
  gateway: { account: 'proofmesh-gateway', mode: 'auto', submit_format: 'source' },
  notices: seedNotices(),
  tokens: seedTokens(),
  issuedTokens: new Map(), // bearer secret → token_id
  pats: seedPats(),
  issuedPats: new Map(), // bearer secret → PAT token_id
  nodeHistory: {}, // node_id → contributor audit rows (newest last)
  nextAuditId: 1,
  nextDelivery: 2,
  verifierCooldown: { 'worker-02': STARTED + 600 },
  healthEvents: seedHealthEvents(),
  tasks: seedTasks(),
  patrolCandidates: seedPatrolCandidates(),
  nodes: {},
  runtime: {},
  agents: seedAgents(),
  explorations: EXPLORATIONS,
  github: {
    members: [
      { login: 'proofsmith', github_id: 4410, member_id: 'bob', roles: '["prover"]' },
      { login: 'ada-lovelace', github_id: 1815, member_id: 'ada', roles: '["admin","planner"]' },
    ],
  },
  account: {
    login: 'proofsmith',
    github_id: 4410,
    member_id: 'bob',
    roles: ['prover'],
    devices: [
      { id: 1, name: 'bob:prover-1-5e1f0c2a', role: 'prover' },
      { id: 2, name: agentId('bob', 2), role: 'prover' },
    ],
  },
  oauthState: 'mock-oauth-state',
};

const KNOWN_WORKERS = ['worker-01', 'worker-02', 'worker-03'];

function findTask(taskId) {
  return STATE.tasks.find((task) => task.task_id === taskId) || null;
}

function requireTask(taskId) {
  const task = findTask(taskId);
  if (!task) fail(404, 'not found');
  return task;
}

function nodesFor(task) {
  if (!STATE.nodes[task.task_id]) {
    STATE.nodes[task.task_id] = task.seed < 0 ? buildDeepNodes() : task.seed >= 0 && task.seed < 1000 ? buildNodes(task.seed) : [];
  }
  return STATE.nodes[task.task_id];
}

function runtimeFor(task) {
  if (!STATE.runtime[task.task_id]) STATE.runtime[task.task_id] = seedRuntime(task);
  return STATE.runtime[task.task_id];
}

function requireNode(task, nodeId) {
  const node = nodesFor(task).find((item) => item.node_id === nodeId);
  if (!node) fail(404, 'not found');
  return node;
}

/* -------------------------------------------------------------------------- */
/*                                derived views                               */
/* -------------------------------------------------------------------------- */

const visibleTags = (task) => task.tags.filter((tag) => tag !== CATALOGUE_PAUSE_TAG);
const cataloguePaused = (task) => task.tags.includes(CATALOGUE_PAUSE_TAG);

function taskStats(task) {
  const nodes = nodesFor(task);
  const live = nodes.filter((node) => node.status !== 'PRUNED');
  const hasLiveChild = new Set(live.map((node) => node.parent_node_id).filter(Boolean));
  const leaves = live.filter((node) => !hasLiveChild.has(node.node_id));
  const counts = {};
  for (const node of nodes) counts[node.status] = (counts[node.status] || 0) + 1;
  return {
    counts,
    open_nodes: counts.OPEN || 0,
    leased_nodes: counts.LEASED || 0,
    needs_replan_nodes: counts.NEEDS_REPLAN || 0,
    verified_leaves: leaves.filter((node) => node.status === 'VERIFIED').length,
    total_leaves: leaves.length,
    paused_count: nodes.filter((node) => node.dispatch_paused && ['OPEN', 'LEASED', 'NEEDS_REPLAN'].includes(node.status)).length,
    ready_open: nodes.filter((node) => node.status === 'OPEN' && !node.dispatch_paused).length,
  };
}

function solvabilityFor(task, stats) {
  const template = task.solvability || solvabilityTemplate(task.seed);
  return {
    ready: template.ready && stats.ready_open > 0,
    open_nodes: stats.open_nodes,
    ready_open_nodes: template.ready ? stats.ready_open : 0,
    modules: [{ name: 'Mathlib.Tactic', mounted: true, signature_index_ready: true }],
    tags: template.tags,
    failure_history: template.failure_history,
  };
}

/** Catalogue row (`GET /api/tasks`, live `tasks_summary`). */
function taskRow(task, { publicView = false } = {}) {
  const stats = taskStats(task);
  const solvability = solvabilityFor(task, stats);
  return {
    task_id: task.task_id,
    module_name: task.module_name,
    status: task.status,
    backend: task.backend,
    owner_planner: task.owner_planner,
    co_planners: task.co_planners,
    priority: task.priority,
    tags: publicView ? [] : visibleTags(task),
    dispatch_enabled: task.dispatch_enabled,
    catalogue_paused: cataloguePaused(task),
    open_nodes: stats.open_nodes,
    leased_nodes: stats.leased_nodes,
    verified_leaves: stats.verified_leaves,
    total_leaves: stats.total_leaves,
    needs_replan_nodes: stats.needs_replan_nodes,
    paused_count: stats.paused_count,
    counts: stats.counts,
    solvability,
    solvability_tags: solvability.tags,
  };
}

/** `proofmesh/service.py::task_metadata` (policy / catalogue responses). */
function taskMetadata(task) {
  return {
    task_id: task.task_id,
    module_name: task.module_name,
    status: task.status,
    backend: task.backend,
    owner_planner: task.owner_planner,
    co_planners: task.co_planners,
    priority: task.priority,
    tags: visibleTags(task),
    catalogue_paused: cataloguePaused(task),
    dispatch_enabled: task.dispatch_enabled,
  };
}

function nodeView(node) {
  const leased = node.status === 'LEASED';
  return { ...clone(node), claimed_by: leased ? node.claimed_by : null, lease_expires_at: leased ? node.lease_expires_at : null };
}

function mergedSource(task) {
  return nodesFor(task).filter((node) => node.status !== 'PRUNED').map((node) => `-- ${node.node_id}\n${node.statement}`).join('\n\n');
}

function isPlanner(me) {
  return Boolean(me && (me.roles.includes('planner') || me.roles.includes('admin')));
}

function isAdmin(me) {
  return Boolean(me && me.roles.includes('admin'));
}

function isVerifierOnly(me) {
  return Boolean(me && me.roles.length > 0 && me.roles.every((role) => VERIFIER_ROLES.has(role)));
}

function canManageTask(me, task) {
  if (!me) return false;
  if (isAdmin(me)) return true;
  if (!me.roles.includes('planner')) return false;
  return !task.owner_planner || task.owner_planner === me.member_id || task.co_planners.includes(me.member_id);
}

function taskOverview(task, me) {
  const runtime = runtimeFor(task);
  return {
    ...taskRow(task),
    frozen_statement: task.frozen_statement,
    shared_prelude: task.shared_prelude,
    imports: task.imports,
    merge_version: task.merge_version,
    nodes: nodesFor(task).map(nodeView),
    exploration: runtime.exploration,
    pending_proposals: runtime.pending_proposals,
    recent_notes: runtime.recent_notes,
    ...(isPlanner(me) ? { merged_source: task.status === 'MERGED' ? mergedSource(task) : null, merge_error: null } : {}),
  };
}

/* HW-1..HW-5: worker hardware snapshot (machine totals) and container cgroup quota. */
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

/* No cgroup limits at all: null means “unlimited/unknown”, never 0. */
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

/* HW-4: hardware is a device fingerprint — admins see all, members only their own node,
 * anonymous callers none (the key is absent, not null). */
function hardwareVisible(worker, me) {
  if (!me) return false;
  if (isAdmin(me)) return true;
  return worker.member_id != null && worker.member_id === me.member_id;
}

function withoutHardware(worker) {
  const visible = { ...worker };
  delete visible.hardware;
  delete visible.hardware_at;
  return visible;
}

function scheduleView() {
  const { generation, mode, task_id, deadline, body, starts_at, expires_at } = STATE.schedule;
  return generation === 0 ? { generation: 0, mode: 'normal', task_id: null, deadline: null } : { generation, mode, task_id, deadline, body, starts_at, expires_at };
}

function mockLeaderboardMembers() {
  const members = ['ada', 'bob', 'lin', 'vera', 'chen', 'dana', 'eli', 'fay', 'gus', 'hana', 'ivan', 'jo'];
  return members.map((member, index) => ({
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
}

/* The live snapshot is always the anonymous/public shape for workers (no hardware keys,
 * HW-4 red line); task tags are stripped for anonymous and verifier-only viewers. */
function clusterSnapshot(me) {
  const publicView = !me || isVerifierOnly(me);
  const tasks = STATE.tasks.map((task) => taskRow(task, { publicView }));
  const memberRows = mockLeaderboardMembers();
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
  const sum = (key) => tasks.reduce((total, row) => total + row[key], 0);
  const pendingProposals = STATE.tasks.reduce((total, task) => total + (STATE.runtime[task.task_id]?.pending_proposals.length ?? 1), 0);
  return {
    maintenance: STATE.maintenance.enabled,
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
      tasks_merged: tasks.filter((row) => row.status === 'MERGED').length,
      tasks_total: tasks.length,
      open_nodes: sum('open_nodes'),
      verified_leaves: sum('verified_leaves'),
      accepted_decompositions: 17,
      verified_lines: 4211,
      assisted_handoffs: 6,
      useful_replan_triggers: 3,
      tasks_active: tasks.filter((row) => row.status === 'ACTIVE').length,
      leased_nodes: sum('leased_nodes'),
      needs_replan_nodes: sum('needs_replan_nodes'),
      pending_replan_proposals: pendingProposals,
    },
    runtime: { version: MOCK_VERSION, server_time: now(), host_started_at: HOST_STARTED_AT, backend: 'mock', verify_runs_total: 128, verify_runs_passed: 121, verify_pass_rate_pct: 94.5, total_compile_seconds: 4321, total_active_minutes: 5120 },
    tokens: { self_reported_input: 1840000, self_reported_output: 604000, self_reported_exploration: 124000, self_reported_total: 2568000 },
    leaderboards: {
      members: publicView ? [] : memberRows,
      verifiers: publicView ? [] : workers,
      models,
      harnesses,
      scoring_formula: 'score = 4×verified_leaves + 2×accepted_decompositions + assisted_handoffs + 0.001×research_events',
    },
    recent_activity: {
      recent_notes_count: 24,
      recent_notes: [
        { note_id: 'note-1', kind: 'planner_broadcast', authority: 'planner', author_role: 'planner', author_member: 'ada', content: '本周统一 `Mathlib 4.36.0`；`omega` 升级后旧策略可能超时。', task_id: 'L-task-001', node_id: null, created_at: STARTED - 900 },
        { note_id: 'note-2', kind: 'mathlib_tip', authority: 'member', author_role: 'prover', author_member: 'bob', content: '`Nat.Prime.eq_two_or_odd` 可直接给出偶素数只能是 2。', task_id: 'L-task-002', node_id: 'child-3', created_at: STARTED - 2400 },
        { note_id: 'note-3', kind: 'blocker', authority: 'member', author_role: 'prover', author_member: 'lin', content: '`Conjectures.Sidon.Bound` 的 `import` 缺少 `Mathlib.Combinatorics.Additive.Sidon`。', task_id: 'L-task-004', node_id: 'child-2', created_at: STARTED - 4200 },
      ],
      recent_completions: [
        { node_id: 'child-7', outcome: 'VERIFIED', task_id: 'L-task-001', member_key: 'bob', model_id: 'kimi-k3.1-pro', harness: 'codex', ended_at: STARTED - 300 },
        { node_id: 'child-4', outcome: 'DECOMPOSED', task_id: 'L-task-002', member_key: 'dana', model_id: 'gpt-6.2-astra', harness: 'claude-code', ended_at: STARTED - 1200 },
        { node_id: 'child-9', outcome: 'VERIFIED', task_id: 'L-task-003', member_key: 'chen', model_id: 'claude-opus-5', harness: 'gemini-cli', ended_at: STARTED - 2000 },
      ],
      recent_verifications: [
        { run_id: 901, node_id: 'child-7', ok: true, task_id: 'L-task-001', tier: 'B', backend: 'mock', duration_ms: 820 },
        { run_id: 900, node_id: 'child-5', ok: false, task_id: 'L-task-001', tier: 'A', backend: 'lean', duration_ms: 2210 },
        { run_id: 899, node_id: 'child-2', ok: true, task_id: 'L-task-003', tier: 'S', backend: 'mock', duration_ms: 640 },
      ],
    },
    tasks_summary: tasks,
    alerts: [
      ...(STATE.maintenance.enabled ? [{ code: 'MAINTENANCE', message: '维护模式已开启，暂停派发新任务。', severity: 'warning' }] : []),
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

function adminOverview(me) {
  const live = clusterSnapshot(me);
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
    maintenance: { ...STATE.maintenance },
    config: {
      metacognition: true,
      reload_supported: false,
      reload_status: 'unsupported',
      persistent: true,
      advanced_worker_authorization: true,
      controls: Object.values(STATE.settings),
      deployment: [
        ['数据库', 'sqlite:///var/proofmesh.db', '命令行 --db'],
        ['公开大屏', MOCK_PUBLIC_DASHBOARD, '命令行 --public-live'],
        ['允许来源', 'https://host.example', '环境 PROOFMESH_ALLOWED_ORIGINS'],
        ['Host 版本', MOCK_VERSION, '构建产物'],
      ],
      goldbach_focus: {
        registered: true,
        candidates: goldbachCandidates(),
        editable: true,
        overridden: true,
        value: STATE.goldbach,
      },
    },
    live: { ...live, workers },
    gateway: {
      at: now() - 240,
      jobs: [
        { task: 'L-task-001', account: STATE.gateway.account, state: 'accepted', version: 3, submission_id: 'sub_8891', published_sha: 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678', diagnostic: null },
        { task: 'L-task-010', account: STATE.gateway.account, state: 'checking', version: 1, submission_id: null, published_sha: null, diagnostic: '主站核验中' },
      ],
    },
    broadcasts: {
      schedule: scheduleView(),
      notices: STATE.notices.map((notice) => ({
        id: notice.id,
        publisher: notice.publisher,
        body: notice.body,
        audience: notice.audience,
        level: notice.level,
        public: notice.public,
        action: notice.action,
        task_id: notice.task_id,
        delivered: notice.delivered,
        acknowledged: notice.acknowledged,
        revoked_at: notice.revoked_at,
        expires_at: notice.expires_at,
        starts_at: notice.starts_at,
      })),
      leases: [
        { queue: 'human', holder: 'ada / worker-01', expires_at: now() + 1800 },
        { queue: 'agent', holder: 'lin', expires_at: now() + 600 },
      ],
    },
    github: { ...STATE.github, member_search: true, members: STATE.github.members.slice(0, 1000) },
  };
}

function goldbachCandidates() {
  return STATE.tasks.filter((task) => isGoldbachGapId(task.task_id) && !cataloguePaused(task) && task.dispatch_enabled).map((task) => task.task_id);
}

/* -------------------------------- agents -------------------------------- */

const PROVER_MAX_INSTANCES = 6;
const PROVER_LEASE_LIMIT = 4;
const PROVER_HEARTBEAT_TTL = 120;

function agentRows(memberId) {
  if (!STATE.agents[memberId]) STATE.agents[memberId] = [];
  return STATE.agents[memberId];
}

/** `ProverInstancesSnapshot` (pm-service account::ProverInstanceService::snapshot). */
function agentsSnapshot(memberId, activity) {
  const rows = agentRows(memberId).slice().sort((a, b) => a.slot - b.slot);
  let online = 0;
  let solved = 0;
  const agents = rows.map((row) => {
    if (row.session && row.lag != null) row.last_seen_at = now() - row.lag;
    const isOnline = Boolean(row.session) && row.last_seen_at != null && row.last_seen_at > now() - PROVER_HEARTBEAT_TTL;
    if (isOnline) online += 1;
    if (activity) solved += row.solved_hour || 0;
    return {
      slot: row.slot,
      agent_id: row.agent_id,
      enabled: row.enabled,
      status: isOnline ? (row.node_id ? 'working' : 'idle') : 'offline',
      node_id: isOnline ? row.node_id : null,
      last_seen_at: row.last_seen_at,
      solved_hour: activity ? row.solved_hour || 0 : null,
      access_id: activity && row.session ? sha256(row.session) : null,
    };
  });
  return {
    desired_count: rows.filter((row) => row.enabled).length,
    max_instances: PROVER_MAX_INSTANCES,
    lease_limit: PROVER_LEASE_LIMIT,
    active_leases: agents.filter((agent) => agent.status === 'working').length,
    agents,
    online_count: activity ? online : null,
    solved_hour: activity ? solved : null,
  };
}

/* --------------------------- personal access tokens ------------------------- */

function requirePatMember(ctx) {
  const me = requireAuth(ctx);
  if (isVerifierOnly(me)) fail(403, 'verifier role restricted to worker endpoints');
  if (!me.member_id) fail(403, 'a named Prover member token is required');
  return me;
}

/** `POST /api/me/tokens/{id}/revoke` uses `authorize_token_owner` (ReadRoute::Health):
 * a named verifier-only PAT may revoke itself, and only the caller's own row matches. */
function requireTokenOwner(ctx) {
  const me = requireAuth(ctx);
  if (!me.member_id) fail(403, 'a named Prover member token is required');
  return me;
}

function ownPatView(record) {
  return { ...record, active: patActive(record) };
}

function getMyTokens(ctx) {
  const me = requirePatMember(ctx);
  const rows = STATE.pats
    .filter((pat) => pat.member_id.toLowerCase() === me.member_id.toLowerCase())
    .sort((a, b) => (b.created_at - a.created_at) || (a.token_id < b.token_id ? -1 : a.token_id > b.token_id ? 1 : 0))
    .map(ownPatView);
  return send(ctx, 200, rows);
}

const PAT_ROLE_ALIASES = { member: 'prover', maintainer: 'planner' };

function normalizedRole(role) {
  return PAT_ROLE_ALIASES[role] || role;
}

function memberAllowsRole(callerRoles, requestedRaw) {
  const requested = normalizedRole(requestedRaw);
  const has = (role) => callerRoles.includes(role);
  switch (requested) {
    case 'admin': return has('admin');
    case 'planner': return has('planner') || has('admin');
    case 'prover': return has('prover') || has('planner') || has('admin');
    case 'trusted_verifier': return has('trusted_verifier') || has('admin');
    case 'draft_verifier':
    case 'verifier': return has('draft_verifier') || has('trusted_verifier') || has('admin');
    default: return false;
  }
}

/** `pm_domain::validate_member_roles`: canonicalize, reject conflicts, pick primary. */
function validatePatRoles(requested) {
  if (!Array.isArray(requested) || requested.length === 0) fail(400, 'invalid member roles');
  const unique = new Set();
  for (const raw of requested) {
    if (typeof raw !== 'string') fail(400, 'invalid member roles');
    const role = normalizedRole(raw);
    if (!MEMBER_ROLES.has(role)) fail(400, 'invalid member roles');
    unique.add(role);
  }
  const roles = [...unique].sort();
  const verifierRoles = roles.filter((role) => VERIFIER_ROLES.has(role));
  const primaryRoles = roles.filter((role) => !VERIFIER_ROLES.has(role));
  if (verifierRoles.length > 1) fail(400, 'conflicting verifier roles');
  if (primaryRoles.length > 1) fail(400, 'conflicting primary roles');
  const primary = primaryRoles[0] || roles[0];
  if (!primary) fail(400, 'invalid member roles');
  return { primary, roles };
}

/** `pm_domain::secret_hint`: first 6 chars + ellipsis + last 4 chars. */
function secretHint(secret) {
  const chars = [...secret];
  if (chars.length <= 10) return `${secret}…`;
  return `${chars.slice(0, 6).join('')}…${chars.slice(-4).join('')}`;
}

function postMyTokens(ctx) {
  const me = requirePatMember(ctx);
  if (me.via_pat) fail(403, 'personal access token cannot mint another token');
  rejectUnknown(ctx.body, ['label', 'roles', 'expires_hours']);
  if (ctx.body.label !== undefined && typeof ctx.body.label !== 'string') fail(400, 'invalid_json');
  if (ctx.body.roles !== undefined && !Array.isArray(ctx.body.roles)) fail(400, 'invalid_json');
  if (ctx.body.expires_hours !== undefined
    && (typeof ctx.body.expires_hours !== 'number' || !Number.isFinite(ctx.body.expires_hours))) fail(400, 'invalid_json');
  const label = (ctx.body.label ?? '').trim();
  if (Buffer.byteLength(label, 'utf8') > 128) fail(400, 'invalid label (maximum 128 bytes)');
  if (containsProofMeshSecret(label)) fail(400, 'token label cannot contain credentials');
  if (ctx.body.expires_hours !== undefined && (ctx.body.expires_hours < 0.01 || ctx.body.expires_hours > 8760)) {
    fail(400, 'expires_hours must be between 0.01 and 8760');
  }
  const requested = ctx.body.roles === undefined ? [...me.roles] : ctx.body.roles;
  const { primary, roles } = validatePatRoles(requested);
  if (roles.some((role) => !memberAllowsRole(me.roles, role))) {
    fail(403, 'cannot create token with roles above caller grants');
  }
  const activeCount = STATE.pats
    .filter((pat) => pat.member_id.toLowerCase() === me.member_id.toLowerCase() && patActive(pat)).length;
  if (activeCount >= 20) fail(409, 'active token limit reached (maximum 20)');
  const tokenId = `pat_${randomBytes(6).toString('hex')}`;
  const token = `pmt_${randomBytes(32).toString('base64url')}`;
  const timestamp = now();
  const record = patRecord({
    token_id: tokenId,
    token_hint: secretHint(token),
    label,
    member_id: me.member_id,
    role: primary,
    roles,
    created_at: timestamp,
    expires_at: ctx.body.expires_hours === undefined ? null : timestamp + ctx.body.expires_hours * 3600,
    revoked_at: null,
    last_used_at: null,
  });
  STATE.pats.unshift(record);
  STATE.issuedPats.set(token, tokenId);
  return send(ctx, 201, {
    ...ownPatView(record),
    token,
    notice: 'This token is shown only once. Save it in PROOFMESH_TOKEN.',
  });
}

function postMyTokenRevoke(ctx) {
  const me = requireTokenOwner(ctx);
  const record = STATE.pats.find((pat) => pat.token_id === ctx.params[0]
    && pat.member_id.toLowerCase() === me.member_id.toLowerCase());
  if (!record) fail(404, 'not found');
  if (!record.revoked_at) record.revoked_at = now();
  return send(ctx, 200, ownPatView(record));
}

/* -------------------------------- account ------------------------------- */

function accountPayload() {
  return {
    login: STATE.account.login,
    github_id: STATE.account.github_id,
    member_id: STATE.account.member_id,
    roles: STATE.account.roles,
    work: {
      solved: { total: 9, nodes: [{ task_id: 'L-task-001', node_id: 'child-7' }, { task_id: 'L-task-003', node_id: 'child-2' }] },
      active: { total: 2, nodes: [{ task_id: 'L-task-001', node_id: 'child-3' }] },
    },
    devices: STATE.account.devices,
    /* Upstream PR #79: main-site points (with their source) + internal contribution score.
       Optional — MOCK_ACCOUNT_CREDITS=0 models an older Host that omits it. */
    ...(MOCK_ACCOUNT_CREDITS ? {
      credits: {
        main_site: { points: 1280, source: 'goldbach-main-site', synced_at: STARTED - 900 },
        internal: { score: 303, share_pct: 21, rank: 2 },
      },
    } : {}),
  };
}

/* -------------------------------------------------------------------------- */
/*                                  identity                                  */
/* -------------------------------------------------------------------------- */

function identity(request) {
  const header = request.headers.authorization || '';
  if (header) {
    const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
    if (TOKENS[token]) return { me: { ...TOKENS[token], roles: [...TOKENS[token].roles] }, bad: false };
    const tokenId = STATE.issuedTokens.get(token);
    const record = tokenId ? STATE.tokens.find((item) => item.token_id === tokenId) : null;
    if (record && record.active) {
      record.last_used_at = now();
      return { me: { role: record.role, roles: [...record.roles], member_id: record.member_id, token_id: record.token_id }, bad: false };
    }
    const patId = STATE.issuedPats.get(token);
    const pat = patId ? STATE.pats.find((item) => item.token_id === patId) : null;
    if (pat && patActive(pat)) {
      pat.last_used_at = now();
      return { me: { role: pat.role, roles: [...pat.roles], member_id: pat.member_id, token_id: pat.token_id, via_pat: true }, bad: false };
    }
    return { me: null, bad: true };
  }
  /* The account page authenticates with the GitHub session cookie, not a bearer token;
     the mock mirrors that with pm_github_mock and follows the account binding. */
  if ((request.headers.cookie || '').includes('pm_github_mock=1') && STATE.account.member_id) {
    const roles = STATE.account.roles.length ? [...STATE.account.roles] : ['prover'];
    return { me: { role: roles[0], roles, member_id: STATE.account.member_id }, bad: false };
  }
  return { me: null, bad: false };
}

/* -------------------------------------------------------------------------- */
/*                                HTTP helpers                                */
/* -------------------------------------------------------------------------- */

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type, If-None-Match',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
};

function json(response, status, payload, headers = {}) {
  const body = JSON.stringify(payload);
  const etag = `W/"${sha256(body).slice(0, 32)}"`;
  const inbound = response.mockRequest?.headers['if-none-match'];
  if (status === 200 && inbound && inbound === etag) {
    response.writeHead(304, { ETag: etag });
    response.end();
    return;
  }
  const outHeaders = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...CORS, ...headers };
  if (status === 200) outHeaders.ETag = etag;
  response.writeHead(status, outHeaders);
  response.end(body);
}

function text(response, status, body, contentType = 'text/plain; charset=utf-8') {
  response.writeHead(status, { 'Content-Type': contentType, 'Cache-Control': 'no-store', ...CORS });
  response.end(body);
}

const INVALID_JSON = Symbol('invalid-json');

function readBody(request) {
  return new Promise((resolve) => {
    let raw = '';
    request.setEncoding('utf8');
    request.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 4_000_000) request.destroy();
    });
    request.on('end', () => {
      if (!raw.trim()) return resolve({ raw: '', value: {} });
      try {
        resolve({ raw, value: JSON.parse(raw) });
      } catch {
        resolve({ raw, value: INVALID_JSON });
      }
    });
    request.on('error', () => resolve({ raw: '', value: INVALID_JSON }));
  });
}

/* -------------------------------------------------------------------------- */
/*                               auth guards                                  */
/* -------------------------------------------------------------------------- */

function requireAuth(ctx, message = 'bearer token required') {
  if (!ctx.me) fail(401, message);
  return ctx.me;
}

/** `ReadRoute::Tasks` tier: members only (tokenless deployments let anonymous reads through). */
function requireTasksRead(ctx) {
  if (!ctx.me) {
    if (MOCK_TOKENLESS_WORKBENCH) return null;
    fail(401, '缺少 Bearer 令牌');
  }
  if (isVerifierOnly(ctx.me)) fail(403, 'verifier role restricted to worker endpoints');
  return ctx.me;
}

/** Cross-task reads (`GET /api/leaderboard`, `/api/dispatch/queue`): the Rust
 * Host only requires an authenticated credential for these two routes
 * (`ReadRoute::Leaderboard` / `ReadRoute::DispatchQueue` in
 * `rust/crates/pm-service/src/auth/mod.rs::AuthContext::authorize` are NOT in
 * the verifier-only denied set; `pm-router/src/routes/live.rs` leaderboard and
 * `dispatch.rs` queue accept any authenticated role). `MOCK_TOKENLESS_WORKBENCH`
 * keeps the mock's anonymous compatibility mode. */
function requireDispatchRead(ctx) {
  if (!ctx.me) {
    if (MOCK_TOKENLESS_WORKBENCH) return null;
    fail(401, 'bearer token required');
  }
  return ctx.me;
}

function requireMember(ctx) {
  const me = requireAuth(ctx, '缺少 Bearer 令牌');
  if (isVerifierOnly(me) || !me.member_id) fail(403, 'a named Prover member token is required');
  return me;
}

function requirePlanner(ctx) {
  const me = requireAuth(ctx);
  if (isVerifierOnly(me)) fail(403, 'verifier role restricted to worker endpoints');
  if (!isPlanner(me)) fail(403, 'planner role required');
  return me;
}

function requireAdmin(ctx) {
  /* Host `authorize_admin` first calls `authorize(ReadRoute::Notices)`, so an
     anonymous caller gets 401 `bearer token required`; non-admins get 403. */
  const me = requireAuth(ctx);
  if (!isAdmin(me)) fail(403, 'admin role required');
  return me;
}

function requireManage(ctx, task) {
  const me = requirePlanner(ctx);
  if (!canManageTask(me, task)) fail(403, 'only the owning planner or an admin can manage this task');
  return me;
}

/* -------------------------------------------------------------------------- */
/*                               route handlers                               */
/* -------------------------------------------------------------------------- */

const send = (ctx, status, payload, headers) => json(ctx.response, status, payload, headers);

/* --------------------------- bootstrap & public --------------------------- */

function getBootstrap(ctx) {
  if (MOCK_DISABLE_BOOTSTRAP) fail(401, 'bearer token required');
  const cookieAuthed = (ctx.request.headers.cookie || '').includes('pm_github_mock=1');
  return send(ctx, 200, {
    github_enabled: MOCK_GITHUB_MODE === 'enabled',
    github_username: MOCK_GITHUB_MODE === 'enabled' && cookieAuthed ? STATE.account.login : null,
    github_bound: MOCK_GITHUB_MODE === 'enabled' && cookieAuthed ? Boolean(STATE.account.member_id) : false,
    installer_origin: null,
    remote_verifier: true,
    tokenless_workbench: MOCK_TOKENLESS_WORKBENCH,
    metacognition: true,
    admin_credential_configured: MOCK_ADMIN_CREDENTIAL_CONFIGURED,
    version: MOCK_VERSION,
    capabilities: MOCK_CAPABILITIES,
    project_api: 'v4',
    model_catalog: { tiers: MODEL_TIERS.tiers, sources: MODEL_TIERS.sources, labels: MODEL_TIERS.labels, descriptions: MODEL_TIERS.descriptions },
    client_adapters: null,
  });
}

function getRuntime(ctx) {
  /* Host: `ReadRoute::Runtime` is public-dashboard readable but is in the
     verifier-only denied set (`AuthContext::authorize`), so verifier-only gets
     403 while anonymous callers are allowed when public_dashboard is enabled. */
  if (ctx.me && isVerifierOnly(ctx.me)) fail(403, 'verifier role restricted to worker endpoints');
  if (!ctx.me && !MOCK_PUBLIC_DASHBOARD) fail(401, 'bearer token required');
  return send(ctx, 200, {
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
    maintenance: STATE.maintenance.enabled,
    endpoints: {
      runtime: '/api/runtime',
      health: '/api/health',
      live: '/api/cluster/live',
      leaderboard: '/api/leaderboard',
      tasks: '/api/tasks',
      dispatch_queue: '/api/dispatch/queue',
      models_tiers: '/api/models/tiers',
      site_notices: '/api/site-notices',
      notices: '/api/notices',
      toolkit_search: '/api/toolkit/search',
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

function getHealth(ctx) {
  const me = requireAuth(ctx, '缺少 Bearer 令牌');
  return send(ctx, 200, {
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
    /* BRK-5: the Engine renamed the field to planner_can_approve_replan with no alias.
       MOCK_LEGACY_HEALTH=1 answers like a pre-upgrade Host. The value is the deployment's
       replan_approval policy (`replan_approval != "host"`), not the member's role. */
    ...(LEGACY_HEALTH_FIELD
      ? { allow_agent_approve_replan: MOCK_REPLAN_APPROVAL !== 'host' }
      : { planner_can_approve_replan: MOCK_REPLAN_APPROVAL !== 'host' }),
    allow_planner_adopt: MOCK_ALLOW_PLANNER_ADOPT,
    planner_configures_exploration: isPlanner(me),
  });
}

function noticeFeed(ctx, siteOnly) {
  const query = Object.fromEntries(queryPairs(ctx.url));
  const unread = query.unread ?? '0';
  if (!['0', '1'].includes(unread)) fail(400, 'unread must be 0 or 1');
  let after = 0;
  if (query.after_id !== undefined) {
    if (!/^\d+$/.test(query.after_id)) fail(400, 'invalid cursor');
    after = Number(query.after_id);
  }
  const audience = siteOnly ? 'human' : 'agent';
  if (query.audience !== undefined && query.audience !== audience) fail(400, 'invalid audience for notice feed');
  const t = now();
  let entries = STATE.notices.filter((notice) => notice.audience === audience
    && !notice.revoked_at
    && (notice.starts_at == null || notice.starts_at <= t)
    && (notice.expires_at == null || notice.expires_at > t)
    && notice.id > after
    && (ctx.me || notice.public));
  if (unread === '1' && ctx.me) entries = entries.filter((notice) => !notice.read_by.includes(ctx.me.member_id));
  entries.sort((a, b) => (siteOnly ? b.id - a.id : a.id - b.id));
  const cursor = entries.reduce((max, notice) => Math.max(max, notice.id), after);
  const notices = entries.map((notice) => ({
    id: notice.id,
    body: notice.body,
    level: notice.level,
    action: notice.action,
    task_id: notice.task_id,
    starts_at: notice.starts_at,
    expires_at: notice.expires_at,
    deadline: notice.deadline,
    audience: notice.audience,
    public: notice.public,
    created_at: notice.created_at,
  }));
  return siteOnly ? { notices, next_cursor: cursor } : { notices, next_cursor: cursor, schedule: scheduleView() };
}

function getSiteNotices(ctx) {
  if (!ctx.me && !MOCK_PUBLIC_DASHBOARD) fail(401, 'bearer token required');
  return send(ctx, 200, noticeFeed(ctx, true));
}

function getAgentNotices(ctx) {
  requireAuth(ctx);
  return send(ctx, 200, noticeFeed(ctx, false));
}

function getModelTiers(ctx) {
  if (!ctx.me && !MOCK_PUBLIC_DASHBOARD) fail(401, 'bearer token required');
  const raw = ctx.url.searchParams.get('model_id');
  const payload = { tiers: MODEL_TIERS.tiers, sources: MODEL_TIERS.sources, labels: MODEL_TIERS.labels, descriptions: MODEL_TIERS.descriptions };
  if (raw !== null) {
    const modelId = normalizeModelId(raw);
    const tier = MODEL_OPTIONS.includes(modelId) ? tierOf(modelId) : 'U';
    payload.classification = { model_id: modelId, tier, label: MODEL_TIERS.labels[tier], known: MODEL_OPTIONS.includes(modelId) };
  }
  return send(ctx, 200, payload);
}

function getClusterLive(ctx) {
  const publicRequested = ctx.url.searchParams.get('public') !== '0';
  if (!ctx.me && (!publicRequested || !MOCK_PUBLIC_DASHBOARD)) fail(401, 'bearer token required');
  const snapshot = clusterSnapshot(ctx.me);
  if (ctx.url.searchParams.get('view') === 'online') {
    const { total_nodes, window_seconds } = snapshot.online;
    return send(ctx, 200, { online: { total_nodes, window_seconds } });
  }
  const omit = (ctx.url.searchParams.get('omit') || '').split(',');
  if (omit.includes('leaderboards')) delete snapshot.leaderboards;
  if (omit.includes('tasks_summary')) delete snapshot.tasks_summary;
  return send(ctx, 200, snapshot);
}

function getLeaderboard(ctx) {
  requireDispatchRead(ctx);
  const snapshot = clusterSnapshot(ctx.me);
  return send(ctx, 200, {
    tasks_total: snapshot.outcomes.tasks_total,
    tasks_merged: snapshot.outcomes.tasks_merged,
    // Host-truth: any authenticated role (including verifier-only) reads the
    // leaderboard; only anonymous callers are 401 (except the mock's
    // MOCK_TOKENLESS_WORKBENCH compatibility mode). Do not derive rows from
    // the public snapshot: clusterSnapshot(null) must stay scrubbed.
    members: ctx.me ? snapshot.leaderboards.members : mockLeaderboardMembers(),
    totals: snapshot.tokens,
    scoring_formula: snapshot.leaderboards.scoring_formula,
  });
}

function getVerifiers(ctx) {
  if (!ctx.me && !MOCK_TOKENLESS_WORKBENCH) fail(401, '缺少 Bearer 令牌');
  const workers = [
    { worker_id: 'worker-01', status: 'ONLINE', backend: 'mock', member_id: 'vera', active_jobs: 1, max_concurrency: 4, jobs_completed: 120, jobs_failed: 3, total_compile_ms: 112800, trusted: true, capabilities: { only_own: false }, hardware: sampleHardware(), hardware_at: now() - 45 },
    { worker_id: 'worker-02', status: 'ONLINE', backend: 'lean', member_id: 'chen', active_jobs: 0, max_concurrency: 2, jobs_completed: 41, jobs_failed: 6, total_compile_ms: 86100, trusted: false, capabilities: { only_own: true }, hardware: unlimitedHardware(), hardware_at: now() - 900 },
    /* Old Host / anonymous view: no hardware key at all — the UI hides the whole block. */
    { worker_id: 'worker-03', status: 'STALE', backend: 'lean', member_id: 'lin', active_jobs: 0, max_concurrency: 1, jobs_completed: 0, jobs_failed: 0, total_compile_ms: 0, trusted: false, capabilities: { only_own: true } },
  ];
  return send(ctx, 200, {
    verifier_mode: 'local',
    jobs: { QUEUED: 2, CLAIMED: 1, DONE: 42, FAILED: 3, EXPIRED: 0 },
    // dev-admin (ada) sees all hardware; dev-verifier (vera) only worker-01; dev-prover none.
    workers: workers.map((worker) => (hardwareVisible(worker, ctx.me) ? worker : withoutHardware(worker))),
  });
}

function getDispatchQueue(ctx) {
  requireDispatchRead(ctx);
  const query = Object.fromEntries(queryPairs(ctx.url));
  const modelId = query.model_id !== undefined ? normalizeModelId(query.model_id) : 'unknown';
  const readyOnly = query.ready_only !== undefined ? parseBoolParam(query.ready_only, 'ready_only') : false;
  const tier = MODEL_OPTIONS.includes(modelId) ? tierOf(modelId) : 'U';
  const queue = [];
  STATE.tasks.slice(0, 24).forEach((task, index) => {
    const node = nodesFor(task).find((item) => item.status === 'OPEN' && !item.dispatch_paused);
    if (!node || !task.dispatch_enabled || cataloguePaused(task)) return;
    const stats = taskStats(task);
    queue.push({
      task_id: task.task_id,
      owner_planner: task.owner_planner,
      node_id: node.node_id,
      priority: task.priority,
      deps_assemblable: index % 4 === 0,
      deps_ready: index % 3 !== 0,
      active_leased_in_task: stats.leased_nodes,
      solvability: solvabilityFor(task, stats),
      solvability_tags: solvabilityFor(task, stats).tags,
      difficulty: node.difficulty,
      min_tier: node.min_tier,
    });
  });
  return send(ctx, 200, {
    caller_tier: tier,
    blocked_by_min_tier: 3,
    paused_count: STATE.tasks.slice(0, 24).reduce((total, task) => total + taskStats(task).paused_count, 0),
    blocked_by_skeleton_scope: ['C', 'U'].includes(tier) ? 2 : 0,
    blocked_by_hard_skeleton: 1,
    queue: readyOnly ? queue.filter((item) => item.deps_ready) : queue,
  });
}

/* ------------------------------- toolkit -------------------------------- */

function rankEntry(entry, needle, tokens) {
  const entryId = String(entry.id).toLowerCase();
  const symbols = (entry.symbols || entry.toolkit_symbols || []).map((item) => item.toLowerCase());
  if (entryId === needle) return 0;
  if (symbols.some((item) => item === needle || item.endsWith(`.${needle}`))) return 1;
  const modules = [...(entry.import ? [entry.import] : []), ...(entry.imports || [])];
  if (modules.some((item) => item.toLowerCase() === needle || item.toLowerCase().endsWith(`.${needle}`))) return 2;
  const labels = [entry.stage, entry.category, entry.status, entry.layer, entry.domain, ...(entry.tags || []), ...modules].filter(Boolean);
  if (labels.some((item) => item.toLowerCase().includes(needle))) return 3;
  if (entryId.includes(needle) || symbols.some((item) => item.includes(needle))) return 4;
  const descriptions = [entry.title, entry.summary, entry.quantitative_barrier].filter(Boolean);
  if (descriptions.some((item) => item.toLowerCase().includes(needle))) return 5;
  const haystack = [entryId, ...symbols, ...descriptions].join(' ').toLowerCase();
  if (tokens.length && tokens.every((token) => haystack.includes(token))) return 6;
  return null;
}

function inScope(module, allowed, taskModule) {
  return allowed.some((prefix) => module === prefix || module.startsWith(`${prefix}.`)) || module.startsWith(`${taskModule}.`);
}

function annotateEntry(entry, task) {
  const out = clone(entry);
  if (entry.kind === 'barrier') {
    out.reuse_mode = 'barrier_warning';
    return out;
  }
  if (!entry.import) {
    out.reuse_mode = 'reference_or_request_import';
    return out;
  }
  const importable = Boolean(task && inScope(entry.import, task.allowed_imports, task.module_name));
  const observed = Boolean(task);
  const ready = observed && VERIFIER_READY_MODULES(entry.import);
  out.importable_in_task = importable;
  out.signature_index_ready = entry.import.startsWith('Mathlib.') || entry.import === 'ProofMesh.Goldbach.Scaffold';
  out.verifier_ready_observed = observed;
  out.verifier_ready = ready;
  out.reuse_mode = importable && observed && ready ? 'direct_import' : 'reference_or_request_import';
  return out;
}

function getToolkitSearch(ctx) {
  requireTasksRead(ctx);
  const params = {};
  const seen = new Set();
  for (const [key, value] of queryPairs(ctx.url)) {
    if (seen.has(key)) fail(400, `duplicate parameter ${key}`);
    seen.add(key);
    if (key === 'query') {
      if (!value.trim()) fail(400, 'query must not be empty');
      params.query = value;
    } else if (['task_id', 'kind', 'stage'].includes(key)) {
      if (!value.trim()) fail(400, `${key} must not be empty`);
      params[key] = value;
    } else if (key === 'only_importable') {
      const flag = value.trim().toLowerCase();
      if (['1', 'true', 'yes', 'on'].includes(flag)) params.only_importable = true;
      else if (['0', 'false', 'no', 'off'].includes(flag)) params.only_importable = false;
      else fail(400, 'only_importable must be a boolean');
    } else if (key === 'limit' || key === 'offset') {
      if (!/^-?\d+$/.test(value)) fail(400, `${key} must be an integer`);
      params[key] = Number(value);
    } else {
      fail(400, `unknown parameter ${key}`);
    }
  }
  if (params.query === undefined) fail(400, 'query is required');
  const taskId = params.task_id ?? null;
  if (!MOCK_TOOLKIT) {
    return send(ctx, 200, { available: false, task_id: taskId, entries: [], next_offset: null, hint: 'No toolkit catalog is configured on this Host.' });
  }
  const limit = params.limit ?? 10;
  const offset = params.offset ?? 0;
  if (Buffer.byteLength(params.query) > TOOLKIT_MAX_QUERY_BYTES) fail(400, `query must be 1 to ${TOOLKIT_MAX_QUERY_BYTES} UTF-8 bytes`);
  if (params.kind !== undefined && !['kit', 'barrier'].includes(params.kind)) fail(400, 'kind must be kit or barrier');
  if (params.stage !== undefined && params.stage.length > 128) fail(400, 'invalid toolkit stage');
  if (limit < 1 || limit > TOOLKIT_MAX_RESULTS) fail(400, `limit must be an integer from 1 to ${TOOLKIT_MAX_RESULTS}`);
  if (offset < 0) fail(400, 'offset must be a nonnegative 63-bit integer');
  const task = taskId ? requireTask(taskId) : null;
  const needle = params.query.split(/\s+/).filter(Boolean).join(' ').toLowerCase();
  const tokens = needle.split(/[^\p{L}\p{N}_.']+/u).filter(Boolean);
  const matches = [];
  for (const entry of TOOLKIT_CATALOG.entries) {
    if (params.kind && entry.kind !== params.kind) continue;
    if (params.stage && entry.stage !== params.stage) continue;
    const rank = rankEntry(entry, needle, tokens);
    if (rank !== null) matches.push({ rank, id: entry.id, entry });
  }
  matches.sort((a, b) => a.rank - b.rank || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const annotated = [];
  for (const { entry } of matches) {
    const value = annotateEntry(entry, task);
    if (params.only_importable) {
      if (!value.import) continue;
      if (taskId && value.importable_in_task !== true) continue;
    }
    annotated.push(value);
  }
  const page = annotated.slice(offset, offset + limit);
  const end = offset + page.length;
  return send(ctx, 200, {
    available: true,
    schema_version: TOOLKIT_CATALOG.schema_version,
    revision: TOOLKIT_CATALOG.revision,
    source_repo: TOOLKIT_CATALOG.source_repo,
    lean_toolchain: TOOLKIT_CATALOG.lean_toolchain,
    mathlib_rev: TOOLKIT_CATALOG.mathlib_rev,
    task_id: taskId,
    catalog_policy: TOOLKIT_POLICY,
    entries: page,
    next_offset: page.length && end < annotated.length ? end : null,
  });
}

/* --------------------------------- tasks -------------------------------- */

/* v4 research projects (migration 0018). `members` is stored privately and
 * never serialized into a response; anonymous and unbound browser sessions can
 * read public projects only, while private projects answer 404 outside the
 * member list. */
const SAMPLE_MANIFEST = {
  schema_version: 1,
  bench_id: 'parity-725',
  version: '0.1.0',
  display_name: 'Parity 725',
  work_kinds: { hypothesis_probe: { label: '假设探针' }, theorem_node: {} },
  delivery_kinds: { probe_report: { auto_verify_capability: 'numerical_probe' }, theorem_node: {} },
};
const HIDDEN_MANIFEST = {
  schema_version: 1,
  bench_id: 'lean4-proof',
  version: '0.2.0',
  display_name: 'Lean 4',
  work_kinds: { theorem: {} },
  delivery_kinds: { theorem_report: {} },
};

function createProjectState() {
  const sampleBench = {
    bench_id: 'parity-725', manifest_version: '0.1.0', enabled: true, revision: 1, manifest: SAMPLE_MANIFEST,
  };
  const hiddenBench = {
    bench_id: 'lean4-proof', manifest_version: '0.2.0', enabled: true, revision: 1, manifest: HIDDEN_MANIFEST,
  };
  const sampleWork = [
    {
      project_id: 'sample', work_id: 'probe-01', title: '复查样本间距', kind: 'hypothesis_probe',
      bench_id: 'parity-725', manifest_version: '0.1.0', work_version: 1, lease_epoch: 0,
      enabled: true, status: 'OPEN', claimable: true, delivery_id: null,
      source_delivery_id: null, source_version: null, verification_status: 'unverified',
    },
    {
      project_id: 'sample', work_id: 'probe-02', title: '样本间距报告', kind: 'hypothesis_probe',
      bench_id: 'parity-725', manifest_version: '0.1.0', work_version: 1, lease_epoch: 1,
      enabled: true, status: 'SUBMITTED', claimable: false, delivery_id: 'delivery-01',
      source_delivery_id: null, source_version: null, verification_status: 'unverified',
    },
  ];
  const sampleDeliveries = [
    {
      project_id: 'sample', delivery_id: 'delivery-01', work_id: 'probe-02', version: 1,
      bench_id: 'parity-725', manifest_version: '0.1.0', kind: 'probe_report', author_id: 'bob',
      review_status: 'pending', evidence_level: 'numerical', content_sha256: 'a'.repeat(64),
      is_current: true, verification_status: 'unverified',
    },
  ];
  const sampleWorkDetails = {
    'probe-01': {
      project_id: 'sample', work_id: 'probe-01', work_version: 1,
      bench_id: 'parity-725', manifest_version: '0.1.0', manifest: SAMPLE_MANIFEST,
      enabled: true, kind: 'hypothesis_probe', title: '复查样本间距',
      spec: { hypothesis: '样本间距在小 N 下稳定', samples: [16, 32] },
      verification_status: 'unverified', lease_epoch: 0, status: 'OPEN',
      holder_id: null, expires_at: null, delivery_id: null, source: null,
      events: [
        { event_id: 1, event_kind: 'work.created', actor_id: 'Plan', work_version: 1, lease_epoch: 0, delivery_id: null, created_at: new Date((STARTED - 3600) * 1000).toISOString() },
      ],
    },
    'probe-02': {
      project_id: 'sample', work_id: 'probe-02', work_version: 1,
      bench_id: 'parity-725', manifest_version: '0.1.0', manifest: SAMPLE_MANIFEST,
      enabled: true, kind: 'hypothesis_probe', title: '样本间距报告',
      spec: { hypothesis: '样本间距在小 N 下稳定', samples: [32, 64] },
      verification_status: 'unverified', lease_epoch: 1, status: 'SUBMITTED',
      holder_id: null, expires_at: null, delivery_id: 'delivery-01', source: null,
      events: [
        { event_id: 1, event_kind: 'work.created', actor_id: 'Plan', work_version: 1, lease_epoch: 0, delivery_id: null, created_at: new Date((STARTED - 3600) * 1000).toISOString() },
        { event_id: 2, event_kind: 'work.claimed', actor_id: 'bob', work_version: 1, lease_epoch: 1, delivery_id: null, created_at: new Date((STARTED - 1200) * 1000).toISOString() },
        { event_id: 3, event_kind: 'delivery.submitted', actor_id: 'bob', work_version: 1, lease_epoch: 1, delivery_id: 'delivery-01', created_at: new Date((STARTED - 600) * 1000).toISOString() },
      ],
    },
  };
  const sampleDeliveryDetails = {
    'delivery-01': {
      project_id: 'sample', work_id: 'probe-02', bench_id: 'parity-725', manifest_version: '0.1.0',
      verification_status: 'unverified', delivery_id: 'delivery-01', version: 1, author_id: 'bob',
      request_id: 'req-sample-1', lease_epoch: 1, kind: 'probe_report',
      input_fingerprint: 'sha256:' + 'b'.repeat(64), config_sha256: 'c'.repeat(64),
      content: '# 样本间距复查报告\n\n- 结果：数值探针通过片段校验。\n',
      content_sha256: 'a'.repeat(64), evidence_level: 'numerical',
      review_status: 'pending', reviewer_id: null, review_note: null,
    },
  };

  const hiddenWork = [
    {
      project_id: 'hidden', work_id: 'hidden-01', title: '私有定理', kind: 'theorem',
      bench_id: 'lean4-proof', manifest_version: '0.2.0', work_version: 1, lease_epoch: 0,
      enabled: true, status: 'OPEN', claimable: true, delivery_id: null,
      source_delivery_id: null, source_version: null, verification_status: 'unverified',
    },
  ];
  const hiddenDeliveries = [
    {
      project_id: 'hidden', delivery_id: 'hidden-d-01', work_id: 'hidden-01', version: 1,
      bench_id: 'lean4-proof', manifest_version: '0.2.0', kind: 'theorem_report', author_id: 'lin',
      review_status: 'accepted', evidence_level: 'observation', content_sha256: 'd'.repeat(64),
      is_current: true, verification_status: 'unverified',
    },
  ];
  const hiddenWorkDetails = {
    'hidden-01': {
      project_id: 'hidden', work_id: 'hidden-01', work_version: 1,
      bench_id: 'lean4-proof', manifest_version: '0.2.0', manifest: HIDDEN_MANIFEST,
      enabled: true, kind: 'theorem', title: '私有定理',
      spec: { statement: 'private lemma' }, verification_status: 'unverified', lease_epoch: 0,
      status: 'OPEN', holder_id: null, expires_at: null, delivery_id: null, source: null,
      events: [],
    },
  };
  const hiddenDeliveryDetails = {
    'hidden-d-01': {
      project_id: 'hidden', work_id: 'hidden-01', bench_id: 'lean4-proof', manifest_version: '0.2.0',
      verification_status: 'unverified', delivery_id: 'hidden-d-01', version: 1, author_id: 'lin',
      request_id: 'req-hidden-1', lease_epoch: 1, kind: 'theorem_report',
      input_fingerprint: 'sha256:' + 'e'.repeat(64), config_sha256: 'f'.repeat(64),
      content: 'private report body', content_sha256: 'd'.repeat(64), evidence_level: 'observation',
      review_status: 'accepted', reviewer_id: 'lin', review_note: 'accepted',
    },
  };

  return {
    projects: [
      {
        project_id: 'sample', owner_id: 'Plan', title: 'Synthetic', visibility: 'public',
        members: ['bob'], benches: [sampleBench], work: sampleWork, deliveries: sampleDeliveries,
        workDetails: sampleWorkDetails, deliveryDetails: sampleDeliveryDetails,
      },
      {
        project_id: 'hidden', owner_id: 'lin', title: 'Hidden Lab', visibility: 'private',
        members: ['lin'], benches: [hiddenBench], work: hiddenWork, deliveries: hiddenDeliveries,
        workDetails: hiddenWorkDetails, deliveryDetails: hiddenDeliveryDetails,
      },
    ],
  };
}

const PROJECT_STATE = createProjectState();
const PROJECT_READ_HEADERS = { Vary: 'Authorization, Cookie' };

function publicProject(project) {
  return {
    project_id: project.project_id, owner_id: project.owner_id,
    title: project.title, visibility: project.visibility,
  };
}

function checkProjectMaintenance() {
  if (STATE.maintenance.enabled) fail(503, 'host_maintenance');
}

/* v4 read guard: anonymous and unbound cookie sessions are readers; an invalid
 * bearer token is still 401, verifier-only / Host / pmx_* credentials are 403. */
function projectReadActor(ctx) {
  const authorization = ctx.request.headers.authorization || '';
  if (authorization && !ctx.me) {
    const bearer = authorization.startsWith('Bearer ') ? authorization.slice(7).trim() : '';
    if (bearer.startsWith('pmx_')) fail(403, 'research credential restricted to MCP');
    fail(401, 'invalid or revoked bearer token');
  }
  if (!ctx.me) return null;
  if (isVerifierOnly(ctx.me)) fail(403, 'verifier role restricted to worker endpoints');
  if (!ctx.me.member_id) fail(403, 'named_member_required');
  return ctx.me.member_id;
}

function canReadProject(project, actor) {
  return project.visibility === 'public'
    || (actor !== null && (project.owner_id === actor || project.members.includes(actor)));
}

function visibleProject(ctx, projectId, actor) {
  const project = PROJECT_STATE.projects.find((item) => item.project_id === projectId);
  if (!project || !canReadProject(project, actor)) fail(404, 'project_resource_not_found');
  return project;
}

function parseProjectLimit(query) {
  if (query.limit === undefined) return 20;
  if (!/^([1-9]|[1-4][0-9]|50)$/.test(query.limit)) fail(400, 'invalid limit');
  return Number(query.limit);
}

function pageOf(rows, idKey, after, limit) {
  const sorted = rows.slice().sort((a, b) => (String(a[idKey]) < String(b[idKey]) ? -1 : 1));
  const filtered = after === undefined ? sorted : sorted.filter((row) => String(row[idKey]) > after);
  const items = filtered.slice(0, limit);
  const next = filtered.length > limit ? String(items[items.length - 1][idKey]) : null;
  return { items, next_after: next };
}

function projectRouteParts(ctx) {
  const rest = ctx.path.slice('/api/v4/projects/'.length).split('/');
  try {
    return rest.map((part) => decodeURIComponent(part));
  } catch {
    fail(400, 'malformed path');
  }
}

function getMemberProjects(ctx) {
  const actor = projectReadActor(ctx);
  const query = strictQuery(ctx.url, ['after', 'limit']);
  const limit = parseProjectLimit(query);
  checkProjectMaintenance();
  const rows = PROJECT_STATE.projects
    .filter((project) => canReadProject(project, actor))
    .map(publicProject);
  return send(ctx, 200, pageOf(rows, 'project_id', query.after, limit), PROJECT_READ_HEADERS);
}

function getMemberProject(ctx) {
  const actor = projectReadActor(ctx);
  strictQuery(ctx.url, []);
  checkProjectMaintenance();
  const project = visibleProject(ctx, projectRouteParts(ctx)[0], actor);
  return send(ctx, 200, {
    ...publicProject(project),
    benches: project.benches.map((bench) => ({
      bench_id: bench.bench_id, enabled: bench.enabled, revision: bench.revision,
      manifest_version: bench.manifest_version, manifest: bench.manifest,
    })),
  }, PROJECT_READ_HEADERS);
}

function getMemberCollection(ctx) {
  const actor = projectReadActor(ctx);
  const parts = projectRouteParts(ctx);
  if (parts.length !== 2 || !['work', 'deliveries'].includes(parts[1])) fail(404, 'project_route_not_found');
  const [projectId, name] = parts;
  const work = name === 'work';
  const flag = work ? 'claimable' : 'pending';
  const query = strictQuery(ctx.url, [flag, 'after', 'limit']);
  const limit = parseProjectLimit(query);
  const only = query[flag] !== undefined ? parseBoolParam(query[flag], flag) : false;
  checkProjectMaintenance();
  const project = visibleProject(ctx, projectId, actor);
  if (work) {
    const rows = only ? project.work.filter((item) => item.claimable) : project.work;
    return send(ctx, 200, pageOf(rows, 'work_id', query.after, limit), PROJECT_READ_HEADERS);
  }
  const rows = only
    ? project.deliveries.filter((item) => item.review_status === 'pending' && item.is_current
        && project.work.some((w) => w.work_id === item.work_id && w.status === 'SUBMITTED'))
    : project.deliveries;
  return send(ctx, 200, pageOf(rows, 'delivery_id', query.after, limit), PROJECT_READ_HEADERS);
}

function getMemberWorkDetail(ctx) {
  const actor = projectReadActor(ctx);
  const parts = projectRouteParts(ctx);
  if (parts.length !== 3 || parts[1] !== 'work') fail(404, 'project_route_not_found');
  strictQuery(ctx.url, []);
  checkProjectMaintenance();
  const project = visibleProject(ctx, parts[0], actor);
  const detail = project.workDetails[parts[2]];
  if (!detail) fail(404, 'project_resource_not_found');
  return send(ctx, 200, detail, PROJECT_READ_HEADERS);
}

function getMemberDeliveryDetail(ctx) {
  const actor = projectReadActor(ctx);
  const parts = projectRouteParts(ctx);
  if (parts.length !== 3 || parts[1] !== 'deliveries') fail(404, 'project_route_not_found');
  strictQuery(ctx.url, []);
  checkProjectMaintenance();
  const project = visibleProject(ctx, parts[0], actor);
  const detail = project.deliveryDetails[parts[2]];
  if (!detail) fail(404, 'project_resource_not_found');
  return send(ctx, 200, detail, PROJECT_READ_HEADERS);
}

function postMemberProject(ctx) {
  const authorization = ctx.request.headers.authorization || '';
  if (!ctx.me) {
    const bearer = authorization.startsWith('Bearer ') ? authorization.slice(7).trim() : '';
    if (bearer.startsWith('pmx_')) fail(403, 'research credential restricted to MCP');
    if (authorization) fail(401, 'invalid or revoked bearer token');
    fail(401, 'named_member_required');
  }
  if (isVerifierOnly(ctx.me)) fail(403, 'verifier role restricted to worker endpoints');
  if (!ctx.me.member_id) fail(403, 'named_member_required');
  if (!isPlanner(ctx.me)) fail(403, 'planner role required');
  if (!STATE.plannerCanCreate.value && !isAdmin(ctx.me)) fail(403, 'planner_creation_disabled');
  checkProjectMaintenance();
  rejectUnknown(ctx.body, ['project_id', 'title', 'members', 'visibility']);
  const projectId = ctx.body.project_id;
  if (typeof projectId !== 'string' || !ID_RE.test(projectId)) fail(400, 'invalid_project_request');
  if (typeof ctx.body.title !== 'string' || !ctx.body.title.trim() || Buffer.byteLength(ctx.body.title, 'utf8') > 256) {
    fail(400, 'invalid_project_request');
  }
  const title = ctx.body.title;
  const visibility = ctx.body.visibility === undefined ? 'private' : ctx.body.visibility;
  if (visibility !== 'public' && visibility !== 'private') fail(400, 'invalid_project_json');
  let members = [];
  if (ctx.body.members !== undefined) {
    if (!Array.isArray(ctx.body.members)
      || ctx.body.members.length > 128
      || !ctx.body.members.every((member) => typeof member === 'string' && MEMBER_ID_RE.test(member))) {
      fail(400, 'invalid_project_request');
    }
    members = [...new Set(ctx.body.members)];
  }
  if (PROJECT_STATE.projects.some((project) => project.project_id === projectId)) fail(409, 'project_exists');
  const owner = ctx.me.member_id;
  PROJECT_STATE.projects.push({
    project_id: projectId, owner_id: owner, title, visibility, members,
    benches: [], work: [], deliveries: [], workDetails: {}, deliveryDetails: {},
  });
  return send(ctx, 200, { project_id: projectId, owner_id: owner, visibility });
}

/* -------------------------------------------------------------------------- */
/*                     v4 project writes (active Host routes)                 */
/* -------------------------------------------------------------------------- */

/* Every write route below mirrors `rust/crates/pm-router/src/routes/projects.rs`:
 * authorize(ReadRoute::Tasks) → anonymous 401, verifier-only 403; named member
 * required; Bind/CreateWork/Review/RecordKnowledge additionally require a
 * planner/admin (`to_planner_actor`). Membership/owner checks and error codes
 * mirror `rust/crates/pm-data/src/repo/projects/{mod,work,delivery,knowledge}.rs`.
 * Host returns 200 for these writes (no 201 in the projects router); validation
 * failures are 400 `invalid_project_request`, structural JSON/type failures are
 * 400 `invalid_project_json`, missing resources 404 `project_resource_not_found`. */

const SHA256_LOWER_RE = /^[0-9a-f]{64}$/;

function isText(value, max) {
  return typeof value === 'string' && value.trim() !== '' && Buffer.byteLength(value, 'utf8') <= max && !value.includes('\0');
}

function jsonOk(value) {
  if (typeof value === 'string') return !value.includes('\0');
  if (Array.isArray(value)) return value.every(jsonOk);
  if (isObj(value)) return Object.entries(value).every(([key, item]) => !key.includes('\0') && jsonOk(item));
  return true;
}

function projectWriteActor(ctx, { planner = false } = {}) {
  const me = requireAuth(ctx);
  if (isVerifierOnly(me)) fail(403, 'verifier role restricted to worker endpoints');
  if (!me.member_id) fail(403, 'named_member_required');
  if (planner && !isPlanner(me)) fail(403, 'planner role required');
  return me;
}

function projectForWrite(projectId, actor) {
  const project = PROJECT_STATE.projects.find((item) => item.project_id === projectId);
  if (!project || !(project.owner_id === actor || project.members.includes(actor))) {
    fail(404, 'project_resource_not_found');
  }
  return project;
}

function requireProjectOwner(project, actor) {
  if (project.owner_id !== actor) fail(403, 'project_owner_required');
}

function labelOk(value) {
  if (typeof value !== 'string') return false;
  const chars = [...value];
  return chars.length >= 1 && chars.length <= 128 && value.trim() !== '' && !/[\x00-\x1f\x7f]/.test(value);
}

/** Structural `Binding.manifest` check: serde `deny_unknown_fields` + field types. */
function manifestShapeOk(manifest) {
  if (!isObj(manifest)) return false;
  const allowed = ['schema_version', 'bench_id', 'version', 'display_name', 'work_kinds', 'delivery_kinds'];
  if (Object.keys(manifest).some((key) => !allowed.includes(key))) return false;
  if (typeof manifest.schema_version !== 'number' || !Number.isInteger(manifest.schema_version)) return false;
  if (typeof manifest.bench_id !== 'string' || typeof manifest.version !== 'string'
    || typeof manifest.display_name !== 'string') return false;
  return isObj(manifest.work_kinds) && isObj(manifest.delivery_kinds);
}

/** `pm_domain::projects::BenchManifest::validate_for` (semantic, 400 invalid_project_request). */
function manifestError(manifest, bench) {
  if (manifest.schema_version !== 1) return `schema_version must be 1, got ${manifest.schema_version}`;
  if (!ID_RE.test(manifest.bench_id)) return 'invalid bench_id';
  if (manifest.bench_id !== bench) return 'bench_id mismatch';
  if (!ID_RE.test(manifest.version) || !/[1-9]/.test(manifest.version)) return 'invalid version';
  if (!labelOk(manifest.display_name)) return 'invalid display_name';
  for (const [field, kinds] of [['work_kinds', manifest.work_kinds], ['delivery_kinds', manifest.delivery_kinds]]) {
    const names = Object.keys(kinds);
    if (names.length < 1 || names.length > 64) return `${field} must contain 1..=64 entries`;
    for (const [name, meta] of Object.entries(kinds)) {
      if (!ID_RE.test(name)) return `invalid ${field} identifier`;
      if (!isObj(meta)) return `${field}.${name} must be an object`;
      if (!jsonOk(meta)) return `${field}.${name} contains a NUL character`;
    }
  }
  for (const [name, meta] of Object.entries(manifest.work_kinds)) {
    const unknown = Object.keys(meta).find((key) => key !== 'label');
    if (unknown) return `work_kinds.${name}: unknown field ${unknown}`;
    if ('label' in meta && !labelOk(meta.label)) return `work_kinds.${name}.label invalid`;
  }
  for (const [name, meta] of Object.entries(manifest.delivery_kinds)) {
    const unknown = Object.keys(meta).find((key) => !['auto_verify_capability', 'capabilities', 'auto_accept_on_verify_pass'].includes(key));
    if (unknown) return `delivery_kinds.${name}: unknown field ${unknown}`;
    if ('auto_accept_on_verify_pass' in meta && meta.auto_accept_on_verify_pass !== false) {
      return 'auto_accept_on_verify_pass must be false or omitted';
    }
    if ('auto_verify_capability' in meta
      && !(typeof meta.auto_verify_capability === 'string' && ID_RE.test(meta.auto_verify_capability))) {
      return 'invalid auto_verify_capability';
    }
    if ('capabilities' in meta) {
      if (!Array.isArray(meta.capabilities)) return 'capabilities must be an array';
      if (meta.capabilities.length > 64) return 'too many capabilities';
      const seen = new Set();
      for (const capability of meta.capabilities) {
        if (typeof capability !== 'string' || !ID_RE.test(capability)) return 'invalid capability identifier';
        if (capability === meta.auto_verify_capability) return 'capabilities repeats auto_verify_capability';
        if (seen.has(capability)) return 'duplicate capability';
        seen.add(capability);
      }
    }
  }
  return null;
}

function appendWorkEvent(detail, actor, kind, deliveryId = null) {
  const events = detail.events || (detail.events = []);
  const nextId = events.reduce((max, event) => Math.max(max, Number(event.event_id) || 0), 0) + 1;
  events.push({
    event_id: nextId,
    event_kind: kind,
    actor_id: actor,
    work_version: detail.work_version,
    lease_epoch: detail.lease_epoch,
    delivery_id: deliveryId,
    created_at: new Date().toISOString(),
  });
}

function refreshDeliveryCurrent(project) {
  for (const row of project.deliveries) {
    const work = project.work.find((item) => item.work_id === row.work_id);
    row.is_current = Boolean(work && row.version === work.work_version);
  }
}

function putMemberBench(ctx) {
  const me = projectWriteActor(ctx, { planner: true });
  const parts = projectRouteParts(ctx);
  if (parts.length !== 3 || parts[1] !== 'benches') fail(404, 'project_route_not_found');
  const [projectId, , benchId] = parts;
  const project = projectForWrite(projectId, me.member_id);
  checkProjectMaintenance();
  rejectUnknown(ctx.body, ['expected_revision', 'enabled', 'manifest']);
  if (typeof ctx.body.expected_revision !== 'number' || !Number.isInteger(ctx.body.expected_revision)
    || ctx.body.expected_revision < 0 || typeof ctx.body.enabled !== 'boolean') {
    fail(400, 'invalid_project_json');
  }
  if ('manifest' in ctx.body && !manifestShapeOk(ctx.body.manifest)) fail(400, 'invalid_project_json');
  if (!ID_RE.test(benchId)) fail(400, 'invalid_project_request');
  const manifest = ctx.body.manifest;
  if (manifest === undefined && ctx.body.expected_revision === 0) fail(400, 'invalid_project_request');
  if (manifest !== undefined) {
    const error = manifestError(manifest, benchId);
    if (error) fail(400, 'invalid_project_request');
  }
  requireProjectOwner(project, me.member_id);
  project.manifestHistory ??= {};
  for (const bench of project.benches) {
    const key = `${bench.bench_id}@${bench.manifest_version}`;
    if (!(key in project.manifestHistory)) project.manifestHistory[key] = JSON.stringify(bench.manifest);
  }
  const old = project.benches.find((item) => item.bench_id === benchId) || null;
  if ((old ? old.revision : 0) !== ctx.body.expected_revision) fail(409, 'binding_revision_changed');
  if (!old && project.benches.length >= 32) fail(409, 'project_bench_limit');
  if (manifest !== undefined) {
    const key = `${benchId}@${manifest.version}`;
    const stored = project.manifestHistory[key];
    if (stored !== undefined && stored !== JSON.stringify(manifest)) fail(409, 'manifest_version_immutable');
    project.manifestHistory[key] = JSON.stringify(manifest);
  }
  const manifestVersion = manifest !== undefined ? manifest.version : old.manifest_version;
  const revision = old ? old.revision + 1 : 1;
  const bench = {
    bench_id: benchId,
    manifest_version: manifestVersion,
    enabled: ctx.body.enabled,
    revision,
    manifest: manifest !== undefined ? manifest : old.manifest,
  };
  const index = project.benches.findIndex((item) => item.bench_id === benchId);
  if (index >= 0) project.benches[index] = bench; else project.benches.push(bench);
  project.benches.sort((a, b) => (a.bench_id < b.bench_id ? -1 : 1));
  /* Pause/rebind is reflected by the read views (b.enabled / claimable). */
  for (const row of project.work.filter((item) => item.bench_id === benchId)) {
    row.enabled = bench.enabled;
    row.claimable = bench.enabled && row.status === 'OPEN';
    const detail = project.workDetails[row.work_id];
    if (detail) detail.enabled = bench.enabled;
  }
  return send(ctx, 200, {
    project_id: projectId,
    bench_id: benchId,
    revision,
    enabled: bench.enabled,
    manifest_version: manifestVersion,
  });
}

function postMemberWork(ctx) {
  const me = projectWriteActor(ctx, { planner: true });
  const parts = projectRouteParts(ctx);
  if (parts.length !== 2 || parts[1] !== 'work') fail(404, 'project_route_not_found');
  const project = projectForWrite(parts[0], me.member_id);
  checkProjectMaintenance();
  rejectUnknown(ctx.body, ['work_id', 'bench_id', 'manifest_version', 'kind', 'title', 'spec', 'source', 'sources']);
  const body = ctx.body;
  if (typeof body.work_id !== 'string' || typeof body.bench_id !== 'string'
    || typeof body.manifest_version !== 'string' || typeof body.kind !== 'string'
    || typeof body.title !== 'string' || !isObj(body.spec)) fail(400, 'invalid_project_json');
  const sourceShape = (source) => isObj(source)
    && !Object.keys(source).some((key) => !['delivery_id', 'version'].includes(key))
    && typeof source.delivery_id === 'string'
    && typeof source.version === 'number' && Number.isInteger(source.version);
  if (body.source !== undefined && !sourceShape(body.source)) fail(400, 'invalid_project_json');
  if (body.sources !== undefined && (!Array.isArray(body.sources) || !body.sources.every(sourceShape))) {
    fail(400, 'invalid_project_json');
  }
  if (!ID_RE.test(body.work_id) || !ID_RE.test(body.bench_id) || !ID_RE.test(body.manifest_version)
    || !ID_RE.test(body.kind) || !isText(body.title, 512) || !jsonOk(body.spec)
    || (body.source !== undefined && body.sources !== undefined && body.sources.length > 0)) {
    fail(400, 'invalid_project_request');
  }
  const sourceList = body.source !== undefined ? [body.source] : (body.sources ?? []);
  if (sourceList.length > 64) fail(400, 'invalid_project_request');
  const seenSources = new Set();
  for (const source of sourceList) {
    const key = `${source.delivery_id}@${source.version}`;
    if (!ID_RE.test(source.delivery_id) || !(source.version > 0) || seenSources.has(key)) {
      fail(400, 'invalid_project_request');
    }
    seenSources.add(key);
  }
  const sources = sourceList.slice().sort((a, b) => (a.delivery_id < b.delivery_id ? -1
    : a.delivery_id > b.delivery_id ? 1 : a.version - b.version));
  const bench = project.benches.find((item) => item.bench_id === body.bench_id);
  if (!bench) fail(404, 'project_resource_not_found');
  /* Replay a committed create before pause/rebind checks (`work::create`). */
  const existingRow = project.work.find((item) => item.work_id === body.work_id);
  if (existingRow) {
    const existing = project.workDetails[body.work_id];
    const same = existing
      && existing.created_by === me.member_id
      && existing.bench_id === body.bench_id
      && existing.manifest_version === body.manifest_version
      && existing.kind === body.kind
      && existing.title === body.title
      && JSON.stringify(existing.spec) === JSON.stringify(body.spec)
      && JSON.stringify(existing.sources ?? []) === JSON.stringify(sources);
    if (!same) fail(409, 'work_id_conflict');
    return send(ctx, 200, {
      project_id: project.project_id,
      bench_id: body.bench_id,
      work_id: body.work_id,
      manifest_version: body.manifest_version,
      source: sources[0] ?? null,
      sources,
    });
  }
  if (!bench.enabled) fail(409, 'bench_paused');
  if (bench.manifest_version !== body.manifest_version) fail(409, 'manifest_changed');
  if (!bench.manifest || !(body.kind in (bench.manifest.work_kinds || {}))) fail(409, 'unsupported_work_kind');
  for (const source of sources) {
    const accepted = project.deliveries.find((row) => row.delivery_id === source.delivery_id
      && row.review_status === 'accepted' && row.version === source.version);
    if (!accepted) fail(409, 'accepted_source_version_required');
  }
  const timestamp = new Date().toISOString();
  project.work.push({
    project_id: project.project_id,
    work_id: body.work_id,
    title: body.title,
    kind: body.kind,
    bench_id: body.bench_id,
    manifest_version: body.manifest_version,
    work_version: 1,
    lease_epoch: 0,
    enabled: bench.enabled,
    status: 'OPEN',
    claimable: bench.enabled,
    delivery_id: null,
    source_delivery_id: sources[0]?.delivery_id ?? null,
    source_version: sources[0]?.version ?? null,
    sources,
    verification_status: 'unverified',
  });
  project.workDetails[body.work_id] = {
    project_id: project.project_id,
    work_id: body.work_id,
    work_version: 1,
    bench_id: body.bench_id,
    manifest_version: body.manifest_version,
    manifest: bench.manifest,
    enabled: bench.enabled,
    kind: body.kind,
    title: body.title,
    spec: body.spec,
    verification_status: 'unverified',
    lease_epoch: 0,
    status: 'OPEN',
    holder_id: null,
    expires_at: null,
    delivery_id: null,
    source: null,
    sources,
    created_by: me.member_id,
    events: [{
      event_id: 1,
      event_kind: 'work.created',
      actor_id: me.member_id,
      work_version: 1,
      lease_epoch: 0,
      delivery_id: null,
      created_at: timestamp,
    }],
  };
  return send(ctx, 200, {
    project_id: project.project_id,
    bench_id: body.bench_id,
    work_id: body.work_id,
    manifest_version: body.manifest_version,
    source: sources[0] ?? null,
    sources,
  });
}

function postMemberWorkClaim(ctx) {
  const me = projectWriteActor(ctx);
  const parts = projectRouteParts(ctx);
  if (parts.length !== 4 || parts[1] !== 'work' || parts[3] !== 'claim') fail(404, 'project_route_not_found');
  const project = projectForWrite(parts[0], me.member_id);
  checkProjectMaintenance();
  rejectUnknown(ctx.body, ['work_version', 'expected_epoch']);
  if (typeof ctx.body.work_version !== 'number' || !Number.isInteger(ctx.body.work_version)
    || typeof ctx.body.expected_epoch !== 'number' || !Number.isInteger(ctx.body.expected_epoch)) {
    fail(400, 'invalid_project_json');
  }
  if (!(ctx.body.work_version > 0) || ctx.body.expected_epoch < 0) fail(400, 'invalid_project_request');
  const workId = parts[2];
  const row = project.work.find((item) => item.work_id === workId);
  const detail = project.workDetails[workId];
  if (!row || !detail) fail(404, 'project_resource_not_found');
  const bench = project.benches.find((item) => item.bench_id === row.bench_id);
  if (!bench || !bench.enabled) fail(409, 'bench_paused');
  const leaseActive = detail.status === 'LEASED' && detail.expires_at !== null
    && new Date(detail.expires_at).getTime() > Date.now();
  if (!(detail.status === 'OPEN' || (detail.status === 'LEASED' && !leaseActive))) fail(409, 'work_not_claimable');
  if (row.work_version !== ctx.body.work_version || detail.work_version !== ctx.body.work_version
    || detail.lease_epoch !== ctx.body.expected_epoch) fail(409, 'work_not_claimable');
  const nextEpoch = detail.lease_epoch + 1;
  const expiresAt = new Date(Date.now() + 900 * 1000).toISOString();
  detail.status = 'LEASED';
  detail.holder_id = me.member_id;
  detail.expires_at = expiresAt;
  detail.lease_epoch = nextEpoch;
  detail.enabled = true;
  row.status = 'LEASED';
  row.claimable = false;
  row.lease_epoch = nextEpoch;
  row.enabled = true;
  appendWorkEvent(detail, me.member_id, 'work.claimed');
  return send(ctx, 200, {
    project_id: project.project_id,
    work_id: workId,
    work_version: detail.work_version,
    manifest_version: detail.manifest_version,
    bench_id: detail.bench_id,
    holder_id: me.member_id,
    lease_epoch: nextEpoch,
    expires_at: expiresAt,
  });
}

function postMemberDeliverySubmit(ctx) {
  const me = projectWriteActor(ctx);
  const parts = projectRouteParts(ctx);
  if (parts.length !== 4 || parts[1] !== 'work' || parts[3] !== 'deliveries') fail(404, 'project_route_not_found');
  const project = projectForWrite(parts[0], me.member_id);
  checkProjectMaintenance();
  rejectUnknown(ctx.body, ['work_version', 'lease_epoch', 'request_id', 'kind', 'input_fingerprint',
    'config_sha256', 'evidence_level', 'content']);
  const body = ctx.body;
  if (typeof body.work_version !== 'number' || !Number.isInteger(body.work_version)
    || typeof body.lease_epoch !== 'number' || !Number.isInteger(body.lease_epoch)
    || typeof body.request_id !== 'string' || typeof body.kind !== 'string'
    || typeof body.input_fingerprint !== 'string' || typeof body.config_sha256 !== 'string'
    || typeof body.evidence_level !== 'string' || typeof body.content !== 'string') {
    fail(400, 'invalid_project_json');
  }
  if (!(body.work_version > 0) || !(body.lease_epoch > 0) || !ID_RE.test(body.request_id)
    || !ID_RE.test(body.kind) || !ID_RE.test(body.evidence_level)
    || !isText(body.input_fingerprint, 256) || !isText(body.content, 64 * 1024)
    || !SHA256_LOWER_RE.test(body.config_sha256)) {
    fail(400, 'invalid_project_request');
  }
  const workId = parts[2];
  const row = project.work.find((item) => item.work_id === workId);
  const detail = project.workDetails[workId];
  if (!row || !detail) fail(404, 'project_resource_not_found');
  const receipt = (deliveryId) => ({
    project_id: project.project_id,
    work_id: workId,
    work_version: body.work_version,
    delivery_id: deliveryId,
    version: body.work_version,
    bench_id: detail.bench_id,
    manifest_version: detail.manifest_version,
    author_id: me.member_id,
    request_id: body.request_id,
    lease_epoch: body.lease_epoch,
    content_sha256: project.deliveryDetails[deliveryId]?.content_sha256 ?? sha256(body.content),
  });
  /* Replay by (project, work, author, request_id); identical payload is idempotent. */
  const previousRow = project.deliveries.find((delivery) => {
    const stored = project.deliveryDetails[delivery.delivery_id];
    return delivery.work_id === workId && delivery.author_id === me.member_id
      && stored && stored.request_id === body.request_id;
  });
  if (previousRow) {
    const stored = project.deliveryDetails[previousRow.delivery_id];
    const same = stored.version === body.work_version
      && stored.lease_epoch === body.lease_epoch
      && stored.kind === body.kind
      && stored.input_fingerprint === body.input_fingerprint
      && stored.config_sha256 === body.config_sha256
      && stored.evidence_level === body.evidence_level
      && stored.content === body.content;
    if (!same) fail(409, 'request_id_conflict');
    return send(ctx, 200, {
      ...receipt(previousRow.delivery_id),
      content_sha256: stored.content_sha256,
    });
  }
  const manifest = detail.manifest ?? project.benches.find((item) => item.bench_id === detail.bench_id)?.manifest;
  if (!manifest || !(body.kind in (manifest.delivery_kinds || {}))) fail(409, 'unsupported_delivery_kind');
  const leaseActive = detail.status === 'LEASED' && detail.expires_at !== null
    && new Date(detail.expires_at).getTime() > Date.now();
  if (!leaseActive || detail.holder_id !== me.member_id
    || detail.work_version !== body.work_version || detail.lease_epoch !== body.lease_epoch) {
    fail(409, 'stale_work_or_lease');
  }
  const contentSha = sha256(body.content);
  const deliveryId = `delivery-${String(STATE.nextDelivery++).padStart(2, '0')}`;
  project.deliveries.push({
    project_id: project.project_id,
    delivery_id: deliveryId,
    work_id: workId,
    version: body.work_version,
    bench_id: detail.bench_id,
    manifest_version: detail.manifest_version,
    kind: body.kind,
    author_id: me.member_id,
    review_status: 'pending',
    evidence_level: body.evidence_level,
    content_sha256: contentSha,
    is_current: true,
    verification_status: 'unverified',
  });
  project.deliveryDetails[deliveryId] = {
    project_id: project.project_id,
    work_id: workId,
    bench_id: detail.bench_id,
    manifest_version: detail.manifest_version,
    verification_status: 'unverified',
    delivery_id: deliveryId,
    version: body.work_version,
    author_id: me.member_id,
    request_id: body.request_id,
    lease_epoch: body.lease_epoch,
    kind: body.kind,
    input_fingerprint: body.input_fingerprint,
    config_sha256: body.config_sha256,
    content: body.content,
    content_sha256: contentSha,
    evidence_level: body.evidence_level,
    review_status: 'pending',
    reviewer_id: null,
    review_note: null,
  };
  detail.status = 'SUBMITTED';
  detail.holder_id = null;
  detail.expires_at = null;
  detail.delivery_id = deliveryId;
  row.status = 'SUBMITTED';
  row.claimable = false;
  row.delivery_id = deliveryId;
  appendWorkEvent(detail, me.member_id, 'delivery.submitted', deliveryId);
  refreshDeliveryCurrent(project);
  return send(ctx, 200, {
    project_id: project.project_id,
    work_id: workId,
    work_version: body.work_version,
    delivery_id: deliveryId,
    version: body.work_version,
    bench_id: detail.bench_id,
    manifest_version: detail.manifest_version,
    author_id: me.member_id,
    request_id: body.request_id,
    lease_epoch: body.lease_epoch,
    content_sha256: contentSha,
  });
}

function postMemberDeliveryReview(ctx) {
  const me = projectWriteActor(ctx, { planner: true });
  const parts = projectRouteParts(ctx);
  if (parts.length !== 4 || parts[1] !== 'deliveries' || parts[3] !== 'review') {
    fail(404, 'project_route_not_found');
  }
  const project = projectForWrite(parts[0], me.member_id);
  checkProjectMaintenance();
  rejectUnknown(ctx.body, ['version', 'decision', 'note']);
  if (typeof ctx.body.version !== 'number' || !Number.isInteger(ctx.body.version)
    || typeof ctx.body.decision !== 'string' || typeof ctx.body.note !== 'string') {
    fail(400, 'invalid_project_json');
  }
  if (!['accepted', 'needs_revision'].includes(ctx.body.decision)) fail(400, 'invalid_project_json');
  if (!(ctx.body.version > 0) || !isText(ctx.body.note, 4096)) fail(400, 'invalid_project_request');
  const deliveryId = parts[2];
  const row = project.deliveries.find((item) => item.delivery_id === deliveryId);
  const detail = project.deliveryDetails[deliveryId];
  if (!row || !detail) fail(404, 'project_resource_not_found');
  const workId = detail.work_id;
  const workRow = project.work.find((item) => item.work_id === workId);
  const workDetail = project.workDetails[workId];
  if (!workRow || !workDetail) fail(404, 'project_resource_not_found');
  if (detail.author_id === me.member_id) fail(403, 'self_review_forbidden');
  if (detail.version !== ctx.body.version) fail(409, 'delivery_version_changed');
  const current = detail.review_status;
  if (current === 'pending') {
    if (workDetail.work_version !== ctx.body.version || workDetail.status !== 'SUBMITTED') {
      fail(409, 'stale_review');
    }
    row.review_status = ctx.body.decision;
    detail.review_status = ctx.body.decision;
    row.reviewer_id = me.member_id;
    detail.reviewer_id = me.member_id;
    row.review_note = ctx.body.note;
    detail.review_note = ctx.body.note;
    if (ctx.body.decision === 'accepted') {
      workRow.status = 'ACCEPTED';
      workRow.claimable = false;
      workDetail.status = 'ACCEPTED';
      workDetail.delivery_id = deliveryId;
      appendWorkEvent(workDetail, me.member_id, 'delivery.accepted', deliveryId);
    } else {
      const nextVersion = workDetail.work_version + 1;
      workRow.work_version = nextVersion;
      workDetail.work_version = nextVersion;
      workRow.status = 'OPEN';
      workRow.claimable = Boolean(workRow.enabled);
      workRow.delivery_id = null;
      workDetail.status = 'OPEN';
      workDetail.delivery_id = null;
      workDetail.holder_id = null;
      workDetail.expires_at = null;
      appendWorkEvent(workDetail, me.member_id, 'delivery.needs_revision', deliveryId);
      refreshDeliveryCurrent(project);
    }
  } else if (current !== ctx.body.decision || detail.reviewer_id !== me.member_id
    || detail.review_note !== ctx.body.note) {
    fail(409, 'delivery_already_reviewed');
  }
  return send(ctx, 200, {
    delivery_id: deliveryId,
    version: ctx.body.version,
    review_status: ctx.body.decision,
    reviewer_id: me.member_id,
  });
}

function knowledgeEntries(project) {
  return project.knowledge ?? (project.knowledge = []);
}

function getMemberKnowledge(ctx) {
  const actor = projectReadActor(ctx);
  const parts = projectRouteParts(ctx);
  if (parts.length !== 2 || parts[1] !== 'knowledge') fail(404, 'project_route_not_found');
  const query = strictQuery(ctx.url, ['after', 'limit', 'kind', 'tag', 'q']);
  const limit = parseProjectLimit(query);
  if (query.after !== undefined && !ID_RE.test(query.after)) fail(400, 'invalid_project_query');
  if (query.kind !== undefined && (!ID_RE.test(query.kind) || Buffer.byteLength(query.kind, 'utf8') > 64)) {
    fail(400, 'invalid_project_request');
  }
  if (query.tag !== undefined && !isText(query.tag, 128)) fail(400, 'invalid_project_request');
  if (query.q !== undefined && !isText(query.q, 512)) fail(400, 'invalid_project_request');
  checkProjectMaintenance();
  const project = visibleProject(ctx, parts[0], actor);
  const needle = query.q?.toLowerCase();
  const rows = knowledgeEntries(project)
    .filter((entry) => (query.kind === undefined || entry.kind === query.kind)
      && (query.tag === undefined || entry.tags.includes(query.tag))
      && (needle === undefined
        || entry.title.toLowerCase().includes(needle)
        || entry.content.toLowerCase().includes(needle)
        || entry.tags.some((tag) => tag.toLowerCase().includes(needle))))
    .slice()
    .sort((a, b) => (a.entry_id < b.entry_id ? -1 : a.entry_id > b.entry_id ? 1 : 0))
    .map((entry) => ({
      project_id: project.project_id,
      entry_id: entry.entry_id,
      kind: entry.kind,
      title: entry.title,
      tags: [...entry.tags],
      metadata: entry.metadata,
      created_by: entry.created_by,
      created_at: entry.created_at,
      content_preview: entry.content.slice(0, 512),
    }));
  return send(ctx, 200, pageOf(rows, 'entry_id', query.after, limit), PROJECT_READ_HEADERS);
}

function getMemberKnowledgeEntry(ctx) {
  const actor = projectReadActor(ctx);
  const parts = projectRouteParts(ctx);
  if (parts.length !== 3 || parts[1] !== 'knowledge') fail(404, 'project_route_not_found');
  strictQuery(ctx.url, []);
  checkProjectMaintenance();
  const project = visibleProject(ctx, parts[0], actor);
  const entry = knowledgeEntries(project).find((item) => item.entry_id === parts[2]);
  if (!entry) fail(404, 'project_resource_not_found');
  return send(ctx, 200, {
    project_id: project.project_id,
    entry_id: entry.entry_id,
    kind: entry.kind,
    title: entry.title,
    content: entry.content,
    tags: [...entry.tags],
    metadata: entry.metadata,
    created_by: entry.created_by,
    created_at: entry.created_at,
  }, PROJECT_READ_HEADERS);
}

function postMemberKnowledge(ctx) {
  const me = projectWriteActor(ctx, { planner: true });
  const parts = projectRouteParts(ctx);
  if (parts.length !== 2 || parts[1] !== 'knowledge') fail(404, 'project_route_not_found');
  const project = projectForWrite(parts[0], me.member_id);
  checkProjectMaintenance();
  rejectUnknown(ctx.body, ['entry_id', 'kind', 'title', 'content', 'tags', 'metadata']);
  const body = ctx.body;
  if (typeof body.entry_id !== 'string' || typeof body.kind !== 'string'
    || typeof body.title !== 'string' || typeof body.content !== 'string') fail(400, 'invalid_project_json');
  if (body.tags !== undefined && (!Array.isArray(body.tags) || body.tags.some((tag) => typeof tag !== 'string'))) {
    fail(400, 'invalid_project_json');
  }
  if (body.metadata !== undefined && !isObj(body.metadata)) fail(400, 'invalid_project_json');
  const tags = body.tags ?? [];
  const metadata = body.metadata ?? {};
  if (!ID_RE.test(body.entry_id) || !ID_RE.test(body.kind)
    || Buffer.byteLength(body.kind, 'utf8') > 64
    || !isText(body.title, 512) || !isText(body.content, 64 * 1024)
    || tags.length > 32 || !tags.every((tag) => isText(tag, 128))
    || !jsonOk(metadata)) {
    fail(400, 'invalid_project_request');
  }
  const receipt = {
    project_id: project.project_id,
    entry_id: body.entry_id,
    kind: body.kind,
    title: body.title,
    tags,
    metadata,
    created_by: me.member_id,
  };
  const entries = knowledgeEntries(project);
  const existing = entries.find((entry) => entry.entry_id === body.entry_id);
  if (existing) {
    const same = existing.created_by === me.member_id
      && existing.kind === body.kind
      && existing.title === body.title
      && existing.content === body.content
      && JSON.stringify(existing.tags) === JSON.stringify(tags)
      && JSON.stringify(existing.metadata) === JSON.stringify(metadata);
    if (!same) fail(409, 'knowledge_entry_conflict');
    return send(ctx, 200, receipt);
  }
  entries.push({
    entry_id: body.entry_id,
    kind: body.kind,
    title: body.title,
    content: body.content,
    tags,
    metadata,
    created_by: me.member_id,
    created_at: new Date().toISOString(),
  });
  return send(ctx, 200, receipt);
}

function getTasks(ctx) {
  const me = requireTasksRead(ctx);
  const query = strictQuery(ctx.url, ['ready_only', 'managed_only']);
  const readyOnly = query.ready_only !== undefined ? parseBoolParam(query.ready_only, 'ready_only') : false;
  const managedOnly = query.managed_only !== undefined ? parseBoolParam(query.managed_only, 'managed_only') : false;
  if (managedOnly && !isPlanner(me)) fail(403, 'planner role required');
  let rows = STATE.tasks;
  if (managedOnly && !isAdmin(me)) rows = rows.filter((task) => canManageTask(me, task));
  let out = rows.map((task) => taskRow(task));
  if (readyOnly) out = out.filter((row) => row.solvability.ready_open_nodes > 0);
  return send(ctx, 200, out);
}

const CREATE_TASK_KEYS = ['module_name', 'frozen_statement', 'imports', 'task_id', 'root_node_id', 'child_specs', 'glue_proof', 'helpers', 'allowed_imports', 'shared_prelude', 'owner_planner', 'co_planners', 'priority', 'tags', 'dispatch_enabled', 'glue_helpers', 'catalogue_paused', 'overlay_pins', 'shared_child_ids'];

function createTask(ctx, { catalogue }) {
  const me = catalogue ? requireAdmin(ctx) : requirePlanner(ctx);
  if (!catalogue && !isAdmin(me) && !STATE.plannerCanCreate.value) fail(403, 'planner task creation is disabled on this Host');
  const body = ctx.body;
  rejectUnknown(body, CREATE_TASK_KEYS);
  const moduleName = reqString(body, 'module_name', { max: 256 });
  if (!MODULE_RE.test(moduleName)) fail(400, 'invalid module_name');
  const frozen = reqString(body, 'frozen_statement', { max: 65536 });
  let taskId = optString(body, 'task_id', { max: 128 });
  if (taskId === null) {
    taskId = catalogue ? `L-gap-${String(STATE.nextTaskSerial).padStart(3, '0')}` : `task_${sha256(`task/${STATE.nextTaskSerial}`).slice(0, 32)}`;
    STATE.nextTaskSerial += 1;
  }
  if (!ID_RE.test(taskId)) fail(400, 'invalid task_id');
  if (catalogue && !isGoldbachGapId(taskId)) fail(400, 'catalogue tasks require a Goldbach gap id (L-<slug>)');
  if (findTask(taskId)) fail(409, `task ${taskId} already exists`);
  const rootId = optString(body, 'root_node_id', { max: 128 }) ?? `root_${sha256(`root/${taskId}`).slice(0, 32)}`;
  if (!ID_RE.test(rootId)) fail(400, 'invalid root_node_id');
  if (Array.isArray(body.shared_child_ids) && body.shared_child_ids.length) fail(400, 'a new task has no existing nodes to use as shared children');
  if (typeof body.helpers === 'string' && body.helpers.trim() && body.glue_proof == null) fail(400, 'initial helpers require a glue proof');
  if (body.priority === null) fail(400, 'priority must be an integer from 1 to 100');
  const priority = optInt(body, 'priority', { min: 1, max: 100 }) ?? 10;
  const dispatchEnabled = optBool(body, 'dispatch_enabled') ?? true;
  const tags = optStringList(body, 'tags') ?? [];
  const paused = optBool(body, 'catalogue_paused');
  if (paused !== null && !isAdmin(me)) fail(403, 'catalogue policy requires an admin');
  if (paused && !isGoldbachGapId(taskId)) fail(400, 'catalogue_paused only applies to Goldbach gap tasks');
  let childSpecs = [];
  if (body.child_specs != null) {
    if (!Array.isArray(body.child_specs) || body.child_specs.length < 1 || body.child_specs.length > 8) fail(400, 'child_specs must be a list of 1 to 8 children');
    childSpecs = body.child_specs.map((spec) => {
      if (!isObj(spec)) fail(400, 'child_specs entries must be objects');
      const nodeId = reqString(spec, 'node_id', { max: 128 });
      if (!ID_RE.test(nodeId)) fail(400, 'invalid child node_id');
      return { node_id: nodeId, statement: reqString(spec, 'statement', { max: 65536 }) };
    });
    if (typeof body.glue_proof !== 'string' || !body.glue_proof.trim()) fail(400, 'decomposed task creation requires glue_proof');
  }
  const task = {
    seed: 1000 + STATE.nextTaskSerial,
    task_id: taskId,
    module_name: moduleName,
    status: 'ACTIVE',
    backend: 'mock',
    owner_planner: body.owner_planner !== undefined ? optString(body, 'owner_planner', { max: 64 }) : isAdmin(me) ? null : me.member_id,
    co_planners: optStringList(body, 'co_planners') ?? [],
    priority,
    dispatch_enabled: dispatchEnabled,
    tags: [...new Set(tags.filter((tag) => tag !== CATALOGUE_PAUSE_TAG)), ...(paused ? [CATALOGUE_PAUSE_TAG] : [])],
    frozen_statement: frozen,
    shared_prelude: optString(body, 'shared_prelude', { max: 65536 }) ?? '',
    imports: optStringList(body, 'imports') ?? [],
    allowed_imports: optStringList(body, 'allowed_imports') ?? ['Mathlib'],
    merge_version: 0,
    created_at: now(),
    solvability: { ready: true, tags: ['新建任务'], failure_history: null },
  };
  STATE.nextTaskSerial += 1;
  const nodes = [baseNode({ node_id: rootId, status: childSpecs.length ? 'DECOMPOSED' : 'OPEN', statement: frozen, difficulty: 'hard', glue_check: childSpecs.length ? 'MOCK_CHECKED' : null, leaf_check: childSpecs.length ? null : 'UNVERIFIED' })];
  for (const spec of childSpecs) nodes.push(baseNode({ node_id: spec.node_id, parent_node_id: rootId, statement: spec.statement }));
  STATE.nodes[taskId] = nodes;
  STATE.runtime[taskId] = { exploration: { enabled: false, max_active: 0, drafts_used: 0, draft_limit: null, pending_decisions: 0 }, pending_proposals: [], recent_notes: [], verifications: [] };
  STATE.tasks.push(task);
  return send(ctx, 201, taskOverview(task, me));
}

function getNodeDetail(ctx) {
  requireTasksRead(ctx);
  const [task_id, node_id] = ctx.params;
  const node = requireNode(requireTask(task_id), node_id);
  return send(ctx, 200, {
    task_id, node_id, status: node.status, version: node.version, imports: node.imports ?? [],
    planner_guidance: node.planner_guidance ?? '', pause_reason: node.pause_reason ?? '',
    pause_category: node.pause_category ?? '',
    verified_body: node.status === 'VERIFIED' ? node.verified_body ?? null : null,
    verified_helpers: node.status === 'VERIFIED' ? node.verified_helpers ?? null : null,
  });
}

function getTaskOverview(ctx) {
  const me = requireTasksRead(ctx);
  const task = taskOverview(requireTask(ctx.params[0]), me);
  if (ctx.url.searchParams.get('include_proofs') === '0') delete task.merged_source;
  return send(ctx, 200, task);
}

function getMerged(ctx) {
  const me = requireTasksRead(ctx);
  const task = requireTask(ctx.params[0]);
  if (!isPlanner(me)) fail(403, '只有 Planner 或管理员可以查看合并证明');
  return send(ctx, 200, { status: task.status, merged_source: mergedSource(task), merge_error: null, merge_version: task.merge_version });
}

function getCredits(ctx) {
  requireTasksRead(ctx);
  requireTask(ctx.params[0]);
  // Credits are an explicit public attribution surface. Keep the public cluster
  // snapshot's member redaction intact while returning the mock contributors here.
  return send(ctx, 200, {
    members: mockLeaderboardMembers().slice(0, 5),
    attribution_markdown: '# 贡献鸣谢\n\n- ada · 17 个叶子\n- bob · 12 个叶子\n- lin · 9 个叶子',
  });
}

function getVerifications(ctx) {
  requireTasksRead(ctx);
  const task = requireTask(ctx.params[0]);
  return send(ctx, 200, runtimeFor(task).verifications);
}

function getNotes(ctx) {
  requireTasksRead(ctx);
  return send(ctx, 200, runtimeFor(requireTask(ctx.params[0])).recent_notes);
}

function postNote(ctx) {
  const me = requireAuth(ctx, '缺少 Bearer 令牌');
  if (isVerifierOnly(me)) fail(403, 'verifier role restricted to worker endpoints');
  const task = requireTask(ctx.params[0]);
  const body = ctx.body;
  rejectUnknown(body, ['kind', 'content', 'node_id']);
  const kind = optString(body, 'kind', { max: 64 }) ?? 'proof_idea';
  if (!NOTE_KINDS.includes(kind)) fail(400, `kind must be one of ${NOTE_KINDS.join(', ')}`);
  if (kind === 'planner_broadcast' && !isPlanner(me)) fail(403, 'planner role required for planner_broadcast');
  const content = reqString(body, 'content', { max: 8192 });
  const nodeId = optString(body, 'node_id', { max: 128 });
  if (nodeId && !nodesFor(task).some((node) => node.node_id === nodeId)) fail(400, `unknown node_id ${nodeId}`);
  const runtime = runtimeFor(task);
  const note = {
    note_id: `note_${STATE.nextNoteId++}`,
    kind,
    authority: isPlanner(me) ? 'planner' : 'member',
    author_role: me.role,
    author_member: me.member_id,
    content,
    task_id: task.task_id,
    node_id: nodeId || null,
    created_at: now(),
  };
  runtime.recent_notes.unshift(note);
  return send(ctx, 200, { ok: true, note_id: note.note_id, note });
}

function getExplorations(ctx) {
  requireTasksRead(ctx);
  const task = requireTask(ctx.params[0]);
  const query = Object.fromEntries(queryPairs(ctx.url));
  const intParam = (key, fallback, { min = 0, max = 2 ** 53 } = {}) => {
    if (query[key] === undefined) return fallback;
    if (!/^\d+$/.test(query[key]) || Number(query[key]) < min || Number(query[key]) > max) fail(400, `${key} must be an integer from ${min} to ${max}`);
    return Number(query[key]);
  };
  const workFilter = query.work_id !== undefined ? intParam('work_id', 0) : null;
  const sinceId = intParam('since_id', 0);
  const afterWorkId = intParam('after_work_id', 0);
  const limit = intParam('limit', 50, { min: 1, max: 200 });
  const decisionsOnly = query.decisions_only !== undefined ? parseBoolParam(query.decisions_only, 'decisions_only') : false;
  const { orders, events, decisions } = STATE.explorations;
  const taskOrderIds = new Set(orders.filter((order) => order.task_id === task.task_id).map((order) => order.work_id));
  const taskOrders = orders.filter((order) => order.task_id === task.task_id && (workFilter === null || order.work_id === workFilter) && order.work_id > afterWorkId).slice(0, limit);
  const taskEvents = events.filter((event) => taskOrderIds.has(event.work_id) && (workFilter === null || event.work_id === workFilter) && event.event_id > sinceId).slice(0, limit);
  const taskDecisions = decisions.filter((decision) => decision.task_id === task.task_id && !decision.resolved_by && (decision.first_event || 0) > sinceId).slice(0, limit);
  return send(ctx, 200, {
    untrusted_data_delimiter: 'untrusted_peer_data',
    orders: decisionsOnly ? [] : taskOrders,
    events: decisionsOnly ? [] : taskEvents,
    decisions: decisionsOnly ? taskDecisions : [],
  });
}

function addChildren(task, target, specs, keepChildren = []) {
  const nodes = nodesFor(task);
  for (const node of nodes) {
    if (node.parent_node_id === target.node_id && !keepChildren.includes(node.node_id) && node.status !== 'PRUNED') node.status = 'PRUNED';
  }
  const created = [];
  for (const spec of specs) {
    if (nodes.some((node) => node.node_id === spec.node_id)) fail(409, `node ${spec.node_id} already exists`);
    const node = baseNode({ node_id: spec.node_id, parent_node_id: target.node_id, statement: spec.statement, hypothesis_changes: spec.hypothesis_changes || [] });
    nodes.push(node);
    created.push(node.node_id);
  }
  target.status = 'DECOMPOSED';
  target.version += 1;
  target.glue_check = 'MOCK_CHECKED';
  target.leaf_check = null;
  target.claimed_by = null;
  target.lease_expires_at = null;
  return created;
}

function postNodeAction(ctx) {
  const [taskId, nodeId, action] = ctx.params;
  const task = requireTask(taskId);
  const me = requireManage(ctx, task);
  const node = requireNode(task, nodeId);
  const body = ctx.body;
  if (action === 'guidance') {
    rejectUnknown(body, ['guidance', 'expected']);
    if (body.expected && (body.expected.version !== node.version ||
        body.expected.planner_guidance !== (node.planner_guidance ?? ''))) fail(409, 'node guidance changed');
    const guidance = reqString(body, 'guidance', { max: 4096, allowEmpty: true });
    node.planner_guidance = guidance.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '');
    return send(ctx, 200, { node_id: node.node_id, planner_guidance: node.planner_guidance });
  }
  if (action === 'routing') {
    rejectUnknown(body, ['difficulty', 'min_tier', 'preferred_tier']);
    const difficulty = optString(body, 'difficulty', { max: 16 });
    if (difficulty !== null && !NODE_DIFFICULTIES.includes(difficulty)) fail(400, `difficulty must be one of ${NODE_DIFFICULTIES.join(', ')}`);
    const tierPatch = (key) => {
      if (!(key in body)) return undefined;
      if (body[key] === null || body[key] === '') return null;
      if (typeof body[key] !== 'string') fail(400, `${key} must be a string or null`);
      if (!NODE_TIERS.includes(body[key])) fail(400, `${key} must be one of ${NODE_TIERS.join(', ')}`);
      return body[key];
    };
    const minTier = tierPatch('min_tier');
    const preferredTier = tierPatch('preferred_tier');
    if (difficulty !== null) node.difficulty = difficulty;
    if (minTier !== undefined) node.min_tier = minTier;
    if (preferredTier !== undefined) node.preferred_tier = preferredTier;
    return send(ctx, 200, { node_id: node.node_id, difficulty: node.difficulty, min_tier: node.min_tier, preferred_tier: node.preferred_tier });
  }
  if (action === 'release') {
    rejectUnknown(body, ['reason']);
    const reason = optString(body, 'reason', { max: 4096 }) ?? '';
    if (node.status !== 'LEASED') fail(400, 'node is not leased');
    node.status = 'OPEN';
    node.claimed_by = null;
    node.lease_expires_at = null;
    for (const rows of Object.values(STATE.agents)) for (const row of rows) if (row.node_id === node.node_id) row.node_id = null;
    return send(ctx, 200, { node_id: node.node_id, status: 'OPEN', released: true, reason });
  }
  if (action === 'replan') {
    rejectUnknown(body, ['new_statement', 'child_specs', 'glue_proof', 'glue_helpers', 'proof_body', 'proof_helpers', 'imports', 'keep_children', 'shared_child_ids', 'contributor', 'model_id', 'model_family', 'harness', 'harness_version', 'tokens_used', 'input_tokens', 'output_tokens']);
    if (!['OPEN', 'LEASED', 'NEEDS_REPLAN', 'DECOMPOSED'].includes(node.status)) fail(400, `cannot replan a ${node.status} node`);
    const newStatement = optString(body, 'new_statement', { max: 65536 });
    const proofBody = optString(body, 'proof_body', { max: 262144 });
    if (body.child_specs != null) {
      if (!Array.isArray(body.child_specs) || body.child_specs.length > 8) fail(400, 'child_specs must be a list of up to 8 children');
      const keep = optStringList(body, 'keep_children') ?? [];
      if (body.child_specs.length + keep.length < 1) fail(400, 'replan requires at least one retained or new child');
      if (typeof body.glue_proof !== 'string' || !body.glue_proof.trim()) fail(400, 'child_specs require glue_proof');
      const specs = body.child_specs.map((spec) => {
        if (!isObj(spec)) fail(400, 'child_specs entries must be objects');
        const id = reqString(spec, 'node_id', { max: 128 });
        if (!ID_RE.test(id)) fail(400, 'invalid child node_id');
        return { node_id: id, statement: reqString(spec, 'statement', { max: 65536 }) };
      });
      if (newStatement !== null) node.statement = newStatement;
      const created = addChildren(task, node, specs, keep);
      return send(ctx, 200, { node_id: node.node_id, status: node.status, version: node.version, children: created, kept_children: keep });
    }
    if (proofBody !== null) {
      if (!proofBody.trim()) fail(400, 'proof_body must not be empty');
      if (newStatement !== null) node.statement = newStatement;
      node.status = 'VERIFIED';
      node.leaf_check = 'MOCK_CHECKED';
      node.contributor = me.member_id;
      node.version += 1;
      node.claimed_by = null;
      node.lease_expires_at = null;
      return send(ctx, 200, { node_id: node.node_id, status: node.status, version: node.version, children: [] });
    }
    if (newStatement === null || !newStatement.trim()) fail(400, 'replan requires new_statement, child_specs or proof_body');
    node.statement = newStatement;
    node.status = 'OPEN';
    node.version += 1;
    node.claimed_by = null;
    node.lease_expires_at = null;
    node.leaf_check = 'UNVERIFIED';
    return send(ctx, 200, { node_id: node.node_id, status: node.status, version: node.version, children: [] });
  }
  /* review-count-counterexample */
  rejectUnknown(body, ['failure_id', 'decision', 'review_note']);
  const failureId = optInt(body, 'failure_id', { min: 0, max: 2 ** 53 - 1 });
  if (failureId === null) fail(400, 'failure_id must be an integer');
  const decision = reqString(body, 'decision', { max: 16 });
  if (!['confirm', 'dismiss'].includes(decision)) fail(400, 'decision must be confirm or dismiss');
  const note = reqString(body, 'review_note', { max: 2048, allowEmpty: true }).trim();
  if (!note) fail(400, 'review_note must describe the reproduction or reason for dismissal');
  const evidence = node.count_counterexamples.find((item) => item.failure_id === failureId);
  if (!evidence || node.status === 'PRUNED') fail(400, 'counterexample is not for the current active node version');
  const disposition = decision === 'confirm' ? 'CONFIRMED' : 'DISMISSED';
  if (evidence.disposition === 'PENDING') {
    if (decision === 'confirm') {
      if (!['OPEN', 'LEASED', 'NEEDS_REPLAN'].includes(node.status)) fail(400, 'confirmation requires an unresolved leaf');
      node.status = 'NEEDS_REPLAN';
      node.claimed_by = null;
      node.lease_expires_at = null;
    }
    Object.assign(evidence, { disposition, review_note: note, reviewed_by: me.member_id || me.role, reviewed_at: now() });
  } else if (evidence.disposition !== disposition) {
    fail(400, 'counterexample was already reviewed');
  }
  return send(ctx, 200, { node_id: node.node_id, version: node.version, failure_id: failureId, disposition, status: node.status });
}

function postProposalReview(ctx) {
  const [taskId, proposalId] = ctx.params;
  const task = requireTask(taskId);
  const me = requireManage(ctx, task);
  if (MOCK_REPLAN_APPROVAL === 'host' && !isAdmin(me)) fail(403, 'replan review requires an admin or the host planner');
  const body = ctx.body;
  rejectUnknown(body, ['decision', 'review_note', 'small_case', 'counterexample']);
  const decision = reqString(body, 'decision', { max: 16 });
  if (!['approve', 'reject'].includes(decision)) fail(400, 'decision must be approve or reject');
  const reviewNote = optString(body, 'review_note', { max: 2048 }) ?? '';
  optString(body, 'small_case', { max: 2048 });
  optString(body, 'counterexample', { max: 2048 });
  if (decision === 'reject' && !reviewNote.trim()) fail(400, 'review_note is required to reject a proposal');
  const runtime = runtimeFor(task);
  const proposal = runtime.pending_proposals.find((item) => item.proposal_id === proposalId);
  if (!proposal) fail(404, 'not found');
  let children = [];
  if (decision === 'approve') {
    const target = requireNode(task, proposal.target_node_id);
    children = addChildren(task, target, proposal.child_specs, proposal.keep_children);
  }
  runtime.pending_proposals = runtime.pending_proposals.filter((item) => item.proposal_id !== proposalId);
  return send(ctx, 200, {
    proposal_id: proposalId,
    task_id: task.task_id,
    target_node_id: proposal.target_node_id,
    status: decision === 'approve' ? 'APPROVED' : 'REJECTED',
    decision,
    reviewed_by: me.member_id || me.role,
    review_note: reviewNote,
    reviewed_at: now(),
    children,
  });
}

const POLICY_KEYS = ['priority', 'tags', 'co_planners', 'dispatch_enabled', 'owner_planner', 'exploration_enabled', 'exploration_active_limit', 'exploration_draft_limit', 'catalogue_paused', 'expected_tags'];

function applyTagUpdate(task, me, { tags, expectedTags, paused }) {
  if (expectedTags !== undefined && expectedTags !== null) {
    if (tags === null) fail(400, 'expected_tags requires a tag update');
    const current = visibleTags(task);
    if (JSON.stringify([...expectedTags].sort()) !== JSON.stringify([...current].sort())) fail(409, 'task tags changed; reload and retry');
  }
  let isPaused = cataloguePaused(task);
  if (paused !== null) {
    if (!isAdmin(me)) fail(403, 'catalogue policy requires an admin');
    if (!isGoldbachGapId(task.task_id)) fail(400, 'catalogue_paused only applies to Goldbach gap tasks');
    isPaused = paused;
  }
  const source = tags ?? visibleTags(task);
  task.tags = [...new Set(source.map((tag) => tag.trim()).filter((tag) => tag && tag !== CATALOGUE_PAUSE_TAG)), ...(isPaused ? [CATALOGUE_PAUSE_TAG] : [])];
}

function postPolicy(ctx) {
  const task = requireTask(ctx.params[0]);
  const me = requireManage(ctx, task);
  const body = ctx.body;
  rejectUnknown(body, POLICY_KEYS);
  const priority = optInt(body, 'priority', { min: 1, max: 100 });
  const tags = optStringList(body, 'tags');
  if (body.expected_tags !== undefined && !Array.isArray(body.expected_tags)) fail(400, 'expected_tags requires a tag update');
  const expectedTags = optStringList(body, 'expected_tags');
  const coPlanners = optStringList(body, 'co_planners');
  const dispatchEnabled = optBool(body, 'dispatch_enabled');
  if ('owner_planner' in body && body.owner_planner !== null && typeof body.owner_planner !== 'string') fail(400, 'owner_planner must be a string or null');
  const explorationEnabled = optBool(body, 'exploration_enabled');
  const activeLimit = optInt(body, 'exploration_active_limit', { min: 0, max: 20 });
  if ('exploration_draft_limit' in body && body.exploration_draft_limit !== null) optInt(body, 'exploration_draft_limit', { min: 0, max: 1000 });
  const paused = optBool(body, 'catalogue_paused');
  applyTagUpdate(task, me, { tags, expectedTags: body.expected_tags === undefined ? undefined : expectedTags, paused });
  if (priority !== null) task.priority = priority;
  if (coPlanners !== null) task.co_planners = coPlanners;
  if (dispatchEnabled !== null) task.dispatch_enabled = dispatchEnabled;
  if ('owner_planner' in body) task.owner_planner = body.owner_planner;
  const runtime = runtimeFor(task);
  if (explorationEnabled !== null) runtime.exploration = { ...runtime.exploration, enabled: explorationEnabled };
  if (activeLimit !== null) runtime.exploration = { ...runtime.exploration, max_active: activeLimit };
  if ('exploration_draft_limit' in body) runtime.exploration = { ...runtime.exploration, draft_limit: body.exploration_draft_limit };
  return send(ctx, 200, taskMetadata(task));
}

/* --------------------------------- agents ------------------------------- */

function getAgents(ctx) {
  const me = requireMember(ctx);
  const raw = ctx.url.searchParams.get('activity');
  const activity = raw !== null && ['1', 'true', 'yes'].includes(raw);
  return send(ctx, 200, agentsSnapshot(me.member_id, activity));
}

function postAgents(ctx) {
  const me = requireMember(ctx);
  const body = ctx.body;
  rejectUnknown(body, ['count', 'stop']);
  const hasCount = body.count !== undefined && body.count !== null;
  const hasStop = body.stop !== undefined && body.stop !== null;
  if (hasCount === hasStop) fail(400, 'expected count or a list of slots to stop');
  const rows = agentRows(me.member_id);
  if (hasCount) {
    if (!Number.isInteger(body.count) || body.count < 0 || body.count > PROVER_MAX_INSTANCES) fail(400, `count must be an integer from 0 to ${PROVER_MAX_INSTANCES}`);
    for (let slot = 1; slot <= body.count; slot += 1) {
      let row = rows.find((item) => item.slot === slot);
      if (!row) {
        row = { slot, agent_id: agentId(me.member_id, slot), enabled: true, session: null, last_seen_at: null, node_id: null, solved_hour: 0 };
        rows.push(row);
      }
      row.enabled = true;
    }
    for (const row of rows) if (row.slot > body.count) row.enabled = false;
  } else {
    if (!Array.isArray(body.stop) || body.stop.length < 1 || body.stop.length > PROVER_MAX_INSTANCES) fail(400, 'expected count or a list of slots to stop');
    for (const slot of body.stop) {
      if (!Number.isInteger(slot) || slot < 1 || slot > PROVER_MAX_INSTANCES) fail(400, `slot must be an integer from 1 to ${PROVER_MAX_INSTANCES}`);
      if (!rows.some((row) => row.slot === slot)) fail(400, `unknown slot ${slot}`);
    }
    for (const row of rows) if (body.stop.includes(row.slot)) row.enabled = false;
  }
  return send(ctx, 200, agentsSnapshot(me.member_id, false));
}

function postAgentsRevoke(ctx) {
  const me = requireMember(ctx);
  const body = ctx.body;
  rejectUnknown(body, ['agent_id', 'access_id']);
  const agent = reqString(body, 'agent_id', { max: 256, allowEmpty: true });
  const access = reqString(body, 'access_id', { max: 256, allowEmpty: true });
  if (!agent || !access) fail(400, 'expected agent_id and access_id');
  const row = agentRows(me.member_id).find((item) => item.agent_id === agent);
  if (!row) fail(404, 'not found');
  if (!row.session || sha256(row.session) !== access) fail(409, '节点会话已变化，请刷新后重试');
  row.session = null;
  row.lag = null;
  row.node_id = null;
  row.last_seen_at = now();
  return send(ctx, 200, agentsSnapshot(me.member_id, true));
}

/* -------------------------------- account ------------------------------- */

function postAccount(ctx) {
  const body = ctx.body;
  /* Host `GitHubAccountService::account_read` answers 403 `GitHub session
     expired` for an absent/invalid/expired Web session (`pm-service/src/account/mod.rs`),
     not 401. `mock_logout` is the mock's signed-out simulation. */
  if (body.mock_logout) fail(403, 'GitHub session expired');
  rejectUnknown(body, ['revoke_device', 'mock_logout']);
  if (body.revoke_device !== undefined) {
    const deviceId = Number(body.revoke_device);
    if (!Number.isInteger(deviceId)) fail(400, 'revoke_device must be a device id');
    if (!STATE.account.devices.some((device) => device.id === deviceId)) fail(404, 'not found');
    STATE.account.devices = STATE.account.devices.filter((device) => device.id !== deviceId);
  }
  /* The mock always simulates an active GitHub session; send {mock_logout:true} to
     exercise the signed-out state. */
  return send(ctx, 200, accountPayload(), { 'Set-Cookie': 'pm_github_mock=1; Path=/; Max-Age=3600; SameSite=Lax' });
}

/* --------------------------------- admin -------------------------------- */

function getAdminOverview(ctx) {
  const me = requireAdmin(ctx);
  return send(ctx, 200, adminOverview(me));
}

function findNodeById(nodeId) {
  for (const task of STATE.tasks) {
    const node = nodesFor(task).find((item) => item.node_id === nodeId);
    if (node) return { task, node };
  }
  return null;
}

function nodeAttribution(task, node) {
  const contributor = node.contributor ?? null;
  return {
    node_id: node.node_id,
    task_id: task.task_id,
    status: node.status,
    difficulty: node.difficulty,
    contributor,
    canonical_member: contributor ? contributor.split(':')[0] : null,
  };
}

/** `pm-service/src/account/admin.rs::validate_correction` + `normalize_harness`. */
function validateContributorCorrection(body) {
  if (typeof body.contributor !== 'string' || typeof body.reason !== 'string') fail(400, 'invalid_json');
  if ('expected_contributor' in body && body.expected_contributor !== null
    && typeof body.expected_contributor !== 'string') fail(400, 'invalid_json');
  const contributor = body.contributor.trim();
  const pieces = contributor.split(':');
  const member = pieces[0];
  const harness = pieces.length > 1 ? pieces[1] : null;
  const harnessOk = harness === null
    || (pieces.length === 2
      && Buffer.byteLength(harness, 'utf8') <= 64
      && !/[\x00-\x1f\x7f]/.test(harness)
      && /^[A-Za-z0-9][A-Za-z0-9 ._:/+-]*$/.test(harness));
  if (/\s/.test(contributor) || !MEMBER_ID_RE.test(member) || !harnessOk) fail(400, 'invalid_contributor');
  const reason = body.reason.trim();
  if (!reason || [...reason].length > 1000 || reason.includes('\0')) fail(400, 'invalid_reason');
  if (containsProofMeshSecret(contributor) || containsProofMeshSecret(reason)) {
    fail(400, 'submitted data contains a ProofMesh credential');
  }
  return { contributor, reason };
}

function getAdminNode(ctx) {
  requireAdmin(ctx);
  const nodeId = ctx.params[0];
  const found = findNodeById(nodeId);
  if (!found) fail(404, 'node_not_found');
  const history = (STATE.nodeHistory[nodeId] || [])
    .slice().sort((a, b) => b.id - a.id).slice(0, 10);
  return send(ctx, 200, { ...nodeAttribution(found.task, found.node), history });
}

function postAdminNodeContributor(ctx) {
  const me = requireAdmin(ctx);
  const nodeId = ctx.params[0];
  /* `ContributorCorrection` is `#[serde(deny_unknown_fields)]` on the Host. */
  rejectUnknown(ctx.body, ['contributor', 'reason', 'expected_contributor']);
  const input = validateContributorCorrection(ctx.body);
  const found = findNodeById(nodeId);
  if (!found) fail(404, 'node_not_found');
  const node = found.node;
  if (!['VERIFIED', 'DECOMPOSED'].includes(node.status)) fail(409, 'node_not_attributable');
  const oldContributor = node.contributor ?? null;
  /* Absent `expected_contributor` = unconditional; explicit null compares with NULL. */
  if ('expected_contributor' in ctx.body && ctx.body.expected_contributor !== oldContributor) {
    fail(409, 'contributor_changed');
  }
  let auditId = null;
  if (oldContributor !== input.contributor) {
    node.contributor = input.contributor;
    auditId = STATE.nextAuditId++;
    (STATE.nodeHistory[nodeId] ??= []).push({
      id: auditId,
      actor: me.member_id,
      old_contributor: oldContributor,
      new_contributor: input.contributor,
      reason: input.reason,
      at: now(),
    });
  }
  return send(ctx, 200, {
    ...nodeAttribution(found.task, node),
    changed: auditId !== null,
    old_contributor: oldContributor,
    new_contributor: input.contributor,
    audit_id: auditId,
  });
}

function postMaintenance(ctx) {
  requireAdmin(ctx);
  rejectUnknown(ctx.body, ['enabled']);
  if (typeof ctx.body.enabled !== 'boolean') fail(400, 'invalid_json');
  STATE.maintenance = { enabled: ctx.body.enabled, updated_at: now() };
  return send(ctx, 200, { ...STATE.maintenance });
}

function postReload(ctx) {
  requireAdmin(ctx);
  return send(ctx, 501, {
    error: 'reload_not_supported',
    message: 'pm-host does not support hot configuration reload; restart the service to apply environment changes',
  });
}

function staticTokenRecords() {
  return Object.values(TOKENS).map((item) => ({ token_id: null, token_hint: 'static', member_id: item.member_id, role: item.role, roles: [...item.roles].sort(), created_at: null, revoked_at: null, last_used_at: null, active: true, source: 'static' }));
}

function getTokens(ctx) {
  requireAdmin(ctx);
  return send(ctx, 200, [...STATE.tokens, ...staticTokenRecords()]);
}

function requireToken(tokenId) {
  const record = STATE.tokens.find((item) => item.token_id === tokenId);
  if (!record) fail(404, 'not found');
  return record;
}

function postTokenRevoke(ctx) {
  requireAdmin(ctx);
  const record = requireToken(ctx.params[0]);
  if (!record.revoked_at) record.revoked_at = now();
  record.active = false;
  return send(ctx, 200, record);
}

function postTokenTrust(ctx) {
  requireAdmin(ctx);
  rejectUnknown(ctx.body, ['trusted']);
  if (typeof ctx.body.trusted !== 'boolean') fail(400, 'invalid_json');
  const record = requireToken(ctx.params[0]);
  if (!record.active) fail(400, 'cannot change trust on a revoked token');
  if (!record.roles.some((role) => VERIFIER_ROLES.has(role))) fail(400, 'only verifier tokens can be trusted');
  record.roles = ctx.body.trusted
    ? [...new Set([...record.roles, 'trusted_verifier'])]
    : record.roles.filter((role) => role !== 'trusted_verifier');
  if (!record.roles.length) record.roles = ['verifier'];
  return send(ctx, 200, record);
}

function postNotice(ctx) {
  const me = requireAdmin(ctx);
  const body = ctx.body;
  rejectUnknown(body, ['request_key', 'body', 'audience', 'level', 'public', 'action', 'task_id', 'starts_at', 'expires_at', 'deadline']);
  if (typeof body.request_key !== 'string' || typeof body.body !== 'string') fail(400, 'invalid_json');
  const requestKey = body.request_key;
  if (!requestKey || [...requestKey].length > 128) fail(400, 'expected request_key of 1–128 characters');
  if (!body.body.trim() || [...body.body].length > 4096) fail(400, 'expected notice text of 1–4096 characters');
  const audience = body.audience ?? 'agent';
  const level = body.level ?? 'info';
  const isPublic = body.public ?? false;
  const action = body.action ?? 'inform';
  if (typeof audience !== 'string' || typeof level !== 'string' || typeof isPublic !== 'boolean' || typeof action !== 'string') fail(400, 'invalid_json');
  if (!['human', 'agent'].includes(audience) || !['info', 'warning', 'critical'].includes(level)) fail(400, 'unknown audience or level');
  if (isPublic && audience !== 'human') fail(400, 'only human notices may be public');
  if (!['inform', 'normal', 'pause', 'focus'].includes(action) || (action !== 'inform' && audience !== 'agent')) fail(400, 'invalid scheduling action');
  const taskId = optString(body, 'task_id', { max: 128 });
  if ((taskId !== null) !== (action === 'focus')) fail(400, 'focus requires a target task');
  if (taskId !== null) requireTask(taskId);
  const stamp = (key) => {
    if (body[key] === undefined || body[key] === null) return null;
    if (typeof body[key] !== 'number' || !Number.isFinite(body[key]) || Math.abs(body[key]) >= 1e15) fail(400, 'expected finite Unix time');
    return body[key];
  };
  const startsAt = stamp('starts_at') ?? now();
  const expiresAt = stamp('expires_at');
  const deadline = stamp('deadline');
  if (expiresAt !== null && expiresAt <= startsAt) fail(400, 'invalid notice time window');
  const existing = STATE.notices.find((notice) => notice.request_key === requestKey && notice.publisher === (me.member_id || 'host'));
  const view = (notice) => ({ id: notice.id, publisher: notice.publisher, request_key: notice.request_key, audience: notice.audience, body: notice.body, level: notice.level, public: notice.public, action: notice.action, task_id: notice.task_id, created_at: notice.created_at, starts_at: notice.starts_at, expires_at: notice.expires_at, deadline: notice.deadline });
  if (existing) return send(ctx, 200, view(existing));
  const notice = {
    id: STATE.nextNoticeId++,
    publisher: me.member_id || 'host',
    request_key: requestKey,
    audience,
    body: body.body,
    level,
    public: isPublic,
    action,
    task_id: taskId,
    created_at: now(),
    starts_at: startsAt,
    expires_at: expiresAt,
    deadline,
    delivered: 0,
    acknowledged: 0,
    revoked_at: null,
    read_by: [],
  };
  STATE.notices.push(notice);
  if (action !== 'inform') {
    STATE.schedule = { generation: STATE.schedule.generation + 1, mode: action, task_id: taskId, deadline, body: notice.body, starts_at: startsAt, expires_at: expiresAt, notice_id: notice.id };
  }
  return send(ctx, 200, view(notice));
}

function postNoticeRevoke(ctx) {
  requireAdmin(ctx);
  rejectUnknown(ctx.body, ['notice_id']);
  if (!Number.isInteger(ctx.body.notice_id)) fail(400, 'invalid_json');
  const noticeId = ctx.body.notice_id;
  if (noticeId <= 0) fail(400, 'invalid notice ID');
  const notice = STATE.notices.find((item) => item.id === noticeId);
  if (!notice) fail(404, 'not found');
  if (['pause', 'focus'].includes(notice.action) && STATE.schedule.mode === notice.action && (STATE.schedule.notice_id ?? 5) === noticeId) {
    fail(400, 'publish a normal generation to resume dispatch');
  }
  if (!notice.revoked_at) notice.revoked_at = now();
  return send(ctx, 200, { revoked: noticeId });
}

function getSettings(ctx) {
  requireAdmin(ctx);
  return send(ctx, 200, { planner_can_create_tasks: { ...STATE.plannerCanCreate } });
}

function postSettings(ctx) {
  requireAdmin(ctx);
  const body = ctx.body;
  if (body.key === 'planner_can_create_tasks') {
    /* Rust operator control: {key, expected: <version>, value: bool|null}. */
    rejectUnknown(body, ['key', 'expected', 'value']);
    if (!Number.isInteger(body.expected) || !('value' in body)) fail(400, 'invalid_json');
    if (body.expected < 0) fail(400, 'unknown operator setting or invalid version');
    if (body.value !== null && typeof body.value !== 'boolean') fail(400, 'planner_can_create_tasks requires a boolean');
    const current = STATE.plannerCanCreate;
    if (body.value === null && current.version === body.expected && !current.overridden) return send(ctx, 200, { ...current });
    if (current.version !== body.expected) fail(409, 'setting changed; reload and retry');
    STATE.plannerCanCreate = { value: body.value ?? current.startup, startup: current.startup, overridden: body.value !== null, version: current.version + 1 };
    return send(ctx, 200, { ...STATE.plannerCanCreate });
  }
  /* Python Host controls (admin overview config.controls) + goldbach_focus. */
  rejectUnknown(body, ['key', 'expected', 'value']);
  if (typeof body.key !== 'string') fail(400, 'key must be a string');
  if (body.key === 'goldbach_focus') {
    if (body.expected !== undefined && JSON.stringify(body.expected) !== JSON.stringify(STATE.goldbach)) fail(409, '攻关配置已更新，请重新载入后再保存');
    if (body.value === null || body.value === undefined) {
      STATE.goldbach = { enabled: true, focus_limit: 3, mode: 'auto', task_ids: [] };
      return send(ctx, 200, { ok: true, value: STATE.goldbach });
    }
    const value = body.value;
    if (!isObj(value) || typeof value.enabled !== 'boolean' || !['auto', 'manual'].includes(value.mode)) fail(400, '无效的攻关开关或选题方式');
    if (!Number.isInteger(value.focus_limit) || value.focus_limit < 1 || value.focus_limit > 100) fail(400, '同时攻关题数应为 1 到 100 的整数');
    if (!Array.isArray(value.task_ids) || value.task_ids.some((id) => typeof id !== 'string')) fail(400, '请填写有效的 Goldbach 题号');
    if (new Set(value.task_ids).size !== value.task_ids.length) fail(400, '请填写不重复的候选题号');
    const allowed = new Set([...goldbachCandidates(), ...STATE.goldbach.task_ids]);
    if (value.task_ids.some((id) => !allowed.has(id))) fail(400, '请选择候选池内的题号，每题只填一次');
    if (value.enabled && value.mode === 'manual' && value.task_ids.length === 0) fail(400, '启用手动选题时请至少选择一道题');
    STATE.goldbach = { enabled: value.enabled, focus_limit: value.focus_limit, mode: value.mode, task_ids: value.task_ids };
    return send(ctx, 200, { ok: true, value: STATE.goldbach });
  }
  const setting = STATE.settings[body.key];
  if (!setting) fail(404, '未知配置项');
  if (body.expected !== undefined && JSON.stringify(body.expected) !== JSON.stringify(setting.value)) fail(409, '配置已由其他管理员更新，请重新载入后再保存');
  if (!('value' in body)) fail(400, 'value is required');
  if (body.value === null) {
    setting.value = setting.startup;
    setting.overridden = false;
  } else {
    const value = body.value;
    if (setting.integer && (!Number.isInteger(value) || value < setting.min || value > setting.max)) fail(400, `${setting.key} must be an integer from ${setting.min} to ${setting.max}`);
    if (setting.boolean && typeof value !== 'boolean') fail(400, `${setting.key} must be a boolean`);
    if (setting.choices && (!Object.hasOwn(setting.choices, value) || setting.disabled_choices.includes(value))) fail(400, `${setting.key} must be one of ${Object.keys(setting.choices).join(', ')}`);
    if (setting.json && !isObj(value)) fail(400, `${setting.key} must be a JSON object`);
    setting.value = value;
    setting.overridden = true;
  }
  return send(ctx, 200, { ok: true, key: setting.key, value: setting.value });
}

function postCooldown(ctx) {
  const me = requireAdmin(ctx);
  const body = ctx.body;
  const allowed = ['worker_id', 'duration_seconds', 'reason', 'scope'];
  if (!('worker_id' in body) || !('duration_seconds' in body) || !('reason' in body) || Object.keys(body).some((key) => !allowed.includes(key))) {
    fail(400, 'expected worker_id, duration_seconds and reason');
  }
  const workerId = reqString(body, 'worker_id', { max: 128 });
  const reason = reqString(body, 'reason', { max: 512 });
  const scope = optString(body, 'scope', { max: 16 }) ?? 'worker';
  if (!['worker', 'member'].includes(scope)) fail(400, 'cooldown scope must be worker or member');
  const duration = optInt(body, 'duration_seconds', { min: 0, max: 30 * 86400 });
  if (!KNOWN_WORKERS.includes(workerId)) fail(404, 'not found');
  const until = duration ? now() + duration : null;
  STATE.verifierCooldown[workerId] = until;
  const event = { id: STATE.nextHealthEventId++, worker_id: workerId, at: now(), event: until ? 'WORKER_MANUAL_COOLDOWN' : 'WORKER_COOLDOWN_CLEARED', reason, scope, cooldown_until: until, actor: me.member_id || 'host' };
  STATE.healthEvents.push(event);
  return send(ctx, 200, event);
}

function getHealthEvents(ctx) {
  requireAdmin(ctx);
  const values = queryPairs(ctx.url).filter(([key]) => key === 'after').map(([, value]) => value);
  if (values.length > 1) fail(400, 'after must be a nonnegative event ID');
  let after = null;
  if (values.length === 1) {
    if (!/^\d+$/.test(values[0])) fail(400, 'after must be a nonnegative event ID');
    after = Number(values[0]);
  }
  const events = STATE.healthEvents.filter((event) => after === null || event.id > after).sort((a, b) => a.id - b.id).slice(0, 100);
  return send(ctx, 200, { events });
}

function postGithub(ctx) {
  requireAdmin(ctx);
  const body = ctx.body;
  const action = body.action;
  if (action === 'search') {
    const { query, offset, github_id } = body;
    if (typeof query !== 'string' || !Number.isSafeInteger(offset) || offset < 0) fail(400, 'invalid member search');
    const needle = query.trim().toLowerCase();
    const matches = STATE.github.members.filter((member) =>
      (github_id === undefined || github_id === member.github_id) &&
      [member.member_id, '@' + member.login, '#' + member.github_id].some((value) => value.toLowerCase().includes(needle)),
    ).sort((a, b) => a.github_id - b.github_id);
    return send(ctx, 200, {
      members: matches.slice(offset, offset + 20),
      total: matches.length,
      admin_count: STATE.github.members.filter((member) => JSON.parse(member.roles).includes('admin')).length,
    });
  }
  if (action !== 'roles' && action !== 'remove') fail(400, 'action must be roles or remove');
  const member = STATE.github.members.find((item) => item.github_id === body.github_id);
  if (!member) fail(404, 'not found');
  if (action === 'roles') {
    const roles = optStringList(body, 'roles') ?? [];
    if (roles.some((role) => !MEMBER_ROLES.has(role))) fail(400, 'unknown role');
    member.roles = JSON.stringify(roles);
  } else {
    member.roles = '[]';
  }
  return send(ctx, 200, { ok: true, action, ...STATE.github });
}

function postAdopt(ctx) {
  const me = requireAdmin(ctx);
  const workId = Number(ctx.params[0]);
  const candidateId = Number(ctx.params[1]);
  const order = STATE.explorations.orders.find((item) => item.work_id === workId);
  if (!order) fail(404, 'unknown work item');
  order.status = 'ADOPTED';
  const eventId = STATE.explorations.events.reduce((max, event) => Math.max(max, event.event_id), 0) + 1;
  STATE.explorations.events.push({ event_id: eventId, work_id: workId, kind: 'adopted', operator: me.member_id || 'host', agent: me.member_id || 'host', content: `candidate #${candidateId} adopted`, source_event: candidateId });
  return send(ctx, 200, { ok: true, adopted: true, work_id: workId, candidate_id: candidateId });
}

/* ------------------------------- goldbach -------------------------------- */

function requireGoldbachReader(ctx) {
  /* Plan / gap views are admin-only like the Rust `gateway_plan`/`gateway_gap`
     (`is_host_admin`); the gap-id 400 check runs before this, as in Rust. */
  return requireAdmin(ctx);
}

function getGoldbachPlan(ctx) {
  requireGoldbachReader(ctx);
  return send(ctx, 200, { account: STATE.gateway.account, mode: STATE.gateway.mode, submit_format: STATE.gateway.submit_format, candidates: goldbachCandidates() });
}

function getGoldbachGap(ctx) {
  const gap = ctx.params[0];
  if (!isGoldbachGapId(gap)) fail(400, 'invalid gap id');
  const pairs = queryPairs(ctx.url);
  let format = null;
  if (pairs.length) {
    const keys = new Set(pairs.map(([key]) => key));
    const formats = pairs.filter(([key]) => key === 'submit_format').map(([, value]) => value);
    if (keys.size !== 1 || !keys.has('submit_format') || formats.length !== 1 || !['source', 'kproof'].includes(formats[0])) fail(400, 'invalid Goldbach submission format query');
    format = formats[0];
  }
  requireGoldbachReader(ctx);
  const task = findTask(gap);
  if (!task) fail(404, `task ${gap}`);
  const effective = format ?? STATE.gateway.submit_format;
  const stats = taskStats(task);
  const root = nodesFor(task).find((node) => !node.parent_node_id);
  const certificateReady = task.status === 'MERGED';
  let source = task.status === 'MERGED' ? mergedSource(task) : null;
  if (effective === 'kproof' && !certificateReady) source = null;
  return send(ctx, 200, {
    account: STATE.gateway.account,
    mode: STATE.gateway.mode,
    submit_format: effective,
    task_id: task.task_id,
    backend: task.backend,
    frozen_statement: task.frozen_statement,
    shared_prelude: task.shared_prelude,
    module_name: task.module_name,
    merge_version: task.merge_version,
    status: task.status,
    dispatch_enabled: task.dispatch_enabled,
    root: root ? root.node_id : null,
    progress: { verified_leaves: stats.verified_leaves, total_leaves: stats.total_leaves, open_nodes: stats.open_nodes, leased_nodes: stats.leased_nodes },
    certificate_ready: certificateReady,
    source,
    catalogue_paused: cataloguePaused(task),
    imports: task.imports,
  });
}

function getCatalogue(ctx) {
  requireAdmin(ctx);
  const catalogue = {};
  for (const task of STATE.tasks) {
    if (!isGoldbachGapId(task.task_id)) continue;
    const root = nodesFor(task).find((node) => !node.parent_node_id);
    catalogue[task.task_id] = { root: root ? root.node_id : null, dispatch_enabled: task.dispatch_enabled, priority: task.priority, catalogue_paused: cataloguePaused(task), tags: visibleTags(task) };
  }
  return send(ctx, 200, catalogue);
}

function postCataloguePolicy(ctx) {
  const me = requireAdmin(ctx);
  const taskId = ctx.params[0];
  if (!isGoldbachGapId(taskId)) fail(404, 'not found');
  const body = ctx.body;
  rejectUnknown(body, ['catalogue_paused', 'priority', 'tags', 'expected_tags']);
  if (typeof body.catalogue_paused !== 'boolean') fail(400, 'expected a boolean catalogue_paused');
  if (body.priority !== undefined && (!Number.isInteger(body.priority) || body.priority < 1 || body.priority > 100)) fail(400, 'expected an integer priority');
  if (body.tags !== undefined && (!Array.isArray(body.tags) || body.tags.some((tag) => typeof tag !== 'string'))) fail(400, 'expected a list of tags');
  if (body.expected_tags !== undefined && (!Array.isArray(body.expected_tags) || body.expected_tags.some((tag) => typeof tag !== 'string'))) fail(400, 'expected_tags requires a tag update');
  const task = requireTask(taskId);
  applyTagUpdate(task, me, { tags: body.tags ?? null, expectedTags: body.expected_tags, paused: body.catalogue_paused });
  if (body.priority !== undefined) task.priority = body.priority;
  return send(ctx, 200, taskMetadata(task));
}

/* ---------------------------------- MCP --------------------------------- */

const MCP_TOOLS = [
  { name: 'verify_draft', description: 'Compile a Lean draft for a node without submitting it.', planner: false },
  { name: 'get_task_overview', description: 'Read a task overview with its node tree.', planner: false },
  { name: 'list_open_nodes', description: 'List dispatchable OPEN nodes of a task.', planner: false },
  { name: 'search_toolkit_catalog', description: 'Search the offline toolkit catalog.', planner: false },
  { name: 'get_model_tiers', description: 'Read the model tier catalog.', planner: false },
  { name: 'get_merged_proof', description: 'Read the merged proof source of a task.', planner: true },
  { name: 'set_node_dispatch', description: 'Pause or resume dispatch of nodes, optionally force-releasing leases.', planner: true },
  { name: 'review_exploration_candidate', description: 'Return or reject an exploration candidate.', planner: true },
  { name: 'apply_exploration_candidate', description: 'Adopt an exploration candidate into the proof tree.', planner: true },
  { name: 'resolve_exploration', description: 'Resolve an exploration obstacle decision.', planner: true },
];

function mcpReply(ctx, id, payload) {
  return send(ctx, 200, { jsonrpc: '2.0', id, ...payload }, { 'X-ProofMesh-Version': MOCK_VERSION });
}

const toolResult = (payload, isError = false) => ({ result: { content: [{ type: 'text', text: typeof payload === 'string' ? payload : JSON.stringify(payload) }], isError } });
const rpcError = (code, message) => ({ error: { code, message } });

function postMcp(ctx) {
  const me = requireAuth(ctx);
  const ct = (ctx.request.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
  if (ct !== 'application/json') fail(415, 'expected application/json');
  const body = ctx.body;
  if (body === INVALID_JSON) {
    return send(ctx, 400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }, { 'X-ProofMesh-Version': MOCK_VERSION });
  }
  if (!isObj(body) || body.jsonrpc !== '2.0' || typeof body.method !== 'string') {
    return mcpReply(ctx, isObj(body) && 'id' in body ? body.id : null, rpcError(-32600, 'Invalid Request'));
  }
  if (!('id' in body)) {
    ctx.response.writeHead(202, { 'Cache-Control': 'no-store', 'X-ProofMesh-Version': MOCK_VERSION, ...CORS });
    return ctx.response.end();
  }
  const rpcId = body.id;
  if (isVerifierOnly(me)) return mcpReply(ctx, rpcId, rpcError(-32003, 'verifier role cannot access MCP'));
  const planner = isPlanner(me);
  if (body.method === 'initialize') {
    return mcpReply(ctx, rpcId, { result: { protocolVersion: '2025-03-26', serverInfo: { name: 'proofmesh', version: MOCK_VERSION }, capabilities: { tools: { listChanged: false } } } });
  }
  if (body.method === 'ping') return mcpReply(ctx, rpcId, { result: {} });
  if (body.method === 'tools/list') {
    return mcpReply(ctx, rpcId, { result: { tools: MCP_TOOLS.filter((tool) => planner || !tool.planner).map(({ name, description }) => ({ name, description, inputSchema: { type: 'object' } })) } });
  }
  if (body.method !== 'tools/call') return mcpReply(ctx, rpcId, rpcError(-32601, `Method not found: ${body.method}`));
  const params = body.params;
  if (!isObj(params) || typeof params.name !== 'string') return mcpReply(ctx, rpcId, rpcError(-32602, 'params.name must be a string'));
  const args = params.arguments ?? {};
  if (!isObj(args)) return mcpReply(ctx, rpcId, rpcError(-32602, 'params.arguments must be an object'));
  const tool = MCP_TOOLS.find((item) => item.name === params.name);
  if (!tool) return mcpReply(ctx, rpcId, rpcError(-32602, `Unknown tool: ${params.name}`));
  try {
    return mcpReply(ctx, rpcId, callTool(ctx, me, tool, args));
  } catch (error) {
    if (error instanceof HttpError) {
      if (error.status === 403) return mcpReply(ctx, rpcId, rpcError(-32003, error.message));
      return mcpReply(ctx, rpcId, toolResult(error.message, true));
    }
    throw error;
  }
}

function toolTask(args) {
  if (typeof args.task_id !== 'string' || !args.task_id) fail(400, 'task_id must be a string');
  return requireTask(args.task_id);
}

function checkAgentId(me, args) {
  if (typeof args.agent_id !== 'string' || !args.agent_id) return rpcError(-32602, 'agent_id must be a string');
  if (me.member_id && args.agent_id !== me.member_id && !args.agent_id.startsWith(`${me.member_id}:`)) return rpcError(-32003, 'agent_id does not belong to authenticated member');
  return null;
}

function callTool(ctx, me, tool, args) {
  if (tool.planner && !isPlanner(me) && !['review_exploration_candidate', 'apply_exploration_candidate', 'resolve_exploration'].includes(tool.name)) fail(403, 'planner role required');
  switch (tool.name) {
    case 'verify_draft': {
      const source = [args.proof, args.source, args.lean_source, args.proof_body].find((item) => typeof item === 'string') ?? '';
      const ok = !/\bsorry\b/.test(source);
      const diagnostics = ok ? [] : [{ severity: 'error', line: source.split('\n').findIndex((line) => /\bsorry\b/.test(line)) + 1, message: "declaration uses 'sorry'" }];
      if (typeof args.task_id === 'string' && findTask(args.task_id)) {
        const task = findTask(args.task_id);
        runtimeFor(task).verifications.unshift({ run_id: STATE.nextRunId++, node_id: typeof args.node_id === 'string' ? args.node_id : null, tier: 'B', backend: 'mock', ok, duration_ms: 420, peak_rss_mb: 256, created_at: now() });
      }
      return toolResult({ ok, diagnostics, backend: 'mock', duration_ms: 420 });
    }
    case 'get_task_overview':
      return toolResult(taskOverview(toolTask(args), me));
    case 'list_open_nodes': {
      const task = toolTask(args);
      return toolResult({ task_id: task.task_id, nodes: nodesFor(task).filter((node) => node.status === 'OPEN' && !node.dispatch_paused).map(nodeView) });
    }
    case 'search_toolkit_catalog':
      return toolResult({ available: MOCK_TOOLKIT, entries: TOOLKIT_CATALOG.entries.filter((entry) => typeof args.query === 'string' && rankEntry(entry, args.query.toLowerCase(), [args.query.toLowerCase()]) !== null).slice(0, 10), next_offset: null });
    case 'get_model_tiers':
      return toolResult({ tiers: MODEL_TIERS.tiers, labels: MODEL_TIERS.labels });
    case 'get_merged_proof': {
      const task = toolTask(args);
      return toolResult({ task_id: task.task_id, status: task.status, merged_source: mergedSource(task), merge_error: null });
    }
    case 'set_node_dispatch': {
      const task = toolTask(args);
      if (!canManageTask(me, task)) fail(403, 'only the owning planner or an admin can manage this task');
      const nodeIds = Array.isArray(args.node_ids) ? args.node_ids : typeof args.node_id === 'string' ? [args.node_id] : null;
      if (!nodeIds || !nodeIds.length || nodeIds.some((id) => typeof id !== 'string')) fail(400, 'node_ids must be a non-empty list of strings');
      if (typeof args.paused !== 'boolean') fail(400, 'paused must be a boolean');
      const reason = typeof args.reason === 'string' ? args.reason : '';
      const category = typeof args.category === 'string' ? args.category : 'MANUAL';
      if (args.paused && !DISPATCH_PAUSE_CATEGORIES.includes(category)) fail(400, `category must be one of ${DISPATCH_PAUSE_CATEGORIES.join(', ')}`);
      if (args.paused && !reason.trim()) fail(400, 'pausing dispatch requires a reason');
      const nodes = nodeIds.map((id) => requireNode(task, id));
      const released = [];
      for (const node of nodes) {
        node.dispatch_paused = args.paused;
        node.pause_reason = args.paused ? reason : null;
        node.pause_category = args.paused ? category : null;
        if (args.paused && args.force_release === true && node.status === 'LEASED') {
          node.status = 'OPEN';
          node.claimed_by = null;
          node.lease_expires_at = null;
          released.push(node.node_id);
        }
      }
      return toolResult({ node_ids: nodeIds, paused: args.paused, force_released: released.length > 0, released_node_ids: released });
    }
    case 'review_exploration_candidate': {
      const bad = checkAgentId(me, args);
      if (bad) return bad;
      if (!isPlanner(me)) fail(403, 'planner role required');
      if (!['return', 'reject'].includes(args.action) || typeof args.review_note !== 'string' || !args.review_note.trim()) return toolResult('expected return or reject with review_note', true);
      const order = STATE.explorations.orders.find((item) => item.work_id === Number(args.work_id));
      if (!order) return toolResult('no current candidate', true);
      const nextStatus = args.action === 'return' ? 'OPEN' : 'REJECTED';
      order.status = nextStatus;
      const eventId = STATE.explorations.events.reduce((max, event) => Math.max(max, event.event_id), 0) + 100;
      STATE.explorations.events.push({ event_id: eventId, work_id: order.work_id, kind: args.action === 'return' ? 'candidate_returned' : 'candidate_rejected', operator: me.member_id || me.role, agent: args.agent_id, content: args.review_note, source_event: Number(args.candidate_id) });
      return toolResult({ candidate_id: Number(args.candidate_id), event_id: eventId, work_id: order.work_id, status: nextStatus });
    }
    case 'apply_exploration_candidate': {
      const bad = checkAgentId(me, args);
      if (bad) return bad;
      if (args.epoch == null && !MOCK_ALLOW_PLANNER_ADOPT) fail(403, 'apply_exploration_candidate requires human approval via Web Console under the current Host approval policy');
      if (args.epoch == null && !isPlanner(me)) fail(403, 'planner role required');
      const order = STATE.explorations.orders.find((item) => item.work_id === Number(args.work_id));
      if (!order) return toolResult('unknown work item', true);
      order.status = 'ADOPTED';
      return toolResult({ ok: true, work_id: order.work_id, candidate_id: Number(args.candidate_id), status: 'ADOPTED' });
    }
    case 'resolve_exploration': {
      const bad = checkAgentId(me, args);
      if (bad) return bad;
      if (!isPlanner(me)) fail(403, 'planner role required');
      const decision = STATE.explorations.decisions.find((item) => item.decision_id === Number(args.decision_id));
      if (!decision) return toolResult('unknown decision', true);
      if (decision.resolved_by) return toolResult('decision already resolved', true);
      decision.resolved_by = me.member_id || me.role;
      decision.resolution = String(args.resolution || '');
      return toolResult({ decision_id: decision.decision_id, resolved_by: decision.resolved_by });
    }
    default:
      return rpcError(-32602, `Unknown tool: ${tool.name}`);
  }
}

/* -------------------------------- GitHub -------------------------------- */

function githubEnabledGuard() {
  if (MOCK_GITHUB_MODE === 'disabled') fail(404, 'GitHub login is disabled');
}

function getGithubSession(ctx) {
  githubEnabledGuard();
  const cookieAuthed = (ctx.request.headers.cookie || '').includes('pm_github_mock=1');
  return send(ctx, 200, cookieAuthed ? { login: STATE.account.login, bound: Boolean(STATE.account.member_id) } : { login: null, bound: false });
}

function getAccount(ctx) {
  githubEnabledGuard();
  return send(ctx, 200, accountPayload());
}

function postAccountRoute(ctx) {
  githubEnabledGuard();
  return postAccount(ctx);
}

function postLogout(ctx) {
  githubEnabledGuard();
  return send(ctx, 200, { ok: true }, { 'Set-Cookie': 'pm_github_mock=; Path=/; Max-Age=0; SameSite=Lax' });
}

function getGithubStart(ctx) {
  githubEnabledGuard();
  const enabled = MOCK_GITHUB_MODE === 'enabled';
  ctx.response.writeHead(enabled ? 303 : 302, {
    Location: enabled ? `https://github.com/login/oauth/authorize?client_id=mock&state=${STATE.oauthState}` : '/#live',
    'Set-Cookie': `__Host-proofmesh_state=${STATE.oauthState}; Path=/; Max-Age=600; HttpOnly; SameSite=Lax; Secure`,
    'Cache-Control': 'no-store',
  });
  return ctx.response.end();
}

function getGithubCallback(ctx) {
  githubEnabledGuard();
  const state = ctx.url.searchParams.get('state') || '';
  const code = ctx.url.searchParams.get('code') || '';
  const cookies = ctx.request.headers.cookie || '';
  if (!code || !state || state !== STATE.oauthState || !cookies.includes(`__Host-proofmesh_state=${STATE.oauthState}`)) fail(403, 'GitHub login state mismatch');
  ctx.response.writeHead(303, {
    Location: '/auth/github/account#welcome',
    'Set-Cookie': 'pm_github_mock=1; Path=/; Max-Age=28800; HttpOnly; SameSite=Lax',
    'Cache-Control': 'no-store',
  });
  return ctx.response.end();
}

/* ------------------------------ artifacts ------------------------------- */

function getArtifact(ctx) {
  if (!MOCK_CLIENT_ARTIFACTS) fail(404, 'client artifacts are not bundled in ProofMesh Engine');
  const path = ctx.path;
  if (path === '/client.pyz') {
    ctx.response.writeHead(200, { 'Content-Type': 'application/octet-stream' });
    return ctx.response.end(CLIENT_ARCHIVE_BYTES);
  }
  if (path === '/client.pyz.sha256') return text(ctx.response, 200, `${CLIENT_ARCHIVE_SHA256}\n`);
  if (path === '/client-bundle.json') return send(ctx, 200, CLIENT_BUNDLE_MANIFEST);
  return text(ctx.response, 200, (path === '/install.sh' ? INSTALL_SH_BODY : INSTALL_PS1_BODY).replaceAll('__ORIGIN__', ctx.url.origin));
}

/* -------------------------------------------------------------------------- */
/*                        result patrol (#642 slice 3)                        */
/* -------------------------------------------------------------------------- */

/* Queue, digest, review and manual run for proved-result patrol. Response
 * shapes mirror the Rust Host contract (pm-service patrol.rs): candidate JSON
 * carries `has_merged_source` instead of the raw source, digest counts cover
 * every review state, and writes are planner/admin only. */

const PATROL_REVIEW_STATES = ['pending', 'reviewed', 'literature_covered', 'needs_recheck', 'hold_publication'];
const PATROL_STATUS_CLASSES = ['goldbach_proved', 'merged', 'preflight_passed', 'closed_subtree'];
const PATROL_HIGH_IMPACT_CLASSES = ['goldbach_proved', 'merged'];
const PATROL_REVIEW_KEYS = ['task_id', 'node_id', 'state', 'note'];
/* Mirrors pm_domain::contains_proofmesh_secret: every prefix must be followed by
 * exactly `suffixLen` [A-Za-z0-9_-] characters. A bare substring match would
 * false-positive on prose that merely mentions a prefix and false-negative on
 * the Host's real token shape, so the mock checks the same prefix+length rule. */
const PATROL_SECRET_PREFIXES = [
  ['pmi_', 24], ['pm_device_', 43], ['pm_dev_', 43], ['pm_setup_', 43],
  ['pm_recovery_', 43], ['pm_web_', 43], ['pm_agent_', 43], ['pm_inst_', 43],
  ['pmt_', 43], ['pmx_', 43], ['pm_', 43],
];

function containsProofMeshSecret(text) {
  const tailIsSecret = (start, len) => {
    for (let i = start; i < start + len; i += 1) {
      if (!/^[A-Za-z0-9_-]$/.test(text[i])) return false;
    }
    return true;
  };
  for (const [prefix, suffixLen] of PATROL_SECRET_PREFIXES) {
    const total = prefix.length + suffixLen;
    for (let idx = 0; idx + total <= text.length; idx += 1) {
      if (text.startsWith(prefix, idx) && tailIsSecret(idx + prefix.length, suffixLen)) return true;
    }
  }
  return false;
}

function seedPatrolCandidates() {
  const base = STARTED - 3600;
  return [
    {
      task_id: 'L-task-006', node_id: 'leaf-01', status_class: 'goldbach_proved',
      statement: 'Goldbach kernel: short-two-power variance bound (proved leaf).',
      has_merged_source: true, merge_version: 3, depends_on: [],
      first_seen_at: base, last_seen_at: base, seen_count: 1,
      status_history: [{ status: 'goldbach_proved', at: base }],
      review_state: 'pending', review_note: '', reviewed_at: null,
    },
    {
      task_id: 'L-task-001', node_id: 'leaf-07', status_class: 'merged',
      statement: 'Prime distribution in short intervals (merged proof).',
      has_merged_source: true, merge_version: 7, depends_on: ['leaf-03'],
      first_seen_at: base - 7200, last_seen_at: base - 600, seen_count: 3,
      status_history: [
        { status: 'preflight_passed', at: base - 7200 },
        { status: 'merged', at: base - 600 },
      ],
      review_state: 'pending', review_note: '', reviewed_at: null,
    },
    {
      task_id: 'L-task-001', node_id: '', status_class: 'merged',
      statement: 'Binary energy estimate for the Goldbach kernel (whole task).',
      has_merged_source: false, merge_version: null, depends_on: [],
      first_seen_at: base - 5400, last_seen_at: base - 5400, seen_count: 1,
      status_history: [{ status: 'merged', at: base - 5400 }],
      review_state: 'pending', review_note: '', reviewed_at: null,
    },
    {
      task_id: 'L-task-003', node_id: 'leaf-02', status_class: 'preflight_passed',
      statement: 'Minor-arc peak bound rehearsal (re-seen without upgrade).',
      has_merged_source: false, merge_version: null, depends_on: [],
      first_seen_at: base - 10800, last_seen_at: base - 1800, seen_count: 2,
      status_history: [{ status: 'preflight_passed', at: base - 10800 }],
      review_state: 'pending', review_note: '', reviewed_at: null,
    },
    {
      task_id: 'L-task-004', node_id: '', status_class: 'closed_subtree',
      statement: 'Closed subtree archived after refutation.',
      has_merged_source: false, merge_version: null, depends_on: [],
      first_seen_at: base - 14400, last_seen_at: base - 14400, seen_count: 1,
      status_history: [{ status: 'closed_subtree', at: base - 14400 }],
      review_state: 'reviewed', review_note: 'Refuted leaf, closed on purpose.', reviewed_at: base - 900,
    },
    {
      task_id: 'L-task-005', node_id: 'leaf-11', status_class: 'preflight_passed',
      statement: 'Residue Fourier transfer leaf.',
      has_merged_source: false, merge_version: null, depends_on: ['leaf-09'],
      first_seen_at: base - 18000, last_seen_at: base - 2400, seen_count: 4,
      status_history: [{ status: 'preflight_passed', at: base - 18000 }],
      review_state: 'literature_covered', review_note: 'Covered by the 2024 survey.', reviewed_at: base - 1200,
    },
  ];
}

function patrolStatusWeight(statusClass) {
  if (statusClass === 'goldbach_proved') return 0;
  if (statusClass === 'merged') return 1;
  if (statusClass === 'preflight_passed') return 2;
  if (statusClass === 'closed_subtree') return 3;
  return 4;
}

/* Queue order mirrors the Host: status-class weight, pending before reviewed
 * in place, then last_seen_at descending, then ids ascending. */
function sortPatrolQueue(rows) {
  rows.sort((a, b) =>
    patrolStatusWeight(a.status_class) - patrolStatusWeight(b.status_class)
    || Number(a.review_state !== 'pending') - Number(b.review_state !== 'pending')
    || b.last_seen_at - a.last_seen_at
    || (a.task_id < b.task_id ? -1 : a.task_id > b.task_id ? 1 : 0)
    || (a.node_id < b.node_id ? -1 : a.node_id > b.node_id ? 1 : 0));
}

function isHighImpactPatrol(candidate) {
  return PATROL_HIGH_IMPACT_CLASSES.includes(candidate.status_class) || candidate.seen_count === 1;
}

/* A repeated verification without a status upgrade must not remind again. */
function repeatWithoutUpgrade(candidate) {
  return candidate.seen_count > 1 && candidate.status_history.length <= 1;
}

function patrolUpgradeJson(candidate) {
  const history = candidate.status_history;
  const from = history.length >= 2 ? history[history.length - 2].status : '';
  const to = history.length ? history[history.length - 1].status : candidate.status_class;
  const at = history.length ? history[history.length - 1].at : candidate.last_seen_at;
  return { task_id: candidate.task_id, node_id: candidate.node_id, from, to, at };
}

function requirePatrolRead(ctx) {
  const me = requireAuth(ctx);
  if (isVerifierOnly(me)) fail(403, 'verifier role restricted to worker endpoints');
  return me;
}

function getPatrolCandidates(ctx) {
  requirePatrolRead(ctx);
  const params = {};
  const seen = new Set();
  for (const [key, value] of queryPairs(ctx.url)) {
    if (seen.has(key) || !['review_state', 'status_class', 'limit'].includes(key)) {
      fail(400, 'invalid patrol queue query');
    }
    seen.add(key);
    params[key] = value;
  }
  if (params.review_state !== undefined && !PATROL_REVIEW_STATES.includes(params.review_state)) {
    fail(400, 'invalid review_state');
  }
  if (params.status_class !== undefined && !PATROL_STATUS_CLASSES.includes(params.status_class)) {
    fail(400, 'invalid status_class');
  }
  let limit = 50;
  if (params.limit !== undefined) {
    if (!/^[0-9]+$/.test(params.limit)) fail(400, 'limit must be a positive integer');
    limit = Number(params.limit);
    if (limit < 1 || limit > 200) fail(400, 'limit must be in 1..=200');
  }
  const rows = clone(STATE.patrolCandidates).filter((row) =>
    (params.review_state === undefined || row.review_state === params.review_state)
    && (params.status_class === undefined || row.status_class === params.status_class));
  sortPatrolQueue(rows);
  return send(ctx, 200, rows.slice(0, limit));
}

function getPatrolDigest(ctx) {
  requirePatrolRead(ctx);
  const counts = {};
  for (const state of PATROL_REVIEW_STATES) {
    counts[state] = STATE.patrolCandidates.filter((row) => row.review_state === state).length;
  }
  const pending = STATE.patrolCandidates.filter((row) => row.review_state === 'pending');
  const alerts = clone(pending.filter((row) => isHighImpactPatrol(row) || !repeatWithoutUpgrade(row)));
  sortPatrolQueue(alerts);
  const upgrades = pending
    .filter((row) => row.status_history.length > 1)
    .map(patrolUpgradeJson)
    .sort((a, b) => b.at - a.at
      || (a.task_id < b.task_id ? -1 : a.task_id > b.task_id ? 1 : 0)
      || (a.node_id < b.node_id ? -1 : a.node_id > b.node_id ? 1 : 0));
  return send(ctx, 200, { counts, alerts, upgrades });
}

function postPatrolReview(ctx) {
  requirePlanner(ctx);
  /* The Host checks Content-Type before parsing the body; a cross-site form POST
   * cannot set it, so this also closes the no-preflight CSRF path. */
  const ct = (ctx.request.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
  if (ct !== 'application/json') fail(415, 'expected application/json');
  const body = ctx.body;
  if (body === INVALID_JSON) fail(400, 'invalid JSON body');
  if (!isObj(body)) fail(400, 'expected JSON object');
  rejectUnknown(body, PATROL_REVIEW_KEYS);
  if (typeof body.task_id !== 'string') fail(400, 'task_id must be a string');
  const taskId = body.task_id.trim();
  if (!taskId) fail(400, 'task_id must not be empty');
  let nodeId = '';
  if (body.node_id !== undefined && body.node_id !== null) {
    if (typeof body.node_id !== 'string') fail(400, 'node_id must be a string or null');
    nodeId = body.node_id;
  }
  if (typeof body.state !== 'string') fail(400, 'state must be a string');
  if (!PATROL_REVIEW_STATES.includes(body.state)) fail(400, `invalid state: ${body.state}`);
  let note = '';
  if (body.note !== undefined && body.note !== null) {
    if (typeof body.note !== 'string') fail(400, 'note must be a string or null');
    note = body.note;
  }
  if (containsProofMeshSecret(note)) {
    fail(400, 'note cannot contain credentials');
  }
  const candidate = STATE.patrolCandidates.find((row) => row.task_id === taskId && row.node_id === nodeId);
  if (!candidate) fail(404, `patrol candidate not found: ${taskId}/${nodeId}`);
  candidate.review_state = body.state;
  candidate.review_note = note;
  candidate.reviewed_at = now();
  return send(ctx, 200, {
    ok: true,
    task_id: taskId,
    node_id: nodeId,
    review_state: body.state,
    reviewed_at: candidate.reviewed_at,
  });
}

function postPatrolRun(ctx) {
  requirePlanner(ctx);
  /* The Host checks Content-Type before the (bodyless) pass; a cross-site form
   * POST cannot set it, so this also closes the no-preflight CSRF path. */
  const ct = (ctx.request.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
  if (ct !== 'application/json') fail(415, 'expected application/json');
  /* One manual pass over the known candidate set: nothing new appears in the
   * mock corpus, but every candidate is re-seen (seen_count / last_seen_at). */
  const stamp = now();
  for (const candidate of STATE.patrolCandidates) {
    candidate.seen_count += 1;
    candidate.last_seen_at = stamp;
  }
  return send(ctx, 200, {
    total: STATE.patrolCandidates.length,
    new_candidates: [],
    reappeared: STATE.patrolCandidates.length,
    status_upgrades: [],
  });
}

/* -------------------------------------------------------------------------- */
/*                                route table                                 */
/* -------------------------------------------------------------------------- */

/* [method, path regex, handler, options]. First method+path match wins; a path match
 * with the wrong method is 405. `public: true` routes ignore an invalid bearer token. */
const ROUTES = [
  ['GET', /^\/api\/web\/bootstrap$/, getBootstrap, { public: true }],
  ['GET', /^\/api\/runtime$/, getRuntime, { public: true }],
  ['GET', /^\/api\/health$/, getHealth],
  ['GET', /^\/api\/site-notices$/, getSiteNotices],
  ['GET', /^\/api\/notices$/, getAgentNotices],
  ['GET', /^\/api\/models\/tiers$/, getModelTiers],
  ['GET', /^\/api\/cluster\/live$/, getClusterLive],
  ['GET', /^\/api\/leaderboard$/, getLeaderboard],
  ['GET', /^\/api\/verifiers$/, getVerifiers],
  ['GET', /^\/api\/dispatch\/queue$/, getDispatchQueue],
  ['GET', /^\/api\/toolkit\/search$/, getToolkitSearch],

  ['GET', /^\/api\/patrol\/candidates$/, getPatrolCandidates],
  ['GET', /^\/api\/patrol\/digest$/, getPatrolDigest],
  ['POST', /^\/api\/patrol\/candidates\/review$/, postPatrolReview, { rawBody: true }],
  ['POST', /^\/api\/patrol\/run$/, postPatrolRun, { rawBody: true }],

  ['GET', /^\/api\/v4\/projects$/, getMemberProjects, { public: true }],
  ['POST', /^\/api\/v4\/projects$/, postMemberProject, { public: true }],
  ['GET', /^\/api\/v4\/projects\/[^/]+$/, getMemberProject, { public: true }],
  ['GET', /^\/api\/v4\/projects\/[^/]+\/work$/, getMemberCollection, { public: true }],
  ['GET', /^\/api\/v4\/projects\/[^/]+\/deliveries$/, getMemberCollection, { public: true }],
  ['GET', /^\/api\/v4\/projects\/[^/]+\/work\/[^/]+$/, getMemberWorkDetail, { public: true }],
  ['GET', /^\/api\/v4\/projects\/[^/]+\/deliveries\/[^/]+$/, getMemberDeliveryDetail, { public: true }],
  ['PUT', /^\/api\/v4\/projects\/[^/]+\/benches\/[^/]+$/, putMemberBench],
  ['POST', /^\/api\/v4\/projects\/[^/]+\/work$/, postMemberWork],
  ['POST', /^\/api\/v4\/projects\/[^/]+\/work\/[^/]+\/claim$/, postMemberWorkClaim],
  ['POST', /^\/api\/v4\/projects\/[^/]+\/work\/[^/]+\/deliveries$/, postMemberDeliverySubmit],
  ['POST', /^\/api\/v4\/projects\/[^/]+\/deliveries\/[^/]+\/review$/, postMemberDeliveryReview],
  ['GET', /^\/api\/v4\/projects\/[^/]+\/knowledge$/, getMemberKnowledge, { public: true }],
  ['POST', /^\/api\/v4\/projects\/[^/]+\/knowledge$/, postMemberKnowledge],
  ['GET', /^\/api\/v4\/projects\/[^/]+\/knowledge\/[^/]+$/, getMemberKnowledgeEntry, { public: true }],
  ['GET', /^\/api\/tasks$/, getTasks],
  ['POST', /^\/api\/tasks$/, (ctx) => createTask(ctx, { catalogue: false })],
  ['GET', /^\/api\/tasks\/([^/]+)$/, getTaskOverview],
  ['GET', /^\/api\/tasks\/([^/]+)\/merged$/, getMerged],
  ['GET', /^\/api\/tasks\/([^/]+)\/credits$/, getCredits],
  ['GET', /^\/api\/tasks\/([^/]+)\/verifications$/, getVerifications],
  ['GET', /^\/api\/tasks\/([^/]+)\/notes$/, getNotes],
  ['POST', /^\/api\/tasks\/([^/]+)\/notes$/, postNote],
  ['GET', /^\/api\/tasks\/([^/]+)\/explorations$/, getExplorations],
  ['GET', /^\/api\/tasks\/([^/]+)\/nodes\/([^/]+)$/, getNodeDetail],
  ['POST', /^\/api\/tasks\/([^/]+)\/nodes\/([^/]+)\/(guidance|routing|release|replan|review-count-counterexample)$/, postNodeAction],
  ['POST', /^\/api\/tasks\/([^/]+)\/proposals\/([^/]+)\/review$/, postProposalReview],
  ['POST', /^\/api\/tasks\/([^/]+)\/policy$/, postPolicy],

  ['GET', /^\/api\/me\/agents$/, getAgents],
  ['POST', /^\/api\/me\/agents$/, postAgents],
  ['POST', /^\/api\/me\/agents\/revoke$/, postAgentsRevoke],
  ['GET', /^\/api\/me\/tokens$/, getMyTokens],
  ['POST', /^\/api\/me\/tokens$/, postMyTokens],
  ['POST', /^\/api\/me\/tokens\/([^/]+)\/revoke$/, postMyTokenRevoke],

  ['GET', /^\/api\/admin\/overview$/, getAdminOverview],
  ['GET', /^\/api\/admin\/nodes\/([^/]+)$/, getAdminNode],
  ['POST', /^\/api\/admin\/nodes\/([^/]+)\/contributor$/, postAdminNodeContributor],
  ['POST', /^\/api\/admin\/maintenance$/, postMaintenance],
  ['POST', /^\/api\/admin\/reload$/, postReload],
  ['GET', /^\/api\/admin\/tokens$/, getTokens],
  ['POST', /^\/api\/admin\/tokens\/([^/]+)\/revoke$/, postTokenRevoke],
  ['POST', /^\/api\/admin\/tokens\/([^/]+)\/trust$/, postTokenTrust],
  ['POST', /^\/api\/admin\/notices$/, postNotice],
  ['POST', /^\/api\/admin\/notices\/revoke$/, postNoticeRevoke],
  ['GET', /^\/api\/admin\/settings$/, getSettings],
  ['POST', /^\/api\/admin\/settings$/, postSettings],
  ['POST', /^\/api\/admin\/verifiers\/cooldown$/, postCooldown],
  ['GET', /^\/api\/admin\/verifiers\/health-events$/, getHealthEvents],
  /* The Host exposes no GET /api/admin/github (the report comes from the admin
     overview). Match the miss explicitly so the generic method-mismatch branch
     does not answer 405 where the real Host answers 404. */
  ['GET', /^\/api\/admin\/github$/, () => fail(404, 'not found')],
  ['POST', /^\/api\/admin\/github$/, postGithub],
  ['POST', /^\/api\/admin\/explorations\/(\d+)\/candidates\/(\d+)\/adopt$/, postAdopt],
  ['GET', /^\/api\/admin\/goldbach$/, getGoldbachPlan],
  ['GET', /^\/api\/admin\/goldbach\/catalogue$/, getCatalogue],
  ['POST', /^\/api\/admin\/goldbach\/catalogue$/, (ctx) => createTask(ctx, { catalogue: true })],
  ['POST', /^\/api\/admin\/goldbach\/catalogue\/([^/]+)$/, postCataloguePolicy],
  ['GET', /^\/api\/admin\/goldbach\/([^/]+)$/, getGoldbachGap],

  ['POST', /^\/mcp$/, postMcp, { rawBody: true }],

  ['GET', /^\/auth\/github\/session$/, getGithubSession, { public: true }],
  ['GET', /^\/auth\/github\/account$/, getAccount, { public: true }],
  ['POST', /^\/auth\/github\/account$/, postAccountRoute, { public: true }],
  ['POST', /^\/auth\/github\/logout$/, postLogout, { public: true }],
  ['GET', /^\/auth\/github\/start$/, getGithubStart, { public: true }],
  ['GET', /^\/auth\/github\/callback$/, getGithubCallback, { public: true }],
  ['GET', /^\/(install\.sh|install\.ps1|client\.pyz|client\.pyz\.sha256|client-bundle\.json)$/, getArtifact, { public: true }],
];

function dispatch(request, response, url, body, raw) {
  if (request.method === 'OPTIONS') {
    response.writeHead(204, CORS);
    return response.end();
  }
  const path = url.pathname;
  const method = request.method === 'HEAD' ? 'GET' : request.method;
  let match = null;
  let route = null;
  const allowed = new Set();
  for (const candidate of ROUTES) {
    const found = candidate[1].exec(path);
    if (!found) continue;
    allowed.add(candidate[0]);
    if (!route && candidate[0] === method) {
      route = candidate;
      match = found;
    }
  }
  if (!route) {
    if (allowed.size) return json(response, 405, { error: 'method not allowed' }, { Allow: [...allowed].join(', ') });
    return json(response, 404, { error: `没有这个接口：${path}` });
  }
  const options = route[3] || {};
  const { me, bad } = identity(request);
  if (bad && !options.public) fail(401, 'invalid or revoked bearer token');
  if ((method === 'POST' || method === 'PUT') && !options.rawBody) {
    if (body === INVALID_JSON) fail(400, 'invalid JSON body');
    const ct = (request.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    if (raw && ct !== 'application/json') fail(415, 'expected application/json');
    if (!isObj(body)) fail(400, 'expected JSON object');
  }
  let params;
  try {
    params = match.slice(1).map((part) => decodeURIComponent(part));
  } catch {
    fail(400, 'malformed path');
  }
  return route[2]({ request, response, url, path, body, raw, me: bad ? null : me, params });
}

const server = createServer(async (request, response) => {
  const url = new URL(request.url, `http://${request.headers.host || `127.0.0.1:${request.socket.localPort}`}`);
  response.mockRequest = request;
  let body = {};
  let raw = '';
  if (request.method === 'POST' || request.method === 'PUT') ({ raw, value: body } = await readBody(request));
  const started = Date.now();
  try {
    dispatch(request, response, url, body, raw);
  } catch (error) {
    if (response.headersSent) {
      response.end();
    } else if (error instanceof HttpError) {
      json(response, error.status, { error: error.message });
    } else {
      json(response, 500, { error: error instanceof Error ? error.message : String(error) });
    }
  } finally {
    console.log(`${request.method} ${url.pathname}${url.search} → ${response.statusCode} (${Date.now() - started}ms)`);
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
