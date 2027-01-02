# ProofMesh Web — Host 接口契约逐项验收矩阵（`proofmesh-web#1`）

> **历史验收快照（`proofmesh-web@3.0.0`）**：本文记录 `proofmesh-web#1` 重构阶段的逐项验收结果与当时本地验证计数（含 §7.1 的 15 个测试文件快照），仅作历史留档。
> 现行页面路由、测试收集范围（`vite.config.ts` `test.include`）与前端唯一 URL 出口请直接查阅 [`README.md`](../README.md) 与 [`src/api/endpoints.ts`](../src/api/endpoints.ts)；Host 侧权威接口契约见主仓 [`docs/INTERFACE_CONTRACT.md`](https://github.com/ProofMesh-org/ProofMesh/blob/dev/docs/INTERFACE_CONTRACT.md)。
>
> 归属议题：[ProofMesh-org/proofmesh-web#1](https://github.com/ProofMesh-org/proofmesh-web/issues/1)
> 上游契约交接单：[ProofMesh-org/ProofMesh#273#issuecomment-7556834543](https://github.com/ProofMesh-org/ProofMesh/issues/273#issuecomment-7556834543) · 页面迁移追踪：[ProofMesh#276](https://github.com/ProofMesh-org/ProofMesh/issues/276) · Host 无头契约文档：[`ProofMesh/docs/INTERFACE_CONTRACT.md`](https://github.com/ProofMesh-org/ProofMesh/blob/dev/docs/INTERFACE_CONTRACT.md)

---

## 1. 验收版本基线与范围摘要

| 维度 | 核对版本 / 来源 | 说明 |
| --- | --- | --- |
| **Web 基线** | `proofmesh-web@3.0.0`（牛油果主题全量重构，`feat/web-redesign-avocado`） | React 19 + TypeScript 5.8 + Vite 6 独立静态前端，首页轻量首屏 + `React.lazy` 业务分包 |
| **Host 对照基线** | `ProofMesh-org/ProofMesh@dev` (`25abd7a` 及后续 `pm-router` / `pm-service` 更新) | 对照 Python `proofmesh/server.py`、`proofmesh/github_auth.py`、`proofmesh/rpc.py`、`proofmesh/exploration.py`、`proofmesh/admin.py`、`proofmesh/service.py` 与 Rust `rust/crates/pm-router/src/**` |
| **Client 制品基线** | `ProofMesh-org/proofmesh-client` (`v2.15.0` / `bundle.py` schema `1`) | 对照 `/install.sh`、`/install.ps1`、`/client.pyz`、`/client.pyz.sha256`、`/client-bundle.json` |
| **动态接口覆盖** | 全量 `src/api/endpoints.ts` 唯一 URL 出口（含 `/api/tasks` 创建、`/api/toolkit/search`、`/api/notices`、`/api/admin/maintenance`、`/api/admin/settings`、`/api/admin/verifiers/health-events`、`/api/admin/goldbach*`、`/api/me/agents*` 与 MCP 工具） | 完整覆盖 `#273` 全部契约及后续 Host 新增端点，由 `tests/contract.test.ts` 与 `tests/api-surface.test.tsx` 守卫 |
| **部署与制品覆盖** | `/`, `/monitor`, `/workbench[/:taskId]`, `/join[/form]`, `/account`, `/admin`, `GET/POST /auth/github/account` 同路径分流、旧路径/Hash 重定向与 5 个客户端制品地址 | 覆盖 Vite 开发代理、Nginx 同域部署模板与 React Router 路由表 |
| **自动化验证** | `npm run typecheck` + `npm run build` + `node scripts/check_base_bootstrap.mjs` + `npm test` + `npm run test:api` | 覆盖匿名 / `verifier` / `prover` / `planner` / `admin` 身份、写后刷新持久化、关闭 GitHub 登录模式与静态防漂移守卫 |

### 验收结果状态图例

- **`PASS`**：Web 调用契约、角色门禁、请求/响应字段及错误处理与 `ProofMesh@dev@25abd7a` 一致，自动化回归通过。
- **`PASS (FIXED)`**：本次逐项交叉核对中发现明确的前端契约缺陷，已随本 PR 最小化定向修复并补齐自动化测试。
- **`HOST_DIFF`**：前端兼容处理已就绪或已记录，但 `ProofMesh@dev@25abd7a` 与 `#273` 交接单或 Mock 行为存在状态码/字段/端点差异，详见第 5 节待回链 `ProofMesh#273` 差异清单。
- **`GAP`**：一侧尚未实现该拟定端点（如 Host 侧尚未实现 `GET /api/web/bootstrap`）。

---

### 按页面读取快照和证明

首页在原有公开或登录查询上附加 `view=online`，仅使用在线人数与统计窗口。监控总览在支持状态计数时与模型页一样省略 `tasks_summary,leaderboards`，否则与旧任务页一样省略 `leaderboards`。排行榜页省略 `tasks_summary`。旧 Host 忽略这些参数时，完整快照仍可渲染。标签切换后按返回字段组合区分查询，页面隐藏时继续暂停轮询。

匿名任务进度页仅在 Bootstrap 明确返回 `live_task_pages: true` 后启用 `view=task_page&page=1&limit=50`。Host 按专题、目录范围和状态过滤后返回一页。`tasks_page.total` 是筛选结果条数，`tasks_page.status_counts` 是当前目录范围内各状态的数量，`outcomes.tasks_total` 仍表示全站任务数。切换专题或状态回到第一页。加载失败或页码不符时可重试，不自动拉取完整目录。跨页搜索和全量排序可点“加载全部以搜索和排序”，登录态和旧 Host 继续读取原有快照。

分页模式下需 `live_task_other_status: true` 才能用“其他状态”筛选六种命名状态之外的任务。若分页 Host 不支持该筛选，页面切回“全部”并从地址栏移除 `status=OTHER`，加载全部任务时也保持当前选择。分页响应通过校验后才进入独立的 ETag 缓存。最近使用的 8 页可复用，身份变化时一并清空。

若 Host 返回旧版完整快照，或不再接受 `status=OTHER`，页面会重新确认能力。若后续读取仍不匹配，至少间隔 60 秒才会再次复查，并遵守服务端更长的 `Retry-After`。同一会话离开监控再返回时仍遵守该期限。确认能力已撤回后使用对应的旧接口。分页已恢复或已离开对应页面时，忽略迟到的降级结果。普通请求失败、错页或能力复查失败不会触发全量读取。

工作台首先请求 `/api/tasks/{task}?include_proofs=0`。打开合并证明页后再加载源码。若独立的合并证明接口返回 404 或 405，按原身份读取完整任务详情。401 和 403 不触发回退。任务列表、调度队列和排行榜继续使用按 URL 区分的 ETag 缓存。

## 2. 全量接口逐项验收总表（42 数据 + 2 OAuth + 1 拟增 Bootstrap + 1 Runtime + 5 制品 + 3 辅助）

### 2.1 §1 大屏与运行状态（6 GET + 1 Runtime）

| # | 调用页面 / 组件 | 方法与路径 | 所需角色 | 请求与响应契约 | 错误处理 | 验收结果 |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | `SessionProvider` / `Masthead` / `App` | `GET /api/health` | `member` / `verifier` / `planner` / `admin`（匿名 401） | 返回 `{ok, api_mode, database_backend, backend, version, tools_fingerprint, l1_sandbox, unsafe_host_l1, verifier_mode, metacognition, role, roles[], member_id, allow_agent_approve_replan?, allow_planner_adopt?, planner_configures_exploration?}` | 401 清缓存并保持访客态；503/超时经 `ApiError` 映射；`version` 变化触发 `#update-banner` | `PASS` |
| 2 | `LiveView` / `Observatory` / `TaskProgress` / `TierGuide` / `SessionProvider` | `GET /api/cluster/live[?public=1]` | 公开大屏开启时 `anonymous` 可读脱敏快照（默认 `public=1`）；`public=0` 或关闭公开大屏需登录；`verifier` 仅获脱敏版 | 返回 `{online{total_nodes, role_counts, planners, provers, verifiers{verifier_mode, busy_slots, total_slots, jobs, ...}}, outcomes, runtime{version, server_time, host_started_at, backend, verify_runs_*}, tokens, leaderboards, recent_activity, tasks_summary[], alerts[], model_tiers_summary}`；支持弱 `ETag` / `304` | 304 复用本地缓存；401/503 在无旧数据时写入顶部状态栏；**已修复** `LiveView` 兼容 Host 真实键 `online.verifiers.verifier_mode`（不再只读 `mode`）及 `canOpenWorkbench` 透传 `tokenless_workbench` | `PASS (FIXED)` |
| 3 | `WorkbenchView` / `CreditsPanel` | `GET /api/leaderboard` | `prover` / `planner` / `admin`（匿名 401，`verifier` 403） | 返回 `{tasks_total, tasks_merged, members[], totals, scoring_formula, leaderboard_markdown?}` | 401/403 阻止未授权访问；**已修复** `WorkbenchView` 仅在 `canOpenWorkbench && !isVerifierRole` 时请求，避免匿名/Verifier 产生 401/403 轮询风暴 | `PASS (FIXED)` |
| 4 | `App` (`SiteNotices`) | `GET /api/site-notices` | 公开大屏开启时 `anonymous` 可读（仅返回 `public=true` 的 `human` 公告）；登录后返回全部有效 `human` 公告 | 返回 `{notices:[{id, body, level, action, task_id, starts_at, expires_at, deadline}], schedule?}` | 空列表隐藏 `#site-notices`；401/网络异常静默降级不阻断主壳 | `PASS` |
| 5 | `SessionProvider` / `JoinView` / `TierGuide` | `GET /api/models/tiers[?model_id=...]` | 公开大屏开启时 `anonymous` 可读，登录态任意角色可读 | 返回 `{tiers:{S/A/B/C/U:{models[]}}, sources[], labels, descriptions, classification?}` | 失败时 datalist 可选降级；`model_id` 含凭据模式时 Host 返 400 | `PASS` |
| 6 | `WorkbenchView` (`PoolPanel`) | `GET /api/verifiers` | `member` / `verifier` / `planner` / `admin`（匿名 401） | 返回 `{verifier_mode, jobs{QUEUED,CLAIMED,DONE,FAILED,EXPIRED}, workers[{worker_id, status, backend, active_jobs, max_concurrency, jobs_completed, jobs_failed, total_compile_ms, trusted, capabilities{only_own}}]}`；支持 `ETag` / `304` | 401 拒绝匿名；空/未连接时隐藏 `#pool` | `PASS` |
| R1 | `SessionProvider` (`resolveBootstrap`) / Staging 健康检查 | `GET /api/runtime`（`ProofMesh@dev` 实际无头发现接口） | 公开大屏开启时 `anonymous` 可读（关闭时 401；Rust 侧对 `verifier` 仍按 worker 路由拦截） | 返回 `{service, version, api_mode:"headless", database_backend:"postgresql", backend, verifier_mode, metacognition, public_dashboard, auth_required, github_login, client_artifacts_hosted, endpoints{...}}` | 当 `/api/web/bootstrap` 不可用（401/404）时作为首屏回退核心来源；与 `ProofMesh@dev` Python/Rust 路由双端对齐 | `PASS (FIXED)` |

### 2.2 §2 任务工作台（6 GET + 7 POST + 2 辅助声明）

| # | 调用页面 / 组件 | 方法与路径 | 所需角色 | 请求与响应契约 | 错误处理 | 验收结果 |
| --- | --- | --- | --- | --- | --- | --- |
| 7 | `WorkbenchView` | `GET /api/tasks` | `prover` / `planner` / `admin`（匿名 401，`verifier` 403） | 返回 `[{task_id, module_name, owner_planner, status, solvability, solvability_tags, ...}]`（支持 `?ready_only=&managed_only=`） | `WorkbenchView` 对 `isVerifierRole` 禁用查询；匿名在非免令牌模式不发请求并显示登录提示 | `PASS` |
| 8 | `WorkbenchView` | `GET /api/tasks/{task}` | `prover` / `planner` / `admin`（匿名 401，`verifier` 403） | 返回任务明细：`task_id, module_name, status, backend, owner_planner, priority, dispatch_enabled, catalogue_paused, tags[], counts, paused_count, solvability, solvability_tags, shared_prelude, pending_proposals[], recent_notes[], exploration{}, nodes[]` | 401/403 经 `accessMessage` 映射为中文权限提示；404/网络错误写入状态栏 | `PASS` |
| 9 | `WorkbenchView` (`MergedProofTab`) | `GET /api/tasks/{task}/merged` *(已退役)* | `planner` / `admin` | **v4 已退役（Host 返 `404 route_retired`）**；`MergedProofTab` 现改调 `GET /api/tasks/{task}?include_proofs=1` 读取 `merged_source` / `merge_error` | 旧路由返回 `404 route_retired` 与迁移提示（由 `tests/contract.test.ts` 锁定） | `RETIRED (v4)` |
| 10 | `WorkbenchView` (`CreditsPanel`) | `GET /api/tasks/{task}/credits` | `prover` / `planner` / `admin`（匿名 401，`verifier` 403） | 返回 `{members[], attribution_markdown}` | **已修复**匿名及 `verifier` 门禁，不再在未登录打开 `#workbench/<task>` 时发 401 | `PASS (FIXED)` |
| 11 | `WorkbenchView` (`VerificationsCreditsTab`) | `GET /api/tasks/{task}/verifications` *(已退役)* | `prover` / `planner` / `admin` | **v4 已退役（Host 返 `404 route_retired`）**；`VerificationsCreditsTab` 现仅调用 `GET /api/tasks/{task}/credits`，全局验证记录由 `GET /api/cluster/live` 提供 | 旧路由返回 `404 route_retired` 与迁移提示（由 `tests/contract.test.ts` 锁定） | `RETIRED (v4)` |
| 12 | `WorkbenchView` (`QueuePanel`) | `GET /api/dispatch/queue` | `prover` / `planner` / `admin`（匿名 401，`verifier` 403） | 查询 `?model_id=<id>&ready_only=true`；返回 `{caller_tier, blocked_by_min_tier, paused_count, blocked_by_skeleton_scope, blocked_by_hard_skeleton, queue[]}` | **已修复**匿名及 `verifier` 门禁；非法查询参数 Host 返 400 | `PASS (FIXED)` |
| 13 | `WorkbenchView` | `POST /api/tasks/{task}/policy` | `admin` / 归属 `planner`（匿名 401，`prover`/非归属 `planner` 403） | 请求 `{priority?, tags?, dispatch_enabled?, owner_planner?, exploration_enabled?}` → `200`；写后调用 `taskQuery.refresh()` 验证持久化 | 400/403/409 写入顶部状态栏；POST 不设客户端超时 | `PASS` |
| 14 | `WorkbenchView` (`TaskNotesPanel`) | `POST /api/tasks/{task}/notes` | `prover` / `planner` / `admin`（`planner_broadcast` 仅限 `planner`/`admin`；`verifier` 403） | 请求 `{kind, node_id\|null, content}`（≤2048 UTF-8 字节）→ Host `201 Created`（Mock `200`）；写后刷新 `GET /api/tasks/{task}` 可读新公告 | 客户端前置校验空内容与 2048 字节上限；服务端 400/403 显示在 `#note-status` | `PASS` (`HOST_DIFF`: 201 vs 200) |
| 15 | `WorkbenchView` (`GuidanceDialog`) | `POST /api/tasks/{task}/nodes/{node}/guidance` | `admin` / 归属 `planner`（非归属/`prover` 403） | 请求 `{guidance}`（≤4096 UTF-8 字节）→ `200 {node_id, planner_guidance}`；写后刷新持久化 | 前置校验 4096 字节上限；`checkVerificationResult` 检查 `ok:false`；失败保留草稿并展示 `#guidance-error` | `PASS` |
| 16 | `WorkbenchView` (`NodeCard`) | `POST /api/tasks/{task}/nodes/{node}/routing` | `admin` / 归属 `planner`（非归属/`prover` 403） | 请求 `{difficulty, min_tier}` → `200`；写后调用 `onChanged()` 刷新节点列表持久化 | 400/403/404 写入顶部状态栏，按钮防重复提交 | `PASS` |
| 17 | `WorkbenchView` (`NodeCard`) | `POST /api/tasks/{task}/nodes/{node}/release` | `admin` / 归属 `planner`（非归属/`prover` 403） | 请求 `{}` → `200`；节点由 `LEASED` 回到 `OPEN`，刷新持久化 | 二次确认弹窗；403/404/409 写入状态栏 | `PASS` |
| 18 | `WorkbenchView` (`NodeCard`) | `POST /api/tasks/{task}/nodes/{node}/review-count-counterexample` | `admin` / 归属 `planner`（非归属/`prover` 403） | 请求 `{failure_id, decision:'confirm'\|'dismiss', review_note}` → `200`；证据状态转为 `CONFIRMED`/`DISMISSED` 并持久化 | 必填复算/驳回说明；400/403/404 写入状态栏 | `PASS` |
| 19 | `WorkbenchView` (`ProposalsPanel`) | `POST /api/tasks/{task}/proposals/{proposal}/review` | `replan_approval="host"` 时仅 `admin`/Host 令牌；`planner` 模式允许归属 `planner` | 请求 `{decision:'approve'\|'reject', small_case, counterexample, review_note}` → `200`（可能含验证结果 `{ok:boolean, errors?}`）；写后刷新待审提案清空 | `checkVerificationResult` 将 `ok:false` 转为错误提示；POST 无超时避免长编译误中断；403/409 写入状态栏 | `PASS` |
| A1 | `endpoints.ts`（辅助未接线） | `GET /api/tasks/{task}/notes` | `prover` / `planner` / `admin` | Host `server.py:932` 支持；前端 UI 直接消费 `GET /api/tasks/{task}.recent_notes`，未单独调用 | 保留为 `reads.taskNotes` | `PASS` (未使用) |
| A2 | `endpoints.ts`（辅助未接线） | `POST /api/tasks/{task}/nodes/{node}/replan` | `admin` / 归属 `planner` | Host `server.py:1057` 支持；Web 工作台重拆走提案审批 `#19` | 保留为 `commands.nodeCommand(..., 'replan', ...)` | `PASS` (未使用) |

### 2.3 §3 探索与评审（1 GET + 2 POST，含 `POST /mcp` 3 个工具逐项验收）

| # | 调用页面 / 组件 | 方法与路径 | 所需角色 | 请求与响应契约 | 错误处理 | 验收结果 |
| --- | --- | --- | --- | --- | --- | --- |
| 20 | `WorkbenchView` *(已退役)* | `GET /api/tasks/{task}/explorations` *(已退役)* | — | **v4 已退役（Host 返 `404 route_retired`）**；旧探索面板已移除，改用 `/api/v4/projects` 研究项目工作台 | 旧路由返回 `404 route_retired` 与迁移提示 | `RETIRED (v4)` |
| 21 | `WorkbenchView` *(已退役)* | `POST /api/admin/explorations/{work}/candidates/{candidate}/adopt` *(已退役)* | — | **v4 已退役（Host 返 `404 route_retired`）**；改用 `/api/v4/projects/{id}/deliveries/{deliveryId}/review` | 旧路由返回 `404 route_retired` 与迁移提示 | `RETIRED (v4)` |
| 22 | `WorkbenchView` (`ResearchPanel`) | `POST /mcp`（JSON-RPC 2.0 `method: "tools/call"`） | `planner` / `admin`（`verifier` 返 JSON-RPC `-32003`；`prover` 调 Planner 工具返 `-32003`；匿名 401） | 同一入口承载 3 个探索评审工具（详见下表）：`review_exploration_candidate`、`apply_exploration_candidate`、`resolve_exploration` | `reply.error`（`-32602` 参数错 / `-32003` 权限拒）直接抛错展示；`result.isError: true` 解析诊断并调用 `checkVerificationResult` | `PASS (FIXED)` |

#### §3.1 同一 `POST /mcp` 入口的 3 个探索评审工具逐项核对表

| 工具名 | 调用触发点 | 参数契约（`params.arguments`） | 角色与策略门禁 | 错误表现 | 状态变化与验收结果 |
| --- | --- | --- | --- | --- | --- |
| `review_exploration_candidate` | `ResearchPanel` 展开候选后的「退回原工单修订」「驳回候选」按钮 | `{work_id: number, candidate_id: number, action: "return" \| "reject", review_note: string, agent_id: string}` | 仅具名归属 `planner` 或具名 `admin`（Host 令牌 `member_id=null` 隐藏按钮，避免触发 `rpc.py:474` `-32602 agent_id must be a string`）；`prover`/`verifier` 被 Host 拒返 `-32003` | 缺/非字符串 `agent_id` → `-32602`；非当前候选/非法 `action` → `isError: true`；越权 → `-32003` | `return`：新增 `candidate_returned` 事件，工单回到 `OPEN`；`reject`：新增 `candidate_rejected` 事件，工单置 `REJECTED`；前端自动重载验证 — **`PASS (FIXED)`** |
| `apply_exploration_candidate` | `ResearchPanel` 具名归属 `planner` 点击「采用并检查胶水」（`admin`/Host 令牌走 `#21` REST） | `{work_id: number, candidate_id: number, agent_id: string}`（不传 `epoch` 表示管理者审批采纳） | 要求 `health.allow_planner_adopt === true` 且为归属 `planner`；`allow_planner_adopt === false` 时前端直接提示「采用须由管理员在工作台确认。」；Host 侧同样以 `-32003` 拦截 | `allow_planner_adopt=false` 或越权 → `-32003`；Lean 胶水检查失败 → `isError: true` + `ok: false` 经 `checkVerificationResult` 展示诊断 | 胶水通过后应用重拆方案，工单转 `ADOPTED`；前端重载列表验证 — **`PASS (FIXED)`** |
| `resolve_exploration` | `ResearchPanel` 待决事项面板中每条障碍的「记录裁决 `#id`」按钮 | `{decision_id: number, resolution: string, agent_id: string}` | 仅具名归属 `planner` 或具名 `admin`（`!host && Boolean(health.member_id)`）；`prover`/`verifier` 被 Host 拒返 `-32003` | 未知 `decision_id` 或已裁决 → `isError: true`；非字符串 `agent_id` → `-32602` | 写入 `exploration_decisions.resolved_by` 与 `resolution`，新增 `resolved` 事件，该障碍从待决列表移除；**原前端漏接线，本次已补齐并验证** — **`PASS (FIXED)`** |

### 2.4 §4 成员与账号（2 GET + 5 POST + 2 OAuth 跳转）

| # | 调用页面 / 组件 | 方法与路径 | 所需角色 | 请求与响应契约 | 错误处理 | 验收结果 |
| --- | --- | --- | --- | --- | --- | --- |
| 23 | `AccountPage`（优先 `?activity=1`） | `GET /api/me/agents[?activity=1]` | 具名 `prover` / `planner` / `admin`（匿名 401；Host 令牌无 `member_id` 或 `verifier` 403） | 基础返回 `{desired_count, max_instances, active_leases, lease_limit, agents[]}`；`?activity=1` 附加 `{online_count, solved_hour, agents[].access_id, last_seen_at, solved_hour}` | Host 令牌 / Verifier 前端隐藏「租约与 Agent 活动」面板；`AccountPage` 仅对具名成员启用 | `PASS` |
| 24 | `SessionProvider` (`resolveBootstrap`) | `GET /auth/github/session` | 匿名或已持 GitHub Cookie（GitHub 登录关闭时 Host 返 404） | 启用 GitHub 时：未登录返回 `200 {login: null, bound: false}`，已登录返回 `200 {login, bound}`；关闭 GitHub 时返回 `404 {"error":"GitHub login is disabled"}` | **已修复 P0 契约 Bug**：原代码以 `Boolean(session?.login)` 判定 `github_enabled`，导致未登录访客永久看不到 GitHub 登录按钮；现优先读 `/api/runtime.github_login`（关闭时跳过探测），无 `/api/runtime` 时以 `session !== null` 判定 | `PASS (FIXED)` |
| 26 | `AccountPage` | `POST /api/me/agents/revoke` | 具名成员（Cookie 或 Bearer；匿名 401，无 `member_id` 403） | 请求 `{agent_id, access_id}` → `200`；撤销该实例访问并释放租约 | 二次确认弹窗；错误通过 Toast 提示 | `PASS` |
| 27 | `JoinView` | `POST /api/invites/redeem` | `anonymous`（无需令牌；启动旧令牌迁移后 Host 拒绝） | 请求 `{code, member_id, roles[]}` → Host `201 Created`（Mock `200`），返回 `{token, member_id, role, roles[], verifier_admission?}` | 400/403/404/429 显示在 `#redeem-error`；**已修复**读取 Host 真实字段 `verifier_admission`（兼容旧 `admission`）以生成受管 Verifier 命令 | `PASS (FIXED)` (`HOST_DIFF`: 201 & 字段名) |
| 28 | `AccountPage` | `POST /auth/github/account` | GitHub 会话 Cookie（匿名无 Cookie：Host 返 `403 "GitHub session expired"`，Mock 返 `401`；GitHub 关闭返 `404`；限流 `429`） | 4 种请求体：① `{}` 读取摘要；② `{token}` 绑定旧成员令牌；③ `{code, member_id, roles[]}` 邀请码绑定；④ `{revoke_device: id}` 撤销设备授权。返回 `{github_id, login, member_id, roles[], pending, work{solved,active}, devices[]}` | 未登录（401 或 403）清空账号态并展示 `#signin`（跳 `/auth/github/start`）；绑定/撤销错误写入 `#status` 与 `#device-status` | `PASS` (`HOST_DIFF`: 403 vs 401) |
| 29 | `Masthead` / `AdminView` / `AccountPage` | `POST /auth/github/logout` | GitHub 会话 Cookie（GitHub 关闭返 `404`） | 请求 `{}` → `200 {ok: true}` + `Set-Cookie: __Host-proofmesh_session=; Max-Age=0` | 无论响应结果均在 `finally` 清除本地令牌并跳回 `/` | `PASS` |
| O1 | `Masthead` (`#github-login`) / `AccountPage` (`#signin`) | `GET /auth/github/start`（OAuth 跳转） | `anonymous`（GitHub 关闭返 `404`；限流 `429`；非规范域 302 跳规范 origin） | Host 返回 `303 See Other` 跳至 `https://github.com/login/oauth/authorize?...`（含 PKCE `S256`）并设置 `Set-Cookie: __Host-proofmesh_state=...; Path=/; Max-Age=600; HttpOnly; SameSite=Lax; Secure` | 浏览器直接导航跳转（非 XHR）；429/404 由 Host 返回错误 JSON | `PASS` |
| O2 | GitHub OAuth 回调（浏览器导航） | `GET /auth/github/callback`（OAuth 跳转） | 持有 `__Host-proofmesh_state` Cookie 且带 `?state=&code=` | Host 校验 state 与 Cookie、交换 GitHub token、写入会话后返回 `303 See Other` → **`Location: /auth/github/account#welcome`** 并设置 `__Host-proofmesh_session`（`Max-Age=28800`, `HttpOnly`, `Secure`, `SameSite=Lax`） | state/Cookie 不匹配返 `403`；GitHub 不可达返 `503`；**已修复** Web 路由在 `/auth/github/account` 挂载 `AccountPage`，回调落地不再误入主控制台 | `PASS (FIXED)` |

### 2.5 §5 管理台（3 GET + 10 POST + 1 冗余辅助）

| # | 调用页面 / 组件 | 方法与路径 | 所需角色 | 请求与响应契约 | 错误处理 | 验收结果 |
| --- | --- | --- | --- | --- | --- | --- |
| 30 | `AdminView` | `GET /api/admin/overview` | `admin` 或 Host 令牌（`planner, member_id=null`）；匿名 401，非管理员 403 | 返回 `{config{metacognition, reload_status, persistent, controls[], deployment[], goldbach_focus, advanced_worker_authorization?}, live, gateway, broadcasts{schedule, notices[], leases[]}, github?}` | 401 → 隐藏 `#admin-content`，显示「请输入有效的访问令牌以连接 Host」；403 → 显示「访问被拒绝，请检查管理员权限或 Host 允许的来源。」；503 `reload_status:"pending"` → 显示「正在重载部署配置，等待当前请求结束。」；非安全上下文（非 HTTPS/loopback）直接拦截 | `PASS` |
| 31 | `JoinView`（管理员发码面板） | `GET /api/admin/invites` | `admin` / Host 令牌（匿名 401，非管理员 403） | 返回 `[{invite_id, role, roles[], remaining, expires_at, note, issuer}]` | 仅在 `isAdminPanel` 为真时启用查询 | `PASS` |
| 32 | `JoinView`（管理员令牌表） | `GET /api/admin/tokens` | `admin` / Host 令牌（匿名 401，非管理员 403） | 返回 `[{token_id, member_id, roles[], active, source, created_at?}]` | 仅在 `isAdminPanel` 为真时启用查询 | `PASS` |
| 33 | `JoinView` | `POST /api/admin/invites` | `admin` / Host 令牌（401/403） | 请求 `{role, roles[], max_uses, expires_hours, note}` → Host `201 Created`（`url: "/join#invite?code=...&scope=..."`），Mock `200`（`url: "/#invite?code=..."`） | 失败展示 `#create-error`；成功后一次性展示邀请码/链接并刷新列表 | `PASS` (`HOST_DIFF`: 201 & URL 前缀) |
| 34 | `JoinView` | `POST /api/admin/invites/{id}/revoke` | `admin` / Host 令牌（401/403） | 请求 `{}` → `200`；吊销后剩余次数清零并刷新列表 | 错误写入状态栏 | `PASS` |
| 35 | `JoinView` | `POST /api/admin/tokens/{id}/revoke` | `admin` / Host 令牌（401/403） | 请求 `{}` → `200`；令牌置为失效并刷新列表 | 错误写入状态栏 | `PASS` |
| 36 | `JoinView` | `POST /api/admin/tokens/{id}/trust` | `admin` / Host 令牌（401/403） | 请求 `{trusted: boolean}` → `200`；切换 `trusted_verifier` 角色并刷新 | 400（非布尔）/403/404 写入状态栏 | `PASS` |
| 37 | `AdminView` (`BroadcastForm`) | `POST /api/admin/notices` | `admin` / Host 令牌（401/403） | 请求 `{audience, public, level, action, task_id, starts_at, expires_at, deadline, body, request_key}` → `200`；自动附幂等 `request_key` UUID | 400/403 写入 `#notice-feedback`，成功后重置表单并刷新概览 | `PASS` |
| 38 | `AdminView` (`BroadcastForm`) | `POST /api/admin/notices/revoke` | `admin` / Host 令牌（401/403） | 请求 `{notice_id}` → `200 {revoked}`；撤销有效 `inform` 公告并刷新概览 | **已修复**：原表格对 `inform` 仅渲染纯文本「可撤销」，现已绑定「撤销」按钮调用 `commands.revokeNotice` 并在失败时写入 `#notice-feedback` | `PASS (FIXED)` |
| 39 | `AdminView` (`SettingCard` / `GoldbachEditor`) | `POST /api/admin/settings` | `admin` / Host 令牌（401/403） | 请求 `{key, expected, value}`（`value: null` 恢复启动值；含 `goldbach_focus`）→ `200 {key?, value}`；并发过期返 `409` | 409 清脏标记允许重拉基线；503 提示配置持久化权限；**已修复** `SettingCard` 对带 `choices` 但未标 `text:true` 的枚举配置改发字符串（避免 `Number(draft) -> NaN -> null` 误重置） | `PASS (FIXED)` |
| 40 | `AdminView` | `POST /api/admin/reload` | `admin` / Host 令牌（401/403） | 请求 `{}` → Host `202 Accepted {status: "pending"}`（未配置重载时 `409`）；Mock `200 {ok: true, reload_status: "applied"}` | 409/503 错误展示在 `#reload-status` | `PASS` (`HOST_DIFF`: 202 vs 200) |
| 41 | `AdminView` (`CooldownButton`) | `POST /api/admin/verifiers/cooldown` | `admin` / Host 令牌（401/403） | 请求 `{worker_id, duration_seconds\|null, reason}` → `200`（本地验证模式 Host 返 `400`）；写后刷新 `#admin-workers` | 400/403 弹 danger toast | `PASS` |
| 42 | `AdminView` (`GithubTeam`) | `POST /api/admin/github` | `admin` / Host 令牌（`start_migration` 要求已登录 GitHub 管理员 Cookie，否则 Host 返 403；GitHub 关闭返 404） | 5 类 action：`approve` / `reject`（含 `github_id` + `request_id` 十六进制串）、`roles`（`github_id` + `roles[]`）、`remove`（`github_id`）、`start_migration`；返回最新报告 | **已修复**：补齐操作成功后调用 `onChanged()` 刷新概览、将 `MemberActions` 移至模块级避免 15s 轮询重置下拉框、`request_id` 类型放宽为 `string \| number` 并安全解析 `roles` | `PASS (FIXED)` |
| A3 | `endpoints.ts`（已清理） | `GET /api/admin/github` | — | **Host 侧不存在此 GET 路由**（`ProofMesh@dev` `server.py` 返回 `404`）；管理台实际通过 `GET /api/admin/overview` 的 `github` 字段读取 | 已在 #103 修复：`reads.adminGithub` 与所有 GET 调用已删除，`GithubTab` 仅消费 `overview.github`；mock 与契约测试同时断言 GET 返回 404 | `PASS (FIXED #103)` |

#### §5.1 管理台无权限与失败态页面表现汇总

| 访问场景 / 状态码 | `#admin-content` | `#admin-signin` | `#admin-access` / 提示文案 |
| --- | --- | --- | --- |
| 匿名未带令牌（未发请求） | 隐藏 (`hidden`) | 显示（非 GitHub 模式含令牌输入框） | `请使用管理员身份登录或连接 Host 令牌。` |
| 非 GitHub 模式且 `admin_credential_configured: false` | 隐藏 | 显示（含 `#admin-no-credential` 提示） | 显示未配置管理凭据说明（`--token` / `--host-token-file` / `admin` 名册） |
| 令牌失效 / 匿名触发 HTTP `401` | 隐藏 | 显示 | `请输入有效的访问令牌以连接 Host` |
| 非管理员（`prover` / `verifier` / 具名 `planner`）HTTP `403` | 隐藏 | 显示 | `访问被拒绝，请检查管理员权限或 Host 允许的来源。` |
| Host 正在重载配置 HTTP `503` + `reload_status: "pending"` | 隐藏（首屏）或状态栏提示 | 显示（无旧数据时） | `正在重载部署配置，等待当前请求结束。` |
| 非安全上下文（非 HTTPS 且非回环地址） | 隐藏 | 显示（不渲染输入表单） | `请通过 HTTPS 或本机回环地址连接管理员控制台。` |

---

## 3. §6 首屏初始化核对（`GET /api/web/bootstrap` vs `GET /api/runtime` 与关闭 GitHub 登录模式）

### 3.1 现状核对与字段映射表

`ProofMesh@dev@25abd7a`（Python `server.py` 与 Rust `pm-router`）**尚未实现** `#273` 拟增的 `GET /api/web/bootstrap`（当前访问未知 `/api/*` 在开启鉴权时返回 `401`，无鉴权时返回 `404`），而是提供了公开可匿名读取（公开大屏开启时）的无头发现接口 `GET /api/runtime`。

| 拟定 `GET /api/web/bootstrap` 字段 | 语义与用途 | `ProofMesh@dev` 现状来源（无 `/api/web/bootstrap` 时） | 两端确认缺口 |
| --- | --- | --- | --- |
| `github_enabled` | 是否启用 GitHub OAuth 登录 | `GET /api/runtime` → `github_login`（回退：`GET /auth/github/session` 返 `200` 为 `true`，`404` 为 `false`） | 已可通过 `/api/runtime` 精确推导 |
| `github_username` | 当前浏览器会话已登录的 GitHub login | `GET /auth/github/session` → `login`（**`github_login === false` 时跳过调用**） | 符合 `#273`（仍由 `/auth/github/session` 提供） |
| `github_bound` | 当前 GitHub 账号是否已绑定成员 | `GET /auth/github/session` → `bound` | 符合 `#273` |
| `installer_origin` | 安装向导规范来源（生成 `curl …/install.sh`、`irm …/install.ps1`） | `GET /api/runtime` → `client_artifacts_hosted` 为真时回退当前同源 `apiBase() \|\| location.origin` | **缺显式字段**：Host 未在 `/api/runtime` 返回规范 `--installer-origin` / `PROOFMESH_ORIGIN` URL |
| `remote_verifier` | 远程验证模式（决定接入页 Verifier 复选框是否可选） | `GET /api/runtime` → `verifier_mode === 'remote'`（回退 `/api/cluster/live?public=1` 的 `online.verifiers.verifier_mode`） | 已可通过 `/api/runtime` 精确推导 |
| `tokenless_workbench` | 免令牌工作台开关 | `GET /api/runtime` → `!auth_required` | 若未来拆分「免令牌工作台」与「全局免鉴权」，需在 `bootstrap` 单独暴露 |
| `metacognition` | 元认知提示词开关 | `GET /api/runtime` → `metacognition` | 已由 `/api/runtime` 提供 |
| `admin_credential_configured` | 是否配置了管理凭据（决定 `#admin` 无凭据提示显示条件） | **Host 侧暂未暴露**（前端默认 `true`，若 `bootstrap` 显式传 `false` 则展示 `#admin-no-credential`） | **缺字段**：需两端在 `GET /api/web/bootstrap` 或 `GET /api/runtime` 确认是否纳入 |
| `version` | Host 版本号 | `GET /api/runtime` → `version`（回退 `/api/cluster/live?public=1` `runtime.version`） | 已由 `/api/runtime` 提供 |
| `model_catalog` | 预置模型分级目录 | 可选；回退复用 `GET /api/models/tiers` | 符合 `#273`（复用 `/api/models/tiers`） |

### 3.2 关闭 GitHub 登录部署开关的降级验证

当 Host 未配置 `PROOFMESH_GITHUB_CLIENT_ID` / `PROOFMESH_GITHUB_CLIENT_SECRET`（关闭 GitHub 登录）时：
1. `GET /api/runtime` 返回 `github_login: false`；`GET /auth/github/*` 全部返回 `404 {"error": "GitHub login is disabled"}`。
2. Web `resolveBootstrap()` 检测到 `runtimeInfo.github_login === false` 后**跳过 `GET /auth/github/session`**，产出 `github_enabled: false, github_username: null, github_bound: false`。
3. Masthead 渲染传统访问令牌表单 `#auth`，不渲染 `#github-login` / `#github-username`。
4. `#admin` 在未连接时渲染 `<AuthForm compact />`（若 `admin_credential_configured === false` 则同时展示无管理凭据提示），退出管理调用 `forgetToken()` 而非 `POST /auth/github/logout`。
5. 当 Host 开启 GitHub 登录且访问者为匿名访客时：`GET /api/runtime` 返回 `github_login: true`（或无 `/api/runtime` 时 `GET /auth/github/session` 返回 `200 {login: null, bound: false}`），`resolveBootstrap()` 正确解析 `github_enabled: true`，Masthead 隐藏令牌表单并展示「使用GitHub登录」（`href="/auth/github/start"`）。

---

## 4. §7 部署与路由分流及客户端制品验收

### 4.1 逐页直达、刷新与 `/auth/github/account` 同路径分流

| 路由 / 方法 | 承接方 | 直达与刷新行为 | 验收结果 |
| --- | --- | --- | --- |
| `GET /` | Web SPA (`HomePage`) | `try_files $uri /index.html` → 极简首页；自动将 `/#live…`、`/#workbench…`、`/#invite…`、`/#admin` 旧书签重定向至对应路径 | `PASS` |
| `GET /monitor`（旧别名 `/live`、`/status`） | Web SPA (`MonitorPage`) | 直达集群监控（`?tab=overview\|tasks\|models\|leaderboard`）；`/live`、`/status` 自动重定向至 `/monitor` | `PASS` |
| `GET /workbench`、`GET /workbench/:taskId`（旧别名 `/tasks`、`/tasks/:taskId`） | Web SPA (`WorkbenchPage`) | 任务目录与 8 子页任务工作台；`/tasks`、`/tasks/:taskId` 自动重定向至 `/workbench` | `PASS` |
| `GET /join`、`GET /join/form` | Web SPA (`JoinPage`) | 一键安装、Verifier 节点接入、邀请码兑换（保留 `#invite?code=…&scope=…`）与社群入口 | `PASS` |
| `GET /admin` | Web SPA (`AdminPage`) | 6 子页管理员控制台（`?tab=overview\|access\|config\|verifiers\|github\|goldbach`）；非管理员不触发管理请求并展示权限门禁 | `PASS` |
| **`GET /auth/github/account`**（含 `#welcome` 及短别名 `/account`） | **Web SPA (`AccountPage`)** | `App.tsx` 同时挂载 `/auth/github/account` 与 `/account`；`vite.config.ts` (`authAccountBypass`) 与 `deploy/nginx.conf.example` 显式按 HTTP 方法分流，`GET` 返回 `/index.html` | `PASS` |
| **`POST /auth/github/account`** | **Host (`proofmesh/server.py`)** | `vite.config.ts` 与 `deploy/nginx.conf.example` 将 `POST /auth/github/account` 透传至 Host 处理账号读取/绑定/邀请/设备撤销 | `PASS` |
| `GET /auth/github/start`、`GET /auth/github/callback`、`GET /auth/github/session`、`POST /auth/github/logout`、`POST /auth/github/device/*` | **Host** | 全部经 `/auth/github/` 规则透传至 Host，保持规范域名、`__Host-*` Cookie 与同源 Origin 校验 | `PASS` |

### 4.2 安装脚本与客户端制品/摘要/清单下载地址与版本核对

| 路径 | Host 条件与 Content-Type（`ProofMesh@dev` `server.py:624-645`） | Nginx / Vite 转发 | 版本与一致性要求 | 验收结果 |
| --- | --- | --- | --- | --- |
| `GET /install.sh` | 需配置 `--client-artifacts-dir`（未配置返 JSON `404`）；`text/plain; charset=utf-8`；启用 GitHub 时替换 `__ORIGIN__` 为 `app.origin` | Nginx `location = /install.sh`；Vite `hostPaths` 转发 | 下载并校验同源 `/client.pyz` 与 `/client.pyz.sha256`，随后 `python3 -I client.pyz install <origin>` | `PASS` |
| `GET /install.ps1` | 同上；`text/plain; charset=utf-8`；替换 `__ORIGIN__` | Nginx `location = /install.ps1`；Vite `hostPaths` 转发 | PowerShell 5.1+ 下载并校验同源 `/client.pyz` 与 `/client.pyz.sha256`（注：见客户端已知 PS5.1 字节流 `.Trim()` 注意项） | `PASS` |
| `GET /client.pyz` | 同上；`application/octet-stream` | Nginx `location ^~ /client.pyz`；Vite `hostPaths` 转发 | 确定性 zipapp（`proofmesh-client` `bundle.py` 构建） | `PASS` |
| `GET /client.pyz.sha256` | 同上；`text/plain; charset=utf-8` | Nginx `location ^~ /client.pyz`（前缀覆盖 `.sha256`）；Vite 显式 `/client.pyz.sha256` | 64 位小写十六进制 SHA-256，必须与 `/client.pyz` 实测摘要一致 | `PASS` |
| `GET /client-bundle.json` | 同上（可选更新清单，文件缺失返 JSON `404`）；`application/json; charset=utf-8` | Nginx `location = /client-bundle.json`（`#47` 已补）；Vite 正则转发；`endpoints.ts` 已补 `paths.clientBundle()` | `schema: 1`、`client_version`、`contract: {min, max}`、`files["client.pyz"].sha256` 与 `/client.pyz.sha256` 及制品字节一致 | `PASS` |

---

## 5. Host 契约差异清单（待回链至 `ProofMesh#273`）

以下差异均经 `proofmesh-web@dev@b7ae64b` 与 `ProofMesh@dev@25abd7a` 源码逐行交叉核实，建议回链至 [ProofMesh#273](https://github.com/ProofMesh-org/ProofMesh/issues/273)：

| 编号 | 端点 / 领域 | `ProofMesh@dev@25abd7a` 实际行为 | `#273` 交接单 / Web 原约定 | 影响与处理结论 |
| --- | --- | --- | --- | --- |
| **HD-1** | `GET /api/web/bootstrap` vs `GET /api/runtime` | `ProofMesh@dev`（Python `server.py` 与 Rust `pm-router`）均**未实现** `GET /api/web/bootstrap`（返 `401`/`404`），实际提供 `GET /api/runtime`，但缺少显式 `installer_origin` 与 `admin_credential_configured` 字段 | `#273` 拟增 `GET /api/web/bootstrap` 返回全部首屏部署开关 | Web 已修复 `resolveBootstrap()` 优先 `GET /api/web/bootstrap`、回退 `GET /api/runtime` 并跳过关闭 GitHub 时的 `/auth/github/session`；建议两端确认是以 `/api/runtime` 补齐缺失字段还是正式落地 `/api/web/bootstrap` |
| **HD-2** | `POST /auth/github/account` 未登录状态码 | `github_auth.py:141` 抛 `PermissionError("GitHub session expired")` → `server.py:1376` 返回 **HTTP `403`** | `REPORT.md §5.2` 与原 Mock 假设未登录返回 **HTTP `401`** | `AccountPage.tsx` 已统一处理 401/403 展示「使用GitHub登录」；建议 `#273` 明确登记未登录为 `403`（或 Host 改 `401`） |
| **HD-3** | `GET /auth/github/account` 响应体 | `server.py:573-576` 在 Host 侧返回轻量 JSON `{login, bound}`（仅会话状态），而非 `AccountPage` 所需完整账号结构 | 同域部署下 `GET /auth/github/account` 由 Web 提供 HTML 页面，`POST` 交 Host | Web 已修复 `App.tsx`、`Masthead.tsx`、`vite.config.ts`、`deploy/nginx.conf.example` 实现同路径 GET/POST 分流；生产 Nginx 配置须同步上线该分流规则 |
| **HD-4** | `POST /api/invites/redeem` 返回字段与状态码 | `server.py:1254-1255` 返回 **HTTP `201`**，受管 Verifier 准入字段名为 **`verifier_admission: true`** | Web 原 `JoinView.tsx` 与 Mock 读取 **`admission`** 且 Mock 返回 `200` | Web 已兼容 `verifier_admission ?? admission`；`ApiClient` 接受所有 `2xx` |
| **HD-5** | `GET /api/cluster/live` 验证模式字段名 | `service.py:2596` 仅返回 `online.verifiers.verifier_mode`（无 `mode` 键） | 原 `LiveView.tsx:193` 只读 `online.verifiers.mode` | Web 已修复优先读取 `verifier_mode ?? mode` |
| **HD-6** | `GET /api/admin/github` 不存在 | `server.py` 仅实现 `POST /api/admin/github`（含空体 `{}` 读）与 `GET /api/admin/overview` 的 `.github` 字段；`GET /api/admin/github` 返 **`404`** | `endpoints.ts` 与 `REPORT.md §5.3` 列出了 `GET /api/admin/github`（`#273` 清单未列此 GET） | 已在 #103 移除该 read 导出与文档条目；`GithubTab` 改为消费 `overview.github`，mock/契约测试断言 GET 404 |
| **HD-7** | `POST /api/admin/settings` 移除旧键 | Engine 3.1.0 已移除 `advanced_worker_overrides`，只接受 `{key,expected,value}` 和受支持控制项 | 旧 Web 仍无条件渲染成员覆盖表单，REPORT 仍提及旧请求体 | 已修复：Web 删除旧成员覆盖表单，统一只提交 `{key,expected,value}`；mock 不再返回该控制项；REPORT 已勘误 |
| **HD-8** | 写接口 `201`/`202` 状态码与邀请链接前缀 | `POST /api/tasks/{task}/notes` (`201`)、`POST /api/invites/redeem` (`201`)、`POST /api/admin/invites` (`201`, `url: "/join#invite?..."`)、`POST /api/admin/reload` (`202 {status:"pending"}`) | Mock 统一返 `200` 且邀请链接为 `"/#invite?..."` | `ApiClient` 按 `response.ok`（全部 `2xx`）解析，且 `App.tsx` `JoinRedirect` 兼容 `/join#invite?...` |
| **HD-9** | `POST /api/admin/github` 中 `request_id` 类型 | `github_auth.py:174` 生成 32 位十六进制字符串（`secrets.token_hex(16)`） | 原 `src/features/admin/types.ts` 误标注为 `number` | 已修复前端类型兼容 `string \| number` |
| **HD-10** | `POST /mcp` 的 `agent_id` 校验与 `verifier` 角色拦截 | `rpc.py:474` 强制 `agent_id` 必须为非空字符串（传 `null` 返 `-32602`）；`server.py:508-514` 对 `verifier` 角色访问 `/api/tasks*`、`/api/leaderboard`、`/api/dispatch/queue`、`/api/me/agents*` 一律返 `403` | 原 `Panels.tsx` 向 MCP 传 `agent_id: null` 且漏接 `resolve_exploration`；原 Mock 对 `verifier` `/api/tasks` 返 `200 []` | 已修复 `Panels.tsx` 具名成员门禁并补齐 `resolve_exploration`；已同步收紧 `mock/server.mjs` 多角色 401/403 门禁 |
| **HD-11** | `JoinView` 硬编码仓库/提示词版本与工作台租约时钟 | `JoinView.tsx:180,254` 与 `prompts.generated.ts` 仍含旧仓 `zhu-chen/ProofMesh` / `@v2.14.0`；`GET /api/tasks/{task}` 未返回 `server_time`（工作台租约倒计时使用本机 `Date.now()`） | 组织仓已迁至 `ProofMesh-org`；时钟同步需 Host 在任务明细附 `server_time` | 记录为已知跨仓跟随项，不阻塞当前契约验收 |

---

## 6. 多角色端到端权限验收矩阵

| 验收模块 | 匿名 (`anonymous`) | 验证者 (`verifier`) | 普通成员 (`prover`) | 任务管理者 (`planner`) | 管理员 (`admin`) |
| --- | --- | --- | --- | --- | --- |
| **§1 大屏与运行状态** | 公开快照/站点公告/模型目录/runtime `200`；health/leaderboard/verifiers `401` | health/live(脱敏)/models/site-notices/verifiers `200`；leaderboard `403` | 全量读 `200` | 全量读 `200` | 全量读 `200` |
| **§2 任务工作台** | 展示令牌提示，不发未授权子请求（免令牌模式开放只读） | 任务列表/明细/队列 `403`（UI 禁用查询） | 读任务/队列/积分 `200`；已退役 `/merged`/`/verifications` 返 `404 route_retired`；发普通备注 `200/201`；管理写操作 `403` | 读 `?include_proofs=1` 含 `merged_source` `200`；归属任务策略/备注/节点/提案写后刷新持久化；非归属任务 `403` | 任意任务全量读写 + 写后刷新持久化 `200` |
| **§3 探索评审** | 已退役（v4 迁至 `/api/v4/projects`；旧 `/explorations` 返 `404 route_retired`） | 同左 | 同左 | 同左 | 同左 |
| **§4 成员与账号** | 兑换邀请 `200/201`；`/api/me/agents` `401`；OAuth `start` `303` | `/api/me/agents*` `403` | 租约用量查询与 Agent 授权撤销 `200`；GitHub 账号 4 动作 + 退出 `200` | 同普通成员 | 同普通成员（Host 无 `member_id` 令牌 `/api/me/agents` 返 `403` 并隐藏面板） |
| **§5 管理台** | `401` 隐藏内容并显示登录引导（无凭据时显示说明） | `403` 隐藏内容并显示拒绝提示 | `403` 隐藏内容并显示拒绝提示 | 具名 `planner` `403`；Host 令牌 `200` | 概览/邀请/令牌/公告发布与撤销/设置(+409)/重载/冷静期/GitHub 5 动作全绿 |
| **§6 首屏初始化** | `/api/web/bootstrap` → `/api/runtime` 回退；覆盖开启与关闭 GitHub 登录双模式 | 同左 | 同左 + 触发 `/api/health` | 同左 + 触发 `/api/health` | 同左 + 触发 `/api/health` |
| **§7 部署与制品** | 7 个 SPA 路由直达刷新；`GET /auth/github/account` 返 Web 页；5 个制品路径摘要一致 | 同左 | 同左 + `POST /auth/github/account` 交 Host | 同左 | 同左 |

---

## 7. 自动化回归套件清单

- **`tests/contract.test.ts` 与 `tests/api-surface.test.tsx`**：
  - 静态 URL 唯一出口守卫（拦截 `src/` 中除 `api/endpoints.ts` 与 `api/proxy.ts` 外的 Host 路径字面量）、`GET/POST /auth/github/account` 分流与 Nginx 配置核验，以及全部读取/写操作端点的契约覆盖。
- **`tests/{home,routes,monitor,join,account,workbench,admin,session,client,hooks,format,ui-components,ui-lean}.test.*`**（Vitest + React Testing Library）：
  - 覆盖全部新路由与旧路径/Hash 重定向、角色导航显隐、静态页脚反馈链接（`web#77`）、匿名隐私红线、深度证明树缩进封顶（`#69`）、节点 6 项操控、探索 3 个 MCP 工具、个人中心双模式与积分来源（`#79`）、管理员双表搜索（`#78`）与乐观锁 `409` 设置、Goldbach 同步与目录管理。
- **`tests/mock-contract.test.mjs`**（Node HTTP 实跑多角色契约验收）：
  - 针对真实监听的 `mock/server.mjs`（默认模式 + `MOCK_GITHUB_MODE=enabled` + `MOCK_GITHUB_MODE=disabled MOCK_DISABLE_BOOTSTRAP=1` 等多组实例）实测多角色权限矩阵、工作台与管理台写后刷新持久化、深度树夹具、工具库搜索、Goldbach 同步、健康事件与冷静期、并行 Agent 管理、OAuth `303` 回跳 `/auth/github/account#welcome` 以及客户端制品与清单摘要一致性。

### 7.1 本地验证命令与实测结果（Node v22.24.0）

```sh
npm run typecheck                     # tsc -b --pretty false → 0 errors
npm run build                         # tsc -b && vite build → 116 modules, index JS 301.5 kB (gzip 97.0 kB) + 5 lazy chunks
node scripts/check_base_bootstrap.mjs # base bootstrap check OK (<script src="/team/bootstrap.js">)
npm test                              # vitest run → 15 test files, 166 passed
npm run test:api                      # node --test tests/mock-contract.test.mjs → 17 suites, 55 passed
```
