//! Filesystem static asset repository and runtime config store.

use crate::dto::{RuntimeConfig, StaticAsset};
use async_trait::async_trait;
use pm_model::DataError;
use std::path::{Component, Path, PathBuf};

#[async_trait]
pub trait AssetStore: Send + Sync {
    async fn load_asset(&self, relative_path: &str) -> Result<Option<StaticAsset>, DataError>;
    async fn load_index(&self) -> Result<StaticAsset, DataError>;
    async fn load_release_sha(&self) -> Result<Option<String>, DataError>;
}

pub trait ConfigStore: Send + Sync {
    fn runtime_config(&self) -> &RuntimeConfig;
}

#[derive(Debug, Clone)]
pub struct StaticConfigStore {
    config: RuntimeConfig,
}

impl StaticConfigStore {
    pub fn new(config: RuntimeConfig) -> Self {
        Self { config }
    }
}

impl ConfigStore for StaticConfigStore {
    fn runtime_config(&self) -> &RuntimeConfig {
        &self.config
    }
}

#[derive(Debug, Clone)]
pub struct FsAssetStore {
    root: PathBuf,
}

impl FsAssetStore {
    pub fn new(root: impl Into<PathBuf>) -> Self {
        Self { root: root.into() }
    }

    fn resolve_safe_path(
        &self,
        relative_path: &str,
    ) -> Result<Option<(PathBuf, String)>, DataError> {
        let trimmed = relative_path.trim_start_matches('/');
        if trimmed.is_empty() || trimmed.contains('\\') || trimmed.contains('\0') {
            return Ok(None);
        }

        let rel = Path::new(trimmed);
        let mut normalized_parts = Vec::new();
        for comp in rel.components() {
            match comp {
                Component::Normal(part) => {
                    let s = part.to_string_lossy();
                    if s.starts_with('.') {
                        return Ok(None);
                    }
                    normalized_parts.push(s.into_owned());
                }
                _ => return Ok(None),
            }
        }
        if normalized_parts.is_empty() {
            return Ok(None);
        }

        let canonical_root = match std::fs::canonicalize(&self.root) {
            Ok(p) => p,
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(err) => return Err(DataError::Internal(format!("asset root error: {err}"))),
        };

        let mut candidate = canonical_root.clone();
        for part in &normalized_parts {
            candidate.push(part);
        }

        let canonical_target = match std::fs::canonicalize(&candidate) {
            Ok(p) => p,
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(err) => return Err(DataError::Internal(format!("asset stat error: {err}"))),
        };

        if !canonical_target.starts_with(&canonical_root) || !canonical_target.is_file() {
            return Ok(None);
        }

        Ok(Some((canonical_target, normalized_parts.join("/"))))
    }
}

#[async_trait]
impl AssetStore for FsAssetStore {
    async fn load_asset(&self, relative_path: &str) -> Result<Option<StaticAsset>, DataError> {
        let Some((target, normalized)) = self.resolve_safe_path(relative_path)? else {
            return Ok(None);
        };
        let bytes = tokio::fs::read(&target)
            .await
            .map_err(|err| DataError::Internal(format!("failed to read asset: {err}")))?;
        Ok(Some(StaticAsset {
            bytes,
            content_type: content_type_for(&normalized).to_string(),
            cache_control: cache_control_for(&normalized).to_string(),
        }))
    }

    async fn load_index(&self) -> Result<StaticAsset, DataError> {
        self.load_asset("index.html")
            .await?
            .ok_or_else(|| DataError::NotFound("index.html not found in dist_dir".into()))
    }

    async fn load_release_sha(&self) -> Result<Option<String>, DataError> {
        let Some(asset) = self.load_asset("release.txt").await? else {
            return Ok(None);
        };
        let sha = String::from_utf8(asset.bytes).map_err(|err| {
            DataError::InvalidResponse(format!("invalid release.txt utf-8: {err}"))
        })?;
        let trimmed = sha.trim().to_string();
        if trimmed.is_empty() {
            Ok(None)
        } else {
            Ok(Some(trimmed))
        }
    }
}

fn content_type_for(path: &str) -> &'static str {
    let lower = path.to_ascii_lowercase();
    if lower.ends_with(".html") {
        "text/html; charset=utf-8"
    } else if lower.ends_with(".js") || lower.ends_with(".mjs") {
        "application/javascript; charset=utf-8"
    } else if lower.ends_with(".css") {
        "text/css; charset=utf-8"
    } else if lower.ends_with(".json") {
        "application/json; charset=utf-8"
    } else if lower.ends_with(".svg") {
        "image/svg+xml"
    } else if lower.ends_with(".png") {
        "image/png"
    } else if lower.ends_with(".woff2") {
        "font/woff2"
    } else if lower.ends_with(".woff") {
        "font/woff"
    } else if lower.ends_with(".ttf") {
        "font/ttf"
    } else if lower.ends_with(".txt") {
        "text/plain; charset=utf-8"
    } else {
        "application/octet-stream"
    }
}

fn cache_control_for(path: &str) -> &'static str {
    if path == "index.html" || path == "release.txt" {
        "no-store"
    } else if path.starts_with("assets/") {
        "public, max-age=31536000, immutable"
    } else {
        "public, max-age=300"
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn prevents_path_traversal_and_dotfiles() {
        let dir = std::env::temp_dir().join(format!(
            "pm-asset-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(dir.join("assets")).unwrap();
        std::fs::write(dir.join("index.html"), b"<html></html>").unwrap();
        std::fs::write(dir.join("release.txt"), b"  abc123\n").unwrap();
        std::fs::write(dir.join("assets/app-123.js"), b"console.log(1);").unwrap();
        std::fs::write(dir.join(".env"), b"SECRET=1").unwrap();

        let store = FsAssetStore::new(&dir);
        let index = store.load_index().await.unwrap();
        assert_eq!(index.cache_control, "no-store");
        assert_eq!(index.content_type, "text/html; charset=utf-8");

        let asset = store
            .load_asset("/assets/app-123.js")
            .await
            .unwrap()
            .unwrap();
        assert_eq!(asset.cache_control, "public, max-age=31536000, immutable");
        assert_eq!(asset.content_type, "application/javascript; charset=utf-8");

        assert_eq!(
            store.load_release_sha().await.unwrap().as_deref(),
            Some("abc123")
        );
        assert!(store.load_asset("../Cargo.toml").await.unwrap().is_none());
        assert!(store.load_asset("/.env").await.unwrap().is_none());
        assert!(store
            .load_asset("assets/..\\index.html")
            .await
            .unwrap()
            .is_none());

        let _ = std::fs::remove_dir_all(&dir);
    }
}
