//! /api/web/bootstrap aggregation service with fallback probing and short-TTL public cache.

use crate::session::SessionService;
use crate::BootstrapService;
use async_trait::async_trait;
use pm_data::{ConfigStore, HostGateway};
use pm_model::{
    AuthIdentity, BootstrapPayload, DataError, DomainError, GithubSession, HostHealth,
    ModelCatalogResponse, SiteNoticesResponse,
};
use serde_json::Value;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::sync::RwLock;

#[derive(Debug, Clone)]
struct PublicBootstrapCache {
    version: Option<String>,
    model_catalog: Option<ModelCatalogResponse>,
    expires_at: Instant,
}

pub struct DefaultBootstrapService {
    gateway: Arc<dyn HostGateway>,
    config: Arc<dyn ConfigStore>,
    cache_ttl: Duration,
    public_cache: RwLock<Option<PublicBootstrapCache>>,
}

impl DefaultBootstrapService {
    pub fn new(gateway: Arc<dyn HostGateway>, config: Arc<dyn ConfigStore>) -> Self {
        Self {
            gateway,
            config,
            cache_ttl: Duration::from_secs(30),
            public_cache: RwLock::new(None),
        }
    }

    async fn cached_public_facts(&self) -> (Option<String>, Option<ModelCatalogResponse>) {
        if let Some(cached) = self.public_cache.read().await.as_ref() {
            if Instant::now() <= cached.expires_at {
                return (cached.version.clone(), cached.model_catalog.clone());
            }
        }

        let anon = AuthIdentity {
            bearer_token: None,
            github_cookie: None,
            member_id: None,
            roles: Vec::new(),
        };
        let (runtime_res, catalog_res) = tokio::join!(
            self.gateway.forward_get("/api/runtime", &anon, None),
            self.gateway.model_tiers(None)
        );
        let version = runtime_res
            .ok()
            .and_then(|v| v.get("version").and_then(Value::as_str).map(str::to_string));
        let model_catalog = catalog_res.ok();

        *self.public_cache.write().await = Some(PublicBootstrapCache {
            version: version.clone(),
            model_catalog: model_catalog.clone(),
            expires_at: Instant::now() + self.cache_ttl,
        });
        (version, model_catalog)
    }
}

#[async_trait]
impl BootstrapService for DefaultBootstrapService {
    async fn bootstrap(&self, auth: &AuthIdentity) -> Result<BootstrapPayload, DomainError> {
        let auth = SessionService::normalize(auth);
        match self
            .gateway
            .forward_get("/api/web/bootstrap", &auth, None)
            .await
        {
            Ok(raw) => {
                if let Ok(payload) = serde_json::from_value::<BootstrapPayload>(raw) {
                    return Ok(payload);
                }
            }
            Err(DataError::ReloadPending(msg)) => {
                return Err(DomainError::ReloadPending(msg));
            }
            Err(
                DataError::Unauthorized(_)
                | DataError::NotFound(_)
                | DataError::Forbidden(_)
                | DataError::InvalidResponse(_),
            ) => {
                // Upstream predates /api/web/bootstrap: aggregate via fallback probes.
            }
            Err(err) => return Err(DomainError::from(err)),
        }

        let cfg = self.config.runtime_config();
        let ((version, model_catalog), session_res) = tokio::join!(
            self.cached_public_facts(),
            self.gateway.github_session(&auth)
        );

        let session: Option<GithubSession> = session_res.ok();
        let github_username = session.as_ref().and_then(|s| s.login.clone());
        let github_bound = session.as_ref().is_some_and(|s| s.bound);

        Ok(BootstrapPayload {
            github_enabled: cfg.github_enabled || github_username.is_some(),
            github_username,
            github_bound,
            installer_origin: cfg.installer_origin.clone(),
            remote_verifier: cfg.remote_verifier,
            tokenless_workbench: cfg.tokenless_workbench,
            metacognition: cfg.metacognition,
            admin_credential_configured: cfg.admin_credential_configured,
            version,
            model_catalog,
            client_adapters: None,
        })
    }

    async fn health(&self, auth: &AuthIdentity) -> Result<HostHealth, DomainError> {
        let auth = SessionService::normalize(auth);
        self.gateway.health(&auth).await.map_err(DomainError::from)
    }

    async fn site_notices(&self) -> Result<SiteNoticesResponse, DomainError> {
        self.gateway.site_notices().await.map_err(DomainError::from)
    }

    async fn model_tiers(
        &self,
        model_id: Option<&str>,
    ) -> Result<ModelCatalogResponse, DomainError> {
        self.gateway
            .model_tiers(model_id)
            .await
            .map_err(DomainError::from)
    }
}
