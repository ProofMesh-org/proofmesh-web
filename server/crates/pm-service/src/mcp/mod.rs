//! JSON-RPC 2.0 MCP forwarding service preserving tool-level isError semantics.

use crate::session::SessionService;
use crate::McpService;
use async_trait::async_trait;
use pm_data::HostGateway;
use pm_model::{AuthIdentity, DomainError, McpRequest, McpResponse};
use std::sync::Arc;

pub struct DefaultMcpService {
    gateway: Arc<dyn HostGateway>,
}

impl DefaultMcpService {
    pub fn new(gateway: Arc<dyn HostGateway>) -> Self {
        Self { gateway }
    }
}

#[async_trait]
impl McpService for DefaultMcpService {
    async fn call(
        &self,
        auth: &AuthIdentity,
        request: McpRequest,
    ) -> Result<McpResponse, DomainError> {
        let auth = SessionService::normalize(auth);
        if request.jsonrpc != "2.0" || request.method.trim().is_empty() {
            return Err(DomainError::BadRequest(
                "expected JSON-RPC 2.0 request with non-empty method".into(),
            ));
        }
        let body =
            serde_json::to_value(&request).map_err(|err| DomainError::Internal(err.to_string()))?;
        let raw = self
            .gateway
            .forward_post("/mcp", &auth, body)
            .await
            .map_err(DomainError::from)?;
        serde_json::from_value(raw)
            .map_err(|err| DomainError::Internal(format!("invalid MCP response shape: {err}")))
    }
}
