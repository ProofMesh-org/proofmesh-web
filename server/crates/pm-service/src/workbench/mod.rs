//! Task workbench, queue, node actions, notes, and proposal review service.

use crate::session::SessionService;
use crate::WorkbenchService;
use async_trait::async_trait;
use pm_data::HostGateway;
use pm_model::{AuthIdentity, DomainError, TaskListItem};
use serde_json::{json, Value};
use std::sync::Arc;

const MAX_NOTE_BYTES: usize = 2048;
const MAX_GUIDANCE_BYTES: usize = 4096;

pub struct DefaultWorkbenchService {
    gateway: Arc<dyn HostGateway>,
}

impl DefaultWorkbenchService {
    pub fn new(gateway: Arc<dyn HostGateway>) -> Self {
        Self { gateway }
    }

    pub async fn post_note(
        &self,
        auth: &AuthIdentity,
        task_id: &str,
        kind: &str,
        node_id: Option<&str>,
        content: &str,
    ) -> Result<Value, DomainError> {
        let auth = SessionService::normalize(auth);
        SessionService::require_credentials(&auth)?;
        let trimmed = content.trim();
        if trimmed.is_empty() || content.len() > MAX_NOTE_BYTES {
            return Err(DomainError::BadRequest(format!(
                "note content must be 1..={MAX_NOTE_BYTES} UTF-8 bytes"
            )));
        }
        let path = format!("/api/tasks/{}/notes", url_encode(task_id));
        self.gateway
            .forward_post(
                &path,
                &auth,
                json!({
                    "kind": kind,
                    "node_id": node_id,
                    "content": content,
                }),
            )
            .await
            .map_err(DomainError::from)
    }

    pub async fn update_guidance(
        &self,
        auth: &AuthIdentity,
        task_id: &str,
        node_id: &str,
        guidance: &str,
    ) -> Result<Value, DomainError> {
        let auth = SessionService::normalize(auth);
        SessionService::require_credentials(&auth)?;
        if guidance.len() > MAX_GUIDANCE_BYTES {
            return Err(DomainError::BadRequest(format!(
                "guidance must not exceed {MAX_GUIDANCE_BYTES} UTF-8 bytes"
            )));
        }
        let path = format!(
            "/api/tasks/{}/nodes/{}/guidance",
            url_encode(task_id),
            url_encode(node_id)
        );
        self.gateway
            .forward_post(&path, &auth, json!({ "guidance": guidance }))
            .await
            .map_err(DomainError::from)
    }

    pub async fn review_proposal(
        &self,
        auth: &AuthIdentity,
        task_id: &str,
        proposal_id: &str,
        body: Value,
    ) -> Result<Value, DomainError> {
        let auth = SessionService::normalize(auth);
        SessionService::require_credentials(&auth)?;
        let path = format!(
            "/api/tasks/{}/proposals/{}/review",
            url_encode(task_id),
            url_encode(proposal_id)
        );
        self.gateway
            .forward_post(&path, &auth, body)
            .await
            .map_err(DomainError::from)
    }
}

#[async_trait]
impl WorkbenchService for DefaultWorkbenchService {
    async fn list_tasks(&self, auth: &AuthIdentity) -> Result<Vec<TaskListItem>, DomainError> {
        let auth = SessionService::normalize(auth);
        self.gateway.tasks(&auth).await.map_err(DomainError::from)
    }

    async fn task_detail(&self, auth: &AuthIdentity, task_id: &str) -> Result<Value, DomainError> {
        let auth = SessionService::normalize(auth);
        let path = format!("/api/tasks/{}", url_encode(task_id));
        self.gateway
            .forward_get(&path, &auth, None)
            .await
            .map_err(DomainError::from)
    }

    async fn dispatch_queue(
        &self,
        auth: &AuthIdentity,
        model_id: Option<&str>,
        ready_only: bool,
    ) -> Result<Value, DomainError> {
        let auth = SessionService::normalize(auth);
        let model = model_id
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("unknown");
        let mut path = format!("/api/dispatch/queue?model_id={}", url_encode(model));
        if ready_only {
            path.push_str("&ready_only=true");
        }
        self.gateway
            .forward_get(&path, &auth, None)
            .await
            .map_err(DomainError::from)
    }
}

fn url_encode(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for byte in value.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(char::from(byte));
            }
            _ => out.push_str(&format!("%{byte:02X}")),
        }
    }
    out
}
