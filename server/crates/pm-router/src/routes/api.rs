//! REST API route table delegating strictly to pm-service traits (and proxy fallback).

use crate::error::HttpError;
use crate::extract::{AuthContext, ProxyHeaders};
use crate::routes::{raw_to_response, RouterState};
use axum::{
    body::Bytes,
    extract::{Path, Query, State},
    http::{header, Request, Uri},
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use pm_model::DomainError;
use serde::Deserialize;
use serde_json::Value;

pub(crate) fn router() -> Router<RouterState> {
    Router::new()
        .route("/api/web/bootstrap", get(bootstrap_handler))
        .route("/api/health", get(health_handler))
        .route("/api/site-notices", get(site_notices_handler))
        .route("/api/models/tiers", get(model_tiers_handler))
        .route("/api/cluster/live", get(cluster_live_handler))
        .route("/api/leaderboard", get(leaderboard_handler))
        .route("/api/verifiers", get(verifiers_handler))
        .route("/api/tasks", get(tasks_handler))
        .route("/api/tasks/{task_id}", get(task_detail_handler))
        .route("/api/dispatch/queue", get(dispatch_queue_handler))
        .route("/api/admin/overview", get(admin_overview_handler))
        .route("/api/admin/settings", post(admin_settings_handler))
        .route(
            "/api/me/agents",
            get(me_agents_handler).post(proxy_post_handler),
        )
        .route("/api/runtime", get(proxy_get_handler))
        .route("/api/invites/redeem", post(proxy_post_handler))
        .route("/api/me/agents/{*rest}", post(proxy_post_handler))
        .route(
            "/api/tasks/{task_id}/{*rest}",
            get(proxy_get_handler).post(proxy_post_handler),
        )
        .route(
            "/api/admin/{*rest}",
            get(proxy_get_handler).post(proxy_post_handler),
        )
}

#[derive(Debug, Deserialize)]
struct ModelTiersQuery {
    model_id: Option<String>,
}

#[derive(Debug, Deserialize)]
struct ClusterLiveQuery {
    public: Option<String>,
}

#[derive(Debug, Deserialize)]
struct DispatchQueueQuery {
    model_id: Option<String>,
    ready_only: Option<String>,
}

#[derive(Debug, Deserialize)]
struct AgentsQuery {
    activity: Option<String>,
}

async fn bootstrap_handler(
    State(state): State<RouterState>,
    AuthContext(auth): AuthContext,
) -> Result<impl IntoResponse, HttpError> {
    Ok(Json(state.app.bootstrap.bootstrap(&auth).await?))
}

async fn health_handler(
    State(state): State<RouterState>,
    AuthContext(auth): AuthContext,
) -> Result<impl IntoResponse, HttpError> {
    Ok(Json(state.app.bootstrap.health(&auth).await?))
}

async fn site_notices_handler(
    State(state): State<RouterState>,
) -> Result<impl IntoResponse, HttpError> {
    Ok(Json(state.app.bootstrap.site_notices().await?))
}

async fn model_tiers_handler(
    State(state): State<RouterState>,
    Query(query): Query<ModelTiersQuery>,
) -> Result<impl IntoResponse, HttpError> {
    Ok(Json(
        state
            .app
            .bootstrap
            .model_tiers(query.model_id.as_deref())
            .await?,
    ))
}

async fn cluster_live_handler(
    State(state): State<RouterState>,
    AuthContext(auth): AuthContext,
    Query(query): Query<ClusterLiveQuery>,
) -> Result<impl IntoResponse, HttpError> {
    let public_view = matches!(query.public.as_deref(), Some("1") | Some("true"));
    Ok(Json(state.app.live.cluster_live(&auth, public_view).await?))
}

async fn leaderboard_handler(
    State(state): State<RouterState>,
    AuthContext(auth): AuthContext,
) -> Result<impl IntoResponse, HttpError> {
    Ok(Json(state.app.live.leaderboard(&auth).await?))
}

async fn verifiers_handler(
    State(state): State<RouterState>,
    AuthContext(auth): AuthContext,
) -> Result<impl IntoResponse, HttpError> {
    Ok(Json(state.app.live.verifiers(&auth).await?))
}

async fn tasks_handler(
    State(state): State<RouterState>,
    AuthContext(auth): AuthContext,
) -> Result<impl IntoResponse, HttpError> {
    Ok(Json(state.app.workbench.list_tasks(&auth).await?))
}

async fn task_detail_handler(
    State(state): State<RouterState>,
    AuthContext(auth): AuthContext,
    Path(task_id): Path<String>,
) -> Result<impl IntoResponse, HttpError> {
    Ok(Json(
        state.app.workbench.task_detail(&auth, &task_id).await?,
    ))
}

async fn dispatch_queue_handler(
    State(state): State<RouterState>,
    AuthContext(auth): AuthContext,
    Query(query): Query<DispatchQueueQuery>,
) -> Result<impl IntoResponse, HttpError> {
    let ready_only = matches!(query.ready_only.as_deref(), Some("1") | Some("true"));
    Ok(Json(
        state
            .app
            .workbench
            .dispatch_queue(&auth, query.model_id.as_deref(), ready_only)
            .await?,
    ))
}

async fn admin_overview_handler(
    State(state): State<RouterState>,
    AuthContext(auth): AuthContext,
) -> Result<impl IntoResponse, HttpError> {
    Ok(Json(state.app.admin.overview(&auth).await?))
}

async fn admin_settings_handler(
    State(state): State<RouterState>,
    AuthContext(auth): AuthContext,
    Json(body): Json<Value>,
) -> Result<impl IntoResponse, HttpError> {
    Ok(Json(state.app.admin.update_setting(&auth, body).await?))
}

async fn me_agents_handler(
    State(state): State<RouterState>,
    AuthContext(auth): AuthContext,
    Query(query): Query<AgentsQuery>,
) -> Result<impl IntoResponse, HttpError> {
    let activity = matches!(query.activity.as_deref(), Some("1") | Some("true"));
    Ok(Json(state.app.account.my_agents(&auth, activity).await?))
}

pub(crate) async fn proxy_get_handler(
    State(state): State<RouterState>,
    AuthContext(auth): AuthContext,
    headers: ProxyHeaders,
    uri: Uri,
) -> Result<Response, HttpError> {
    let Some(proxy) = state.proxy.as_ref() else {
        return Err(HttpError(DomainError::ServiceUnavailable(
            "upstream proxy not wired".into(),
        )));
    };
    let path_and_query = uri
        .path_and_query()
        .map(|pq| pq.as_str())
        .unwrap_or_else(|| uri.path());
    let raw = proxy.get_raw(path_and_query, &auth, &headers).await?;
    Ok(raw_to_response(raw))
}

pub(crate) async fn proxy_post_handler(
    State(state): State<RouterState>,
    AuthContext(auth): AuthContext,
    headers: ProxyHeaders,
    req: Request<axum::body::Body>,
) -> Result<Response, HttpError> {
    let Some(proxy) = state.proxy.as_ref() else {
        return Err(HttpError(DomainError::ServiceUnavailable(
            "upstream proxy not wired".into(),
        )));
    };
    let path_and_query = req
        .uri()
        .path_and_query()
        .map(|pq| pq.as_str().to_string())
        .unwrap_or_else(|| req.uri().path().to_string());
    let content_type = req
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("application/json")
        .to_string();
    let bytes: Bytes = axum::body::to_bytes(req.into_body(), 16 * 1024 * 1024)
        .await
        .map_err(|err| HttpError(DomainError::BadRequest(format!("body read error: {err}"))))?;
    let raw = proxy
        .post_raw(
            &path_and_query,
            &auth,
            bytes.to_vec(),
            &content_type,
            &headers,
        )
        .await?;
    Ok(raw_to_response(raw))
}
