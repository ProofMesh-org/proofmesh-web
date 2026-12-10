//! GitHub account center, invite redemption, and parallel Prover agent service.

use crate::session::SessionService;
use crate::AccountService;
use async_trait::async_trait;
use pm_data::HostGateway;
use pm_model::{AuthIdentity, DomainError};
use serde_json::{json, Value};
use std::sync::Arc;

pub struct DefaultAccountService {
    gateway: Arc<dyn HostGateway>,
}

impl DefaultAccountService {
    pub fn new(gateway: Arc<dyn HostGateway>) -> Self {
        Self { gateway }
    }

    pub async fn set_agents(&self, auth: &AuthIdentity, body: Value) -> Result<Value, DomainError> {
        let auth = SessionService::normalize(auth);
        SessionService::require_credentials(&auth)?;
        self.gateway
            .forward_post("/api/me/agents", &auth, body)
            .await
            .map_err(DomainError::from)
    }

    pub async fn revoke_agent_access(
        &self,
        auth: &AuthIdentity,
        body: Value,
    ) -> Result<Value, DomainError> {
        let auth = SessionService::normalize(auth);
        SessionService::require_credentials(&auth)?;
        self.gateway
            .forward_post("/api/me/agents/revoke", &auth, body)
            .await
            .map_err(DomainError::from)
    }

    pub async fn logout_github(&self, auth: &AuthIdentity) -> Result<Value, DomainError> {
        let auth = SessionService::normalize(auth);
        self.gateway
            .forward_post("/auth/github/logout", &auth, json!({}))
            .await
            .map_err(DomainError::from)
    }
}

#[async_trait]
impl AccountService for DefaultAccountService {
    async fn github_session(&self, auth: &AuthIdentity) -> Result<Value, DomainError> {
        let auth = SessionService::normalize(auth);
        let session = self
            .gateway
            .github_session(&auth)
            .await
            .map_err(DomainError::from)?;
        serde_json::to_value(session).map_err(|err| DomainError::Internal(err.to_string()))
    }

    async fn github_account(
        &self,
        auth: &AuthIdentity,
        body: Option<Value>,
    ) -> Result<Value, DomainError> {
        let auth = SessionService::normalize(auth);
        match body {
            Some(payload) => self
                .gateway
                .forward_post("/auth/github/account", &auth, payload)
                .await
                .map_err(DomainError::from),
            None => self
                .gateway
                .forward_get("/auth/github/account", &auth, None)
                .await
                .map_err(DomainError::from),
        }
    }

    async fn my_agents(&self, auth: &AuthIdentity, activity: bool) -> Result<Value, DomainError> {
        let auth = SessionService::normalize(auth);
        SessionService::require_credentials(&auth)?;
        let path = if activity {
            "/api/me/agents?activity=1"
        } else {
            "/api/me/agents"
        };
        self.gateway
            .forward_get(path, &auth, None)
            .await
            .map_err(DomainError::from)
    }
}
