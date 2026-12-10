//! Data access layer traits and raw gateway/store abstractions.

use async_trait::async_trait;
use pm_model::{
    AuthIdentity, DataError, GithubSession, HostHealth, ModelCatalogResponse, SiteNoticesResponse,
    TaskListItem,
};
use serde_json::Value;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StaticAsset {
    pub bytes: Vec<u8>,
    pub content_type: String,
    pub cache_control: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RuntimeConfig {
    pub upstream_host: String,
    pub dist_dir: String,
    pub github_enabled: bool,
    pub installer_origin: Option<String>,
    pub remote_verifier: bool,
    pub tokenless_workbench: bool,
    pub metacognition: bool,
    pub admin_credential_configured: bool,
}

#[async_trait]
pub trait HostGateway: Send + Sync {
    async fn health(&self, auth: &AuthIdentity) -> Result<HostHealth, DataError>;
    async fn site_notices(&self) -> Result<SiteNoticesResponse, DataError>;
    async fn cluster_live(
        &self,
        auth: &AuthIdentity,
        public_view: bool,
    ) -> Result<Value, DataError>;
    async fn model_tiers(&self, model_id: Option<&str>) -> Result<ModelCatalogResponse, DataError>;
    async fn tasks(&self, auth: &AuthIdentity) -> Result<Vec<TaskListItem>, DataError>;
    async fn github_session(&self, auth: &AuthIdentity) -> Result<GithubSession, DataError>;
    async fn forward_get(
        &self,
        path_and_query: &str,
        auth: &AuthIdentity,
        if_none_match: Option<&str>,
    ) -> Result<Value, DataError>;
    async fn forward_post(
        &self,
        path_and_query: &str,
        auth: &AuthIdentity,
        body: Value,
    ) -> Result<Value, DataError>;
}

#[async_trait]
pub trait AssetStore: Send + Sync {
    async fn load_asset(&self, relative_path: &str) -> Result<Option<StaticAsset>, DataError>;
    async fn load_index(&self) -> Result<StaticAsset, DataError>;
    async fn load_release_sha(&self) -> Result<Option<String>, DataError>;
}

pub trait ConfigStore: Send + Sync {
    fn runtime_config(&self) -> &RuntimeConfig;
}
