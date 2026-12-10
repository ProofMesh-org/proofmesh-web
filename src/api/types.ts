/* Shared response shapes for the documented Host API.
 *
 * Feature-specific payloads live next to the feature that renders them
 * (src/features/<area>/types.ts) because the Engine returns deeply nested
 * snapshots that are only meaningful inside one view.
 */

export interface HostRuntime {
  service?: string;
  version?: string;
  api_mode?: string;
  database_backend?: string;
  backend?: string;
  verifier_mode?: 'local' | 'remote' | string;
  metacognition?: boolean;
  public_dashboard?: boolean;
  auth_required?: boolean;
  github_login?: boolean;
  client_artifacts_hosted?: boolean;
  endpoints?: Record<string, string>;
}

export interface HostHealth {
  ok: boolean;
  backend: string;
  version: string;
  tools_fingerprint: string;
  l1_sandbox: string;
  unsafe_host_l1?: boolean;
  verifier_mode: 'local' | 'remote' | string;
  role: string;
  roles: string[];
  member_id: string | null;
  allow_agent_approve_replan?: boolean;
  allow_planner_adopt?: boolean;
  planner_configures_exploration?: boolean;
}

export interface GithubSession {
  login: string | null;
  bound: boolean;
}

export interface SiteNotice {
  id?: string | number;
  body: string;
  level?: 'info' | 'warning' | 'critical' | string;
  audience?: string;
  public?: boolean;
  created_at?: number;
  expires_at?: number | null;
}

export interface SiteNoticesResponse {
  notices: SiteNotice[];
}

export interface ModelCatalogResponse {
  tiers: Record<string, { models?: string[]; label?: string; description?: string }>;
  sources?: string[];
  labels?: Record<string, string>;
  descriptions?: Record<string, string>;
  classification?: { model_id: string; tier: string };
}

export interface BootstrapResponse {
  github_enabled: boolean;
  github_username: string | null;
  github_bound: boolean;
  installer_origin: string | null;
  remote_verifier: boolean;
  tokenless_workbench: boolean;
  metacognition: boolean;
  admin_credential_configured: boolean;
  version?: string;
  model_catalog?: ModelCatalogResponse | null;
}

export interface TaskListItem {
  task_id: string;
  module_name: string;
  owner_planner: string | null;
  status?: string;
  dispatch_enabled?: number | boolean;
  solvability?: { ready?: boolean } | null;
  solvability_tags?: string[] | null;
  counts?: Record<string, number>;
  paused_count?: number;
}

export interface Paginated<T> {
  items: T[];
  total?: number;
  next_offset?: number | null;
  has_more?: boolean;
  change_cursor?: number;
}

export interface InviteRecord {
  invite_id?: string;
  id?: string;
  role: string;
  roles?: string[];
  max_uses?: number;
  uses?: number;
  remaining?: number;
  expires_at?: number;
  note?: string;
  created_at?: number;
  issuer?: string | null;
}

export interface TokenRecord {
  token_id?: string;
  id?: string;
  member_id: string;
  role: string;
  roles?: string[];
  trusted?: boolean;
  created_at?: number;
  revoked_at?: number | null;
  fingerprint?: string;
}

export interface RedeemResponse {
  token: string;
  member_id: string;
  role: string;
  roles: string[];
  issuer?: string | null;
  admission?: string | null;
  verifier_admission?: boolean | null;
  invite?: InviteRecord;
}

export type Json = Record<string, unknown>;
