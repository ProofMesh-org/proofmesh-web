//! SPA entry fallback, hashed asset serving, /release.txt, and dotfile 404 blocking.

use crate::error::HttpError;
use crate::routes::RouterState;
use axum::{
    extract::{Path, State},
    http::{header, HeaderValue, StatusCode, Uri},
    response::{IntoResponse, Response},
    routing::get,
    Router,
};
use pm_model::DomainError;

pub(crate) fn router() -> Router<RouterState> {
    Router::new()
        .route("/", get(spa_index))
        .route("/live", get(spa_index))
        .route("/status", get(spa_index))
        .route("/admin", get(spa_index))
        .route("/join", get(spa_index))
        .route("/join/form", get(spa_index))
        .route("/account", get(spa_index))
        .route("/release.txt", get(release_txt))
        .route("/assets/{*path}", get(static_asset))
        .fallback(spa_or_404_fallback)
}

fn has_hidden_or_traversal_segment(path: &str) -> bool {
    path.split('/')
        .any(|seg| seg.starts_with('.') || seg.contains('\\'))
}

async fn spa_index(State(state): State<RouterState>) -> Result<Response, HttpError> {
    let Some(spa) = state.spa.as_ref() else {
        return Err(HttpError(DomainError::NotFound(
            "SPA asset store not configured".into(),
        )));
    };
    let asset = spa.load_index().await?;
    Ok(build_asset_response(
        asset.bytes,
        &asset.content_type,
        "no-store",
    ))
}

async fn release_txt(State(state): State<RouterState>) -> Result<Response, HttpError> {
    let Some(spa) = state.spa.as_ref() else {
        return Err(HttpError(DomainError::NotFound(
            "release.txt not found".into(),
        )));
    };
    let Some(sha) = spa.load_release_sha().await? else {
        return Err(HttpError(DomainError::NotFound(
            "release.txt not found".into(),
        )));
    };
    Ok(build_asset_response(
        sha.into_bytes(),
        "text/plain; charset=utf-8",
        "no-store",
    ))
}

async fn static_asset(
    State(state): State<RouterState>,
    Path(path): Path<String>,
) -> Result<Response, HttpError> {
    if has_hidden_or_traversal_segment(&path) {
        return Err(HttpError(DomainError::NotFound("not found".into())));
    }
    let Some(spa) = state.spa.as_ref() else {
        return Err(HttpError(DomainError::NotFound("asset not found".into())));
    };
    let rel = format!("assets/{path}");
    let Some(asset) = spa.load_asset(&rel).await? else {
        return Err(HttpError(DomainError::NotFound("asset not found".into())));
    };
    Ok(build_asset_response(
        asset.bytes,
        &asset.content_type,
        "public, max-age=31536000, immutable",
    ))
}

async fn spa_or_404_fallback(uri: Uri) -> impl IntoResponse {
    let path = uri.path();
    if has_hidden_or_traversal_segment(path) {
        return (
            StatusCode::NOT_FOUND,
            axum::Json(serde_json::json!({"error": "not found"})),
        )
            .into_response();
    }
    (
        StatusCode::NOT_FOUND,
        axum::Json(serde_json::json!({"error": "not found"})),
    )
        .into_response()
}

fn build_asset_response(bytes: Vec<u8>, content_type: &str, cache_control: &str) -> Response {
    let mut resp = (StatusCode::OK, bytes).into_response();
    let headers = resp.headers_mut();
    if let Ok(ct) = HeaderValue::from_str(content_type) {
        headers.insert(header::CONTENT_TYPE, ct);
    }
    if let Ok(cc) = HeaderValue::from_str(cache_control) {
        headers.insert(header::CACHE_CONTROL, cc);
    }
    resp
}
