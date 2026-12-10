//! BFF liveness probe (/healthz).

use crate::routes::RouterState;
use axum::{extract::State, http::StatusCode, response::IntoResponse, routing::get, Json, Router};
use serde_json::json;

pub(crate) fn router() -> Router<RouterState> {
    Router::new().route("/healthz", get(healthz))
}

async fn healthz(State(state): State<RouterState>) -> impl IntoResponse {
    let release_sha = match state.spa.as_ref() {
        Some(spa) => spa.load_release_sha().await.ok().flatten(),
        None => None,
    };
    (
        StatusCode::OK,
        Json(json!({
            "ok": true,
            "version": state.service_version,
            "release_sha": release_sha,
        })),
    )
}
