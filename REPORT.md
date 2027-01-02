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

- **Planner 自助申请与后审**（[Host #1471](https://github.com/ProofMesh-org/ProofMesh/issues/1471)）
  - 仅当 Host 明确声明 `planner_flow` 时，已登录成员才可从接入页或个人中心申请开通。旧令牌不会自动增加 Planner 权限。工作台遵照服务端配额，限流期间保留表单，禁止自动重试。
  - 所有已绑定的成员均可通过 `/account?tab=feedback` 查询本人反馈和提出申诉。工单正文及回复按纯文本显示。
  - `/admin?tab=feedback` 需要管理员身份、`admin-control` 和 `planner_flow_admin`。只有通过提额工单时才可随回复提交额度。单成员上限为零表示禁止建题，清空后跟随全局默认。后审中的拆分举报、语义探针拒绝次数与返分惩罚参数独立可选，未提供的数据不显示。
  - 纯验证身份可查询状态和反馈，申请出题权限须先切换成员身份。收到成员档案版本 `profile_version` 后，后审、随单提额和单独调整配额都会回传 `expected_profile_version`（包括 0）。发生 409 时刷新数据，由管理员重新核对后提交。未提供版本的旧接口无法防止跨管理员覆盖。
  - 本地测试可运行 `npx vitest run tests/planner-*.test.tsx`。这些测试使用模拟响应，独立 Mock 服务仍模拟未开通此能力的旧 Host。

- **URL 单一事实源**：全部后端路径收口在 [src/api/endpoints.ts](src/api/endpoints.ts)（`paths.*` / `reads.*` / `commands.*`），全部部署域名常量收口在 [src/config/site.ts](src/config/site.ts)。
- **反向代理**：[deploy/nginx.conf.example](deploy/nginx.conf.example) 暴露 `pm-router` v4.2+ 全部公开与成员面路由（含 `/api/`、`/v1/` 12 条 Verifier Worker POST 路由（非 POST 返回 405，内部路径 404）、`/auth/github/`、`/mcp`、`/install.sh`、`/install.ps1`、`/client/v3/`（静态文件）），`/auth/github/account` 按 `Accept` 头协商 SPA HTML 与 API JSON，并对齐 `4m` 请求体上限与默认上游端口 `8788`。
- **会话与安全边界**：
  - `SessionProvider`（[src/core/session.tsx](src/core/session.tsx)）仅通过 `GET /api/web/bootstrap` 与 `GET /api/health` 同步身份；`/api/runtime` 探针豁免误清空会话；未绑定成员身份的 GitHub Cookie 不会清空用户显式输入的 Bearer 令牌；跨标签切换 Cookie 会话时退役过期响应防止延迟 `401` 误登出。
  - `ApiClient`（[src/api/client.ts](src/api/client.ts)）在代际切换时抛出 `AbortError`，仅在真实超时定时器触发时映射为 `status: 0` 超时错误。
  - 管理员控制台（[src/pages/AdminPage.tsx](src/pages/AdminPage.tsx)）与工作台策略面板（[src/features/workbench/ProposalsPolicyTab.tsx](src/features/workbench/ProposalsPolicyTab.tsx)）统一使用 `hasGoldbachAdmin(bootstrap)` 门控 Goldbach 同步能力组并在进入 `<SubTabs>` 前截断非法 `?tab=goldbach`。
- **工作台与管理台规范**：
  - [单题证明树与首屏复测](docs/PROOF_TREE_PAGING.md) 说明 `task_tree_pages` 能力、分支与搜索游标、深链路径，以及旧 Host 兼容行为。
  - 个人中心沿用 `GET /api/me/tokens` 和 `GET /api/me/agents?activity=1`。可选 `work[]` 通过 `claim_token_id` 关联认领来源，界面仅展示脱敏标识。账号租约以 Host 配额统计为准，已归还名额的验证节点仍可查看。可选 `pat_pings` 只表示 Host 收到该 PAT 的 MCP 心跳，不能证明某个 Agent 在线。旧 Host 缺字段时保留原有租约和授权管理。
  - 个人积分与全站排行榜共享 `GET /api/leaderboard`。Host 如提供具名成员专属积分流水，可在 bootstrap 发布 `member_points` 并实现同源 `GET /api/me/points`。该接口按当前会话返回 `member_id` 和可选的 `breakdown`（分项净积分）、`entries`（含贡献类型及 Unix 秒结算时间）、`daily`（UTC 日净积分，允许负值）、`lease_quota`（额外租约与下一档所需积分）。字段定义见 `AccountPointsDetails`。旧 Host 跳过该接口，显示排行榜分项和已有的解决记录。
  - `DraftVerifyTab` 调用规范 `submit_proof(mode: 'draft')` 与一键 `claim_node`，并透传 `agent_id`，按节点保留草稿与作业查询历史；
  - `NodeModals` 调用 `update_node(action: 'dispatch')`、`replan_node(action: 'execute')`（仅 `reopen` / `decompose`）、`POST .../guidance`（携带 `expected: { version, planner_guidance }` 乐观锁防覆盖）与 `POST .../review-count-counterexample`；
  - `NotesTab` 通过 `task_notes(action: 'post')` 发帖，基于服务端 `untrusted_data_delimiter` 剥离不可信标记并按 `authority` 字段判定权威徽章，提供未发布笔记离页拦截；
  - `NodeInspector` 使用 `TaskDetail.server_time` 计算 `clockOffsetMs` 对齐租约倒计时，并按需调用 `GET /api/tasks/{id}/nodes/{nid}` 加载已验证证明片段与实时指引；
  - 强制释放和暂停并释放使用确认时读到的 `lease_epoch`。提交 `expected_lease_epoch` 后若收到 `stale_lease`，工作台刷新并要求重新确认。旧 Host 缺少代次时仍可普通暂停，强制释放需先更新 Host。
  - `AdminPage` 提供节点归属查询与更正页签（`GET /api/admin/nodes/{id}`、`POST /api/admin/nodes/{id}/contributor`，404 区分 `node_not_found` 与接口不可用）以及超过 1000 成员时的 GitHub 团队服务端搜索分页（`POST /api/admin/github { action: 'search' }`）。
  - 验证节点页从 `GET /api/verifiers` 读取 `queued_trusted_jobs`、`queued_draft_jobs`、`available_trusted_slots` 和 `available_draft_slots`，分开展示排队数和共享槽位余量。只有某类作业有排队且该类可用数明确为零时提示等待。旧 Host 仅显示已有汇总，缺失值不推算为零。
- **题库专题与折叠**（Host #1494 方案 A）：证明任务统一从 `/workbench` 进入。工作台和 `/monitor?tab=tasks` 共享专题与显示范围，默认收起内部拆洞子题和已移出目录的历史题。显式展开时，`GET /api/tasks` 与 `GET /api/cluster/live` 传递 `topic`、`include_internal=true`、`include_archived=true`。过滤只影响目录，保留原有任务详情链接、身份限制与总览统计。旧 Host 按可用的任务号、模块名、标签及父题字段在浏览器内筛选，无法补回服务端省略的元数据。当前列表仍在浏览器分页，选择展示所有子题时可能读取较大响应。
- **实验研究台**：`/projects` 展示实验项目与交付，保留 Lab Runner 入口。目录默认折叠六个已知证明镜像项目，保留显式展开入口、历史详情链接和分页游标。未在前端删除或改写工单。
- **v4 研究项目**：`/projects` 与 `/projects/:projectId*` 完全基于 `/api/v4/projects*`（公开只读、私有 404 隔离、成员态支持创建项目/工单/交付/非作者复核/知识库），所有读取通过 `reads.member*` 经 `retryTransientRead` 封装，草稿按已确认成员作用域隔离。

---

## 3. 契约测试与本地Mock

- **独立 Mock 服务**：[mock/server.mjs](mock/server.mjs) 实现与 `pm-router` v4.2+ 对齐的无依赖本地契约服务（`npm run dev:mock`）。
- **API 契约测试**：`npm run test:api` 运行 [tests/mock-contract.test.mjs](tests/mock-contract.test.mjs) 与 [tests/check-public-rankings.test.mjs](tests/check-public-rankings.test.mjs)。
- **静态架构与安全守护**：[tests/contract.test.ts](tests/contract.test.ts) 与 [tests/deploy-csp.test.ts](tests/deploy-csp.test.ts) 持续校验路由代理、URL 隔离、目录零循环、零分层倒置、零跨 feature 引用及 CSP 安全头。
- **接口真源**：现行前端消费清单以 [src/api/endpoints.ts](src/api/endpoints.ts) 与 [src/api/types.ts](src/api/types.ts) 为唯一真源；Host 侧权威接口契约见主仓 `docs/INTERFACE_CONTRACT.md`。
