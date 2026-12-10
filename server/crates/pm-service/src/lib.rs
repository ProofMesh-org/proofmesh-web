//! Domain service layer traits for ProofMesh Web BFF.

use async_trait::async_trait;
use pm_data::{AssetStore, ConfigStore, HostGateway};
use pm_model::{
    AuthIdentity, BootstrapPayload, DomainError, HostHealth, McpRequest, McpResponse,
    ModelCatalogResponse, SiteNoticesResponse, TaskListItem,
};
use serde_json::Value;
use std::sync::Arc;

/// Dependency-inverted data repositories injected into service implementations.
#[derive(Clone)]
pub struct ServiceDependencies {
    pub gateway: Arc<dyn HostGateway>,
    pub assets: Arc<dyn AssetStore>,
    pub config: Arc<dyn ConfigStore>,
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
