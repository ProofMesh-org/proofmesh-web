//! Raw data-layer DTOs and configuration types.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StaticAsset {
    pub bytes: Vec<u8>,
    pub content_type: String,
    pub cache_control: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RuntimeConfig {
    pub upstream_host: String,
    pub dist_dir: String,
    pub github_enabled: bool,
    pub installer_origin: Option<String>,
    pub remote_verifier: bool,
    pub tokenless_workbench: bool,
    pub metacognition: bool,
    pub admin_credential_configured: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct ForwardHeaders {
    pub x_forwarded_for: Option<String>,
    pub x_forwarded_proto: Option<String>,
    pub x_forwarded_host: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RawResponse {
    pub status: u16,
    pub etag: Option<String>,
    pub content_type: Option<String>,
    pub location: Option<String>,
    pub body: Vec<u8>,
}
