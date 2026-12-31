# Issue #291 跨版本 Web UI 回归验收指南与自动化覆盖矩阵

本文档对应 [ProofMesh-org/proofmesh-web#291](https://github.com/ProofMesh-org/proofmesh-web/issues/291)，提供可重复执行的自动化回归测试与实机浏览器（桌面 1440px + 移动 390px）验收脚本，供每次跨版本升级前/后回归核对。

## 快速执行命令

```bash
# 1. 类型检查与跨版本 Vitest 回归套件
npm run typecheck
npx vitest run tests/cross-version-regression-291.test.tsx

# 2. 生产构建 + 零依赖无头 Chromium 实机回归（桌面 1440px + 移动 390px，独立临时 Chrome profile）
npm run build
node scripts/check_291_regression_browser.mjs
# 可选指定临时 profile 目录与截图目录：
# PM_291_TMP_DIR=./tmp-chrome node scripts/check_291_regression_browser.mjs --shots-dir ./regression-shots-291
```

## 验收项覆盖矩阵

| 分组 | Issue #291 验收项 | Vitest 回归 (`tests/cross-version-regression-291.test.tsx`) | 无头浏览器实测 (`scripts/check_291_regression_browser.mjs`) | 仍需预发/生产或后端协同项 |
| :--- | :--- | :--- | :--- | :--- |
| 管理员日常操作 | HTTP 429 `Retry-After` 倒计时与冷却期抑制重复请求 | 已覆盖（`useQuery` + `errorMessage` + `visibilitychange`） | — | 生产真实共享配额下的人工翻页压测 |
| 管理员日常操作 | 建题移除 `shared_prelude`；重开固定 `operation_id` / `expected_version`，超时重试与后台刷新不轮换幂等键 | 已覆盖（`CreateTaskModal` + `ReplanModal`） | — | 预发环境真实管理员建题/重开/超时重放走查 |
| 管理员日常操作 | 成员与 PAT 筛选、`label` / `expires_at` 展示、区分 `有效 / 已吊销 / 已过期 / 已失效`（不以 `active=false` 误判已吊销） | 已覆盖（`tokenStatusMeta` + `AccessTab`） | 已覆盖（`/admin?tab=access` 390px & 1440px） | 后端尚未提供独立成员目录与按成员读取 PAT（含无令牌成员）接口 |
| 管理员日常操作 | 有效令牌/公告优先、历史折叠、长公告摘要、危险操作危险色与影响范围确认、参数可点击说明 | 已覆盖（`AccessTab` + `OverviewTab` + `ConfigTab`） | 已覆盖（`/admin` & `/admin?tab=config` 危险按钮与说明按钮） | 预发/生产真实管理员界面人工验收 |
| 个人中心与列表 | 通用列表默认 10 条/页 + 数字输入框自定义每页条数 | 已覆盖（`DataTable` 默认 10 条 + 输入改为 5 条） | 已覆盖（`/workbench` 默认 `10` 条与数字输入框） | — |
| 个人中心与列表 | 个人中心参与节点/PAT 限高滚动与零数量空态 | 已覆盖（`AccountPage` 30 条已解决滚动列表 + 0 进行中空态） | 已覆盖（`/account` 390px & 1440px 无溢出） | 后端 `GithubTab` `LIMIT 20` 远程分页自定义条数仍待 Host SQL 调整 |
| 任务、工作台与研究页 | 证明树首行剥离 `by` 和空括号；状态/难度/失败原因易懂中文且区分 `normal` 与 `chore` | 已覆盖（`statementFirstLine` + `ProofTreeRow` + `proofLabels`） | 已覆盖（`/workbench/L-deep-tree-069` 深层树 390px & 1440px） | 生产真实就绪异常样本与长任务名移动端走查 |
| 第一次接入 | Windows（`Win + R` / `powershell`）、Linux/WSL、macOS 终端指引、4 步顺序、可复制且不读令牌的 AI 代装提示词 | 已覆盖（`JoinPage` 全平台与剪贴板校验） | 已覆盖（`/join` 4 步结构、AI 提示词与 390px 布局） | 新用户真实环境完整设备授权实操验收 |

## 关单边界说明

本回归套件与浏览器脚本为纯增量测试资产，不替代 `#291` 中明确要求的**预发/生产真实管理员与新用户人工实测**，以及需要 `ProofMesh-org/ProofMesh` 后端配合的 **成员目录按成员查 PAT** 与 **GitHub 成员分页自定义条数**；因此关联 PR 仅标注 `Refs #291`，保留 Issue 开放直至全部人工与后端验收项勾选完成。
