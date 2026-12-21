# ProofMesh Web — 前端剥离与 React 重构报告

> 目标：把 ProofMesh Engine 仓（Python 标准库 + 内嵌 HTML/CSS/JS）中的**全部前端**剥离出来，在 proofmesh-web 仓用 **React 19 + TypeScript + Vite** 重构；前后端**完全分离**，所有跨端能力都收敛为一份独立 API 契约；剥离中发现的耦合点，一律假设「后端存在对应独立 API」，前端先按该契约实现界面与交互，并在本文完整复述接口调用与功能。
>
> 基线：Engine `main` @ `e38cc46`（含 #273 Host 接口契约、#276 前端剥离 PR）。

---

## 1. 结论摘要

公开指南 `/welcome` 独立于成员会话，不请求 Host。阅读或关闭后通过本机 `proofmesh_welcome_seen` 记录选择。

| 项目 | 结果 |
| --- | --- |
| 剥离范围 | 控制台 SPA（`#live` / `#workbench` / `#invite` / `#admin`）、个人中心 `/account`、`/join` 与 `/join/form` 入口、KaTeX/markdown-it 资源、安装与接入提示词模板 |
| 剥离方式 | 用一次性脚本从 Engine 模块导入并导出运行时产物，再拆分为 markup/CSS/JS 与图标、客户端目录、提示词等派生文件；快照与脚本已在交付前删除，派生产物提交在 `src/`（重建方式见 §2.2） |
| 重构栈 | React 19、TypeScript 5.8、Vite 6、react-router-dom 7；无 UI 框架，直接复用 Engine 的 Metro 设计系统 CSS |
| 前后端分离 | `src/api/` 是唯一知道 URL 的层；`mock/server.mjs` 是这份契约的独立实现（无 Python、无数据库、无第三方依赖） |
| 后端接口 | 47 条 REST/MCP 端点（§5）；其中 **1 条是本次新增的「假设 API」**：`GET /api/web/bootstrap`（替代全部服务端渲染注入）。另有 3 条在 Engine 中已存在、但本次被提升为 SPA 契约并显式登记：`POST /auth/github/account`、`GET /api/me/agents?activity=1`、`POST /api/me/agents/revoke` |
| 验证 | `tsc --noEmit` 0 错误；`vite build` 成功；`vitest` 63 项通过；`node --test` 17 项契约测试通过；五张页面截图（§7）均为真实浏览器渲染 |
| 未完成 | 见 §8：Agent 开工提示词为精简版、工作台租约倒计时用本机时钟等（均已标注） |

---

## 2. 剥离：源、目标与证据

### 2.1 Engine 前端到底是什么

Engine 没有 `static/` 前端目录，浏览器拿到的一切都由 Python 在**进程启动时拼装**：

| Engine 文件 | 作用 | 规模 |
| --- | --- | --- |
| `proofmesh/dashboard.py` | `PAGE` 字符串：`<head>` + 内联 `<style>`（`dashboard.css` + `tile_motion.STYLE`）+ `<main>` 标记 + 约 3.4k 行内联 JS；`render()` 再按部署特性做占位符替换 | 3568 行 / 220 KB |
| `proofmesh/dashboard.css` | 设计系统（Metro UI、Goldbach 配色、日/夜主题） | 4271 行 / 100 KB |
| `proofmesh/admin_view.py` | 管理员面板 `PANEL` 与逻辑 `SCRIPT` | 420 行 |
| `proofmesh/github_view.py` | 个人中心整页 `ACCOUNT`（独立 CSS+JS）、GitHub 管理面板、邀请处理器 | 420 行 |
| `proofmesh/tile_motion.py` | 磁贴动效 `STYLE` + 入场脚本 | 2 KB |
| `proofmesh/static/workbench/` | 本地打包的 KaTeX、markdown-it 与字体 | 66 个文件 |
| `proofmesh/server.py` | 39 条 REST 路由、`/mcp`、`/auth/github/*`、静态与别名校验 | 2010 行 |

因此「剥离」必须分两层：**静态层**（HTML 标记、CSS、JS、资源）与**运行时事实层**（哪些视图可见、GitHub 登录模式、安装源、验证模式、模型目录、CLIENT 适配器表、加入提示词）。后者在原实现里由服务端注入，是前后端耦合的根源。

### 2.2 提取过程与产物（快照已随仓库清理移除）

剥离时用一次性脚本从 Engine 导入模块、原样导出运行时产物（不修改 Engine 仓库），再拆分成可审阅的片段。快照目录（约 4 MB、103 个文件，含 KaTeX 字体）与生成脚本已在交付前删除，**运行与构建不依赖它们**；派生结果已提交在 `src/` 中。当时导出并拆分出的内容为：

```
pages/index.default.html          359 KB  控制台运行时输出（默认部署）
pages/index.github-bound.html              GitHub 绑定模式（+ 74 行差异）
pages/index.github-guest.html / index.metacognition.html / index.tokenless.html / index.installer.html
pages/account.html                 27 KB  个人中心
pages/join.guide.{local,remote,installer}.html
partials/admin.panel.html / admin.script.js / github.admin.*
styles/dashboard.css               100 KB 设计系统
styles/tile-motion.css / tile-motion.entrance.js
meta/join.prompt.{local,remote}.txt       加入提示词（含 {BASE} 占位）
meta/worker-command.txt / cli-install.txt
assets/workbench/**                        KaTeX + markdown-it + 字体

code/shell.head.html（8 行） / code/app.css（102 KB） / code/shell.body.html（335 行标记）
code/app.js（196 KB） / code/entrance.js
```

派生到仓库中的位置：`src/styles/dashboard.css`、`src/styles/tile-motion.css`（逐字节复制）、`src/components/icons.tsx`（图标 SVG）、`src/features/join/clients.generated.ts`（51 个客户端适配器）、`src/features/join/prompts.generated.ts`（加入提示词）、`src/features/account/account.css`（个人中心样式，`:root`→`:host`）。

> 重建方式：在 Engine 仓库目录下执行 `python -c "import sys; sys.path.insert(0,'.'); from proofmesh import dashboard; open('page.html','w',encoding='utf-8').write(dashboard.render())"` 可得到装配后的控制台页面；`dashboard.css`、`tile_motion.STYLE`、`admin_view.PANEL/SCRIPT`、`github_view.ACCOUNT`、`dashboard.join_prompt()` 均为可直接读取的模块常量/函数。

### 2.3 剥离中发现的「非静态」事实

| 事实 | Engine 来源 | 原注入方式 |
| --- | --- | --- |
| GitHub 登录模式、用户名、绑定状态 | `server.py` 会话 cookie + `github_auth` | `render(github=…, github_username=…, github_bound=…)` 字符串替换 |
| 安装源与安装命令 | 启动参数 `--installer-origin` | `__INSTALLER_COMMANDS__` / `installer_prompt()` |
| 验证模式（local/remote）、Worker 前置条件 | `load_verifier_config()` | `__VERIFIER_DISABLED__` / `__VERIFIER_LABEL__` |
| 无令牌工作台 | 启动参数 | `__TOKENLESS_WORKBENCH__` → `const __TOKENLESS_WORKBENCH__` |
| 元认知层提示词 | 启动参数 | `__PROOFMESH_METACOGNITION__` |
| 模型目录（datalist） | `model_tiers.tier_catalog_payload()` | `__PROOFMESH_MODEL_OPTIONS__` |
| CLIENT 适配器表（51 个客户端） | `client_setup.invite_clients()` | `__PROOFMESH_CLIENTS__` → `const PM_CLIENTS` |
| 加入提示词（含 CLI 版本） | `dashboard.join_prompt()` | `__PROOFMESH_JOIN_PROMPT__` |
| Host 版本 / 是否允许管理登录 | `server.py` / 凭据文件 | `CLI_INSTALL`、`admin_view.SIGNIN_NO_CREDENTIAL_NOTE` |
| 同源部署前缀 | 反向代理路径 | `hostBase = origin + pathname.replace(...)` |

这些就是 §6 需要「假设一个独立 API」的地方。

---

## 3. React 重构架构

### 3.1 技术栈与原则

- **React 19 + TypeScript + Vite 6**，`react-router-dom` 7 负责页面级路由。
- **样式零漂移**：直接 import Engine 的 `dashboard.css` + `tile-motion.css`；不引入 CSS-in-JS，不改写选择器。DOM 的 `id`/`class`（`#live-tasks`、`#nodes`、`#queue`、`#admin-controls`、`.tile`、`.metric-face`、`.pager`…）与 Engine 保持一致，因此 100% 复用原设计系统。
  - 唯一例外是 `src/styles/app.css` 中的一处**布局覆盖**（Engine 文件本身仍逐字节一致）：把 `main` 的 `--gutter` 放大到 `clamp(24px, 3.2vw, 64px)`（≥1920px 时 `clamp(64px, 5vw, 140px)`），让页面两侧留白更舒展；因为全宽条用 `margin-inline: calc(var(--gutter) * -1)` 抵消同一变量，通栏条带不受影响。个人中心在 shadow root 内以同样数值覆盖 `nav/main` 的 `padding-inline`。
- **一个 API 层**：`src/api/endpoints.ts` 是唯一出现 URL 的文件；组件不拼接路径（探索面板的查询串也在 `paths.*` 里）。
- **视图只关心自己的数据**：每个视图用 `useQuery` 声明「我要什么」，15s 轮询、可见性暂停、请求中止、竞态丢弃（旧响应不覆盖新响应）、保留旧数据（stale-while-revalidate）都由 hook 统一处理。
- **控制台外壳与视图分离**：`App.tsx` 只负责 masthead / 导航 / 站点公告 / 状态行 / 路由分发；四个视图各自完整。
- **个人中心用 Shadow DOM 隔离**：Engine 的个人中心是独立文档，带一整套 `:root` 变量；直接引入会污染控制台主题。React 路由把该页渲染进 shadow root，CSS 只改了 3 处选择器（`:root`→`:host`），其余逐字节复用。

### 3.2 目录与职责

```
src/
  App.tsx                    路由 + 外壳
  api/config.ts              base URL、token 键、15s 超时、轮询参数
  api/client.ts              ApiClient（Bearer/ETag/304/错误映射/超时）
  api/endpoints.ts           paths / reads / commands —— 39 条端点
  api/types.ts               HostHealth、BootstrapResponse、SiteNotices、TaskListItem…
  core/session.tsx           凭据 + bootstrap 特性开关 + 身份角色 + 模型目录
  core/hooks.ts              useQuery / useTick / useNow
  core/router.ts             hash 路由（#live/<section>、#workbench/<task>、#invite?code=…）
  core/ui.tsx                Metro confirm/prompt/alert、toast（#copy-banner）、状态行（#message）
  core/markdown.ts           markdown-it + KaTeX（$…$、$$…$$、\(…\)、\[…\]）
  core/lean.ts               Lean 断行与词法高亮（transfer 自 Engine）
  core/theme.ts              主题 cookie、磁贴动效偏好、Start 入场动画
  core/format.ts             数字/时钟/时长/时间戳/UTF-8 字节数
  components/                Tile、DataTable+Pager、LeanBlock、MarkdownEditor、icons、Solvability…
  features/live              LiveView / TaskProgress / Observatory / TierGuide
  features/workbench         WorkbenchView / Nodes / NodeCard / GuidanceDialog / Panels
  features/admin             AdminView / Settings / Goldbach / GithubTeam
  features/join              JoinView / commands / clients.generated / prompts.generated
  features/account           AccountPage（Shadow DOM）+ account.css
  styles/dashboard.css       Engine 设计系统（原样）
  styles/tile-motion.css     磁贴动效（原样）
```

### 3.3 路由（与 Engine 完全兼容）

| 路由 | 视图 | 说明 |
| --- | --- | --- |
| `/` + `#live` | 集群概览 | 默认视图；`#live/<id>` 定位到小节 |
| `#live/tiers` | 模型分级指南 | 隐藏看板，显示静态对照表 + 目录示例 |
| `#workbench/<task_id>` | 任务工作台 | task id 经 `encodeURIComponent` |
| `#invite?code=…&scope=…` | 成员接入 | 邀请码在 fragment 里，与 Engine 生成的邀请链接一致 |
| `#admin`、path `/admin` | 管理员控制台 | 无 hash 时按路径兜底 |
| `/join`、`/join/form` | 重定向 | 保留 `#invite?code=…`，等价 Engine 的 `location.replace("join/form"+hash)` |
| `/account` | 个人中心 | Shadow DOM 全页 |

### 3.4 数据流

```
视图 ──useQuery(key, fetcher, interval=15s)──▶ reads.*(api) ──▶ ApiClient
                                                     │
                        ETag/304 · 401/403 清缓存 · 503 reload_status
                                                     ▼
              Host REST（或 mock/server.mjs）──▶ 视图渲染（同一 DOM 契约）
命令 ──commands.*(api, …)──▶ checkVerificationResult → toast → refresh 相关查询
```

Engine 的 `update()` 是「一个 15s 轮询重渲染全部」，React 侧改成「每个视图各自 15s 轮询」，语义等价但互不拖累；凭据变化时 `App` 用 `authEpoch` 重新挂载视图，等价 Engine 的「换空模板再 update()」。

---

## 4. 功能映射（Engine → React）

### 4.1 集群概览 `#live`

| 功能 | Engine | React |
| --- | --- | --- |
| 主机时钟/模式/更新时刻 | `renderHostStatus`、`clockText`、`serverNow` | `LiveView`（`runtime.server_time - host_started_at` 同步 + 1s tick） |
| 5 个 KPI 磁贴 + 2 个副面（peek） | `renderLive`、`renderTilePeeks` | `LiveView` + `components/Tile.tsx` |
| 环形占比图 | `drawTilePie`（conic-gradient） | `pieBackground()` |
| 动态磁贴开关 | `#tile-motion` + localStorage | `useTileMotion()` |
| Start 入场动画 | `playStartEntrance` | `core/theme.playStartEntrance` |
| 任务进度卡片、搜索、筛选、分页 12/24/48 | `renderTaskCards`、`paginateItems` | `TaskProgress.tsx` + `usePager` |
| 可解性与失败摘要 | `renderSolvability` | `components/Solvability.tsx` |
| 最近成果/验证记录 feed | `feed()` | `Observatory.tsx` |
| 在线成员、贡献榜、验证节点、模块、模型/客户端效率榜 | `drawTable` × 8 | `Observatory.tsx`（`DataTable`，15/30/50 分页） |
| Agent 共享经验板（Markdown + 展开全部） | `renderNotes('live-notes')` | `NotesBoard` |
| 模型分级指南 | `#tier-guide` + `renderLive` 的 catalog 段 | `TierGuide.tsx` |
| 集群告警（需重规划跳转） | `renderClusterAlert` | `LiveView` 的 `#alerts` |

### 4.2 任务工作台 `#workbench`

| 功能 | Engine | React |
| --- | --- | --- |
| 任务选择/刷新 | `#tasks` + `update()` | `WorkbenchView`（选择即改 hash） |
| 任务摘要、跳转条 | `#state`、`#fraction`、`#progress`、`.jump-bar` | `WorkbenchView` |
| 可解性面板 | `renderSolvability` | `SolvabilityDetail` |
| 节点状态筛选磁贴 | `#counts` + `syncStateTileSelection` | `WorkbenchView` `#counts` + `state-tile` |
| 节点树（父子、状态、校验徽标、依赖、假设变更） | `renderNodes` | `Nodes.tsx` / `NodeCard.tsx` |
| 租约倒计时与「在证」标记 | `tick()` + `time[data-expiry]` | `useNow(1000)` + `activeLease()` |
| 指导意见编辑（Markdown+LaTeX 预览、4096 字节） | `editGuidance` + `guidanceDrafts` | `GuidanceDialog.tsx` |
| 分级调整、强制释放 | `plannerButton` + `metroPrompt` | `NodeCard.tsx`（`useDialog`） |
| 计数反例复核 | `review-count-counterexample` | `NodeCard` |
| 协同探索（工单/候选/裁决，MCP） | `renderResearch` | `ResearchPanel`（`Panels.tsx`） |
| 调度队列 + 档位适配提示 | `renderQueueRows`、`#queue-fit` | `QueuePanel` |
| 共享前置声明（Lean） | `createLeanBlock('shared_prelude')` | `PreludePanel`（`LeanBlock`） |
| 任务公告（列表 + 发布） | `renderBulletin`、`renderNotes('task-notes')` | `TaskNotesPanel` |
| 待审重拆提案（含父子命题 + 采纳/拒绝） | `render()` proposals 段 | `ProposalsPanel` |
| 最近验证、失败记录 | `renderRunsRows`、`#cache` | `RunsPanel`、`FailuresPanel` |
| 合并证明（Lean 高亮、复制、下载 .lean） | `updateLeanPre`、`#download` | `MergedProofPanel` |
| 本任务贡献/鸣谢/全黑板榜 | `renderMembers`、`#credits`、`#formula` | `CreditsPanel` |
| 验证节点池 | `renderPool` | `PoolPanel` |

### 4.3 管理员 `#admin`

公告与调度（受众/可见性/级别/动作/时间窗/正文 + 历史 + 租约）、6 个 KPI、集群告警、远程验证节点（作业统计、构建、排队指标、能力容量、Worker 健康/冷静期/整题证书权限）、Goldbach 网关、在线配置（逐项编辑器：数字/文本/布尔/枚举/JSON，`expected` 冲突检测、恢复启动值）、无 Planner 自动攻关（Goldbach 重点题）、部署配置与生效值、重载配置、GitHub 成员迁移（申请核准/拒绝、角色保存、移除、旧凭据迁移状态、审计）——全部对应 `AdminView.tsx` / `Settings.tsx` / `Goldbach.tsx` / `GithubTeam.tsx`。

### 4.4 成员接入 `#invite` 与个人中心 `/account`

接入页：加入提示词（local/remote 两种，含 CLI 版本与 Worker 命令）、邀请码领取（角色矩阵、一次性令牌、shell/PowerShell 导出、纯 Verifier 范围提示）、管理员发码（次数/有效期/备注、一次性展示、已发码与令牌表、可信算力开关）、客户端开工配置（Host 基址/角色/客户端/成员/模型/任务/Worker 凭据/仅本人）、命令面板（POSIX、cmd.exe、客户端配置片段、Agent 提示词、管理员发令牌命令）、并行 Agent 管理（数量、实例表、停用、挂载槽位）。

个人中心：GitHub 身份卡、我解决的/正在解决（节点直达工作台）、在线节点（弹窗、撤销访问）、绑定旧令牌、邀请加入、进入工作台、已授权客户端撤销、登出、主题切换。

---

## 5. 后端 API 契约（前端完整复述）

### 5.1 通用约定

- **基址**：同源（`''`）；可用 `window.__PROOFMESH_CONFIG__.api_base` 或 `VITE_API_BASE` 指定绝对地址。部署前缀由 `base_path`/`VITE_BASE_URL` 处理。
- **鉴权**：`Authorization: Bearer <token>`；GitHub 模式用会话 cookie（`/auth/github/*`）。令牌 7 天过期，按 Host 基址分键存 `localStorage['proofmesh_token_<encoded base>']`。
- **读**：`GET` 支持弱 ETag；带 `If-None-Match` 收到 `304` 时复用缓存体。`GET` 有 **15s 超时**（轮询不能挂住界面）。
- **写**：`POST`，JSON；**不设超时**（审批重拆、验证草稿可能跑几分钟），失败由 UI 解锁按钮。
- **成功**：`2xx` + JSON；部分写操作返回 `{ok:true,…}` 或验证形状 `{ok:boolean, errors?:string[]}`（`ok:false` 视为失败并展示 `errors`）。
- **失败**：非 2xx 返回 `{"error": string}`，可选 `reload_status`。前端映射：`401` 未登录/令牌失效 → “请输入有效的访问令牌以连接 Host”；`403` 越权 → “访问被拒绝…”；`404` 未找到；`429` 登录过频；`503` + `reload_status:"pending"` → “正在重载部署配置，等待当前请求结束。”。
- **轮询**：视图数据 15s；页面隐藏时暂停，重新可见时立即刷新；主机时钟 1s。
- **MCP**：`POST /mcp`，JSON-RPC 2.0，`method:"tools/call"`。

### 5.2 新增/假设的端点（本次重构的契约增量）

#### ① `GET /api/web/bootstrap` —— 部署事实（原服务端渲染注入）

响应（全部字段必有，即使为 `null`/`false`）：

```json
{
  "github_enabled": false,            // 是否启用 GitHub 登录模式
  "github_username": null,            // 已登录的 GitHub login
  "github_bound": false,              // 该 GitHub 账号是否已绑定成员
  "installer_origin": null,           // 安装向导源（如 https://host.example）
  "remote_verifier": true,            // 远程验证模式（决定是否可选 Verifier）
  "tokenless_workbench": false,       // 允许无令牌打开工作台
  "metacognition": true,              // 元认知层提示词开关
  "admin_credential_configured": true,// 是否配置了管理凭据（“登录表单无效”提示）
  "version": "3.0.0-mock",            // Host 版本（CLI 安装命令用）
  "model_catalog": {                  // 可选：预置模型目录（等价 /api/models/tiers）
    "tiers": { "S": { "models": ["gpt-6.2-astra"] } },
    "sources": ["FrontierMath v2"], "labels": { "S": "前沿" }
  },
  "client_adapters": null             // 可选：覆盖内置的 51 个客户端适配器
}
```

消费方：`core/session.tsx`（启动一次；失败回退到 `/auth/github/session` 探测）。等价 Engine 的 `render()` 占位符（`__GITHUB_*__`、`__INSTALLER_*__`、`__VERIFIER_*__`、`__TOKENLESS_WORKBENCH__`、`__PROOFMESH_METACOGNITION__`、`__PROOFMESH_CLIENTS__`、`__PROOFMESH_MODEL_OPTIONS__`、`CLI_INSTALL` 版本号）。

#### ② `GET /api/health` —— 身份与能力（原有，字段被前端完整使用）

```json
{"ok":true,"backend":"mock","version":"3.0.0-mock","tools_fingerprint":"0f1e…",
 "l1_sandbox":"none","unsafe_host_l1":false,"verifier_mode":"local",
 "role":"admin","roles":["admin","planner"],"member_id":"ada",
 "planner_can_approve_replan":true,"allow_planner_adopt":true,
 "planner_configures_exploration":true}
```

> BRK-5：Engine 把 `allow_agent_approve_replan` 改名为 `planner_can_approve_replan`（不留别名）。前端优先读新字段，仍兼容旧字段一个版本（见 §8 第 7 条）；`mock/server.mjs` 默认返回新字段，`MOCK_LEGACY_HEALTH=1` 可复现旧 Host 响应。

用途：身份徽标（`roles.join('+') · member_id · backend`）、角色门禁（verifier 角色没有任务列表）、提案审批权限、探索开关权限、Host 版本（更新横幅）。

#### ③ `GET /api/me/agents?activity=1` / `POST /api/me/agents/revoke` —— 个人中心的节点视图

```json
{"online_count":2,"solved_hour":2,
 "agents":[{"agent_id":"bob:window-1","status":"working","enabled":true,
            "node_id":"child-3","last_seen_at":1765300000,"solved_hour":2,
            "access_id":"acc_1"}]}
```

`POST /api/me/agents/revoke` `{"agent_id","access_id"}` → `{ok:true}`。用途：`/account` 的“我的在线节点”磁贴与撤销访问。

#### ④ `POST /auth/github/account` —— 个人中心的统一数据入口

请求体（四选一）：

| body | 语义 |
| --- | --- |
| `{}` | 读取当前 GitHub 会话的账号摘要 |
| `{"token":"pm_…"}` | 用旧具名成员令牌申请绑定 |
| `{"code":"inv_…","member_id":"bob","roles":["prover"]}` | 用团队邀请码加入 |
| `{"revoke_device":"dev_1"}` | 撤销设备授权 |

响应：

```json
{"login":"proofsmith","github_id":4410,"member_id":"bob","pending":null,
 "roles":["prover"],
 "work":{"solved":{"total":9,"nodes":[{"task_id":"L-task-001","node_id":"child-7"}]},
         "active":{"total":2,"nodes":[{"task_id":"L-task-001","node_id":"child-3"}]}},
 "devices":[{"id":"dev_1","name":"bob:window-1","role":"prover"}]}
```

`401` 表示未登录 GitHub（页面展示“使用GitHub登录”）。`pending` 非空表示绑定待管理员核准。

> 补充：`GET /auth/github/session` → `{"login":string|null,"bound":boolean}`（原有）；`POST /auth/github/logout`；`GET /auth/github/start`（浏览器跳转）。（**③④ 在原 Engine 中已存在**，只是由服务端页面脚本调用；本次改为 SPA 首次调用，故在报告中显式登记。）

### 5.3 读接口清单

当前 Rust Host 的 `/api/web/bootstrap` 返回 `capabilities` 和 `project_api`。未启用 `projects` 时隐藏项目入口，显式注入的兼容配置仍优先。未启用 `verifiers` 时，验证池的空快照不能用于判断独立 Worker 在线数。工作台保留贡献明细，隐藏旧验证历史和草稿提交入口。探索工单与提案审批仅在旧版兼容站点提供。

| # | 方法 & 路径 | 关键响应字段 | 前端用途 |
| --- | --- | --- | --- |
| 1 | `GET /api/web/bootstrap` | 见 5.2① | 启动特性开关 |
| 2 | `GET /api/health` | 见 5.2② | 身份/能力/版本 |
| 3 | `GET /api/site-notices` | `notices[]{body,level}` | 顶部站点公告 |
| 4 | `GET /api/cluster/live[?public=1]` | `online{total_nodes,role_counts,planners,provers{count,active_leased_nodes,members[member,model_id,model_tier,leased_nodes]},verifiers{mode,busy_slots,total_slots,jobs,online_workers,capacity,queue_metrics,build_details}}`、`outcomes{tasks_merged,tasks_total,open_nodes,verified_leaves,accepted_decompositions,verified_lines,assisted_handoffs,useful_replan_triggers,tasks_active,leased_nodes,needs_replan_nodes,pending_replan_proposals}`、`runtime{version,server_time,host_started_at,backend,verify_runs_total,verify_runs_passed,verify_pass_rate_pct,total_compile_seconds}`、`tokens{self_reported_input,self_reported_output,self_reported_exploration,self_reported_total}`、`leaderboards{members,verifiers,models,harnesses,scoring_formula}`、`recent_activity{recent_notes_count,recent_notes,recent_completions,recent_verifications}`、`tasks_summary[]{task_id,module_name,status,verified_leaves,total_leaves,open_nodes,needs_replan_nodes,owner_planner,solvability,solvability_tags}`、`alerts[]{code,message,severity}`、`model_tiers_summary{labels,examples,sources}` | 集群概览全页 |
| 5 | `GET /api/leaderboard` | `tasks_total,tasks_merged,members[],totals,scoring_formula` | 工作台贡献榜 |
| 6 | `GET /api/models/tiers[?model_id=]` | `tiers{档位:{models[]}},sources,labels,descriptions,classification{model_id,tier}` | 分级指南 + 模型 datalist |
| 7 | `GET /api/tasks` | `[]{task_id,module_name,owner_planner,status,solvability,solvability_tags}` | 任务选择器 |
| 8 | `GET /api/tasks/<task>` | `task_id,module_name,status,backend,owner_planner,priority,dispatch_enabled,catalogue_paused,tags[],counts,paused_count,solvability,solvability_tags,shared_prelude,pending_proposals[],recent_notes[],exploration{enabled,max_active,drafts_used,draft_limit,pending_decisions},nodes[]{node_id,parent_node_id,status,statement,version,difficulty,min_tier,dispatch_paused,pause_reason,pause_category,glue_check,leaf_check,claimed_by,contributor,lease_expires_at,model_id,model_family,harness,depends_on[],hypothesis_changes[],count_counterexamples[],negative_cache[],planner_guidance}` | 工作台主体 |
| 9 | `GET /api/tasks/<task>/merged` | `{status,merged_source,merge_error}`（planner/admin 才能取；否则 403） | 合并证明 |
| 10 | `GET /api/tasks/<task>/credits` | `{contributors[],attribution_markdown}`，兼容旧版 `members[]` | 按贡献者、模型、Harness 展示已验叶子和拆解次数 |
| 11 | `GET /api/tasks/<task>/verifications` | `[]{node_id,tier,backend,ok,duration_ms,peak_rss_mb}` | 最近验证 |
| 12 | `GET /api/tasks/<task>/notes` | 同 `recent_notes` | 备用读取 |
| 13 | `GET /api/tasks/<task>/explorations?work_id&since_id&limit&decisions_only&after_work_id` | `{orders[]{work_id,status,node_id,version,direction,delegated_by,planner_agent,operator,agent,minutes,tokens_used},events[]{event_id,work_id,kind,operator,agent,content,source_event,source_*,},decisions[],untrusted_data_delimiter}` | 协同探索面板 |
| 14 | `GET /api/dispatch/queue?model_id&ready_only` | `{caller_tier,blocked_by_min_tier,paused_count,blocked_by_skeleton_scope,blocked_by_hard_skeleton,queue[]{task_id,owner_planner,node_id,priority,deps_assemblable,deps_ready,active_leased_in_task,solvability,solvability_tags,difficulty,min_tier}}` | 调度队列 |
| 15 | `GET /api/verifiers` | `{verifier_mode,jobs{STATUS:count},workers[]{worker_id,status,backend,active_jobs,max_concurrency,jobs_completed,jobs_failed,total_compile_ms,trusted,capabilities{only_own}}}` | 验证节点池 |
| 16 | `GET /api/me/agents` | `{desired_count,max_instances,active_leases,lease_limit,agents[]{slot,agent_id,status,node_id,enabled}}` | 并行 Agent |
| 17 | `GET /api/admin/overview` | `{config, live, gateway, broadcasts, github}`（见 5.5） | 管理员控制台 |
| 18 | `GET /api/admin/invites` | `[]{invite_id,role,roles,remaining,expires_at,note,issuer}` | 邀请码管理 |
| 19 | `GET /api/admin/tokens` | `[]{token_id,member_id,roles,active,source,created_at}` | 令牌管理 |
| 20 | `GET /auth/github/session` | `{login,bound}` | 启动探测 |
| 21 | `GET /auth/github/account` | 见 5.2④（`POST {}` 的等价） | 个人中心 |

### 5.4 写接口清单

| # | 方法 & 路径 | 请求体 | 响应/用途 |
| --- | --- | --- | --- |
| 23 | `POST /api/invites/redeem` | `{code,member_id,roles[]}` | `{token,member_id,role,roles[],issuer,admission}`；领取一次性令牌 |
| 24 | `POST /api/me/agents` | `{count} \| {stop:[slot,…]} \| {count:0}` | agents 报告；调整/停用并行 Agent |
| 25 | `POST /api/me/agents/revoke` | `{agent_id,access_id}` | 撤销节点访问 |
| 26 | `POST /api/admin/invites` | `{role,roles[],max_uses,expires_hours,note}` | `{code,url}`；一次性展示邀码与链接 |
| 27 | `POST /api/admin/invites/<id>/revoke` | `{}` | 吊销邀请码 |
| 28 | `POST /api/admin/tokens/<id>/revoke` | `{}` | 吊销令牌 |
| 29 | `POST /api/admin/tokens/<id>/trust` | `{trusted:boolean}` | 可信算力开关 |
| 30 | `POST /api/admin/notices` | `{audience,public,level,action,task_id,starts_at,expires_at,deadline,body,request_key}` | 发布全站公告/调度（时间均为 Unix 秒） |
| 31 | `POST /api/admin/notices/revoke` | `{notice_id}` | 撤销公告 |
| 32 | `POST /api/admin/reload` | `{}` | 重载部署配置（期间其他请求返回 503 + `reload_status:"pending"`） |
| 33 | `POST /api/admin/settings` | `{key,expected,value}` | `{value}`；`value:null` 恢复启动值；`409` 表示基线过期 |
| 34 | `POST /api/admin/verifiers/cooldown` | `{worker_id,duration_seconds\|null,reason}` | 设置/解除冷静期 |
| 35a | `POST /api/admin/github/promote-verifier` | `{github_id,member_id,expected_roles}` → `{promoted_devices}` | 单独提升草稿验证权限，保留设备凭据与 Prover 会话。冲突时刷新成员状态，不回退到角色重置接口。 |
| 35 | `POST /api/admin/github` | `{action:'approve'\|'reject'\|'roles'\|'remove'\|'start_migration',github_id?,request_id?,roles?}` | GitHub 迁移操作 |
| 36 | `POST /api/admin/explorations/<work>/candidates/<cand>/adopt` | `{}` | 采纳探索候选并检查胶水 |
| 37 | `POST /api/tasks/<task>/notes` | `{kind,node_id\|null,content}`（2048 UTF-8 字节） | 发布任务公告 |
| 38 | `POST /api/tasks/<task>/nodes/<node>/guidance` | `{guidance}`（4096 UTF-8 字节） | 返回 `{ok,planner_guidance}` |
| 39 | `POST /api/tasks/<task>/nodes/<node>/release` | `{}` | 强制释放租约 |
| 40 | `POST /api/tasks/<task>/nodes/<node>/routing` | `{difficulty,min_tier}` | 调整节点分级 |
| 41 | `POST /api/tasks/<task>/nodes/<node>/replan` | 重拆参数 | 已声明，界面未使用（重拆走提案审批） |
| 42 | `POST /api/tasks/<task>/nodes/<node>/review-count-counterexample` | `{failure_id,decision:'confirm'\|'dismiss',review_note}` | 计数反例复核 |
| 43 | `POST /api/tasks/<task>/proposals/<id>/review` | `{decision:'approve'\|'reject',small_case,counterexample,review_note}` | 采纳/拒绝重拆提案 |
| 44 | `POST /api/tasks/<task>/policy` | `{priority?,tags?,expected_tags?,dispatch_enabled?,owner_planner?,co_planners?,catalogue_paused?}` | 仅在健康接口明确允许配置探索时提交探索字段 |
| 45 | `POST /mcp` | JSON-RPC：`initialize`/`tools/list`/`tools/call`；前端用 `verify_draft`、`review_exploration_candidate`、`apply_exploration_candidate`、`resolve_exploration` | 探索候选审批与草稿校验 |
| 46 | `POST /auth/github/account` | 见 5.2④ | 个人中心全部写操作 |
| 47 | `POST /auth/github/logout` | `{}` | 登出 |

### 5.5 `GET /api/admin/overview` 结构（管理员控制台全部数据）

```jsonc
{
  "config": {
    "metacognition": true,
    "reload_status": "applied|pending|rejected",
    "persistent": true,                       // 是否写入 --admin-settings-file
    "advanced_worker_authorization": true,    // 是否显示“整题证书权限”列
    "controls": [{                            // 在线配置编辑器
      "key":"max_concurrency","label":"验证并发上限","help":"…",
      "value":4,"startup":2,"overridden":true,
      "min":1,"max":32,"integer":true,
      "choices":{"mock":"mock 模拟"},"disabled_choices":[],
      "text":false,"boolean":false,"json":false
    }],
    "deployment": [["数据库","sqlite:///…","命令行 --db"]],
    "goldbach_focus": {
      "registered":true,"candidates":["GB-001"],"editable":true,"overridden":false,
      "error":null,
      "value":{"enabled":true,"focus_limit":3,"mode":"auto|manual","task_ids":["GB-001"]}
    }
  },
  "live": { /* 与 /api/cluster/live 同构，另含 local_concurrency、workers[] */ },
  "gateway": {"at": 1765300000,
    "jobs":[{"task":"GB-001","account":"ada","state":"accepted","version":3,
             "submission_id":"sub_8891","published_sha":"a1b2…","diagnostic":null}]},
  "broadcasts": {
    "schedule":{"mode":"normal","generation":4,"task_id":null},
    "notices":[{"id":1,"publisher":"ada","body":"…","action":"inform",
                "delivered":12,"acknowledged":7,"revoked_at":null,
                "expires_at":1765…,"starts_at":1765…}],
    "leases":[{"queue":"human","holder":"ada / worker-01","expires_at":1765…}]
  },
  "github": {
    "deadline": null,
    "requests":[{"login":"octocat","github_id":583231,"member_id":"bob",
                 "roles":"[\"prover\"]","request_id":7}],
    "members":[{"login":"proofsmith","github_id":4410,"member_id":"ada",
                "roles":"[\"admin\"]"}],
    "legacy":[{"source":"tokens.json","member_id":"bob","token_hint":"pm_…a1b2",
               "last_used_at":1765…,"revoked_at":null}],
    "audit":[{"at":1765…,"actor":"ada","action":"approve",
              "github_id":583231,"member_id":"bob"}]
  }
}
```

### 5.6 以 MCP 承载的命令（`POST /mcp`）

Engine 的 MCP 工具契约见 `docs/INTERFACE_CONTRACT.md`（Engine 侧）。前端只用其中 4 个：

| 工具 | 参数 | 用途 |
| --- | --- | --- |
| `verify_draft` | `{node_id, proof_body, helpers?, imports?, …}` | 草稿校验（探索候选复核） |
| `review_exploration_candidate` | `{work_id,candidate_id,action:'return'\|'reject',review_note,agent_id}` | 退回/驳回候选 |
| `apply_exploration_candidate` | `{work_id,candidate_id,agent_id}` | 有权 Planner 采纳候选 |
| `resolve_exploration` | `{decision_id,resolution}` | 记录裁决 |

响应按 JSON-RPC：`{result:{content:[{type:'text',text}],isError?}}`；`text` 是 JSON 串，`isError` 时优先把 `text` 当错误消息。

---

## 6. 前后端耦合点 → 「假设的独立后端 API」

下表是这次剥离最关键的产出：Engine 用「服务端渲染/进程内状态」实现的能力，在 React 里全部变成显式 API。

| # | 耦合点（Engine 实现） | 假定的独立 API | React 实现位置 | 行为 |
| --- | --- | --- | --- | --- |
| 1 | `render(github=…)` 等 9 个布尔/字符串特性注入 | `GET /api/web/bootstrap` | `core/session.tsx` `resolveBootstrap()` | 启动一次；失败回退 `/auth/github/session` 探测；`window.__PROOFMESH_CONFIG__.bootstrap` 可完全跳过网络 |
| 2 | `__PROOFMESH_CLIENTS__`（51 个客户端适配器） | 内置于产物 `clients.generated.ts`；可被 `bootstrap.client_adapters` 覆盖 | `features/join/clients.ts` | 命令/片段由适配器 `argv`/`snippet` 生成 |
| 3 | `__PROOFMESH_JOIN_PROMPT__`（含 `{BASE}` 与 CLI 版本） | 内置于产物 `prompts.generated.ts`（从 Engine 文本生成） | `features/join/JoinView.tsx` | `{BASE}` 运行时替换；remote/local 两版 |
| 4 | 安装命令（`curl …/install.sh`、`irm …/install.ps1`） | `bootstrap.installer_origin` | `JoinView` | 生成向导命令和“一步接入”命令 |
| 5 | CLI 版本（`CLI_INSTALL`） | `bootstrap.version`（回退 `/api/health.version`） | `JoinView` | `pip install …@v<version>` |
| 6 | 模型 datalist（`__PROOFMESH_MODEL_OPTIONS__`） | `GET /api/models/tiers`（或 `bootstrap.model_catalog`） | `core/session.tsx` | 登录后刷新，供 datalist/队列预览 |
| 7 | 验证模式与 Worker 前置条件 | `bootstrap.remote_verifier` / `/api/health.verifier_mode` | `JoinView` | 决定 Verifier 角色是否可勾选 |
| 8 | 无令牌工作台 | `bootstrap.tokenless_workbench` | `core/session.tsx` `canOpenWorkbench` | 决定是否显示 401 提示 |
| 9 | 元认知层提示词开关 | `bootstrap.metacognition` | `JoinView` 提示词 | 保留开关位（提示词为精简版，见 §8） |
| 10 | GitHub 登录/绑定状态 | `GET /auth/github/session` + `POST /auth/github/account` | `core/session.tsx` / `AccountPage` | 头部显示登录态；个人中心全流程 |
| 11 | 服务端时钟（`server_time`/`host_started_at`） | `/api/cluster/live.runtime` | `LiveView` | 主机在线时长、`#as-of`；工作台租约暂用本机时钟（§8） |
| 12 | 所有列表/表格（服务端拼 DOM） | 结构化 JSON（§5.3） | `features/**` | 客户端分页 12/24/48 与 15/30/50 |
| 13 | 配置重载阻塞 | `503 {error, reload_status:"pending"}` | `AdminView` / `WorkbenchView` | 展示“等待当前请求结束” |
| 14 | 设置并发冲突 | `POST /api/admin/settings` 的 `expected` → `409` | `Settings.tsx` | 清脏标记，重新读取基线 |
| 15 | 反例/提案审批长任务 | 无超时 POST | `NodeCard` / `ProposalsPanel` | 按钮禁用直到响应 |
| 16 | 客户端资源（KaTeX/markdown-it） | 无（npm 打包） | `main.tsx` import `katex/dist/katex.min.css` | 字体随构建指纹化 |

> 设计取舍：凡是「服务端算出来的展示文案」——例如 `source-task-progress`、`#queue-fit`、Worker 模式说明、计分公式——React 侧一律由**结构化字段在客户端拼装**，不再由后端返回成品字符串；报告 §5 已列出为完成拼装所需的全部字段。

---

## 7. 验证

### 7.1 静态校验与构建

```
npx tsc --noEmit                 → 0 errors
npx vite build                   → ✓ built in 2.9s（CSS 109.8 kB / JS 842.5 kB，KaTeX 字体全部指纹化）
```

### 7.2 自动化测试

```
npx vitest run
  ✓ tests/router.test.ts    (7)    #live/#workbench/#invite 解析、任务 ID 编解码、/admin 兜底
  ✓ tests/client.test.ts    (8)   Bearer/ETag-304/503 reload/401 清缓存/POST 无超时/超时文案
  ✓ tests/format.test.ts    (9)   千分位、百分比、uptime（含 d 前缀）、紧凑 Token 数、UTF-8 字节
  ✓ tests/markdown.test.ts (10)   XSS 转义、表格/Lean 围栏、四种数学定界、非法 TeX 回退
  ✓ tests/pager.test.tsx    (5)   分页切片、末页钳制、换页大小保持首行、TableWrap+Pager 兄弟结构
  ✓ tests/task-progress.test.tsx (4) 任务进度 3/6 分页与任务协作统计折叠
  ✓ tests/observatory.test.tsx (3) 最近成果 3→10 展开/收起与 Metro Hub 折叠栏
  ✓ tests/admin-workers.test.tsx (17) Worker 自检摘要、异常字段、两种权限模式的列数与列位置、冷静期按钮
  63 passed

node --test tests/mock-contract.test.mjs
  17 passed（bootstrap 字段、快照字段、ETag 304、401、任务详情/合并证明/队列/池、
           403 越权、guidance 写回、admin overview/settings/cooldown/invites/redeem/agents、MCP、账号）
```

### 7.3 端到端（真实浏览器 + 独立 mock 后端）

用 Chrome headless 渲染 `http://localhost:4173`（Vite dev + `/api` 代理到 `mock/server.mjs`），逐页截图核对：

| 页面 | 结果 |
| --- | --- |
| `#live` | masthead/导航/站点公告、主机时钟（05:25:56 持续走动）、6 张磁贴（环形图、peek 副面、进度条）、告警行、任务进度 42 项分页 1/4、观测表格 8 张、经验板 |
| `#workbench` | 任务选择、状态摘要 2/7、可解性、状态磁贴、节点树（租约倒计时、Lean 高亮、指导意见）、探索面板、队列 15/24 分页、共享前置声明、任务公告、公告表单、重拆提案（父子命题 + 采纳/拒绝） |
| `#admin` | 公告表单与调度、公告历史/租约、6 个 KPI、告警、远程验证池、网关、在线配置、Golden 自动攻关、部署配置、GitHub 迁移 |
| `#invite` | 加入提示词、领取表单（角色瓦片）、管理员发码、已发码/令牌表、客户端配置与命令面板 |
| `/account` | Shadow DOM 隔离的个人中心：资料卡、我解决的/正在解决、在线节点、绑定旧令牌、进入工作台、已授权客户端 |

截图存放在 `shots/`（`live-full.png`、`wb-full.png`、`admin-full.png`、`invite.png`、`account.png`）。

### 7.4 真实 dev Host 联调（http://106.55.18.79:8765）

用 Vite 代理把 `/api`、`/auth`、`/mcp` 指向真实 Host（`VITE_API_TARGET=http://106.55.18.79:8765 npm run dev`），在 `http://localhost:4173` 直接跑本仓库前端（浏览器视角仍是同源，绕开跨域限制）：

| 检查 | 结果 |
| --- | --- |
| `GET /api/cluster/live?public=1` | 200，12.6 KB 真实快照（2 个任务、4 名成员、4 个模型、5 个客户端、14 条验证记录） |
| `GET /api/models/tiers` | 200，S/A/B/C/U 目录与示例（`gpt-6.2-astra`…） |
| `GET /api/site-notices` | 200（空公告） |
| `GET /api/health`、`/api/tasks`、`/api/verifiers`、`/api/admin/overview`、`/api/me/agents` | 401（Host 要求成员令牌，符合契约 §5.1） |
| `GET /api/web/bootstrap` | 401（该 Host 未实现此端点）→ 前端**回退探测**：用公开快照推导 `remote_verifier=false`、`version=2.14.0`，用 `/api/models/tiers` 填充模型目录 |
| `GET /auth/github/session` | 404（GitHub 登录在本 Host 关闭）→ 正确显示“访问令牌”登录框，不显示 GitHub 按钮 |
| `#live` 渲染 | 真实数据：运行时长 08:14、自报 Token 176,800/46,300、任务 `even_sum_bound 3/3` 与 `minor_arc_demo 1/4`、成员贡献榜、模型/客户端效率榜、14 条验证记录 |
| `#live/tiers` 渲染 | 真实目录示例（S 档三条） |
| `#workbench` 未登录 | 显示“请输入有效的访问令牌以连接 Host”，任务选择器为空，无 JS 异常 |
| `#invite` | 加入提示词、领取表单、客户端配置与命令面板均正常；Verifier 角色按 Host 的 local 模式禁用 |
| 浏览器控制台 | 无 `Uncaught` / `TypeError` |

用该 Host 的 **host operator 令牌**（`role=planner`、`member_id=null`）继续验证受保护视图：

| 检查 | 结果 |
| --- | --- |
| `GET /api/health` | 200：`role=planner`、`roles=[planner]`、`member_id=null`、`backend=mock`、`version=2.14.0`、`verifier_mode=local` |
| `GET /api/tasks` / `/api/verifiers` / `/api/admin/overview` | 200 / 200 / 200 |
| `GET /api/me/agents` | 403（Host 级令牌没有具名成员，符合契约）→ 前端隐藏“我的并行 Agent”面板 |
| `#workbench` | 真实任务 `even_sum_bound · Conjectures.Demo.EvenSumBound`：5 个节点（`demo_root` / `sub_1` / `sub_2` / `sub_1.a` / `sub_1.b`）、状态计数 2 拆分 + 3 已验证、可解性 `not-solvable · imports_unavailable · signature_index_unavailable · dependencies_waiting`、队列 `[U] · 3 个节点要求更高档位`、任务公告、9 条验证记录、负缓存 `sub_1.a · LOCAL_STUCK`、真实合并证明源码（Lean 高亮） |
| `#admin` | 真实 20 项在线配置（HTTP 客户端连接上限 128、本机编译并发 2、L1/L2 超时、Planner 元认知监控…）、6 个 KPI（验证通过率 84.6% · 11/13）、调度 `normal · 代次 0`、部署配置与 Goldbach 自动攻关 |
| `#invite` | 管理员发码面板可见（已发邀请码 0 条、令牌列表 1 条 host 静态令牌）、Verifier 按 local 模式禁用、命令面板按所选客户端生成 |

> 令牌仅用于本次只读验证，未写入仓库任何文件；受 GitHub 登录约束的 `/account` 在该 Host 上按预期显示“使用 GitHub 登录”。

联调中发现并修复的两个真实问题：

1. React 外壳漏掉了 Engine 的 `<main>` 容器，导致 `main` 的页边距与全宽条负边距双双失效——已补上（同时让 §3.1 的 `--gutter` 覆盖生效）。
2. 真实 Host 没有 `/api/web/bootstrap`，且对未知 `/api/*` 返回 401；原回退逻辑只探测 `/auth/github/session`，会丢失“验证模式/版本/模型目录”——已改为从公开快照与 `/api/models/tiers` 推导。

---

## 8. 已知差异与未完成项（诚实清单）

1. **Agent 开工提示词是精简版**：Engine 的 `#agent-prompt` 约 10 KB，逐角色（Prover/Planner/Researcher/Verifier）嵌入了完整 MCP 工作流与元认知章节。React 版保留了同样的结构（背景、接入信息、工作流要点、注入红线、验证者范围），但把逐条工具说明压缩为要点，并指向 Host 的 `get_decomposition_guide`。**加入提示词**（`#join-prompt`）则是逐字节一致的（脚本从 Engine 生成）。
2. **工作台租约倒计时用本机时钟**：Engine 的 `tick()` 用同步过的服务端时钟；`/api/tasks/<id>` 未返回 `server_time`，React 侧用 `Date.now()`。影响：本机时钟偏差会让倒计时偏移同样秒数。修复方式：在任务详情里加 `server_time`（契约变更，需后端配合）。
3. **`POST /api/tasks/<t>/nodes/<n>/replan`** 路径已登记但界面未使用——Engine 的重拆入口是提案审批（`proposals/<id>/review`），保持现状。
4. **无浏览器 e2e 自动化**：仓库内是单元测试 + mock 契约测试 + 手工截图；Playwright 未引入（避免额外 100 MB 浏览器下载）。
5. **MCP 工具目录**：前端不提供 `tools/list` 浏览界面（Engine 也没有）；只在探索面板按名调用 4 个工具。
6. **受保护视图需要成员令牌**：真实 dev Host 对 /api/health、/api/tasks 等返回 401，联调只覆盖了公共只读视图（§7.4）。GitHub 设备授权流由后端页面完成（`/auth/github/start` 跳转），前端只负责入口与个人中心；`/auth/github/callback` 不经过 SPA。
7. **BRK-5 审批字段的兼容窗口**：Engine 把 `/api/health` 的 `allow_agent_approve_replan` 改名为 `planner_can_approve_replan` 且不留别名；控制台用 `health.planner_can_approve_replan ?? health.allow_agent_approve_replan ?? false` 读，兼容旧 Host 一个版本，下一个大版本删除旧字段分支。窗口内未用真实旧版 Host 联调，只由单测与 `MOCK_LEGACY_HEALTH=1` 的 mock 覆盖。

---

## 9. 复现与运行

```bash
# 从 Engine 重新生成快照（可选，需本机有 Python 3.11+ 与 Engine 仓库）
# （快照与生成脚本已移除；如需重建派生文件，见 §2.2 的单行导出命令。）

# 开发
npm install
npm run dev:mock          # 独立后端 :8799
npm run dev               # 前端 :4173
# 或一条命令：npm run dev:all

# 校验
npm run typecheck && npm test && npm run test:api && npm run build
```

---

## 10. 结论

- **剥离是彻底的**：控制台 SPA、个人中心、接入页、样式、图标、KaTeX 资源、提示词与客户端目录全部从 Engine 提取并有脚本可复现；Engine 不再需要渲染任何 HTML 才能支撑这套前端。
- **重构保留了功能与外观**：DOM/类名契约保真使 100 KB 的 Metro 设计系统逐字节复用；四大视图与个人中心的功能点（含长列表分页、搜索、Markdown+LaTeX 编辑预览、租约倒计时、提案审批、配置热改、邀请发放）都已用 React 重写。
- **前后端真正分离**：47 条端点的调用与字段全部收敛在 `src/api/endpoints.ts` 与本文 §5；`mock/server.mjs` 是这份契约的可执行版本，可独立启动并被契约测试覆盖。
- **耦合点已显式化**：§6 的 16 条耦合点都给出了「假设的独立 API」与对应前端实现，后续接真实 Engine 时只需让后端满足 §5 的字段语义。
