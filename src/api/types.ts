/* Response and request shapes for the Host API consumed by the web front end.
 *
 * Field semantics follow the ProofMesh Rust Host (`rust/crates/pm-router`
 * + `pm-service`) and REPORT.md §5. Every Host payload may carry more fields
 * than declared here; fields that older Hosts or anonymous callers may omit
 * are optional.
 *
 * Privacy: shapes that carry raw `worker_id`, member names or free-text Host
 * messages are documented as such. Public views (landing page, monitor) must
 * only render aggregates — see src/api/live.ts.
 */

import type { LiveOnline, LiveOutcomes, LiveRuntime } from './live';

export type Json = Record<string, unknown>;

/** Unix seconds (float) as sent by the Host. */
export type UnixSeconds = number;

/* ------------------------------- deployment -------------------------------- */

/** `GET /api/runtime` — public deployment facts. */
export interface HostRuntime {
  service?: string;
  version?: string;
  api_mode?: string;
  capabilities?: string[];
  backend?: string;
  database_backend?: string;
  verifier_mode?: 'local' | 'remote' | string;
  public_dashboard?: boolean;
  auth_required?: boolean;
  github_login?: boolean;
  client_artifacts_hosted?: boolean;
  metacognition?: boolean;
  maintenance?: boolean;
  endpoints?: Record<string, string>;
}

/** `GET /api/health` — requires a credential; identifies the caller. */
export interface HostHealth {
  ok?: boolean;
  version?: string;
  backend?: string;
  verifier_mode?: string;
  role: string;
  roles: string[];
  member_id: string | null;
  /** Planners may approve replan proposals (renamed from allow_agent_approve_replan). */
  planner_can_approve_replan?: boolean;
  /** Legacy name kept by older Hosts during rolling upgrades. */
  allow_agent_approve_replan?: boolean;
  allow_planner_adopt?: boolean;
  planner_configures_exploration?: boolean;
}

/** `GET /auth/github/session` */
export interface GithubSession {
  login: string | null;
  bound: boolean;
}

/** `GET /api/models/tiers(?model_id=)` */
export interface ModelCatalog {
  tiers: Record<string, { models?: string[]; label?: string; description?: string }>;
  sources?: string[];
  labels?: Record<string, string>;
  descriptions?: Record<string, string>;
  /** Present when `model_id` was given. */
  classification?: { model_id: string; canonical_model?: string; tier: string; source?: string; matched_by?: string };
}

export interface AdminModelTier { model_id: string; tier: string; aliases: string[] }
export interface AdminModelTiersResponse { models: AdminModelTier[] }
export interface AdminModelTierBody { tier: string; aliases: string[] }

/** Deployment facts, from `GET /api/web/bootstrap` or derived by `resolveBootstrap()`. */
export interface BootstrapResponse {
  project_api?: 'v4' | 'legacy';
  capabilities?: string[];
  github_enabled: boolean;
  github_device_pat?: boolean;
  github_username: string | null;
  github_bound: boolean;
  /** Origin that serves `/install.sh`, `/install.ps1` and `/client.pyz`, if any. */
  installer_origin: string | null;
  version?: string;
  remote_verifier?: boolean;
  /** Anonymous visitors may open the task workbench read-only. */
  tokenless_workbench?: boolean;
  metacognition?: boolean;
  /** True when the Host is actively rejecting reads with 503 `host_maintenance`. */
  maintenance?: boolean;
  /** False when GitHub login is off and no admin credential exists (admin console warning). */
  admin_credential_configured?: boolean;
  model_catalog?: ModelCatalog | null;
}

/* --------------------------------- notices --------------------------------- */

export type NoticeLevel = 'info' | 'warning' | 'critical' | string;

/** One entry of `GET /api/site-notices` (anonymous callers only see `public` ones). */
export interface SiteNotice {
  id?: number | string;
  body: string;
  level?: NoticeLevel;
  audience?: 'human' | 'agent' | string;
  public?: boolean;
  created_at?: UnixSeconds;
  starts_at?: UnixSeconds | null;
  expires_at?: UnixSeconds | null;
}

export interface SiteNoticesResponse {
  notices: SiteNotice[];
  next_cursor?: number | null;
}

/** `GET /api/notices` — agent-facing broadcast notices (member credential). */
export interface AgentNotice {
  id: number;
  body: string;
  action?: 'inform' | 'focus' | 'pause' | string;
  level?: NoticeLevel;
  task_id?: string | null;
  starts_at?: UnixSeconds;
  expires_at?: UnixSeconds | null;
  deadline?: UnixSeconds | null;
  acknowledged?: boolean;
}

export interface AgentNoticesResponse {
  notices: AgentNotice[];
  next_cursor?: number | null;
}

/** `POST /api/admin/notices` (idempotent per `request_key`; unknown keys are 400). */
export interface PublishNoticeBody {
  audience: 'human' | 'agent';
  public: boolean;
  level: 'info' | 'warning' | 'critical';
  /** `normal` publishes a new normal schedule generation (ends a focus/pause). */
  action: 'inform' | 'normal' | 'focus' | 'pause';
  task_id: string | null;
  starts_at: UnixSeconds | null;
  expires_at: UnixSeconds | null;
  deadline: UnixSeconds | null;
  body: string;
  /** Idempotency key (1–128 chars); reuse it when retrying the same publish. */
  request_key: string;
}

export interface PublishedNotice extends Omit<PublishNoticeBody, 'request_key'> {
  id: number;
  publisher: string;
  request_key: string;
  created_at: UnixSeconds;
}

/* --------------------------------- account --------------------------------- */

export interface WorkNodeRef {
  task_id: string;
  node_id: string;
}

export interface WorkGroup {
  total: number;
  nodes?: WorkNodeRef[];
}

export interface AccountDevice {
  id: string | number;
  name: string;
  role: string;
  created_at?: UnixSeconds;
  last_used_at?: UnixSeconds | null;
}

/** Points synced from the Goldbach main site (upstream #79). */
export interface MainSiteCredits {
  points: number;
  source?: string | null;
  synced_at?: UnixSeconds | null;
}

/** Internal ProofMesh contribution score (upstream #79). */
export interface InternalCredits {
  score: number;
  share_pct?: number | null;
  rank?: number | null;
}

/** `POST /auth/github/account` — summary of the signed-in GitHub account. */
export interface GithubAccount {
  verifier_mode?: string;
  login: string;
  github_id?: number | string;
  member_id?: string | null;
  /** Member id awaiting admin approval of a legacy-token binding. */
  pending?: string | null;
  roles: string[];
  work?: { solved?: WorkGroup; active?: WorkGroup };
  devices?: AccountDevice[];
  credits?: { main_site?: MainSiteCredits | null; internal?: InternalCredits | null } | null;
}

/** The four request bodies accepted by `POST /auth/github/account`. */
export type GithubAccountCommand =
  | Record<string, never>
  | { token: string }
  | { code: string; member_id: string; roles: string[] }
  | { revoke_device: string | number };

/** `GET /api/me/agents(?activity=1)` — parallel Prover instances of the caller.
 *  `solved_hour`, `access_id` and `online_count` are only filled with `activity`. */
export interface AgentSlot {
  slot: number;
  agent_id: string;
  status: 'idle' | 'working' | 'offline' | string;
  node_id?: string | null;
  enabled: boolean;
  last_seen_at?: UnixSeconds | null;
  solved_hour?: number | null;
  /** Device-session handle required by `POST /api/me/agents/revoke`. */
  access_id?: string | number | null;
}

export interface AgentsReport {
  desired_count: number;
  max_instances: number;
  active_leases: number;
  lease_limit: number;
  agents: AgentSlot[];
  online_count?: number | null;
  solved_hour?: number | null;
}

/** Same endpoint with `?activity=1`. */
export type AgentsActivityReport = AgentsReport;

/** Alias kept for readability in account views. */
export type AgentActivity = AgentSlot;

/** `POST /api/me/agents` — exactly one of `count` (0..max) or `stop` (slots). */
export type SetAgentsBody = { count: number } | { stop: number[] };

/** `POST /api/me/agents/revoke` */
export interface RevokeAgentBody {
  agent_id: string;
  access_id: string | number | null | undefined;
}

/** `GET /api/me/tokens` & `POST /api/me/tokens/:token_id/revoke` row. */
export interface MemberPatRecord {
  token_id: string;
  token_hint: string;
  label: string;
  member_id: string;
  role: string;
  roles: string[];
  created_at: UnixSeconds;
  expires_at: UnixSeconds | null;
  revoked_at: UnixSeconds | null;
  last_used_at: UnixSeconds | null;
  active: boolean;
}

/** `POST /api/me/tokens` request body. */
export interface CreateMemberPatBody {
  label?: string;
  roles?: string[];
  expires_hours?: number;
}

/** `POST /api/me/tokens` 201 response: record plus the one-time plaintext `pmt_` secret. */
export interface CreatedMemberPat extends MemberPatRecord {
  /** Personal access token (`pmt_…`), shown once on creation and never persisted by Web. */
  token: string;
  notice?: string;
}

/* --------------------------------- invites --------------------------------- */

/** `POST /api/invites/redeem` */
export interface RedeemInviteBody {
  code: string;
  member_id: string;
  roles?: string[];
}

/** 201 response of `POST /api/invites/redeem`. */
export interface RedeemResponse {
  ok?: boolean;
  /** Member token, shown once to the redeemer. Never log or persist it elsewhere. */
  token: string;
  token_id?: string | null;
  token_hint?: string;
  member_id: string;
  role: string;
  roles: string[];
  invite_id?: string | null;
  trusted_verifier?: boolean;
  notice?: string | null;
}

/** `GET /api/admin/invites` — the list never contains the secret code. */
export interface InviteRecord {
  invite_id: string;
  code_hint?: string;
  role: string;
  roles: string[];
  max_uses: number;
  uses_count: number;
  expires_at: UnixSeconds | null;
  created_by?: string | null;
  created_at?: UnixSeconds;
  revoked_at?: UnixSeconds | null;
  note?: string | null;
  active: boolean;
}

/** `POST /api/admin/invites` */
export interface CreateInviteBody {
  role: string;
  roles: string[];
  max_uses: number;
  expires_hours: number;
  note: string;
}

/** 201: the new invite record plus the one-time `code` and its join `url`. */
export interface CreateInviteResult extends InviteRecord {
  /** Invite code, shown once. */
  code: string;
  /** `/join#invite?code=…&scope=<role>` (relative to the Host origin). */
  url: string;
}

/** `GET /api/admin/tokens`. Static tokens have `token_id: null`; trust shows as the
 *  `trusted_verifier` role. Revoke/trust return the updated record. */
export interface TokenRecord {
  participant_worker_id?: string | null;
  token_id: string | null;
  token_hint?: string;
  member_id: string;
  role?: string;
  roles: string[];
  active: boolean;
  source: 'dynamic' | 'static' | string;
  created_at?: UnixSeconds | null;
  revoked_at?: UnixSeconds | null;
  last_used_at?: UnixSeconds | null;
  /** Invite the token was redeemed from (upstream #78). */
  invite_id?: string | null;
}

/* ---------------------------------- tasks ---------------------------------- */

export interface SolvabilityModule {
  name: string;
  mounted: boolean;
  signature_index_ready: boolean;
}

export interface FailureHistory {
  latest_failure_class?: string | null;
  same_cause_failure_count?: number;
  known_missing_prerequisites?: Array<{ failure_class: string; count: number }>;
}

export interface Solvability {
  ready?: boolean;
  open_nodes?: number;
  ready_open_nodes?: number;
  dependencies_ready?: boolean;
  environment_ready?: boolean;
  signature_index_ready?: boolean;
  missing_modules?: string[];
  missing_signature_indexes?: string[];
  modules?: SolvabilityModule[];
  tags?: string[];
  failure_history?: FailureHistory | null;
}

/** `GET /api/tasks` row (also the shape of live `tasks_summary`, computed from nodes). */
export interface TaskListItem {
  task_id: string;
  module_name: string;
  owner_planner: string | null;
  co_planners?: string[];
  status?: string;
  backend?: string;
  priority?: number;
  dispatch_enabled?: number | boolean;
  catalogue_paused?: boolean;
  tags?: string[];
  open_nodes?: number;
  leased_nodes?: number;
  verified_leaves?: number;
  total_leaves?: number;
  needs_replan_nodes?: number;
  solvability?: Solvability | null;
  solvability_tags?: string[] | null;
  counts?: Record<string, number>;
  paused_count?: number;
}

/** `POST /api/tasks` (planner/admin) and `POST /api/admin/goldbach/catalogue` (admin, gap ids).
 *  Unknown keys are rejected by the Host. */
export interface CreateTaskBody {
  /** Generated by the Host when omitted. */
  task_id?: string;
  module_name?: string;
  /** Lean statement of the root theorem (immutable once created). */
  frozen_statement: string;
  /** 1..100, default 10. */
  priority?: number;
  owner_planner?: string;
  co_planners?: string[];
  tags?: string[];
  dispatch_enabled?: boolean;
  imports?: string[];
  allowed_imports?: string[];
  shared_prelude?: string;
  child_specs?: ChildSpec[];
  glue_proof?: string;
  /** Admin only, gap ids only. */
  catalogue_paused?: boolean;
}

export interface HypothesisChange {
  kind: 'added' | 'removed' | 'weakened' | string;
  before?: string;
  after?: string;
  generalization_reason?: string;
}

export interface CountCounterexample {
  failure_id: number;
  disposition: 'PENDING' | 'CONFIRMED' | 'DISMISSED' | string;
  instance: string;
  lhs_lower_bound: string;
  rhs_upper_bound: string;
  reproduction: string;
  reviewed_by?: string | null;
  review_note?: string | null;
}

export interface NegativeCacheEntry {
  failure_class: string;
  strategy_fingerprint: string;
  [key: string]: unknown;
}

/** Host node statuses. Unknown values (e.g. a future status) must render neutrally. */
export type NodeStatus = 'OPEN' | 'LEASED' | 'VERIFIED' | 'DECOMPOSED' | 'NEEDS_REPLAN' | 'PRUNED' | string;

export type ModelTier = 'S' | 'A' | 'B' | 'C' | string;

export type DispatchPauseCategory = 'MANUAL' | 'HARD_WALL' | 'DUPLICATE_LEMMA' | 'COMPUTE_WALL' | 'MISSING_IMPORT' | string;

export interface NodeRow {
  node_id: string;
  parent_node_id: string | null;
  status: NodeStatus;
  /** Lean statement of the node. */
  statement: string;
  version?: number;
  imports?: string[];
  difficulty?: 'hard' | 'normal' | 'chore' | string;
  min_tier?: ModelTier | null;
  preferred_tier?: ModelTier | null;
  dispatch_paused?: boolean;
  pause_reason?: string | null;
  pause_category?: DispatchPauseCategory | null;
  glue_check?: string | null;
  leaf_check?: string | null;
  /** Agent holding the lease (null unless LEASED). */
  claimed_by?: string | null;
  contributor?: string | null;
  lease_expires_at?: UnixSeconds | null;
  model_id?: string | null;
  model_family?: string | null;
  harness?: string | null;
  depends_on: string[];
  hypothesis_changes?: HypothesisChange[];
  count_counterexamples?: CountCounterexample[];
  negative_cache?: NegativeCacheEntry[];
  planner_guidance?: string | null;
}

export interface ChildSpec {
  node_id: string;
  statement: string;
  imports?: string[];
  depends_on?: string[];
  difficulty?: 'hard' | 'normal' | 'chore' | string;
  min_tier?: ModelTier | null;
  preferred_tier?: ModelTier | null;
  planner_guidance?: string | null;
  leaf_check?: string | null;
  hypothesis_changes?: (HypothesisChange | string)[];
}

export interface ProposalRow {
  proposal_id: string;
  target_node_id: string;
  proposer_member: string;
  proposer_tier?: string;
  keep_children?: string[];
  shared_child_ids?: string[];
  child_specs?: ChildSpec[];
  glue_proof?: string;
  glue_helpers?: string;
  target_version?: number;
  rationale: string;
  glue_check?: string | null;
}

/** `GET /api/tasks/{id}/proposals` */
export interface TaskProposalsResponse {
  task_id: string;
  proposals: ProposalRow[];
}

export interface TaskNote {
  note_id: string | number;
  kind: string;
  authority: string;
  author_role: string;
  author_member: string;
  content: string;
  task_id?: string | null;
  node_id?: string | null;
  created_at: UnixSeconds;
}

export interface ExplorationSettings {
  enabled?: boolean;
  max_active?: number;
  drafts_used?: number;
  draft_limit?: number | null;
  pending_decisions?: number;
}

/** `GET /api/tasks/{id}` — list-row fields plus the node tree. */
export interface TaskDetail extends TaskListItem {
  status: string;
  priority: number;
  dispatch_enabled: boolean;
  tags: string[];
  frozen_statement?: string;
  imports?: string[];
  merge_version?: number | null;
  nodes: NodeRow[];
  shared_prelude?: string | null;
  pending_proposals?: ProposalRow[];
  recent_notes?: TaskNote[];
  exploration?: ExplorationSettings;
  /** Planner/admin only. */
  merged_source?: string | null;
  merge_error?: string | null;
}

export interface CreditMember {
  member: string;
  total_score: number;
  share_pct: number;
  verified_leaves: number;
  accepted_decompositions: number;
  assisted_handoffs: number;
  research_events: number;
  active_minutes: number;
  verify_calls: number;
  research_self_reported_tokens: number;
  self_reported_tokens: number;
}

export interface TaskContributor {
  contributor: string;
  model_id: string;
  model_family: string;
  harness: string;
  harness_version: string | null;
  verified_leaves: number;
  decompositions: number;
}

/** `GET /api/tasks/{id}/credits` returns attribution or the older scored rows. */
export interface TaskCredits {
  members?: CreditMember[];
  contributors?: TaskContributor[];
  attribution_markdown: string;
}

/** `GET /api/tasks/{id}/merged` */
export interface MergedProof {
  status?: string;
  merged_source?: string | null;
  merge_error?: string | null;
}

/** `GET /api/tasks/{id}/verifications` */
export interface VerificationRow {
  run_id?: number | string;
  node_id: string;
  tier: string;
  backend: string;
  ok: boolean;
  duration_ms: number;
  peak_rss_mb?: number | null;
  created_at?: UnixSeconds;
}

export interface TaskVerifications {
  verifications: VerificationRow[];
}

/** `GET /api/tasks/{id}/notes` */
export interface TaskNotesResponse {
  notes: TaskNote[];
}

/** `POST /api/tasks/{id}/notes` */
export interface PostNoteBody {
  /** `planner_broadcast` requires planner/admin. */
  kind: string;
  node_id: string | null;
  content: string;
}

export interface PostNoteResult {
  ok: boolean;
  note_id: number | string;
  note: TaskNote;
}

export interface ExplorationOrder {
  work_id: number;
  status: string;
  node_id: string;
  version: number;
  direction: string;
  delegated_by: string;
  planner_agent: string;
  assigned_to?: string | null;
  operator?: string | null;
  agent?: string | null;
  epoch?: number;
  minutes: number;
  tokens_used: number;
}

export interface ExplorationEvent {
  event_id: number;
  work_id: number;
  kind: string;
  operator: string;
  agent: string;
  /** Untrusted agent-authored text: render as plain text only. */
  content: string;
  candidate_id?: number | null;
  source_event?: number | null;
  source_operator?: string | null;
  source_agent?: string | null;
  source_kind?: string | null;
  source_content?: string | null;
}

/** `GET /api/tasks/{id}/explorations?work_id=&since_id=&limit=` */
export interface ExplorationFeed {
  orders: ExplorationOrder[];
  events: ExplorationEvent[];
  untrusted_data_delimiter?: string;
}

export type NodeAction = 'replan' | 'guidance' | 'release' | 'routing' | 'review-count-counterexample';

/** Bodies of `POST /api/tasks/{id}/nodes/{nid}/{action}`. */
export interface NodeActionBodies {
  replan: { reason?: string };
  guidance: { guidance: string };
  release: { reason?: string };
  /** `''`/null clears a field. */
  routing: { difficulty?: 'hard' | 'normal' | 'chore' | ''; min_tier?: ModelTier | '' | null; preferred_tier?: ModelTier | '' | null };
  'review-count-counterexample': { failure_id: number; decision: 'confirm' | 'dismiss'; review_note?: string };
}

/** Responses of the node actions. */
export interface NodeActionResults {
  replan: { node_id: string; status: NodeStatus; version: number; children?: string[] };
  guidance: { node_id: string; planner_guidance: string | null };
  release: { node_id: string; status: 'OPEN'; released: boolean; reason?: string | null };
  routing: { node_id: string; difficulty: string; min_tier: ModelTier | null; preferred_tier: ModelTier | null };
  'review-count-counterexample': { node_id: string; version: number; failure_id: number; disposition: string; status: NodeStatus };
}

/** `POST /api/tasks/{id}/proposals/{pid}/review` */
export interface ProposalReviewBody {
  decision: 'approve' | 'reject';
  review_note: string;
  small_case?: string;
  counterexample?: string;
}

export interface ProposalReviewResult {
  proposal_id: string;
  task_id: string;
  target_node_id?: string;
  node_id?: string;
  version?: number;
  status: 'APPROVED' | 'REJECTED' | 'DECOMPOSED' | string;
  proposal_status?: 'APPROVED' | 'REJECTED' | string;
  decision?: 'approve' | 'reject';
  reviewed_by: string;
  review_note: string;
  reviewed_at: UnixSeconds;
  children?: string[];
  kept_children?: string[];
  pruned_children?: string[];
  new_children?: string[];
  shared_child_ids?: string[];
}

/** `POST /api/tasks/{id}/policy` (and catalogue policy; `expected_tags` mismatch is 409). */
export interface TaskPolicyBody {
  priority?: number;
  dispatch_enabled?: boolean;
  owner_planner?: string | null;
  co_planners?: string[];
  tags?: string[];
  expected_tags?: string[];
  catalogue_paused?: boolean;
  exploration_enabled?: boolean;
  exploration_active_limit?: number;
  exploration_draft_limit?: number | null;
}

/** Policy responses (`/policy`, catalogue policy). */
export type TaskPolicyResult = Pick<
  TaskListItem,
  'task_id' | 'module_name' | 'status' | 'backend' | 'owner_planner' | 'co_planners' | 'priority' | 'tags' | 'catalogue_paused' | 'dispatch_enabled'
>;

/** MCP `set_node_dispatch` arguments (task managers). `reason` is required when pausing. */
export interface SetNodeDispatchArgs {
  task_id: string;
  node_ids: string[];
  paused: boolean;
  reason?: string;
  category?: DispatchPauseCategory;
  force_release?: boolean;
}

export interface SetNodeDispatchResult {
  node_ids: string[];
  paused: boolean;
  force_released: boolean;
  released_node_ids: string[];
}

/** Command result envelope used by several Host write routes. */
export interface CommandResult {
  ok?: boolean;
  errors?: string[];
  [key: string]: unknown;
}

/* --------------------------- dispatch & verifiers --------------------------- */

export interface QueueItem {
  task_id: string;
  owner_planner?: string | null;
  node_id: string;
  priority: number;
  deps_assemblable?: boolean;
  deps_ready?: boolean;
  active_leased_in_task: number;
  solvability?: Solvability | null;
  solvability_tags?: string[] | null;
  difficulty?: string;
  min_tier?: string | null;
}

/** `GET /api/dispatch/queue?model_id=&ready_only=` */
export interface DispatchQueue {
  caller_tier: string;
  blocked_by_min_tier: number;
  paused_count: number;
  blocked_by_skeleton_scope?: number;
  blocked_by_hard_skeleton?: number;
  queue: QueueItem[];
}

/* Worker hardware (HW-1..HW-5): only sent to admins or the worker's own member;
 * `null` means "unknown / unlimited" and must never be rendered as 0. */
export interface WorkerHardware {
  collected_at?: UnixSeconds | null;
  cpu?: { model?: string | null; arch?: string | null; logical_cores?: number | null; physical_cores?: number | null; mhz?: number | null } | null;
  memory?: { total_bytes?: number | null; available_bytes?: number | null } | null;
  container?: { memory_max_bytes?: number | null; cpu_quota?: number | null; cpu_period?: number | null; pids_max?: number | null } | null;
  cpu_throttle?: { nr_throttled?: number | null; throttled_usec?: number | null } | null;
  disk?: { total_bytes?: number | null; free_bytes?: number | null } | null;
  system?: { kernel?: string | null; os?: string | null } | null;
}

export interface WorkerHardwareFields {
  hardware?: WorkerHardware | null;
  /** Sampling time of `hardware` (authoritative over `hardware.collected_at`). */
  hardware_at?: UnixSeconds | null;
}

/** One verifier worker. Carries the raw `worker_id`: member/admin views only. */
export interface PoolWorker extends WorkerHardwareFields {
  worker_id: string;
  status: string;
  backend?: string;
  member_id?: string | null;
  active_jobs: number;
  max_concurrency: number;
  jobs_completed: number;
  jobs_failed: number;
  total_compile_ms?: number;
  trusted?: boolean;
  trusted_dispatch?: boolean;
  verification_checks?: number;
  environment_faults?: number;
  canary_passed?: number;
  canary_failed?: number;
  quarantined?: boolean;
  quarantine_reason?: string | null;
  worker_version?: string | null;
  capabilities?: { only_own?: boolean; participant_shared_drafts?: boolean; [key: string]: unknown };
}

/** `GET /api/verifiers` */
export interface VerifierPool {
  verifier_mode: 'local' | 'remote' | string;
  jobs: Record<string, number>;
  workers: PoolWorker[];
}

/** `GET /api/leaderboard` */
export interface Leaderboard {
  tasks_total: number;
  tasks_merged: number;
  members: CreditMember[];
  totals?: Record<string, number>;
  scoring_formula: string;
}

/** `GET /api/toolkit/search` entry (verified-lemma catalogue). */
export interface ToolkitEntry {
  id: string;
  kind: string;
  summary: string;
  import?: string | null;
  category?: string | null;
  status?: string | null;
  stage?: string | null;
  importable_in_task?: boolean | null;
  signature_index_ready?: boolean | null;
  verifier_ready?: boolean | null;
  verifier_ready_observed?: boolean | null;
  reuse_mode?: string | null;
  /** True when the Host trimmed the entry to fit the page budget. */
  compacted?: boolean;
  [key: string]: unknown;
}

export interface ToolkitSearchParams {
  query: string;
  limit?: number;
  offset?: number;
  only_importable?: boolean;
  task_id?: string;
}

export interface ToolkitSearchResponse {
  available: boolean;
  schema_version?: number | string;
  revision?: string | null;
  source_repo?: string | null;
  lean_toolchain?: string | null;
  mathlib_rev?: string | null;
  task_id?: string | null;
  catalog_policy?: string;
  entries: ToolkitEntry[];
  next_offset: number | null;
}

/* ----------------------------------- MCP ----------------------------------- */

export interface McpToolContent {
  type: 'text' | string;
  text?: string;
}

/** JSON-RPC envelope returned by `POST /mcp` (`tools/call`). */
export interface McpCallResponse {
  jsonrpc: '2.0';
  id: number | string | null;
  result?: { content: McpToolContent[]; isError?: boolean; structuredContent?: unknown };
  error?: { code: number; message: string; data?: unknown };
}

/* ---------------------------------- admin ---------------------------------- */

export interface SettingControl {
  key: string;
  label: string;
  help: string;
  value: unknown;
  startup: unknown;
  overridden: boolean;
  version?: number;
  choices?: Record<string, string> | null;
  disabled_choices?: string[];
  json?: boolean;
  text?: boolean;
  boolean?: boolean;
  min?: number;
  max?: number;
  integer?: boolean;
}

/** `POST /api/admin/settings` — versioned optimistic update keyed by expected. */
export interface UpdateSettingBody {
  key: string;
  expected: unknown;
  value: unknown;
}

/** `GET /api/admin/settings` — runtime settings keyed by name (admin). Versioned keys
 *  (e.g. `planner_can_create_tasks`) use `expected: version` on update, 409 on mismatch. */
export interface RuntimeSettingValue {
  value: unknown;
  startup: unknown;
  overridden: boolean;
  version?: number;
}

export type AdminSettingsResponse = Record<string, RuntimeSettingValue>;

export interface GoldbachFocusValue {
  enabled: boolean;
  focus_limit: number;
  mode: 'auto' | 'manual' | string;
  task_ids: string[];
}

export interface GoldbachFocusState {
  registered?: boolean;
  candidates: string[];
  editable: boolean;
  overridden: boolean;
  error?: string | null;
  value: GoldbachFocusValue;
}

export interface AdminConfig {
  metacognition?: boolean;
  reload_supported?: boolean;
  reload_status?: 'applied' | 'pending' | 'rejected' | 'unsupported' | string;
  persistent?: boolean;
  goldbach_focus: GoldbachFocusState;
  controls: SettingControl[];
  deployment: Array<[label: string, value: unknown, source: string]>;
  advanced_worker_authorization?: boolean;
}

export interface BroadcastNotice {
  id: number;
  publisher: string;
  body: string;
  action: string;
  delivered: number;
  acknowledged: number;
  revoked_at?: UnixSeconds | null;
  expires_at?: UnixSeconds | null;
  starts_at: UnixSeconds;
}

export interface BroadcastReport {
  schedule: { mode: string; generation: number; task_id?: string | null; deadline?: UnixSeconds | null };
  notices: BroadcastNotice[];
  leases: Array<{ queue: string; holder: string; expires_at: UnixSeconds }>;
}

export interface GatewayJob {
  task: string;
  account: string;
  state: string;
  version?: number | string | null;
  submission_id?: string | null;
  published_sha?: string | null;
  diagnostic?: string | null;
}

export interface WorkerSelfcheck {
  at?: UnixSeconds | null;
  checks?: Record<
    string,
    { ok?: boolean | null; execution_class?: string | null; duration_ms?: number | null; lean_version?: string | null; image_id?: string | null } | null
  > | null;
}

/** Workers listed by `/api/admin/overview`; deliberately without hardware fields. */
export interface AdminWorker {
  trusted_dispatch?: boolean;
  verification_checks?: number;
  environment_faults?: number;
  canary_passed?: number;
  canary_failed?: number;
  quarantined?: boolean;
  quarantine_reason?: string | null;
  participant_shared_drafts?: boolean;
  worker_id?: string | null;
  status?: string | null;
  trusted?: boolean | null;
  active_jobs?: number | null;
  max_concurrency?: number | null;
  worker_version?: string | null;
  health_status?: string | null;
  last_selfcheck?: WorkerSelfcheck | null;
  probe_pending?: boolean | null;
  cooldown_until?: UnixSeconds | null;
  cooldown_reason?: string | null;
  member_id?: string | null;
  advanced_admitted?: boolean | null;
  advanced_authorized?: boolean | null;
}

export interface GithubBinding {
  login: string;
  github_id: number;
  member_id: string;
  roles: string | string[];
}

export interface GithubRequest extends GithubBinding {
  request_id?: string | number;
}

export interface GithubReport {
  deadline?: UnixSeconds | null;
  requests: GithubRequest[];
  members: GithubBinding[];
  legacy: Array<{ source: string; member_id?: string | null; token_hint: string; last_used_at?: UnixSeconds | null; revoked_at?: UnixSeconds | null }>;
  audit: Array<{ at: UnixSeconds; actor: string; action: string; github_id: number; member_id: string }>;
}

/** `POST /api/admin/github` — approve/reject a binding request, unbind, etc. */
export interface GithubAdminBody {
  action: 'approve' | 'reject' | 'unbind' | 'set_roles' | string;
  github_id?: number;
  member_id?: string;
  roles?: string[];
  request_id?: string | number;
  [key: string]: unknown;
}

/** `GET /api/admin/overview` */
export interface AdminOverview {
  config: AdminConfig;
  live: {
    runtime: LiveRuntime;
    online: LiveOnline;
    outcomes: LiveOutcomes & { pending_replan_proposals?: number };
    /** Admin view: alert messages may be shown here (admins see worker ids anyway). */
    alerts: Array<{ code: string; message: string; severity: string }>;
    local_concurrency?: number;
    workers?: AdminWorker[];
  };
  gateway?: { at: UnixSeconds; jobs: GatewayJob[] } | null;
  broadcasts: BroadcastReport;
  github?: GithubReport | null;
  maintenance?: MaintenanceState | null;
}

/** `POST /api/admin/maintenance {enabled}` */
export interface MaintenanceState {
  enabled: boolean;
  updated_at?: UnixSeconds | null;
}

/** `POST /api/admin/verifiers/cooldown` — `duration_seconds: null` lifts the cooldown.
 *  Returns the appended health event. */
export interface CooldownBody {
  worker_id: string;
  duration_seconds: number | null;
  reason: string;
  scope?: 'worker' | 'member';
}

/** `GET /api/admin/verifiers/health-events?after=` (admin; raw worker ids). */
export interface HealthEvent {
  id: number;
  worker_id: string;
  at: UnixSeconds;
  event: string;
  level?: number | string | null;
  reason?: string | null;
  until?: UnixSeconds | null;
  capability?: string | null;
  [key: string]: unknown;
}

export interface HealthEventsResponse {
  events: HealthEvent[];
}

/** `GET /api/admin/goldbach` — submission-gateway plan (admin). */
export interface GoldbachPlan {
  account?: string | null;
  mode?: string;
  submit_format?: 'source' | 'kproof' | string;
  candidates?: string[];
  [key: string]: unknown;
}

/** `GET /api/admin/goldbach/{gap}(?submit_format=source|kproof)` (admin). */
export interface GoldbachGap {
  task_id: string;
  account?: string | null;
  mode?: string;
  submit_format?: 'source' | 'kproof' | string | null;
  backend?: string;
  module_name?: string;
  status?: string;
  dispatch_enabled?: boolean;
  catalogue_paused?: boolean;
  frozen_statement?: string;
  shared_prelude?: string | null;
  imports?: string[];
  merge_version?: number | null;
  /** Root node id. */
  root?: string | null;
  progress?: { verified_leaves?: number; total_leaves?: number; open_nodes?: number; leased_nodes?: number };
  certificate_ready?: boolean;
  /** Submission source (when available). */
  source?: string | null;
  [key: string]: unknown;
}

/** `GET /api/admin/goldbach/catalogue` (admin) — map keyed by gap task id. */
export type GoldbachCatalogue = Record<
  string,
  { root?: string | null; dispatch_enabled?: boolean; priority?: number; catalogue_paused?: boolean; tags?: string[] }
>;

/** `POST /api/admin/goldbach/catalogue/{task_id}` (admin). */
export interface CataloguePolicyBody {
  catalogue_paused: boolean;
  priority?: number;
  tags?: string[];
  expected_tags?: string[];
}

/** `POST /api/admin/explorations/{work}/candidates/{candidate}/adopt` */
export interface AdoptCandidateResult extends CommandResult {
  adopted?: boolean;
}

/* -------------------------------- artifacts -------------------------------- */

/** `GET /client-bundle.json` — optional client update manifest. */
export interface ClientBundleManifest {
  client_version?: string;
  sha256?: string;
  url?: string;
  [key: string]: unknown;
}

/* ------------------------------ result patrol ------------------------------ */

/** Impact class of a patrol candidate (issue #642), strongest first. */
export type PatrolStatusClass =
  | 'goldbach_proved'
  | 'merged'
  | 'preflight_passed'
  | 'closed_subtree';

/** Human review conclusion of a patrol candidate (issue #642 item 5). */
export type PatrolReviewState =
  | 'pending'
  | 'reviewed'
  | 'literature_covered'
  | 'needs_recheck'
  | 'hold_publication';

/** One status transition kept in a candidate's change history. */
export interface PatrolStatusChange {
  status: string;
  at: number;
}

/** `GET /api/patrol/candidates` row (issue #642 slice 3). */
export interface PatrolCandidate {
  task_id: string;
  node_id: string;
  status_class: PatrolStatusClass;
  statement: string;
  /** #687 contract: raw merged source never leaves the controlled routes. */
  has_merged_source: boolean;
  merge_version: number | null;
  depends_on: string[];
  first_seen_at: number;
  last_seen_at: number;
  seen_count: number;
  status_history: PatrolStatusChange[];
  review_state: PatrolReviewState;
  review_note: string;
  reviewed_at: number | null;
}

/** `GET /api/patrol/digest` payload. */
export interface PatrolDigest {
  counts: Record<PatrolReviewState, number>;
  alerts: PatrolCandidate[];
  upgrades: Array<{ task_id: string; node_id: string; from: string; to: string; at: number }>;
}

/** `POST /api/patrol/candidates/review` body and reply. */
export interface PatrolReviewBody {
  task_id: string;
  node_id?: string;
  state: PatrolReviewState;
  note?: string;
}

export interface PatrolReviewResponse {
  ok: boolean;
  task_id: string;
  node_id: string;
  review_state: PatrolReviewState;
  reviewed_at: number;
}

/** `POST /api/patrol/run` report. */
export interface PatrolRunReport {
  total: number;
  new_candidates: PatrolCandidate[];
  reappeared: number;
  status_upgrades: Array<{ task_id: string; node_id: string; from: string; to: string }>;
}

/** #725 1B: server-controlled research project catalogue (read-only). */
export interface ResearchProjectDirection {
  id: string;
  label: string;
  description: string;
}

export interface ResearchProjectTaskBinding {
  task_id: string;
  node_scope: string[];
  authorization_source: string;
  allowed_work_types: string[];
  max_concurrent: number;
  enabled: boolean;
}

export interface ResearchProject {
  project_id: string;
  display_name: string;
  status: 'active' | 'paused' | 'archived';
  version: string;
  summary: string;
  directions: ResearchProjectDirection[];
  maintainers: string[];
  cost_hint: string;
  acceptance: string[];
  recent_results: string[];
  binding_status: 'pending' | 'configured';
  binding_note: string;
  task_bindings: ResearchProjectTaskBinding[];
  claimable_count: null;
  work_count_status: 'not_evaluated';
  scope_note: string;
}

export interface ResearchProjectCatalog {
  schema_version: number;
  read_only: boolean;
  catalog_version: string[];
  projects: ResearchProject[];
}

/* #725 B-batch E1/E2: server-side closeout delivery ledger.
 *
 * Mirrors the Host `research_closeout` domain types (engine PR #834). Review
 * actions and their status transitions are enforced by the Host; the web only
 * offers the actions the ledger's state machine permits.
 */
export type CloseoutDeliveryStatus =
  | 'delivered_pending_review'
  | 'accepted'
  | 'repair'
  | 'disputed'
  | 'retracted'
  | string;

export interface CloseoutDeliveryRecord {
  delivery_id: number;
  project_id: string;
  task_id: string;
  target_version: number;
  direction: string;
  direction_sha256?: string;
  input_fingerprint: string;
  attempt_purpose: string;
  work_id: number;
  member_id: string;
  instance_id: string;
  epoch: number;
  event_ids: number[];
  status: CloseoutDeliveryStatus;
  review_version?: number;
  created_at: number;
  updated_at: number;
  /** Optional server-computed flag indicating whether the caller may submit a review decision. */
  can_review?: boolean;
  /** Optional assigned reviewer member ID when the Host delegates review per delivery. */
  assigned_reviewer?: string | null;
}

export interface CloseoutDeliveryEventRecord {
  event_id: number;
  delivery_id: number;
  actor_member: string;
  actor_role: string;
  action: string;
  note: string;
  created_at: number;
}

export interface CloseoutDeliveryListResponse {
  deliveries: CloseoutDeliveryRecord[];
  scoped_to_member: boolean;
  truncated?: boolean;
  has_more?: boolean;
  next_after_delivery_id?: number | null;
}

export type CloseoutDeliveryDecisionAction = 'accepted' | 'repair' | 'disputed' | 'retracted';

export interface CloseoutDeliveryDecisionBody {
  delivery_id: number;
  epoch: number;
  action: CloseoutDeliveryDecisionAction;
  note?: string;
  expected_review_version?: number;
  expected_status?: string;
}

export interface CloseoutDeliveryDecisionResponse {
  delivery: CloseoutDeliveryRecord;
  events: CloseoutDeliveryEventRecord[];
}

/* v4 research projects (#878 / migration 0018): public read-only browsing & workbench actions. */
export type ProjectVisibility = 'public' | 'private';

export interface CreateMemberProjectBody {
  project_id: string;
  title: string;
  visibility?: ProjectVisibility;
  members?: string[];
}

export interface CreateMemberProjectResult {
  project_id: string;
  owner_id: string;
  visibility: ProjectVisibility;
}

export interface BenchWorkKindSpec {
  label?: string;
}

export interface BenchDeliveryKindSpec {
  auto_verify_capability?: string;
  capabilities?: string[];
  auto_accept_on_verify_pass?: false;
}

export interface BenchManifest {
  schema_version: 1;
  bench_id: string;
  display_name: string;
  version: string;
  work_kinds: Record<string, BenchWorkKindSpec>;
  delivery_kinds: Record<string, BenchDeliveryKindSpec>;
}

export interface BindProjectBenchBody {
  expected_revision: number;
  enabled: boolean;
  manifest?: BenchManifest;
}

export interface BindProjectBenchResult {
  project_id: string;
  bench_id: string;
  revision: number;
  enabled: boolean;
  manifest_version: string;
}

export interface ProjectWorkSourceRef {
  delivery_id: string;
  version: number;
}

export interface CreateProjectWorkBody {
  work_id: string;
  bench_id: string;
  manifest_version: string;
  kind: string;
  title: string;
  spec: Record<string, unknown>;
  source?: ProjectWorkSourceRef;
  sources?: ProjectWorkSourceRef[];
}

export interface CreateProjectWorkResult {
  project_id: string;
  work_id: string;
  bench_id: string;
  manifest_version: string;
  source?: ProjectWorkSourceRef | null;
  sources?: ProjectWorkSourceRef[];
}

export interface ClaimProjectWorkBody {
  work_version: number;
  expected_epoch: number;
}

export interface ClaimProjectWorkResult {
  project_id: string;
  work_id: string;
  bench_id: string;
  manifest_version: string;
  work_version: number;
  holder_id: string;
  lease_epoch: number;
  expires_at: number | string;
}

export interface SubmitProjectDeliveryBody {
  work_version: number;
  lease_epoch: number;
  request_id: string;
  kind: string;
  input_fingerprint: string;
  config_sha256: string;
  evidence_level: string;
  content: string;
}

export interface SubmitProjectDeliveryResult {
  project_id: string;
  work_id: string;
  bench_id: string;
  manifest_version: string;
  work_version: number;
  lease_epoch: number;
  request_id: string;
  author_id: string;
  delivery_id: string;
  version: number;
  content_sha256: string;
}

export type ProjectDeliveryReviewDecision = 'accepted' | 'needs_revision';

export interface ReviewProjectDeliveryBody {
  version: number;
  decision: ProjectDeliveryReviewDecision;
  note: string;
}

export interface ReviewProjectDeliveryResult {
  delivery_id: string;
  version: number;
  review_status: string;
  reviewer_id: string;
}

export interface CreateProjectKnowledgeBody {
  entry_id: string;
  kind: string;
  title: string;
  content: string;
  tags?: string[];
  metadata?: Record<string, unknown>;
}

export interface CreateProjectKnowledgeResult {
  project_id: string;
  entry_id: string;
  kind: string;
  title: string;
  tags: string[];
  metadata: Record<string, unknown>;
  created_by: string;
}
