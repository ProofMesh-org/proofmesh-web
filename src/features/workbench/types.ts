/* Shapes read by 任务工作台 (`GET /api/tasks/<id>` and friends). */

import type { SolvabilityInfo } from '@/components/Solvability';
import type { WorkerHardwareFields } from '@/api/types';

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

export interface NodeRow {
  node_id: string;
  parent_node_id: string | null;
  status: string;
  statement: string;
  version?: number;
  difficulty?: string;
  min_tier?: string | null;
  dispatch_paused?: boolean;
  pause_reason?: string | null;
  pause_category?: string | null;
  glue_check?: string | null;
  leaf_check?: string | null;
  claimed_by?: string | null;
  contributor?: string | null;
  lease_expires_at?: number | null;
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
  leaf_check?: string | null;
  hypothesis_changes?: HypothesisChange[];
}

export interface ProposalRow {
  proposal_id: string;
  target_node_id: string;
  proposer_member: string;
  proposer_tier: string;
  keep_children: string[];
  child_specs: ChildSpec[];
  rationale: string;
  glue_check?: string | null;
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
  created_at: number;
}

export interface ExplorationSettings {
  enabled?: boolean;
  max_active?: number;
  drafts_used?: number;
  draft_limit?: number | null;
  pending_decisions?: number;
}

export interface TaskDetail {
  task_id: string;
  module_name: string;
  status: string;
  backend?: string;
  owner_planner: string | null;
  priority: number;
  dispatch_enabled: boolean;
  catalogue_paused?: boolean;
  tags: string[];
  nodes: NodeRow[];
  counts?: Record<string, number>;
  paused_count?: number;
  solvability?: SolvabilityInfo | null;
  solvability_tags?: string[] | null;
  shared_prelude?: string | null;
  pending_proposals: ProposalRow[];
  recent_notes: TaskNote[];
  exploration?: ExplorationSettings;
}

export interface Credits {
  members: Array<{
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
  }>;
  attribution_markdown: string;
}

export interface MergedProof {
  status?: string;
  merged_source?: string | null;
  merge_error?: string | null;
}

export interface QueueItem {
  task_id: string;
  owner_planner?: string | null;
  node_id: string;
  priority: number;
  deps_assemblable?: boolean;
  deps_ready?: boolean;
  active_leased_in_task: number;
  solvability?: SolvabilityInfo | null;
  solvability_tags?: string[] | null;
  difficulty?: string;
  min_tier?: string | null;
}

export interface DispatchQueue {
  caller_tier: string;
  blocked_by_min_tier: number;
  paused_count: number;
  blocked_by_skeleton_scope?: number;
  blocked_by_hard_skeleton?: number;
  queue: QueueItem[];
}

export interface VerificationRow {
  node_id: string;
  tier: string;
  backend: string;
  ok: boolean;
  duration_ms: number;
  peak_rss_mb?: number | null;
}

/** One verifier node. `hardware` / `hardware_at` are described in
 * src/api/types.ts and stay absent for anonymous callers and older Hosts. */
export interface PoolWorker extends WorkerHardwareFields {
  worker_id: string;
  status: string;
  backend?: string;
  member_id?: string | null;
  active_jobs: number;
  max_concurrency: number;
  jobs_completed: number;
  jobs_failed: number;
  total_compile_ms: number;
  trusted?: boolean;
  capabilities?: { only_own?: boolean };
}

export interface VerifierPool {
  verifier_mode: 'local' | 'remote' | string;
  jobs: Record<string, number>;
  workers: PoolWorker[];
}

export interface Leaderboard {
  tasks_total: number;
  tasks_merged: number;
  members: Credits['members'];
  totals?: Record<string, number>;
  scoring_formula: string;
}

export interface ExplorationOrder {
  work_id: number;
  status: string;
  node_id: string;
  version: number;
  direction: string;
  delegated_by: string;
  planner_agent: string;
  operator?: string | null;
  agent?: string | null;
  minutes: number;
  tokens_used: number;
}

export interface ExplorationEvent {
  event_id: number;
  work_id: number;
  kind: string;
  operator: string;
  agent: string;
  content: string;
  source_event?: number | null;
  source_operator?: string | null;
  source_agent?: string | null;
  source_kind?: string | null;
  source_content?: string | null;
}

export interface ExplorationFeed {
  orders: ExplorationOrder[];
  events: ExplorationEvent[];
  untrusted_data_delimiter?: string;
}
