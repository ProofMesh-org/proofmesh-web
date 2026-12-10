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
  /** BRK-5：Engine 已把审批字段改名为 planner_can_approve_replan（不留别名）。 */
  planner_can_approve_replan?: boolean;
  /** 旧 Host 在滚动升级窗口内仍会返回；下一个大版本移除。 */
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
  /** null = 读不到（`/proc/meminfo` 没有 MemAvailable 或整份读不到），**键仍然存在**。
   * 与「真实可用 0 字节」是两件事，展示层写「未知」，不能印 0。 */
  available_bytes?: number | null;
}

/** 容器 cgroup 额度。四个键一律是 `int | null`，null 的语义是**未限制或读不到**：
 *
 * - cgroup v2 里 `memory.max` / `cpu.max` / `pids.max` 写 `max` 表示无上限 → null；
 * - 同一个键读不到（无该文件、整层 cgroup v1）也 → null；
 * - cgroup v1 节点没有统一的 `cpu.max`，引擎宁可整块发 null 也不猜。
 *
 * 前端无法区分这两种 null，所以文案统一写「未限制 / 未知」，不能只写「未限制」。
 */
export interface WorkerHardwareContainer {
  memory_max_bytes?: number | null;
  cpu_quota?: number | null;
  cpu_period?: number | null;
  pids_max?: number | null;
}

/** `cpu.stat` 节流计数。两个键在引擎里**总是存在**，读不到时值是 null
 * （cgroup v1 或 cpu.stat 不可读），整块本身也可能为 null（老 Host）。
 * 展示层对 null 写「未知」：真实节流 0 次要显示 `0`，两者不能混。 */
export interface WorkerHardwareCpuThrottle {
  nr_throttled?: number | null;
  throttled_usec?: number | null;
}

export interface WorkerHardwareDisk {
  total_bytes?: number | null;
  /** null = 读不到（`shutil.disk_usage` 失败），展示层写「未知」，不是 0 字节。 */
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
