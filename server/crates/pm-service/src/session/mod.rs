//! Session identity normalization and role-based access helpers.

use pm_model::{AuthIdentity, DomainError};

#[derive(Debug, Default, Clone, Copy)]
pub struct SessionService;

impl SessionService {
    pub fn normalize(auth: &AuthIdentity) -> AuthIdentity {
        AuthIdentity {
            bearer_token: auth
                .bearer_token
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string),
            github_cookie: auth
                .github_cookie
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string),
            member_id: auth
                .member_id
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string),
            roles: auth.roles.clone(),
        }
    }

    pub fn has_credentials(auth: &AuthIdentity) -> bool {
        auth.bearer_token
            .as_deref()
            .is_some_and(|s| !s.trim().is_empty())
            || auth
                .github_cookie
                .as_deref()
                .is_some_and(|s| !s.trim().is_empty())
    }

    pub fn require_credentials(auth: &AuthIdentity) -> Result<(), DomainError> {
        if Self::has_credentials(auth) {
            Ok(())
        } else {
            Err(DomainError::Unauthorized(
                "authentication credentials required".into(),
            ))
        }
    }

    pub fn require_any_role(auth: &AuthIdentity, allowed: &[&str]) -> Result<(), DomainError> {
        Self::require_credentials(auth)?;
        if auth.roles.is_empty() {
            // When roles were not pre-resolved locally, let the upstream Host enforce RBAC.
            return Ok(());
        }
        if auth
            .roles
            .iter()
            .any(|role| allowed.iter().any(|target| role == target))
        {
            Ok(())
        } else {
            Err(DomainError::Forbidden(format!(
                "requires one of roles: {}",
                allowed.join(", ")
            )))
        }
    }
}
