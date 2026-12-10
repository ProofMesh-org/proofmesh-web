//! GitHub OAuth and account routes (/auth/github/*).

use crate::error::HttpError;
use crate::extract::AuthContext;
use crate::routes::api::{proxy_get_handler, proxy_post_handler};
use crate::routes::RouterState;
use axum::{
    extract::State,
    response::IntoResponse,
    routing::{get, post},
    Json, Router,
};
use serde_json::Value;

pub(crate) fn router() -> Router<RouterState> {
    Router::new()
        .route("/auth/github/session", get(github_session_handler))
        .route(
            "/auth/github/account",
            get(github_account_get_handler).post(github_account_post_handler),
        )
        .route("/auth/github/start", get(proxy_get_handler))
        .route("/auth/github/callback", get(proxy_get_handler))
        .route("/auth/github/logout", post(proxy_post_handler))
        .route("/auth/github/device/{*rest}", post(proxy_post_handler))
}

async fn github_session_handler(
    State(state): State<RouterState>,
    AuthContext(auth): AuthContext,
) -> Result<impl IntoResponse, HttpError> {
    Ok(Json(state.app.account.github_session(&auth).await?))
}

async fn github_account_get_handler(
    State(state): State<RouterState>,
    AuthContext(auth): AuthContext,
) -> Result<impl IntoResponse, HttpError> {
    Ok(Json(state.app.account.github_account(&auth, None).await?))
}

async fn github_account_post_handler(
    State(state): State<RouterState>,
    AuthContext(auth): AuthContext,
    Json(body): Json<Value>,
) -> Result<impl IntoResponse, HttpError> {
    Ok(Json(
        state.app.account.github_account(&auth, Some(body)).await?,
    ))
}
