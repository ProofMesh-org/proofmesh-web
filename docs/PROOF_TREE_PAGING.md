# 单题证明树复测

[Host #1356](https://github.com/ProofMesh-org/ProofMesh/pull/1356) 的 `docs/INTERFACE_CONTRACT.md` 定义分页协议。工作台仅在 Bootstrap 返回 `task_tree_pages: true` 时分页，统计取自全题概览。显式打开合并证明时才请求完整证明。

## 4.8 编辑器和快速切换

在支持树分页的 Host 上，分别检查两项能力。

- `task_editor_index` 开启后，笔记、提案和草稿通过 `/tree?view=editor` 获取未剪枝节点的 ID、状态、版本和有效租约信息。草稿只读取选中节点的 `/nodes/{node_id}` 详情，题号、节点 ID 和版本必须与索引一致。缺少此能力时沿用 `?include_proofs=0`。
- `task_switcher` 开启后，点击快速切换才请求 `GET /api/tasks?view=switcher`。完整目录页和需要兼容旧 Host 的切换器仍使用 `GET /api/tasks`。

复测时分别用启用和缺少这些标志的 Bootstrap 打开草稿深链、切换节点、切回原草稿并打开快速切换。确认编辑内容保留，网络记录符合上述请求范围。

## 本地 PG16 与 Chromium

在基线和候选检出目录分别构建 release `pm-host` 和 Web（Node 22，`npm ci && npm run build`）。为两个 Host 各设独立的空库 `PROOFMESH_DATABASE_URL` 和回环地址 `PROOFMESH_RUST_BIND`（18354、18355）。将 `fixture` 指向候选 Host 的 `rust/crates/pm-host/tests/fixtures/proof-tree-1351.sql`。两个进程共用临时测试身份。

```bash
export PROOFMESH_BENCH_TOKEN="Plan-$(openssl rand -hex 24)"
export PROOFMESH_RUST_MEMBER_TOKENS="Plan:$PROOFMESH_BENCH_TOKEN:planner"
export PROOFMESH_RUST_HOST_TOKEN="Host-$(openssl rand -hex 24)"
export PROOFMESH_CAPABILITIES=core PROOFMESH_RUST_BACKEND=lean
export PROOFMESH_RUST_GITHUB_LOGIN=1 PROOFMESH_RUST_BACKGROUND_TASKS=0
# 每个 Host 在自己的空库执行
rust/target/release/pm-host --migrate &&
  psql -X -v ON_ERROR_STOP=1 "$PROOFMESH_DATABASE_URL" -f "$fixture" &&
  rust/target/release/pm-host
```

分别用 `VITE_API_TARGET=http://127.0.0.1:18355 npm run preview -- --host 127.0.0.1 --port 14355 --strictPort` 启动 Web，基线改用 18354 / 14354。在候选 Web 目录继承上述临时身份后执行：

```bash
tools=$(mktemp -d)
npm install --prefix "$tools" --no-save playwright-core@1.66.1
export NODE_PATH="$tools/node_modules" CHROMIUM=/usr/bin/chromium
node scripts/check_proof_tree.mjs 14355 planner
node scripts/measure_proof_tree.mjs 14354 14355 5
```

交互脚本从 `/workbench/T-1351` 检查分页、共享依赖、筛选、搜索、深链和合并权限。如另配临时 Prover，将令牌和末参数改为对应值及 `prover`。测量脚本交替打开无缓存上下文，统一 gzip，报告中位数。时间从导航至 b001 可点击后下一帧，请求统计至网络空闲后 750 ms。`taskWire` 含响应头，`taskEncoded` / `taskDecoded` 是任务 API 压缩与解压正文大小（字节）。

Host 单独回归使用隔离测试库，运行 `PROOFMESH_REQUIRE_PG_TEST=1 cargo test --locked --manifest-path rust/Cargo.toml -p pm-host proof_tree_pages -- --include-ignored`。省略 `-- --include-ignored` 只跑常规图。Web 模拟响应测试运行 `npm test -- tests/paged-proof-tree.test.tsx`。
