/* Shapes read by the 集群概览 view (`GET /api/cluster/live`).
 *
 * The Engine builds this snapshot from the cluster service; only the fields the
 * console renders are declared here. Everything is optional-tolerant because a
 * protected Host returns a redacted public snapshot when anonymous.
 */

import type { WorkerHardwareFields } from '@/api/types';

export interface RoleCounts {
  planner: number;
  prover: number;
  verifier: number;
  researcher: number;
}

export interface ProverMember {
  member: string;
  model_id?: string;
  model_tier?: string;
  leased_nodes: number;
}

export interface LiveVerifiersInfo {
  mode?: 'local' | 'remote' | string;
  verifier_mode?: 'local' | 'remote' | string;
  backend?: string;
  busy_slots: number;
  total_slots: number;
  jobs?: Record<string, number>;
  online_workers?: number;
  /** Worker objects leaked into the public snapshot; hardware is stripped there. */
  workers?: LiveVerifierWorker[];
  build_details?: Array<Record<string, unknown>>;
  queue_metrics?: Record<string, Record<string, Record<string, number>>>;
  capacity?: Record<string, Record<string, number>>;
}

/** Hardware-bearing worker shape under `online.verifiers.workers`. */
export interface LiveVerifierWorker extends WorkerHardwareFields {
  worker_id: string;
  status?: string;
  backend?: string;
  member_id?: string | null;
}

export interface LiveOnline {
  total_nodes: number;
  role_counts: RoleCounts;
  planners: { members: Array<{ member: string }> };
  provers: { count: number; active_leased_nodes: number; members: ProverMember[] };
  verifiers: LiveVerifiersInfo;
}

export interface LiveOutcomes {
  tasks_merged: number;
  tasks_total: number;
  open_nodes: number;
  verified_leaves: number;
  accepted_decompositions: number;
  verified_lines: number;
  assisted_handoffs: number;
  useful_replan_triggers: number;
}

export interface LiveRuntime {
  version?: string;
  server_time: number;
  host_started_at: number;
  backend?: string;
  verify_runs_total: number;
  verify_runs_passed: number;
  verify_pass_rate_pct: number;
  total_compile_seconds: number;
  total_active_minutes?: number;
}

export interface LiveTokens {
  self_reported_input: number;
  self_reported_output: number;
  self_reported_exploration: number;
  self_reported_total: number;
}

export interface LeaderboardMember {
  online?: boolean;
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

export interface WorkerRow extends WorkerHardwareFields {
  status: string;
  worker_id: string;
  member_id?: string | null;
  backend?: string;
  worker_version?: string | null;
  update_available?: boolean;
  trusted?: boolean;
  only_own?: boolean;
  active_jobs: number;
  max_concurrency: number;
  jobs_completed: number;
  jobs_failed: number;
  avg_compile_ms: number;
  module_count?: number;
  l2_module_count?: number;
  cached_overlays?: string[];
  cached_overlay_count?: number;
}

export interface EfficiencyRow {
  model_id?: string;
  harness?: string;
  model_tier?: string;
  verified_leaves: number;
  accepted_decompositions: number;
  research_events: number;
  active_minutes: number;
  research_self_reported_tokens: number;
  self_reported_tokens: number;
}

export interface Leaderboards {
  members: LeaderboardMember[];
  verifiers: WorkerRow[];
  models: EfficiencyRow[];
  harnesses: EfficiencyRow[];
  scoring_formula: string;
}

export interface CompletionRow {
  node_id: string;
  outcome: string;
  task_id: string;
  member_key: string;
  model_id: string;
  harness: string;
  ended_at: number;
}

export interface VerificationRunRow {
  run_id: number | string;
  node_id: string;
  ok: boolean;
  task_id: string;
  tier: string;
  backend: string;
  duration_ms: number;
}

export interface LiveNote {
  note_id: string | number;
  kind: string;
  authority: string;
  author_role: string;
  author_member: string;
  content: string;
  task_id?: string | null;
  node_id?: string | null;
  created_at: number;
}

export interface RecentActivity {
  recent_notes_count: number;
  recent_notes: LiveNote[];
  recent_completions: CompletionRow[];
  recent_verifications: VerificationRunRow[];
}

export interface TaskCardRow {
  task_id: string;
  module_name: string;
  status: string;
  verified_leaves: number;
  total_leaves: number;
  open_nodes: number;
  needs_replan_nodes: number;
  owner_planner?: string | null;
  solvability?: Solvability | null;
  solvability_tags?: string[] | null;
}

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
  modules?: SolvabilityModule[];
  tags?: string[];
  failure_history?: FailureHistory | null;
}

export interface ClusterAlert {
  code: string;
  message: string;
  severity: string;
}

export interface ModelTiersSummary {
  labels: Record<string, string>;
  examples: Record<string, string[]>;
  sources: string[];
  descriptions?: Record<string, string>;
}

export interface LiveSnapshot {
  online: LiveOnline;
  outcomes: LiveOutcomes;
  runtime: LiveRuntime;
  tokens: LiveTokens;
  leaderboards: Leaderboards;
  recent_activity: RecentActivity;
  tasks_summary: TaskCardRow[];
  alerts: ClusterAlert[];
  model_tiers_summary: ModelTiersSummary;
}
