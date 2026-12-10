/* Shared response shapes for the documented Host API.
 *
 * Feature-specific payloads live next to the feature that renders them
 * (src/features/<area>/types.ts) because the Engine returns deeply nested
 * snapshots that are only meaningful inside one view.
 */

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
  invite?: InviteRecord;
}

/* ------------------------------ worker hardware ---------------------------
 *
 * HW-1..HW-5: a verifier worker may report its machine and its cgroup quota.
 * The keys appear on worker objects from `GET /api/verifiers` (`workers[]`) and
 * from `GET /api/cluster/live` (`leaderboards.verifiers[]`, i.e. WorkerRow in
 * src/features/live/types.ts) only when the caller is an admin or the worker's
 * own member — the anonymous public snapshot carries no hardware at all (HW-4),
 * so every field here is optional and the whole block may be missing on older
 * Hosts.
 *
 * `memory.total_bytes` and `disk.total_bytes` are the *machine* totals;
 * `container.*` is what the worker's container actually got from cgroup. They
 * are different quantities and are displayed separately (HW-5); nothing in the
 * console derives a score, a weight or a schedule from either.
 */

export interface WorkerHardwareCpu {
  model?: string | null;
  arch?: string | null;
  logical_cores?: number | null;
  physical_cores?: number | null;
  mhz?: number | null;
}

export interface WorkerHardwareMemory {
  total_bytes?: number | null;
  available_bytes?: number | null;
}

export interface WorkerHardwareContainer {
  memory_max_bytes?: number | null;
  cpu_quota?: number | null;
  cpu_period?: number | null;
  pids_max?: number | null;
}

export interface WorkerHardwareCpuThrottle {
  nr_throttled?: number | null;
  throttled_usec?: number | null;
}

export interface WorkerHardwareDisk {
  total_bytes?: number | null;
  free_bytes?: number | null;
}

export interface WorkerHardwareSystem {
  kernel?: string | null;
  os?: string | null;
}

export interface WorkerHardware {
  collected_at?: number | null;
  cpu?: WorkerHardwareCpu | null;
  memory?: WorkerHardwareMemory | null;
  container?: WorkerHardwareContainer | null;
  cpu_throttle?: WorkerHardwareCpuThrottle | null;
  disk?: WorkerHardwareDisk | null;
  system?: WorkerHardwareSystem | null;
}

/** Optional hardware pair attached to a worker object; both keys are absent when
 * the Host does not collect hardware or the caller may not see this node.
 *
 * Not every worker object carries it: `/api/admin/overview` returns its own
 * whitelisted worker shape without hardware (see AdminWorker), so a type only
 * extends this one when its endpoint really can return the pair. */
export interface WorkerHardwareFields {
  hardware?: WorkerHardware | null;
  /** float unix seconds — 采样时刻，不是心跳到达时刻.
   *
   * 契约：`hardware_at` 是这一份硬件快照被采样（`collected_at`）的时间，与
   * `WorkerHardware.collected_at` 同义；Host 只保证回它这一个，可能不回
   * `collected_at`（引擎把心跳频率与采样频率解耦，心跳不会刷新这个值）。所以
   * 展示「采集于」时必须以 `hardware_at` 为准，`collected_at` 只作兜底。 */
  hardware_at?: number | null;
}

export type Json = Record<string, unknown>;
