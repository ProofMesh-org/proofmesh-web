//! Axum HTTP/SPA router layer, middleware stack, extractors, and error mapping.

pub mod error;
pub mod extract;
pub mod middleware;
pub mod routes;

pub use error::{ApiErrorResponse, HttpError};
pub use extract::{AuthContext, AuthExtractor, ProxyHeaders};
pub use routes::{PassthroughProxy, RawProxyResponse, RouterOptions, SpaAsset, SpaAssetProvider};

use axum::{extract::DefaultBodyLimit, middleware as axum_mw, Router};
use pm_service::{
    AccountService, AdminService, BootstrapService, LiveService, McpService, WorkbenchService,
};
use routes::RouterState;
use std::sync::Arc;
use tower_http::compression::CompressionLayer;

const MAX_BODY_BYTES: usize = 16 * 1024 * 1024;

#[derive(Clone)]
pub struct AppState {
    pub bootstrap: Arc<dyn BootstrapService>,
    pub live: Arc<dyn LiveService>,
    pub workbench: Arc<dyn WorkbenchService>,
    pub admin: Arc<dyn AdminService>,
    pub account: Arc<dyn AccountService>,
    pub mcp: Arc<dyn McpService>,
}

pub fn build_router(state: AppState) -> Router {
    build_router_with_options(state, RouterOptions::default())
}

pub fn build_router_with_options(state: AppState, options: RouterOptions) -> Router {
    let router_state = RouterState {
        app: state,
        spa: options.spa,
        proxy: options.proxy,
        service_version: options
            .service_version
            .unwrap_or_else(|| env!("CARGO_PKG_VERSION").to_string()),
    };

    Router::new()
        .merge(routes::health::router())
        .merge(routes::api::router())
        .merge(routes::auth::router())
        .merge(routes::mcp::router())
        .merge(routes::artifacts::router())
        .merge(routes::spa::router())
        .layer(CompressionLayer::new())
        .layer(DefaultBodyLimit::max(MAX_BODY_BYTES))
        .layer(axum_mw::from_fn(middleware::request_context_middleware))
        .with_state(router_state)
}

#[cfg(test)]
mod tests {
    use super::*;
    use async_trait::async_trait;
    use axum::body::Body;
    use axum::http::{header, Request, StatusCode};
    use axum::response::IntoResponse;
    use http_body_util::BodyExt;
    use pm_model::{
        AuthIdentity, BootstrapPayload, DomainError, HostHealth, McpRequest, McpResponse,
        ModelCatalogResponse, SiteNoticesResponse, TaskListItem,
    };
    use serde_json::{json, Value};
    use tower::ServiceExt;

    struct DummyServices;

    #[async_trait]
    impl BootstrapService for DummyServices {
        async fn bootstrap(&self, _auth: &AuthIdentity) -> Result<BootstrapPayload, DomainError> {
            Err(DomainError::ServiceUnavailable("stub".into()))
        }
        async fn health(&self, auth: &AuthIdentity) -> Result<HostHealth, DomainError> {
            if auth.bearer_token.as_deref() != Some("tok-1") {
                return Err(DomainError::Unauthorized("missing token".into()));
            }
            Ok(HostHealth {
                ok: true,
                backend: "mock".into(),
                version: "3.0.0-test".into(),
                tools_fingerprint: "fp".into(),
                l1_sandbox: "none".into(),
                unsafe_host_l1: Some(false),
                verifier_mode: "remote".into(),
                role: "prover".into(),
                roles: vec!["prover".into()],
                member_id: Some("bob".into()),
                allow_agent_approve_replan: Some(true),
                allow_planner_adopt: Some(true),
                planner_configures_exploration: Some(true),
            })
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
            Ok(json!({"ok": true}))
        }
        async fn leaderboard(&self, _: &AuthIdentity) -> Result<Value, DomainError> {
            Ok(json!({"members": []}))
        }
        async fn verifiers(&self, _: &AuthIdentity) -> Result<Value, DomainError> {
            Ok(json!({"workers": []}))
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
            Ok(json!({"queue": []}))
        }
    }

    #[async_trait]
    impl AdminService for DummyServices {
        async fn overview(&self, _: &AuthIdentity) -> Result<Value, DomainError> {
            Err(DomainError::Forbidden("stub".into()))
        }
        async fn update_setting(&self, _: &AuthIdentity, _: Value) -> Result<Value, DomainError> {
            Err(DomainError::Conflict("stale expected".into()))
        }
    }

    #[async_trait]
    impl AccountService for DummyServices {
        async fn github_session(&self, _: &AuthIdentity) -> Result<Value, DomainError> {
            Ok(json!({"login": null, "bound": false}))
        }
        async fn github_account(
            &self,
            _: &AuthIdentity,
            _: Option<Value>,
        ) -> Result<Value, DomainError> {
            Err(DomainError::Unauthorized("stub".into()))
        }
        async fn my_agents(&self, _: &AuthIdentity, _: bool) -> Result<Value, DomainError> {
            Ok(json!({"agents": []}))
        }
    }

    #[async_trait]
    impl McpService for DummyServices {
        async fn call(
            &self,
            _: &AuthIdentity,
            req: McpRequest,
        ) -> Result<McpResponse, DomainError> {
            Ok(McpResponse {
                jsonrpc: "2.0".into(),
                id: req.id,
                result: Some(json!({"ok": true})),
                error: None,
            })
        }
    }

    struct DummySpa;

    #[async_trait]
    impl SpaAssetProvider for DummySpa {
        async fn load_asset(&self, relative_path: &str) -> Result<Option<SpaAsset>, DomainError> {
            if relative_path == "assets/index-abc.js" {
                return Ok(Some(SpaAsset {
                    bytes: b"console.log('ok');".to_vec(),
                    content_type: "application/javascript; charset=utf-8".into(),
                    cache_control: "public, max-age=31536000, immutable".into(),
                }));
            }
            Ok(None)
        }
        async fn load_index(&self) -> Result<SpaAsset, DomainError> {
            Ok(SpaAsset {
                bytes: b"<!doctype html><div id=\"root\"></div>".to_vec(),
                content_type: "text/html; charset=utf-8".into(),
                cache_control: "no-store".into(),
            })
        }
        async fn load_release_sha(&self) -> Result<Option<String>, DomainError> {
            Ok(Some("deadbeef".into()))
        }
    }

    struct DummyProxy;

    #[async_trait]
    impl PassthroughProxy for DummyProxy {
        async fn get_raw(
            &self,
            path_and_query: &str,
            _auth: &AuthIdentity,
            _headers: &ProxyHeaders,
        ) -> Result<RawProxyResponse, DomainError> {
            if path_and_query == "/auth/github/start" {
                return Ok(RawProxyResponse {
                    status: 302,
                    etag: None,
                    content_type: None,
                    location: Some("https://github.com/login/oauth/authorize".into()),
                    set_cookies: vec!["pm_state=xyz; HttpOnly".into()],
                    body: Vec::new(),
                });
            }
            Ok(RawProxyResponse {
                status: 200,
                etag: None,
                content_type: Some("text/plain; charset=utf-8".into()),
                location: None,
                set_cookies: Vec::new(),
                body: b"#!/bin/sh\n".to_vec(),
            })
        }
        async fn post_raw(
            &self,
            _path_and_query: &str,
            _auth: &AuthIdentity,
            _body: Vec<u8>,
            _content_type: &str,
            _headers: &ProxyHeaders,
        ) -> Result<RawProxyResponse, DomainError> {
            Ok(RawProxyResponse {
                status: 200,
                etag: None,
                content_type: Some("application/json".into()),
                location: None,
                set_cookies: Vec::new(),
                body: br#"{"ok":true}"#.to_vec(),
            })
        }
    }

    fn make_router() -> Router {
        let svc = Arc::new(DummyServices);
        build_router_with_options(
            AppState {
                bootstrap: svc.clone(),
                live: svc.clone(),
                workbench: svc.clone(),
                admin: svc.clone(),
                account: svc.clone(),
                mcp: svc,
            },
            RouterOptions {
                spa: Some(Arc::new(DummySpa)),
                proxy: Some(Arc::new(DummyProxy)),
                service_version: Some("0.1.0-test".into()),
            },
        )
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
    async fn oneshot_routes_cover_spa_cache_dotfiles_auth_and_errors() {
        let app = make_router();

        // 1. /healthz returns 200 + release_sha + security headers + x-request-id
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/healthz")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        assert_eq!(
            res.headers().get("x-content-type-options").unwrap(),
            "nosniff"
        );
        assert_eq!(res.headers().get("referrer-policy").unwrap(), "same-origin");
        assert!(res.headers().get("x-request-id").is_some());
        let body = res.into_body().collect().await.unwrap().to_bytes();
        let json: Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(json["release_sha"], "deadbeef");

        // 2. SPA entry routes return index.html with no-store
        for path in ["/", "/live", "/account", "/join/form"] {
            let res = app
                .clone()
                .oneshot(Request::builder().uri(path).body(Body::empty()).unwrap())
                .await
                .unwrap();
            assert_eq!(res.status(), StatusCode::OK, "path {path}");
            assert_eq!(
                res.headers().get(header::CACHE_CONTROL).unwrap(),
                "no-store"
            );
        }

        // 3. Hashed assets immutable & dotfile 404
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/assets/index-abc.js")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        assert_eq!(
            res.headers().get(header::CACHE_CONTROL).unwrap(),
            "public, max-age=31536000, immutable"
        );

        let res = app
            .clone()
            .oneshot(Request::builder().uri("/.env").body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::NOT_FOUND);

        // 4. Bearer auth extraction + 401/503 error shapes
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/health")
                    .header(header::AUTHORIZATION, "Bearer tok-1")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::OK);

        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/web/bootstrap")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::SERVICE_UNAVAILABLE);

        // 5. OAuth 302 redirect & Set-Cookie passthrough + /install.sh
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/auth/github/start")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::FOUND);
        assert_eq!(
            res.headers().get(header::LOCATION).unwrap(),
            "https://github.com/login/oauth/authorize"
        );
        assert!(res.headers().get(header::SET_COOKIE).is_some());

        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/install.sh")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::OK);

        // 6. 409 Conflict JSON shape & POST /mcp forwarding
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/admin/settings")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        r#"{"key":"max_concurrency","expected":1,"value":2}"#,
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::CONFLICT);
        let body = res.into_body().collect().await.unwrap().to_bytes();
        let err_json: Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(err_json["error"], "stale expected");

        let res = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/mcp")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        r#"{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{}}"#,
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::OK);
    }
}
