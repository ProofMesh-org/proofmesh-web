# E2 联调可复跑记录（Web #122 + Web #123 + Engine #827）

> **历史联调归档（`LAMPAS` legacy 目录模式）**：本文件保留 Web `#122/#123` 与 Engine `#827` 评审阶段的一次性隔离联调记录，不代表当前默认 v4 项目工作台路径。现行 v4 成员项目说明见 [`RESEARCH_PROJECT_WORKBENCH.md`](RESEARCH_PROJECT_WORKBENCH.md)，前端唯一 URL 出口见 [`src/api/endpoints.ts`](../src/api/endpoints.ts)。

本记录对应评审意见：用隔离 PG16 + 真实 Host 验证「研究项目工作台」从发现项目、看可做工作、
经 MCP 领取到核对交付/退修/重交/复核回执的链路，并核对身份与按钮展示。

## 提交

- **Engine**：`ProofMesh-org/ProofMesh` PR #827 分支 `feat/826-e1-research-review`，head
  `dcdc3cc969726aa0bd67df0dc027ded62c7430e5`（`fix(research): atomic fingerprint dedup, instance ownership and purpose
  validation (#827 review r2)`）。
- **Web**：本 PR 分支 `feat/725-e2-project-workbench`，基准 `ce264cea4a86ae076f73d03d1f84deca95db03cc`
  （叠在 Web #122 `860b9c06` 之上，含本 PR 的 live 测试与记录）。
- **Web #122**：评审时仍为 OPEN；#122 合入后本 PR 应 rebase 到 dev 并确认净 diff 仅剩 E2
  （`ProjectWorkbenchPage`、`tests/project-workbench.test.tsx`、`tests/live-host.e2.test.tsx`、
  `src/App.tsx`、`src/pages/ProjectsPage.tsx`、`src/api/*`、文档）。

## 环境（一次性、可丢弃）

- PostgreSQL **16.16**（Docker `postgres:16`），库 `proofmesh`，一次性 schema `pm_e2_1`。
- `pm-host` 二进制以 Engine `dcdc3cc9` 的源码构建（dev profile）。
- `PROOFMESH_RUST_ROUTES=health,runtime,tasks,notices,mcp,research-closeout`；
  `PROOFMESH_RESEARCH_PROJECTS_FILE` 指向隔离项目目录：`project_id=parity-725`、`status=active`、
  绑定 `task_id=L-e2`、`allowed_work_types=["exploration"]`、`node_scope=[]`、`enabled=true`。
- 临时成员令牌（仅隔离环境，便已脱敏）：`ada`(prover) / `bo`(prover) / `plan`(planner) /
  `vera`(verifier)。
- 夹具：任务 `L-e2`（ACTIVE、dispatch_enabled=1）、节点 `n1`/`n2`（OPEN）、
  `exploration_settings` 启用、工单 `101..107`（版本 2 / 方向 B / epoch 3 / agent `ada:inst` 或
  `bo:inst`）与各 2 条 `exploration_events`（工单 101→事件 1,2；102→3,4；…；107→13,14）。

## 复跑命令

```sh
# 1) 迁移 + 夹具
PROOFMESH_DATABASE_URL=postgresql://... PROOFMESH_RUST_PG_SCHEMA=pm_e2_1 pm-host --migrate
psql "$PROOFMESH_DATABASE_URL" -v ON_ERROR_STOP=1 -f <隔离夹具 SQL，见本节说明>

# 2) 启动隔离 Host（loopback）
PROOFMESH_RUST_BIND=127.0.0.1:18787 PROOFMESH_RUST_MEMBER_TOKENS="ada:tok-ada-prover:prover;bo:tok-bo-prover:prover;plan:tok-plan-planner:planner;vera:tok-vera-verifier:verifier" \
PROOFMESH_RUST_ROUTES="health,runtime,tasks,notices,mcp,research-closeout" \
PROOFMESH_RESEARCH_PROJECTS_FILE=<隔离 research-projects.json> \
PROOFMESH_RUST_BACKGROUND_TASKS=0 pm-host

# 3) 成员经 MCP 自动领取（示例已更新为规范工具名，省略 node_id）
curl -sS -X POST -H "Authorization: Bearer $ADA_TOKEN" -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"claim_node","arguments":{"task_ids":["L-e2"],"agent_id":"ada:inst"}}}' \
  http://127.0.0.1:18787/mcp
# 回执：isError=false；node_id=n1；status=LEASED；claimed_by=ada:inst；lease_epoch=1

# 4) Web 工作台 live 测试（真实 fetch，无 mock）
E2_LIVE_API_BASE=http://127.0.0.1:18787 E2_LIVE_RECEIPT_FILE=e2-live-receipts.json \
  npx vitest run tests/live-host.e2.test.tsx
# → 3 passed
```

## 实测结果（Web 工作台 × 真实 Host）

`tests/live-host.e2.test.tsx`（无 `E2_LIVE_API_BASE` 时自动 skip，常规 `npm test` 不受影响）：

1. **成员 ada**：页面显示项目标题、`当前身份 ada`、`可领数：未知（以任务页和当前身份为准）`；
   只列 OPEN 节点（`n2`；已被 MCP 领取的 `n1` 不在开放工作里）；显示客户端 MCP 领取指引
   （自动领取或指定节点领取）；页面无任何认领/领取按钮。交付回执只看到自己的
   `交付 #ada_pending`（待复核，有「撤回」按钮、无「通过」按钮），看不到 bo 的待复核交付。
2. **可复核成员 planner (`plan`)**：页面显示 Planner 徽标与 `当前身份 plan`；能看到任务内全部交付
   （ada 与 bo 的回执）。对 bo 的待复核交付点「退修」→ 该行状态变为退修，动作只剩「争议」
   （非作者）；随后 ada 以 `attempt_purpose="repair"` 提交新工单 107 的交付（重交），planner
   刷新后看到新回执待复核，点「通过」→ 该行状态变为已通过。
3. **访客 / verifier-only**：未登录显示「登录后进入证明工作台」，不展示工作台数据；
   `vera`（verifier-only）显示「当前身份无权访问证明工作台」，不显示项目标题/可领数。

（接口侧权限回执见 Engine PR #827 评论：未认证 401、verifier 403、自审 403、非作者撤回 403、
旧 epoch 409、外来事件 400 等。）

## 脱敏 HTTP 回执（本次 live 测试捕获，仅 method/path/status）

Host: `http://127.0.0.1:18787`，共 36 条。

| # | Method | Status | Path |
|---|---|---|---|
| 1 | GET | 200 | `/api/tasks/L-e2?include_proofs=0` |
| 2 | POST | 200 | `/api/research/closeout/deliveries` |
| 3 | POST | 200 | `/api/research/closeout/deliveries` |
| 4 | GET | 404 | `/api/web/bootstrap` |
| 5 | GET | 200 | `/api/health` |
| 6 | GET | 200 | `/api/runtime` |
| 7 | GET | 200 | `/api/research/projects` |
| 8 | GET | 200 | `/api/site-notices` |
| 9 | GET | 200 | `/api/research/closeout/deliveries?project_id=parity-725&task_id=L-e2` |
| 10 | GET | 200 | `/api/tasks/L-e2?include_proofs=0` |
| 11 | GET | 404 | `/api/web/bootstrap` |
| 12 | GET | 200 | `/api/runtime` |
| 13 | GET | 200 | `/api/health` |
| 14 | GET | 200 | `/api/research/projects` |
| 15 | GET | 200 | `/api/site-notices` |
| 16 | GET | 200 | `/api/research/closeout/deliveries?project_id=parity-725&task_id=L-e2` |
| 17 | GET | 200 | `/api/tasks/L-e2?include_proofs=0` |
| 18 | POST | 200 | `/api/research/closeout/deliveries/decision` |
| 19 | GET | 200 | `/api/research/closeout/deliveries?project_id=parity-725&task_id=L-e2` |
| 20 | POST | 200 | `/api/research/closeout/deliveries` |
| 21 | GET | 404 | `/api/web/bootstrap` |
| 22 | GET | 200 | `/api/runtime` |
| 23 | GET | 200 | `/api/health` |
| 24 | GET | 200 | `/api/site-notices` |
| 25 | GET | 200 | `/api/research/projects` |
| 26 | GET | 200 | `/api/research/closeout/deliveries?project_id=parity-725&task_id=L-e2` |
| 27 | GET | 200 | `/api/tasks/L-e2?include_proofs=0` |
| 28 | POST | 200 | `/api/research/closeout/deliveries/decision` |
| 29 | GET | 200 | `/api/research/closeout/deliveries?project_id=parity-725&task_id=L-e2` |
| 30 | GET | 404 | `/api/web/bootstrap` |
| 31 | GET | 404 | `/api/web/bootstrap` |
| 32 | GET | 200 | `/api/runtime` |
| 33 | GET | 403 | `/api/runtime` |
| 34 | GET | 404 | `/auth/github/session` |
| 35 | GET | 200 | `/api/health` |
| 36 | GET | 200 | `/api/site-notices` |

说明：`/api/web/bootstrap` 404 是 Host 未提供该聚合端点时的正常探测回退（随后走 `/api/runtime`）；
verifier-only 页面的 `/api/runtime` 403 是既有 verifier 角色限制（页面已显示受限提示）。

## 边界

- 工作台不代领，实测由成员经客户端 MCP 自动领取 `n1`。现行工具 `claim_node` 省略
  `node_id` 时自动领取，传入 `node_id` 时领取指定节点。
- 「退修再交」目前通过 `attempt_purpose="repair"` 的新工单/新回执体现；E1 的显式关联字段与
  贡献回执导出按评审意见留到后续 PR。
- `#122` 合入后需 rebase 本 PR 并确认净 diff 仅剩 E2 增量（目前 #122 仍 OPEN）。
