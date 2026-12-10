//! Member installer scripts, client archive, and Prometheus metrics routes.

use crate::routes::api::proxy_get_handler;
use crate::routes::RouterState;
use axum::{routing::get, Router};

pub(crate) fn router() -> Router<RouterState> {
    Router::new()
        .route("/metrics", get(proxy_get_handler))
        .route("/install.sh", get(proxy_get_handler))
        .route("/install.ps1", get(proxy_get_handler))
        .route("/client.pyz", get(proxy_get_handler))
        .route("/client.pyz.sha256", get(proxy_get_handler))
}
