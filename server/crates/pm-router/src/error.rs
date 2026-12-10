//! Unified HTTP error response mapping matching src/api/client.ts expectations.

use axum::{
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use pm_model::DomainError;
use serde::Serialize;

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
