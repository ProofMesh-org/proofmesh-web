//! Weak-ETag and short-TTL read cache keyed by (path, auth_scope).

use pm_model::AuthIdentity;
use std::collections::HashMap;
use std::sync::RwLock;
use std::time::{Duration, Instant};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CachedEntry {
    pub etag: String,
    pub content_type: Option<String>,
    pub body: Vec<u8>,
    pub expires_at: Instant,
}

#[derive(Debug)]
pub struct EtagCache {
    ttl: Duration,
    max_entries: usize,
    entries: RwLock<HashMap<(String, String), CachedEntry>>,
}

impl Default for EtagCache {
    fn default() -> Self {
        Self::new(Duration::from_secs(5), 256)
    }
}

impl EtagCache {
    pub fn new(ttl: Duration, max_entries: usize) -> Self {
        Self {
            ttl,
            max_entries: max_entries.max(1),
            entries: RwLock::new(HashMap::new()),
        }
    }

    pub fn is_cacheable_path(path_and_query: &str) -> bool {
        let path = path_and_query.split('?').next().unwrap_or(path_and_query);
        matches!(
            path,
            "/api/cluster/live" | "/api/models/tiers" | "/api/runtime" | "/api/site-notices"
        )
    }

    pub fn auth_scope(auth: &AuthIdentity) -> String {
        let bearer_hash = auth
            .bearer_token
            .as_deref()
            .filter(|s| !s.is_empty())
            .map(fnv1a_hex)
            .unwrap_or_else(|| "anon".to_string());
        let cookie_hash = auth
            .github_cookie
            .as_deref()
            .filter(|s| !s.is_empty())
            .map(fnv1a_hex)
            .unwrap_or_else(|| "nocookie".to_string());
        format!("{bearer_hash}:{cookie_hash}")
    }

    pub fn get_entry(&self, path_and_query: &str, auth: &AuthIdentity) -> Option<CachedEntry> {
        let key = (path_and_query.to_string(), Self::auth_scope(auth));
        let guard = self.entries.read().ok()?;
        guard.get(&key).cloned()
    }

    pub fn get_fresh(&self, path_and_query: &str, auth: &AuthIdentity) -> Option<CachedEntry> {
        let entry = self.get_entry(path_and_query, auth)?;
        if Instant::now() <= entry.expires_at {
            Some(entry)
        } else {
            None
        }
    }

    pub fn put(
        &self,
        path_and_query: &str,
        auth: &AuthIdentity,
        etag: String,
        content_type: Option<String>,
        body: Vec<u8>,
    ) {
        let key = (path_and_query.to_string(), Self::auth_scope(auth));
        if let Ok(mut guard) = self.entries.write() {
            if guard.len() >= self.max_entries && !guard.contains_key(&key) {
                let now = Instant::now();
                guard.retain(|_, v| v.expires_at > now);
                if guard.len() >= self.max_entries {
                    if let Some(oldest_key) = guard
                        .iter()
                        .min_by_key(|(_, v)| v.expires_at)
                        .map(|(k, _)| k.clone())
                    {
                        guard.remove(&oldest_key);
                    }
                }
            }
            guard.insert(
                key,
                CachedEntry {
                    etag,
                    content_type,
                    body,
                    expires_at: Instant::now() + self.ttl,
                },
            );
        }
    }

    pub fn refresh_ttl(&self, path_and_query: &str, auth: &AuthIdentity) -> Option<CachedEntry> {
        let key = (path_and_query.to_string(), Self::auth_scope(auth));
        let mut guard = self.entries.write().ok()?;
        let entry = guard.get_mut(&key)?;
        entry.expires_at = Instant::now() + self.ttl;
        Some(entry.clone())
    }
}

fn fnv1a_hex(input: &str) -> String {
    let mut hash: u64 = 0xcbf29ce484222325;
    for byte in input.as_bytes() {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x100000001b3);
    }
    format!("{hash:016x}")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn auth(token: Option<&str>) -> AuthIdentity {
        AuthIdentity {
            bearer_token: token.map(str::to_string),
            github_cookie: None,
            member_id: None,
            roles: Vec::new(),
        }
    }

    #[test]
    fn isolates_cache_by_auth_scope_and_refreshes_on_304() {
        let cache = EtagCache::new(Duration::from_secs(30), 16);
        let a = auth(Some("tok-a"));
        let b = auth(Some("tok-b"));

        cache.put(
            "/api/cluster/live?public=1",
            &a,
            "W/\"v1\"".into(),
            Some("application/json".into()),
            br#"{"ok":1}"#.to_vec(),
        );
        assert!(cache.get_fresh("/api/cluster/live?public=1", &a).is_some());
        assert!(cache.get_fresh("/api/cluster/live?public=1", &b).is_none());

        let refreshed = cache
            .refresh_ttl("/api/cluster/live?public=1", &a)
            .expect("entry exists");
        assert_eq!(refreshed.body, br#"{"ok":1}"#);
    }
}
