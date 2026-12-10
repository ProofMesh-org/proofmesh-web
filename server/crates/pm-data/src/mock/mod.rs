//! In-memory MockHostGateway aligned with mock/server.mjs contracts.

use crate::dto::{ForwardHeaders, RawResponse};
use crate::gateway::HostGateway;
use async_trait::async_trait;
use pm_model::{
    AuthIdentity, DataError, GithubSession, HostHealth, ModelCatalogResponse, ModelClassification,
    ModelTierGroup, SiteNotice, SiteNoticesResponse, TaskListItem,
};
use serde_json::{json, Value};
use std::collections::BTreeMap;

#[derive(Debug, Default)]
pub struct MockHostGateway;

impl MockHostGateway {
    pub fn new() -> Self {
        Self
    }

    fn resolve_member(
        auth: &AuthIdentity,
    ) -> Option<(&'static str, &'static str, Vec<&'static str>)> {
        match auth.bearer_token.as_deref() {
            Some("dev-admin") => Some(("ada", "admin", vec!["admin", "planner"])),
            Some("dev-planner") => Some(("lin", "planner", vec!["planner"])),
            Some("dev-prover") => Some(("bob", "prover", vec!["prover"])),
            Some("dev-verifier") => Some(("vera", "verifier", vec!["verifier"])),
            _ => None,
        }
    }

    fn require_auth(
        auth: &AuthIdentity,
    ) -> Result<(&'static str, &'static str, Vec<&'static str>), DataError> {
        Self::resolve_member(auth)
            .ok_or_else(|| DataError::Unauthorized("valid member token required".into()))
    }
}

#[async_trait]
impl HostGateway for MockHostGateway {
    async fn health(&self, auth: &AuthIdentity) -> Result<HostHealth, DataError> {
        let (member, role, roles) = Self::require_auth(auth)?;
        Ok(HostHealth {
            ok: true,
            backend: "mock".into(),
            version: "3.0.0-mock".into(),
            tools_fingerprint: "mock-tools".into(),
            l1_sandbox: "none".into(),
            unsafe_host_l1: Some(false),
            verifier_mode: "remote".into(),
            role: role.into(),
            roles: roles.into_iter().map(str::to_string).collect(),
            member_id: Some(member.into()),
            allow_agent_approve_replan: Some(true),
            allow_planner_adopt: Some(true),
            planner_configures_exploration: Some(true),
        })
    }

    async fn site_notices(&self) -> Result<SiteNoticesResponse, DataError> {
        Ok(SiteNoticesResponse {
            notices: vec![SiteNotice {
                id: Some(json!(1)),
                body: "演示模式：由 MockHostGateway 驱动。".into(),
                level: Some("info".into()),
                audience: Some("human".into()),
                public: Some(true),
                created_at: None,
                expires_at: None,
            }],
        })
    }

    async fn cluster_live(
        &self,
        auth: &AuthIdentity,
        public_view: bool,
    ) -> Result<Value, DataError> {
        if !public_view {
            Self::require_auth(auth)?;
        }
        Ok(json!({
            "online": {
                "total_nodes": 3,
                "planners": {"count": 1},
                "provers": {"count": 2, "active_leased_nodes": 1, "members": []},
                "verifiers": {"verifier_mode": "remote", "backend": "mock", "online_workers": 1, "busy_slots": 0, "total_slots": 2}
            },
            "outcomes": {"tasks_merged": 1, "tasks_total": 2, "open_nodes": 2, "verified_leaves": 3},
            "runtime": {"version": "3.0.0-mock", "backend": "mock", "verify_runs_total": 4, "verify_runs_passed": 4, "verify_pass_rate_pct": 100.0},
            "tokens": {"self_reported_total": 1200},
            "tasks_summary": [],
            "alerts": []
        }))
    }

    async fn model_tiers(&self, model_id: Option<&str>) -> Result<ModelCatalogResponse, DataError> {
        let mut tiers = BTreeMap::new();
        tiers.insert(
            "S".into(),
            ModelTierGroup {
                models: Some(vec!["gpt-6.2-astra".into(), "gemini-4-neon".into()]),
                label: Some("前沿".into()),
                description: Some("前沿模型，可攻坚最难节点".into()),
            },
        );
        tiers.insert(
            "A".into(),
            ModelTierGroup {
                models: Some(vec!["claude-opus-5".into(), "gpt-6.1-sol".into()]),
                label: Some("强力".into()),
                description: Some("强力模型".into()),
            },
        );
        Ok(ModelCatalogResponse {
            tiers,
            sources: Some(vec!["FrontierMath v2".into()]),
            labels: None,
            descriptions: None,
            classification: model_id.map(|id| ModelClassification {
                model_id: id.to_string(),
                tier: if id.contains("astra") { "S" } else { "A" }.into(),
            }),
        })
    }

    async fn tasks(&self, auth: &AuthIdentity) -> Result<Vec<TaskListItem>, DataError> {
        Self::require_auth(auth)?;
        Ok(vec![TaskListItem {
            task_id: "L-task-001".into(),
            module_name: "Conjectures.Goldbach.Weak".into(),
            owner_planner: Some("ada".into()),
            status: Some("ACTIVE".into()),
            dispatch_enabled: Some(json!(true)),
            solvability: Some(json!({"ready": true})),
            solvability_tags: Some(vec!["依赖就绪".into()]),
            counts: None,
            paused_count: Some(0),
        }])
    }

    async fn github_session(&self, auth: &AuthIdentity) -> Result<GithubSession, DataError> {
        let logged_in = auth
            .github_cookie
            .as_deref()
            .is_some_and(|c| c.contains("pm_sess="));
        Ok(GithubSession {
            login: logged_in.then(|| "proofsmith".to_string()),
            bound: logged_in,
        })
    }

    async fn forward_get(
        &self,
        path_and_query: &str,
        auth: &AuthIdentity,
        _if_none_match: Option<&str>,
    ) -> Result<Value, DataError> {
        let path = path_and_query.split('?').next().unwrap_or(path_and_query);
        match path {
            "/api/runtime" => Ok(json!({"service": "ProofMesh", "version": "3.0.0-mock"})),
            "/api/health" => serde_json::to_value(self.health(auth).await?)
                .map_err(|e| DataError::Internal(e.to_string())),
            "/api/site-notices" => serde_json::to_value(self.site_notices().await?)
                .map_err(|e| DataError::Internal(e.to_string())),
            "/api/cluster/live" => {
                self.cluster_live(auth, path_and_query.contains("public=1"))
                    .await
            }
            "/api/models/tiers" => serde_json::to_value(self.model_tiers(None).await?)
                .map_err(|e| DataError::Internal(e.to_string())),
            "/api/tasks" => serde_json::to_value(self.tasks(auth).await?)
                .map_err(|e| DataError::Internal(e.to_string())),
            "/api/leaderboard" => Ok(json!({"tasks_total": 2, "tasks_merged": 1, "members": []})),
            "/api/verifiers" => {
                Self::require_auth(auth)?;
                Ok(json!({"verifier_mode": "remote", "jobs": {}, "workers": []}))
            }
            "/api/me/agents" => {
                Self::require_auth(auth)?;
                Ok(json!({"desired_count": 2, "max_instances": 32, "agents": []}))
            }
            "/api/admin/overview" => {
                let (_, role, _) = Self::require_auth(auth)?;
                if role != "admin" {
                    return Err(DataError::Forbidden("admin role required".into()));
                }
                Ok(json!({"config": {"reload_status": "applied"}, "live": {}}))
            }
            "/auth/github/session" => serde_json::to_value(self.github_session(auth).await?)
                .map_err(|e| DataError::Internal(e.to_string())),
            _ => Err(DataError::NotFound(format!(
                "unknown mock GET path: {path}"
            ))),
        }
    }

    async fn forward_post(
        &self,
        path_and_query: &str,
        auth: &AuthIdentity,
        body: Value,
    ) -> Result<Value, DataError> {
        let path = path_and_query.split('?').next().unwrap_or(path_and_query);
        if path == "/mcp" {
            return Ok(json!({
                "jsonrpc": "2.0",
                "id": body.get("id").cloned().unwrap_or_else(|| json!(1)),
                "result": {"content": [{"type": "text", "text": "{\"ok\":true}"}]}
            }));
        }
        Self::require_auth(auth)?;
        match path {
            "/api/me/agents" | "/api/me/agents/revoke" | "/auth/github/logout" => {
                Ok(json!({"ok": true}))
            }
            _ => Err(DataError::NotFound(format!(
                "unknown mock POST path: {path}"
            ))),
        }
    }

    async fn forward_raw_get(
        &self,
        path_and_query: &str,
        auth: &AuthIdentity,
        if_none_match: Option<&str>,
        _forwarded: &ForwardHeaders,
    ) -> Result<RawResponse, DataError> {
        let path = path_and_query.split('?').next().unwrap_or(path_and_query);
        match path {
            "/install.sh" => Ok(RawResponse {
                status: 200,
                etag: None,
                content_type: Some("text/plain; charset=utf-8".into()),
                location: None,
                body: b"#!/bin/sh\necho mock install\n".to_vec(),
            }),
            "/install.ps1" => Ok(RawResponse {
                status: 200,
                etag: None,
                content_type: Some("text/plain; charset=utf-8".into()),
                location: None,
                body: b"Write-Host 'mock install'\n".to_vec(),
            }),
            "/client.pyz.sha256" => Ok(RawResponse {
                status: 200,
                etag: None,
                content_type: Some("text/plain; charset=utf-8".into()),
                location: None,
                body: b"0000000000000000000000000000000000000000000000000000000000000000\n"
                    .to_vec(),
            }),
            "/metrics" => Ok(RawResponse {
                status: 200,
                etag: None,
                content_type: Some("text/plain; version=0.0.4".into()),
                location: None,
                body: b"# HELP proofmesh_up Mock up\nproofmesh_up 1\n".to_vec(),
            }),
            _ => {
                let value = self
                    .forward_get(path_and_query, auth, if_none_match)
                    .await?;
                let bytes =
                    serde_json::to_vec(&value).map_err(|e| DataError::Internal(e.to_string()))?;
                Ok(RawResponse {
                    status: 200,
                    etag: None,
                    content_type: Some("application/json".into()),
                    location: None,
                    body: bytes,
                })
            }
        }
    }

    async fn forward_raw_post(
        &self,
        path_and_query: &str,
        auth: &AuthIdentity,
        body: Vec<u8>,
        _content_type: &str,
        _forwarded: &ForwardHeaders,
    ) -> Result<RawResponse, DataError> {
        let json_body: Value = if body.is_empty() {
            json!({})
        } else {
            serde_json::from_slice(&body)
                .map_err(|e| DataError::InvalidResponse(format!("invalid JSON body: {e}")))?
        };
        let value = self.forward_post(path_and_query, auth, json_body).await?;
        let bytes = serde_json::to_vec(&value).map_err(|e| DataError::Internal(e.to_string()))?;
        Ok(RawResponse {
            status: 200,
            etag: None,
            content_type: Some("application/json".into()),
            location: None,
            body: bytes,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn mock_gateway_enforces_roles_and_serves_contract_endpoints() {
        let mock = MockHostGateway::new();
        let anon = AuthIdentity {
            bearer_token: None,
            github_cookie: None,
            member_id: None,
            roles: Vec::new(),
        };
        assert!(matches!(
            mock.health(&anon).await,
            Err(DataError::Unauthorized(_))
        ));

        let prover = AuthIdentity {
            bearer_token: Some("dev-prover".into()),
            github_cookie: None,
            member_id: None,
            roles: Vec::new(),
        };
        let h = mock.health(&prover).await.unwrap();
        assert_eq!(h.member_id.as_deref(), Some("bob"));
        assert!(matches!(
            mock.forward_get("/api/admin/overview", &prover, None).await,
            Err(DataError::Forbidden(_))
        ));

        let install = mock
            .forward_raw_get("/install.sh", &anon, None, &ForwardHeaders::default())
            .await
            .unwrap();
        assert_eq!(install.status, 200);
    }
}
