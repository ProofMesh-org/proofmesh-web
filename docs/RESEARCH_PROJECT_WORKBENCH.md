# 研究项目工作台（#725 E2 · Web）

网页端研究项目工作台把已有的只读项目入口（`/projects`）接到成员的日常流程：
发现项目 → 查看可做工作 → 按 Host 规则领取 → 查看进度与证据 → 复核或撤回交付。

## 入口

- `/projects`：只读项目入口（PR #122）。每个项目卡片增加「进入项目工作台」。
- `/projects/:projectId`：项目工作台（本页），按项目 ID 读取同一份项目目录。

## 页面内容

- **身份与范围**：显示当前成员身份（`当前身份 <member>`）与 Planner / 管理员徽标；
  只展示服务端项目目录中批准的任务绑定（`task_bindings`），包括允许的工作类型、
  节点范围（或整题范围）、并发上限、绑定是否启用。
- **可做工作**：对每个绑定任务读取 `GET /api/tasks/{task_id}?include_proofs=0`，列出
  `status = OPEN` 的叶节点（节点 ID、命题、难度、最低档位）以及已暂停/阻塞的节点
  （`pause_reason` / `pause_category`）。**可领数一律显示「未知」**——该数字须由
  Host 按当前身份核实，网页不推算、不伪造。
- **领取方式**：网页不代领、不启动模型。页面提示使用客户端 MCP 工具
  `claim_next_node`（`task_ids=[<task_id>]`）或 `claim_node`（`node_id=…`）领取，
  租约/预算/资格由 Host 校验；受限身份看不到可做工作时不会显示可领状态。
- **进度与证据**：显示任务状态、派发开关、叶子进度（已验证/总叶子、开放/租约中节点），
  并链接到任务工作台（证明树、笔记、探索、核验、合并证明等既有标签页）。
- **交付复核**：读取服务端 closeout 账本
  `GET /api/research/closeout/deliveries?project_id=…&task_id=…`，逐条显示状态、成员、
  work/epoch、尝试目的与更新时间。可执行的动作严格按账本状态机：
  - 非作者：`delivered_pending_review` → 通过 / 退修 / 争议；`repair` → 争议；
  - 作者：`delivered_pending_review` / `repair` / `disputed` → 撤回；自审入口不出现；
  - 提交 `POST /api/research/closeout/deliveries/decision`
    （`{delivery_id, epoch, action, note?}`，由 Host 校验自审与旧代次）。

## 身份与降级

| 身份 | 行为 |
|---|---|
| 未登录 | 显示登录门（「登录后进入证明工作台」），不请求项目目录、任务、closeout 接口 |
| 仅 verifier 角色 | 显示受限提示，不请求上述接口 |
| 普通成员 | 项目目录 + 任务摘要；closeout 列表只含本人回执，可复核他人待审交付、只能撤回自己的 |
| Planner / 管理员 | 同上，另可看到任务内全部交付回执（由 Host 决定，页面按 `scoped_to_member` 展示提示） |

- 项目目录失败（如 503）：整页显示「项目服务暂不可用」与「重新读取」。
- 任务摘要失败：仅任务卡显示「任务服务暂不可用」+「重试读取任务」，链接仍可用。
- closeout 服务未启用/不可用（404/503）：仅复核区显示「交付复核服务未启用或暂不可用」，
  其余部分继续工作。
- 未知项目 ID：显示「未找到该项目」，不显示可领数或任何伪造数据。

## 依赖与启用

- Engine 需暴露 `GET /api/research/projects`（#816 / #725 1B，已合入 dev）。
- 交付复核依赖 Engine 的 closeout 账本路由组 `research-closeout`（#827 / #826 E1 第一批），
  需在 `PROOFMESH_RUST_ROUTES` 中启用；未启用时复核区按降级提示处理。
- 本页不调用模型、不写 localStorage 之外的状态；关注偏好仍由 `/projects` 卡片管理，
  关注/浏览不会触发认领或模型调用。

## 验证

- `npm run typecheck`
- `npx vitest run tests/project-workbench.test.tsx`（8 例：成员/作者撤回/Planner/verifier/
  未登录/closeout 降级/任务降级/未知项目）
- `npm test`、`npm run test:api`、`npm run build`
- 隔离 PG16 + 真实 Host 联调：`tests/live-host.e2.test.tsx`（设 `E2_LIVE_API_BASE` 后运行），
  记录与脱敏回执见 `docs/E2_JOINT_VERIFICATION.md`
