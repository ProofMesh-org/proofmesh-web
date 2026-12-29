# ProofMesh Web

ProofMesh 的独立浏览器前端：极简牛油果主题首页，完整覆盖集群监控、证明工作台、成员/Verifier 接入、个人中心与管理员控制台。
React 19 + TypeScript + Vite，纯静态产物；所有数据来自 ProofMesh Host 的 REST / MCP 接口，前端唯一 URL 出口为 [`src/api/endpoints.ts`](src/api/endpoints.ts)（请求与响应类型见 [`src/api/types.ts`](src/api/types.ts) 与 [`src/api/live.ts`](src/api/live.ts)，由 [`tests/contract.test.ts`](tests/contract.test.ts) 守卫）。架构分层与契约摘要见 [`REPORT.md`](REPORT.md)，Host 侧完整接口与状态语义以主仓 [`docs/INTERFACE_CONTRACT.md`](https://github.com/ProofMesh-org/ProofMesh/blob/dev/docs/INTERFACE_CONTRACT.md) 为准。

## 页面与路由

| 路径 | 内容 |
| --- | --- |
| `/` | 极简首页：项目说明、按系统切换的一键安装命令、QQ 社群、在线参与人数与静态用户反馈入口 |
| `/welcome` | 公开新手指南，含角色、接入步骤、常见问题与主仓文档链接，不请求 Host。顶栏帮助在新标签页打开，首次提示可关闭。 |
| `/monitor` | 集群监控（`?tab=overview\|tasks\|models\|leaderboard`）：集群总览、任务进度、模型分级与派发队列、排行榜与动态（公开态仅展示聚合脱敏数据） |
| `/notices`、`/notices/:noticeId` | 站点公告：顶栏「公告」进入列表（按发布时间倒序，级别、摘要、时间），点行进详情（级别、正文、发布时间与生效/截止时间）；顶部公告栏同样单行折叠并可点「查看」直达详情 |
| `/projects`、`/projects/:projectId` | v4 研究项目（详见 [`docs/RESEARCH_PROJECT_WORKBENCH.md`](docs/RESEARCH_PROJECT_WORKBENCH.md)，受 `capabilities.projects` 门禁，支持直达 `/projects/parity-lab-1218`）：匿名访客与未绑定 GitHub 账号可直接只读浏览公开项目、工单与交付记录（`visibility` 徽章）；已绑定规划成员可在弹窗内新建项目并选择 `private`（默认）/ `public`；写操作仅限项目内具名成员 |
| `/projects/:projectId/work/:workId`、`/projects/:projectId/deliveries/:deliveryId` | 公开工单详情（状态、规格、事件）与交付详情（报告原文、摘要、复核状态）；私有项目对非成员统一返回 404 |
| `/workbench`、`/workbench/:taskId` | 证明工作台：任务目录与创建、证明树（视觉缩进封顶 4 级，兼容深度 ≥ 8 树）、节点详检（按需读取节点详情与已验证证明片段、带乐观锁的数学指引、路由、派发、释租、重规划、反例复核）、合并证明、笔记与公告（Markdown/LaTeX 预览与未发布离开拦截）、提案与策略（含 `planner` 能力站点支持审批）、任务贡献、MCP 草稿验证（需 `verifiers` 能力，按节点保留草稿并支持 `claim_node` 一键认领） |
| `/join`、`/join/form` | 接入指南：v3 一键安装向导、通过 v3 安装器和 GitHub 设备授权接入独立草稿 Verifier 节点（正式通道可选 Watchtower 自动更新）、官方社群与静态帮助/反馈入口 |
| `/auth/github/account`、`/account`、`/account/tokens` | 个人中心（GitHub OAuth 落地 `#welcome` 与成员令牌双模式）：账号摘要、积分来源、个人访问令牌（`pmt_`）签发与吊销（`/account/tokens` 直达聚焦）、并行 Agent 控制与撤销 |
| `/admin` | 管理员控制台（`?tab=overview\|access\|config\|verifiers\|github\|goldbach\|attribution`，具名管理员和 Host 管理令牌可见）：运维与维护模式、成员令牌治理、公告与乐观锁配置、验证节点运维（受 `verifiers` 能力门禁）、GitHub 团队角色管理与服务端分页搜索、旧部署的 Goldbach 同步目录（需显式 `goldbach` 或 `goldbach-admin` 能力）、节点贡献归属查询与更正 |

旧链接自动兼容：`/live`、`/status`、`/#live…` → `/monitor`；`/tasks`、`/tasks/:taskId`、`/#workbench…` → `/workbench`；`/#invite…` → `/join#invite…`；`/#admin` → `/admin`；其余未知路径回到首页。除首页外各业务页均按 `React.lazy` 分包懒加载。

### GitHub 登录与成员绑定

GitHub OAuth 登录成功与 ProofMesh 成员身份可用是两层状态。`github_username` 有值但 `github_bound=false` 时，顶栏显示「用户名 · 待绑定身份」，研究项目页仍可直接只读浏览公开项目，并以「完成加入团队」按钮直达个人中心完成绑定，不再重复提示 GitHub 登录或阻断浏览。证明工作台等需要成员身份的操作显示「完成绑定后进入证明工作台」。绑定成功后刷新会话即可继续协作，无需清缓存或重新登录。测试者操作说明见 [`docs/TESTER_ACCOUNT_BINDING.md`](docs/TESTER_ACCOUNT_BINDING.md)。

## 快速开始

```bash
npm install

# 终端 1：独立 mock 后端（http://127.0.0.1:8799）
npm run dev:mock            # MOCK_GITHUB_MODE=enabled 可模拟 GitHub 登录

# 终端 2：前端开发服务器（http://localhost:4173，/api、/auth 等已代理到 mock）
npm run dev

# 或单命令并行启动 mock 后端与前端开发服务器
npm run dev:all
```

连接真实 Host：`VITE_API_TARGET=http://127.0.0.1:8788 npm run dev`。

### Mock Host

`mock/server.mjs` 是有状态的内存实现，覆盖前端全部活跃 v4.2+ 端点（文件头注释列出全部环境开关），并对已退役旧端点返回 `404`/`405`；`/api/web/bootstrap` 与 `/api/runtime` 发布同一份能力清单。可用 `MOCK_PROFILE=core-read npm run dev:mock` 或 `MOCK_PROFILE=core npm run dev:mock` 复现精简部署。默认 `full` 同样禁用已退役的 Goldbach 管理接口。参见 [原生路由回归](REPORT.md)。

| 凭据 | 身份 |
| --- | --- |
| `dev-admin` | ada（admin + planner） |
| `dev-planner` | lin（planner） |
| `dev-prover` | bob（prover） |
| `dev-verifier` | vera（verifier） |
| Cookie `pm_github_mock=1`（`MOCK_GITHUB_MODE=enabled`） | GitHub 账号 proofsmith，绑定 bob |

v4 项目：`sample` 为公开项目（匿名与未绑定会话只读可见，含工单 `probe-01`/`probe-02` 与交付 `delivery-01`）；`hidden` 为 lin 的私有项目（非成员与匿名统一 404）。`POST /api/v4/projects` 仅具名规划成员可调用，支持 `visibility: private|public`（默认 `private`）。

开发模式下可用 `?token=dev-admin` 直接注入令牌。任务 `L-deep-tree-069` 是深度 8 的证明树，用于验证深度缩进封顶与节点全状态展示。

## 验证命令

```bash
npm run typecheck                       # tsc -b --pretty false（含 noUnusedLocals/Parameters）
npm run build                           # tsc -b && vite build → dist/
node scripts/check_base_bootstrap.mjs   # 校验非根路径 --base 下的 bootstrap 与静态资源重写（路由/链接同样按 BASE_URL 适配）
npm test                                # vitest run：按 vite.config.ts 的 test.include 收集 tests/**/*.test.{ts,tsx}
npm run test:api                        # node --test：运行 tests/mock-contract.test.mjs（mock 多角色契约）与 tests/check-public-rankings.test.mjs
npm run check:public-rankings -- <url>  # 校验目标 Host 匿名公开快照中的成员/验证者榜单脱敏
```

## 目录

```text
index.html               入口（主题在 public/bootstrap.js 中于首帧前恢复）
src/
  App.tsx                路由表、旧书签重定向、React.lazy 分包外壳与静态页脚
  config/site.ts         站点文案、社群 QQ 群号与二维码路径、安装器兜底与静态反馈链接
  api/                   数据层：ApiClient（Bearer、ETag、超时）、endpoints.ts（唯一 URL 出口）、类型
  core/                  会话与角色、bootstrap 解析、useQuery 轮询、集群快照、站点公告、Lean 词法、主题、格式化
  components/            页头导航、复制按钮、在线人数徽章、图标
  components/ui/         共享组件：Badge、SubTabs、DataTable/Pager、Modal/useConfirm、Toast、LeanCode、SiteNoticeBar
  pages/                 HomePage、MonitorPage、NoticesPage、NoticePage、ProjectsPage、ProjectWorkbenchPage、WorkbenchPage、JoinPage、AccountPage、AdminPage
  features/              按业务域拆分：welcome/、monitor/、research/、workbench/、join/、account/、admin/
  styles/                global.css（牛油果暗/亮主题令牌与基础原语）及各页面独立样式表
  assets/                官方标志、QQ 群二维码
docs/                    研究项目工作台、测试者账号绑定说明及历史契约验收/联调记录
deploy/                  同域 Nginx 示例、Caddy 客户端片段与生产静态站发布脚本
mock/server.mjs          独立有状态 Mock Host API
tests/                   Vitest 单元/集成/部署契约测试与 Node mock 契约测试
```

## 配置与安全

- **社群**：QQ 群号和链接配置在 `src/config/site.ts` 的 `community` 中。二维码使用内置的 `src/assets/qq-group-qr-standardized.svg`。
- **GitHub 头像**：部署示例的 `img-src` 允许同源、数据图片、`https://github.com` 和 `https://avatars.githubusercontent.com`。头像加载失败时显示用户名首字母。
- **品牌**：`src/assets/proofmesh-logo.png` 与 `public/favicon.png` 取自 ProofMesh-org 官方标志。
- **安装命令**：优先使用 Host 公布的安装器地址（bootstrap `installer_origin`，或 `/api/runtime.client_artifacts_hosted` 时的同源地址），否则回退到当前 API 来源或显式配置的 `VITE_FALLBACK_INSTALLER_ORIGIN`；Host 可通过 bootstrap / runtime 的 `installer_channel` 明确告知 `dev` 或 `stable`（非官方自建 Host 可省略）。DEV 普通安装使用固定的 DEV 分发分支，设备 PAT 安装使用 Host 公布的同源安装器；旧 Host 只有显式配置 `VITE_STAGING_ORIGIN` 才按地址选择 DEV。预发部署从组织 Actions 变量 `PROOFMESH_STAGING_ORIGIN` 注入兼容配置、校验部署目标并传给 Client DEV 打包器；缺失或为空立即停止部署。生产部署从组织 Actions 变量 `PROOFMESH_PRODUCTION_ORIGIN` 注入 `VITE_PRODUCTION_ORIGIN`，旧 Host 未明确渠道时仅该站点选择生产同源 v3 安装器；明确 stable 渠道直接使用 Host 公布的安全同源 v3 地址；生产构建与公开验收共用该地址，缺失或不是合法 HTTPS DNS origin 即停止。独立的生产 Web 手动部署仅使用最近一次联合发布 receipt 的 Client 提交，并核对公开稳定 Client 的实际 archive、manifest 与摘要；尚未完成匹配的联合发布则不上传。独立生产 Web 手动部署须先人工安装新版服务器 receiver（`deploy/proofmesh-prod-web-deploy.sh`，与 Host receiver 同步升级）；工作流通过只读 `stable-parity-v1` 检查旧 receiver 并拒绝上传，新 receiver 按联合发布相同顺序持有全局部署锁及 Web 锁，切换前校验候选 receipt 与当前 Host/assets 发布一致，并对比真实 Client bytes。`safeInstallerOrigin` 仅允许 `https://`（本地回环开发主机 `localhost`、`127.0.0.1`、`[::1]` 允许 `http://`）。
- **反馈链接与页脚**：页脚仅保留 Host 版本号标示（`ProofMesh · Host v<version>`），不再放置反馈或社群链接；首页「用户反馈」（`SITE.feedbackUrl`）与 `/join` 帮助区的问题反馈链接均为静态 URL，不拼接当前路由、查询串或凭据。
- **运行时注入**：反向代理可覆盖 `/bootstrap.js`，注入 `window.__PROOFMESH_CONFIG__ = { api_base, bootstrap, project_api }`（`project_api` 可显式指定 `'v4'` 或 `'legacy'`，详见 [`docs/RESEARCH_PROJECT_WORKBENCH.md`](docs/RESEARCH_PROJECT_WORKBENCH.md)）。
- **隐私**：公开集群快照仅读取聚合计数，提醒按 code 显示固定文案，不渲染原始消息、私有 `worker_id` 或成员列表。`tests/monitor.test.tsx` 对此有回归测试。

## 许可

MIT（见 `LICENSE`）。GitHub 图标来自 GitHub Octicons（MIT）。

### 同域设备安装器

预发与正式部署将固定版本的客户端打包到 Web 发布目录的 `client/v3/`。预发沿用已发布 DEV 版本的 Verifier 镜像编号。菜单 4 的验证节点要求站点已部署 ProofMesh-Verifier 的 `pm-verifier-server`（统一验证服务，同时承载草稿验证与正式 L1 验证；旧的 `pm-draft-server` 与 `deploy/pm-draft.nginx` 已退役）；普通参与者节点默认仅处理非正式草稿，经管理员授权后才承接正式 L1。请先上线支持 GitHub Device Flow 和根安装器跳转的 Engine，再切换静态站。

Web 在安装器按站点改写、清单落盘并通过客户端检查后，运行 `node scripts/hosted_checksums.mjs dist/client/v3`。`install.sh`、`install.ps1` 和 `client-bundle.json` 各生成一份同名 `.sha256`，使用最终文件的原始字节。`client.pyz.sha256` 仍由客户端生成。校验文件均为单行小写十六进制摘要，独立于上游五件套的清单。

首次发布前先更新静态资源路由，再切换 Web 目录。Nginx 参考 [同域配置](deploy/nginx.conf.example)。正式 Caddy 需要将旧的五文件 `@v3client` 规则替换为 [同域客户端片段](deploy/hosted-client.caddy)，放在 SPA 回退之前。该片段用 `handle_path` 去掉前缀，只允许这八个文件，其他路径返回 404。按需设置 `PROOFMESH_HOSTED_CLIENT_ROOT` 为对应发布目录，先用 `caddy validate` 验证站点配置。请保留站点已有的安全头和流量策略。`/auth/github/device/*` 和根安装器继续代理到 Host，原 v2 profile 的根归档和清单保持独立。

预发与正式发布都会逐字节比对这八个文件和两个根安装脚本。如果校验地址返回 HTML，先核对代理白名单及当前静态目录。回退时恢复上一版静态目录，缺失的校验资源应返回 404。
