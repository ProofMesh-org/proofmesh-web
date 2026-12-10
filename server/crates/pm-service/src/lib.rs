//! Domain service layer traits and implementations for ProofMesh Web BFF.

pub mod account;
pub mod admin;
pub mod bootstrap;
pub mod live;
pub mod mcp;
pub mod session;
pub mod workbench;

use async_trait::async_trait;
use pm_data::{AssetStore, ConfigStore, HostGateway};
use pm_model::{
    AuthIdentity, BootstrapPayload, DomainError, HostHealth, McpRequest, McpResponse,
    ModelCatalogResponse, SiteNoticesResponse, TaskListItem,
};
use serde_json::Value;
use std::sync::Arc;

pub use account::DefaultAccountService;
pub use admin::DefaultAdminService;
pub use bootstrap::DefaultBootstrapService;
pub use live::DefaultLiveService;
pub use mcp::DefaultMcpService;
pub use session::SessionService;
pub use workbench::DefaultWorkbenchService;

/// Dependency-inverted data repositories injected into service implementations.
#[derive(Clone)]
pub struct ServiceDependencies {
    pub gateway: Arc<dyn HostGateway>,
    pub assets: Arc<dyn AssetStore>,
    pub config: Arc<dyn ConfigStore>,
}

/// Assembled default domain service implementations backed by `pm-data` traits.
#[derive(Clone)]
pub struct ServiceRegistry {
    pub bootstrap: Arc<DefaultBootstrapService>,
    pub live: Arc<DefaultLiveService>,
    pub workbench: Arc<DefaultWorkbenchService>,
    pub admin: Arc<DefaultAdminService>,
    pub account: Arc<DefaultAccountService>,
    pub mcp: Arc<DefaultMcpService>,
}

impl ServiceRegistry {
    pub fn new(deps: ServiceDependencies) -> Self {
        Self {
            bootstrap: Arc::new(DefaultBootstrapService::new(
                deps.gateway.clone(),
                deps.config,
            )),
            live: Arc::new(DefaultLiveService::new(deps.gateway.clone())),
            workbench: Arc::new(DefaultWorkbenchService::new(deps.gateway.clone())),
            admin: Arc::new(DefaultAdminService::new(deps.gateway.clone())),
            account: Arc::new(DefaultAccountService::new(deps.gateway.clone())),
            mcp: Arc::new(DefaultMcpService::new(deps.gateway)),
        }
    }
}

#[async_trait]
pub trait BootstrapService: Send + Sync {
    async fn bootstrap(&self, auth: &AuthIdentity) -> Result<BootstrapPayload, DomainError>;
    async fn health(&self, auth: &AuthIdentity) -> Result<HostHealth, DomainError>;
    async fn site_notices(&self) -> Result<SiteNoticesResponse, DomainError>;
    async fn model_tiers(
        &self,
        model_id: Option<&str>,
    ) -> Result<ModelCatalogResponse, DomainError>;
}

#[async_trait]
pub trait LiveService: Send + Sync {
    async fn cluster_live(
        &self,
        auth: &AuthIdentity,
        public_view: bool,
    ) -> Result<Value, DomainError>;
    async fn leaderboard(&self, auth: &AuthIdentity) -> Result<Value, DomainError>;
    async fn verifiers(&self, auth: &AuthIdentity) -> Result<Value, DomainError>;
}

#[async_trait]
pub trait WorkbenchService: Send + Sync {
    async fn list_tasks(&self, auth: &AuthIdentity) -> Result<Vec<TaskListItem>, DomainError>;
    async fn task_detail(&self, auth: &AuthIdentity, task_id: &str) -> Result<Value, DomainError>;
    async fn dispatch_queue(
        &self,
        auth: &AuthIdentity,
        model_id: Option<&str>,
        ready_only: bool,
    ) -> Result<Value, DomainError>;
}

#[async_trait]
pub trait AdminService: Send + Sync {
    async fn overview(&self, auth: &AuthIdentity) -> Result<Value, DomainError>;
    async fn update_setting(&self, auth: &AuthIdentity, body: Value) -> Result<Value, DomainError>;
}

#[async_trait]
pub trait AccountService: Send + Sync {
    async fn github_session(&self, auth: &AuthIdentity) -> Result<Value, DomainError>;
    async fn github_account(
        &self,
        auth: &AuthIdentity,
        body: Option<Value>,
    ) -> Result<Value, DomainError>;
    async fn my_agents(&self, auth: &AuthIdentity, activity: bool) -> Result<Value, DomainError>;
}

#[async_trait]
pub trait McpService: Send + Sync {
    async fn call(
        &self,
        auth: &AuthIdentity,
        request: McpRequest,
    ) -> Result<McpResponse, DomainError>;
}

#[cfg(test)]
mod tests {
    use super::*;
    use pm_data::{RuntimeConfig, StaticAsset};
    use pm_model::{DataError, GithubSession, ModelTierGroup, SiteNotice};
    use serde_json::json;
    use std::collections::BTreeMap;
    use std::sync::atomic::{AtomicBool, Ordering};

    struct StubConfig(RuntimeConfig);
    impl ConfigStore for StubConfig {
        fn runtime_config(&self) -> &RuntimeConfig {
            &self.0
        }
    }

    struct StubAssets;
    #[async_trait]
    impl AssetStore for StubAssets {
        async fn load_asset(&self, _: &str) -> Result<Option<StaticAsset>, DataError> {
            Ok(None)
        }
        async fn load_index(&self) -> Result<StaticAsset, DataError> {
            Err(DataError::NotFound("unused".into()))
        }
        async fn load_release_sha(&self) -> Result<Option<String>, DataError> {
            Ok(None)
        }
    }

    struct MemoryGateway {
        reload_pending: AtomicBool,
        github_open: AtomicBool,
    }

    impl MemoryGateway {
        fn new(github_open: bool) -> Self {
            Self {
                reload_pending: AtomicBool::new(false),
                github_open: AtomicBool::new(github_open),
            }
        }
    }

    #[async_trait]
    impl HostGateway for MemoryGateway {
        async fn health(&self, auth: &AuthIdentity) -> Result<HostHealth, DataError> {
            let role = match auth.bearer_token.as_deref() {
                Some("admin") => "admin",
                Some("planner") => "planner",
                Some("prover") => "prover",
                _ => return Err(DataError::Unauthorized("missing token".into())),
            };
            Ok(HostHealth {
                ok: true,
                backend: "mock".into(),
                version: "2.14.0".into(),
                tools_fingerprint: "fp".into(),
                l1_sandbox: "none".into(),
                unsafe_host_l1: Some(false),
                verifier_mode: "remote".into(),
                role: role.into(),
                roles: vec![role.into()],
                member_id: Some(role.into()),
                allow_agent_approve_replan: Some(true),
                allow_planner_adopt: Some(true),
                planner_configures_exploration: Some(true),
            })
        }

        async fn site_notices(&self) -> Result<SiteNoticesResponse, DataError> {
            Ok(SiteNoticesResponse {
                notices: vec![SiteNotice {
                    id: Some(json!(1)),
                    body: "notice".into(),
                    level: Some("info".into()),
                    audience: Some("human".into()),
                    public: Some(true),
                    created_at: None,
                    expires_at: None,
                }],
            })
        }

        async fn cluster_live(
            &self,
            auth: &AuthIdentity,
            public_view: bool,
        ) -> Result<Value, DataError> {
            if !public_view && auth.bearer_token.is_none() {
                return Err(DataError::Unauthorized("login".into()));
            }
            Ok(json!({"runtime": {"version": "2.14.0"}}))
        }

        async fn model_tiers(&self, _: Option<&str>) -> Result<ModelCatalogResponse, DataError> {
            let mut tiers = BTreeMap::new();
            tiers.insert(
                "S".into(),
                ModelTierGroup {
                    models: Some(vec!["gpt-6.2-astra".into()]),
                    label: Some("前沿".into()),
                    description: None,
                },
            );
            Ok(ModelCatalogResponse {
                tiers,
                sources: Some(vec!["FrontierMath v2".into()]),
                labels: None,
                descriptions: None,
                classification: None,
            })
        }

        async fn tasks(&self, auth: &AuthIdentity) -> Result<Vec<TaskListItem>, DataError> {
            if auth.bearer_token.is_none() {
                return Err(DataError::Unauthorized("login".into()));
            }
            Ok(vec![TaskListItem {
                task_id: "t1".into(),
                module_name: "Demo".into(),
                owner_planner: Some("planner".into()),
                status: Some("ACTIVE".into()),
                dispatch_enabled: Some(json!(true)),
                solvability: None,
                solvability_tags: None,
                counts: None,
                paused_count: Some(0),
            }])
        }

        async fn github_session(&self, auth: &AuthIdentity) -> Result<GithubSession, DataError> {
            if !self.github_open.load(Ordering::SeqCst) {
                return Err(DataError::NotFound("github disabled".into()));
            }
            let logged = auth.github_cookie.as_deref() == Some("pm_sess=alice");
            Ok(GithubSession {
                login: logged.then(|| "alice".into()),
                bound: logged,
            })
        }

        async fn forward_get(
            &self,
            path: &str,
            auth: &AuthIdentity,
            _: Option<&str>,
        ) -> Result<Value, DataError> {
            if self.reload_pending.load(Ordering::SeqCst) {
                return Err(DataError::ReloadPending("reloading".into()));
            }
            match path {
                "/api/web/bootstrap" => Err(DataError::Unauthorized("unknown endpoint".into())),
                "/api/runtime" => Ok(json!({"service": "ProofMesh", "version": "2.14.0"})),
                "/api/admin/overview" => {
                    if auth.bearer_token.as_deref() != Some("admin") {
                        return Err(DataError::Forbidden("admin required".into()));
                    }
                    Ok(json!({"config": {"reload_status": "applied"}}))
                }
                _ => Ok(json!({"path": path})),
            }
        }

        async fn forward_post(
            &self,
            path: &str,
            _: &AuthIdentity,
            body: Value,
        ) -> Result<Value, DataError> {
            if path == "/api/admin/settings" && body.get("expected") == Some(&json!(1)) {
                return Err(DataError::Conflict("expected mismatch".into()));
            }
            if path == "/mcp" {
                return Ok(json!({
                    "jsonrpc": "2.0",
                    "id": body["id"],
                    "result": {"content": [{"type": "text", "text": "denied"}], "isError": true}
                }));
            }
            Ok(json!({"ok": true}))
        }
    }

    fn make_registry(gateway: Arc<MemoryGateway>, github_enabled: bool) -> ServiceRegistry {
        ServiceRegistry::new(ServiceDependencies {
            gateway,
            assets: Arc::new(StubAssets),
            config: Arc::new(StubConfig(RuntimeConfig {
                upstream_host: "http://127.0.0.1:8765".into(),
                dist_dir: "dist".into(),
                github_enabled,
                installer_origin: Some("https://proofmesh.example".into()),
                remote_verifier: true,
                tokenless_workbench: false,
                metacognition: true,
                admin_credential_configured: true,
            })),
        })
    }

    fn auth(token: Option<&str>, cookie: Option<&str>, roles: &[&str]) -> AuthIdentity {
        AuthIdentity {
            bearer_token: token.map(str::to_string),
            github_cookie: cookie.map(str::to_string),
            member_id: None,
            roles: roles.iter().map(|s| s.to_string()).collect(),
        }
    }

    #[tokio::test]
    async fn bootstrap_falls_back_gracefully_and_isolates_user_session() {
        // GitHub disabled host (e.g. staging 106.55.18.79:8765)
        let gw_no_gh = Arc::new(MemoryGateway::new(false));
        let reg = make_registry(gw_no_gh, false);
        let payload = reg
            .bootstrap
            .bootstrap(&auth(None, None, &[]))
            .await
            .unwrap();
        assert!(!payload.github_enabled);
        assert!(payload.github_username.is_none());
        assert_eq!(payload.version.as_deref(), Some("2.14.0"));
        assert!(payload.model_catalog.is_some());

        // GitHub enabled host: anonymous vs authenticated cookie must not bleed across cache
        let gw_gh = Arc::new(MemoryGateway::new(true));
        let reg_gh = make_registry(gw_gh.clone(), true);
        let anon_p = reg_gh
            .bootstrap
            .bootstrap(&auth(None, None, &[]))
            .await
            .unwrap();
        assert!(anon_p.github_enabled);
        assert!(anon_p.github_username.is_none());

        let alice_p = reg_gh
            .bootstrap
            .bootstrap(&auth(None, Some("pm_sess=alice"), &[]))
            .await
            .unwrap();
        assert_eq!(alice_p.github_username.as_deref(), Some("alice"));
        assert!(alice_p.github_bound);

        // ReloadPending surfaces explicitly instead of degrading
        gw_gh.reload_pending.store(true, Ordering::SeqCst);
        let err = reg_gh.bootstrap.bootstrap(&auth(None, None, &[])).await;
        assert!(matches!(err, Err(DomainError::ReloadPending(_))));
    }

    #[tokio::test]
    async fn enforces_role_boundaries_length_limits_conflicts_and_mcp_is_error() {
        let gw = Arc::new(MemoryGateway::new(true));
        let reg = make_registry(gw, true);
        let anon = auth(None, None, &[]);
        let prover = auth(Some("prover"), None, &["prover"]);
        let planner = auth(Some("planner"), None, &["planner"]);
        let admin = auth(Some("admin"), None, &["admin", "planner"]);

        assert!(matches!(
            reg.live.cluster_live(&anon, false).await,
            Err(DomainError::Unauthorized(_))
        ));
        assert!(reg.live.cluster_live(&anon, true).await.is_ok());

        // Workbench UTF-8 byte limits (2048B note, 4096B guidance)
        let too_long_note = "a".repeat(2049);
        assert!(matches!(
            reg.workbench
                .post_note(&planner, "t1", "mathlib_tip", None, &too_long_note)
                .await,
            Err(DomainError::BadRequest(_))
        ));
        let too_long_guidance = "字".repeat(1366); // 4098 UTF-8 bytes
        assert!(matches!(
            reg.workbench
                .update_guidance(&planner, "t1", "n1", &too_long_guidance)
                .await,
            Err(DomainError::BadRequest(_))
        ));
        assert!(reg
            .workbench
            .update_guidance(&planner, "t1", "n1", "ok")
            .await
            .is_ok());

        // Admin RBAC & 409 Conflict passthrough
        assert!(matches!(
            reg.admin.overview(&prover).await,
            Err(DomainError::Forbidden(_))
        ));
        assert!(reg.admin.overview(&admin).await.is_ok());
        assert!(matches!(
            reg.admin
                .update_setting(
                    &admin,
                    json!({"key": "max_concurrency", "expected": 1, "value": 4})
                )
                .await,
            Err(DomainError::Conflict(_))
        ));

        // MCP preserves tool-level isError
        let mcp_res = reg
            .mcp
            .call(
                &planner,
                McpRequest {
                    jsonrpc: "2.0".into(),
                    id: json!(1),
                    method: "tools/call".into(),
                    params: Some(json!({"name": "verify_draft", "arguments": {}})),
                },
            )
            .await
            .unwrap();
        assert_eq!(mcp_res.result.unwrap()["isError"], json!(true));
    }
}
