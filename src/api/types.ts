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

import type { LiveOutcomes, LiveRoleCounts, LiveRuntime, LiveVerifiers } from './live';

export type Json = Record<string, unknown>;

/** Unix seconds (float) as sent by the Host. */
export type UnixSeconds = number;

/* ------------------------------- deployment -------------------------------- */

/** Official installer channel advertised by the Host, independent of its domain. */
export type InstallerChannel = 'dev' | 'stable';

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
  installer_origin?: string | null;
  installer_channel?: InstallerChannel | null;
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
  /** Whether named planners may create new tasks (operator kill-switch, C-010). */
  planner_can_create_tasks?: boolean;
  /** Human planners may approve replan proposals via Web Console. */
  planner_can_approve_replan?: boolean;
  /** MCP autonomous replan approval is permanently `false` on v4.2+ Hosts (DEC-33 Option A). */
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

export type ModelTierSource =
  | 'catalog'
  | 'routing_default'
  | 'override'
  | 'routing_override'
  | 'pattern'
  | 'reserved'
  | 'unknown'
  | (string & {});

export interface AdminModelTier {
  version: string;
  model_id: string;
  tier: string;
  aliases: string[];
  source?: ModelTierSource;
}

export interface AdminModelTierAuditEntry {
  id?: number | string;
  actor: string;
  changed_at: string | number;
  action: 'put' | 'delete' | (string & {});
  model_id: string;
  tier?: string | null;
  aliases: string[];
}

export interface AdminModelTiersResponse {
  models: AdminModelTier[];
  audit?: AdminModelTierAuditEntry[];
}

export interface AdminModelTierBody {
  tier: string;
  aliases: string[];
}

export interface TierReloadSummary {
  version: number;
  digest: string;
  global_rule_count: number;
  member_rule_count: number;
  member_count: number;
}

/** Deployment facts, from `GET /api/web/bootstrap` or derived by `resolveBootstrap()`. */
export interface BootstrapResponse {
  planner_flow?: boolean;
  project_api?: 'v4' | 'legacy';
  capabilities?: string[];
  github_enabled: boolean;
  github_device_pat?: boolean;
  github_username: string | null;
  github_bound: boolean;
  /** Origin that serves `/install.sh`, `/install.ps1` and `/client.pyz`, if any. */
  installer_origin: string | null;
  /** Absent or null on older/custom Hosts without an explicit channel. */
  installer_channel?: InstallerChannel | null;
  version?: string;
  remote_verifier?: boolean;
  /** Anonymous visitors may open the task workbench read-only. */
  tokenless_workbench?: boolean;
  /** Only an explicit true enables paged task reads. */
  task_tree_pages?: boolean;
  /** Server-paged `/api/tasks?view=catalog` directory reads on `/workbench`. */
  task_catalog_pages?: boolean;
  /** Server applies topic, internal and archived filters before counting and paging. */
  task_catalog_scope?: boolean;
  /** True when `/api/cluster/live?omit=tasks_summary` embeds exact `outcomes.task_status_counts`. */
  live_task_status_counts?: boolean;
  /** Compact `/api/tasks/{id}/tree?view=editor` node selector index without Lean statements. */
  task_editor_index?: boolean;
  /** Compact `/api/tasks?view=switcher` `{task_id, module_name}` list for detail header switching. */
  task_switcher?: boolean;
  metacognition?: boolean;
  /** True when the Host is actively rejecting reads with 503 `host_maintenance`. */
  maintenance?: boolean;
  /** False when GitHub login is off and no admin credential exists (admin console warning). */
  admin_credential_configured?: boolean;
  model_catalog?: ModelCatalog | null;
}

export interface TaskCatalogQuery extends TaskScope {
  page?: number;
  limit?: number;
  q?: string;
  status?: string;
  attention?: boolean;
  leased?: boolean;
  sort?: 'recent' | 'leased-asc' | 'leased-desc';
}

export interface TaskCatalogPage {
  items: TaskListItem[];
  page: number;
  limit: number;
  total: number;
  has_more: boolean;
  status_counts?: Partial<Record<string, number>>;
  attention_count?: number;
}

export interface TaskSwitcherChoice {
  task_id: string;
  module_name: string;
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
  solved_at?: UnixSeconds | null;
}

export interface WorkGroup {
  total: number;
  nodes?: WorkNodeRef[];
}

export type PointSource = 'proof' | 'decomposition' | 'handoff' | 'research' | 'compute';

/** `GET /api/me/points` when the Host advertises `member_points`. */
export interface AccountPointsDetails {
  member_id: string;
  breakdown?: Partial<Record<PointSource, number>>;
  entries?: (WorkNodeRef & { source: PointSource; score: number; settled_at?: UnixSeconds })[];
  daily?: { day: string; score: number }[];
  lease_quota?: { extra_leases: number; points_since_last: number; points_until_next: number | null };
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
  /** Live internal contribution credits populated from `internal_score_events` (DEC-07 Option A; optional when empty/unavailable). */
  credits?: { main_site?: MainSiteCredits | null; internal?: InternalCredits | null } | null;
}

/** `GET /api/me/agents(?activity=1)` — parallel Prover instances of the caller.
 *  `solved_hour`, `access_id` and `online_count` are only filled with `activity`. */
export interface AgentActivity {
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

/** One node currently in formal Lean verification for the caller (`ProofMesh#1353`). */
export interface AgentVerifyingEntry {
  node_id: string;
  claimed_by?: string | null;
  quota_occupied: boolean;
  task_id?: string | null;
}

export interface MemberWork {
  task_ref: string;
  node_ref: string;
  agent_ref: string | null;
  /** Internal join key only. A claim does not identify subsequent submitters. */
  claim_token_id: string | null;
  phase: 'solving' | 'verifying' | 'verified';
  quota_occupied: boolean;
  expires_at: UnixSeconds | null;
  last_activity_at: UnixSeconds | null;
}

export interface AgentsReport {
  /** Current nodes and distinct nodes verified in the past hour. Absent on older Hosts. */
  work?: MemberWork[];
  /** Last observed MCP ping per PAT. No process or Agent identity is implied. */
  pat_pings?: Record<string, UnixSeconds>;
  desired_count: number;
  max_instances: number;
  active_leases: number;
  lease_limit: number;
  /** Present on Hosts implementing ProofMesh#1353/#1377; omitted on legacy Hosts. */
  solving_count?: number | null;
  verifying_count?: number | null;
  remaining_leases?: number | null;
  verifying?: AgentVerifyingEntry[] | null;
  agents: AgentActivity[];
  online_count?: number | null;
  solved_hour?: number | null;
}

/** Same endpoint with `?activity=1`. */
export type AgentsActivityReport = AgentsReport;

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

/* --------------------------------- tokens ---------------------------------- */

/** `GET /api/admin/tokens`. Static tokens have `token_id: null`; trust shows as the
 *  `trusted_verifier` role. Revoke/trust return the updated record. */
export interface TokenRecord {
  participant_worker_id?: string | null;
  token_id: string | null;
  token_hint?: string;
  label?: string | null;
  member_id: string;
  role?: string;
  roles: string[];
  active: boolean;
  source: 'dynamic' | 'static' | string;
  created_at?: UnixSeconds | null;
  expires_at?: UnixSeconds | null;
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
  blockers?: string[] | null;
  modules?: SolvabilityModule[];
  tags?: string[];
  failure_history?: FailureHistory | null;
}

export interface TaskScope {
  topic?: string;
  include_internal?: boolean;
  include_archived?: boolean;
}

export interface TaskCatalogueFields {
  topic?: string;
  is_internal?: boolean;
  parent_task_id?: string | null;
  catalogue_archived?: boolean;
}

/** `GET /api/tasks` row (also the shape of live `tasks_summary`, computed from nodes). */
export interface TaskListItem extends TaskCatalogueFields {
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
  verifying_nodes?: number;
  verified_leaves?: number;
  total_leaves?: number;
  needs_replan_nodes?: number;
  pending_replan_proposals?: number;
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
  version?: number;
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
  version?: number;
  failure_class: string;
  strategy_fingerprint: string;
  [key: string]: unknown;
}

/** Host node statuses. Unknown values (e.g. a future status) must render neutrally. */
export type NodeStatus =
  | 'OPEN'
  | 'LEASED'
  | 'STAGED'
  | 'VERIFYING'
  | 'VERIFIED'
  | 'DECOMPOSED'
  | 'NEEDS_REPLAN'
  | 'PRUNED'
  | string;

export type ModelTier = 'S' | 'A' | 'B' | 'C' | string;

export type DispatchPauseCategory = 'MANUAL' | 'HARD_WALL' | 'DUPLICATE_LEMMA' | 'COMPUTE_WALL' | 'MISSING_IMPORT' | string;

export interface NodeDetail {
  /** Full fields provided by Hosts with paged trees. */
  statement?: string;
  depends_on?: string[];
  task_id: string;
  node_id: string;
  version: number;
  status: NodeStatus;
  planner_guidance: string;
  pause_reason: string;
  pause_category: string;
  imports: string[];
  verified_body: string | null;
  verified_helpers: string | null;
}

export interface NodeRow {
  has_active_shared_children?: boolean;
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
  draft_lease_matches?: boolean;
  /** Agent holding the lease (null unless LEASED). */
  claimed_by?: string | null;
  /** Absent on older Hosts, null outside an active lease. */
  lease_epoch?: number | null;
  contributor?: string | null;
  lease_expires_at?: UnixSeconds | null;
  model_id?: string | null;
  model_family?: string | null;
  harness?: string | null;
  depends_on: string[];
  hypothesis_changes?: HypothesisChange[];
  /** Current node version only. Older Hosts may omit both the flag and the legacy arrays. */
  has_failure_history?: boolean | null;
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
  /** Server Unix timestamp for skew-adjusted lease countdowns (T04 C-009). */
  server_time?: UnixSeconds;
  /** Untrusted peer-data spotlighting delimiter for `recent_notes` (T04 C-011). */
  untrusted_data_delimiter?: string;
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
  online?: boolean;
  /** True only when the member has opted into a public contributor profile (#347). */
  profile_public?: boolean;
  solve_score?: number;
  compute_score?: number;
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

/** `GET /api/tasks/{id}/notes` */
export interface TaskNotesResponse {
  notes: TaskNote[];
  untrusted_data_delimiter?: string;
  latest_note_id?: number;
  peer_policy?: string;
}

export type NodeAction = 'guidance' | 'release' | 'routing' | 'review-count-counterexample';

/** Bodies of `POST /api/tasks/{id}/nodes/{nid}/{action}`. */
export interface NodeActionBodies {
  guidance: { guidance: string; expected: Pick<NodeDetail, 'version' | 'planner_guidance'> };
  release: { reason?: string; expected_lease_epoch: number };
  /** `''`/null clears a field. */
  routing: { difficulty?: 'hard' | 'normal' | 'chore' | ''; min_tier?: ModelTier | '' | null; preferred_tier?: ModelTier | '' | null };
  'review-count-counterexample': { failure_id: number; decision: 'confirm' | 'dismiss'; review_note?: string };
}

/** Responses of the node actions. */
export interface NodeActionResults {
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
  expected_co_planners?: string[];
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

/** Canonical MCP `update_node(action="dispatch")` arguments. `reason` is required when pausing. */
export interface SetNodeDispatchArgs {
  task_id: string;
  node_ids: string[];
  paused: boolean;
  reason?: string;
  category?: DispatchPauseCategory;
  force_release?: boolean;
  expected_lease_epoch?: number;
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

export type WorkerHealthStatus =
  | 'HEALTHY'
  | 'STARTING'
  | 'DEGRADED'
  | 'COOLDOWN'
  | 'PROBING'
  | 'QUARANTINED'
  | 'OFFLINE'
  | string;

/** One verifier worker. Carries the raw `worker_id`: member/admin views only. */
export interface PoolWorker extends WorkerHardwareFields {
  worker_id: string;
  display_name?: string | null;
  status: string;
  backend?: string;
  member_id?: string | null;
  active_jobs: number;
  max_concurrency: number;
  available_slots?: number;
  available_trusted_slots?: number;
  available_draft_slots?: number;
  jobs_completed: number;
  jobs_failed: number;
  total_compile_ms?: number;
  ready?: boolean;
  trusted?: boolean;
  trusted_dispatch?: boolean;
  health_status?: WorkerHealthStatus | null;
  probe_pending?: boolean | null;
  cooldown_until?: UnixSeconds | null;
  cooldown_reason?: string | null;
  last_selfcheck?: WorkerSelfcheck | null;
  capacity_reason?: string | null;
  capacity_expires_at?: UnixSeconds | null;
  degraded_reason?: string | null;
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
  /** Available slots may overlap. Legacy hosts only provide combined job counts. */
  available_trusted_slots?: number;
  available_draft_slots?: number;
  queued_trusted_jobs?: number;
  queued_draft_jobs?: number;
  verifier_mode: 'local' | 'remote' | string;
  backend?: string;
  online_workers?: number;
  total_workers?: number;
  jobs: Record<string, number>;
  workers: PoolWorker[];
}

export interface HistoricalMemberSummary {
  rank: number;
  member: string;
  total_score: number;
  share_pct: number;
  verified_leaves?: number;
  accepted_decompositions?: number;
  assisted_handoffs?: number;
}

export interface HistoricalMemberResponse {
  scoring_source?: string;
  historical_members_total?: number;
  member_summary: HistoricalMemberSummary | null;
}

/** Public-safe contribution achievement item for contributor profiles (#347 / #348). */
export interface ContributorProfileAchievement {
  task_id: string;
  node_id: string;
  task_title?: string | null;
  source?: PointSource | string | null;
  score?: number | null;
  completed_at?: UnixSeconds | null;
}

/** Editable member profile settings (`GET/PUT /api/me/profile`). */
export interface ContributorProfileSettings {
  member_id: string;
  display_name?: string | null;
  bio?: string | null;
  public: boolean;
  show_rank?: boolean;
  show_trend?: boolean;
  featured_nodes?: Array<{ task_id: string; node_id: string }>;
  updated_at?: UnixSeconds | null;
}

export interface ContributorProfileUpdateBody {
  display_name?: string | null;
  bio?: string | null;
  public: boolean;
  show_rank?: boolean;
  show_trend?: boolean;
  featured_nodes?: Array<{ task_id: string; node_id: string }>;
}

/** Visitor-scoped contributor profile response (`GET /api/profiles/{member_id}`).
 *  Server filters all fields by caller permission and never returns tokens,
 *  devices, private tasks, or unauthorized rankings. */
export interface PublicContributorProfile {
  member_id: string;
  github_login?: string | null;
  display_name?: string | null;
  bio?: string | null;
  public: boolean;
  roles?: string[];
  online?: boolean;
  updated_at?: UnixSeconds | null;
  metrics?: {
    total_score?: number | null;
    completed_proofs?: number | null;
    active_days?: number | null;
    rank?: number | null;
    share_pct?: number | null;
    board_label?: string | null;
  } | null;
  daily?: Array<{ day: string; score: number }>;
  featured?: ContributorProfileAchievement[];
  recent_achievements?: ContributorProfileAchievement[];
}

/** `GET /api/leaderboard` */
export interface Leaderboard {
  scoring_source?: string;
  tasks_total: number;
  tasks_merged: number;
  members: CreditMember[];
  totals?: Record<string, number>;
  scoring_formula: string;
  historical_available?: boolean;
  historical_members_total?: number;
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
  tier_reload_supported?: boolean;
  tier_reload_status?: 'ready' | 'unconfigured' | string;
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
  ready?: boolean | null;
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
  available_slots?: number | null;
  available_trusted_slots?: number | null;
  available_draft_slots?: number | null;
  worker_version?: string | null;
  health_status?: WorkerHealthStatus | null;
  last_selfcheck?: WorkerSelfcheck | null;
  probe_pending?: boolean | null;
  cooldown_until?: UnixSeconds | null;
  cooldown_reason?: string | null;
  capacity_reason?: string | null;
  capacity_expires_at?: UnixSeconds | null;
  degraded_reason?: string | null;
  member_id?: string | null;
  display_name?: string | null;
  advanced_admitted?: boolean | null;
  advanced_authorized?: boolean | null;
}

export interface GithubBinding {
  profile_version?: number;
  /** Per-member override. null follows the global hourly limit. */
  hourly_task_limit?: number | null;
  login: string;
  github_id: number;
  member_id: string;
  roles: string | string[];
}

export interface GithubRequest extends GithubBinding {
  request_id?: string | number;
}

export interface GithubMemberPage {
  members: GithubBinding[];
  total: number;
  admin_count: number;
}

export interface PlannerStatus {
  is_planner: boolean;
  roles: string[];
  audit_status: 'none' | 'provisional' | 'approved' | 'revoked';
  hourly_task_limit: number;
  hourly_task_limit_overridden: boolean;
  used_in_last_hour: number;
  remaining_this_hour: number;
  next_reset_in_secs: number;
  cooldown_until: UnixSeconds | null;
}

export type FeedbackCategory = 'quota_increase' | 'planner_appeal' | 'planner_help' | 'general';
export type FeedbackStatus = 'pending' | 'approved' | 'rejected' | 'resolved';

export interface FeedbackSubmission {
  category: FeedbackCategory;
  title: string;
  body: string;
  requested_hourly_limit?: number | null;
}

export interface FeedbackTicket extends FeedbackSubmission {
  profile_version?: number;
  ticket_id: string;
  member_id: string;
  status: FeedbackStatus;
  created_at: UnixSeconds;
  updated_at: UnixSeconds;
  granted_hourly_limit?: number | null;
  admin_reply?: string | null;
  handled_at?: UnixSeconds | null;
  handled_by?: string | null;
}

export interface PendingPlanner {
  profile_version?: number;
  member_id: string;
  github_login?: string | null;
  audit_status: 'provisional';
  applied_at: UnixSeconds;
  hourly_task_limit: number;
  hourly_task_limit_overridden: boolean;
  low_quality_split_count?: number | null;
  reflector_rejection_count?: number | null;
  low_quality_split_penalty?: number | null;
}

export interface AdminFeedbackPage {
  tickets: FeedbackTicket[];
  total: number;
  provisional_planners: PendingPlanner[];
  planner_total: number;
}

export interface FeedbackQuery {
  status?: FeedbackStatus | '';
  category?: FeedbackCategory | '';
  member_id?: string;
  q?: string;
  limit?: number;
  offset?: number;
  planner_limit?: number;
  planner_offset?: number;
}

export interface FeedbackResolution {
  expected_profile_version?: number;
  status: Exclude<FeedbackStatus, 'pending'>;
  admin_reply: string;
  grant_hourly_limit?: number;
}

export interface PlannerAudit {
  expected_profile_version?: number;
  member_id: string;
  action: 'approve' | 'revoke';
  review_note?: string;
  cooldown_hours?: number;
}

export interface GithubReport {
  member_search?: boolean;
  deadline?: UnixSeconds | null;
  requests: GithubRequest[];
  members: GithubBinding[];
  legacy: Array<{ source: string; member_id?: string | null; token_hint: string; last_used_at?: UnixSeconds | null; revoked_at?: UnixSeconds | null }>;
  audit: Array<{ at: UnixSeconds; actor: string; action: string; github_id: number; member_id: string }>;
}

/** `POST /api/admin/github` — update member roles or deactivate a member with optimistic `expected_roles` CAS. */
export interface GithubAdminBody {
  action: 'roles' | 'remove';
  github_id: number;
  roles?: string[];
  expected_roles?: string[];
}

/** Online summary emitted by `pm-service::live::verifiers::project_admin_live` (integer `planners`/`provers`). */
export interface AdminLiveOnline {
  total_nodes?: number;
  role_counts?: LiveRoleCounts;
  planners?: number;
  provers?: number;
  verifiers?: LiveVerifiers;
}

export interface NodeAttribution {
  node_id: string;
  task_id: string;
  status: NodeStatus;
  difficulty: string;
  contributor: string | null;
  canonical_member: string | null;
}

export interface ContributorChange {
  id: number;
  actor: string;
  old_contributor: string | null;
  new_contributor: string;
  reason: string;
  at: UnixSeconds;
}

export interface AdminNodeDetail extends NodeAttribution {
  history: ContributorChange[];
}

export interface ContributorCorrectionBody {
  contributor: string;
  reason: string;
  /** Always compare the exact value displayed at confirmation, including null. */
  expected_contributor: string | null;
}

export interface ContributorCorrectionResult extends NodeAttribution {
  old_contributor: string | null;
  new_contributor: string;
  changed: boolean;
  audit_id: number | null;
}

/** `GET /api/admin/overview` */
export interface AdminOverview {
  config: AdminConfig;
  tier_reload?: TierReloadSummary | null;
  live: {
    runtime: LiveRuntime;
    online: AdminLiveOnline;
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

/** `GET /api/admin/goldbach` — submission-gateway plan (admin). */
export interface GoldbachPlan {
  account?: string | null;
  mode?: string;
  submit_format?: 'source' | string;
  candidates?: string[];
  [key: string]: unknown;
}

/** `GET /api/admin/goldbach/{gap}(?submit_format=source)` (admin). */
export interface GoldbachGap {
  task_id: string;
  account?: string | null;
  mode?: string;
  submit_format?: 'source' | string | null;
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
