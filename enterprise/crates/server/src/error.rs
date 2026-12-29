//! Errors that are safe to show to a caller.

use axum::http::{header, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use serde_json::json;

#[derive(Debug)]
pub enum Error {
    BadRequest(String),
    Unauthorized(String),
    /// The device or account lost its access. Clients must stop working in
    /// the organization instead of asking the person to sign in again.
    Revoked,
    Forbidden(String),
    NotFound,
    Conflict(String),
    TooLarge,
    RateLimited { retry_after: u64 },
    /// Refused by an organization policy.
    Policy { rule: String, message: String },
    /// Refused by a budget.
    Budget(String),
    Upstream(String),
    Unavailable(String),
    /// The detail is logged and never sent.
    Internal(String),
}

pub type Result<T, E = Error> = std::result::Result<T, E>;

impl Error {
    pub fn bad(message: impl Into<String>) -> Self {
        Self::BadRequest(message.into())
    }
    pub fn conflict(message: impl Into<String>) -> Self {
        Self::Conflict(message.into())
    }
    pub fn internal(detail: impl std::fmt::Display) -> Self {
        Self::Internal(detail.to_string())
    }

    pub fn parts(&self) -> (StatusCode, &'static str, String) {
        match self {
            Self::BadRequest(m) => (StatusCode::BAD_REQUEST, "invalid_request", m.clone()),
            Self::Unauthorized(m) => (StatusCode::UNAUTHORIZED, "unauthorized", m.clone()),
            Self::Revoked => (StatusCode::UNAUTHORIZED, "access_revoked", "Your organization revoked access for this device or account.".into()),
            Self::Forbidden(m) => (StatusCode::FORBIDDEN, "forbidden", m.clone()),
            Self::NotFound => (StatusCode::NOT_FOUND, "not_found", "This item does not exist, or you cannot see it.".into()),
            Self::Conflict(m) => (StatusCode::CONFLICT, "conflict", m.clone()),
            Self::TooLarge => (StatusCode::PAYLOAD_TOO_LARGE, "too_large", "The request is too large.".into()),
            Self::RateLimited { retry_after } => (StatusCode::TOO_MANY_REQUESTS, "rate_limited", format!("Too many requests. Try again in {retry_after} seconds.")),
            Self::Policy { message, .. } => (StatusCode::FORBIDDEN, "policy_denied", message.clone()),
            Self::Budget(m) => (StatusCode::PAYMENT_REQUIRED, "budget_exceeded", m.clone()),
            Self::Upstream(m) => (StatusCode::BAD_GATEWAY, "upstream_error", m.clone()),
            Self::Unavailable(m) => (StatusCode::SERVICE_UNAVAILABLE, "unavailable", m.clone()),
            Self::Internal(_) => (StatusCode::INTERNAL_SERVER_ERROR, "internal_error", "Something went wrong on the server. The details are in the server log.".into()),
        }
    }
}

impl IntoResponse for Error {
    fn into_response(self) -> Response {
        if let Self::Internal(detail) = &self {
            tracing::error!(detail, "request failed");
        }
        let (status, code, message) = self.parts();
        let mut body = json!({"error": {"code": code, "message": message}});
        if let Self::Policy { rule, .. } = &self {
            body["error"]["rule"] = json!(rule);
        }
        let mut response = (status, axum::Json(body)).into_response();
        if let Self::RateLimited { retry_after } = self {
            response.headers_mut().insert(header::RETRY_AFTER, HeaderValue::from(retry_after));
        }
        response
    }
}

impl From<sqlx::Error> for Error {
    fn from(error: sqlx::Error) -> Self {
        if let sqlx::Error::RowNotFound = error {
            return Self::NotFound;
        }
        if let sqlx::Error::Database(db) = &error {
            use sqlx::error::ErrorKind::*;
            match db.kind() {
                UniqueViolation => return Self::Conflict("An item with these details already exists.".into()),
                ForeignKeyViolation => return Self::BadRequest("The request refers to an item that does not exist or is still in use.".into()),
                CheckViolation | NotNullViolation => {
                    tracing::debug!(constraint = db.constraint(), "constraint refused a value");
                    return Self::BadRequest("A value is outside its allowed range.".into());
                }
                _ => {}
            }
            // Deadlock or serialization failure. The transaction rolled back,
            // so the client can repeat the request.
            if matches!(db.code().as_deref(), Some("40P01" | "40001")) {
                return Self::Unavailable("The server is busy. Try again shortly.".into());
            }
        }
        if let sqlx::Error::PoolTimedOut | sqlx::Error::PoolClosed | sqlx::Error::Io(_) = error {
            tracing::warn!(%error, "database unavailable");
            return Self::Unavailable("The database is not available. Try again shortly.".into());
        }
        Self::Internal(error.to_string())
    }
}

impl From<serde_json::Error> for Error {
    fn from(error: serde_json::Error) -> Self {
        Self::Internal(error.to_string())
    }
}
