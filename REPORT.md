# ProofMesh Web — v4 架构与接口契约摘要

> 面向 Rust `pm-router` / `pm-host` v4.2+ 的独立单页前端（React 19 + TypeScript 5.8 + Vite 6 + react-router-dom 7）。

---

## 1. 架构分层与依赖方向

`src/` 采用严格单向分层，并由 [tests/contract.test.ts](tests/contract.test.ts) 强制守护零反向依赖、零跨 feature 引用、零目录循环：

```text
config/ & api/  (零页面/组件依赖；唯一允许持有后端 URL 路径的层)
      ↓
core/           (会话状态 SessionProvider、轮询 useQuery、格式化、角色判定)
      ↓
components/ui/  (纯基础 UI 原语：Badge / CopyButton / DataTable / LeanCode / Modal / SubTabs / Toast)
      ↓
components/     (站点级共享壳层：SiteHeader / MemberAuthGate / ThemeToggle / WelcomeLink / GithubAvatar)
      ↓
features/*      (各业务域完全隔离：account / admin / join / monitor / notices / research / welcome / workbench)
      ↓
pages/ & App.tsx (路由装配、懒加载与预取)
```

样式采用牛油果极简主题体系（`src/styles/tokens.css`、`global.css`、`components.css` 与各页面独立样式表），`.admin-*` 样式严格限定于管理控制台页面与 `src/features/admin/`。

---

## 2. 后端契约与鉴权边界

- **URL 单一事实源**：全部后端路径收口在 [src/api/endpoints.ts](src/api/endpoints.ts)（`paths.*` / `reads.*` / `commands.*`），全部部署域名常量收口在 [src/config/site.ts](src/config/site.ts)。
- **反向代理**：[deploy/nginx.conf.example](deploy/nginx.conf.example) 暴露 `pm-router` v4.2+ 全部公开与成员面路由（含 `/api/`、`/v1/` 12 条 Verifier Worker POST 路由（非 POST 返回 405，内部路径 404）、`/auth/github/`、`/mcp`、`/install.sh`、`/install.ps1`、`/client/v3/`（静态文件）），`/auth/github/account` 按 `Accept` 头协商 SPA HTML 与 API JSON，并对齐 `4m` 请求体上限与默认上游端口 `8788`。
- **会话与安全边界**：
  - `SessionProvider`（[src/core/session.tsx](src/core/session.tsx)）仅通过 `GET /api/web/bootstrap` 与 `GET /api/health` 同步身份；`/api/runtime` 探针豁免误清空会话；未绑定成员身份的 GitHub Cookie 不会清空用户显式输入的 Bearer 令牌；跨标签切换 Cookie 会话时退役过期响应防止延迟 `401` 误登出。
  - `ApiClient`（[src/api/client.ts](src/api/client.ts)）在代际切换时抛出 `AbortError`，仅在真实超时定时器触发时映射为 `status: 0` 超时错误。
  - 管理员控制台（[src/pages/AdminPage.tsx](src/pages/AdminPage.tsx)）与工作台策略面板（[src/features/workbench/ProposalsPolicyTab.tsx](src/features/workbench/ProposalsPolicyTab.tsx)）只在旧部署显式发布 `goldbach` 或 `goldbach-admin` 时显示同步与目录写入入口。原生 Host 已退役这组路由。`sync-health`、`reflux-congestion` 和 `task-breaker` 不能证明目录可写。
- **工作台与管理台规范**：
  - [单题证明树与首屏复测](docs/PROOF_TREE_PAGING.md) 说明 `task_tree_pages` 能力、分支与搜索游标、深链路径，以及旧 Host 兼容行为。
  - `DraftVerifyTab` 调用规范 `submit_proof(mode: 'draft')` 与一键 `claim_node`，并透传 `agent_id`，按节点保留草稿与作业查询历史；
  - `NodeModals` 调用 `update_node(action: 'dispatch')`、`replan_node(action: 'execute')`（仅 `reopen` / `decompose`）、`POST .../guidance`（携带 `expected: { version, planner_guidance }` 乐观锁防覆盖）与 `POST .../review-count-counterexample`；
  - `NotesTab` 通过 `task_notes(action: 'post')` 发帖，基于服务端 `untrusted_data_delimiter` 剥离不可信标记并按 `authority` 字段判定权威徽章，提供未发布笔记离页拦截；
  - `NodeInspector` 使用 `TaskDetail.server_time` 计算 `clockOffsetMs` 对齐租约倒计时，并按需调用 `GET /api/tasks/{id}/nodes/{nid}` 加载已验证证明片段与实时指引；
  - 强制释放和暂停并释放使用确认时读到的 `lease_epoch`。提交 `expected_lease_epoch` 后若收到 `stale_lease`，工作台刷新并要求重新确认。旧 Host 缺少代次时仍可普通暂停，强制释放需先更新 Host。
  - `AdminPage` 提供节点归属查询与更正页签（`GET /api/admin/nodes/{id}`、`POST /api/admin/nodes/{id}/contributor`，404 区分 `node_not_found` 与接口不可用）以及超过 1000 成员时的 GitHub 团队服务端搜索分页（`POST /api/admin/github { action: 'search' }`）。
- **v4 研究项目**：`/projects` 与 `/projects/:projectId*` 完全基于 `/api/v4/projects*`（公开只读、私有 404 隔离、成员态支持创建项目/工单/交付/非作者复核/知识库），所有读取通过 `reads.member*` 经 `retryTransientRead` 封装，草稿按已确认成员作用域隔离。

---

## 3. 契约测试与本地Mock

- **独立 Mock 服务**：[mock/server.mjs](mock/server.mjs) 实现与 `pm-router` v4.2+ 对齐的无依赖本地契约服务（`npm run dev:mock`）。
- **API 契约测试**：`npm run test:api` 运行 [tests/mock-contract.test.mjs](tests/mock-contract.test.mjs) 与 [tests/check-public-rankings.test.mjs](tests/check-public-rankings.test.mjs)。
- **静态架构与安全守护**：[tests/contract.test.ts](tests/contract.test.ts) 与 [tests/deploy-csp.test.ts](tests/deploy-csp.test.ts) 持续校验路由代理、URL 隔离、目录零循环、零分层倒置、零跨 feature 引用及 CSP 安全头。
- **接口真源**：现行前端消费清单以 [src/api/endpoints.ts](src/api/endpoints.ts) 与 [src/api/types.ts](src/api/types.ts) 为唯一真源；Host 侧权威接口契约见主仓 `docs/INTERFACE_CONTRACT.md`。

### 3.1 原生路由回归（[#230](https://github.com/ProofMesh-org/proofmesh-web/issues/230)）

基线为 [Web 556cb143](https://github.com/ProofMesh-org/proofmesh-web/tree/556cb1430db85ab1d50336dc0238e42cc219a1ac) 和 [Host c89f5674](https://github.com/ProofMesh-org/ProofMesh/tree/c89f5674131ca15cafc5ac4e54092f97b6077ed6)。[共享用例](tests/host-route-cases.mjs) 在三个配置中各检查 34 组请求，覆盖方法、路径、挂载条件和 404 错误码。

| `MOCK_PROFILE` | 只读任务、笔记、验证节点 | 提案、贡献、Planner 写入、MCP | 实例、管理、项目 |
|---|---|---|---|
| `core-read` | 已挂载 | 未挂载 | 未挂载 |
| `core` | 已挂载 | 已挂载 | 未挂载 |
| `full`（默认） | 已挂载 | 已挂载 | 已挂载 |

- 个人令牌在 `agents` 或 GitHub WebFlow 开启时可用。用 `MOCK_GITHUB_MODE=enabled` 检查后者。`verifiers` 独立表示验证池可用，只有 `full` 模拟启用验证池。
- `POST /api/tasks/{id}/notes` 返回 `404 route_not_taken_over`。笔记写入使用 MCP。`/api/admin/goldbach` 及其子路径返回 `404 route_retired`。项目关闭时是 `404 project_route_not_found`。
- 原生建任务和策略写入都拒绝 `catalogue_paused`。旧目录交互只在另选 `MOCK_PROFILE=legacy-goldbach` 时测试，独立于原生矩阵。
- 任务摘要省略 `pending_proposals`，Prover 可通过 `replan_node(action="list")` 读取提案。用 `MOCK_PENDING_DRAFT=1` 模拟草稿排队，再以作业 ID 查询。模拟服务只保存测试结果，不运行 Lean。

在 Web 仓运行 `npm run test:api` 检查 Mock。准备可信的主仓源码与 Rust 工具链后，运行 `node scripts/check_native_routes.mjs ../ProofMesh`。脚本复制源码到临时目录，用相同用例调用真实 `pm-router` 和仓内替身服务，结束后删除临时副本。首次执行需要下载 Cargo 锁定的依赖。可用 `CARGO_TARGET_DIR` 复用依赖构建缓存。

`mounted` 只检查请求未被 404 或 405 拦截。身份、业务结果、PostgreSQL、反向代理与部署环境仍需单独验收。
