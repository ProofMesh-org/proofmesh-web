/* Shape of `GET /api/cluster/live` as consumed by the landing page, the monitor
 * and member views.
 *
 * Privacy contract: the snapshot also carries verifier worker ids
 * (`leaderboards.verifiers[].worker_id`), per-member queue metrics, presence
 * lists and free-text alert messages that embed worker or member names. Those
 * fields are intentionally NOT declared here, so public views cannot render
 * them by accident: alerts are shown by `code` only, verifier rows are
 * aggregated. Named contributions are available only in a full snapshot.
 * Public views use the model and harness aggregates, even on older Hosts
 * that still include member rows in a public snapshot.
 */

import type { TaskCatalogueFields } from './types';

export interface LiveRoleCounts {
  planner?: number;
  prover?: number;
  verifier?: number;
  researcher?: number;
}

export interface LiveCapacityTier {
  /** False marks compatibility zeroes. Older hosts omit these flags. */
  reported?: boolean;
  queue_reported?: boolean;
  /** True when the host has incomplete data for this tier. */
  partial?: boolean;
  /** Whether the host confirms the free-slot count. */
  free_slots_reported?: boolean;
  workers?: number;
  free_slots?: number;
  queued?: number;
}

export interface LiveVerifiers {
  verifier_mode?: 'local' | 'remote' | string;
  backend?: string;
  busy_slots?: number;
  total_slots?: number;
  online_workers?: number;
  total_workers?: number;
  capacity?: Record<string, LiveCapacityTier>;
  jobs?: Record<string, number>;
  attempt_classes?: Record<string, number>;
  queued?: { count?: number; max_wait_ms?: number | null };
  queue_wait_ms?: { p50?: number; p95?: number; max?: number };
  worker_attempt_ms?: { p50?: number; p95?: number; samples?: number };
  quorum_conflicts?: number;
}

export type LiveProverState = 'working' | 'connected';

/** Named Prover presence row emitted by `/api/cluster/live` (Host #1117).
 *  Privacy rule: only render member rows for authenticated viewers (`connected`),
 *  never in anonymous/public views. */
export interface LiveProverMember {
  member: string;
  state?: LiveProverState | string;
  active_leased_nodes?: number;
  leased_nodes?: number;
  model_id?: string;
  model_tier?: string;
  harness?: string;
  last_action?: string;
  last_seen_at?: number | null;
}

export interface LiveProvers {
  count?: number;
  working_count?: number;
  connected_count?: number;
  active_leased_nodes?: number;
  /** Member rows (authenticated/member views only; never render anonymously). */
  members?: LiveProverMember[];
}

export interface LiveOnline {
  total_nodes?: number;
  window_seconds?: number;
  role_counts?: LiveRoleCounts;
  provers?: LiveProvers;
  verifiers?: LiveVerifiers;
}

export interface LiveOutcomes {
  task_status_counts?: Record<string, number>;
  tasks_total?: number;
  tasks_active?: number;
  tasks_merged?: number;
  tasks_failed?: number;
  tasks_preflight_passed?: number;
  open_nodes?: number;
  leased_nodes?: number;
  verifying_nodes?: number;
  needs_replan_nodes?: number;
  paused_count?: number;
  pending_replan_proposals?: number;
  verified_leaves?: number;
  accepted_decompositions?: number;
  verified_lines?: number;
  assisted_handoffs?: number;
  useful_replan_triggers?: number;
}

export interface LiveRuntime {
  version?: string;
  backend?: string;
  server_time?: number;
  host_started_at?: number;
  uptime_seconds?: number;
  verify_runs_total?: number;
  verify_runs_passed?: number;
  verify_pass_rate_pct?: number;
  total_compile_seconds?: number;
  total_active_minutes?: number;
}

export interface LiveTokens {
  self_reported_input?: number;
  self_reported_output?: number;
  self_reported_exploration?: number;
  self_reported_total?: number;
}

export interface LiveVerificationRun {
  run_id?: number | string;
  ok?: boolean;
  tier?: string;
  backend?: string;
  duration_ms?: number;
  peak_rss_mb?: number | null;
  task_id?: string;
  node_id?: string;
}

export interface LiveCompletion {
  task_id?: string;
  node_id?: string;
  outcome?: 'VERIFIED' | 'DECOMPOSED' | string;
  model_id?: string;
  harness?: string;
  ended_at?: number;
  reported_total_tokens?: number | null;
}

export interface LiveTaskRow extends TaskCatalogueFields {
  task_id?: string;
  module_name?: string;
  status?: string;
  priority?: number;
  verified_leaves?: number;
  total_leaves?: number;
  open_nodes?: number;
  leased_nodes?: number;
  verifying_nodes?: number;
  needs_replan_nodes?: number;
  paused_count?: number;
  dispatch_enabled?: boolean;
  catalogue_paused?: boolean;
  owner_planner?: string | null;
  tags?: string[];
  solvability_tags?: string[] | null;
}

/** Member row from a full snapshot. Public snapshots may return an empty array. */
export interface LiveLeaderboardMember {
  member: string;
  online?: boolean;
  total_score?: number;
  share_pct?: number;
  verified_leaves?: number;
  accepted_decompositions?: number;
  assisted_handoffs?: number;
  research_events?: number;
  active_minutes?: number;
  verify_calls?: number;
  self_reported_tokens?: number;
  research_self_reported_tokens?: number;
}

/** Efficiency per model or harness (no member data). */
export interface LiveEfficiencyRow {
  model_id?: string;
  model_tier?: string;
  harness?: string;
  sessions?: number;
  verified_leaves?: number;
  accepted_decompositions?: number;
  research_events?: number;
  active_minutes?: number;
  self_reported_tokens?: number;
  research_self_reported_tokens?: number;
}

export interface LiveLeaderboards {
  members?: LiveLeaderboardMember[];
  models?: LiveEfficiencyRow[];
  harnesses?: LiveEfficiencyRow[];
  scoring_formula?: string;
  /* `verifiers[]` rows carry raw worker ids and are deliberately omitted. */
}

export interface LiveModelTiersSummary {
  labels?: Record<string, string>;
  examples?: Record<string, string[]>;
  sources?: string[];
  descriptions?: Record<string, string>;
}

/** Alerts are identified by code; `message` is omitted on purpose (see header). */
export interface LiveAlert {
  code?: string;
  severity?: 'info' | 'warn' | 'bad' | string;
}

export interface LiveSchedule {
  mode?: 'normal' | 'focus' | 'pause' | string;
  generation?: number;
  task_id?: string | null;
  deadline?: number | null;
}

export interface LiveSnapshot {
  maintenance?: boolean;
  online?: LiveOnline;
  outcomes?: LiveOutcomes;
  runtime?: LiveRuntime;
  tokens?: LiveTokens;
  tasks_summary?: LiveTaskRow[];
  tasks_summary_filtered?: boolean;
  leaderboards?: LiveLeaderboards;
  recent_activity?: {
    recent_verifications?: LiveVerificationRun[];
    recent_completions?: LiveCompletion[];
    recent_notes_count?: number;
  };
  model_tiers_summary?: LiveModelTiersSummary;
  schedule?: LiveSchedule;
  alerts?: LiveAlert[];
}
