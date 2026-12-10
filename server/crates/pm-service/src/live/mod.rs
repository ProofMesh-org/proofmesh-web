//! Cluster live observatory, leaderboard, and verifier pool domain service.

use crate::session::SessionService;
use crate::LiveService;
use async_trait::async_trait;
use pm_data::HostGateway;
use pm_model::{AuthIdentity, DomainError};
use serde_json::Value;
use std::sync::Arc;

pub struct DefaultLiveService {
    gateway: Arc<dyn HostGateway>,
}

impl DefaultLiveService {
    pub fn new(gateway: Arc<dyn HostGateway>) -> Self {
        Self { gateway }
    }
}

#[async_trait]
impl LiveService for DefaultLiveService {
    async fn cluster_live(
        &self,
        auth: &AuthIdentity,
        public_view: bool,
    ) -> Result<Value, DomainError> {
        let auth = SessionService::normalize(auth);
        if !public_view {
            SessionService::require_credentials(&auth)?;
        }
        self.gateway
            .cluster_live(&auth, public_view)
            .await
            .map_err(DomainError::from)
    }

    async fn leaderboard(&self, auth: &AuthIdentity) -> Result<Value, DomainError> {
        let auth = SessionService::normalize(auth);
        self.gateway
            .forward_get("/api/leaderboard", &auth, None)
            .await
            .map_err(DomainError::from)
    }

    async fn verifiers(&self, auth: &AuthIdentity) -> Result<Value, DomainError> {
        let auth = SessionService::normalize(auth);
        SessionService::require_credentials(&auth)?;
        self.gateway
            .forward_get("/api/verifiers", &auth, None)
            .await
            .map_err(DomainError::from)
    }
}
