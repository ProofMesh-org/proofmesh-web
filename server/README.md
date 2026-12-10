# ProofMesh Web BFF (`server/`)

Rust (Axum + Tokio) Web/BFF 服务端 Cargo Workspace，采用严格的三层单向依赖架构：

```text
[pm-router]  ──▶  [pm-service]  ──▶  [pm-data]
     │                 │                 │
     └─────────────────┴──▶ [pm-model] ◀─┘
```

## 目录与职责

- `crates/pm-model`：跨层共享领域类型、Host 契约 DTO、`DataError`、`DomainError`。零 HTTP/IO 框架依赖。
- `crates/pm-data`：数据层（`HostGateway`、`AssetStore`、`ConfigStore` Trait 及后续 HTTP/ETag/Mock 实现）。
- `crates/pm-service`：业务层（`BootstrapService`、`LiveService`、`WorkbenchService`、`AdminService`、`AccountService`、`McpService`）。
- `crates/pm-router`：路由层（Axum Router、认证提取、`HttpError` 映射）。严禁直接依赖 `pm-data`。
- `crates/pm-server`：唯一二进制装配入口，负责 CLI/环境变量配置、服务注入与优雅停机。

## 本地校验命令

```bash
cd server
cargo fmt --all -- --check
python3 scripts/check-layers.py
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace
```

启动服务探针：

```bash
cd server
cargo run -p pm-server -- --listen 127.0.0.1:8780
# GET http://127.0.0.1:8780/healthz -> 200 {"ok":true}
```
