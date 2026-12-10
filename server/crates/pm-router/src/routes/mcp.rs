//! JSON-RPC 2.0 MCP route (/mcp).

use crate::error::HttpError;
use crate::extract::AuthContext;
use crate::routes::RouterState;
use axum::{extract::State, response::IntoResponse, routing::post, Json, Router};
use pm_model::McpRequest;

pub(crate) fn router() -> Router<RouterState> {
    Router::new().route("/mcp", post(mcp_handler))
}

async fn mcp_handler(
    State(state): State<RouterState>,
    AuthContext(auth): AuthContext,
    Json(req): Json<McpRequest>,
) -> Result<impl IntoResponse, HttpError> {
    Ok(Json(state.app.mcp.call(&auth, req).await?))
}
