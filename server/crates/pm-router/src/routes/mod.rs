//! Modular route registration: health, API, auth, MCP, artifacts, and SPA fallback.

pub mod api;
pub mod artifacts;
pub mod auth;
pub mod health;
pub mod mcp;
pub mod spa;

use crate::extract::ProxyHeaders;
use crate::AppState;
use async_trait::async_trait;
use axum::http::{header, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use pm_model::{AuthIdentity, DomainError};
use std::sync::Arc;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SpaAsset {
    pub bytes: Vec<u8>,
    pub content_type: String,
    pub cache_control: String,
}

#[async_trait]
pub trait SpaAssetProvider: Send + Sync {
    async fn load_asset(&self, relative_path: &str) -> Result<Option<SpaAsset>, DomainError>;
    async fn load_index(&self) -> Result<SpaAsset, DomainError>;
    async fn load_release_sha(&self) -> Result<Option<String>, DomainError>;
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RawProxyResponse {
    pub status: u16,
    pub etag: Option<String>,
    pub content_type: Option<String>,
    pub location: Option<String>,
    pub set_cookies: Vec<String>,
    pub body: Vec<u8>,
}

#[async_trait]
pub trait PassthroughProxy: Send + Sync {
    async fn get_raw(
        &self,
        path_and_query: &str,
        auth: &AuthIdentity,
        headers: &ProxyHeaders,
    ) -> Result<RawProxyResponse, DomainError>;

    async fn post_raw(
        &self,
        path_and_query: &str,
        auth: &AuthIdentity,
        body: Vec<u8>,
        content_type: &str,
        headers: &ProxyHeaders,
    ) -> Result<RawProxyResponse, DomainError>;
}

#[derive(Clone, Default)]
pub struct RouterOptions {
    pub spa: Option<Arc<dyn SpaAssetProvider>>,
    pub proxy: Option<Arc<dyn PassthroughProxy>>,
    pub service_version: Option<String>,
}

#[derive(Clone)]
pub(crate) struct RouterState {
    pub app: AppState,
    pub spa: Option<Arc<dyn SpaAssetProvider>>,
    pub proxy: Option<Arc<dyn PassthroughProxy>>,
    pub service_version: String,
}

pub(crate) fn raw_to_response(raw: RawProxyResponse) -> Response {
    let status = StatusCode::from_u16(raw.status).unwrap_or(StatusCode::BAD_GATEWAY);
    let mut resp = (status, raw.body).into_response();
    let headers = resp.headers_mut();
    if let Some(ct) = raw
        .content_type
        .and_then(|v| HeaderValue::from_str(&v).ok())
    {
        headers.insert(header::CONTENT_TYPE, ct);
    }
    if let Some(etag) = raw.etag.and_then(|v| HeaderValue::from_str(&v).ok()) {
        headers.insert(header::ETAG, etag);
    }
    if let Some(loc) = raw.location.and_then(|v| HeaderValue::from_str(&v).ok()) {
        headers.insert(header::LOCATION, loc);
    }
    for cookie in raw.set_cookies {
        if let Ok(val) = HeaderValue::from_str(&cookie) {
            headers.append(header::SET_COOKIE, val);
        }
    }
    resp
}
