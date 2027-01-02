## v4 成员项目

默认从 `GET /api/v4/projects` 读取成员项目，用 `next_after` 作为下一页的 `after`。详情由 `GET /api/v4/projects/{id}` 提供。成员打开项目后，页面分别读取两组摘要。每组每页最多四条，可独立翻页、重试或刷新回首页。

| 列表 | 相对项目详情的 GET 路径 | 如何使用 |
| --- | --- | --- |
| 可认领工作 | `/work?claimable=true&limit=4` | 查看工作版本、租约轮次与来源，复制工作 ID。实际认领时须由 Host 再次确认当前状态 |
| 待复核交付 | `/deliveries?pending=true&limit=4` | 查看作者、证据等级与验证状态，复制交付 ID。出现在列表中不授予复核权限 |

页面使用各自的游标，不推算总数。切换成员或项目时清除两组列表。请求失败或响应不符合当前项目及筛选条件时，保留另一组列表和当前组的重试入口。只读列表不加载交付全文，不会占用租约、触发复核或改变证据等级。

现行 v4 页面同时支持公开项目的匿名/未绑定只读浏览（工单列表/详情 `/projects/:projectId/work/:workId`、交付列表/详情 `/projects/:projectId/deliveries/:deliveryId`、知识库 `/knowledge`），以及项目成员的写操作（新建项目 `POST /api/v4/projects`、绑定研究台 `PUT .../benches/{bench}`、创建/认领/提交工单、复核交付、发布知识条目）。完整前端路径以 [`src/api/endpoints.ts`](../src/api/endpoints.ts) 为准；Host 侧完整接口与权限规则见主仓 [`docs/PROJECT_WORKBENCHES.md`](https://github.com/ProofMesh-org/ProofMesh/blob/dev/docs/PROJECT_WORKBENCHES.md)。

在 PM `f13864d9` 的独立 Host 和临时 PG16 上，用合成项目核对了两组各 5 条记录的首尾页。对应的 [Host 读取契约](https://github.com/ProofMesh-org/ProofMesh/blob/f13864d9d80b9fbdab8df9fac69ab17137ae102e/docs/PROJECT_WORKBENCHES.md) 与 [Web #133](https://github.com/ProofMesh-org/proofmesh-web/issues/133) 记录范围。

仍部署 LAMPAS 旧目录的站点可显式设置 `window.__PROOFMESH_CONFIG__.project_api = 'legacy'`。以下旧目录、关注与 closeout 说明只适用于该模式。v4 请求失败不会切换至旧接口。

# 研究项目工作台（LAMPAS E2 · Web）

网页端研究项目工作台把已有的只读项目入口（`/projects`）接到成员的日常流程：
发现项目 → 查看可做工作 → 按 Host 规则领取 → 查看进度与证据 → 复核或撤回交付。

## 入口

- `/projects`：只读项目入口（PR #122）。每个项目卡片增加「进入项目工作台」。
- `/projects/:projectId`：项目工作台（本页），按项目 ID 读取同一份项目目录。

## 页面内容

- **身份与范围**：显示当前成员身份（`当前身份 <member>`）与 Planner / 管理员徽标；
  只展示服务端项目目录中批准的任务绑定（`task_bindings`），包括允许的工作类型、
  节点范围（或整题范围）、并发上限、绑定是否启用。
- **可做工作（证明节点）**：当绑定 `allowed_work_types` 包含 `proof` 时，对每个绑定任务读取
  `GET /api/tasks/{task_id}?include_proofs=0`，列出 `status = OPEN` 的叶节点（节点 ID、命题、
  难度、最低档位）以及已暂停/阻塞的节点（`pause_reason` / `pause_category`）；若配置了
  `node_scope`，按 `TaskDetail.nodes[].parent_node_id` 计算所列节点及其同任务后代子树闭包，
  仅列出子树范围内的开放节点并禁用整题自动领取提示。若 `allowed_work_types` 未包含
  `proof`，明确提示不要领取证明节点。**可领数一律显示「未知」**——网页不推算、不伪造。
- **探索工单（Researcher · 仅旧 legacy 模式，v4 已退役）**：v4 Host 已退役 `GET /api/tasks/{task_id}/explorations`（返回 `404 route_retired`），新研究工作流统一使用 `/api/v4/projects/{id}/work` 与 `/deliveries`。仅历史 legacy 目录仍展示工单状态、节点/版本、分配标记
  （公开 / 分配给你 / 已定向分配）、是否处于 `node_scope` 子树范围（在任务节点加载完成前不断言越界；任务树加载失败时对非显式根节点标记「节点范围待核对」）、持有者、epoch 与去标签后的方向说明
  （长文本支持折叠展开）。整题绑定提示 `list_exploration`、`claim_next_exploration` 与
  `claim_exploration`；子树绑定（`node_scope` 非空）禁用整题自动领取，仅提示定向
  `claim_exploration`。达到 50 条上限时提示通过 MCP `after_work_id` 翻页。
- **领取方式**：网页不代领、不启动模型。项目处于非 `active` 状态或绑定未启用时提示停止新领取。
- **进度与证据**：显示任务状态、派发开关与节点统计，并提供直达任务工作台对应标签页的链接
  （证明树、`?tab=explorations`、`?tab=notes`、`?tab=merged`）。
- **交付复核**：读取服务端 closeout 账本
  `GET /api/research/closeout/deliveries?project_id=…&task_id=…[&after_delivery_id=…&limit=…]`，逐条显示状态、成员、
  work/epoch、尝试目的、方向摘要（长文本可展开）与更新时间；当服务端返回
  `has_more=true` 且提供递增的 `next_after_delivery_id` 时，展示「加载更多交付回执」按钮按游标向后翻页并按
  `delivery_id` 去重合并（若返回 `truncated=true` 或无有效游标则显示截断提示）。可执行的动作同时受账本状态机、项目/绑定状态与复核权限门禁约束：
  - 项目非 `active`（已暂停/已归档）或绑定未启用（`enabled=false`）时：隐藏全部复核与撤回按钮，仅支持只读查看（与 Host `decide_delivery` 写保护一致）；
  - 非作者且为授权复核角色（Planner / 管理员）、`assigned_reviewer` 为本人或服务端显式返回
    `can_review=true`：`delivered_pending_review` → 通过 / 退修 / 争议；`disputed` → 通过 / 退修；`repair` → 争议；
  - 其他非作者：不展示复核按钮，提示「需授权复核角色或指定复核者处理」；
  - 作者：`delivered_pending_review` / `repair` / `disputed` → 撤回；自审入口不出现；
  - 提交 `POST /api/research/closeout/deliveries/decision`
    （`{delivery_id, epoch, action, note?, expected_status?, expected_review_version?}`；记录包含 `review_version` 时一并附带乐观并发校验字段，由 Host 最终校验角色、自审、旧代次与版本冲突）。

## 身份与降级

| 身份 | 行为 |
|---|---|
| 未登录 | 显示登录门（「登录后进入证明工作台」），不请求项目目录、任务、closeout 接口 |
| GitHub 已登录但未绑定成员 | 顶栏显示「用户名 · 待绑定身份」；正文显示「完成绑定后进入证明工作台」与「完成加入团队」按钮（直达个人中心），不请求项目目录、任务、closeout 接口 |
| 仅 verifier 角色 | 显示受限提示，不请求上述接口 |
| 普通成员 | 项目目录 + 任务摘要 + 允许的探索工单；closeout 列表仅含本人回执（只能撤回自己的）；若被指定为 `assigned_reviewer` 或服务端标记 `can_review=true` 才显示他人交付的复核按钮 |
| Planner / 管理员 | 同上，另可看到任务内全部交付回执（由 Host 决定，页面按 `scoped_to_member` 展示提示） |

- 身份校验（`/api/health`）失败：不再停留在加载态；展示带「重新读取」按钮的错误卡片，401/403 时额外提示鉴权失效/权限不足并提供「清理令牌」（或 GitHub 登录下的「退出登录」）。
- 项目目录失败（如 503）：整页显示「项目服务暂不可用」与「重新读取」。
- 任务摘要失败：仅任务卡显示「任务服务暂不可用」+「重试读取任务」，链接仍可用。
- 探索工单接口未提供/不可用（404/503）：仅探索区显示「探索工单服务暂不可用」+ 重试按钮与 MCP `list_exploration` 指引。
- closeout 服务未启用/不可用（404/503）：仅复核区显示「交付复核服务未启用或暂不可用」，
  其余部分继续工作。
- 未知项目 ID：显示「未找到该项目」，不显示可领数或任何伪造数据。

## 部署窗口、超时与重试

- 项目目录 `GET /api/research/projects` 每次尝试超时为 3 秒，最多 3 次；仅对超时、网络失败和
  HTTP 502/503/504 做有限重试，重试间隔为 100ms / 250ms，整体最坏等待小于 10 秒。
  401/403/400 等确定性失败不重试，直接进入错误态。
- 重试耗尽后显示明确错误卡片：超时、5xx 与网络失败分别给出 Host 可能正在滚动部署的说明，
  保留「重新读取」按钮并显示服务返回的技术信息；加载中提示请求会自动重试。
- `/api/health` 请求使用 8 秒超时，低于 15 秒轮询周期，避免轮询在超时前中止上一次请求而永久停在加载态；
  轮询定时器也不会抢占仍在途的同一请求。
- SPA 路由切换关闭 React Router 的 transition 保持旧页面行为：懒加载分块未就绪时先显示页面加载提示，
  不再只改地址栏而保留上一页内容。项目入口和项目工作台会立即更新 `document.title`。
- 路由级错误边界捕获部署窗口内失效的旧分块，展示「页面加载失败」、刷新按钮和恢复提示，
  避免旧页面残留。导航到其他页面时错误边界随 location key 重置。

### 部署前后留痕清单

1. 在滚动部署前后分别保存 `/projects` 与 `/projects/<id>` 截图，记录时间、地址栏和页面标题。
2. 导出或保留浏览器 Network 中 `/api/health`、`/api/research/projects` 的状态码、耗时与响应头
   （至少包含 `cache-control` / `etag`），以及失败分块请求的 URL 和状态码；不要保存 Cookie 或令牌。
3. 对照对应时间的 Deploy Staging run 与 Host 日志，确认是部署重启、缓存失效还是网络中断；
   若页面在约 10 秒内进入可重试错误态，按「重新读取」验证是否恢复，若仍失败再通知 Host 负责人。

## 依赖与启用

- Engine 需暴露 `GET /api/research/projects`（#816 / LAMPAS 1B，已合入 dev）。
- 交付复核依赖 Engine 的 closeout 账本路由组 `research-closeout`（Engine PR `#834` 替换已由 `#832` 回滚的 `#827`，
  补齐复核权限门禁、游标分页、`disputed → accepted | repair` 与乐观并发字段），需在 `PROOFMESH_RUST_ROUTES` 中启用；未启用时复核区按降级提示处理。
- 本页不调用模型、不写 localStorage 之外的状态；关注偏好仍由 `/projects` 卡片管理，
  关注/浏览不会触发认领或模型调用。

## 验证

- `npm run typecheck`
- `npx vitest run tests/project-workbench.test.tsx`（覆盖成员/作者撤回/Planner/`disputed` 裁定与乐观并发字段/游标翻页/暂停归档及禁用绑定只读/verifier/未登录/closeout 与探索降级/任务降级/未知项目等）
- `npm test`、`npm run test:api`、`npm run build`
- 隔离 PG16 + 真实 Host 联调：`tests/live-host.e2.test.tsx`（设 `E2_LIVE_API_BASE` 后运行），
  旧记录见 [`E2_JOINT_VERIFICATION.md`](E2_JOINT_VERIFICATION.md)（历史 `LAMPAS` E2 联调归档）。
