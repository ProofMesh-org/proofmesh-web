//! Shared domain models, Host contract DTO skeletons, and layered errors.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;
use thiserror::Error;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AuthIdentity {
    pub bearer_token: Option<String>,
    pub github_cookie: Option<String>,
    pub member_id: Option<String>,
    pub roles: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct BootstrapPayload {
    pub github_enabled: bool,
    pub github_username: Option<String>,
    pub github_bound: bool,
    pub installer_origin: Option<String>,
    pub remote_verifier: bool,
    pub tokenless_workbench: bool,
    pub metacognition: bool,
    pub admin_credential_configured: bool,
    pub version: Option<String>,
    pub model_catalog: Option<ModelCatalogResponse>,
    pub client_adapters: Option<Value>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct HostHealth {
    pub ok: bool,
    pub backend: String,
    pub version: String,
    pub tools_fingerprint: String,
    pub l1_sandbox: String,
    pub unsafe_host_l1: Option<bool>,
    pub verifier_mode: String,
    pub role: String,
    pub roles: Vec<String>,
    pub member_id: Option<String>,
    pub allow_agent_approve_replan: Option<bool>,
    pub allow_planner_adopt: Option<bool>,
    pub planner_configures_exploration: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct GithubSession {
    pub login: Option<String>,
    pub bound: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SiteNotice {
    pub id: Option<Value>,
    pub body: String,
    pub level: Option<String>,
    pub audience: Option<String>,
    pub public: Option<bool>,
    pub created_at: Option<i64>,
    pub expires_at: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SiteNoticesResponse {
    pub notices: Vec<SiteNotice>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ModelTierGroup {
    pub models: Option<Vec<String>>,
    pub label: Option<String>,
    pub description: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ModelClassification {
    pub model_id: String,
    pub tier: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ModelCatalogResponse {
    pub tiers: BTreeMap<String, ModelTierGroup>,
    pub sources: Option<Vec<String>>,
    pub labels: Option<BTreeMap<String, String>>,
    pub descriptions: Option<BTreeMap<String, String>>,
    pub classification: Option<ModelClassification>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TaskListItem {
    pub task_id: String,
    pub module_name: String,
    pub owner_planner: Option<String>,
    pub status: Option<String>,
    pub dispatch_enabled: Option<Value>,
    pub solvability: Option<Value>,
    pub solvability_tags: Option<Vec<String>>,
    pub counts: Option<BTreeMap<String, u64>>,
    pub paused_count: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct InviteRecord {
    pub invite_id: Option<String>,
    pub id: Option<String>,
    pub role: String,
    pub roles: Option<Vec<String>>,
    pub max_uses: Option<u64>,
    pub uses: Option<u64>,
    pub remaining: Option<u64>,
    pub expires_at: Option<i64>,
    pub note: Option<String>,
    pub created_at: Option<i64>,
    pub issuer: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TokenRecord {
    pub token_id: Option<String>,
    pub id: Option<String>,
    pub member_id: String,
    pub role: String,
    pub roles: Option<Vec<String>>,
    pub trusted: Option<bool>,
    pub created_at: Option<i64>,
    pub revoked_at: Option<i64>,
    pub fingerprint: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RedeemResponse {
    pub token: String,
    pub member_id: String,
    pub role: String,
    pub roles: Vec<String>,
    pub invite: Option<InviteRecord>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct McpRequest {
    pub jsonrpc: String,
    pub id: Value,
    pub method: String,
    pub params: Option<Value>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct McpResponse {
    pub jsonrpc: String,
    pub id: Value,
    pub result: Option<Value>,
    pub error: Option<Value>,
}

#[derive(Debug, Error, Clone, PartialEq, Eq)]
pub enum DataError {
    #[error("unauthorized: {0}")]
    Unauthorized(String),
    #[error("forbidden: {0}")]
    Forbidden(String),
    #[error("not found: {0}")]
    NotFound(String),
    #[error("conflict: {0}")]
    Conflict(String),
    #[error("rate limited: {0}")]
    RateLimited(String),
    #[error("reload pending: {0}")]
    ReloadPending(String),
    #[error("upstream timeout: {0}")]
    UpstreamTimeout(String),
    #[error("upstream unavailable: {0}")]
    UpstreamUnavailable(String),
    #[error("invalid upstream response: {0}")]
    InvalidResponse(String),
    #[error("internal data error: {0}")]
    Internal(String),
}

#[derive(Debug, Error, Clone, PartialEq, Eq)]
pub enum DomainError {
    #[error("unauthorized: {0}")]
    Unauthorized(String),
    #[error("forbidden: {0}")]
    Forbidden(String),
    #[error("not found: {0}")]
    NotFound(String),
    #[error("bad request: {0}")]
    BadRequest(String),
    #[error("conflict: {0}")]
    Conflict(String),
    #[error("rate limited: {0}")]
    RateLimited(String),
    #[error("reload pending: {0}")]
    ReloadPending(String),
    #[error("service unavailable: {0}")]
    ServiceUnavailable(String),
    #[error("internal error: {0}")]
    Internal(String),
}

impl From<DataError> for DomainError {
    fn from(value: DataError) -> Self {
        match value {
            DataError::Unauthorized(msg) => Self::Unauthorized(msg),
            DataError::Forbidden(msg) => Self::Forbidden(msg),
            DataError::NotFound(msg) => Self::NotFound(msg),
            DataError::Conflict(msg) => Self::Conflict(msg),
            DataError::RateLimited(msg) => Self::RateLimited(msg),
            DataError::ReloadPending(msg) => Self::ReloadPending(msg),
            DataError::UpstreamUnavailable(msg) => Self::ServiceUnavailable(msg),
            DataError::UpstreamTimeout(msg)
            | DataError::InvalidResponse(msg)
            | DataError::Internal(msg) => Self::Internal(msg),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn data_error_maps_to_domain_error() {
        assert_eq!(
            DomainError::from(DataError::ReloadPending("pending".into())),
            DomainError::ReloadPending("pending".into())
        );
        assert_eq!(
            DomainError::from(DataError::UpstreamUnavailable("down".into())),
            DomainError::ServiceUnavailable("down".into())
        );
        assert_eq!(
            DomainError::from(DataError::Unauthorized("bad token".into())),
            DomainError::Unauthorized("bad token".into())
        );
    }
}
