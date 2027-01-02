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

| 分组 | Issue #291 自动化覆盖项 | Vitest 回归 (`tests/cross-version-regression-291.test.tsx`) | 无头浏览器实测 (`scripts/check_291_regression_browser.mjs`) | #291 实际预发/生产验收与后端待办 |
| :--- | :--- | :--- | :--- | :--- |
| 管理员日常操作 | HTTP 429 `Retry-After` 倒计时提示与冷却期抑制 `visibilitychange` 重复请求 | 已覆盖（`ApiClient` + `useQuery` + `errorMessage` + `visibilitychange`） | — | 生产真实共享配额下的人工翻页压测 |
| 管理员日常操作 | 建题移除 `shared_prelude`；重开固定 `operation_id` / `expected_version`，超时重试与后台刷新不轮换幂等键 | 已覆盖（`CreateTaskModal` + `ReplanModal`） | — | 预发环境真实管理员建题/重开/超时重放走查 |
| 管理员日常操作 | PAT 状态区分 `有效 / 已吊销 / 已过期 / 已失效`（不以 `active=false` 误判已吊销）；成员令牌角色筛选 | 已覆盖（`tokenStatusMeta` 状态真值表） | 已覆盖（`/admin?tab=access` 严格筛选 `verifier`：选项存在、结果非空、行数少于筛选前、逐行角色含 `verifier`，1440px & 390px 无溢出） | 后端尚未提供独立成员目录与按成员读取 PAT（含无令牌成员）接口；有效令牌优先与历史折叠需人工/其他专项核对 |
| 管理员日常操作 | 长公告摘要与“查看全文”弹窗、维护模式危险操作影响范围确认与取消安全、运行时参数可点击说明 | 已覆盖（`ConfigTab` 长公告“查看全文”弹窗） | 已覆盖（`/admin` 维护模式危险按钮、影响范围确认弹窗、取消按钮关闭且不改动维护状态；`/admin?tab=config` 说明按钮 `aria-expanded` 与 `role="note"`） | 预发/生产真实管理员界面人工验收（含有效公告优先与历史折叠） |
| 个人中心与列表 | 通用列表默认 10 条/页 + 数字输入框自定义每页条数 | 已覆盖（`DataTable` 默认 10 条 + 输入改为 5 条） | 已覆盖（`/workbench` 默认 `10` 条与数字输入框；`/monitor?tab=tasks` 默认 10 条并实时改为 5 条，1440px & 390px 无溢出） | 后端 `GithubTab` `LIMIT 20` 远程分页自定义条数仍待 Host SQL 调整 |
| 个人中心与列表 | 个人中心已解决参与节点列表、零进行中空态与 PAT 区块渲染 | 已覆盖（`AccountPage` 30 条已解决参与节点列表 + 0 进行中空态） | 已覆盖（`/account` 标题、“个人访问令牌”区块与 1440px & 390px 无溢出） | 个人中心长列表/PAT 滚动体验的预发/生产人工验收 |
| 任务、工作台与研究页 | 证明树首行剥离 `by` 和空括号；区分 `normal` 与 `chore` 难度文案；深层证明树渲染 | 已覆盖（`statementFirstLine` + `difficultyLabel('normal')` vs `difficultyLabel('chore')`） | 已覆盖（`/workbench/L-deep-tree-069` 深层树 `.wb-tree-row` 与 `.wb-depth-badge`，1440px & 390px 无溢出） | 生产真实就绪异常样本、状态/失败原因文案与长任务名移动端走查 |
| 第一次接入 | 4 步接入结构、3 平台标签、首页安装命令与可复制且不读/不输出令牌的 AI 代装提示词 | 已覆盖（`JoinPage` 复制 AI 代装提示词及剪贴板安全文案校验） | 已覆盖（`/` 安装命令；`/join` 4 步结构、3 个操作系统标签、AI 代装提示词安全文案，1440px & 390px 无溢出） | 新用户真实环境（Windows/Linux/WSL/macOS）完整设备授权实操验收 |

## #291 实际预发/生产验收与关单边界说明

本回归套件与浏览器脚本为纯增量测试资产，不替代 `#291` 中明确要求的 **#291 实际预发/生产验收**（真实管理员与新用户人工实测），以及需要 `ProofMesh-org/ProofMesh` 后端配合的 **成员目录按成员查 PAT** 与 **GitHub 成员分页自定义条数**；因此关联 PR 仅标注 `Refs #291`，保留 Issue 开放直至全部人工与后端验收项勾选完成。
