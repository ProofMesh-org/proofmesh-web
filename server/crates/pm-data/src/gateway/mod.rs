//! Upstream ProofMesh Host HTTP/MCP gateway abstraction and reqwest implementation.

use crate::cache::EtagCache;
use crate::dto::{ForwardHeaders, RawResponse};
use async_trait::async_trait;
use pm_model::{
    AuthIdentity, DataError, GithubSession, HostHealth, ModelCatalogResponse, SiteNoticesResponse,
    TaskListItem,
};
use reqwest::header::{AUTHORIZATION, CONTENT_TYPE, COOKIE, ETAG, IF_NONE_MATCH, LOCATION};
use reqwest::{Client, Method, StatusCode};
use serde::de::DeserializeOwned;
use serde_json::Value;
use std::time::Duration;
use tracing::debug;

pub const DEFAULT_GET_TIMEOUT: Duration = Duration::from_secs(15);

#[async_trait]
pub trait HostGateway: Send + Sync {
    async fn health(&self, auth: &AuthIdentity) -> Result<HostHealth, DataError>;
    async fn site_notices(&self) -> Result<SiteNoticesResponse, DataError>;
    async fn cluster_live(
        &self,
        auth: &AuthIdentity,
        public_view: bool,
    ) -> Result<Value, DataError>;
    async fn model_tiers(&self, model_id: Option<&str>) -> Result<ModelCatalogResponse, DataError>;
    async fn tasks(&self, auth: &AuthIdentity) -> Result<Vec<TaskListItem>, DataError>;
    async fn github_session(&self, auth: &AuthIdentity) -> Result<GithubSession, DataError>;
    async fn forward_get(
        &self,
        path_and_query: &str,
        auth: &AuthIdentity,
        if_none_match: Option<&str>,
    ) -> Result<Value, DataError>;
    async fn forward_post(
        &self,
        path_and_query: &str,
        auth: &AuthIdentity,
        body: Value,
    ) -> Result<Value, DataError>;

    async fn forward_raw_get(
        &self,
        path_and_query: &str,
        auth: &AuthIdentity,
        if_none_match: Option<&str>,
        forwarded: &ForwardHeaders,
    ) -> Result<RawResponse, DataError>;

    async fn forward_raw_post(
        &self,
        path_and_query: &str,
        auth: &AuthIdentity,
        body: Vec<u8>,
        content_type: &str,
        forwarded: &ForwardHeaders,
    ) -> Result<RawResponse, DataError>;
}

#[derive(Debug)]
pub struct HttpHostGateway {
    base_url: String,
    client: Client,
    get_timeout: Duration,
    cache: EtagCache,
}

impl HttpHostGateway {
    pub fn new(base_url: impl Into<String>) -> Result<Self, DataError> {
        Self::with_options(base_url, DEFAULT_GET_TIMEOUT, EtagCache::default())
    }

    pub fn with_options(
        base_url: impl Into<String>,
        get_timeout: Duration,
        cache: EtagCache,
    ) -> Result<Self, DataError> {
        let base = base_url.into().trim_end_matches('/').to_string();
        if !(base.starts_with("http://") || base.starts_with("https://")) {
            return Err(DataError::Internal(
                "upstream_host must start with http:// or https://".into(),
            ));
        }
        let client = Client::builder()
            .pool_max_idle_per_host(16)
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .map_err(|err| DataError::Internal(format!("failed to build http client: {err}")))?;
        Ok(Self {
            base_url: base,
            client,
            get_timeout,
            cache,
        })
    }

    fn build_url(&self, path_and_query: &str) -> String {
        if path_and_query.starts_with('/') {
            format!("{}{}", self.base_url, path_and_query)
        } else {
            format!("{}/{}", self.base_url, path_and_query)
        }
    }

    fn apply_common_headers(
        mut req: reqwest::RequestBuilder,
        auth: &AuthIdentity,
        forwarded: &ForwardHeaders,
    ) -> reqwest::RequestBuilder {
        if let Some(token) = auth.bearer_token.as_deref().filter(|s| !s.is_empty()) {
            req = req.header(AUTHORIZATION, format!("Bearer {token}"));
        }
        if let Some(cookie) = auth.github_cookie.as_deref().filter(|s| !s.is_empty()) {
            req = req.header(COOKIE, cookie);
        }
        if let Some(xff) = forwarded.x_forwarded_for.as_deref() {
            req = req.header("X-Forwarded-For", xff);
        }
        if let Some(proto) = forwarded.x_forwarded_proto.as_deref() {
            req = req.header("X-Forwarded-Proto", proto);
        }
        if let Some(host) = forwarded.x_forwarded_host.as_deref() {
            req = req.header("X-Forwarded-Host", host);
        }
        req
    }

    async fn get_json<T: DeserializeOwned>(
        &self,
        path_and_query: &str,
        auth: &AuthIdentity,
    ) -> Result<T, DataError> {
        let value = self.forward_get(path_and_query, auth, None).await?;
        serde_json::from_value(value).map_err(|err| {
            DataError::InvalidResponse(format!("JSON decode error on {path_and_query}: {err}"))
        })
    }

    fn map_reqwest_error(err: reqwest::Error) -> DataError {
        if err.is_timeout() {
            DataError::UpstreamTimeout(err.to_string())
        } else {
            DataError::UpstreamUnavailable(err.to_string())
        }
    }

    fn map_http_error(status: StatusCode, body: &[u8]) -> DataError {
        let parsed = serde_json::from_slice::<Value>(body).ok();
        let message = parsed
            .as_ref()
            .and_then(|v| v.get("error").or_else(|| v.get("message")))
            .and_then(Value::as_str)
            .map(str::to_string)
            .unwrap_or_else(|| {
                let text = String::from_utf8_lossy(body);
                let trimmed = text.trim();
                if trimmed.is_empty() {
                    format!("HTTP {}", status.as_u16())
                } else {
                    trimmed.chars().take(300).collect()
                }
            });
        let reload_pending = parsed
            .as_ref()
            .and_then(|v| v.get("reload_status"))
            .and_then(Value::as_str)
            == Some("pending");

        match status {
            StatusCode::UNAUTHORIZED => DataError::Unauthorized(message),
            StatusCode::FORBIDDEN => DataError::Forbidden(message),
            StatusCode::NOT_FOUND => DataError::NotFound(message),
            StatusCode::CONFLICT => DataError::Conflict(message),
            StatusCode::TOO_MANY_REQUESTS => DataError::RateLimited(message),
            StatusCode::SERVICE_UNAVAILABLE if reload_pending => DataError::ReloadPending(message),
            s if s.is_server_error() => DataError::UpstreamUnavailable(message),
            _ => DataError::InvalidResponse(message),
        }
    }
}

#[async_trait]
impl HostGateway for HttpHostGateway {
    async fn health(&self, auth: &AuthIdentity) -> Result<HostHealth, DataError> {
        self.get_json("/api/health", auth).await
    }

    async fn site_notices(&self) -> Result<SiteNoticesResponse, DataError> {
        self.get_json("/api/site-notices", &anon_identity()).await
    }

    async fn cluster_live(
        &self,
        auth: &AuthIdentity,
        public_view: bool,
    ) -> Result<Value, DataError> {
        let path = if public_view {
            "/api/cluster/live?public=1"
        } else {
            "/api/cluster/live"
        };
        self.forward_get(path, auth, None).await
    }

    async fn model_tiers(&self, model_id: Option<&str>) -> Result<ModelCatalogResponse, DataError> {
        let path = match model_id.filter(|m| !m.trim().is_empty()) {
            Some(m) => format!("/api/models/tiers?model_id={}", url_encode(m)),
            None => "/api/models/tiers".to_string(),
        };
        self.get_json(&path, &anon_identity()).await
    }

    async fn tasks(&self, auth: &AuthIdentity) -> Result<Vec<TaskListItem>, DataError> {
        self.get_json("/api/tasks", auth).await
    }

    async fn github_session(&self, auth: &AuthIdentity) -> Result<GithubSession, DataError> {
        self.get_json("/auth/github/session", auth).await
    }

    async fn forward_get(
        &self,
        path_and_query: &str,
        auth: &AuthIdentity,
        if_none_match: Option<&str>,
    ) -> Result<Value, DataError> {
        let resp = self
            .forward_raw_get(
                path_and_query,
                auth,
                if_none_match,
                &ForwardHeaders::default(),
            )
            .await?;
        if resp.status == StatusCode::NOT_MODIFIED.as_u16() {
            return Err(DataError::InvalidResponse(format!(
                "upstream returned 304 without cached body for {path_and_query}"
            )));
        }
        serde_json::from_slice(&resp.body).map_err(|err| {
            DataError::InvalidResponse(format!("invalid JSON from {path_and_query}: {err}"))
        })
    }

    async fn forward_post(
        &self,
        path_and_query: &str,
        auth: &AuthIdentity,
        body: Value,
    ) -> Result<Value, DataError> {
        let payload = serde_json::to_vec(&body)
            .map_err(|err| DataError::Internal(format!("serialize POST body error: {err}")))?;
        let resp = self
            .forward_raw_post(
                path_and_query,
                auth,
                payload,
                "application/json",
                &ForwardHeaders::default(),
            )
            .await?;
        if resp.body.is_empty() {
            return Ok(Value::Object(Default::default()));
        }
        serde_json::from_slice(&resp.body).map_err(|err| {
            DataError::InvalidResponse(format!("invalid JSON from POST {path_and_query}: {err}"))
        })
    }

    async fn forward_raw_get(
        &self,
        path_and_query: &str,
        auth: &AuthIdentity,
        if_none_match: Option<&str>,
        forwarded: &ForwardHeaders,
    ) -> Result<RawResponse, DataError> {
        let cacheable = EtagCache::is_cacheable_path(path_and_query);
        if cacheable && if_none_match.is_none() {
            if let Some(fresh) = self.cache.get_fresh(path_and_query, auth) {
                debug!(path = path_and_query, "etag cache ttl hit");
                return Ok(RawResponse {
                    status: StatusCode::OK.as_u16(),
                    etag: Some(fresh.etag),
                    content_type: fresh.content_type,
                    location: None,
                    body: fresh.body,
                });
            }
        }

        let cached_entry = if cacheable {
            self.cache.get_entry(path_and_query, auth)
        } else {
            None
        };
        let effective_inm =
            if_none_match.or_else(|| cached_entry.as_ref().map(|c| c.etag.as_str()));

        let url = self.build_url(path_and_query);
        let mut req = self
            .client
            .request(Method::GET, &url)
            .timeout(self.get_timeout);
        req = Self::apply_common_headers(req, auth, forwarded);
        if let Some(tag) = effective_inm {
            req = req.header(IF_NONE_MATCH, tag);
        }

        let resp = req.send().await.map_err(Self::map_reqwest_error)?;
        let status = resp.status();
        let etag = resp
            .headers()
            .get(ETAG)
            .and_then(|v| v.to_str().ok())
            .map(str::to_string);
        let content_type = resp
            .headers()
            .get(CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .map(str::to_string);
        let location = resp
            .headers()
            .get(LOCATION)
            .and_then(|v| v.to_str().ok())
            .map(str::to_string);

        if status == StatusCode::NOT_MODIFIED {
            if if_none_match.is_none() {
                if let Some(reused) = self.cache.refresh_ttl(path_and_query, auth) {
                    return Ok(RawResponse {
                        status: StatusCode::OK.as_u16(),
                        etag: Some(reused.etag),
                        content_type: reused.content_type,
                        location: None,
                        body: reused.body,
                    });
                }
            }
            return Ok(RawResponse {
                status: status.as_u16(),
                etag,
                content_type,
                location,
                body: Vec::new(),
            });
        }

        let bytes = resp
            .bytes()
            .await
            .map_err(Self::map_reqwest_error)?
            .to_vec();
        if status.is_success() || status.is_redirection() {
            if status == StatusCode::OK && cacheable {
                if let Some(tag) = etag.clone() {
                    self.cache.put(
                        path_and_query,
                        auth,
                        tag,
                        content_type.clone(),
                        bytes.clone(),
                    );
                }
            }
            return Ok(RawResponse {
                status: status.as_u16(),
                etag,
                content_type,
                location,
                body: bytes,
            });
        }

        Err(Self::map_http_error(status, &bytes))
    }

    async fn forward_raw_post(
        &self,
        path_and_query: &str,
        auth: &AuthIdentity,
        body: Vec<u8>,
        content_type: &str,
        forwarded: &ForwardHeaders,
    ) -> Result<RawResponse, DataError> {
        let url = self.build_url(path_and_query);
        // POST mutations and POST /mcp deliberately omit client timeout per REPORT.md §5.1.
        let mut req = self
            .client
            .request(Method::POST, &url)
            .header(CONTENT_TYPE, content_type)
            .body(body);
        req = Self::apply_common_headers(req, auth, forwarded);

        let resp = req.send().await.map_err(Self::map_reqwest_error)?;
        let status = resp.status();
        let etag = resp
            .headers()
            .get(ETAG)
            .and_then(|v| v.to_str().ok())
            .map(str::to_string);
        let resp_ct = resp
            .headers()
            .get(CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .map(str::to_string);
        let location = resp
            .headers()
            .get(LOCATION)
            .and_then(|v| v.to_str().ok())
            .map(str::to_string);

        let bytes = resp
            .bytes()
            .await
            .map_err(Self::map_reqwest_error)?
            .to_vec();
        if status.is_success() || status.is_redirection() {
            return Ok(RawResponse {
                status: status.as_u16(),
                etag,
                content_type: resp_ct,
                location,
                body: bytes,
            });
        }
        Err(Self::map_http_error(status, &bytes))
    }
}

fn anon_identity() -> AuthIdentity {
    AuthIdentity {
        bearer_token: None,
        github_cookie: None,
        member_id: None,
        roles: Vec::new(),
    }
}

fn url_encode(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for byte in value.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(char::from(byte));
            }
            _ => out.push_str(&format!("%{byte:02X}")),
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Arc;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    async fn write_http_response(
        stream: &mut tokio::net::TcpStream,
        status: &str,
        extra_headers: &[(&str, &str)],
        body: &[u8],
    ) {
        let mut head = format!(
            "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n",
            body.len()
        );
        for (k, v) in extra_headers {
            head.push_str(&format!("{k}: {v}\r\n"));
        }
        head.push_str("\r\n");
        let _ = stream.write_all(head.as_bytes()).await;
        if !body.is_empty() {
            let _ = stream.write_all(body).await;
        }
    }

    async fn spawn_test_host() -> (String, Arc<AtomicUsize>, tokio::task::JoinHandle<()>) {
        let live_hits = Arc::new(AtomicUsize::new(0));
        let live_hits_clone = live_hits.clone();
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();

        let handle = tokio::spawn(async move {
            loop {
                let Ok((mut stream, _)) = listener.accept().await else {
                    break;
                };
                let hits = live_hits_clone.clone();
                tokio::spawn(async move {
                    let mut buf = vec![0u8; 8192];
                    let n = stream.read(&mut buf).await.unwrap_or(0);
                    if n == 0 {
                        return;
                    }
                    let req = String::from_utf8_lossy(&buf[..n]);
                    let first_line = req.lines().next().unwrap_or("");
                    let mut parts = first_line.split_whitespace();
                    let method = parts.next().unwrap_or("GET");
                    let target = parts.next().unwrap_or("/");
                    let path = target.split('?').next().unwrap_or(target);

                    let find_header = |name: &str| -> Option<String> {
                        let lower = name.to_ascii_lowercase();
                        for line in req.lines().skip(1) {
                            if line.is_empty() {
                                break;
                            }
                            if let Some((k, v)) = line.split_once(':') {
                                if k.trim().to_ascii_lowercase() == lower {
                                    return Some(v.trim().to_string());
                                }
                            }
                        }
                        None
                    };

                    match (method, path) {
                        ("GET", "/api/cluster/live") => {
                            hits.fetch_add(1, Ordering::SeqCst);
                            if find_header("if-none-match").as_deref() == Some("W/\"live-1\"") {
                                write_http_response(&mut stream, "304 Not Modified", &[], &[])
                                    .await;
                            } else {
                                let body = serde_json::to_vec(
                                    &json!({"runtime": {"version": "3.0.0-test"}}),
                                )
                                .unwrap();
                                write_http_response(
                                    &mut stream,
                                    "200 OK",
                                    &[
                                        ("ETag", "W/\"live-1\""),
                                        ("Content-Type", "application/json"),
                                    ],
                                    &body,
                                )
                                .await;
                            }
                        }
                        ("GET", "/api/slow-get") => {
                            tokio::time::sleep(Duration::from_millis(250)).await;
                            write_http_response(
                                &mut stream,
                                "200 OK",
                                &[("Content-Type", "application/json")],
                                br#"{"ok":true}"#,
                            )
                            .await;
                        }
                        ("POST", "/api/slow-post") => {
                            tokio::time::sleep(Duration::from_millis(200)).await;
                            write_http_response(
                                &mut stream,
                                "200 OK",
                                &[("Content-Type", "application/json")],
                                br#"{"ok":true}"#,
                            )
                            .await;
                        }
                        ("GET", "/api/err/401") => {
                            write_http_response(
                                &mut stream,
                                "401 Unauthorized",
                                &[("Content-Type", "application/json")],
                                br#"{"error":"bad token"}"#,
                            )
                            .await;
                        }
                        ("GET", "/api/err/403") => {
                            write_http_response(
                                &mut stream,
                                "403 Forbidden",
                                &[("Content-Type", "application/json")],
                                br#"{"error":"denied"}"#,
                            )
                            .await;
                        }
                        ("POST", "/api/err/409") => {
                            write_http_response(
                                &mut stream,
                                "409 Conflict",
                                &[("Content-Type", "application/json")],
                                br#"{"error":"stale expected"}"#,
                            )
                            .await;
                        }
                        ("GET", "/api/err/503-reload") => {
                            write_http_response(
                                &mut stream,
                                "503 Service Unavailable",
                                &[("Content-Type", "application/json")],
                                br#"{"error":"reloading","reload_status":"pending"}"#,
                            )
                            .await;
                        }
                        ("GET", "/api/err/503-down") => {
                            write_http_response(
                                &mut stream,
                                "503 Service Unavailable",
                                &[("Content-Type", "application/json")],
                                br#"{"error":"maintenance"}"#,
                            )
                            .await;
                        }
                        ("GET", "/api/echo-headers") => {
                            let payload = serde_json::to_vec(&json!({
                                "auth": find_header("authorization"),
                                "cookie": find_header("cookie"),
                                "xff": find_header("x-forwarded-for"),
                                "xfp": find_header("x-forwarded-proto"),
                                "xfh": find_header("x-forwarded-host"),
                            }))
                            .unwrap();
                            write_http_response(
                                &mut stream,
                                "200 OK",
                                &[("Content-Type", "application/json")],
                                &payload,
                            )
                            .await;
                        }
                        ("GET", "/auth/github/start") => {
                            write_http_response(
                                &mut stream,
                                "302 Found",
                                &[("Location", "https://github.com/login/oauth/authorize")],
                                &[],
                            )
                            .await;
                        }
                        ("GET", "/client.pyz") => {
                            let body = vec![b'P'; 512 * 1024];
                            write_http_response(
                                &mut stream,
                                "200 OK",
                                &[("Content-Type", "application/octet-stream")],
                                &body,
                            )
                            .await;
                        }
                        _ => {
                            write_http_response(&mut stream, "404 Not Found", &[], b"{}").await;
                        }
                    }
                });
            }
        });
        (format!("http://{addr}"), live_hits, handle)
    }

    #[tokio::test]
    async fn gateway_handles_timeouts_errors_etag_headers_and_redirects() {
        let (base, live_hits, handle) = spawn_test_host().await;
        let cache = EtagCache::new(Duration::from_millis(20), 64);
        let gw = HttpHostGateway::with_options(&base, Duration::from_millis(80), cache).unwrap();
        let auth = AuthIdentity {
            bearer_token: Some("tok-1".into()),
            github_cookie: Some("pm_sess=abc".into()),
            member_id: None,
            roles: Vec::new(),
        };

        // 1. GET timeout vs POST no-timeout
        assert!(matches!(
            gw.forward_get("/api/slow-get", &auth, None).await,
            Err(DataError::UpstreamTimeout(_))
        ));
        let post_ok = gw
            .forward_post("/api/slow-post", &auth, json!({"x": 1}))
            .await
            .unwrap();
        assert_eq!(post_ok["ok"], true);

        // 2. Status error mappings
        assert!(matches!(
            gw.forward_get("/api/err/401", &auth, None).await,
            Err(DataError::Unauthorized(m)) if m == "bad token"
        ));
        assert!(matches!(
            gw.forward_get("/api/err/403", &auth, None).await,
            Err(DataError::Forbidden(m)) if m == "denied"
        ));
        assert!(matches!(
            gw.forward_post("/api/err/409", &auth, json!({})).await,
            Err(DataError::Conflict(m)) if m == "stale expected"
        ));
        assert!(matches!(
            gw.forward_get("/api/err/503-reload", &auth, None).await,
            Err(DataError::ReloadPending(m)) if m == "reloading"
        ));
        assert!(matches!(
            gw.forward_get("/api/err/503-down", &auth, None).await,
            Err(DataError::UpstreamUnavailable(m)) if m == "maintenance"
        ));

        // 3. ETag cache TTL hit & 304 revalidation
        let first = gw.cluster_live(&auth, true).await.unwrap();
        assert_eq!(first["runtime"]["version"], "3.0.0-test");
        assert_eq!(live_hits.load(Ordering::SeqCst), 1);

        // Within TTL -> served from cache without hitting upstream
        let second = gw.cluster_live(&auth, true).await.unwrap();
        assert_eq!(second["runtime"]["version"], "3.0.0-test");
        assert_eq!(live_hits.load(Ordering::SeqCst), 1);

        // Expire TTL -> sends If-None-Match, gets 304, reuses body
        tokio::time::sleep(Duration::from_millis(35)).await;
        let third = gw.cluster_live(&auth, true).await.unwrap();
        assert_eq!(third["runtime"]["version"], "3.0.0-test");
        assert_eq!(live_hits.load(Ordering::SeqCst), 2);

        // 4. Header forwarding + 302 non-follow + large payload
        let fwd = ForwardHeaders {
            x_forwarded_for: Some("203.0.113.10".into()),
            x_forwarded_proto: Some("https".into()),
            x_forwarded_host: Some("proofmesh.example".into()),
        };
        let echoed = gw
            .forward_raw_get("/api/echo-headers", &auth, None, &fwd)
            .await
            .unwrap();
        let echoed_json: Value = serde_json::from_slice(&echoed.body).unwrap();
        assert_eq!(echoed_json["auth"], "Bearer tok-1");
        assert_eq!(echoed_json["cookie"], "pm_sess=abc");
        assert_eq!(echoed_json["xff"], "203.0.113.10");
        assert_eq!(echoed_json["xfp"], "https");
        assert_eq!(echoed_json["xfh"], "proofmesh.example");

        let oauth = gw
            .forward_raw_get("/auth/github/start", &auth, None, &fwd)
            .await
            .unwrap();
        assert_eq!(oauth.status, 302);
        assert_eq!(
            oauth.location.as_deref(),
            Some("https://github.com/login/oauth/authorize")
        );

        let pyz = gw
            .forward_raw_get("/client.pyz", &auth, None, &fwd)
            .await
            .unwrap();
        assert_eq!(pyz.body.len(), 512 * 1024);

        handle.abort();

        // 5. Connection refused -> UpstreamUnavailable
        let closed_gw = HttpHostGateway::new(&base).unwrap();
        assert!(matches!(
            closed_gw.site_notices().await,
            Err(DataError::UpstreamUnavailable(_))
        ));
    }

    #[tokio::test]
    #[ignore = "hits live staging host http://106.55.18.79:8765"]
    async fn smoke_real_staging_upstream() {
        let gw = HttpHostGateway::new("http://106.55.18.79:8765").unwrap();
        let anon = anon_identity();

        let runtime = gw.forward_get("/api/runtime", &anon, None).await.unwrap();
        assert!(runtime.get("service").is_some(), "{runtime:?}");

        let live = gw.cluster_live(&anon, true).await.unwrap();
        assert!(live.get("runtime").is_some(), "{live:?}");

        let tiers = gw.model_tiers(None).await.unwrap();
        assert!(!tiers.tiers.is_empty());

        let health = gw.health(&anon).await;
        assert!(
            matches!(health, Err(DataError::Unauthorized(_))),
            "{health:?}"
        );
    }
}
