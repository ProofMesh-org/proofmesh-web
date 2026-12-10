//! Binary entry point assembling configuration, services, router, and graceful shutdown.

use async_trait::async_trait;
use clap::Parser;
use pm_data::RuntimeConfig;
use pm_model::{
    AuthIdentity, BootstrapPayload, DomainError, HostHealth, McpRequest, McpResponse,
    ModelCatalogResponse, SiteNoticesResponse, TaskListItem,
};
use pm_router::{build_router, AppState};
use pm_service::{
    AccountService, AdminService, BootstrapService, LiveService, McpService, WorkbenchService,
};
use serde_json::Value;
use std::{net::SocketAddr, sync::Arc};
use tokio::net::TcpListener;
use tracing::info;
use tracing_subscriber::EnvFilter;

#[derive(Debug, Parser)]
#[command(name = "pm-server", about = "ProofMesh Web Rust BFF server")]
struct Cli {
    /// Listen address (host:port)
    #[arg(long, env = "PM_LISTEN", default_value = "127.0.0.1:8780")]
    listen: SocketAddr,

    /// Upstream ProofMesh Engine Host base URL
    #[arg(
        long,
        env = "PM_UPSTREAM_HOST",
        default_value = "http://127.0.0.1:8765"
    )]
    upstream_host: String,

    /// Path to compiled React SPA dist directory
    #[arg(long, env = "PM_DIST_DIR", default_value = "../dist")]
    dist_dir: String,
}

/// Placeholder service wiring for Phase 0 skeleton until pm-data/pm-service implementations land.
struct StubServices {
    config: RuntimeConfig,
}

#[async_trait]
impl BootstrapService for StubServices {
    async fn bootstrap(&self, _auth: &AuthIdentity) -> Result<BootstrapPayload, DomainError> {
        Ok(BootstrapPayload {
            github_enabled: self.config.github_enabled,
            github_username: None,
            github_bound: false,
            installer_origin: self.config.installer_origin.clone(),
            remote_verifier: self.config.remote_verifier,
            tokenless_workbench: self.config.tokenless_workbench,
            metacognition: self.config.metacognition,
            admin_credential_configured: self.config.admin_credential_configured,
            version: Some(env!("CARGO_PKG_VERSION").to_string()),
            model_catalog: None,
            client_adapters: None,
        })
    }

    async fn health(&self, _auth: &AuthIdentity) -> Result<HostHealth, DomainError> {
        Err(DomainError::ServiceUnavailable(
            "upstream host gateway not yet wired".into(),
        ))
    }

    async fn site_notices(&self) -> Result<SiteNoticesResponse, DomainError> {
        Ok(SiteNoticesResponse {
            notices: Vec::new(),
        })
    }

    async fn model_tiers(
        &self,
        _model_id: Option<&str>,
    ) -> Result<ModelCatalogResponse, DomainError> {
        Err(DomainError::ServiceUnavailable(
            "model catalog not yet wired".into(),
        ))
    }
}

#[async_trait]
impl LiveService for StubServices {
    async fn cluster_live(&self, _: &AuthIdentity, _: bool) -> Result<Value, DomainError> {
        Err(DomainError::ServiceUnavailable("not yet wired".into()))
    }

    async fn leaderboard(&self, _: &AuthIdentity) -> Result<Value, DomainError> {
        Err(DomainError::ServiceUnavailable("not yet wired".into()))
    }

    async fn verifiers(&self, _: &AuthIdentity) -> Result<Value, DomainError> {
        Err(DomainError::ServiceUnavailable("not yet wired".into()))
    }
}

#[async_trait]
impl WorkbenchService for StubServices {
    async fn list_tasks(&self, _: &AuthIdentity) -> Result<Vec<TaskListItem>, DomainError> {
        Err(DomainError::ServiceUnavailable("not yet wired".into()))
    }

    async fn task_detail(&self, _: &AuthIdentity, _: &str) -> Result<Value, DomainError> {
        Err(DomainError::ServiceUnavailable("not yet wired".into()))
    }

    async fn dispatch_queue(
        &self,
        _: &AuthIdentity,
        _: Option<&str>,
        _: bool,
    ) -> Result<Value, DomainError> {
        Err(DomainError::ServiceUnavailable("not yet wired".into()))
    }
}

#[async_trait]
impl AdminService for StubServices {
    async fn overview(&self, _: &AuthIdentity) -> Result<Value, DomainError> {
        Err(DomainError::ServiceUnavailable("not yet wired".into()))
    }

    async fn update_setting(&self, _: &AuthIdentity, _: Value) -> Result<Value, DomainError> {
        Err(DomainError::ServiceUnavailable("not yet wired".into()))
    }
}

#[async_trait]
impl AccountService for StubServices {
    async fn github_session(&self, _: &AuthIdentity) -> Result<Value, DomainError> {
        Err(DomainError::ServiceUnavailable("not yet wired".into()))
    }

    async fn github_account(
        &self,
        _: &AuthIdentity,
        _: Option<Value>,
    ) -> Result<Value, DomainError> {
        Err(DomainError::ServiceUnavailable("not yet wired".into()))
    }

    async fn my_agents(&self, _: &AuthIdentity, _: bool) -> Result<Value, DomainError> {
        Err(DomainError::ServiceUnavailable("not yet wired".into()))
    }
}

#[async_trait]
impl McpService for StubServices {
    async fn call(&self, _: &AuthIdentity, _: McpRequest) -> Result<McpResponse, DomainError> {
        Err(DomainError::ServiceUnavailable("not yet wired".into()))
    }
}

async fn shutdown_signal() {
    let ctrl_c = async {
        let _ = tokio::signal::ctrl_c().await;
    };

    #[cfg(unix)]
    let terminate = async {
        if let Ok(mut sig) =
            tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
        {
            sig.recv().await;
        }
    };

    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();

    tokio::select! {
        _ = ctrl_c => {},
        _ = terminate => {},
    }
    info!("shutdown signal received, draining server");
}

#[tokio::main]
async fn main() {
    tracing_subscriber::fmt()
        .with_env_filter(
            EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info")),
        )
        .init();

    let cli = Cli::parse();
    let config = RuntimeConfig {
        upstream_host: cli.upstream_host,
        dist_dir: cli.dist_dir,
        github_enabled: false,
        installer_origin: None,
        remote_verifier: true,
        tokenless_workbench: false,
        metacognition: true,
        admin_credential_configured: false,
    };

    let services = Arc::new(StubServices { config });
    let state = AppState {
        bootstrap: services.clone(),
        live: services.clone(),
        workbench: services.clone(),
        admin: services.clone(),
        account: services.clone(),
        mcp: services,
    };

    let app = build_router(state);
    let listener = TcpListener::bind(cli.listen)
        .await
        .expect("failed to bind listen address");
    info!(listen = %cli.listen, "pm-server listening");

    axum::serve(listener, app)
        .with_graceful_shutdown(shutdown_signal())
        .await
        .expect("server exited unexpectedly");
}
