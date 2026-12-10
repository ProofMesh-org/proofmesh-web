//! Axum HTTP/SPA router layer, error mapping, and handler entry points.

use axum::{
    extract::State,
    http::StatusCode,
    response::{IntoResponse, Response},
    routing::get,
    Json, Router,
};
use pm_model::{AuthIdentity, DomainError};
use pm_service::{
    AccountService, AdminService, BootstrapService, LiveService, McpService, WorkbenchService,
};
use serde::Serialize;
use serde_json::json;
use std::sync::Arc;

#[derive(Clone)]
pub struct AppState {
    pub bootstrap: Arc<dyn BootstrapService>,
    pub live: Arc<dyn LiveService>,
    pub workbench: Arc<dyn WorkbenchService>,
    pub admin: Arc<dyn AdminService>,
    pub account: Arc<dyn AccountService>,
    pub mcp: Arc<dyn McpService>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AuthExtractor(pub AuthIdentity);

#[derive(Debug, Serialize)]
pub struct ApiErrorResponse {
    pub error: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reload_status: Option<String>,
}

#[derive(Debug)]
pub struct HttpError(pub DomainError);

impl From<DomainError> for HttpError {
    fn from(value: DomainError) -> Self {
        Self(value)
    }
}

impl IntoResponse for HttpError {
    fn into_response(self) -> Response {
        let (status, error, reload_status) = match self.0 {
            DomainError::Unauthorized(msg) => (StatusCode::UNAUTHORIZED, msg, None),
            DomainError::Forbidden(msg) => (StatusCode::FORBIDDEN, msg, None),
            DomainError::NotFound(msg) => (StatusCode::NOT_FOUND, msg, None),
            DomainError::BadRequest(msg) => (StatusCode::BAD_REQUEST, msg, None),
            DomainError::Conflict(msg) => (StatusCode::CONFLICT, msg, None),
            DomainError::RateLimited(msg) => (StatusCode::TOO_MANY_REQUESTS, msg, None),
            DomainError::ReloadPending(msg) => (
                StatusCode::SERVICE_UNAVAILABLE,
                msg,
                Some("pending".to_string()),
            ),
            DomainError::ServiceUnavailable(msg) => (StatusCode::SERVICE_UNAVAILABLE, msg, None),
            DomainError::Internal(msg) => (StatusCode::INTERNAL_SERVER_ERROR, msg, None),
        };
        (
            status,
            Json(ApiErrorResponse {
                error,
                reload_status,
            }),
        )
            .into_response()
    }
}

async fn healthz() -> impl IntoResponse {
    (StatusCode::OK, Json(json!({ "ok": true })))
}

async fn bootstrap_handler(State(state): State<AppState>) -> Result<impl IntoResponse, HttpError> {
    let identity = AuthIdentity {
        bearer_token: None,
        github_cookie: None,
        member_id: None,
        roles: Vec::new(),
    };
    let payload = state.bootstrap.bootstrap(&identity).await?;
    Ok(Json(payload))
}

pub fn build_router(state: AppState) -> Router {
    Router::new()
        .route("/healthz", get(healthz))
        .route("/api/web/bootstrap", get(bootstrap_handler))
        .with_state(state)
}

#[cfg(test)]
mod tests {
    use super::*;
    use async_trait::async_trait;
    use pm_model::{
        BootstrapPayload, HostHealth, McpRequest, McpResponse, ModelCatalogResponse,
        SiteNoticesResponse, TaskListItem,
    };
    use serde_json::Value;

    struct DummyServices;

    #[async_trait]
    impl BootstrapService for DummyServices {
        async fn bootstrap(&self, _auth: &AuthIdentity) -> Result<BootstrapPayload, DomainError> {
            Err(DomainError::ServiceUnavailable("stub".into()))
        }
        async fn health(&self, _auth: &AuthIdentity) -> Result<HostHealth, DomainError> {
            Err(DomainError::NotFound("stub".into()))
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
            Err(DomainError::NotFound("stub".into()))
        }
    }

    #[async_trait]
    impl LiveService for DummyServices {
        async fn cluster_live(&self, _: &AuthIdentity, _: bool) -> Result<Value, DomainError> {
            Err(DomainError::NotFound("stub".into()))
        }
        async fn leaderboard(&self, _: &AuthIdentity) -> Result<Value, DomainError> {
            Err(DomainError::NotFound("stub".into()))
        }
        async fn verifiers(&self, _: &AuthIdentity) -> Result<Value, DomainError> {
            Err(DomainError::NotFound("stub".into()))
        }
    }

    #[async_trait]
    impl WorkbenchService for DummyServices {
        async fn list_tasks(&self, _: &AuthIdentity) -> Result<Vec<TaskListItem>, DomainError> {
            Ok(Vec::new())
        }
        async fn task_detail(&self, _: &AuthIdentity, _: &str) -> Result<Value, DomainError> {
            Err(DomainError::NotFound("stub".into()))
        }
        async fn dispatch_queue(
            &self,
            _: &AuthIdentity,
            _: Option<&str>,
            _: bool,
        ) -> Result<Value, DomainError> {
            Err(DomainError::NotFound("stub".into()))
        }
    }

    #[async_trait]
    impl AdminService for DummyServices {
        async fn overview(&self, _: &AuthIdentity) -> Result<Value, DomainError> {
            Err(DomainError::Forbidden("stub".into()))
        }
        async fn update_setting(&self, _: &AuthIdentity, _: Value) -> Result<Value, DomainError> {
            Err(DomainError::Forbidden("stub".into()))
        }
    }

    #[async_trait]
    impl AccountService for DummyServices {
        async fn github_session(&self, _: &AuthIdentity) -> Result<Value, DomainError> {
            Err(DomainError::Unauthorized("stub".into()))
        }
        async fn github_account(
            &self,
            _: &AuthIdentity,
            _: Option<Value>,
        ) -> Result<Value, DomainError> {
            Err(DomainError::Unauthorized("stub".into()))
        }
        async fn my_agents(&self, _: &AuthIdentity, _: bool) -> Result<Value, DomainError> {
            Err(DomainError::Unauthorized("stub".into()))
        }
    }

    #[async_trait]
    impl McpService for DummyServices {
        async fn call(&self, _: &AuthIdentity, _: McpRequest) -> Result<McpResponse, DomainError> {
            Err(DomainError::Unauthorized("stub".into()))
        }
    }

    #[test]
    fn maps_domain_error_to_http_status() {
        let resp = HttpError(DomainError::Unauthorized("missing token".into())).into_response();
        assert_eq!(resp.status(), StatusCode::UNAUTHORIZED);

        let resp = HttpError(DomainError::ReloadPending("reloading".into())).into_response();
        assert_eq!(resp.status(), StatusCode::SERVICE_UNAVAILABLE);

        let resp = HttpError(DomainError::ServiceUnavailable("unwired".into())).into_response();
        assert_eq!(resp.status(), StatusCode::SERVICE_UNAVAILABLE);
    }

    #[tokio::test]
    async fn unwired_bootstrap_returns_503() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let svc = Arc::new(DummyServices);
        let router = build_router(AppState {
            bootstrap: svc.clone(),
            live: svc.clone(),
            workbench: svc.clone(),
            admin: svc.clone(),
            account: svc.clone(),
            mcp: svc,
        });
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind");
        let addr = listener.local_addr().expect("addr");
        let server = tokio::spawn(async move {
            let _ = axum::serve(listener, router).await;
        });

        let mut stream = tokio::net::TcpStream::connect(addr).await.expect("connect");
        stream
            .write_all(
                b"GET /api/web/bootstrap HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n",
            )
            .await
            .expect("write");
        let mut buf = String::new();
        stream.read_to_string(&mut buf).await.expect("read");
        server.abort();

        assert!(buf.starts_with("HTTP/1.1 503 Service Unavailable"), "{buf}");
        assert!(!buf.contains("reload_status"), "{buf}");
    }

    #[test]
    fn builds_router_with_state() {
        let svc = Arc::new(DummyServices);
        let _router = build_router(AppState {
            bootstrap: svc.clone(),
            live: svc.clone(),
            workbench: svc.clone(),
            admin: svc.clone(),
            account: svc.clone(),
            mcp: svc,
        });
    }

    #[tokio::test]
    async fn healthz_returns_200_ok() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let svc = Arc::new(DummyServices);
        let router = build_router(AppState {
            bootstrap: svc.clone(),
            live: svc.clone(),
            workbench: svc.clone(),
            admin: svc.clone(),
            account: svc.clone(),
            mcp: svc,
        });
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind");
        let addr = listener.local_addr().expect("addr");
        let server = tokio::spawn(async move {
            let _ = axum::serve(listener, router).await;
        });

        let mut stream = tokio::net::TcpStream::connect(addr).await.expect("connect");
        stream
            .write_all(b"GET /healthz HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n")
            .await
            .expect("write");
        let mut buf = String::new();
        stream.read_to_string(&mut buf).await.expect("read");
        server.abort();

        assert!(buf.starts_with("HTTP/1.1 200 OK"), "{buf}");
        assert!(buf.contains("{\"ok\":true}"), "{buf}");
    }
}
