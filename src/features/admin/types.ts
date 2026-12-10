/* Admin overview payloads (GET /api/admin/overview). */

import type { ClusterAlert, LiveRuntime, LiveOnline, LiveOutcomes } from '../live/types';
import type { WorkerHardwareFields } from '@/api/types';

export interface SettingControl {
  key: string;
  label: string;
  help: string;
  value: unknown;
  startup: unknown;
  overridden: boolean;
  choices?: Record<string, string> | null;
  disabled_choices?: string[];
  json?: boolean;
  text?: boolean;
  boolean?: boolean;
  min?: number;
  max?: number;
  integer?: boolean;
}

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
  reload_status?: 'applied' | 'pending' | 'rejected' | string;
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
  revoked_at?: number | null;
  expires_at?: number | null;
  starts_at: number;
}

export interface BroadcastLease {
  queue: string;
  holder: string;
  expires_at: number;
}

export interface BroadcastReport {
  schedule: { mode: string; generation: number; task_id?: string | null };
  notices: BroadcastNotice[];
  leases: BroadcastLease[];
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

export interface Gateway {
  at: number;
  jobs: GatewayJob[];
}

export interface WorkerSelfcheckCheck {
  ok?: boolean | null;
  execution_class?: string | null;
  duration_ms?: number | null;
  lean_version?: string | null;
  image_id?: string | null;
}

export interface WorkerSelfcheck {
  at?: number | null;
  checks?: Record<string, WorkerSelfcheckCheck | null> | null;
}

export interface AdminWorker extends WorkerHardwareFields {
  worker_id?: string | null;
  status?: string | null;
  trusted?: boolean | null;
  active_jobs?: number | null;
  max_concurrency?: number | null;
  worker_version?: string | null;
  health_status?: string | null;
  last_selfcheck?: WorkerSelfcheck | null;
  probe_pending?: boolean | null;
  cooldown_until?: number | null;
  cooldown_reason?: string | null;
  member_id?: string | null;
  advanced_admitted?: boolean | null;
  advanced_authorized?: boolean | null;
}

export interface AdminLive {
  runtime: LiveRuntime;
  online: LiveOnline;
  outcomes: LiveOutcomes & {
    tasks_active: number;
    leased_nodes: number;
    needs_replan_nodes: number;
    pending_replan_proposals: number;
  };
  alerts: ClusterAlert[];
  local_concurrency?: number;
  workers?: AdminWorker[];
}

export interface GithubRequest {
  login: string;
  github_id: number;
  member_id: string;
  roles: string;
  request_id?: number;
}

export interface GithubBinding {
  login: string;
  github_id: number;
  member_id: string;
  roles: string;
}

export interface GithubLegacyRow {
  source: string;
  member_id?: string | null;
  token_hint: string;
  last_used_at?: number | null;
  revoked_at?: number | null;
}

export interface GithubAuditRow {
  at: number;
  actor: string;
  action: string;
  github_id: number;
  member_id: string;
}

export interface GithubReport {
  deadline?: number | null;
  requests: GithubRequest[];
  members: GithubBinding[];
  legacy: GithubLegacyRow[];
  audit: GithubAuditRow[];
}

export interface AdminOverview {
  config: AdminConfig;
  live: AdminLive;
  gateway?: Gateway | null;
  broadcasts: BroadcastReport;
  github?: GithubReport | null;
}
