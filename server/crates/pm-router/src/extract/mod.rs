//! Request credential and proxy metadata extractors.

use axum::{
    extract::FromRequestParts,
    http::{header, request::Parts},
};
use pm_model::AuthIdentity;
use std::convert::Infallible;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AuthContext(pub AuthIdentity);

pub type AuthExtractor = AuthContext;

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct ProxyHeaders {
    pub if_none_match: Option<String>,
    pub x_forwarded_for: Option<String>,
    pub x_forwarded_proto: Option<String>,
    pub x_forwarded_host: Option<String>,
}

impl<S> FromRequestParts<S> for AuthContext
where
    S: Send + Sync,
{
    type Rejection = Infallible;

    async fn from_request_parts(parts: &mut Parts, _state: &S) -> Result<Self, Self::Rejection> {
        let bearer_token = parts
            .headers
            .get(header::AUTHORIZATION)
            .and_then(|v| v.to_str().ok())
            .and_then(|raw| {
                let mut split = raw.splitn(2, ' ');
                let scheme = split.next()?;
                let token = split.next()?.trim();
                if scheme.eq_ignore_ascii_case("bearer") && !token.is_empty() {
                    Some(token.to_string())
                } else {
                    None
                }
            });

        let github_cookie = parts
            .headers
            .get(header::COOKIE)
            .and_then(|v| v.to_str().ok())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);

        Ok(Self(AuthIdentity {
            bearer_token,
            github_cookie,
            member_id: None,
            roles: Vec::new(),
        }))
    }
}

impl<S> FromRequestParts<S> for ProxyHeaders
where
    S: Send + Sync,
{
    type Rejection = Infallible;

    async fn from_request_parts(parts: &mut Parts, _state: &S) -> Result<Self, Self::Rejection> {
        let header_str = |name: &str| -> Option<String> {
            parts
                .headers
                .get(name)
                .and_then(|v| v.to_str().ok())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
        };
        let xff = header_str("x-forwarded-for").or_else(|| header_str("x-real-ip"));
        let proto = header_str("x-forwarded-proto");
        let host = header_str("x-forwarded-host").or_else(|| header_str("host"));
        let inm = header_str("if-none-match");

        Ok(Self {
            if_none_match: inm,
            x_forwarded_for: xff,
            x_forwarded_proto: proto,
            x_forwarded_host: host,
        })
    }
}
