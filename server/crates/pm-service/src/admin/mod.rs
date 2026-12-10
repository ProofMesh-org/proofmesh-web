//! Admin console, settings CAS conflict passthrough, invites, tokens, and notices service.

use crate::session::SessionService;
use crate::AdminService;
use async_trait::async_trait;
use pm_data::HostGateway;
use pm_model::{AuthIdentity, DomainError};
use serde_json::{json, Value};
use std::sync::Arc;

pub struct DefaultAdminService {
    gateway: Arc<dyn HostGateway>,
}

impl DefaultAdminService {
    pub fn new(gateway: Arc<dyn HostGateway>) -> Self {
        Self { gateway }
    }

    pub async fn create_invite(
        &self,
        auth: &AuthIdentity,
        body: Value,
    ) -> Result<Value, DomainError> {
        let auth = SessionService::normalize(auth);
        SessionService::require_any_role(&auth, &["admin"])?;
        self.gateway
            .forward_post("/api/admin/invites", &auth, body)
            .await
            .map_err(DomainError::from)
    }

    pub async fn revoke_invite(
        &self,
        auth: &AuthIdentity,
        invite_id: &str,
    ) -> Result<Value, DomainError> {
        let auth = SessionService::normalize(auth);
        SessionService::require_any_role(&auth, &["admin"])?;
        let path = format!("/api/admin/invites/{invite_id}/revoke");
        self.gateway
            .forward_post(&path, &auth, json!({}))
            .await
            .map_err(DomainError::from)
    }

    pub async fn publish_notice(
        &self,
        auth: &AuthIdentity,
        body: Value,
    ) -> Result<Value, DomainError> {
        let auth = SessionService::normalize(auth);
        SessionService::require_any_role(&auth, &["admin"])?;
        self.gateway
            .forward_post("/api/admin/notices", &auth, body)
            .await
            .map_err(DomainError::from)
    }

    pub async fn reload_configuration(&self, auth: &AuthIdentity) -> Result<Value, DomainError> {
        let auth = SessionService::normalize(auth);
        SessionService::require_any_role(&auth, &["admin"])?;
        self.gateway
            .forward_post("/api/admin/reload", &auth, json!({}))
            .await
            .map_err(DomainError::from)
    }
}

#[async_trait]
impl AdminService for DefaultAdminService {
    async fn overview(&self, auth: &AuthIdentity) -> Result<Value, DomainError> {
        let auth = SessionService::normalize(auth);
        SessionService::require_any_role(&auth, &["admin"])?;
        self.gateway
            .forward_get("/api/admin/overview", &auth, None)
            .await
            .map_err(DomainError::from)
    }

    async fn update_setting(&self, auth: &AuthIdentity, body: Value) -> Result<Value, DomainError> {
        let auth = SessionService::normalize(auth);
        SessionService::require_any_role(&auth, &["admin"])?;
        if !body.is_object() {
            return Err(DomainError::BadRequest(
                "settings payload must be a JSON object".into(),
            ));
        }
        self.gateway
            .forward_post("/api/admin/settings", &auth, body)
            .await
            .map_err(DomainError::from)
    }
}
